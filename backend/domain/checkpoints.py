"""Checkpoint placement every N miles, with the stretch of road each checkpoint represents."""

from __future__ import annotations

from .geo import interpolate_along
from .models import Checkpoint
from .timeline import Timeline
from .units import miles_to_m

ALLOWED_INTERVALS_MI = (10, 25, 50)


def checkpoint_distances(route_m: float, interval_m: float) -> list[float]:
    """0, N, 2N, ... strictly before the end, then the destination itself."""
    if interval_m <= 0:
        raise ValueError("interval must be positive")
    out = [0.0]
    d = interval_m
    while d < route_m - 1e-6:
        out.append(d)
        d += interval_m
    if route_m > 0:
        out.append(route_m)
    return out


def place_checkpoints(timeline: Timeline, interval_mi: int) -> list[Checkpoint]:
    """Checkpoints with ETA and represented segment.

    Each checkpoint represents the road nearest to it: from the midpoint with the previous
    checkpoint to the midpoint with the next one. Segments tile the route exactly, so
    "miles per risk level" always sum to the route length.
    """
    if interval_mi not in ALLOWED_INTERVALS_MI:
        raise ValueError(f"interval must be one of {ALLOWED_INTERVALS_MI}")
    path = timeline.path
    dists = checkpoint_distances(path.distance_m, miles_to_m(interval_mi))
    out: list[Checkpoint] = []
    for i, d in enumerate(dists):
        start = 0.0 if i == 0 else (dists[i - 1] + d) / 2
        end = path.distance_m if i == len(dists) - 1 else (d + dists[i + 1]) / 2
        point, _ = interpolate_along(path.coords, path.cum_dist_m, d)
        out.append(
            Checkpoint(
                index=i,
                distance_m=d,
                position=point,
                eta=timeline.eta_at(d),
                segment_start_m=start,
                segment_end_m=end,
            )
        )
    return out
