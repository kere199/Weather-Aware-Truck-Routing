"""When is the truck where? Driving profile, truck speed cap and Hours-of-Service stops.

See docs/DECISIONS.md (D9) for the simplifications in the HOS model.
"""

from __future__ import annotations

from bisect import bisect_left
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from enum import StrEnum

from .geo import cumulative_distances, interpolate_along, interpolate_value
from .models import LatLon, RoutePath, Stop, StopKind
from .units import mph_to_mps

TRUCK_MAX_SPEED_MPS = mph_to_mps(65)

# Simplified FMCSA Hours-of-Service (property-carrying drivers), driver starts fresh.
HOS_BREAK_AFTER_DRIVE_S = 8 * 3600
HOS_BREAK_DURATION_S = 30 * 60
HOS_REST_AFTER_DRIVE_S = 11 * 3600
HOS_REST_DURATION_S = 10 * 3600


@dataclass(frozen=True, slots=True)
class TimedSpan:
    """A provider step: vertices [start_idx, end_idx] took `duration_s` to drive."""

    start_idx: int
    end_idx: int
    duration_s: float


def build_route_path(
    coords: Sequence[LatLon],
    spans: Sequence[TimedSpan],
    provider_distance_m: float | None = None,
    max_speed_mps: float = TRUCK_MAX_SPEED_MPS,
) -> RoutePath:
    """Combine geometry with per-step durations into per-vertex distance and drive time.

    * Distances are rescaled so the total equals the provider's road distance.
    * A step's duration is spread over its vertices in proportion to distance.
    * No segment may be faster than the truck speed cap.
    """
    if len(coords) < 2:
        raise ValueError("route needs at least two vertices")
    cum = cumulative_distances(coords)
    if provider_distance_m and cum[-1] > 0:
        scale = provider_distance_m / cum[-1]
        cum = [d * scale for d in cum]

    seg_time = [0.0] * (len(coords) - 1)
    covered = [False] * (len(coords) - 1)
    for span in spans:
        lo, hi = max(0, span.start_idx), min(len(coords) - 1, span.end_idx)
        length = cum[hi] - cum[lo]
        for i in range(lo, hi):
            share = (cum[i + 1] - cum[i]) / length if length > 0 else 1 / max(1, hi - lo)
            seg_time[i] = span.duration_s * share
            covered[i] = True

    cum_t = [0.0]
    for i, t in enumerate(seg_time):
        seg_len = cum[i + 1] - cum[i]
        floor_t = seg_len / max_speed_mps
        # Segments the provider did not time (should not happen) are driven at the cap.
        cum_t.append(cum_t[-1] + (max(t, floor_t) if covered[i] else floor_t))

    return RoutePath(coords=tuple(coords), cum_dist_m=tuple(cum), cum_drive_s=tuple(cum_t))


def plan_stops(total_drive_s: float, hos_enabled: bool) -> tuple[Stop, ...]:
    """Mandatory stops for a fresh driver. A stop due exactly at arrival is not taken."""
    if not hos_enabled:
        return ()
    stops: list[Stop] = []
    t = 0.0
    since_break = 0.0
    since_rest = 0.0
    while True:
        to_break = HOS_BREAK_AFTER_DRIVE_S - since_break
        to_rest = HOS_REST_AFTER_DRIVE_S - since_rest
        step = min(to_break, to_rest)
        if t + step >= total_drive_s:
            break
        t += step
        since_break += step
        since_rest += step
        if to_rest <= to_break:
            stops.append(Stop(StopKind.REST_10H, t, HOS_REST_DURATION_S))
            since_break = since_rest = 0.0
        else:
            stops.append(Stop(StopKind.BREAK_30M, t, HOS_BREAK_DURATION_S))
            since_break = 0.0
    return tuple(stops)


class TruckStatus(StrEnum):
    NOT_DEPARTED = "not_departed"
    DRIVING = "driving"
    STOPPED = "stopped"
    ARRIVED = "arrived"


@dataclass(frozen=True, slots=True)
class TruckPosition:
    position: LatLon
    distance_m: float
    status: TruckStatus


class Timeline:
    """Maps between distance along the route and wall-clock time, including stops."""

    def __init__(self, path: RoutePath, departure: datetime, stops: Sequence[Stop]) -> None:
        if departure.tzinfo is None:
            raise ValueError("departure must be timezone-aware")
        self.path = path
        self.departure = departure
        self.stops = tuple(sorted(stops, key=lambda s: s.at_drive_s))
        self._stop_starts = [s.at_drive_s for s in self.stops]

    @property
    def stop_s(self) -> float:
        return sum(s.duration_s for s in self.stops)

    @property
    def arrival(self) -> datetime:
        return self.departure + timedelta(seconds=self.path.drive_s + self.stop_s)

    def drive_s_at(self, distance_m: float) -> float:
        return interpolate_value(self.path.cum_dist_m, self.path.cum_drive_s, distance_m)

    def distance_at_drive_s(self, drive_s: float) -> float:
        return interpolate_value(self.path.cum_drive_s, self.path.cum_dist_m, drive_s)

    def eta_at(self, distance_m: float) -> datetime:
        """Arrival time at a distance. Reaching a stop location happens *before* the stop."""
        drive = self.drive_s_at(distance_m)
        n_before = bisect_left(self._stop_starts, drive)  # stops strictly before `drive`
        waited = sum(s.duration_s for s in self.stops[:n_before])
        return self.departure + timedelta(seconds=drive + waited)

    def key_moments(self) -> list[datetime]:
        """When the truck departs, starts and ends each stop, and arrives."""
        out = [self.departure]
        waited = 0.0
        for stop in self.stops:
            start = self.departure + timedelta(seconds=stop.at_drive_s + waited)
            out += [start, start + timedelta(seconds=stop.duration_s)]
            waited += stop.duration_s
        return [*out, self.arrival]

    def position_at(self, when: datetime) -> TruckPosition:
        elapsed = (when - self.departure).total_seconds()
        if elapsed < 0:
            return TruckPosition(self.path.coords[0], 0.0, TruckStatus.NOT_DEPARTED)
        waited = 0.0
        for stop in self.stops:
            stop_wall_start = stop.at_drive_s + waited
            if elapsed < stop_wall_start:
                break
            if elapsed < stop_wall_start + stop.duration_s:
                return self._at_drive(stop.at_drive_s, TruckStatus.STOPPED)
            waited += stop.duration_s
        drive = elapsed - waited
        if drive >= self.path.drive_s:
            return TruckPosition(self.path.coords[-1], self.path.distance_m, TruckStatus.ARRIVED)
        return self._at_drive(drive, TruckStatus.DRIVING)

    def _at_drive(self, drive_s: float, status: TruckStatus) -> TruckPosition:
        dist = self.distance_at_drive_s(drive_s)
        point, _ = interpolate_along(self.path.coords, self.path.cum_dist_m, dist)
        return TruckPosition(point, dist, status)
