"""Route ranking and the pairwise reasons behind it.

Order: No-Travel miles, enough forecast data, Severe miles, High miles, average risk, travel
time. No-Travel comes first because it is strictly worse than Severe (docs/DECISIONS.md, D8);
forecast data comes next because a route whose weather is mostly
unknown would otherwise win for having no known hazards (D19).
"""

from __future__ import annotations

import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from enum import StrEnum

from .models import RouteStats

# Average risks closer than this count as equal, and travel time decides. It is the effect of 5%
# of the route being one level higher, which is within forecast error.
AVG_RISK_TOLERANCE = 0.05


class RecommendationStatus(StrEnum):
    OK = "ok"
    NO_SAFE_ROUTE = "no_safe_route"  # every route crosses No-Travel conditions
    UNVERIFIED = "unverified"  # even the best route lacks too much forecast data


@dataclass(frozen=True, slots=True)
class Criterion:
    key: str
    label: str
    value: Callable[[RouteStats], float]
    describe: Callable[[float], str]


def _fmt_mi(v: float) -> str:
    return f"{v:,.1f} mi"


def fmt_duration(seconds: float) -> str:
    """ "4h 43m", "51m": the same format the interface uses."""
    minutes = round(abs(seconds) / 60)
    h, m = divmod(minutes, 60)
    return f"{h}h {m:02d}m" if h else f"{m}m"


def _avg_risk(stats: RouteStats) -> float:
    return math.inf if stats.avg_risk is None else round(stats.avg_risk, 3)


# Ordered: earlier criteria dominate later ones. Values are rounded so float noise never
# decides a recommendation.
CRITERIA: tuple[Criterion, ...] = (
    Criterion(
        "no_travel_mi",
        "No-Travel miles",
        lambda s: round(s.miles_by_level["no_travel"], 1),
        _fmt_mi,
    ),
    Criterion(
        "unverified",
        "forecast coverage",
        lambda s: float(s.is_unverified),
        lambda v: "largely missing" if v else "available",
    ),
    Criterion(
        "severe_mi",
        "Severe miles",
        lambda s: round(s.miles_by_level["severe"], 1),
        _fmt_mi,
    ),
    Criterion(
        "high_mi",
        "High miles",
        lambda s: round(s.miles_by_level["high"], 1),
        _fmt_mi,
    ),
    Criterion(
        "avg_risk",
        "average risk",
        _avg_risk,
        lambda v: "unknown" if math.isinf(v) else f"{v:.2f}",
    ),
    Criterion("total_s", "travel time", lambda s: round(s.total_s), fmt_duration),
)


@dataclass(frozen=True, slots=True)
class Recommendation:
    route_id: str
    ranking: tuple[str, ...]
    status: RecommendationStatus
    reasons: tuple[str, ...]
    warnings: tuple[str, ...]


def similar_average(a: RouteStats, b: RouteStats) -> bool:
    ra, rb = _avg_risk(a), _avg_risk(b)
    return ra == rb or round(abs(ra - rb), 6) < AVG_RISK_TOLERANCE


def deciding_criterion(best: RouteStats, other: RouteStats) -> Criterion | None:
    """What puts `best` ahead of `other`; None if nothing separates them."""
    for c in CRITERIA:
        if c.value(best) == c.value(other):
            continue
        # A slightly different average matters only for a route that is not also the faster one.
        if c.key == "avg_risk" and similar_average(best, other) and best.total_s <= other.total_s:
            continue
        return c
    return None


def _best_of(routes: Sequence[tuple[str, RouteStats]]) -> tuple[str, RouteStats]:
    """First by the hazard criteria, then the fastest of those with about the lowest average."""
    hazards = [c for c in CRITERIA if c.key not in ("avg_risk", "total_s")]
    least = min(tuple(c.value(s) for c in hazards) for _, s in routes)
    tied = [r for r in routes if tuple(c.value(r[1]) for c in hazards) == least]
    mildest = min(tied, key=lambda r: _avg_risk(r[1]))
    similar = [r for r in tied if similar_average(r[1], mildest[1])]
    return min(similar, key=lambda r: (round(r[1].total_s), _avg_risk(r[1])))


def recommend(routes: Sequence[tuple[str, RouteStats]]) -> Recommendation:
    """Rank the routes by CRITERIA. Full ties keep the provider's order."""
    if not routes:
        raise ValueError("no routes to rank")
    remaining, ranked = list(routes), []
    while remaining:
        ranked.append(_best_of(remaining))
        remaining.remove(ranked[-1])
    best_id, best = ranked[0]

    status = RecommendationStatus.OK
    if best.miles_by_level["no_travel"] > 0:
        status = RecommendationStatus.NO_SAFE_ROUTE
    elif best.is_unverified:
        status = RecommendationStatus.UNVERIFIED
    reasons = tuple(_explain(best_id, best, other_id, other) for other_id, other in ranked[1:])
    if len(ranked) == 1:
        reasons = (f"Route {best_id} is the only route available.",)

    warnings: list[str] = []
    if status is RecommendationStatus.NO_SAFE_ROUTE:
        warnings.append("Every route crosses No-Travel conditions. Consider delaying departure.")
    for rid, s in routes:
        if s.is_unverified:
            warnings.append(
                f"Route {rid}: {s.unknown_share:.0%} of the distance has no forecast data; "
                "its risk may be understated."
            )

    return Recommendation(
        route_id=best_id,
        ranking=tuple(r[0] for r in ranked),
        status=status,
        reasons=reasons,
        warnings=tuple(warnings),
    )


def _explain(best_id: str, best: RouteStats, other_id: str, other: RouteStats) -> str:
    """Name the first criterion that separates the winner from another route."""
    c = deciding_criterion(best, other)
    if c is None:
        return f"Route {best_id} and Route {other_id} are equivalent on every criterion."
    text = (
        f"Route {best_id} beats Route {other_id} on {c.label}: "
        f"{c.describe(c.value(best))} vs {c.describe(c.value(other))}"
    )
    if c.key != "total_s":
        dt = best.total_s - other.total_s
        if abs(dt) >= 60:
            text += f" ({fmt_duration(dt)} {'longer' if dt > 0 else 'shorter'})"
    return text + "."
