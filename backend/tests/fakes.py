"""Deterministic in-memory providers for service and API tests."""

from __future__ import annotations

import itertools
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field

from domain.forecast import HOUR_S, HourlySeries
from domain.geo import haversine_m
from domain.models import LatLon, SnappedPoint
from domain.timeline import TimedSpan
from domain.units import mph_to_mps
from integrations.errors import UpstreamError, UpstreamRateLimited
from integrations.geocoding.pelias import Place
from integrations.providers import Providers
from integrations.routing.base import ProviderRoute

POINTS_PER_LEG = 60
FAKE_SPEED_MPS = mph_to_mps(55)


def _leg(a: LatLon, b: LatLon, n: int = POINTS_PER_LEG) -> list[LatLon]:
    return [
        LatLon(a.lat + (b.lat - a.lat) * i / n, a.lon + (b.lon - a.lon) * i / n)
        for i in range(n + 1)
    ]


@dataclass
class FakeRouting:
    """Straight-line legs through the given waypoints at a constant 55 mph."""

    fail_with: UpstreamError | None = None
    fail_detours_with: UpstreamError | None = None
    calls: list[list[LatLon]] = field(default_factory=list)

    def route(
        self, waypoints: Sequence[LatLon], gross_weight_t: float, alternatives: int = 1
    ) -> list[ProviderRoute]:
        self.calls.append(list(waypoints))
        if self.fail_with:
            raise self.fail_with
        if self.fail_detours_with and len(waypoints) > 2:
            raise self.fail_detours_with
        coords: list[LatLon] = []
        for a, b in itertools.pairwise(waypoints):
            leg = _leg(a, b)
            coords.extend(leg if not coords else leg[1:])
        spans, dist = [], 0.0
        for i in range(len(coords) - 1):
            d = haversine_m(coords[i], coords[i + 1])
            dist += d
            spans.append(TimedSpan(i, i + 1, d / FAKE_SPEED_MPS))
        names = ("I-Fake" if len(waypoints) == 2 else f"US-{len(self.calls)}",)
        return [
            ProviderRoute(
                coords=tuple(coords),
                spans=tuple(spans),
                distance_m=dist,
                duration_s=sum(s.duration_s for s in spans),
                road_names=names,
            )
        ]

    def snap(self, points: Sequence[LatLon]) -> list[SnappedPoint | None]:
        """Open terrain: every point is on an unnamed road."""
        return [SnappedPoint(p) for p in points]


WeatherFn = Callable[[LatLon, int], tuple[float, float, float]]  # -> wind mph, rain, snow


def calm(_p: LatLon, _ts: int) -> tuple[float, float, float]:
    return (5.0, 0.0, 0.0)


@dataclass
class FakeWeather:
    fn: WeatherFn = calm
    hours: int = 242
    calls: int = 0
    requested: int = 0
    fail_after: int | None = None  # number of requests answered before failing

    def hourly(self, points: Sequence[LatLon]) -> list[HourlySeries]:
        if self.fail_after is not None and self.calls >= self.fail_after:
            raise UpstreamRateLimited("weather", 60)
        self.calls += 1
        self.requested += len(points)
        start = int(time.time()) // HOUR_S * HOUR_S - 2 * HOUR_S
        out = []
        for p in points:
            values = [self.fn(p, start + h * HOUR_S) for h in range(self.hours)]
            out.append(
                HourlySeries(
                    start_ts=start,
                    wind_mph=[v[0] for v in values],
                    gust_mph=[v[0] * 1.4 for v in values],
                    rain_in=[v[1] for v in values],
                    showers_in=[0.0] * self.hours,
                    snow_in=[v[2] for v in values],
                    wind_dir_deg=[225.0] * self.hours,
                )
            )
        return out


@dataclass
class FakeGeocoder:
    calls: int = 0

    def suggest(self, text: str, limit: int = 6) -> list[Place]:
        self.calls += 1
        return [Place(f"{text.title()}, CO, USA", LatLon(39.74, -104.99), "city")][:limit]

    def reverse(self, position: LatLon) -> Place | None:
        self.calls += 1
        if not (24 < position.lat < 72):  # pretend: nothing outside North America
            return None
        return Place("Hotel Adolphus, Dallas, TX, USA", position, "place")


def fake_providers(
    routing: FakeRouting | None = None,
    weather: FakeWeather | None = None,
    geocoder: FakeGeocoder | None = None,
) -> Providers:
    return Providers(
        routing=routing or FakeRouting(),
        geocoder=geocoder or FakeGeocoder(),
        weather=weather or FakeWeather(),
    )
