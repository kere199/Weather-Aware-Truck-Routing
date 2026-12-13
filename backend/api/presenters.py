"""Domain objects -> JSON-ready dicts. Units become user-facing here (miles, ISO-8601 UTC)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from domain.geo import interpolate_along
from domain.models import AssessedCheckpoint, LatLon, RiskLevel
from domain.timezones import timezone_at
from domain.units import m_to_miles
from services.heatmap import Heatmap
from services.plan_trip import RoutePlan, TripPlan


def iso(dt: datetime) -> str:
    return dt.astimezone(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def level_label(level: RiskLevel | None) -> str:
    return "unknown" if level is None else level.label


def mi(meters: float, digits: int = 1) -> float:
    return round(m_to_miles(meters), digits)


def _coord(p: LatLon) -> list[float]:
    return [round(p.lon, 5), round(p.lat, 5)]  # GeoJSON order


def present_plan(plan: TripPlan) -> dict[str, Any]:
    rec = plan.recommendation
    req = plan.request
    return {
        "plan_id": plan.plan_id,
        "generated_at": iso(plan.generated_at),
        "inputs": {
            "origin": _place(req.origin.label, req.origin.position),
            "destination": _place(req.destination.label, req.destination.position),
            "departure_time": iso(req.departure),
            "load_weight_lb": req.load_lb,
            "checkpoint_interval_mi": req.interval_mi,
            "hos_enabled": req.hos_enabled,
        },
        "recommendation": {
            "route_id": rec.route_id,
            "status": rec.status.value,
            "headline": plan.decision.headline,
            "summary": plan.decision.summary,
            "ranking": list(rec.ranking),
            "reasons": list(rec.reasons),
        },
        "frame_start": iso(plan.frame_start),
        "timeline_hours": plan.timeline_hours,
        "routes": [_route(r) for r in plan.routes],
        "complete": plan.complete,
        "warnings": list(plan.warnings) + list(rec.warnings),
    }


def _place(label: str, p: LatLon) -> dict[str, Any]:
    return {"label": label, "lat": round(p.lat, 6), "lon": round(p.lon, 6), "tz": timezone_at(p)}


def _route(r: RoutePlan) -> dict[str, Any]:
    s, tl = r.stats, r.timeline
    return {
        "id": r.id,
        "label": r.label,
        "generated": r.generated,
        "geometry": [_coord(p) for p in r.display_coords],
        "vertex_mi": [mi(d, 2) for d in r.display_cum_m],
        "distance_mi": mi(s.distance_m),
        "drive_time_s": round(s.drive_s),
        "stop_time_s": round(s.stop_s),
        "total_time_s": round(s.total_s),
        "departure": iso(tl.departure),
        "arrival": iso(tl.arrival),
        "miles_by_level": {k: round(v, 1) for k, v in s.miles_by_level.items()},
        "avg_risk": None if s.avg_risk is None else round(s.avg_risk, 3),
        # "Low" would be a claim about miles nobody has a forecast for.
        "max_level": level_label(None if s.is_unverified and not s.max_level else s.max_level),
        "risk_segments": [
            {"from_mi": mi(seg.start_m), "to_mi": mi(seg.end_m), "level": level_label(seg.level)}
            for seg in s.segments
        ],
        "checkpoints": [_checkpoint(a) for a in r.checkpoints],
        "stops": _stops(r),
        "frames": [
            {
                "hour": round(h, 4),
                "lon": round(f.position.lon, 5),
                "lat": round(f.position.lat, 5),
                "mile": mi(f.distance_m),
                "status": f.status.value,
            }
            for h, f in r.frames
        ],
    }


def _checkpoint(a: AssessedCheckpoint) -> dict[str, Any]:
    cp, w, rk = a.checkpoint, a.weather, a.risk
    return {
        "index": cp.index,
        "mile": mi(cp.distance_m),
        "lat": round(cp.position.lat, 5),
        "lon": round(cp.position.lon, 5),
        "eta": iso(cp.eta),
        "tz": timezone_at(cp.position),
        "segment_mi": [mi(cp.segment_start_m), mi(cp.segment_end_m)],
        "weather": {
            "wind_mph": _r(w.wind_mph, 1),
            "gust_mph": _r(w.gust_mph, 1),
            "rain_in_hr": _r(w.rain_in_hr, 3),
            "snow_in_hr": _r(w.snow_in_hr, 3),
            "wind_dir_deg": None if w.wind_dir_deg is None else round(w.wind_dir_deg),
            "wind_valid_at": iso(w.wind_valid_at) if w.wind_valid_at else None,
            "precip_valid_at": iso(w.precip_valid_at) if w.precip_valid_at else None,
        },
        "risk": {
            "level": level_label(rk.level),
            "wind": level_label(rk.wind),
            "rain": level_label(rk.rain),
            "snow": level_label(rk.snow),
            "drivers": [f.value for f in rk.drivers],
            "load_rule_applied": rk.load_rule_applied,
            "unknown_reason": rk.unknown_reason.value if rk.unknown_reason else None,
        },
    }


def _stops(r: RoutePlan) -> list[dict[str, Any]]:
    tl = r.timeline
    out = []
    waited = 0.0
    for stop in tl.stops:
        start = tl.departure + timedelta(seconds=stop.at_drive_s + waited)
        dist = tl.distance_at_drive_s(stop.at_drive_s)
        point, _ = interpolate_along(tl.path.coords, tl.path.cum_dist_m, dist)
        out.append(
            {
                "kind": stop.kind.value,
                "mile": mi(dist),
                "lat": round(point.lat, 5),
                "lon": round(point.lon, 5),
                "tz": timezone_at(point),
                "start": iso(start),
                "end": iso(start + timedelta(seconds=stop.duration_s)),
            }
        )
        waited += stop.duration_s
    return out


def present_heatmap(h: Heatmap) -> dict[str, Any]:
    return {
        "frame_start": iso(h.frame_start),
        "times": [iso(t) for t in h.times],
        "spacing_deg": h.spacing_deg,
        "complete": h.complete,
        "cells": {"lat": list(h.lats), "lon": list(h.lons)},
        "risk": [list(row) for row in h.risk],
        "wind_mph": [list(row) for row in h.wind_mph],
        "rain_in_hr": [list(row) for row in h.rain_in_hr],
        "snow_in_hr": [list(row) for row in h.snow_in_hr],
        "wind_dir_deg": [list(row) for row in h.wind_dir_deg],
    }


def _r(v: float | None, digits: int) -> float | None:
    return None if v is None else round(v, digits)
