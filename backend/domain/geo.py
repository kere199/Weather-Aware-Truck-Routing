"""Geometry helpers on WGS84 coordinates. Pure functions, no third-party GIS dependency."""

from __future__ import annotations

import math
from bisect import bisect_right
from collections.abc import Sequence
from itertools import pairwise

from .models import LatLon

EARTH_RADIUS_M = 6_371_008.8


def haversine_m(a: LatLon, b: LatLon) -> float:
    lat1, lat2 = math.radians(a.lat), math.radians(b.lat)
    dlat = lat2 - lat1
    dlon = math.radians(b.lon - a.lon)
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(min(1.0, math.sqrt(h)))


def cumulative_distances(coords: Sequence[LatLon]) -> list[float]:
    out = [0.0]
    for a, b in pairwise(coords):
        out.append(out[-1] + haversine_m(a, b))
    return out


def interpolate_along(
    coords: Sequence[LatLon], cum: Sequence[float], target: float
) -> tuple[LatLon, int]:
    """Point at `target` along the polyline (clamped to its ends) and the index of the
    segment start vertex."""
    if target <= cum[0]:
        return coords[0], 0
    if target >= cum[-1]:
        return coords[-1], len(coords) - 2
    i = bisect_right(cum, target) - 1
    seg = cum[i + 1] - cum[i]
    t = 0.0 if seg == 0 else (target - cum[i]) / seg
    a, b = coords[i], coords[i + 1]
    return LatLon(a.lat + (b.lat - a.lat) * t, a.lon + (b.lon - a.lon) * t), i


def interpolate_value(xs: Sequence[float], ys: Sequence[float], x: float) -> float:
    """Piecewise-linear y(x) for non-decreasing xs, clamped at both ends."""
    if x <= xs[0]:
        return ys[0]
    if x >= xs[-1]:
        return ys[-1]
    i = bisect_right(xs, x) - 1
    span = xs[i + 1] - xs[i]
    t = 0.0 if span == 0 else (x - xs[i]) / span
    return ys[i] + (ys[i + 1] - ys[i]) * t


def simplify_indices(coords: Sequence[LatLon], tolerance_m: float) -> list[int]:
    """Douglas-Peucker (iterative) on a local equirectangular projection.

    Returns the indices of kept vertices (always including both ends), so callers can carry
    per-vertex attributes (distance, time) along with the simplified geometry.
    """
    n = len(coords)
    if n <= 2:
        return list(range(n))
    lat0 = math.radians(sum(c.lat for c in coords) / n)
    kx = math.cos(lat0) * EARTH_RADIUS_M * math.pi / 180
    ky = EARTH_RADIUS_M * math.pi / 180
    xs = [c.lon * kx for c in coords]
    ys = [c.lat * ky for c in coords]

    keep = [False] * n
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    tol2 = tolerance_m * tolerance_m
    while stack:
        s, e = stack.pop()
        if e <= s + 1:
            continue
        ax, ay, bx, by = xs[s], ys[s], xs[e], ys[e]
        dx, dy = bx - ax, by - ay
        len2 = dx * dx + dy * dy
        best, best_i = -1.0, -1
        for i in range(s + 1, e):
            px, py = xs[i] - ax, ys[i] - ay
            if len2 == 0:
                d2 = px * px + py * py
            else:
                t = max(0.0, min(1.0, (px * dx + py * dy) / len2))
                qx, qy = px - t * dx, py - t * dy
                d2 = qx * qx + qy * qy
            if d2 > best:
                best, best_i = d2, i
        if best > tol2:
            keep[best_i] = True
            stack.append((s, best_i))
            stack.append((best_i, e))
    return [i for i, k in enumerate(keep) if k]


def offset_point(origin: LatLon, bearing_from: LatLon, distance_m: float, side: int) -> LatLon:
    """Point `distance_m` away from `origin`, perpendicular to the direction origin→bearing_from.

    side=+1 is to the left of travel, side=-1 to the right. Uses a local flat approximation,
    which is adequate for picking detour waypoints.
    """
    kx = math.cos(math.radians(origin.lat)) * EARTH_RADIUS_M * math.pi / 180
    ky = EARTH_RADIUS_M * math.pi / 180
    dx = (bearing_from.lon - origin.lon) * kx
    dy = (bearing_from.lat - origin.lat) * ky
    norm = math.hypot(dx, dy) or 1.0
    nx, ny = -dy / norm, dx / norm  # left-hand normal
    return LatLon(
        origin.lat + side * ny * distance_m / ky,
        origin.lon + side * nx * distance_m / kx,
    )


def snap(value: float, step: float) -> float:
    """Snap a coordinate to a fixed grid (shared across requests so caches can be reused)."""
    return round(round(value / step) * step, 6)
