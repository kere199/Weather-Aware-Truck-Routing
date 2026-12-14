"""End-to-end API tests: real services and domain, fake third-party providers."""

import time
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from rest_framework.test import APIClient

from api.throttles import PlanBurstThrottle
from domain.models import LatLon
from integrations.errors import UpstreamRateLimited, UpstreamRejected
from integrations.geocoding.pelias import Place
from integrations.providers import override_providers
from services.weather import CACHE_PERIOD_S
from tests.fakes import FakeGeocoder, FakeRouting, FakeWeather, fake_providers

# Dallas -> Denver-ish: long enough (>90 km) to use generated detours.
ORIGIN = {"label": "Dallas, TX", "lat": 32.78, "lon": -96.80}
DEST = {"label": "Denver, CO", "lat": 39.74, "lon": -104.99}


@pytest.fixture
def api() -> APIClient:
    return APIClient()


@pytest.fixture
def providers() -> Iterator[Any]:
    p = fake_providers()
    with override_providers(p):
        yield p


def body(**overrides: Any) -> dict[str, Any]:
    departure = (datetime.now(UTC) + timedelta(hours=1)).replace(microsecond=0)
    data = {
        "origin": ORIGIN,
        "destination": DEST,
        "departure_time": departure.isoformat(),
        "load_weight_lb": 35_000,
        "checkpoint_interval_mi": 25,
        "hos_enabled": True,
    }
    data.update(overrides)
    return data


def plan(api: APIClient, **overrides: Any) -> Any:
    return api.post("/api/v1/trip-plans", body(**overrides), format="json")


# ---------- health ----------


def test_health(api: APIClient) -> None:
    res = api.get("/api/health")
    assert res.status_code == 200
    assert res.json() == {"status": "ok", "cache": "ok"}


# ---------- planning ----------


def test_plan_returns_three_routes_with_consistent_numbers(api: APIClient, providers: Any) -> None:
    res = plan(api)
    assert res.status_code == 200, res.json()
    data = res.json()
    assert [r["id"] for r in data["routes"]] == ["A", "B", "C"]
    assert data["recommendation"]["route_id"] in {"A", "B", "C"}
    for r in data["routes"]:
        assert sum(r["miles_by_level"].values()) == pytest.approx(r["distance_mi"], abs=0.5)
        assert r["checkpoints"][0]["mile"] == 0
        assert r["checkpoints"][-1]["mile"] == pytest.approx(r["distance_mi"], abs=0.1)
        etas = [c["eta"] for c in r["checkpoints"]]
        assert etas == sorted(etas)
        hours = [f["hour"] for f in r["frames"]]
        assert hours == sorted(hours)
        assert set(range(data["timeline_hours"] + 1)) <= set(hours)
        assert r["total_time_s"] == r["drive_time_s"] + r["stop_time_s"]
        assert r["geometry"][0] == [ORIGIN["lon"], ORIGIN["lat"]]
        assert {c["tz"] for c in r["checkpoints"]} >= {"America/Chicago", "America/Denver"}
    assert data["inputs"]["origin"]["tz"] == "America/Chicago"
    assert data["inputs"]["destination"]["tz"] == "America/Denver"
    assert data["recommendation"]["headline"] == f"Take Route {data['recommendation']['route_id']}."
    assert "All routes are Low risk" in data["recommendation"]["summary"]
    # Calm weather everywhere -> all low -> fastest route wins.
    fastest = min(data["routes"], key=lambda r: r["total_time_s"])
    assert data["recommendation"]["route_id"] == fastest["id"]


def test_storm_on_fastest_route_flips_recommendation(api: APIClient) -> None:
    """47 mph wind with a 35,000 lb load is No Travel (load rule). Routes avoiding it win."""

    def storm(p: LatLon, _ts: int) -> tuple[float, float, float]:
        # A wind band right on the straight Dallas->Denver line (the base route).
        on_base_line = abs((p.lat - 32.78) / (39.74 - 32.78) - (p.lon + 96.80) / (-104.99 + 96.80))
        return (47.0, 0.0, 0.0) if on_base_line < 0.02 and 35.5 < p.lat < 37 else (5.0, 0.0, 0.0)

    with override_providers(fake_providers(weather=FakeWeather(fn=storm))):
        data = plan(api).json()
    by_id = {r["id"]: r for r in data["routes"]}
    assert by_id["A"]["miles_by_level"]["no_travel"] > 0
    winner = data["recommendation"]["route_id"]
    assert winner != "A"
    assert by_id[winner]["miles_by_level"]["no_travel"] == 0
    # Reasons follow the ranking; the comparison against A names the deciding criterion.
    assert any(
        "Route A on No-Travel miles" in reason for reason in data["recommendation"]["reasons"]
    )
    assert "No-Travel wind on Route A" in data["recommendation"]["summary"]
    storm_cp = next(c for c in by_id["A"]["checkpoints"] if c["risk"]["level"] == "no_travel")
    assert storm_cp["risk"]["load_rule_applied"]
    assert storm_cp["risk"]["drivers"] == ["wind"]


