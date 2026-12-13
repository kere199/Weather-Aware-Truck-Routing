"""The only place unit conversions are defined. Internally: meters, seconds, UTC."""

METERS_PER_MILE = 1609.344
SECONDS_PER_HOUR = 3600
LB_PER_METRIC_TONNE = 2204.62262


def miles_to_m(miles: float) -> float:
    return miles * METERS_PER_MILE


def m_to_miles(meters: float) -> float:
    return meters / METERS_PER_MILE


def mph_to_mps(mph: float) -> float:
    return mph * METERS_PER_MILE / SECONDS_PER_HOUR


def lb_to_tonnes(lb: float) -> float:
    return lb / LB_PER_METRIC_TONNE
