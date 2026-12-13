"""Adapters against recorded real responses (tests/fixtures) and simulated failures. No network."""

import json
from pathlib import Path
from typing import Any

import httpx
import pytest
import respx

from domain.models import LatLon, SnappedPoint
from integrations.errors import (
    UpstreamBadResponse,
    UpstreamRateLimited,
    UpstreamRejected,
    UpstreamUnavailable,
)
from integrations.geocoding.pelias import PeliasGeocoder
from integrations.http import HttpClient
from integrations.routing.ors import DIRECTIONS_PATH, SNAP_PATH, OrsRoutingProvider
from integrations.weather.open_meteo import OpenMeteoProvider

FIXTURES = Path(__file__).parent.parent / "fixtures"
BASE = "https://example.test"


def fixture(name: str) -> Any:
    return json.loads((FIXTURES / name).read_text())


@pytest.fixture(autouse=True)
def no_sleep(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("integrations.http.time.sleep", lambda _s: None)


def client(retries: int = 2) -> HttpClient:
    return HttpClient("svc", BASE, retries=retries)


# ---------- HttpClient behavior ----------


@respx.mock
def test_retries_5xx_then_succeeds() -> None:
    route = respx.get(f"{BASE}/x").mock(
        side_effect=[httpx.Response(502), httpx.Response(200, json={"ok": True})]
    )
    assert client().get("/x") == {"ok": True}
    assert route.call_count == 2


@respx.mock
def test_gives_up_after_retries_on_timeout() -> None:
    route = respx.get(f"{BASE}/x").mock(side_effect=httpx.ReadTimeout("slow"))
    with pytest.raises(UpstreamUnavailable, match="timeout"):
        client(retries=2).get("/x")
    assert route.call_count == 3


@respx.mock
def test_429_is_not_retried_and_keeps_retry_after() -> None:
    route = respx.get(f"{BASE}/x").mock(
        return_value=httpx.Response(429, headers={"Retry-After": "17"})
    )
    with pytest.raises(UpstreamRateLimited) as exc:
        client().get("/x")
    assert exc.value.retry_after_s == 17
    assert route.call_count == 1


@respx.mock
def test_4xx_becomes_rejected_with_short_provider_message() -> None:
    respx.post(f"{BASE}/x").mock(
        return_value=httpx.Response(404, json={"error": {"code": 2010, "message": "x" * 500}})
    )
    with pytest.raises(UpstreamRejected) as exc:
        client().post("/x", json={})
    assert len(exc.value.message) == 200


@respx.mock
def test_auth_failure_is_reported_as_unavailable_not_leaked() -> None:
    respx.get(f"{BASE}/x").mock(return_value=httpx.Response(403, text="bad key abc123"))
    with pytest.raises(UpstreamUnavailable) as exc:
        client().get("/x")
    assert "abc123" not in str(exc.value)


@respx.mock
def test_non_json_is_bad_response() -> None:
    respx.get(f"{BASE}/x").mock(return_value=httpx.Response(200, text="<html>"))
    with pytest.raises(UpstreamBadResponse):
        client().get("/x")


# ---------- ORS routing ----------


@respx.mock
def test_ors_parses_real_response_with_alternatives() -> None:
    call = respx.post(f"{BASE}{DIRECTIONS_PATH}").mock(
        return_value=httpx.Response(200, json=fixture("ors_short_alternatives.json"))
    )
    routes = OrsRoutingProvider(client()).route(
        [LatLon(32.78, -96.80), LatLon(32.75, -97.33)], gross_weight_t=30, alternatives=3
    )
    assert len(routes) == 3
    first = routes[0]
    assert first.distance_m > 50_000
    assert first.spans
    assert max(s.end_idx for s in first.spans) == len(first.coords) - 1
    assert first.road_names
    sent = json.loads(call.calls[0].request.content)
    assert sent["coordinates"][0] == [-96.80, 32.78]  # lon, lat order
    assert sent["alternative_routes"]["target_count"] == 3
    assert sent["options"]["profile_params"]["restrictions"]["weight"] == 30


@respx.mock
def test_ors_single_route_does_not_request_alternatives() -> None:
    call = respx.post(f"{BASE}{DIRECTIONS_PATH}").mock(
        return_value=httpx.Response(200, json=fixture("ors_short_alternatives.json"))
    )
    OrsRoutingProvider(client()).route([LatLon(0, 0), LatLon(1, 1)], gross_weight_t=20)
    assert "alternative_routes" not in json.loads(call.calls[0].request.content)


@respx.mock
def test_ors_unexpected_payload_is_bad_response() -> None:
    respx.post(f"{BASE}{DIRECTIONS_PATH}").mock(
        return_value=httpx.Response(200, json={"features": []})
    )
    with pytest.raises(UpstreamBadResponse):
        OrsRoutingProvider(client()).route([LatLon(0, 0), LatLon(1, 1)], gross_weight_t=20)


@respx.mock
def test_ors_snap_keeps_order_and_gaps() -> None:
    respx.post(f"{BASE}{SNAP_PATH}").mock(
        return_value=httpx.Response(
            200,
            json={"locations": [None, {"location": [-115.03, 34.1], "name": "CA 62"}]},
        )
    )
    points = [LatLon(34.2, -114.9), LatLon(34.1, -115.0)]
    assert OrsRoutingProvider(client()).snap(points) == [
        None,
        SnappedPoint(LatLon(34.1, -115.03), "CA 62"),
    ]


@respx.mock
def test_ors_snap_rejects_a_mismatched_answer() -> None:
    respx.post(f"{BASE}{SNAP_PATH}").mock(return_value=httpx.Response(200, json={"locations": []}))
    with pytest.raises(UpstreamBadResponse):
        OrsRoutingProvider(client()).snap([LatLon(34.2, -114.9)])


# ---------- Pelias geocoding ----------


@respx.mock
def test_pelias_suggest_parses_lat_lon_in_right_order() -> None:
    respx.get(f"{BASE}/v1/autocomplete").mock(
        return_value=httpx.Response(200, json=fixture("pelias_autocomplete_denver.json"))
    )
    places = PeliasGeocoder(client()).suggest("Denver", 3)
    assert places[0].label == "Denver, CO, USA"
    assert places[0].position.lat == pytest.approx(39.74, abs=0.01)
    assert places[0].position.lon == pytest.approx(-104.99, abs=0.01)
    assert places[0].kind == "city"  # Pelias layer "locality"


@respx.mock
def test_pelias_reverse_sends_point_and_handles_empty_result() -> None:
    call = respx.get(f"{BASE}/v1/reverse").mock(
        return_value=httpx.Response(200, json={"features": []})
    )
    assert PeliasGeocoder(client()).reverse(LatLon(10.0, 20.0)) is None
    params = call.calls[0].request.url.params
    assert params["point.lat"] == "10.0"
    assert params["point.lon"] == "20.0"
    assert params["boundary.country"] == "US,CA"


# ---------- Open-Meteo ----------


@respx.mock
def test_open_meteo_parses_multi_location_response() -> None:
    respx.get(f"{BASE}/v1/forecast").mock(
        return_value=httpx.Response(200, json=fixture("open_meteo_two_locations.json"))
    )
    series = OpenMeteoProvider(client()).hourly([LatLon(39.74, -104.99), LatLon(32.78, -96.80)])
    assert len(series) == 2
    assert series[0].hours == 242
    assert series[0].start_ts % 3600 == 0
    assert series[0].wind_dir(0) is None  # fixture predates wind direction: field is optional


@respx.mock
def test_open_meteo_single_location_bare_object_is_normalized() -> None:
    one = fixture("open_meteo_two_locations.json")[0]
    respx.get(f"{BASE}/v1/forecast").mock(return_value=httpx.Response(200, json=one))
    assert len(OpenMeteoProvider(client()).hourly([LatLon(39.74, -104.99)])) == 1


@respx.mock
def test_open_meteo_count_mismatch_is_bad_response() -> None:
    respx.get(f"{BASE}/v1/forecast").mock(
        return_value=httpx.Response(200, json=fixture("open_meteo_two_locations.json"))
    )
    with pytest.raises(UpstreamBadResponse):
        OpenMeteoProvider(client()).hourly([LatLon(0, 0)])


def test_open_meteo_rejects_oversized_batches() -> None:
    with pytest.raises(ValueError, match="at most"):
        OpenMeteoProvider(client()).hourly([LatLon(0, 0)] * 101)
