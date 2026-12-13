"""IANA timezone of a coordinate, so times can be shown in the truck's local time.

Offline lookup (no network): `tzfpy` ships the timezone boundary polygons. Results are memoized
on a ~1 km grid because neighboring checkpoints almost always share a zone.
"""

from __future__ import annotations

from functools import lru_cache

from tzfpy import get_tz

from .models import LatLon

UTC_NAME = "UTC"


def timezone_at(p: LatLon) -> str:
    return _lookup(round(p.lat, 2), round(p.lon, 2))


@lru_cache(maxsize=16_384)
def _lookup(lat: float, lon: float) -> str:
    name = get_tz(lon, lat)  # note: (lon, lat) order
    return name or UTC_NAME
