"""Decision-first recommendation copy: say which route to take, why, and what it costs.

"Take Route A. It avoids 22 mi of Severe wind on Route B (miles 140-162, Sat 06:00-08:00 CST)
and is 12m slower." rather than a list of pairwise comparisons.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from zoneinfo import ZoneInfo

from .models import AssessedCheckpoint, Factor, RiskLevel, RouteStats
from .recommend import CRITERIA, Criterion, Recommendation, RecommendationStatus, fmt_duration
from .timezones import timezone_at
from .units import m_to_miles

LEVEL_NAMES = {
    RiskLevel.LOW: "Low",
    RiskLevel.MODERATE: "Moderate",
    RiskLevel.HIGH: "High",
    RiskLevel.SEVERE: "Severe",
    RiskLevel.NO_TRAVEL: "No-Travel",
}
FACTOR_NAMES = {Factor.WIND: "wind", Factor.RAIN: "rain", Factor.SNOW: "snow"}
# Which risk level a miles criterion counts.
CRITERION_LEVEL = {
    "no_travel_mi": RiskLevel.NO_TRAVEL,
    "severe_mi": RiskLevel.SEVERE,
    "high_mi": RiskLevel.HIGH,
}


@dataclass(frozen=True, slots=True)
class Stretch:
    """The longest continuous run of checkpoints at one risk level on a route."""

    level: RiskLevel
    factor: Factor | None
    from_m: float
    to_m: float
    start: datetime
    end: datetime
    tz: str


@dataclass(frozen=True, slots=True)
class Decision:
    headline: str  # "Take Route A."
    summary: str  # one sentence: why, and the trade-off


def longest_stretch(assessed: Sequence[AssessedCheckpoint], level: RiskLevel) -> Stretch | None:
    best: list[AssessedCheckpoint] = []
    run: list[AssessedCheckpoint] = []
    for a in [*assessed, None]:
        if a is not None and a.risk.level == level:
            run.append(a)
            continue
        if run and _miles(run) > _miles(best):
            best = run
        run = []
    if not best:
        return None
    factors = Counter(f for a in best for f in a.risk.drivers)
    return Stretch(
        level=level,
        factor=factors.most_common(1)[0][0] if factors else None,
        from_m=best[0].checkpoint.segment_start_m,
        to_m=best[-1].checkpoint.segment_end_m,
        start=best[0].checkpoint.eta,
        end=best[-1].checkpoint.eta,
        tz=timezone_at(best[0].checkpoint.position),
    )


def _miles(run: Sequence[AssessedCheckpoint]) -> float:
    return sum(a.checkpoint.segment_m for a in run)


def fmt_window(s: Stretch) -> str:
    zone = ZoneInfo(s.tz)
    a, b = s.start.astimezone(zone), s.end.astimezone(zone)
    end = f"{b:%H:%M}" if a.date() == b.date() else f"{b:%a %H:%M}"
    return f"{a:%a %H:%M}-{end} {a.tzname()}"


def describe_stretch(route_id: str, s: Stretch) -> str:
    what = f"{LEVEL_NAMES[s.level]} {FACTOR_NAMES[s.factor]}" if s.factor else LEVEL_NAMES[s.level]
    span = f"miles {m_to_miles(s.from_m):.0f}-{m_to_miles(s.to_m):.0f}"
    return f"{what} on Route {route_id} ({span}, {fmt_window(s)})"


def deciding_criterion(best: RouteStats, other: RouteStats) -> Criterion | None:
    for c in CRITERIA:
        if c.value(best) != c.value(other):
            return c
    return None


def _time_tradeoff(best: RouteStats, other: RouteStats, other_id: str) -> str:
    dt = best.total_s - other.total_s
    if abs(dt) < 60:
        return f"about as fast as Route {other_id}"
    if dt > 0:
        return f"{fmt_duration(dt)} slower than Route {other_id}"
    return f"also {fmt_duration(dt)} faster than Route {other_id}"


def decide(
    rec: Recommendation,
    stats: Mapping[str, RouteStats],
    assessed: Mapping[str, Sequence[AssessedCheckpoint]],
) -> Decision:
    best_id = rec.route_id
    best = stats[best_id]
    headline = f"Take Route {best_id}."

    if rec.status is RecommendationStatus.NO_SAFE_ROUTE:
        worst = longest_stretch(assessed[best_id], RiskLevel.NO_TRAVEL)
        where = f": {describe_stretch(best_id, worst)}" if worst else ""
        return Decision(
            headline="No safe route right now.",
            summary=(
                f"Every route crosses No-Travel conditions. Route {best_id} has the least "
                f"({best.miles_by_level['no_travel']:.0f} mi){where}. Consider a later departure."
            ),
        )

    if rec.status is RecommendationStatus.UNVERIFIED:
        rest = [stats[r] for r in rec.ranking if r != best_id]
        if not rest:
            alternatives = "There is no other route to compare it with"
        elif all(s.is_unverified for s in rest):
            alternatives = "The other routes have the same problem"
        else:
            alternatives = "The routes with a forecast cross No-Travel conditions"
        return Decision(
            headline="Weather not verified.",
            summary=(
                f"{best.unknown_share:.0%} of Route {best_id} has no forecast right now, so its "
                f"risk may be higher than shown. {alternatives}. Plan again in a minute."
            ),
        )

    if len(rec.ranking) == 1:
        return Decision(headline, f"It is the only reasonable route. {_risk_profile(best)}.")

    # Explain against the fastest route when we are not recommending it (that is the trade-off
    # a dispatcher questions); otherwise against the runner-up.
    others = [r for r in rec.ranking if r != best_id]
    fastest_other = min(others, key=lambda r: stats[r].total_s)
    runner_id = fastest_other if stats[fastest_other].total_s < best.total_s else others[0]
    runner = stats[runner_id]
    criterion = deciding_criterion(best, runner)

    if criterion is None or criterion.key == "total_s":
        if all(_same_risk(best, stats[r]) for r in rec.ranking[1:]):
            lead = (
                "All routes are Low risk, so this is the fastest"
                if all(_is_low(stats[r]) for r in rec.ranking)
                else "All routes carry similar risk, so this is the fastest"
            )
        else:
            lead = f"{_risk_profile(best)} and the fastest"
        if criterion is None:
            return Decision(headline, f"{lead}; Route {runner_id} is equivalent.")
        saved = fmt_duration(runner.total_s - best.total_s)
        return Decision(headline, f"{lead}: {saved} quicker than Route {runner_id}.")

    if criterion.key == "unverified":
        return Decision(
            headline,
            f"{_risk_profile(best)}, while {runner.unknown_share:.0%} of Route {runner_id} has no "
            f"forecast, so it cannot be called safe. Route {best_id} is "
            f"{_time_tradeoff(best, runner, runner_id)}.",
        )

    level = CRITERION_LEVEL.get(criterion.key)
    if level is not None:
        stretch = longest_stretch(assessed[runner_id], level)
        avoided = runner.miles_by_level[level.label] - best.miles_by_level[level.label]
        hazard = (
            describe_stretch(runner_id, stretch)
            if stretch
            else f"{LEVEL_NAMES[level]} conditions on Route {runner_id}"
        )
        verb = "avoids" if best.miles_by_level[level.label] == 0 else "cuts"
        tradeoff = _time_tradeoff(best, runner, runner_id)
        return Decision(headline, f"It {verb} {avoided:.0f} mi of {hazard} and is {tradeoff}.")

    # Decided on average risk: same exposure to the bad levels, but milder overall.
    return Decision(
        headline,
        f"Milder weather overall than Route {runner_id} (average risk {best.avg_risk or 0:.2f} vs "
        f"{runner.avg_risk or 0:.2f}) and {_time_tradeoff(best, runner, runner_id)}.",
    )


def _same_risk(a: RouteStats, b: RouteStats) -> bool:
    return all(c.value(a) == c.value(b) for c in CRITERIA if c.key != "total_s")


def _is_low(s: RouteStats) -> bool:
    return s.max_level is RiskLevel.LOW and s.miles_by_level["unknown"] < 0.5


def _risk_profile(s: RouteStats) -> str:
    if _is_low(s):
        return "Low risk the whole way"
    if s.max_level in (None, RiskLevel.LOW):
        return f"Low risk except {s.miles_by_level['unknown']:.0f} mi with no forecast"
    worst = LEVEL_NAMES[s.max_level]
    return f"At worst {worst} ({s.miles_by_level[s.max_level.label]:.0f} mi)"
