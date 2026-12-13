"""Heatmap grid along the trip corridor.

Cells sit on a fixed global lattice (multiples of the spacing), so the same cell, and its
cached forecast, is shared by every request whose corridor touches it.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass

from .geo import EARTH_RADIUS_M, cumulative_distances, haversine_m, interpolate_along, snap
from .models import LatLon

SPACING_LADDER_DEG = (0.25, 0.5, 0.75, 1.0, 1.5, 2.0)  # multiples of 0.25 share cached cells
DEFAULT_BUFFER_M = 40_000.0
DEFAULT_MAX_CELLS = 300
_M_PER_DEG_LAT = EARTH_RADIUS_M * math.pi / 180


@dataclass(frozen=True, slots=True)
class CorridorGrid:
    spacing_deg: float
    cells: tuple[LatLon, ...]


def build_grid(
    routes: Sequence[Sequence[LatLon]],
    buffer_m: float = DEFAULT_BUFFER_M,
    max_cells: int = DEFAULT_MAX_CELLS,
) -> CorridorGrid:
    """Lattice cells within `buffer_m` of any route; coarser spacing until <= max_cells."""
    cells: set[tuple[float, float]] = set()
    for spacing in SPACING_LADDER_DEG:
        cells = _cells_for(routes, spacing, max(buffer_m, spacing * _M_PER_DEG_LAT / 2))
        if len(cells) <= max_cells:
            return CorridorGrid(spacing, _ordered(cells))
    # Extremely long corridors: keep the coarsest grid, thinned deterministically.
    ordered = _ordered(cells)
    step = math.ceil(len(ordered) / max_cells)
    return CorridorGrid(SPACING_LADDER_DEG[-1], ordered[::step])


def _ordered(cells: set[tuple[float, float]]) -> tuple[LatLon, ...]:
    return tuple(LatLon(lat, lon) for lat, lon in sorted(cells))


def _cells_for(
    routes: Sequence[Sequence[LatLon]], spacing: float, buffer_m: float
) -> set[tuple[float, float]]:
    out: set[tuple[float, float]] = set()
    sample_every = spacing * _M_PER_DEG_LAT / 2  # dense enough not to skip lattice rows
    reach_lat = math.ceil(buffer_m / (spacing * _M_PER_DEG_LAT)) + 1
    for coords in routes:
        if len(coords) < 2:
            continue
        cum = cumulative_distances(coords)
        n = max(1, math.ceil(cum[-1] / sample_every))
        for k in range(n + 1):
            p, _ = interpolate_along(coords, cum, cum[-1] * k / n)
            m_per_deg_lon = max(1.0, _M_PER_DEG_LAT * math.cos(math.radians(p.lat)))
            reach_lon = math.ceil(buffer_m / (spacing * m_per_deg_lon)) + 1
            base_lat, base_lon = snap(p.lat, spacing), snap(p.lon, spacing)
            for i in range(-reach_lat, reach_lat + 1):
                lat = round(base_lat + i * spacing, 6)
                if not -85 <= lat <= 85:
                    continue
                for j in range(-reach_lon, reach_lon + 1):
                    lon = round(base_lon + j * spacing, 6)
                    if (lat, lon) in out:
                        continue
                    if haversine_m(p, LatLon(lat, lon)) <= buffer_m:
                        out.add((lat, lon))
    return out
