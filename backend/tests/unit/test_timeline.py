from datetime import UTC, datetime, timedelta

import pytest

from domain.models import LatLon, StopKind
from domain.timeline import (
    TRUCK_MAX_SPEED_MPS,
    TimedSpan,
    Timeline,
    TruckStatus,
    build_route_path,
    plan_stops,
)

DEPART = datetime(2026, 12, 12, 8, 0, tzinfo=UTC)
H = 3600


def straight_route(n: int = 11, degrees: float = 10.0):  # ~1,112 km east along the equator
    return [LatLon(0, degrees * i / (n - 1)) for i in range(n)]


def test_distances_rescaled_to_provider_total() -> None:
    path = build_route_path(
        straight_route(), [TimedSpan(0, 10, 50 * H)], provider_distance_m=1_200_000
    )
    assert path.distance_m == pytest.approx(1_200_000)


def test_step_duration_spread_by_distance() -> None:
    path = build_route_path(straight_route(), [TimedSpan(0, 10, 50 * H)])
    # 50 h over equal segments -> 5 h each (slower than the cap, so kept).
    assert path.cum_drive_s[1] == pytest.approx(5 * H)
    assert path.drive_s == pytest.approx(50 * H)


def test_truck_speed_cap_slows_fast_segments() -> None:
    path = build_route_path(straight_route(), [TimedSpan(0, 10, 1 * H)])  # impossible 690 mph
    assert path.drive_s == pytest.approx(path.distance_m / TRUCK_MAX_SPEED_MPS)


def test_no_stops_without_hos_or_on_short_trips() -> None:
    assert plan_stops(20 * H, hos_enabled=False) == ()
    assert plan_stops(7.9 * H, hos_enabled=True) == ()
    assert plan_stops(8 * H, hos_enabled=True) == ()  # due exactly at arrival: not taken


def test_hos_sequence_for_long_trip() -> None:
    stops = plan_stops(31 * H, hos_enabled=True)
    assert [(s.kind, s.at_drive_s / H) for s in stops] == [
        (StopKind.BREAK_30M, 8),
        (StopKind.REST_10H, 11),
        (StopKind.BREAK_30M, 19),
        (StopKind.REST_10H, 22),
        (StopKind.BREAK_30M, 30),
    ]


def make_timeline(drive_hours: float, hos: bool) -> Timeline:
    path = build_route_path(straight_route(), [TimedSpan(0, 10, drive_hours * H)])
    return Timeline(path, DEPART, plan_stops(path.drive_s, hos))


def test_eta_without_stops_is_linear() -> None:
    tl = make_timeline(20, hos=False)
    assert tl.eta_at(tl.path.distance_m / 2) == DEPART + timedelta(hours=10)
    assert tl.arrival == DEPART + timedelta(hours=20)


def test_eta_includes_stops_before_the_point() -> None:
    tl = make_timeline(20, hos=True)  # break at 8 h, rest at 11 h
    # A point reached after 10 h of driving: 30-min break already taken.
    assert tl.eta_at(tl.path.distance_m / 2) == DEPART + timedelta(hours=10, minutes=30)
    # Exactly where the 8 h break happens: arrival there is before the break.
    assert tl.eta_at(tl.path.distance_m * 8 / 20) == DEPART + timedelta(hours=8)
    # Stops: break @8 h, rest @11 h, break @19 h (8 h after the rest).
    assert tl.arrival == DEPART + timedelta(hours=20 + 0.5 + 10 + 0.5)


def test_position_at_covers_every_status() -> None:
    tl = make_timeline(20, hos=True)
    assert tl.position_at(DEPART - timedelta(hours=1)).status == TruckStatus.NOT_DEPARTED
    driving = tl.position_at(DEPART + timedelta(hours=4))
    assert driving.status == TruckStatus.DRIVING
    assert driving.distance_m == pytest.approx(tl.path.distance_m * 4 / 20)
    stopped = tl.position_at(DEPART + timedelta(hours=8, minutes=15))
    assert stopped.status == TruckStatus.STOPPED
    assert stopped.distance_m == pytest.approx(tl.path.distance_m * 8 / 20)
    # 15 h after departure: 8 h drive + 0.5 break + 3 h drive (11 h) + resting since 11.5 h.
    assert tl.position_at(DEPART + timedelta(hours=15)).status == TruckStatus.STOPPED
    assert tl.position_at(tl.arrival + timedelta(minutes=1)).status == TruckStatus.ARRIVED


def test_naive_departure_rejected() -> None:
    path = build_route_path(straight_route(), [TimedSpan(0, 10, H)])
    with pytest.raises(ValueError, match="timezone"):
        Timeline(path, datetime(2026, 1, 1), ())


def test_key_moments_mark_every_change_of_motion() -> None:
    path = build_route_path(straight_route(), [TimedSpan(0, 10, 12 * H)])
    tl = Timeline(path, DEPART, plan_stops(path.drive_s, hos_enabled=True))
    moments = tl.key_moments()
    assert moments == sorted(moments)
    assert moments[0] == DEPART
    assert moments[-1] == tl.arrival
    assert len(moments) == 2 + 2 * len(tl.stops)
    assert tl.position_at(moments[1]).status is TruckStatus.STOPPED
    assert tl.position_at(moments[2]).status is TruckStatus.DRIVING
