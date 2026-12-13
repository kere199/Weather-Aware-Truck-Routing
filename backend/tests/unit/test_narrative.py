from datetime import UTC, datetime, timedelta

from domain.models import (
    AssessedCheckpoint,
    Checkpoint,
    Factor,
    LatLon,
    RiskAssessment,
    RiskLevel,
    RouteStats,
    WeatherSample,
)
from domain.narrative import decide, longest_stretch
from domain.recommend import fmt_duration, recommend
from domain.units import miles_to_m

T0 = datetime(2026, 12, 12, 12, 0, tzinfo=UTC)  # 06:00 CST
DALLAS = LatLon(32.78, -96.80)


def stats(
    severe: float = 0,
    high: float = 0,
    moderate: float = 0,
    unknown: float = 0,
    hours: float = 10,
) -> RouteStats:
    low = 100 - severe - high - moderate - unknown
    miles = {
        "low": low,
        "moderate": moderate,
        "high": high,
        "severe": severe,
        "no_travel": 0.0,
        "unknown": unknown,
    }
    avg = (moderate + 2 * high + 3 * severe) / 100
    worst = (
        RiskLevel.SEVERE
        if severe
        else RiskLevel.HIGH
        if high
        else RiskLevel.MODERATE
        if moderate
        else RiskLevel.LOW
    )
    return RouteStats(miles_to_m(100), hours * 3600, 0, miles, avg, worst)


def cp(i: int, level: RiskLevel, factor: Factor | None = None) -> AssessedCheckpoint:
    c = Checkpoint(
        i,
        miles_to_m(i * 10),
        DALLAS,
        T0 + timedelta(hours=i),
        miles_to_m(i * 10 - 5),
        miles_to_m(i * 10 + 5),
    )
    risk = RiskAssessment(level, level, RiskLevel.LOW, RiskLevel.LOW, (factor,) if factor else ())
    return AssessedCheckpoint(c, WeatherSample(10, 15, 0, 0), risk)


def test_longest_stretch_picks_the_longest_run_and_its_factor() -> None:
    run = [
        cp(1, RiskLevel.SEVERE, Factor.WIND),
        cp(2, RiskLevel.LOW),
        cp(3, RiskLevel.SEVERE, Factor.WIND),
        cp(4, RiskLevel.SEVERE, Factor.WIND),
        cp(5, RiskLevel.LOW),
    ]
    s = longest_stretch(run, RiskLevel.SEVERE)
    assert s is not None
    assert s.factor is Factor.WIND
    assert round(s.from_m / 1609.344) == 25
    assert round(s.to_m / 1609.344) == 45
    assert longest_stretch(run, RiskLevel.HIGH) is None


def test_all_low_says_fastest_with_time_saved() -> None:
    routes = {"A": stats(hours=4.72), "B": stats(hours=5.57)}
    d = decide(recommend(list(routes.items())), routes, {"A": [], "B": []})
    assert d.headline == "Take Route A."
    assert d.summary == "All routes are Low risk, so this is the fastest: 51m quicker than Route B."


def test_weather_decision_names_hazard_place_and_time() -> None:
    routes = {"A": stats(hours=10.2), "B": stats(severe=20, hours=10)}
    b_cps = [
        cp(1, RiskLevel.LOW),
        cp(2, RiskLevel.SEVERE, Factor.WIND),
        cp(3, RiskLevel.SEVERE, Factor.WIND),
    ]
    d = decide(recommend(list(routes.items())), routes, {"A": [], "B": b_cps})
    assert d.headline == "Take Route A."
    assert d.summary == (
        "It avoids 20 mi of Severe wind on Route B (miles 15-35, Sat 08:00-09:00 CST) "
        "and is 12m slower than Route B."
    )


def test_partial_reduction_says_cuts() -> None:
    routes = {"A": stats(high=5), "B": stats(high=30)}
    d = decide(recommend(list(routes.items())), routes, {"A": [], "B": []})
    assert d.summary.startswith("It cuts 25 mi of High conditions on Route B")


def test_fmt_duration() -> None:
    assert fmt_duration(51 * 60) == "51m"
    assert fmt_duration(4 * 3600 + 43 * 60) == "4h 43m"


def test_explains_against_the_fastest_route_when_not_recommending_it() -> None:
    # C is fastest but Severe; B is the runner-up on time. The copy must say why not C.
    routes = {"A": stats(hours=10.5), "B": stats(hours=11), "C": stats(severe=10, hours=9)}
    c_cps = [cp(1, RiskLevel.SEVERE, Factor.RAIN)]
    d = decide(recommend(list(routes.items())), routes, {"A": [], "B": [], "C": c_cps})
    assert d.summary.startswith("It avoids 10 mi of Severe rain on Route C")
    assert d.summary.endswith("1h 30m slower than Route C.")


def test_missing_forecast_is_never_presented_as_low_risk() -> None:
    routes = {"A": stats(unknown=84), "B": stats(unknown=90, hours=11)}
    d = decide(recommend(list(routes.items())), routes, {"A": [], "B": []})
    assert d.headline == "Weather not verified."
    assert "84% of Route A has no forecast" in d.summary
    assert "Low risk" not in d.summary


def test_verified_route_is_explained_against_a_faster_unverified_one() -> None:
    routes = {"A": stats(unknown=84, hours=9), "B": stats(high=5)}
    d = decide(recommend(list(routes.items())), routes, {"A": [], "B": []})
    assert d.headline == "Take Route B."
    assert "84% of Route A has no forecast" in d.summary
    assert d.summary.endswith("1h 00m slower than Route A.")


def test_small_gap_is_named_instead_of_low_the_whole_way() -> None:
    routes = {"A": stats(unknown=5)}
    d = decide(recommend(list(routes.items())), routes, {"A": []})
    assert "Low risk except 5 mi with no forecast" in d.summary
