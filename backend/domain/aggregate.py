"""Per-route statistics from assessed checkpoints."""

from __future__ import annotations

from collections.abc import Sequence

from .models import AssessedCheckpoint, RiskLevel, RiskSegment, RouteStats
from .timeline import Timeline
from .units import m_to_miles

UNKNOWN_KEY = "unknown"
LEVEL_KEYS = [lvl.label for lvl in RiskLevel] + [UNKNOWN_KEY]


def summarize(timeline: Timeline, assessed: Sequence[AssessedCheckpoint]) -> RouteStats:
    miles = dict.fromkeys(LEVEL_KEYS, 0.0)
    weighted = 0.0
    known_mi = 0.0
    max_level: RiskLevel | None = None

    for a in assessed:
        seg_mi = m_to_miles(a.checkpoint.segment_m)
        level = a.risk.level
        if level is None:
            miles[UNKNOWN_KEY] += seg_mi
            continue
        miles[level.label] += seg_mi
        weighted += int(level) * seg_mi
        known_mi += seg_mi
        max_level = level if max_level is None else max(max_level, level)

    return RouteStats(
        distance_m=timeline.path.distance_m,
        drive_s=timeline.path.drive_s,
        stop_s=timeline.stop_s,
        miles_by_level=miles,
        avg_risk=(weighted / known_mi) if known_mi > 0 else None,
        max_level=max_level,
        segments=merge_segments(assessed),
    )


def merge_segments(assessed: Sequence[AssessedCheckpoint]) -> tuple[RiskSegment, ...]:
    """Consecutive checkpoints with the same level become one colored stretch of route."""
    out: list[RiskSegment] = []
    for a in assessed:
        cp, level = a.checkpoint, a.risk.level
        if out and out[-1].level == level:
            out[-1] = RiskSegment(out[-1].start_m, cp.segment_end_m, level)
        else:
            out.append(RiskSegment(cp.segment_start_m, cp.segment_end_m, level))
    return tuple(out)
