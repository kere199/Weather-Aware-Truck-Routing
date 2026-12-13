"""Per-client-IP rate limits (Redis-backed in production; see settings NUM_PROXIES)."""

from rest_framework.throttling import AnonRateThrottle


class PlanBurstThrottle(AnonRateThrottle):
    scope = "plan_burst"


class PlanDailyThrottle(AnonRateThrottle):
    scope = "plan_daily"


class HeatmapThrottle(AnonRateThrottle):
    scope = "heatmap"


class SuggestThrottle(AnonRateThrottle):
    scope = "suggest"
