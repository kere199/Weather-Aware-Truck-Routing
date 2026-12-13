import pytest

from domain.geo import (
    cumulative_distances,
    haversine_m,
    interpolate_along,
    interpolate_value,
    offset_point,
    simplify_indices,
    snap,
)
from domain.models import LatLon


def test_haversine_known_distance() -> None:
    # One degree of latitude is ~111.2 km.
    assert haversine_m(LatLon(0, 0), LatLon(1, 0)) == pytest.approx(111_195, rel=1e-3)


def test_cumulative_and_interpolate_midpoint() -> None:
    coords = [LatLon(0, 0), LatLon(0, 1), LatLon(0, 2)]
    cum = cumulative_distances(coords)
    assert cum[0] == 0
    assert cum[2] == pytest.approx(2 * cum[1])
    point, seg = interpolate_along(coords, cum, cum[2] * 0.75)
    assert point.lon == pytest.approx(1.5)
    assert seg == 1


def test_interpolate_clamps_to_ends() -> None:
    coords = [LatLon(0, 0), LatLon(0, 1)]
    cum = cumulative_distances(coords)
    assert interpolate_along(coords, cum, -5)[0] == coords[0]
    assert interpolate_along(coords, cum, cum[-1] + 5)[0] == coords[-1]


def test_interpolate_value() -> None:
    assert interpolate_value([0, 10, 20], [0, 100, 100], 5) == 50
    assert interpolate_value([0, 10], [0, 100], 50) == 100


def test_simplify_keeps_ends_and_corners_drops_collinear() -> None:
    line = [LatLon(0, x / 100) for x in range(101)] + [LatLon(1, 1)]
    kept = simplify_indices(line, tolerance_m=10)
    assert kept[0] == 0
    assert kept[-1] == len(line) - 1
    assert 100 in kept  # the corner
    assert len(kept) == 3


def test_offset_point_is_perpendicular_and_on_requested_side() -> None:
    origin, ahead = LatLon(0, 0), LatLon(0, 1)  # heading east
    left = offset_point(origin, ahead, 10_000, side=1)
    right = offset_point(origin, ahead, 10_000, side=-1)
    assert left.lat > 0 > right.lat  # left of east-bound travel is north
    assert left.lon == pytest.approx(0, abs=1e-9)
    assert haversine_m(origin, left) == pytest.approx(10_000, rel=1e-3)


def test_snap() -> None:
    assert snap(39.7392, 0.1) == pytest.approx(39.7)
    assert snap(-104.96, 0.25) == pytest.approx(-105.0)
