"""Corridor heatmap: forecast + risk for every grid cell at every slider hour.

The payload is columnar ([hour][cell]) so the browser can switch hours without any
reshaping, and the risk uses the same engine and load weight as the checkpoints.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta

from django.core.cache import cache

from domain import risk
from domain.corridor import build_grid
from domain.forecast import HOUR_S, sample_hour
from integrations.providers import get_providers

from . import plan_store
from .plan_trip import frame_start_for
from .weather import WeatherService, cell_key

UNKNOWN = -1
CACHE_TTL_S = 30 * 60


@dataclass(frozen=True, slots=True)
class Heatmap:
    frame_start: datetime
    times: tuple[datetime, ...]
    spacing_deg: float
    lats: tuple[float, ...]
    lons: tuple[float, ...]
    risk: tuple[tuple[int, ...], ...]  # [hour][cell], RiskLevel value or -1 (unknown)
    wind_mph: tuple[tuple[float | None, ...], ...]
    rain_in_hr: tuple[tuple[float | None, ...], ...]
    snow_in_hr: tuple[tuple[float | None, ...], ...]
    wind_dir_deg: tuple[tuple[int | None, ...], ...]
    complete: bool  # False when some cells could not be fetched; worth asking again


def build_heatmap(plan_id: str) -> Heatmap:
    key = f"heatmap:v4:{plan_id}"
    cached: Heatmap | None = cache.get(key)
    if cached is not None:
        return cached

    stored = plan_store.load(plan_id)
    grid = build_grid(stored.route_geometries)
    forecasts = WeatherService(get_providers().weather).series_for(grid.cells)
    frame_start = frame_start_for(stored.departure)
    start_ts = int(frame_start.timestamp())

    risk_rows, wind_rows, rain_rows, snow_rows, dir_rows = [], [], [], [], []
    frames = stored.timeline_hours + 1
    for h in range(frames):
        frame_ts = start_ts + h * HOUR_S
        r_row: list[int] = []
        w_row: list[float | None] = []
        p_row: list[float | None] = []
        s_row: list[float | None] = []
        d_row: list[int | None] = []
        for cell in grid.cells:
            series = forecasts.get(cell_key(cell))
            idx = None if series is None else (frame_ts - series.start_ts) // HOUR_S
            if series is None or idx is None or not 0 <= idx < series.hours:
                r_row.append(UNKNOWN)
                w_row.append(None)
                p_row.append(None)
                s_row.append(None)
                d_row.append(None)
                continue
            sample = sample_hour(series, idx)
            level = risk.assess(sample, stored.load_lb).level
            r_row.append(UNKNOWN if level is None else int(level))
            w_row.append(_round(sample.wind_mph, 1))
            p_row.append(_round(sample.rain_in_hr, 2))
            s_row.append(_round(sample.snow_in_hr, 2))
            d_row.append(None if sample.wind_dir_deg is None else round(sample.wind_dir_deg))
        risk_rows.append(tuple(r_row))
        wind_rows.append(tuple(w_row))
        rain_rows.append(tuple(p_row))
        snow_rows.append(tuple(s_row))
        dir_rows.append(tuple(d_row))

    heatmap = Heatmap(
        frame_start=frame_start,
        times=tuple(frame_start + timedelta(hours=h) for h in range(frames)),
        spacing_deg=grid.spacing_deg,
        lats=tuple(c.lat for c in grid.cells),
        lons=tuple(c.lon for c in grid.cells),
        risk=tuple(risk_rows),
        wind_mph=tuple(wind_rows),
        rain_in_hr=tuple(rain_rows),
        snow_in_hr=tuple(snow_rows),
        wind_dir_deg=tuple(dir_rows),
        complete=all(series is not None for series in forecasts.values()),
    )
    if heatmap.complete:
        cache.set(key, heatmap, timeout=CACHE_TTL_S)
    return heatmap


def _round(v: float | None, digits: int) -> float | None:
    return None if v is None else round(v, digits)