def test_lighter_load_lowers_the_same_wind_to_severe(api: APIClient) -> None:
    windy = FakeWeather(fn=lambda _p, _t: (47.0, 0.0, 0.0))
    with override_providers(fake_providers(weather=windy)):
        data = plan(api, load_weight_lb=20_000).json()
    assert {c["risk"]["level"] for c in data["routes"][0]["checkpoints"]} == {"severe"}


def test_weather_is_fetched_once_per_cell_and_cached(api: APIClient) -> None:
    weather = FakeWeather()
    with override_providers(fake_providers(weather=weather)):
        plan(api)
        first_calls = weather.calls
        plan(api)
    assert weather.calls == first_calls  # second plan served from cache


def test_routes_are_cached(api: APIClient) -> None:
    routing = FakeRouting()
    with override_providers(fake_providers(routing=routing)):
        plan(api)
        n = len(routing.calls)
        plan(api)
    assert len(routing.calls) == n
    assert n <= 5  # base + at most two detour batches


def test_beyond_forecast_is_unknown_not_low(api: APIClient) -> None:
    short = FakeWeather(hours=8)  # forecast ends 6 h after now
    with override_providers(fake_providers(weather=short)):
        data = plan(api).json()
    levels = [c["risk"]["level"] for c in data["routes"][0]["checkpoints"]]
    assert "unknown" in levels
    unknown = next(c for c in data["routes"][0]["checkpoints"] if c["risk"]["level"] == "unknown")
    assert unknown["risk"]["unknown_reason"] == "beyond_forecast_horizon"
    assert data["routes"][0]["miles_by_level"]["unknown"] > 0
    assert any("no forecast data" in w for w in data["warnings"])


def test_long_trip_timeline_reaches_the_arrival(api: APIClient, providers: Any) -> None:
    """A trip longer than 48 h extends the slider so the truck can reach the destination."""
    data = plan(
        api,
        origin={"label": "Chicago", "lat": 41.88, "lon": -87.63},
        destination={"label": "Los Angeles", "lat": 34.05, "lon": -118.24},
    ).json()
    assert data["timeline_hours"] > 48
    # The timeline runs to the latest arrival, so every route's truck is there by the end.
    assert all(r["frames"][-1]["status"] == "arrived" for r in data["routes"])
    plan_id = data["plan_id"]
    h = api.get(f"/api/v1/trip-plans/{plan_id}/heatmap").json()
    assert len(h["times"]) == data["timeline_hours"] + 1


def test_short_trip_keeps_the_48_hour_slider(api: APIClient, providers: Any) -> None:
    assert plan(api).json()["timeline_hours"] == 48


# ---------- validation ----------


@pytest.mark.parametrize(
    ("overrides", "field"),
    [
        ({"departure_time": "2026-12-12T08:00:00"}, "departure_time"),  # no offset
        ({"departure_time": "2020-01-01T08:00:00Z"}, "departure_time"),  # past
        ({"departure_time": "2099-01-01T08:00:00Z"}, "departure_time"),  # beyond 7 days
        ({"checkpoint_interval_mi": 15}, "checkpoint_interval_mi"),
        ({"load_weight_lb": 90_000}, "load_weight_lb"),
        ({"load_weight_lb": 0}, "load_weight_lb"),
        ({"destination": ORIGIN}, "destination"),
        ({"origin": {"lat": 120, "lon": 0}}, "origin"),
        ({"unexpected": 1}, "unexpected"),
    ],
)
def test_validation_errors_use_envelope(
    api: APIClient, providers: Any, overrides: dict[str, Any], field: str
) -> None:
    res = plan(api, **overrides)
    assert res.status_code == 400
    err = res.json()["error"]
    assert err["code"] == "validation_error"
    assert field in err["details"]


