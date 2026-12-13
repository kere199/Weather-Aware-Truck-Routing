from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol

from domain.models import LatLon, SnappedPoint
from domain.timeline import TimedSpan


@dataclass(frozen=True, slots=True)
class ProviderRoute:
    """A route as returned by a provider, already in domain types."""

    coords: tuple[LatLon, ...]
    spans: tuple[TimedSpan, ...]
    distance_m: float
    duration_s: float
    road_names: tuple[str, ...]  # names from the directions, longest first (often incomplete)


class RoutingProvider(Protocol):
    def route(
        self,
        waypoints: Sequence[LatLon],
        gross_weight_t: float,
        alternatives: int = 1,
    ) -> list[ProviderRoute]:
        """Truck route through `waypoints` (origin, optional vias, destination).

        `alternatives` > 1 asks for provider-native alternatives (only valid for short trips).
        """
        ...

    def snap(self, points: Sequence[LatLon]) -> list[SnappedPoint | None]:
        """Nearest truck-accessible road for each point, None where there is none close by."""
        ...
