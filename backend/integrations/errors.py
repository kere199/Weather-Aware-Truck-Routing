"""Typed failures of third-party services. Adapters raise only these, never raw httpx errors."""


class UpstreamError(Exception):
    """Base class for third-party service failures."""

    def __init__(self, service: str, message: str) -> None:
        super().__init__(f"{service}: {message}")
        self.service = service
        self.message = message


class UpstreamUnavailable(UpstreamError):
    """Timeout, connection error or 5xx after retries."""


class UpstreamRateLimited(UpstreamError):
    """The provider rejected the call because a quota was exhausted."""

    def __init__(self, service: str, retry_after_s: int | None = None) -> None:
        super().__init__(service, "rate limited")
        self.retry_after_s = retry_after_s


class UpstreamBadResponse(UpstreamError):
    """The provider answered, but not with something we can understand."""


class UpstreamRejected(UpstreamError):
    """The provider understood the request but cannot fulfil it (e.g. no route between points)."""