# ---------- upstream failures ----------


def test_no_route_is_422(api: APIClient) -> None:
    routing = FakeRouting(fail_with=UpstreamRejected("routing", "Could not find routable point"))
    with override_providers(fake_providers(routing=routing)):
        res = plan(api)
    assert res.status_code == 422
    assert res.json()["error"]["code"] == "no_route_found"


def test_provider_rate_limit_is_503_with_retry_after(api: APIClient) -> None:
    routing = FakeRouting(fail_with=UpstreamRateLimited("routing", 30))
    with override_providers(fake_providers(routing=routing)):
        res = plan(api)
    assert res.status_code == 503
    assert res["Retry-After"] == "30"
    assert "try again in about 30 seconds" in res.json()["error"]["message"]
    assert res.json()["error"]["code"] == "upstream_busy"


def test_long_waits_are_given_in_hours(api: APIClient) -> None:
    routing = FakeRouting(fail_with=UpstreamRateLimited("routing", 11_845))
    with override_providers(fake_providers(routing=routing)):
        message = plan(api).json()["error"]["message"]
    assert "in about 4 hours" in message


def test_client_rate_limit_is_429(
    api: APIClient, providers: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(PlanBurstThrottle, "rate", "2/min", raising=False)
    assert plan(api).status_code == 200
    assert plan(api).status_code == 200
    res = plan(api)
    assert res.status_code == 429
    assert res.json()["error"]["code"] == "rate_limited"
    assert "Retry-After" in res


def test_failed_detours_are_reported_and_not_cached(api: APIClient) -> None:
    routing = FakeRouting(fail_detours_with=UpstreamRateLimited("routing", 30))
    with override_providers(fake_providers(routing=routing)):
        degraded = plan(api).json()
        routing.fail_detours_with = None
        recovered = plan(api).json()
    assert len(degraded["routes"]) == 1
    assert degraded["complete"] is False
    assert any("did not return every alternative" in w for w in degraded["warnings"])
    assert len(recovered["routes"]) == 3
    assert recovered["complete"] is True


def test_unroutable_detours_are_a_final_answer_and_cached(api: APIClient) -> None:
    routing = FakeRouting(fail_detours_with=UpstreamRejected("routing", "no routable point"))
    with override_providers(fake_providers(routing=routing)):
        data = plan(api).json()
        n = len(routing.calls)
        plan(api)
    assert data["complete"] is True
    assert any("Only one sensible route" in w for w in data["warnings"])
    assert len(routing.calls) == n


# ---------- bad input ----------


@pytest.mark.parametrize("when", ["0001-01-01T00:00:00+05:00", "9999-12-31T23:59:00-05:00"])
def test_unrepresentable_departure_is_400(api: APIClient, providers: Any, when: str) -> None:
    assert plan(api, departure_time=when).status_code == 400


def test_oversized_body_is_413(api: APIClient) -> None:
    res = api.post("/api/v1/trip-plans", data="x" * 8_000_000, content_type="application/json")
    assert res.status_code == 413
    assert res.json()["error"]["code"] == "request_too_large"


def test_places_outside_the_service_area_are_rejected(api: APIClient, providers: Any) -> None:
    res = plan(api, origin={"label": "Paris", "lat": 48.86, "lon": 2.35})
    assert res.status_code == 400
    assert "US and Canada" in str(res.json()["error"]["details"]["origin"])


# ---------- heatmap ----------


def test_incomplete_heatmap_is_not_cached_and_recovers(api: APIClient) -> None:
    weather = FakeWeather()
    with override_providers(fake_providers(weather=weather)):
        plan_id = plan(api).json()["plan_id"]
        weather.fail_after = weather.calls  # over quota: only the plan's cells are cached
        partial = api.get(f"/api/v1/trip-plans/{plan_id}/heatmap")
        weather.fail_after = None
        recovered = api.get(f"/api/v1/trip-plans/{plan_id}/heatmap")
    assert partial.json()["complete"] is False
    assert -1 in partial.json()["risk"][0]
    assert partial["Cache-Control"] == "no-store"
    assert recovered.json()["complete"] is True
    assert -1 not in recovered.json()["risk"][0]


def test_older_forecast_is_used_when_the_provider_is_down(
    api: APIClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    weather = FakeWeather()
    with override_providers(fake_providers(weather=weather)):
        plan(api)
        now = time.time()
        monkeypatch.setattr("services.weather.time.time", lambda: now + CACHE_PERIOD_S)
        weather.fail_after = 0
        data = plan(api).json()
    assert data["complete"] is True
    assert data["routes"][0]["miles_by_level"]["unknown"] == 0


def test_heatmap_frames_and_cells_are_aligned(api: APIClient, providers: Any) -> None:
    plan_id = plan(api).json()["plan_id"]
    res = api.get(f"/api/v1/trip-plans/{plan_id}/heatmap")
    assert res.status_code == 200
    h = res.json()
    n = len(h["cells"]["lat"])
    assert 0 < n <= 500
    assert len(h["times"]) == len(h["risk"]) == len(h["wind_mph"]) == 49  # 0..48 h
    assert all(len(row) == n for row in h["risk"])
    assert set(h["risk"][0]) == {0}  # calm
    assert set(h["wind_dir_deg"][0]) == {225}


def test_heatmap_of_unknown_plan_is_410(api: APIClient, providers: Any) -> None:
    res = api.get("/api/v1/trip-plans/00000000-0000-4000-8000-000000000000/heatmap")
    assert res.status_code == 410
    assert res.json()["error"]["code"] == "plan_expired"


def test_heatmap_rejects_non_uuid(api: APIClient) -> None:
    assert api.get("/api/v1/trip-plans/not-a-uuid/heatmap").status_code == 404


# ---------- place suggestions ----------


def test_suggest_validates_and_caches(api: APIClient) -> None:
    geocoder = FakeGeocoder()
    with override_providers(fake_providers(geocoder=geocoder)):
        assert api.get("/api/v1/places/suggest", {"q": "d"}).status_code == 400
        first = api.get("/api/v1/places/suggest", {"q": "Denver"})
        again = api.get("/api/v1/places/suggest", {"q": "  denver "})
    assert first.status_code == 200
    result = first.json()["results"][0]
    assert result["label"] == "Denver, CO, USA"
    assert result["kind"] == "city"
    assert result["tz"] == "America/Denver"
    assert again.json() == first.json()
    assert geocoder.calls == 1


def test_reverse_geocode_returns_place_and_caches() -> None:
    geocoder = FakeGeocoder()
    api = APIClient()
    with override_providers(fake_providers(geocoder=geocoder)):
        res = api.get("/api/v1/places/reverse", {"lat": 32.78, "lon": -96.80})
        api.get("/api/v1/places/reverse", {"lat": 32.78001, "lon": -96.80001})  # same 4-dp key
    assert res.status_code == 200
    assert res.json()["result"]["label"] == "Hotel Adolphus, Dallas, TX, USA"
    assert res.json()["result"]["tz"] == "America/Chicago"
    assert geocoder.calls == 1


def test_reverse_geocode_keeps_the_clicked_point() -> None:
    """Out in the country the nearest known place may be a town 10 miles away."""

    class TownFarAway(FakeGeocoder):
        def reverse(self, position: LatLon) -> Place | None:
            return Place("Dalhart, TX, USA", LatLon(36.06, -102.52), "city")

    with override_providers(fake_providers(geocoder=TownFarAway())):
        res = APIClient().get("/api/v1/places/reverse", {"lat": 36.2, "lon": -102.4})
    result = res.json()["result"]
    assert result["label"] == "Near Dalhart, TX, USA"
    assert (result["lat"], result["lon"]) == (36.2, -102.4)


def test_reverse_geocode_falls_back_to_coordinates() -> None:
    with override_providers(fake_providers()):
        res = APIClient().get("/api/v1/places/reverse", {"lat": 10.5, "lon": 20.25})
    assert res.json()["result"]["kind"] == "coordinates"
    assert res.json()["result"]["label"] == "10.5000, 20.2500"


def test_reverse_geocode_validates_input() -> None:
    res = APIClient().get("/api/v1/places/reverse", {"lat": 200, "lon": 0})
    assert res.status_code == 400


# ---------- security headers ----------


def test_security_headers_present(api: APIClient) -> None:
    res = api.get("/api/health")
    assert res["X-Content-Type-Options"] == "nosniff"
    assert res["X-Frame-Options"] == "DENY"
    assert "default-src 'self'" in res["Content-Security-Policy"]
