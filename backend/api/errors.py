"""One error envelope for every failure: {"error": {"code", "message", "details"}}.

Unexpected exceptions never leak stack traces or upstream bodies to clients.
"""

import logging
import math
from typing import Any

from django.core.exceptions import RequestDataTooBig
from rest_framework import exceptions as drf_exc
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import exception_handler as drf_exception_handler

from integrations.errors import (
    UpstreamBadResponse,
    UpstreamError,
    UpstreamRateLimited,
    UpstreamRejected,
)
from services.errors import NoRouteFound, PlanNotFound, RouteTooLong, ServiceError

logger = logging.getLogger(__name__)


def _wait(seconds: int) -> str:
    """ "30 seconds", "5 minutes", "4 hours": rounded up, since retrying early is pointless."""
    for size, unit in ((3600, "hour"), (60, "minute")):
        if seconds > size:
            return f"{math.ceil(seconds / size)} {unit}s"
    return f"{seconds} seconds"


def _envelope(
    code: str,
    message: str,
    http_status: int,
    details: Any = None,
    headers: dict[str, str] | None = None,
) -> Response:
    body: dict[str, Any] = {"error": {"code": code, "message": message}}
    if details:
        body["error"]["details"] = details
    return Response(body, status=http_status, headers=headers)


_SERVICE_STATUS: dict[type[ServiceError], int] = {
    NoRouteFound: status.HTTP_422_UNPROCESSABLE_ENTITY,
    RouteTooLong: status.HTTP_422_UNPROCESSABLE_ENTITY,
    PlanNotFound: status.HTTP_410_GONE,
}


def exception_handler(exc: Exception, context: dict[str, Any]) -> Response | None:
    if isinstance(exc, ServiceError):
        http_status = _SERVICE_STATUS.get(type(exc), status.HTTP_400_BAD_REQUEST)
        return _envelope(exc.code, exc.message, http_status, exc.details)

    if isinstance(exc, UpstreamRateLimited):
        retry = exc.retry_after_s or 60
        return _envelope(
            "upstream_busy",
            f"The {exc.service} service is busy. Please try again in about {_wait(retry)}.",
            status.HTTP_503_SERVICE_UNAVAILABLE,
            headers={"Retry-After": str(retry)},
        )
    if isinstance(exc, UpstreamRejected):
        return _envelope("upstream_rejected", exc.message, status.HTTP_422_UNPROCESSABLE_ENTITY)
    if isinstance(exc, UpstreamBadResponse):
        logger.warning("upstream bad response: %s", exc)
        return _envelope(
            "upstream_error",
            f"Unexpected response from {exc.service}.",
            status.HTTP_502_BAD_GATEWAY,
        )
    if isinstance(exc, UpstreamError):
        logger.warning("upstream unavailable: %s", exc)
        return _envelope(
            "upstream_unavailable",
            f"The {exc.service} service is temporarily unavailable. Please try again.",
            status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    if isinstance(exc, RequestDataTooBig):
        return _envelope(
            "request_too_large",
            "The request is too large.",
            status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
        )

    response = drf_exception_handler(exc, context)
    if response is None:
        logger.exception("unhandled error", exc_info=exc)
        return _envelope("internal_error", "Something went wrong.", 500)

    if isinstance(exc, drf_exc.ValidationError):
        return _envelope(
            "validation_error", "Some inputs are invalid.", response.status_code, response.data
        )
    if isinstance(exc, drf_exc.Throttled):
        wait = int(getattr(exc, "wait", None) or 60)
        return _envelope(
            "rate_limited",
            f"Too many requests. Please try again in {_wait(wait)}.",
            status.HTTP_429_TOO_MANY_REQUESTS,
            headers={"Retry-After": str(wait)},
        )
    detail = (
        response.data.get("detail", "Request failed.")
        if isinstance(response.data, dict)
        else "Request failed."
    )
    code = getattr(exc, "default_code", "error")
    return _envelope(str(code), str(detail), response.status_code)
