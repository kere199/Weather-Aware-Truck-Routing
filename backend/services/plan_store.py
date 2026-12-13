"""Short-lived storage of what the heatmap endpoint needs from a plan.

Plans live in the shared cache for an hour; after that the heatmap endpoint answers 410 and
the client plans again.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime

from django.core.cache import cache

from domain.models import LatLon

from .errors import PlanNotFound

PLAN_TTL_S = 3600


@dataclass(frozen=True, slots=True)
class StoredPlan:
    departure: datetime
    load_lb: float
    timeline_hours: int
    route_geometries: tuple[tuple[LatLon, ...], ...]  # simplified


def save(plan: StoredPlan) -> str:
    plan_id = str(uuid.uuid4())  # unguessable; contains no user data
    cache.set(_key(plan_id), plan, timeout=PLAN_TTL_S)
    return plan_id


def load(plan_id: str) -> StoredPlan:
    plan: StoredPlan | None = cache.get(_key(plan_id))
    if plan is None:
        raise PlanNotFound("This plan has expired. Please plan the trip again.")
    return plan


def _key(plan_id: str) -> str:
    return f"plan:v1:{plan_id}"
