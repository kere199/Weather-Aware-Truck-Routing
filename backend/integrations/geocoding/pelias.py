"""Place search via HeiGIT's Pelias geocoder (same key as routing)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Protocol

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from domain.models import LatLon

from ..errors import UpstreamBadResponse
from ..http import HttpClient

SERVICE = "geocoding"
COUNTRIES = "US,CA"  # truck rules, units and road network assume North America

# Pelias "layer" -> what we tell the user the suggestion is.
_KINDS = {
    "address": "address",
    "street": "street",
    "venue": "place",
    "postalcode": "postal code",
    "neighborhood": "area",
    "borough": "area",
    "locality": "city",
    "localadmin": "city",
    "county": "county",
    "region": "state",
}


@dataclass(frozen=True, slots=True)
class Place:
    label: str
    position: LatLon
    kind: str = "place"


class Geocoder(Protocol):
    def suggest(self, text: str, limit: int = 6) -> list[Place]: ...
    def reverse(self, position: LatLon) -> Place | None: ...


class _Model(BaseModel):
    model_config = ConfigDict(extra="ignore", frozen=True)


class _Geometry(_Model):
    coordinates: tuple[float, float]


class _Props(_Model):
    label: str = ""
    layer: str = ""


class _Feature(_Model):
    geometry: _Geometry
    properties: _Props


class _Response(_Model):
    features: list[_Feature] = Field(default_factory=list)


class PeliasGeocoder:
    def __init__(self, client: HttpClient) -> None:
        self._client = client

    def suggest(self, text: str, limit: int = 6) -> list[Place]:
        return self._query("/v1/autocomplete", {"text": text}, limit)

    def reverse(self, position: LatLon) -> Place | None:
        found = self._query(
            "/v1/reverse", {"point.lat": position.lat, "point.lon": position.lon}, 1
        )
        return found[0] if found else None

    def _query(self, path: str, params: dict[str, Any], limit: int) -> list[Place]:
        raw = self._client.get(
            path, params={**params, "boundary.country": COUNTRIES, "size": limit}
        )
        try:
            parsed = _Response.model_validate(raw)
        except ValidationError as exc:
            raise UpstreamBadResponse(SERVICE, "unexpected geocoder payload") from exc
        return [
            Place(
                label=f.properties.label[:200],
                position=LatLon(lat=f.geometry.coordinates[1], lon=f.geometry.coordinates[0]),
                kind=_KINDS.get(f.properties.layer, "place"),
            )
            for f in parsed.features
            if f.properties.label
        ]
