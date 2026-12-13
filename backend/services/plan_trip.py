"""Builds a trip plan:

routes -> timeline per route -> checkpoints -> weather (cache-first) -> risk -> stats
-> recommendation -> stored plan for the heatmap.
"""

from __future__ import annotations

import logging
import math
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from domain import risk
from domain.aggregate import summarize
from domain.checkpoints import place_checkpoints
from domain.forecast import sample_at
from domain.geo import simplify_indices
from domain.models import (
    AssessedCheckpoint,
    LatLon,
    RouteStats,
    UnknownReason,
    WeatherSample,
)
from domain.narrative import Decision, decide
from domain.recommend import Recommendation, recommend
from domain.timeline import Timeline, TruckPosition, plan_stops
from integrations.providers import get_providers

from . import plan_store
from .routes import RouteFinder
from .weather import WeatherService, cell_key, checkpoint_cell, checkpoint_cell_deg

logger = logging.getLogger(__name__)

# The timeline covers at least 0-48 h and stretches to the latest arrival for longer
# trips, so playback always reaches the destination. The cap is above the longest allowed trip
# (2,500 mi with rest stops) and keeps departure + timeline inside the fetched forecast window.
MIN_TIMELINE_HOURS = 48
MAX_TIMELINE_HOURS = 96
DISPLAY_TOLERANCE_M = 40.0
_EMPTY_SAMPLE = WeatherSample(None, None, None, None)


@dataclass(frozen=True, slots=True)
class Place:
    label: str
    position: LatLon


@dataclass(frozen=True, slots=True)
class TripRequest:
    origin: Place
    destination: Place
    departure: datetime
    load_lb: float
    interval_mi: int
    hos_enabled: bool


@dataclass(frozen=True, slots=True)
class RoutePlan:
    id: str
    label: str
    generated: bool
    timeline: Timeline
    display_coords: tuple[LatLon, ...]
    display_cum_m: tuple[float, ...]
    checkpoints: tuple[AssessedCheckpoint, ...]
    stats: RouteStats
    # (hours after frame start, truck position): every slider hour, plus the exact moments the
    # truck departs, stops, drives on and arrives, so interpolation never smears them.
    frames: tuple[tuple[float, TruckPosition], ...]


@dataclass(frozen=True, slots=True)
class TripPlan:
    plan_id: str
    request: TripRequest
    routes: tuple[RoutePlan, ...]
    recommendation: Recommendation
    decision: Decision
    warnings: tuple[str, ...]
    complete: bool  # False when a provider failure left gaps that planning again may fill
    frame_start: datetime
    timeline_hours: int  # the slider runs 0..timeline_hours
    generated_at: datetime


def frame_start_for(departure: datetime) -> datetime:
    return departure.astimezone(UTC).replace(minute=0, second=0, microsecond=0)


def timeline_hours_for(frame_start: datetime, arrivals: list[datetime]) -> int:
    longest_h = max((a - frame_start).total_seconds() for a in arrivals) / 3600
    return max(MIN_TIMELINE_HOURS, min(MAX_TIMELINE_HOURS, math.ceil(longest_h)))


def truck_frames(
    tl: Timeline, frame_start: datetime, hours: int
) -> tuple[tuple[float, TruckPosition], ...]:
    moments = {frame_start + timedelta(hours=h) for h in range(hours + 1)}
    moments.update(t for t in tl.key_moments() if t <= frame_start + timedelta(hours=hours))
    return tuple(
        ((t - frame_start).total_seconds() / 3600, tl.position_at(t)) for t in sorted(moments)
    )


def plan_trip(req: TripRequest) -> TripPlan:
    started = time.perf_counter()
    providers = get_providers()
    search = RouteFinder(providers.routing).find(
        req.origin.position, req.destination.position, req.load_lb
    )

    timelines = {
        r.id: Timeline(r.path, req.departure, plan_stops(r.path.drive_s, req.hos_enabled))
        for r in search.routes
    }
    checkpoints = {rid: place_checkpoints(tl, req.interval_mi) for rid, tl in timelines.items()}

    cell_deg = checkpoint_cell_deg([cp.position for cps in checkpoints.values() for cp in cps])
    cells = [checkpoint_cell(cp.position, cell_deg) for cps in checkpoints.values() for cp in cps]
    forecasts = WeatherService(providers.weather).series_for(cells)

    frame_start = frame_start_for(req.departure)
    hours = timeline_hours_for(frame_start, [tl.arrival for tl in timelines.values()])
    route_plans: list[RoutePlan] = []
    for found in search.routes:
        tl = timelines[found.id]
        assessed = []
        for cp in checkpoints[found.id]:
            series = forecasts.get(cell_key(checkpoint_cell(cp.position, cell_deg)))
            if series is None:
                assessed.append(
                    AssessedCheckpoint(cp, _EMPTY_SAMPLE, risk.unknown(UnknownReason.MISSING_DATA))
                )
                continue
            sample = sample_at(series, cp.eta)
            if sample is None:
                assessed.append(
                    AssessedCheckpoint(
                        cp, _EMPTY_SAMPLE, risk.unknown(UnknownReason.BEYOND_FORECAST)
                    )
                )
                continue
            assessed.append(AssessedCheckpoint(cp, sample, risk.assess(sample, req.load_lb)))

        keep = simplify_indices(found.path.coords, DISPLAY_TOLERANCE_M)
        route_plans.append(
            RoutePlan(
                id=found.id,
                label=found.label,
                generated=found.generated,
                timeline=tl,
                display_coords=tuple(found.path.coords[i] for i in keep),
                display_cum_m=tuple(found.path.cum_dist_m[i] for i in keep),
                checkpoints=tuple(assessed),
                stats=summarize(tl, assessed),
                frames=truck_frames(tl, frame_start, hours),
            )
        )

    recommendation = recommend([(r.id, r.stats) for r in route_plans])
    decision = decide(
        recommendation,
        {r.id: r.stats for r in route_plans},
        {r.id: r.checkpoints for r in route_plans},
    )
    plan_id = plan_store.save(
        plan_store.StoredPlan(
            departure=req.departure,
            load_lb=req.load_lb,
            timeline_hours=hours,
            route_geometries=tuple(r.display_coords for r in route_plans),
        )
    )
    logger.info(
        "plan built routes=%d checkpoints=%d cells=%d ms=%.0f",
        len(route_plans),
        sum(len(c) for c in checkpoints.values()),
        len(forecasts),
        (time.perf_counter() - started) * 1000,
    )
    return TripPlan(
        plan_id=plan_id,
        request=req,
        routes=tuple(route_plans),
        recommendation=recommendation,
        decision=decision,
        warnings=search.warnings,
        complete=search.complete and all(series is not None for series in forecasts.values()),
        frame_start=frame_start,
        timeline_hours=hours,
        generated_at=datetime.now(UTC),
    )
