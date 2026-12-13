"""Reading highway references out of provider road names ("Ohio Turnpike, I 80, I 90")."""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Sequence

_REF = re.compile(
    r"^(?P<net>[A-Z]{1,2})[ -]?(?P<num>\d{1,4}[A-Z]?)(?: (?:Expr|Express|Toll|HOV))?$"
)
# Two-letter prefixes that are not states or provinces: county, forest and farm roads, townships.
_LOCAL_NETWORKS = {"CR", "FR", "FM", "RM", "NF", "TR"}
_INTERSTATE, _US_ROUTE, _STATE_ROUTE = 3, 2, 1


def highway_refs(name: str) -> list[str]:
    """ "Ronald Reagan Memorial Tollway, I 88, IL 110" -> ["I 88", "IL 110"].

    Lane variants collapse into the highway ("I 80 Expr" -> "I 80"); business loops and historic
    routes are different roads and are left out.
    """
    refs = []
    for part in name.split(","):
        m = _REF.match(part.strip())
        if m and m["net"] not in _LOCAL_NETWORKS:
            refs.append(f"{m['net']} {m['num']}")
    return refs


def highway_rank(ref: str) -> int:
    network = ref.split(" ")[0]
    return {"I": _INTERSTATE, "US": _US_ROUTE}.get(network, _STATE_ROUTE)


def best_rank(name: str) -> int:
    """Rank of the most important highway in a road name; 0 for ordinary roads."""
    return max((highway_rank(r) for r in highway_refs(name)), default=0)


# A highway signed for less than this share of a route does not describe it.
MIN_SHARE_OF_ROUTE = 0.10


def main_highways(sampled_names: Sequence[str]) -> list[str]:
    """Highways along a route, most significant first, from road names at regular intervals.

    Length counts most, weighted by class so that an Interstate leads over a state route
    signed along the same pavement.
    """
    count = Counter(ref for name in sampled_names for ref in set(highway_refs(name)))
    main = [ref for ref, n in count.items() if n >= MIN_SHARE_OF_ROUTE * len(sampled_names)]
    return sorted(main, key=lambda ref: (-count[ref] * highway_rank(ref), ref))
