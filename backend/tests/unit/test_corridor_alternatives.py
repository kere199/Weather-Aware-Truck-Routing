import pytest

from domain.alternatives import (
    backtrack_share,
    choose_waypoint,
    detour_transect,
    judge_candidate,
    overlap_share,
    preferred_waypoint,
    trim_spurs,
)
from domain.corridor import build_grid
from domain.geo import haversine_m
from domain.models import LatLon, RoutePath, SnappedPoint
from domain.timeline import TimedSpan, build_route_path


def line(lat: float, lon0: float, lon1: float, n: int = 200) -> list[LatLon]:
    return [LatLon(lat, lon0 + (lon1 - lon0) * i / (n - 1)) for i in range(n)]


def path(coords: list[LatLon], hours: float = 10) -> RoutePath:
    return build_route_path(coords, [TimedSpan(0, len(coords) - 1, hours * 3600)])


# ---------- corridor grid ----------


def test_grid_cells_are_within_buffer_and_on_lattice() -> None:
    route = line(35, -100, -95)
    grid = build_grid([route], buffer_m=40_000)
    assert grid.spacing_deg == 0.25
    assert grid.cells
    for c in grid.cells:
        assert (c.lat / 0.25) == pytest.approx(round(c.lat / 0.25))
        nearest = min(haversine_m(c, p) for p in route)
        assert nearest <= 40_000 + 1_500  # route sampled ~14 km apart; small slack


def test_grid_is_deterministic_and_shared_between_overlapping_routes() -> None:
    a = build_grid([line(35, -100, -95)])
    b = build_grid([line(35, -100, -95)])
    assert a == b


def test_grid_coarsens_to_respect_cell_cap() -> None:
    long_route = line(35, -120, -75, n=2000)  # ~4,000 km
    grid = build_grid([long_route], max_cells=300)
    assert len(grid.cells) <= 300
    assert grid.spacing_deg > 0.25


# ---------- alternatives ----------


def test_transects_lead_away_from_the_route_on_either_side() -> None:
    base = path(line(35, -100, -90))
    north = detour_transect(base, 0.5, +1)  # eastbound: +1 is to the left, i.e. north
    south = detour_transect(base, 0.5, -1)
    assert all(p.lat > 35 for p in north)
    assert all(p.lat < 35 for p in south)
    assert north[0].lat < preferred_waypoint(north).lat < north[-1].lat


def test_waypoint_prefers_the_bigger_highway_then_the_preferred_offset() -> None:
    def road(i: int, name: str) -> SnappedPoint:
        return SnappedPoint(LatLon(35 + i / 10, -95), name)

    assert choose_waypoint([road(0, "Main St"), road(1, "US 50"), road(2, "Toll Road, I 80")]) == (
        road(2, "").position
    )
    same = [road(0, "US 50"), None, road(2, "US 36"), road(3, ""), road(4, "US 6")]
    assert choose_waypoint(same) == road(2, "").position  # the middle of the line
    assert choose_waypoint([None, None]) is None


def test_overlap_identical_and_disjoint() -> None:
    a = path(line(35, -100, -95))
    assert overlap_share(a, a) == 1.0
    assert overlap_share(a, path(line(36, -100, -95))) == 0.0


def test_backtrack_detects_out_and_back_spur() -> None:
    out_and_back = line(35, -100, -99, n=50)
    spur = out_and_back + list(reversed(out_and_back))[1:]
    assert backtrack_share(path(spur)) > 0.4
    assert backtrack_share(path(line(35, -100, -95))) == 0.0


def test_a_short_detailed_spur_does_not_reject_a_long_detour() -> None:
    """Backtracking is measured in miles: a spur can hold many map points yet be very short."""
    highway = line(35, -100, -95, n=60)  # ~280 miles drawn with few points
    spur = [LatLon(35 + i / 4000, -95) for i in range(60)]  # ~1 mile drawn with many
    there_and_back = highway + spur[1:] + spur[-2::-1]
    assert 0 < backtrack_share(path(there_and_back)) < 0.03


def test_trim_spurs_cuts_the_detour_to_the_waypoint() -> None:
    spur = [LatLon(35.1, -97), LatLon(35.2, -97)]
    out_and_back = [
        LatLon(35, -98),
        LatLon(35, -97),
        *spur,
        spur[0],
        LatLon(35, -97),
        LatLon(35, -96),
    ]
    full = path(out_and_back)
    trimmed = trim_spurs(full)
    assert trimmed.coords == (LatLon(35, -98), LatLon(35, -97), LatLon(35, -96))
    direct = haversine_m(LatLon(35, -98), LatLon(35, -97)) * 2
    assert trimmed.distance_m == pytest.approx(direct)
    assert trimmed.drive_s < full.drive_s
    straight = path(line(35, -100, -95))
    assert trim_spurs(straight).distance_m == pytest.approx(straight.distance_m)


def test_judge_candidate_rules() -> None:
    base = path(line(35, -100, -95), hours=10)
    distinct = path(line(36, -100, -95), hours=11)
    assert judge_candidate(distinct, base, [base]).keep
    assert judge_candidate(path(line(36, -100, -95), hours=14), base, [base]).reason == "too_slow"
    assert judge_candidate(path(line(35, -100, -95), hours=10), base, [base]).reason == "duplicate"
