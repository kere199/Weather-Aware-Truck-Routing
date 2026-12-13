"""Find up to three distinct truck routes: native alternatives for short trips, generated
detours for longer ones (docs/DECISIONS.md, D1)."""

from __future__ import annotations

import hashlib
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

from django.core.cache import cache

from domain.alternatives import (
    WAYPOINT_PLAN,
    choose_waypoint,
    detour_transect,
    judge_candidate,
    preferred_waypoint,
    trim_spurs,
)
from domain.geo import haversine_m, interpolate_along, simplify_indices
from domain.models import LatLon, RoutePath, SnappedPoint
from domain.roads import main_highways
from domain.timeline import build_route_path
from domain.units import lb_to_tonnes, m_to_miles, miles_to_m
from integrations.errors import UpstreamError, UpstreamRejected
from integrations.routing.base import ProviderRoute, RoutingProvider
from integrations.routing.ors import NATIVE_ALTERNATIVES_MAX_M

from .errors import NoRouteFound, RouteTooLong

logger = logging.getLogger(__name__)

TARGET_ROUTES = 3
TRACTOR_TRAILER_TARE_T = 15.0  # empty tractor + 53' trailer, ~33,000 lb
MAX_ROUTE_MI = 2_500
# The provider's limit is on road distance; 90% of it as the crow flies is a safe first guess.
NATIVE_ALTERNATIVES_CROW_M = 0.9 * NATIVE_ALTERNATIVES_MAX_M
CACHE_TTL_S = 3600
ROUTE_IDS = "ABC"
INGEST_TOLERANCE_M = 15.0
# Detour batches are skipped once this much time has passed, keeping the worst-case request
# (slow provider + retries) well inside the gunicorn worker timeout.
DETOUR_START_BUDGET_S = 15.0
LABEL_SAMPLES_PER_ROUTE = 60


@dataclass(frozen=True, slots=True)
class FoundRoute:
    id: str
    label: str
    path: RoutePath
    generated: bool  # True when built from a detour waypoint rather than provider-native


@dataclass(frozen=True, slots=True)
class RouteSearch:
    routes: tuple[FoundRoute, ...]
    warnings: tuple[str, ...]
    # False when the provider failed or was too slow for some alternatives: asking again later
    # may find more, so the result must not be cached.
    complete: bool = True


def gross_weight_t(load_lb: float) -> float:
    return TRACTOR_TRAILER_TARE_T + lb_to_tonnes(load_lb)


