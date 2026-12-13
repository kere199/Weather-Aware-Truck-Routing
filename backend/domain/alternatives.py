"""Generating and filtering alternative routes (docs/DECISIONS.md, D1).

The routing provider only returns native alternatives for short trips, so longer trips get
detour candidates: the base route is forced through a waypoint on another highway beside it.
This module holds the pure parts: where to look for waypoints, and which candidates to keep.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass
from itertools import pairwise

from .geo import interpolate_along, offset_point
from .models import LatLon, RoutePath, SnappedPoint
from .roads import best_rank

# (position along base route, side) in the order they are tried. Two per batch.
WAYPOINT_PLAN: tuple[tuple[tuple[float, int], ...], ...] = (
    ((0.50, +1), (0.50, -1)),
    ((0.33, +1), (0.67, -1)),
)
# Waypoints are looked for on a line crossing the corridor, between these offsets from the base
# route (as a share of its length), ideally near the preferred one.
MIN_OFFSET_SHARE = 0.06
PREFERRED_OFFSET_SHARE = 0.12
MAX_OFFSET_SHARE = 0.18
TRANSECT_STEP_M = 600.0  # the provider finds roads within 350 m of a point
MAX_TRANSECT_POINTS = 250

MAX_DURATION_RATIO = 1.35
MAX_OVERLAP = 0.80
MAX_BACKTRACK_SHARE = 0.03
OVERLAP_CELL_DEG = 0.01  # ~1 km cells for comparing geometries
OVERLAP_SAMPLE_M = 500.0


def detour_transect(base: RoutePath, position: float, side: int) -> list[LatLon]:
    """Points on a line leading away from the base route, where a parallel road may cross."""
    d = base.distance_m * position
    p, _ = interpolate_along(base.coords, base.cum_dist_m, d)
    ahead, _ = interpolate_along(base.coords, base.cum_dist_m, min(base.distance_m, d + 5_000))
    near, far = base.distance_m * MIN_OFFSET_SHARE, base.distance_m * MAX_OFFSET_SHARE
    n = min(MAX_TRANSECT_POINTS, max(2, math.ceil((far - near) / TRANSECT_STEP_M)))
    return [offset_point(p, ahead, near + (far - near) * i / (n - 1), side) for i in range(n)]


def preferred_waypoint(transect: Sequence[LatLon]) -> LatLon:
    """The plain geometric choice, for when no road information is available."""
    share = (PREFERRED_OFFSET_SHARE - MIN_OFFSET_SHARE) / (MAX_OFFSET_SHARE - MIN_OFFSET_SHARE)
    return transect[round(share * (len(transect) - 1))]


def choose_waypoint(roads: Sequence[SnappedPoint | None]) -> LatLon | None:
    """Best road crossing a transect: the biggest highway, then the one nearest the preferred
    offset. None when the transect meets no road at all."""
    preferred = (PREFERRED_OFFSET_SHARE - MIN_OFFSET_SHARE) / (MAX_OFFSET_SHARE - MIN_OFFSET_SHARE)
    best: tuple[int, float] | None = None
    chosen: LatLon | None = None
    for i, road in enumerate(roads):
        if road is None:
            continue
        score = (best_rank(road.road_name), -abs(i / max(1, len(roads) - 1) - preferred))
        if best is None or score > best:
            best, chosen = score, road.position
    return chosen


def trim_spurs(path: RoutePath) -> RoutePath:
    """Cut out-and-back spurs: where a detour leaves the road only to touch its waypoint and
    returns the same way, a real truck would just drive on."""
    coords, dist, drive = [path.coords[0]], [0.0], [0.0]
    for i in range(1, len(path.coords)):
        c = path.coords[i]
        if len(coords) >= 2 and c == coords[-2]:
            coords.pop()
            dist.pop()
            drive.pop()
            continue
        coords.append(c)
        dist.append(dist[-1] + path.cum_dist_m[i] - path.cum_dist_m[i - 1])
        drive.append(drive[-1] + path.cum_drive_s[i] - path.cum_drive_s[i - 1])
    if len(coords) < 2:
        return path
    return RoutePath(tuple(coords), tuple(dist), tuple(drive))


def _cell(c: LatLon) -> tuple[int, int]:
    return round(c.lat / OVERLAP_CELL_DEG), round(c.lon / OVERLAP_CELL_DEG)


def _samples(path: RoutePath) -> list[LatLon]:
    """Points at equal spacing, so every mile counts the same however detailed its geometry."""
    n = max(1, math.ceil(path.distance_m / OVERLAP_SAMPLE_M))
    return [
        interpolate_along(path.coords, path.cum_dist_m, path.distance_m * i / n)[0]
        for i in range(n + 1)
    ]


def overlap_share(existing: RoutePath, candidate: RoutePath) -> float:
    """Share of the candidate's length that runs within ~1 km of `existing`."""
    near = {
        (lat + i, lon + j)
        for lat, lon in {_cell(c) for c in _samples(existing)}
        for i in (-1, 0, 1)
        for j in (-1, 0, 1)
    }
    points = _samples(candidate)
    return sum(_cell(c) in near for c in points) / len(points)


def backtrack_share(path: RoutePath) -> float:
    """Share of the distance also driven in the opposite direction."""
    edges = set(pairwise(path.coords))
    repeated_m = sum(
        path.cum_dist_m[i + 1] - path.cum_dist_m[i]
        for i, (a, b) in enumerate(pairwise(path.coords))
        if (b, a) in edges
    )
    return repeated_m / path.distance_m if path.distance_m else 0.0


@dataclass(frozen=True, slots=True)
class CandidateVerdict:
    keep: bool
    reason: str


def judge_candidate(
    candidate: RoutePath, base: RoutePath, kept: Sequence[RoutePath]
) -> CandidateVerdict:
    if candidate.drive_s > base.drive_s * MAX_DURATION_RATIO:
        return CandidateVerdict(False, "too_slow")
    if backtrack_share(candidate) >= MAX_BACKTRACK_SHARE:
        return CandidateVerdict(False, "backtracking")
    if any(overlap_share(k, candidate) >= MAX_OVERLAP for k in kept):
        return CandidateVerdict(False, "duplicate")
    return CandidateVerdict(True, "ok")
