"""Composition root for third-party adapters: the only place concrete providers are built.

Services depend on the Protocols; tests swap in fakes via `override_providers`.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass

import httpx
from django.conf import settings

from .geocoding.pelias import Geocoder, PeliasGeocoder
from .http import HttpClient, shared_client
from .routing.base import RoutingProvider
from .routing.ors import OrsRoutingProvider
from .weather.open_meteo import (
    COMMERCIAL_BASE_URL,
    FREE_BASE_URL,
    OpenMeteoProvider,
    WeatherProvider,
)

HEIGIT_BASE_URL = "https://api.heigit.org"


@dataclass(frozen=True, slots=True)
class Providers:
    routing: RoutingProvider
    geocoder: Geocoder
    weather: WeatherProvider


def _heigit_client(service: str, path: str, accept: str = "application/json") -> HttpClient:
    # The key travels in the Authorization header, never in URLs (which end up in logs).
    return HttpClient(
        service,
        f"{HEIGIT_BASE_URL}{path}",
        headers={"Authorization": settings.ORS_API_KEY, "Accept": accept},
        timeout=httpx.Timeout(12.0, connect=3.0),  # long truck routes take a few seconds
        retries=1,
    )


def _build() -> Providers:
    weather_base = COMMERCIAL_BASE_URL if settings.OPEN_METEO_API_KEY else FREE_BASE_URL
    return Providers(
        routing=OrsRoutingProvider(
            shared_client(
                "ors",
                lambda: _heigit_client(
                    "routing", "/openrouteservice", accept="application/geo+json, application/json"
                ),
            )
        ),
        geocoder=PeliasGeocoder(
            shared_client("pelias", lambda: _heigit_client("geocoding", "/pelias"))
        ),
        weather=OpenMeteoProvider(
            shared_client("open-meteo", lambda: HttpClient("weather", weather_base)),
            api_key=settings.OPEN_METEO_API_KEY,
        ),
    )


_override: Providers | None = None
_default: Providers | None = None


def get_providers() -> Providers:
    global _default
    if _override is not None:
        return _override
    if _default is None:
        _default = _build()
    return _default


@contextmanager
def override_providers(providers: Providers) -> Iterator[None]:
    global _override
    previous, _override = _override, providers
    try:
        yield
    finally:
        _override = previous
