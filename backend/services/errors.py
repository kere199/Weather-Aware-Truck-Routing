"""Business-level failures raised by the service layer and mapped to HTTP by the API layer."""


class ServiceError(Exception):
    code = "service_error"

    def __init__(self, message: str, details: dict[str, object] | None = None) -> None:
        super().__init__(message)
        self.message = message
        self.details = details or {}


class NoRouteFound(ServiceError):
    code = "no_route_found"


class RouteTooLong(ServiceError):
    code = "route_too_long"


class PlanNotFound(ServiceError):
    code = "plan_expired"
