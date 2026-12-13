"""Weather risk classification: a threshold table plus the load rules.

Interval semantics (docs/DECISIONS.md, D5): every band includes its lower bound. The
only strict ("greater than") bounds are the No-Travel thresholds for rain and snow
("> 1.00", "> 3.0").
"""

from __future__ import annotations

from dataclasses import dataclass

from .models import Factor, RiskAssessment, RiskLevel, UnknownReason, WeatherSample


@dataclass(frozen=True, slots=True)
class Bound:
    """Entering `level` requires value >= threshold (inclusive) or value > threshold."""

    level: RiskLevel
    threshold: float
    inclusive: bool = True

    def reached_by(self, value: float) -> bool:
        return value >= self.threshold if self.inclusive else value > self.threshold


# Ascending bounds per factor. Anything below the first bound is LOW.
THRESHOLDS: dict[Factor, tuple[Bound, ...]] = {
    Factor.WIND: (  # mph, sustained 10 m wind; gusts are informational only
        Bound(RiskLevel.MODERATE, 25),
        Bound(RiskLevel.HIGH, 35),
        Bound(RiskLevel.SEVERE, 45),
        Bound(RiskLevel.NO_TRAVEL, 55),  # "≥55 mph"
    ),
    Factor.RAIN: (  # in/hr
        Bound(RiskLevel.MODERATE, 0.10),
        Bound(RiskLevel.HIGH, 0.25),
        Bound(RiskLevel.SEVERE, 0.50),
        Bound(RiskLevel.NO_TRAVEL, 1.00, inclusive=False),  # "> 1.00"
    ),
    Factor.SNOW: (  # in/hr
        Bound(RiskLevel.MODERATE, 0.5),
        Bound(RiskLevel.HIGH, 1.0),
        Bound(RiskLevel.SEVERE, 2.0),
        Bound(RiskLevel.NO_TRAVEL, 3.0, inclusive=False),  # "> 3.0"
    ),
}

# Load rules (wind only): heavier loads escalate the wind level.
NO_TRAVEL_LOAD_LB = 30_000  # 45-54 mph + > 30,000 lb -> No Travel
SEVERE_LOAD_LB = 40_000  # 35-44 mph + > 40,000 lb -> Severe


def classify_value(factor: Factor, value: float) -> RiskLevel:
    level = RiskLevel.LOW
    for bound in THRESHOLDS[factor]:
        if bound.reached_by(value):
            level = bound.level
    return level


def apply_load_rules(wind_level: RiskLevel, load_lb: float) -> tuple[RiskLevel, str | None]:
    """Escalate the wind level for heavy loads. Returns (level, rule description or None).

    The table's ">= 55 mph -> No Travel for any load" rule is already encoded in THRESHOLDS.
    """
    if wind_level == RiskLevel.SEVERE and load_lb > NO_TRAVEL_LOAD_LB:
        return RiskLevel.NO_TRAVEL, "wind 45-54 mph with load > 30,000 lb → No Travel"
    if wind_level == RiskLevel.HIGH and load_lb > SEVERE_LOAD_LB:
        return RiskLevel.SEVERE, "wind 35-44 mph with load > 40,000 lb → Severe"
    return wind_level, None


def assess(sample: WeatherSample, load_lb: float) -> RiskAssessment:
    """Classify one weather sample.

    A missing factor can only make things worse than what is known. So a known hazard still
    counts (60 mph wind is No Travel whatever the snow), while "Low as far as we know" is
    reported as unknown, never as Low. Either way `unknown_reason` records the gap.
    """
    levels: dict[Factor, RiskLevel] = {}
    load_rule = None
    if sample.wind_mph is not None:
        wind = classify_value(Factor.WIND, sample.wind_mph)
        levels[Factor.WIND], load_rule = apply_load_rules(wind, load_lb)
    if sample.rain_in_hr is not None:
        levels[Factor.RAIN] = classify_value(Factor.RAIN, sample.rain_in_hr)
    if sample.snow_in_hr is not None:
        levels[Factor.SNOW] = classify_value(Factor.SNOW, sample.snow_in_hr)

    complete = len(levels) == len(Factor)
    worst = max(levels.values(), default=RiskLevel.LOW)
    hazard = worst > RiskLevel.LOW
    return RiskAssessment(
        level=worst if complete or hazard else None,
        wind=levels.get(Factor.WIND),
        rain=levels.get(Factor.RAIN),
        snow=levels.get(Factor.SNOW),
        drivers=tuple(f for f, level in levels.items() if level == worst) if hazard else (),
        load_rule_applied=load_rule,
        unknown_reason=None if complete else UnknownReason.MISSING_DATA,
    )


def unknown(reason: UnknownReason) -> RiskAssessment:
    return RiskAssessment(level=None, wind=None, rain=None, snow=None, unknown_reason=reason)
