"""Cache-first, batched, parallel forecast lookup for grid cells.

Points are snapped to a fixed lattice before calling this service, so a cell's forecast is
fetched once per cache period and shared by every route, request and user that touches it.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Iterable, Sequence
from concurrent.futures import ThreadPoolExecutor

from django.core.cache import cache

from domain.forecast import HOUR_S, HourlySeries
from domain.geo import snap
from domain.models import LatLon
from integrations.errors import UpstreamError
from integrations.weather.open_meteo import MAX_LOCATIONS_PER_REQUEST, WeatherProvider

logger = logging.getLogger(__name__)

# Checkpoint lattices, finest first. 0.1° (~7 mi) is close to the forecast models' native
# resolution; trips that would need too many cells use 0.25° (~17 mi), the heatmap's lattice, so
# the two share most of their forecasts.
CHECKPOINT_CELL_LADDER_DEG = (0.1, 0.25)
MAX_FINE_CELLS = 120
CACHE_VERSION = "v3"
# Forecasts are shared for 3 hours: the models behind them update every 1-6 hours. They are kept
# for one period more as a fallback for when the provider is down or over quota.
CACHE_PERIOD_S = 3 * HOUR_S
CACHE_TTL_S = 2 * CACHE_PERIOD_S
MAX_PARALLEL_REQUESTS = 4

CellKey = tuple[float, float]


def checkpoint_cell(p: LatLon, cell_deg: float) -> LatLon:
    return LatLon(snap(p.lat, cell_deg), snap(p.lon, cell_deg))


def checkpoint_cell_deg(points: Sequence[LatLon]) -> float:
    """Finest lattice on which these checkpoints stay within the per-trip cell budget."""
    for deg in CHECKPOINT_CELL_LADDER_DEG[:-1]:
        if len({checkpoint_cell(p, deg) for p in points}) <= MAX_FINE_CELLS:
            return deg
    return CHECKPOINT_CELL_LADDER_DEG[-1]


def cell_key(p: LatLon) -> CellKey:
    return (round(p.lat, 4), round(p.lon, 4))


class WeatherService:
    def __init__(self, provider: WeatherProvider) -> None:
        self._provider = provider

    def series_for(self, cells: Iterable[LatLon]) -> dict[CellKey, HourlySeries | None]:
        """Forecast per cell; None for cells whose fetch failed (-> UNKNOWN downstream).

        Raises the upstream error only when *nothing* could be fetched, because a plan made
        entirely of unknowns is useless and the user should simply retry.
        """
        unique = {cell_key(c): c for c in cells}
        if not unique:
            return {}
        period = int(time.time()) // CACHE_PERIOD_S
        cache_keys = {k: self._cache_key(k, period) for k in unique}
        cached = cache.get_many(list(cache_keys.values()))
        result: dict[CellKey, HourlySeries | None] = {}
        missing: list[CellKey] = []
        for k, ck in cache_keys.items():
            if ck in cached:
                result[k] = cached[ck]
            else:
                missing.append(k)

        if missing:
            fetched, errors = self._fetch([unique[k] for k in missing])
            to_cache = {}
            for k, series in zip(missing, fetched, strict=True):
                result[k] = series
                if series is not None:
                    to_cache[cache_keys[k]] = series
            if to_cache:
                cache.set_many(to_cache, timeout=CACHE_TTL_S)
            failed = [k for k in missing if result[k] is None]
            if failed:
                result.update(self._previous_period(failed, period))
            if errors and all(series is None for series in result.values()):
                raise errors[0]
            logger.info(
                "weather cells=%d cached=%d fetched=%d failed_batches=%d",
                len(unique),
                len(unique) - len(missing),
                len(to_cache),
                len(errors),
            )
        return result

    def _previous_period(self, keys: Sequence[CellKey], period: int) -> dict[CellKey, HourlySeries]:
        """Slightly older forecasts, which beat having none."""
        names = {self._cache_key(k, period - 1): k for k in keys}
        return {names[name]: series for name, series in cache.get_many(list(names)).items()}

    def _fetch(
        self, points: Sequence[LatLon]
    ) -> tuple[list[HourlySeries | None], list[UpstreamError]]:
        chunks = [
            list(points[i : i + MAX_LOCATIONS_PER_REQUEST])
            for i in range(0, len(points), MAX_LOCATIONS_PER_REQUEST)
        ]
        out: list[HourlySeries | None] = []
        errors: list[UpstreamError] = []

        def fetch(chunk: list[LatLon]) -> list[HourlySeries | None]:
            try:
                return list(self._provider.hourly(chunk))
            except UpstreamError as exc:
                logger.warning("weather batch failed size=%d error=%s", len(chunk), exc)
                errors.append(exc)
                return [None] * len(chunk)

        with ThreadPoolExecutor(max_workers=min(MAX_PARALLEL_REQUESTS, len(chunks))) as pool:
            for part in pool.map(fetch, chunks):
                out.extend(part)
        return out, errors

    @staticmethod
    def _cache_key(k: CellKey, period: int) -> str:
        return f"wx:{CACHE_VERSION}:{k[0]:.4f}:{k[1]:.4f}:{period}"