class RouteFinder:
    def __init__(self, provider: RoutingProvider) -> None:
        self._provider = provider

    def find(self, origin: LatLon, destination: LatLon, load_lb: float) -> RouteSearch:
        weight_t = round(gross_weight_t(load_lb))  # 1 t buckets keep the cache effective
        key = self._cache_key(origin, destination, weight_t)
        cached: RouteSearch | None = cache.get(key)
        if cached is not None:
            return cached
        result = self._search(origin, destination, weight_t)
        if result.complete:
            cache.set(key, result, timeout=CACHE_TTL_S)
        return result

    def _search(self, origin: LatLon, destination: LatLon, weight_t: float) -> RouteSearch:
        started = time.monotonic()
        native = haversine_m(origin, destination) < NATIVE_ALTERNATIVES_CROW_M
        try:
            if native:
                try:
                    first = self._provider.route(
                        [origin, destination], weight_t, alternatives=TARGET_ROUTES
                    )
                except UpstreamRejected:
                    # Road distance can exceed the provider's native-alternatives limit even
                    # when the crow-flies distance does not; fall back to generated detours.
                    first = self._provider.route([origin, destination], weight_t)
            else:
                first = self._provider.route([origin, destination], weight_t)
        except UpstreamRejected as exc:
            raise NoRouteFound(
                "No truck route was found between these places.", {"provider": exc.message}
            ) from exc

        base = _to_path(first[0])
        if base.distance_m > miles_to_m(MAX_ROUTE_MI):
            raise RouteTooLong(
                f"Trips longer than {MAX_ROUTE_MI:,} miles are not supported.",
                {"distance_mi": round(m_to_miles(base.distance_m))},
            )

        kept: list[tuple[ProviderRoute, RoutePath, bool]] = [(first[0], base, False)]
        for candidate in first[1:]:
            self._consider(candidate, base, kept, generated=False)

        complete = True
        if len(kept) < TARGET_ROUTES:
            for batch in self._detour_waypoints(base):
                if len(kept) == TARGET_ROUTES:
                    break
                if time.monotonic() - started > DETOUR_START_BUDGET_S:
                    complete = False
                    break
                candidates, all_answered = self._fetch_detours(origin, destination, batch, weight_t)
                complete = complete and all_answered
                for candidate in candidates:
                    if len(kept) < TARGET_ROUTES:
                        self._consider(candidate, base, kept, generated=True)

        warnings = []
        if len(kept) == TARGET_ROUTES:
            complete = True
        elif complete:
            found = (
                "one sensible route was" if len(kept) == 1 else f"{len(kept)} distinct routes were"
            )
            warnings.append(f"Only {found} found between these places.")
        else:
            warnings.append(
                "The routing service did not return every alternative. "
                "Plan again in a minute to look for more routes."
            )
        return RouteSearch(self._label(kept), tuple(warnings), complete)

    def _consider(
        self,
        candidate: ProviderRoute,
        base: RoutePath,
        kept: list[tuple[ProviderRoute, RoutePath, bool]],
        generated: bool,
    ) -> None:
        path = _to_path(candidate, trim=generated)
        verdict = judge_candidate(path, base, [k[1] for k in kept])
        logger.info("route candidate generated=%s verdict=%s", generated, verdict.reason)
        if verdict.keep:
            kept.append((candidate, path, generated))

    def _detour_waypoints(self, base: RoutePath) -> list[list[LatLon]]:
        """Waypoints per batch, placed on real highways beside the base route (one lookup)."""
        transects = [[detour_transect(base, pos, side) for pos, side in b] for b in WAYPOINT_PLAN]
        points = [p for batch in transects for transect in batch for p in transect]
        roads = self._snap(points)
        if roads is None:
            return [[preferred_waypoint(t) for t in batch] for batch in transects]
        out: list[list[LatLon]] = []
        start = 0
        for batch in transects:
            waypoints = []
            for transect in batch:
                via = choose_waypoint(roads[start : start + len(transect)])
                start += len(transect)
                if via is not None:
                    waypoints.append(via)
            if waypoints:
                out.append(waypoints)
        return out

    def _snap(self, points: list[LatLon]) -> list[SnappedPoint | None] | None:
        """Road lookup; None if the service fails, since planning can go on without it."""
        try:
            return self._provider.snap(points)
        except UpstreamError as exc:
            logger.warning("road lookup failed: %s", exc)
            return None

    def _fetch_detours(
        self, origin: LatLon, destination: LatLon, waypoints: list[LatLon], weight_t: float
    ) -> tuple[list[ProviderRoute], bool]:
        """Candidates, and whether the provider gave an answer for every waypoint."""
        all_answered = True

        def fetch(via: LatLon) -> ProviderRoute | None:
            nonlocal all_answered
            try:
                return self._provider.route([origin, via, destination], weight_t)[0]
            except UpstreamRejected as exc:  # a real answer: no truck route through there
                logger.info("detour not routable: %s", exc)
            except UpstreamError as exc:  # one failed detour must not fail the plan
                logger.warning("detour candidate failed: %s", exc)
                all_answered = False
            return None

        with ThreadPoolExecutor(max_workers=len(waypoints)) as pool:
            results = list(pool.map(fetch, waypoints))
        return [r for r in results if r is not None], all_answered

    def _label(self, kept: list[tuple[ProviderRoute, RoutePath, bool]]) -> tuple[FoundRoute, ...]:
        """'via I 80 / I 15': the route's main highway, then the first one that sets it apart."""
        n = LABEL_SAMPLES_PER_ROUTE
        samples = [
            interpolate_along(path.coords, path.cum_dist_m, path.distance_m * (i + 0.5) / n)[0]
            for _, path, _ in kept
            for i in range(n)
        ]
        roads = self._snap(samples)
        used: set[str] = set()
        out = []
        for r, (provider_route, path, generated) in enumerate(kept):
            highways = (
                main_highways([s.road_name if s else "" for s in roads[r * n : (r + 1) * n]])
                if roads
                else []
            )
            candidates = highways or list(provider_route.road_names)
            others = candidates[1:]
            names = candidates[:1] + ([c for c in others if c not in used] or others)[:1]
            used.update(names)
            label = "via " + " / ".join(names) if names else f"Route {ROUTE_IDS[r]}"
            out.append(FoundRoute(ROUTE_IDS[r], label, path, generated))
        return tuple(out)

    @staticmethod
    def _cache_key(origin: LatLon, destination: LatLon, weight_t: float) -> str:
        o, d = origin, destination
        raw = f"{o.lat:.4f},{o.lon:.4f}|{d.lat:.4f},{d.lon:.4f}|{weight_t}"
        return "routes:v3:" + hashlib.sha256(raw.encode()).hexdigest()[:32]


def _to_path(route: ProviderRoute, trim: bool = False) -> RoutePath:
    """Full-resolution timing, then drop vertices that add no shape (< 15 m deviation).

    Distance and drive time stay exact at every kept vertex; this cuts ~80% of the points the
    provider sends, which shrinks cache entries and speeds up every later step.
    """
    full = build_route_path(route.coords, route.spans, provider_distance_m=route.distance_m)
    if trim:
        full = trim_spurs(full)
    keep = simplify_indices(full.coords, INGEST_TOLERANCE_M)
    return RoutePath(
        coords=tuple(full.coords[i] for i in keep),
        cum_dist_m=tuple(full.cum_dist_m[i] for i in keep),
        cum_drive_s=tuple(full.cum_drive_s[i] for i in keep),
    )
