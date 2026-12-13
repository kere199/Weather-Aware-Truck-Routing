"""Domain value objects. Immutable, framework-free, and independent of any provider format."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from enum import IntEnum, StrEnum

# Above this share of a route without forecast, its known risk says too little about it.
MAX_UNKNOWN_SHARE = 0.10


class RiskLevel(IntEnum):
    """Ordered risk scale. The integer value doubles as the numeric score for averaging."""

    LOW = 0
    MODERATE = 1
    HIGH = 2
    SEVERE = 3
    NO_TRAVEL = 4

    @property
    def label(self) -> str:
        return self.name.lower()


class Factor(StrEnum):
    WIND = "wind"
    RAIN = "rain"
    SNOW = "snow"


class UnknownReason(StrEnum):
    MISSING_DATA = "missing_data"
    BEYOND_FORECAST = "beyond_forecast_horizon"


@dataclass(frozen=True, slots=True)
class LatLon:
    lat: float
    lon: float


@dataclass(frozen=True, slots=True)
class SnappedPoint:
    """A location moved onto the nearest road, with that road's name ("" if unnamed)."""

    position: LatLon
    road_name: str = ""


@dataclass(frozen=True, slots=True)
class RoutePath:
    """A route geometry with distance and driving time known at every vertex.

    `cum_dist_m[i]` / `cum_drive_s[i]` are the distance and pure driving time from the origin
    to vertex i. Both start at 0 and are non-decreasing.
    """

    coords: tuple[LatLon, ...]
    cum_dist_m: tuple[float, ...]
    cum_drive_s: tuple[float, ...]

    def __post_init__(self) -> None:
        n = len(self.coords)
        if n < 2 or len(self.cum_dist_m) != n or len(self.cum_drive_s) != n:
            raise ValueError("RoutePath needs >= 2 vertices and aligned cumulative arrays")

    @property
    def distance_m(self) -> float:
        return self.cum_dist_m[-1]

    @property
    def drive_s(self) -> float:
        return self.cum_drive_s[-1]


class StopKind(StrEnum):
    BREAK_30M = "break_30m"
    REST_10H = "rest_10h"


@dataclass(frozen=True, slots=True)
class Stop:
    """A mandatory stop that begins after `at_drive_s` seconds of driving."""

    kind: StopKind
    at_drive_s: float
    duration_s: float


@dataclass(frozen=True, slots=True)
class WeatherSample:
    """Forecast values valid for one checkpoint at its ETA. None = not available."""

    wind_mph: float | None
    gust_mph: float | None
    rain_in_hr: float | None
    snow_in_hr: float | None
    wind_valid_at: datetime | None = None
    precip_valid_at: datetime | None = None
    wind_dir_deg: float | None = None  # direction the wind blows FROM (meteorological)


@dataclass(frozen=True, slots=True)
class RiskAssessment:
    """Result of applying the risk table and load rules to one weather sample."""

    level: RiskLevel | None  # None = UNKNOWN
    wind: RiskLevel | None
    rain: RiskLevel | None
    snow: RiskLevel | None
    drivers: tuple[Factor, ...] = ()
    load_rule_applied: str | None = None
    unknown_reason: UnknownReason | None = None  # also set when only some factors are missing


@dataclass(frozen=True, slots=True)
class Checkpoint:
    index: int
    distance_m: float
    position: LatLon
    eta: datetime
    # Stretch of road this checkpoint represents: [segment_start_m, segment_end_m].
    segment_start_m: float
    segment_end_m: float

    @property
    def segment_m(self) -> float:
        return self.segment_end_m - self.segment_start_m


@dataclass(frozen=True, slots=True)
class AssessedCheckpoint:
    checkpoint: Checkpoint
    weather: WeatherSample
    risk: RiskAssessment


@dataclass(frozen=True, slots=True)
class RiskSegment:
    start_m: float
    end_m: float
    level: RiskLevel | None


@dataclass(frozen=True, slots=True)
class RouteStats:
    distance_m: float
    drive_s: float
    stop_s: float
    miles_by_level: dict[str, float]  # keys: RiskLevel labels + "unknown"
    avg_risk: float | None  # distance-weighted over known miles; None if nothing is known
    max_level: RiskLevel | None
    segments: tuple[RiskSegment, ...] = field(default_factory=tuple)

    @property
    def total_s(self) -> float:
        return self.drive_s + self.stop_s

    @property
    def unknown_share(self) -> float:
        total = sum(self.miles_by_level.values())
        return self.miles_by_level.get("unknown", 0.0) / total if total else 0.0

    @property
    def is_unverified(self) -> bool:
        """Too much of the route has no forecast to call it safe."""
        return self.unknown_share > MAX_UNKNOWN_SHARE
