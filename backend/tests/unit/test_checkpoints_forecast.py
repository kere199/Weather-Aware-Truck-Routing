import itertools
from datetime import UTC, datetime, timedelta

import pytest
from hypothesis import given
from hypothesis import strategies as st

from domain.checkpoints import checkpoint_distances, place_checkpoints
from domain.forecast import HourlySeries, sample_at
from domain.models import LatLon
from domain.timeline import TimedSpan, Timeline, build_route_path, plan_stops
from domain.units import miles_to_m

DEPART = datetime(2026, 12, 12, 8, 0, tzinfo=UTC)


def test_checkpoint_distances_include_origin_and_destination() -> None:
    assert checkpoint_distances(55, 25) == [0, 25, 50, 55]
    assert checkpoint_distances(50, 25) == [0, 25, 50]  # no duplicate at the end
    assert checkpoint_distances(5, 25) == [0, 5]  # shorter than one interval


@given(
    st.floats(min_value=100, max_value=5_000_000),
    st.sampled_from([10, 25, 50]),
)
def test_segments_tile_route_exactly(route_m: float, interval_mi: int) -> None:
    coords = [LatLon(0, 0), LatLon(0, 1)]
    path = build_route_path(coords, [TimedSpan(0, 1, 3600)], provider_distance_m=route_m)
    cps = place_checkpoints(Timeline(path, DEPART, ()), interval_mi)
    assert cps[0].segment_start_m == 0
    assert cps[-1].segment_end_m == pytest.approx(route_m)
    for a, b in itertools.pairwise(cps):
        assert a.segment_end_m == pytest.approx(b.segment_start_m)
    assert sum(c.segment_m for c in cps) == pytest.approx(route_m)


def test_checkpoint_eta_uses_timeline_with_stops() -> None:
    coords = [LatLon(0, 0), LatLon(0, 10)]
    path = build_route_path(
        coords, [TimedSpan(0, 1, 20 * 3600)], provider_distance_m=miles_to_m(1000)
    )
    tl = Timeline(path, DEPART, plan_stops(path.drive_s, hos_enabled=True))
    cps = place_checkpoints(tl, 50)
    by_mile = {round(c.distance_m / 1609.344): c for c in cps}
    assert by_mile[250].eta == DEPART + timedelta(hours=5)  # before any stop
    assert by_mile[500].eta == DEPART + timedelta(hours=10, minutes=30)  # after 30-min break


def test_invalid_interval_rejected() -> None:
    path = build_route_path([LatLon(0, 0), LatLon(0, 1)], [TimedSpan(0, 1, 3600)])
    with pytest.raises(ValueError, match="interval"):
        place_checkpoints(Timeline(path, DEPART, ()), 15)


def series(n: int = 6) -> HourlySeries:
    start = int(datetime(2026, 12, 12, 0, 0, tzinfo=UTC).timestamp())
    return HourlySeries(
        start_ts=start,
        wind_mph=[float(i) for i in range(n)],  # wind == hour index, easy to read
        gust_mph=[None] * n,
        rain_in=[i / 100 for i in range(n)],
        showers_in=[0.0] * n,
        snow_in=[0.0] * n,
    )


@pytest.mark.parametrize(
    ("hh", "mm", "wind_idx", "precip_idx"),
    [
        (2, 0, 2, 2),  # exactly on the hour
        (2, 1, 2, 3),  # precip window (02:00, 03:00] -> 03:00
        (2, 29, 2, 3),
        (2, 31, 3, 3),  # wind nearest hour rounds up after :30
        (2, 59, 3, 3),
    ],
)
def test_forecast_alignment(hh: int, mm: int, wind_idx: int, precip_idx: int) -> None:
    eta = datetime(2026, 12, 12, hh, mm, tzinfo=UTC)
    s = sample_at(series(), eta)
    assert s is not None
    assert s.wind_mph == wind_idx
    assert s.rain_in_hr == pytest.approx(precip_idx / 100)


def test_eta_beyond_forecast_is_none() -> None:
    assert sample_at(series(6), datetime(2026, 12, 12, 5, 10, tzinfo=UTC)) is None  # needs idx 6
    assert sample_at(series(6), datetime(2026, 12, 11, 23, 0, tzinfo=UTC)) is None


def test_rain_rate_sums_rain_and_showers_and_handles_missing() -> None:
    s = HourlySeries(0, [1.0], [None], [0.1], [0.05], [0.0])
    assert s.rain_rate(0) == pytest.approx(0.15)
    s2 = HourlySeries(0, [1.0], [None], [None], [None], [0.0])
    assert s2.rain_rate(0) is None
