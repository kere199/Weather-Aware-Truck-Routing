"""Input validation. Everything a client sends is bounded and checked here."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from rest_framework import serializers

from domain.checkpoints import ALLOWED_INTERVALS_MI
from domain.geo import haversine_m
from domain.models import LatLon

MAX_LOAD_LB = 80_000  # US federal gross vehicle weight limit
DEPARTURE_PAST_SLACK = timedelta(minutes=15)
DEPARTURE_MAX_AHEAD = timedelta(days=7)
MIN_TRIP_M = 1_609.344


class StrictSerializer(serializers.Serializer[Any]):
    """Rejects unknown fields instead of silently ignoring them."""

    def to_internal_value(self, data: Any) -> Any:
        if isinstance(data, dict):
            unknown = set(data) - set(self.fields)
            if unknown:
                raise serializers.ValidationError(
                    {name: ["Unknown field."] for name in sorted(unknown)}
                )
        return super().to_internal_value(data)


# Generous box around the US and Canada (Hawaii to Newfoundland). It bounds what a request can
# ask of the providers; the routing service has the final word on what is drivable.
SERVICE_AREA = {"lat": (18.0, 72.0), "lon": (-170.0, -52.0)}


class PlaceSerializer(StrictSerializer):
    # DRF's metaclass pops declared fields off the class, so shadowing Field.label is safe.
    label = serializers.CharField(  # type: ignore[assignment]
        max_length=200, required=False, allow_blank=True, default=""
    )
    lat = serializers.FloatField(min_value=-90, max_value=90)
    lon = serializers.FloatField(min_value=-180, max_value=180)

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        for axis, (low, high) in SERVICE_AREA.items():
            if not low <= attrs[axis] <= high:
                raise serializers.ValidationError("Only places in the US and Canada are supported.")
        return attrs


class AwareDateTimeField(serializers.Field[datetime, str, str, Any]):
    """ISO-8601 datetime that must carry a UTC offset (no ambiguous local times)."""

    default_error_messages = {  # noqa: RUF012
        "invalid": "Use ISO-8601 with a timezone offset, e.g. 2026-12-12T08:00:00-06:00.",
        "naive": "The datetime must include a timezone offset.",
    }

    def to_internal_value(self, data: Any) -> datetime:
        if not isinstance(data, str) or len(data) > 40:
            self.fail("invalid")
        try:
            value = datetime.fromisoformat(data)
        except ValueError:
            self.fail("invalid")
        if value.tzinfo is None:
            self.fail("naive")
        try:
            return value.astimezone(UTC)
        except OverflowError:  # year 1 or 9999 shifted past the representable range
            self.fail("invalid")

    def to_representation(self, value: datetime) -> str:
        return value.isoformat()


class TripPlanRequestSerializer(StrictSerializer):
    origin = PlaceSerializer()
    destination = PlaceSerializer()
    departure_time = AwareDateTimeField()
    load_weight_lb = serializers.FloatField(min_value=1, max_value=MAX_LOAD_LB)
    checkpoint_interval_mi = serializers.ChoiceField(choices=list(ALLOWED_INTERVALS_MI))
    hos_enabled = serializers.BooleanField(required=False, default=True)

    def validate_departure_time(self, value: datetime) -> datetime:
        now = datetime.now(UTC)
        if value < now - DEPARTURE_PAST_SLACK:
            raise serializers.ValidationError("Departure cannot be in the past.")
        if value > now + DEPARTURE_MAX_AHEAD:
            raise serializers.ValidationError(
                "Departure must be within the next 7 days (forecast horizon)."
            )
        return value

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        o, d = attrs["origin"], attrs["destination"]
        if haversine_m(LatLon(o["lat"], o["lon"]), LatLon(d["lat"], d["lon"])) < MIN_TRIP_M:
            raise serializers.ValidationError(
                {"destination": ["Destination must be at least 1 mile from the origin."]}
            )
        return attrs


class SuggestQuerySerializer(StrictSerializer):
    q = serializers.CharField(min_length=2, max_length=120, trim_whitespace=True)


class ReverseQuerySerializer(StrictSerializer):
    lat = serializers.FloatField(min_value=-90, max_value=90)
    lon = serializers.FloatField(min_value=-180, max_value=180)
