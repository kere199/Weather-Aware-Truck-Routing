from datetime import UTC, datetime

import pytest

from domain.aggregate import summarize
from domain.checkpoints import place_checkpoints
from domain.models import AssessedCheckpoint, LatLon, RiskLevel, RouteStats, WeatherSample
from domain.recommend import RecommendationStatus, recommend
from domain.risk import assess
from domain.timeline import TimedSpan, Timeline, build_route_path
from domain.units import miles_to_m

DEPART = datetime(2026, 12, 12, 8, 0, tzinfo=UTC)


def stats(
    no_travel: float = 0,
    severe: float = 0,
    high: float = 0,
    moderate: float = 0,
    low: float = 100,
    unknown: float = 0,
    hours: float = 10,
) -> RouteStats:
    miles = {
        "low": low,
        "moderate": moderate,
        "high": high,
        "severe": severe,
        "no_travel": no_travel,
        "unknown": unknown,
    }
    known = low + moderate + high + severe + no_travel
    avg = (moderate + 2 * high + 3 * severe + 4 * no_travel) / known if known else None
    return RouteStats(
        distance_m=miles_to_m(sum(miles.values())),
        drive_s=hours * 3600,
        stop_s=0,
        miles_by_level=miles,
        avg_risk=avg,
        max_level=None,
    )


def test_summarize_miles_sum_to_route_and_unknown_excluded_from_average() -> None:
    coords = [LatLon(0, 0), LatLon(0, 1)]
    path = build_route_path(
        coords, [TimedSpan(0, 1, 3600 * 2)], provider_distance_m=miles_to_m(100)
    )
    tl = Timeline(path, DEPART, ())
    cps = place_checkpoints(tl, 25)  # 0,25,50,75,100
    calm = WeatherSample(5, None, 0, 0)
    windy = WeatherSample(40, None, 0, 0)  # High
    missing = WeatherSample(None, None, 0, 0)
    samples = [calm, windy, windy, missing, calm]
    assessed = [
        AssessedCheckpoint(c, w, assess(w, 10_000)) for c, w in zip(cps, samples, strict=True)
    ]

    s = summarize(tl, assessed)
    assert sum(s.miles_by_level.values()) == pytest.approx(100)
    assert s.miles_by_level["high"] == pytest.approx(50)  # 12.5..62.5
    assert s.miles_by_level["unknown"] == pytest.approx(25)
    assert s.avg_risk == pytest.approx((2 * 50) / 75)
    assert s.max_level == RiskLevel.HIGH
    assert [seg.level for seg in s.segments] == [RiskLevel.LOW, RiskLevel.HIGH, None, RiskLevel.LOW]


@pytest.mark.parametrize(
    ("a", "b", "winner"),
    [
        (stats(no_travel=1), stats(severe=50, hours=20), "B"),  # No-Travel dominates
        (stats(severe=10), stats(severe=5, high=80), "B"),  # 1. fewest Severe
        (stats(high=30), stats(high=20, moderate=80), "B"),  # 2. fewest High
        (stats(moderate=50), stats(moderate=20, hours=12), "B"),  # 3. lowest avg risk
        (stats(hours=11), stats(hours=10), "B"),  # 4. shortest time
        # Float noise in Severe miles must not decide: tie -> A wins on time (10 h vs 12 h).
        (stats(severe=5.00001), stats(severe=5.0, hours=12), "A"),
    ],
)
def test_each_criterion_decides_when_earlier_ones_tie(
    a: RouteStats, b: RouteStats, winner: str
) -> None:
    rec = recommend([("A", a), ("B", b)])
    assert rec.route_id == winner
    assert rec.status is RecommendationStatus.OK


def test_full_tie_keeps_provider_order() -> None:
    rec = recommend([("A", stats()), ("B", stats())])
    assert rec.ranking == ("A", "B")
    assert "equivalent" in rec.reasons[0]


def test_all_routes_no_travel_flags_no_safe_route() -> None:
    rec = recommend([("A", stats(no_travel=5)), ("B", stats(no_travel=2))])
    assert rec.route_id == "B"
    assert rec.status is RecommendationStatus.NO_SAFE_ROUTE
    assert any("delaying departure" in w for w in rec.warnings)


def test_unknown_data_is_never_rewarded_and_is_warned() -> None:
    # Route A is entirely unknown: its average risk is unknown and ranks last on that criterion.
    rec = recommend([("A", stats(low=0, unknown=100)), ("B", stats(moderate=100, low=0))])
    assert rec.route_id == "B"
    assert any("Route A" in w and "no forecast" in w for w in rec.warnings)


def test_route_without_forecast_does_not_beat_a_known_hazard() -> None:
    rec = recommend([("A", stats(low=16, unknown=84)), ("B", stats(severe=1, hours=12))])
    assert rec.route_id == "B"
    assert rec.status is RecommendationStatus.OK


def test_known_no_travel_is_worse_than_no_forecast() -> None:
    rec = recommend([("A", stats(no_travel=1)), ("B", stats(low=0, unknown=100))])
    assert rec.route_id == "B"
    assert rec.status is RecommendationStatus.UNVERIFIED


def test_small_forecast_gaps_do_not_decide() -> None:
    rec = recommend([("A", stats(low=95, unknown=5, hours=10)), ("B", stats(hours=12))])
    assert rec.route_id == "A"


def test_negligible_risk_difference_leaves_the_decision_to_time() -> None:
    """10 Moderate miles in 2,000 must not cost the driver four hours."""
    fast = stats(moderate=10, low=1990, hours=38)
    slow = stats(low=2000, hours=42)
    assert recommend([("A", slow), ("B", fast)]).route_id == "B"


def test_similar_average_risk_leaves_the_decision_to_time() -> None:
    mild = stats(moderate=9, low=91, hours=16)  # average 0.09
    for moderate in (4, 10, 13):  # 0.04, 0.10 and 0.13 are all within 0.05 of it
        faster = stats(moderate=moderate, low=100 - moderate, hours=15)
        assert recommend([("A", mild), ("B", faster)]).route_id == "B"
    clearly_worse = stats(moderate=14, low=86, hours=15)
    assert recommend([("A", mild), ("B", clearly_worse)]).route_id == "A"


def test_small_differences_do_not_add_up_to_a_big_one() -> None:
    """B is close to A, and C is close to B, but C is clearly worse than A."""
    a, b, c = (stats(moderate=m, low=100 - m, hours=h) for m, h in ((0, 12), (4, 11), (8, 10)))
    rec = recommend([("A", a), ("B", b), ("C", c)])
    assert rec.ranking == ("B", "A", "C")
    assert "average risk: 0.04 vs 0.08" in rec.reasons[1]


def test_explanation_names_deciding_criterion_and_time_tradeoff() -> None:
    rec = recommend([("A", stats(severe=38, hours=10)), ("B", stats(hours=10.2))])
    assert rec.route_id == "B"
    assert rec.reasons[0].startswith("Route B beats Route A on Severe miles: 0.0 mi vs 38.0 mi")
    assert "12m longer" in rec.reasons[0]


def test_single_route() -> None:
    rec = recommend([("A", stats())])
    assert rec.ranking == ("A",)
    assert "only route" in rec.reasons[0]
