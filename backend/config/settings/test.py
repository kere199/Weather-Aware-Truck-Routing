from .base import *  # noqa: F403

SECRET_KEY = "test-secret-key"  # noqa: S105
ORS_API_KEY = "test-ors-key"
OPEN_METEO_API_KEY = ""

CACHES = {"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}}

# Throttling is tested explicitly; disable the default rates elsewhere for deterministic tests.
REST_FRAMEWORK = {
    **REST_FRAMEWORK,  # noqa: F405
    "DEFAULT_THROTTLE_RATES": {
        "plan_burst": "1000/min",
        "plan_daily": "100000/day",
        "heatmap": "1000/min",
        "suggest": "1000/min",
    },
}
