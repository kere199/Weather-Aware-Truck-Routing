import hashlib
from typing import Any
from uuid import UUID

from django.core.cache import cache
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from domain.geo import haversine_m
from domain.models import LatLon
from domain.timezones import timezone_at
from integrations.geocoding.pelias import Place as GeoPlace
from integrations.providers import get_providers
from services.heatmap import build_heatmap
from services.plan_trip import Place, TripRequest, plan_trip

from .presenters import present_heatmap, present_plan
from .serializers import ReverseQuerySerializer, SuggestQuerySerializer, TripPlanRequestSerializer
from .throttles import HeatmapThrottle, PlanBurstThrottle, PlanDailyThrottle, SuggestThrottle

SUGGEST_CACHE_TTL_S = 24 * 3600
SAME_PLACE_M = 200.0


def _present_place(p: GeoPlace) -> dict[str, Any]:
    return {
        "label": p.label,
        "kind": p.kind,
        "lat": p.position.lat,
        "lon": p.position.lon,
        "tz": timezone_at(p.position),
    }


def _describe_point(point: LatLon, nearest: GeoPlace | None) -> GeoPlace:
    """Name a clicked point without moving it: the geocoder may only know a town miles away."""
    if nearest is None:
        return GeoPlace(f"{point.lat:.4f}, {point.lon:.4f}", point, "coordinates")
    if haversine_m(point, nearest.position) <= SAME_PLACE_M:
        return GeoPlace(nearest.label, point, nearest.kind)
    return GeoPlace(f"Near {nearest.label}", point, "coordinates")


class HealthView(APIView):
    """Liveness probe. Reports cache reachability without failing the probe on it."""

    throttle_classes = ()  # never throttle health checks

    @extend_schema(responses={200: OpenApiTypes.OBJECT})
    def get(self, request: Request) -> Response:
        try:
            cache.set("health:ping", "1", timeout=5)
            cache_ok = cache.get("health:ping") == "1"
        except Exception:  # pragma: no cover - defensive: cache backend errors
            cache_ok = False
        return Response({"status": "ok", "cache": "ok" if cache_ok else "degraded"})


class PlaceSuggestView(APIView):
    """Autocomplete for origin/destination (US & Canada). Proxied so the key stays server-side."""

    throttle_classes = (SuggestThrottle,)

    @extend_schema(
        parameters=[OpenApiParameter("q", str, required=True, description="2-120 characters")],
        responses={200: OpenApiTypes.OBJECT},
    )
    def get(self, request: Request) -> Response:
        query = SuggestQuerySerializer(data=request.query_params.dict())
        query.is_valid(raise_exception=True)
        text = " ".join(query.validated_data["q"].lower().split())
        key = "suggest:v2:" + hashlib.sha256(text.encode()).hexdigest()[:32]
        results: list[dict[str, Any]] | None = cache.get(key)
        if results is None:
            results = [_present_place(p) for p in get_providers().geocoder.suggest(text)]
            cache.set(key, results, timeout=SUGGEST_CACHE_TTL_S)
        return Response({"results": results})


class PlaceReverseView(APIView):
    """Nearest address/place for a clicked map point (used to set origin or destination)."""

    throttle_classes = (SuggestThrottle,)

    @extend_schema(
        parameters=[
            OpenApiParameter("lat", float, required=True),
            OpenApiParameter("lon", float, required=True),
        ],
        responses={200: OpenApiTypes.OBJECT},
    )
    def get(self, request: Request) -> Response:
        query = ReverseQuerySerializer(data=request.query_params.dict())
        query.is_valid(raise_exception=True)
        point = LatLon(round(query.validated_data["lat"], 4), round(query.validated_data["lon"], 4))
        key = f"reverse:v2:{point.lat:.4f}:{point.lon:.4f}"
        result: dict[str, Any] | None = cache.get(key)
        if result is None:
            result = _present_place(_describe_point(point, get_providers().geocoder.reverse(point)))
            cache.set(key, result, timeout=SUGGEST_CACHE_TTL_S)
        return Response({"result": result})


class TripPlanView(APIView):
    """Plan a trip: 3 routes, ETA-based checkpoint weather, risk, and a recommendation."""

    throttle_classes = (PlanBurstThrottle, PlanDailyThrottle)

    @extend_schema(request=TripPlanRequestSerializer, responses={200: OpenApiTypes.OBJECT})
    def post(self, request: Request) -> Response:
        payload = TripPlanRequestSerializer(data=request.data)
        payload.is_valid(raise_exception=True)
        data = payload.validated_data
        trip = TripRequest(
            origin=Place(
                data["origin"]["label"], LatLon(data["origin"]["lat"], data["origin"]["lon"])
            ),
            destination=Place(
                data["destination"]["label"],
                LatLon(data["destination"]["lat"], data["destination"]["lon"]),
            ),
            departure=data["departure_time"],
            load_lb=data["load_weight_lb"],
            interval_mi=int(data["checkpoint_interval_mi"]),
            hos_enabled=data["hos_enabled"],
        )
        return Response(present_plan(plan_trip(trip)))


class HeatmapView(APIView):
    """Corridor grid x hourly frames (risk + raw values) for the forecast slider."""

    throttle_classes = (HeatmapThrottle,)

    @extend_schema(responses={200: OpenApiTypes.OBJECT})
    def get(self, request: Request, plan_id: UUID) -> Response:
        heatmap = build_heatmap(str(plan_id))
        response = Response(present_heatmap(heatmap))
        response["Cache-Control"] = "private, max-age=600" if heatmap.complete else "no-store"
        return response
