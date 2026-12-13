"""OpenRouteService (HeiGIT) truck routing adapter: `driving-hgv` profile."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from domain.models import LatLon, SnappedPoint
from domain.timeline import TimedSpan

from ..errors import UpstreamBadResponse
from ..http import HttpClient
from .base import ProviderRoute

SERVICE = "routing"
DIRECTIONS_PATH = "/v2/directions/driving-hgv/geojson"
SNAP_PATH = "/v2/snap/driving-hgv"
SNAP_RADIUS_M = 350  # the provider looks no further, whatever is asked
NATIVE_ALTERNATIVES_MAX_M = 100_000  # provider limit (error 2004 above this)


# --- Response schema (only the fields we use; extra fields are ignored) ---
class _Model(BaseModel):
    model_config = ConfigDict(extra="ignore", frozen=True)


class _Step(_Model):
    distance: float = 0.0
    duration: float = 0.0
    name: str = ""
    way_points: tuple[int, int]


class _Segment(_Model):
    steps: list[_Step] = Field(default_factory=list)


class _Summary(_Model):
    distance: float = 0.0
    duration: float = 0.0


class _Properties(_Model):
    summary: _Summary
    segments: list[_Segment] = Field(default_factory=list)


class _Geometry(_Model):
    coordinates: list[tuple[float, float]] = Field(min_length=2)


class _Feature(_Model):
    geometry: _Geometry
    properties: _Properties


class _Response(_Model):
    features: list[_Feature] = Field(min_length=1)


class _Snapped(_Model):
    location: tuple[float, float]
    name: str = ""


class _SnapResponse(_Model):
    locations: list[_Snapped | None]


class OrsRoutingProvider:
    def __init__(self, client: HttpClient) -> None:
        self._client = client

    def route(
        self,
        waypoints: Sequence[LatLon],
        gross_weight_t: float,
        alternatives: int = 1,
    ) -> list[ProviderRoute]:
        body: dict[str, object] = {
            "coordinates": [[p.lon, p.lat] for p in waypoints],
            # As far as the provider allows (350 m), for places set back from the road.
            "radiuses": [-1] * len(waypoints),
            "instructions": True,
            "units": "m",
            "preference": "recommended",
            "options": {"profile_params": {"restrictions": {"weight": round(gross_weight_t, 1)}}},
        }
        if alternatives > 1:
            body["alternative_routes"] = {
                "target_count": alternatives,
                "share_factor": 0.6,
                "weight_factor": 1.6,
            }
        raw = self._client.post(DIRECTIONS_PATH, json=body)
        try:
            parsed = _Response.model_validate(raw)
        except ValidationError as exc:
            raise UpstreamBadResponse(
                SERVICE, f"unexpected directions payload: {exc.error_count()} errors"
            ) from exc
        return [_to_route(f) for f in parsed.features]

    def snap(self, points: Sequence[LatLon]) -> list[SnappedPoint | None]:
        body = {"locations": [[p.lon, p.lat] for p in points], "radius": SNAP_RADIUS_M}
        raw = self._client.post(SNAP_PATH, json=body)
        try:
            found = _SnapResponse.model_validate(raw).locations
        except ValidationError as exc:
            raise UpstreamBadResponse(SERVICE, "unexpected snap payload") from exc
        if len(found) != len(points):
            raise UpstreamBadResponse(SERVICE, "snap location count mismatch")
        return [
            None if s is None else SnappedPoint(LatLon(s.location[1], s.location[0]), s.name)
            for s in found
        ]


def _to_route(feature: _Feature) -> ProviderRoute:
    coords = tuple(LatLon(lat=lat, lon=lon) for lon, lat in feature.geometry.coordinates)
    spans: list[TimedSpan] = []
    road_m: dict[str, float] = defaultdict(float)
    for segment in feature.properties.segments:
        for step in segment.steps:
            start, end = step.way_points
            if end > start:
                spans.append(TimedSpan(start, end, step.duration))
            # ORS joins several names for one step ("Main St, US 87, US 287"): count each.
            for name in {n.strip() for n in step.name.split(",")}:
                if name and name != "-":
                    road_m[name] += step.distance
    roads = tuple(name for name, _ in sorted(road_m.items(), key=lambda kv: -kv[1]))
    return ProviderRoute(
        coords=coords,
        spans=tuple(spans),
        distance_m=feature.properties.summary.distance,
        duration_s=feature.properties.summary.duration,
        road_names=roads,
    )
