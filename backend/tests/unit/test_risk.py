"""Boundary tests for every edge of the risk table and load rules."""

import pytest
from hypothesis import given
from hypothesis import strategies as st

from domain.models import Factor, RiskLevel, UnknownReason, WeatherSample
from domain.risk import apply_load_rules, assess, classify_value

L, M, H, S, N = (
    RiskLevel.LOW,
    RiskLevel.MODERATE,
    RiskLevel.HIGH,
    RiskLevel.SEVERE,
    RiskLevel.NO_TRAVEL,
)


@pytest.mark.parametrize(
    ("mph", "expected"),
    [
        (0, L),
        (24.99, L),
        (25, M),
        (34.99, M),
        (35, H),
        (44.99, H),
        (45, S),
        (54.99, S),
        (55, N),
        (80, N),
    ],
)
def test_wind_bands(mph: float, expected: RiskLevel) -> None:
    assert classify_value(Factor.WIND, mph) == expected


@pytest.mark.parametrize(
    ("inches", "expected"),
    [
        (0, L),
        (0.0999, L),
        (0.10, M),
        (0.2499, M),
        (0.25, H),
        (0.4999, H),
        (0.50, S),
        (1.00, S),  # exactly 1.00 is Severe: No Travel is strictly "> 1.00"
        (1.0001, N),
        (3, N),
    ],
)
def test_rain_bands(inches: float, expected: RiskLevel) -> None:
    assert classify_value(Factor.RAIN, inches) == expected


@pytest.mark.parametrize(
    ("inches", "expected"),
    [
        (0, L),
        (0.499, L),
        (0.5, M),
        (0.999, M),
        (1.0, H),
        (1.999, H),
        (2.0, S),
        (3.0, S),  # exactly 3.0 is Severe: No Travel is strictly "> 3.0"
        (3.001, N),
    ],
)
def test_snow_bands(inches: float, expected: RiskLevel) -> None:
    assert classify_value(Factor.SNOW, inches) == expected


@pytest.mark.parametrize(
    ("wind_level", "load", "expected", "rule"),
    [
        (S, 30_000, S, False),  # exactly 30,000 lb does not trigger "> 30,000"
        (S, 30_001, N, True),
        (H, 40_000, H, False),  # exactly 40,000 lb does not trigger "> 40,000"
        (H, 40_001, S, True),
        (H, 35_000, H, False),  # 35-44 mph rule needs > 40,000
        (M, 80_000, M, False),  # no rule below 35 mph
        (N, 1, N, False),  # >= 55 mph is No Travel for any load (already from the table)
    ],
)
def test_load_rules(wind_level: RiskLevel, load: int, expected: RiskLevel, rule: bool) -> None:
    level, applied = apply_load_rules(wind_level, load)
    assert level == expected
    assert (applied is not None) == rule


def sample(wind: float | None = 5, rain: float | None = 0, snow: float | None = 0) -> WeatherSample:
    return WeatherSample(wind_mph=wind, gust_mph=None, rain_in_hr=rain, snow_in_hr=snow)


def test_overall_is_worst_factor_and_drivers_listed() -> None:
    r = assess(sample(wind=36, rain=0.3, snow=0.6), load_lb=10_000)
    assert r.level == H
    assert (r.wind, r.rain, r.snow) == (H, H, M)
    assert r.drivers == (Factor.WIND, Factor.RAIN)


def test_load_rule_escalates_overall() -> None:
    r = assess(sample(wind=47), load_lb=35_000)
    assert r.level == N
    assert r.drivers == (Factor.WIND,)
    assert r.load_rule_applied is not None


def test_low_has_no_drivers() -> None:
    r = assess(sample(), load_lb=45_000)
    assert r.level == L
    assert r.drivers == ()


@pytest.mark.parametrize("missing", ["wind", "rain", "snow"])
def test_missing_factor_is_unknown_never_low(missing: str) -> None:
    r = assess(sample(**{missing: None}), load_lb=10_000)
    assert r.level is None
    assert r.unknown_reason == UnknownReason.MISSING_DATA


def test_known_hazard_counts_even_when_another_factor_is_missing() -> None:
    r = assess(sample(wind=60, snow=None), load_lb=10_000)
    assert r.level == N
    assert r.drivers == (Factor.WIND,)
    assert r.snow is None
    assert r.unknown_reason == UnknownReason.MISSING_DATA


@given(
    st.sampled_from(list(Factor)),
    st.floats(min_value=0, max_value=200),
    st.floats(min_value=0, max_value=200),
)
def test_classification_is_monotonic(factor: Factor, a: float, b: float) -> None:
    lo, hi = sorted((a, b))
    assert classify_value(factor, lo) <= classify_value(factor, hi)


@given(st.floats(min_value=0, max_value=100), st.floats(min_value=0, max_value=80_000))
def test_heavier_load_never_lowers_risk(wind: float, load: float) -> None:
    lighter = assess(sample(wind=wind), load_lb=load).level
    heavier = assess(sample(wind=wind), load_lb=load + 10_000).level
    assert lighter is not None
    assert heavier is not None
    assert heavier >= lighter
