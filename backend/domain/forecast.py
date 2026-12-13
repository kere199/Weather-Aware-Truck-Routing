"""Hourly forecast series, and which forecast hour applies to an ETA.

Wind is instantaneous, so the nearest hour is used. Precipitation at hour T is the total for
the hour ending at T, so the hour that ends after the ETA is used (docs/DECISIONS.md, D10).
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime

from .models import WeatherSample

HOUR_S = 3600


@dataclass(frozen=True, slots=True)
class HourlySeries:
    """Hourly forecast for one location. `start_ts` is the UTC unix time of index 0 (on the hour).

    Precipitation values at hour T are sums over the hour ending at T (Open-Meteo convention).
    """

    start_ts: int
    wind_mph: Sequence[float | None]
    gust_mph: Sequence[float | None]
    rain_in: Sequence[float | None]
    showers_in: Sequence[float | None]
    snow_in: Sequence[float | None]
    wind_dir_deg: Sequence[float | None] = ()  # optional: informational only

    def __post_init__(self) -> None:
        if self.start_ts % HOUR_S:
            raise ValueError("series must start on the hour")
        n = len(self.wind_mph)
        if any(len(s) != n for s in (self.gust_mph, self.rain_in, self.showers_in, self.snow_in)):
            raise ValueError("all hourly arrays must have the same length")
        if self.wind_dir_deg and len(self.wind_dir_deg) != n:
            raise ValueError("wind direction must align with the other hourly arrays")

    def wind_dir(self, i: int) -> float | None:
        return self.wind_dir_deg[i] if self.wind_dir_deg else None

    @property
    def hours(self) -> int:
        return len(self.wind_mph)

    def time_at(self, index: int) -> datetime:
        return datetime.fromtimestamp(self.start_ts + index * HOUR_S, tz=UTC)

    def index_nearest(self, when: datetime) -> int | None:
        i = math.floor((when.timestamp() - self.start_ts) / HOUR_S + 0.5)
        return i if 0 <= i < self.hours else None

    def index_ending_after(self, when: datetime) -> int | None:
        """Index of the hourly accumulation window (T-1h, T] that contains `when`."""
        i = math.ceil((when.timestamp() - self.start_ts) / HOUR_S)
        return i if 0 <= i < self.hours else None

    def rain_rate(self, i: int) -> float | None:
        rain, showers = self.rain_in[i], self.showers_in[i]
        if rain is None and showers is None:
            return None
        return (rain or 0.0) + (showers or 0.0)


def sample_at(series: HourlySeries, eta: datetime) -> WeatherSample | None:
    """Weather the truck meets at `eta`, or None when the ETA is outside the forecast."""
    wi = series.index_nearest(eta)
    pi = series.index_ending_after(eta)
    if wi is None or pi is None:
        return None
    return WeatherSample(
        wind_mph=series.wind_mph[wi],
        gust_mph=series.gust_mph[wi],
        rain_in_hr=series.rain_rate(pi),
        snow_in_hr=series.snow_in[pi],
        wind_valid_at=series.time_at(wi),
        precip_valid_at=series.time_at(pi),
        wind_dir_deg=series.wind_dir(wi),
    )


def sample_hour(series: HourlySeries, index: int) -> WeatherSample:
    """Values stamped at one forecast hour (used for the heatmap frames)."""
    return WeatherSample(
        wind_mph=series.wind_mph[index],
        gust_mph=series.gust_mph[index],
        rain_in_hr=series.rain_rate(index),
        snow_in_hr=series.snow_in[index],
        wind_valid_at=series.time_at(index),
        precip_valid_at=series.time_at(index),
        wind_dir_deg=series.wind_dir(index),
    )
