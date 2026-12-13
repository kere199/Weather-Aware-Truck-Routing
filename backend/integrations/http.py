"""Shared outbound HTTP: explicit timeouts, bounded retries, typed errors, no secret leakage.

* Retries only idempotent-safe failures (timeouts, connection errors, 5xx) with jittered
  exponential backoff. 429s are *not* retried: retrying burns the per-minute quota faster.
* Never logs URLs or query strings (they may carry addresses or keys); logs service, path,
  status and latency only.
"""

from __future__ import annotations

import logging
import random
import threading
import time
from collections.abc import Callable
from typing import Any

import httpx

from .errors import (
    UpstreamBadResponse,
    UpstreamRateLimited,
    UpstreamRejected,
    UpstreamUnavailable,
)

logger = logging.getLogger(__name__)

DEFAULT_TIMEOUT = httpx.Timeout(10.0, connect=3.0)
MAX_ERROR_TEXT = 200


class HttpClient:
    def __init__(
        self,
        service: str,
        base_url: str,
        headers: dict[str, str] | None = None,
        timeout: httpx.Timeout = DEFAULT_TIMEOUT,
        retries: int = 2,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self.service = service
        self.retries = retries
        self._client = httpx.Client(
            base_url=base_url,
            headers={"Accept": "application/json", **(headers or {})},
            timeout=timeout,
            transport=transport,
            limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
            follow_redirects=False,
        )

    def get(self, path: str, params: dict[str, Any] | None = None) -> Any:
        return self._request("GET", path, params=params)

    def post(self, path: str, json: dict[str, Any]) -> Any:
        return self._request("POST", path, json=json)

    def _request(self, method: str, path: str, **kwargs: Any) -> Any:
        attempt = 0
        while True:
            started = time.perf_counter()
            try:
                response = self._client.request(method, path, **kwargs)
            except httpx.TimeoutException as exc:
                error: Exception = UpstreamUnavailable(
                    self.service, f"timeout ({type(exc).__name__})"
                )
            except httpx.TransportError as exc:
                error = UpstreamUnavailable(
                    self.service, f"connection error ({type(exc).__name__})"
                )
            else:
                elapsed_ms = (time.perf_counter() - started) * 1000
                logger.info(
                    "upstream call service=%s path=%s status=%s ms=%.0f",
                    self.service,
                    path,
                    response.status_code,
                    elapsed_ms,
                )
                if response.status_code < 400:
                    return self._parse(response)
                error = self._error_for(response)
                if not isinstance(error, UpstreamUnavailable):
                    raise error  # 4xx: retrying cannot help

            if attempt >= self.retries:
                raise error
            attempt += 1
            time.sleep(min(2.0, 0.25 * 2**attempt) * (0.5 + random.random()))  # noqa: S311

    def _parse(self, response: httpx.Response) -> Any:
        try:
            return response.json()
        except ValueError as exc:
            raise UpstreamBadResponse(self.service, "response is not valid JSON") from exc

    def _error_for(self, response: httpx.Response) -> Exception:
        status = response.status_code
        if status == 429:
            retry_after = response.headers.get("Retry-After", "")
            return UpstreamRateLimited(
                self.service, int(retry_after) if retry_after.isdigit() else None
            )
        if status >= 500:
            return UpstreamUnavailable(self.service, f"HTTP {status}")
        if status in (401, 403):
            # Misconfiguration on our side (bad/expired key). Logged loudly, shown generically.
            logger.error("upstream auth failed service=%s status=%s", self.service, status)
            return UpstreamUnavailable(self.service, "authentication failed")
        return UpstreamRejected(self.service, _safe_message(response))

    def close(self) -> None:
        self._client.close()


def _safe_message(response: httpx.Response) -> str:
    """A short provider error message suitable for showing to users (no raw bodies)."""
    try:
        body = response.json()
    except ValueError:
        return f"request rejected (HTTP {response.status_code})"
    err = body.get("error") if isinstance(body, dict) else None
    msg = err.get("message") if isinstance(err, dict) else err if isinstance(err, str) else None
    if not msg and isinstance(body, dict):
        msg = body.get("reason")
    return str(msg or f"request rejected (HTTP {response.status_code})")[:MAX_ERROR_TEXT]


_clients: dict[str, HttpClient] = {}
_lock = threading.Lock()


def shared_client(key: str, factory: Callable[[], HttpClient]) -> HttpClient:
    """Process-wide client per service (connection pooling). httpx.Client is thread-safe."""
    with _lock:
        if key not in _clients:
            _clients[key] = factory()
        return _clients[key]
