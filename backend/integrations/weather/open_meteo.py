"""Open-Meteo hourly forecast adapter (multi-location requests)."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any, Protocol

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from domain.forecast import HOUR_S, HourlySeries
from domain.models import LatLon

from ..errors import UpstreamBadResponse
from ..http import HttpClient

SERVICE = "weather"
FREE_BASE_URL = "https://api.open-meteo.com"
COMMERCIAL_BASE_URL = "https://customer-api.open-meteo.com"
MAX_LOCATIONS_PER_REQUEST = 100
HOURLY_VARS = "wind_speed_10m,wind_gusts_10m,wind_direction_10m,rain,showers,snowfall"

# One fixed window for every request so cached series are interchangeable:
# 2 past hours (departures "now") + 11 days ahead: a departure up to 7 days out plus the longest
# timeline (96 h, see services.plan_trip), plus the time a series may sit in the cache. Stays
# under the provider's 2-week mark, beyond which a request counts as several calls.
PAST_HOURS = 2
FORECAST_HOURS = 272


class WeatherProvider(Protocol):
    def hourly(self, points: Sequence[LatLon]) -> list[HourlySeries]:
        """One series per point, same order. Must cover PAST_HOURS + FORECAST_HOURS."""
        ...


class _Hourly(BaseModel):
    model_config = ConfigDict(extra="ignore")

    time: list[int] = Field(min_length=1)
    wind_speed_10m: list[float | None]
    wind_gusts_10m: list[float | None]
    rain: list[float | None]
    showers: list[float | None]
    snowfall: list[float | None]
    wind_direction_10m: list[float | None] | None = None  # optional, display only

    @model_validator(mode="after")
    def _aligned(self) -> _Hourly:
        n = len(self.time)
        arrays = (self.wind_speed_10m, self.wind_gusts_10m, self.rain, self.showers, self.snowfall)
        if any(len(a) != n for a in arrays) or (
            self.wind_direction_10m is not None and len(self.wind_direction_10m) != n
        ):
            raise ValueError("hourly arrays are misaligned")
        if self.time[0] % HOUR_S or any(
            b - a != HOUR_S for a, b in zip(self.time, self.time[1:], strict=False)
        ):
            raise ValueError("hourly timestamps are not contiguous hours")
        return self


class _Location(BaseModel):
    model_config = ConfigDict(extra="ignore")
    hourly: _Hourly


class OpenMeteoProvider:
    def __init__(self, client: HttpClient, api_key: str = "") -> None:
        self._client = client
        self._api_key = api_key

    def hourly(self, points: Sequence[LatLon]) -> list[HourlySeries]:
        if not points:
            return []
        if len(points) > MAX_LOCATIONS_PER_REQUEST:
            raise ValueError(f"at most {MAX_LOCATIONS_PER_REQUEST} locations per request")
        params: dict[str, Any] = {
            "latitude": ",".join(f"{p.lat:.4f}" for p in points),
            "longitude": ",".join(f"{p.lon:.4f}" for p in points),
            "hourly": HOURLY_VARS,
            "wind_speed_unit": "mph",
            "precipitation_unit": "inch",
            "timezone": "GMT",
            "timeformat": "unixtime",
            "past_hours": PAST_HOURS,
            "forecast_hours": FORECAST_HOURS,
            "cell_selection": "land",
        }
        if self._api_key:
            params["apikey"] = self._api_key
        raw = self._client.get("/v1/forecast", params=params)
        items = raw if isinstance(raw, list) else [raw]  # single location -> bare object
        if len(items) != len(points):
            raise UpstreamBadResponse(SERVICE, "location count mismatch")
        try:
            locations = [_Location.model_validate(item) for item in items]
        except ValidationError as exc:
            raise UpstreamBadResponse(SERVICE, "unexpected forecast payload") from exc
        return [
            HourlySeries(
                start_ts=loc.hourly.time[0],
                wind_mph=loc.hourly.wind_speed_10m,
                gust_mph=loc.hourly.wind_gusts_10m,
                rain_in=loc.hourly.rain,
                showers_in=loc.hourly.showers,
                snow_in=loc.hourly.snowfall,
                wind_dir_deg=loc.hourly.wind_direction_10m or (),
            )
            for loc in locations
        ]
