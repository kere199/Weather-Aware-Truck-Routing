# Weather-Aware Truck Routing — Original Project Plan

> **This is the original plan, kept as a record. It does not describe the finished app.** The build changed many details: Part G lists them, and the [README](../README.md) and [DECISIONS](DECISIONS.md) describe how the app works now.
> Priorities: **P0** = essential, **P1** = strongly improves correctness, **P2** = nice to have.

---

## Part A — The Whole Picture

### A.1 Goal

A driver enters origin, destination, departure time, and load weight. The system:

1. Gets **3 route alternatives** from a routing API.
2. Builds a **truck-realistic timeline** along each route (when the truck is where).
3. Places **checkpoints every 10 / 25 / 50 miles** (user-selected) and fetches the forecast **for the hour the truck arrives** at each checkpoint.
4. Classifies each checkpoint with the **risk table + load rules**.
5. Aggregates per route (miles per risk level, average risk, travel time) and **recommends** one using a fixed ranking order.
6. Renders routes, checkpoints, ETAs, risk, summaries on a **map**, plus a **corridor weather heatmap** with a smooth **0–48 h slider**.

### A.2 Architecture

```
Browser (React + TS, Vite)
 ├─ TripForm ─────────────┐
 ├─ RoutePanel (cards)    │  same-origin /api/v1/*  (no CORS, no keys in browser)
 ├─ Map (MapLibre + deck.gl)
 └─ ForecastSlider        │
                          ▼
Django + DRF (stateless, gunicorn) ──── Redis (cache + throttle counters + plan store)
 ├─ api/          HTTP layer: validation, serialization, throttling, error mapping
 ├─ services/     orchestration: plan_trip, build_heatmap
 ├─ domain/       PURE python (no Django, no I/O): geo, timeline/HOS, checkpoints,
 │                risk, aggregation, recommendation, corridor grid
 └─ integrations/ adapters behind interfaces: routing, geocoding, weather (+ shared HTTP client)
                          │
                          ▼
     OpenRouteService (routing + geocoding)           Open-Meteo (hourly forecast)
```

**Key design principles**

- **Domain core is pure and fully unit-tested.** All critical logic (risk, ETA, recommendation) lives in plain Python functions with no network or Django dependency.
- **Ports & adapters.** `RoutingProvider`, `Geocoder`, and `WeatherProvider` are Protocols. Swapping providers means writing one adapter, and tests use fake adapters.
- **Stateless web tier.** All shared state (cache, throttle counters, short-lived plans) lives in Redis, so instances can scale horizontally.
- **One source of truth for risk.** The backend computes every risk level, including heatmap cells. The frontend only renders.
- **Internal units are SI + UTC** (meters, seconds, aware UTC datetimes). Weather thresholds stay in imperial, as the risk table defines them. Conversions live in one module.

### A.3 Tech stack

| Layer | Choice | Why |
|---|---|---|
| Backend | Python 3.12, Django 5, DRF, drf-spectacular | Required stack; OpenAPI schema for free |
| HTTP client | httpx (timeouts, retries via small wrapper) | Modern, testable (respx) |
| Validation of upstream data | pydantic v2 models in adapters | Fail loudly on unexpected API shapes |
| Cache / throttle / plan store | Redis (django-redis); LocMem in dev/tests | Shared across instances |
| Server | gunicorn (gthread workers) + WhiteNoise for static | Simple, production-grade |
| Frontend | React 18, TypeScript (strict), Vite | Required stack; fast builds |
| Data fetching / state | TanStack Query (server state), Zustand (UI state) | Avoids prop drilling and re-render storms |
| Map | MapLibre GL + react-map-gl + deck.gl overlay | GPU rendering, open-source tiles, no key leakage |
| Basemap tiles | OpenFreeMap (no key) | Zero secrets in the browser |
| Weather | Open-Meteo | Free, hourly, mph/inch units, separate rain/snowfall, multi-location |
| Routing/geocoding | **OpenRouteService** (`driving-hgv` truck profile + Pelias geocoding/autocomplete) | Free, no billing; truck-aware with weight restrictions; one key for routing + geocoding |
| Quality | ruff, mypy, pytest, respx; eslint, tsc, vitest | CI gates |
| Delivery | Docker multi-stage image, GitHub Actions, Render/Railway | One deploy unit, same origin |

### A.4 Repository layout

```
.
├─ backend/
│  ├─ pyproject.toml / uv.lock
│  ├─ manage.py
│  ├─ config/                 settings/{base,dev,prod,test}.py, urls.py, wsgi.py
│  ├─ domain/                 models.py, units.py, geo.py, timeline.py, checkpoints.py,
│  │                          risk.py, aggregate.py, recommend.py, corridor.py
│  ├─ integrations/           http.py, routing/{base,ors,fake}.py,
│  │                          geocoding/{base,...}.py, weather/{base,open_meteo,fake}.py
│  ├─ services/               plan_trip.py, heatmap.py, plan_store.py, weather_cache.py
│  ├─ api/                    serializers.py, views.py, urls.py, throttles.py, errors.py
│  └─ tests/                  unit/ (domain), integration/ (adapters w/ fixtures), api/
├─ frontend/
│  └─ src/
│     ├─ api/                 client.ts, types.ts (generated from OpenAPI), queries.ts
│     ├─ features/trip-form/  TripForm, PlaceAutocomplete
│     ├─ features/routes/     RecommendationBanner, RouteCard, CheckpointTable
│     ├─ features/map/        TripMap, layers/{routes,checkpoints,heatmap,truck}.ts
│     ├─ features/forecast/   ForecastSlider, Legend
│     ├─ lib/                 risk-colors.ts, format.ts, time.ts
│     └─ store/               ui-store.ts
├─ Dockerfile, docker-compose.yml, .env.example, .github/workflows/ci.yml
├─ README.md
└─ docs/ PLAN.md, DECISIONS.md (assumptions + ADR-style notes)
```

### A.5 Phases

| Phase | Content | Priority |
|---|---|---|
| 0 | Repo setup, tooling, provider spikes | P0 |
| 1 | Domain core (risk, geo, timeline, checkpoints, aggregation, recommendation) + tests | P0 |
| 2 | Integrations (routing, geocoding, weather, cache) | P0 |
| 3 | API + orchestration + security hardening | P0 |
| 4 | Frontend: form, results panel, map | P0 |
| 5 | Heatmap + 0–48 h slider + truck marker | P0 |
| 6 | CI, Docker, deploy, smoke test | P0 |
| 7 | README, DECISIONS | P0 |

**Cut line:** if behind schedule, drop P2 items first, then P1 items in the reverse order listed. P0 items are never dropped.

---

## Part B — Detailed Plan per Part

### Phase 0 — Setup & de-risking

**T0.1 Repository scaffolding (P0)**
- Create `backend/` (Django project `config`, apps as plain packages) and `frontend/` (Vite React TS).
- Add `.gitignore`, `.editorconfig`, and `.env.example` with all variables, values blank.
- Add pre-commit with ruff, ruff-format, eslint, prettier, and a gitleaks secret scan.
- Add `docker-compose.yml` with Redis for local development.
- *Done when:* `make dev` (or two documented commands) runs the backend and frontend, and the frontend proxies `/api` to Django.

**T0.2 Provider spike: routing (P0)** — provider decided: **OpenRouteService** (free, no billing)
- Write a throwaway script under `scripts/spikes/` (not shipped) that calls ORS `driving-hgv` for 3 test trips:
  - short (~60 mi)
  - medium (Dallas → Denver, ~800 mi)
  - long (Chicago → LA, ~2,000 mi)
- Record:
  - how many native alternatives come back (`alternative_routes`), and whether the reported ~100 km distance limit applies
  - per-segment durations (`extra_info`/`segments.steps` durations) for the timeline
  - effect of `options.vehicle_type=hgv` + `profile_params.restrictions.weight`
  - free-tier quotas (directions/day, geocode & autocomplete/day)
- Record the findings in `docs/DECISIONS.md`.

**T0.3 Provider spike: weather (P0)**
- Confirm Open-Meteo for multiple locations: maximum locations per request and the URL length limit.
- Confirm how calls are counted: multi-location requests count roughly per location. This drives the caching design.
- Confirm hourly variables: `wind_speed_10m`, `wind_gusts_10m`, `rain`, `showers`, `snowfall`, with `wind_speed_unit=mph`, `precipitation_unit=inch`, `timezone=GMT`, `timeformat=unixtime`.
- Confirm that hourly precipitation and snowfall are the **sum over the preceding hour**.

### Phase 1 — Domain core

All modules are pure functions over frozen dataclasses, with no I/O.

**T1.1 Domain models & units (P0)** — `domain/models.py`, `domain/units.py`
- `LatLon`
- `RoutePath`: coordinates, cumulative meters, cumulative drive seconds, provider distance/duration
- `TimelinePoint`
- `Checkpoint`: index, distance_m, lat/lon, eta_utc, segment_m (the miles it represents)
- `WeatherSample`: wind_mph, gust_mph, rain_in_hr, snow_in_hr, valid_time
- `RiskLevel(IntEnum)`: LOW=0, MODERATE=1, HIGH=2, SEVERE=3, NO_TRAVEL=4. `UNKNOWN` is a separate flag, **never** an int on the scale.
- `RiskAssessment`: per-factor levels, overall level, `drivers` (which factors set the overall level), `load_rule_applied`
- `RouteSummary`, `Recommendation`
- `units.py`: `METERS_PER_MILE = 1609.344`, plus conversion helpers. Nothing else converts units.

**T1.2 Risk engine (P0)** — `domain/risk.py`
- Thresholds are table-driven (one constant table mirroring the risk table), not if-chains.
- Ranges are **half-open**: `[lower, upper)`, with two exceptions:

| Factor | Low | Moderate | High | Severe | No Travel |
|---|---|---|---|---|---|
| Wind (mph) | < 25 | [25, 35) | [35, 45) | [45, 55) | ≥ 55 |
| Rain (in/hr) | < 0.10 | [0.10, 0.25) | [0.25, 0.50) | [0.50, 1.00] | > 1.00 |
| Snow (in/hr) | < 0.5 | [0.5, 1.0) | [1.0, 2.0) | [2.0, 3.0] | > 3.0 |

  "No Travel" for rain and snow is strictly "> 1.00" and "> 3.0". So exactly 1.00 and 3.0 are Severe, and the top of the Severe band is closed. Wind uses "≥ 55", so exactly 55 is No Travel.
- **Load rules** escalate the wind level only, using "> 30,000 lb" and "> 40,000 lb" exactly as written:
  - wind level SEVERE (45–54) and load > 30,000 → NO_TRAVEL
  - wind level HIGH (35–44) and load > 40,000 → SEVERE
  - wind ≥ 55 → NO_TRAVEL (already covered by the table, kept explicitly for readability)
- Overall level = max(wind, rain, snow). `drivers` lists every factor at that maximum, so the UI can say "Severe — wind 47 mph (load > 30k lb → No Travel)".
- Missing input (None) → UNKNOWN. **Missing data is never treated as Low.**
- Rain rate = `rain + showers` (Open-Meteo splits them). Snow = `snowfall` (inches of snow depth per hour, which is how the table is defined).
- Wind classification uses **sustained 10 m wind**. Gusts are shown for information. This choice is configurable in one constant and documented in DECISIONS.md.
- *Tests:* parametrized boundary tests for every edge (24.99, 25, 34.99, 35, …, 0.0999, 0.10, 0.25, 1.00, 1.0001, 3.0, 3.0001), the load-rule edges (30,000 vs 30,001; 40,000 vs 40,001), None handling, and drivers output. Optional: a Hypothesis property test that the level is monotonic in each input.

**T1.3 Geometry helpers (P0)** — `domain/geo.py`
- Haversine distance.
- Cumulative distance along a polyline.
- `interpolate_at(distance_m)`, using binary search over cumulative distance.
- Douglas–Peucker simplification for display payloads.
- Point-to-polyline distance for the corridor grid (approximate, on simplified geometry).
- Normalize polyline length to the provider's reported distance (scale factor), so mileposts match the provider's total.

**T1.4 Truck timeline / ETA (P0 base, P1 HOS)** — `domain/timeline.py`
- **Base (P0):** cumulative drive time along the route from the provider's **per-segment durations**. If durations are unavailable, fall back to distance-proportional allocation and log a warning.
- **Truck speed correction (P1):** per segment, `duration = max(provider_duration, length / TRUCK_MAX_SPEED)` with `TRUCK_MAX_SPEED = 65 mph`. This only matters when the provider is car-based.
- **Hours-of-service rest model (P1, toggle, default ON):** a simplified FMCSA model.
  - 30-min break after 8 h cumulative driving.
  - 10 h off-duty after 11 h driving.
  - The driver is assumed to start fresh.
  - The model inserts stop events into the timeline.
  - Mapping: `drive_seconds → wall_clock_eta`. A rest stop happens *at a location*, so the truck sits there while time passes.
  - This matters: a 2,000-mile trip takes ~31 h of driving but ~50 h of wall-clock time. Without HOS, the weather would be sampled at the wrong hours.
- API: `eta_at(distance_m) -> datetime` and `position_at(time) -> (LatLon, distance_m)`. The second one powers the truck marker on the slider.
- *Tests:* a constant-speed route gives the expected ETAs; HOS inserts breaks at exactly 8 h and 11 h of driving; `position_at` during a rest stop returns the rest location.

**T1.5 Checkpoint placement (P0)** — `domain/checkpoints.py`
- Checkpoints at mile 0 (origin), N, 2N, …, plus the destination. N ∈ {10, 25, 50}.
- Each checkpoint represents the stretch of road nearest to it: from the midpoint to the previous checkpoint to the midpoint to the next one. Origin and destination get half-segments.
- **Invariant:** the sum of `segment_m` equals the route length exactly. This is tested.
- Very short routes (< N) get origin + destination only.
- *Tests:* invariant holds for N = 10, 25, 50 across random lengths; checkpoint positions are correct.

**T1.6 Forecast-hour alignment (P0)** — inside `domain/risk.py` or `domain/weather_lookup.py`
- Precipitation and snowfall at hourly timestamp T cover (T−1h, T]. For an ETA at 14:20, use the value stamped **15:00**, i.e. `ceil(ETA)`.
- Wind is instantaneous, so use the **nearest** hour.
- An ETA outside the available forecast range → UNKNOWN, with reason `"beyond_forecast_horizon"`.
- *Tests:* the alignment edge cases (exactly on the hour, :59, :01).

**T1.7 Route aggregation (P0)** — `domain/aggregate.py`
- Per route:
  - miles per level (LOW … NO_TRAVEL, plus UNKNOWN miles)
  - distance-weighted average risk over **known** miles only
  - drive time, rest time, total time, arrival ETA
  - max level
  - worst checkpoints
- Colored risk segments for the map: consecutive checkpoints with the same level are merged into polyline slices.

**T1.8 Recommendation (P0)** — `domain/recommend.py`
- Sort key, lexicographic, using values rounded to 0.1 mi / 0.001 risk to avoid floating-point noise:
  0. **No-Travel miles** (ascending). No Travel is worse than Severe.
  1. Severe miles
  2. High miles
  3. Average risk
  4. Total travel time
- If **every** route has No-Travel miles, still rank them, but set `recommendation.status = "no_safe_route"` and suggest a later departure. The UI shows a prominent warning.
- If the UNKNOWN share of a route exceeds 20 %, attach a warning that confidence is low. UNKNOWN miles are **not** counted as safe.
- **Explanation generator:** compare the winner with each other route and name the first criterion that decided it, e.g. *"Route B: 0 Severe miles vs 38 on Route A; 12 min longer."*
- *Tests:* each criterion decides when the earlier ones tie; the No-Travel rule; the all-No-Travel case; stable ordering on full ties (fall back to the provider's order).

**T1.9 Corridor grid (P0)** — `domain/corridor.py`
- Union bounding box of all routes, buffered by ~40 km, on a lat/lon grid.
- Default spacing 0.25°. **Spacing adapts** so the cell count stays ≤ `MAX_HEATMAP_CELLS` (~500).
- Keep only cells within the buffer distance of any (simplified) route.
- Grid coordinates are **snapped** (lat/lon multiples of the spacing), so caches are shared across users and requests.

### Phase 2 — Integrations

**T2.1 Shared HTTP client (P0)** — `integrations/http.py`
- One httpx client per process with connection pooling and explicit timeouts (connect 3 s, read 10 s).
- Bounded retry, 2 attempts, exponential backoff with jitter, **only** on 429/5xx/timeouts.
- Upstream errors map to typed exceptions: `UpstreamUnavailable`, `UpstreamRateLimited`, `UpstreamBadResponse`.
- Logs each upstream call with service, duration, and status. **The query string is never logged**, because it may contain API keys and addresses.

**T2.2 Routing adapter (P0)** — `integrations/routing/{base,here|mapbox,fake}.py`
- `RoutingProvider.get_routes(origin, dest, truck: TruckProfile, max_alternatives=3) -> list[RoutePath]`.
- ORS: `POST /v2/directions/driving-hgv/geojson` with `alternative_routes` (native, when the trip is short enough), `profile_params.restrictions.weight` (tonnes, from load + assumed tare), `elevation=false`, `instructions=true` (gives per-step durations and distances for the timeline). The API key goes in the `Authorization` header, never in the URL.
- The response is parsed into pydantic models, then into domain `RoutePath`.
- **Fewer than 3 routes (P0):** a `fill_alternatives` service generates via-waypoint routes.
  - Offset the route's midpoint perpendicular by ±15 % of the straight-line distance, then request again.
  - **Deduplicate** by geometry overlap: a route that shares more than 85 % of its length with an existing one is discarded.
  - If still fewer than 3, return what exists plus a `warnings[]` entry. The UI explains it.
- Cache key: rounded origin/dest (4 dp) + weight class + provider. TTL 1 h.

**T2.3 Geocoding / autocomplete (P0)** — `integrations/geocoding/*`
- `suggest(query, bias)` returns up to 6 `{label, lat, lon}`.
- `geocode(query)` returns the top result.
- Restrict to US/Canada (units and road network make sense there). Documented.
- Cache suggestions for 24 h, keyed by normalized query.

**T2.4 Weather adapter + cache (P0)** — `integrations/weather/open_meteo.py`, `services/weather_cache.py`
- `get_hourly(points: list[LatLon], start: datetime, hours: int) -> dict[cell_key, HourlySeries]`.
- **Cell snapping:** checkpoints snap to a 0.1° grid (~7 mi), close to the forecast models' native resolution. Heatmap cells use the corridor grid. Snapping lets the three routes share lookups, because alternatives overlap heavily.
- **Cache-first:** key `wx:v1:{lat}:{lon}:{run_hour}`, where `run_hour` is the current UTC hour. The value is the full hourly series. TTL 60 min.
- Only cache misses are fetched: chunks of ≤ 100 locations per request, run **in parallel** with a bounded thread pool (max 6).
- Request window: `start_hour` → `max(departure + 48 h, last ETA) + 1 h`, capped at the 16-day forecast limit.
- Per-cell failures leave the cell missing, which leads to UNKNOWN downstream. It is never filled with zeros.
- Optional `OPEN_METEO_API_KEY` env var switches to the commercial endpoint if the free quota becomes a problem.

### Phase 3 — API, orchestration, hardening

**T3.1 Orchestrator `plan_trip` (P0)** — `services/plan_trip.py`

```
validate → resolve places (geocode if only text) → routes (cached) → fill/dedupe to 3
→ timeline per route (truck speed + HOS) → checkpoints (interval N)
→ unique weather cells → weather (cache-first, batched, parallel)
→ risk per checkpoint → aggregate per route → recommend
→ store plan (routes, timelines, inputs) in Redis under plan_id (UUID4, TTL 1 h)
→ response
```

- Overall time budget: 20 s, enforced by per-call timeouts and the thread pool deadline. This stays below the gunicorn timeout (60 s).

**T3.2 Heatmap service (P0)** — `services/heatmap.py`
- Load the plan → build the corridor grid → fetch weather (cache) → classify every cell × hour with **the same risk engine and the plan's load weight**.
- Hours 0–48 count from the **departure hour** (floor). Each frame carries its absolute UTC time.
- **Columnar payload:** `cells: {lat:[], lon:[]}`, `times:[49]`, and `risk`, `wind`, `rain`, `snow` as `[hour][cell]` arrays with values rounded to 1–2 decimals. The response is gzipped.
- The response is cached per plan_id.

**T3.3 Endpoints (P0)** — `api/`

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/places/suggest?q=` | Autocomplete (q: 2–120 chars) |
| POST | `/api/v1/trip-plans` | Plan a trip → routes, checkpoints, summaries, recommendation, `plan_id` |
| GET | `/api/v1/trip-plans/{plan_id}/heatmap` | Corridor grid × 49 hours (410 if the plan expired) |
| GET | `/api/health` | Liveness + Redis ping |
| GET | `/api/schema/` | OpenAPI (drf-spectacular) |

Request (`POST /trip-plans`):

```json
{
  "origin": {"label": "Dallas, TX", "lat": 32.78, "lon": -96.80},
  "destination": {"label": "Denver, CO", "lat": 39.74, "lon": -104.99},
  "departure_time": "2026-12-11T08:00:00-06:00",
  "load_weight_lb": 38000,
  "checkpoint_interval_mi": 25,
  "hos_enabled": true
}
```

Response (abridged):

```json
{
  "plan_id": "uuid",
  "generated_at": "…Z",
  "inputs": {"…": "echo"},
  "recommendation": {"route_id": "B", "status": "ok", "reasons": ["…"], "ranking": ["B","A","C"]},
  "routes": [{
    "id": "A", "label": "via I-35 / US-287",
    "geometry": "<encoded polyline6, simplified>",
    "distance_mi": 792.4, "drive_time_s": 45000, "rest_time_s": 1800, "total_time_s": 46800,
    "arrival_eta": "…Z",
    "miles_by_level": {"low": 600.1, "moderate": 150.0, "high": 30.0, "severe": 12.3, "no_travel": 0, "unknown": 0},
    "avg_risk": 0.41, "max_level": "severe",
    "risk_segments": [{"from_mi": 0, "to_mi": 120.5, "level": "low"}],
    "checkpoints": [{
      "mile": 25.0, "lat": 0, "lon": 0, "eta": "…Z", "segment_mi": 25.0,
      "weather": {"wind_mph": 18.2, "gust_mph": 29.0, "rain_in_hr": 0.02, "snow_in_hr": 0.0, "valid_time": "…Z"},
      "risk": {"level": "low", "wind": "low", "rain": "low", "snow": "low",
               "drivers": [], "load_rule_applied": null, "unknown_reason": null}
    }],
    "stops": [{"type": "rest_10h", "mile": 640.2, "start": "…Z", "end": "…Z"}]
  }],
  "warnings": []
}
```

**T3.4 Validation (P0)** — DRF serializers
- lat ∈ [-90, 90], lon ∈ [-180, 180], labels ≤ 200 chars.
- `load_weight_lb` ∈ [1, 80,000]. The upper bound is the US federal gross limit. Values above it are rejected with a clear message.
- `checkpoint_interval_mi` ∈ {10, 25, 50}.
- `departure_time` must include a timezone offset, must not be more than 15 min in the past, and must be at most 7 days ahead (so ETAs stay inside the forecast horizon).
- Origin ≠ destination (minimum straight-line distance 1 mi).
- Route length ≤ 2,500 mi (bounds cost). Longer routes get 422 with an explanation.
- Unknown fields are rejected.

**T3.5 Errors (P0)** — `api/errors.py`
- One error envelope: `{"error": {"code": "...", "message": "...", "details": {...}}}`.

| Status | Meaning |
|---|---|
| 400 | Validation |
| 404 / 410 | Plan unknown / expired |
| 422 | No route found, or too long |
| 429 | Throttled (with `Retry-After`) |
| 502 / 503 | Upstream bad response / unavailable |
| 500 | Unexpected. Generic message, no stack trace |

**T3.6 Security hardening (P0)** — see Part C for the full checklist.

**T3.7 Throttling (P0)** — DRF throttles backed by the Redis cache:
- plan: 10/min and 200/day per IP
- heatmap: 30/min
- suggest: 60/min
- Configure `NUM_PROXIES` so the client IP is read correctly behind the host's proxy.

### Phase 4 — Frontend: form, results, map

**T4.1 App shell & API layer (P0)**
- Layout: desktop has the left panel (form + results) next to the full-height map. Mobile stacks them.
- TypeScript types are **generated from the OpenAPI schema** (`openapi-typescript`), with a small script `npm run gen:api`.
- TanStack Query hooks: `usePlaceSuggest` (debounced 250 ms, min 2 chars, abort on change), `usePlanTrip` (mutation), `useHeatmap(planId)`.
- Central fetch wrapper: parses the error envelope into user-facing messages and handles 429 using `Retry-After`.

**T4.2 Trip form (P0)**
- `PlaceAutocomplete` for origin and destination: keyboard navigable, ARIA combobox.
- Departure time: `datetime-local`, defaulting to the next full hour, sent as an ISO string with the browser's offset. The timezone is shown next to the field.
- Load weight (lb), with a hint about the 30k/40k thresholds.
- Interval as a segmented control: 10 / 25 / 50 mi.
- HOS toggle.
- Client-side validation mirrors the server's, but the server remains authoritative.
- The submit button is disabled while a request is in flight. Changed inputs mark results as stale.

**T4.3 Results panel (P0)**
- `RecommendationBanner`: the chosen route, the reasons, and the status (ok / no_safe_route / low confidence).
- `RouteCard` ×3: color swatch, label, distance, drive/total time, arrival ETA, **stacked bar of miles per risk level**, average risk, max level, and warnings. Clicking selects the route.
- `CheckpointTable` for the selected route: mile, ETA (local time), wind/gust, rain, snow, level badge, and driver text. A row click flies the map to that checkpoint.
- Risk badges use **color + text label + icon**, never color alone, for colorblind accessibility.

**T4.4 Map (P0)**
- MapLibre + OpenFreeMap style; deck.gl `MapboxOverlay` (interleaved) for data layers.
- Layers:
  - Unselected routes: thin and muted.
  - Selected/recommended route: **colored by `risk_segments`**.
  - Checkpoints: `ScatterplotLayer` colored by level, with hover tooltip and click details.
  - Origin/destination pins.
  - Rest stops (if HOS is on).
- Popups and tooltips are **rendered by React**. Never use `setHTML` with provider strings (XSS).
- Fit bounds on new results. Selection is synced between map and panel through the Zustand store.
- Layers are memoized with `useMemo`, and data arrays are created once per plan.

### Phase 5 — Heatmap & 0–48 h slider

**T5.1 Data prep (P0)**
- After the plan returns, `useHeatmap(planId)` loads the payload **in parallel** with the map render, so routes appear first.
- Convert the payload once into typed arrays: `Float32Array` per variable, frame-major. Changing hour is then a subarray view with no allocation.

**T5.2 Heatmap layer (P0)**
- deck.gl `HeatmapLayer` with **`aggregation: 'MEAN'`**, so it shows the *value* field, not point density. `getWeight` reads `frame[hour][i]`, and `updateTriggers: {getWeight: hour}`.
- Variable selector: **Risk (default)** / Wind / Rain / Snow. Each has a fixed domain (`colorDomain`) so colors are comparable across hours. Fixed domains, not auto-scaling, prevent flicker.
- Fallback if MEAN looks wrong at low zoom: a `GridCellLayer` with discrete risk colors. Decide during implementation.
- Opacity control, plus a legend that matches the risk palette.

**T5.3 Slider (P0)**
- Range 0–48, step 1, keyboard accessible.
- Labels: "+H h · Thu 14:00 (local)".
- **Play/pause** animation at ~4 fps using `requestAnimationFrame` timing.
- Hour state lives in Zustand. Only the heatmap layer, the label, and the truck marker subscribe, **so the panel does not re-render while scrubbing**.

**T5.4 Truck position marker (P1)**
- The marker shows where the selected route's truck is at the slider's time. The backend sends the timeline as compact `[t, mile]` breakpoints, and the client interpolates the position along the decoded polyline.
- If the slider time is before departure or after arrival, the marker sits at origin or destination, labelled accordingly.
- This visually connects the heatmap to the ETA-based checkpoint risk, which is the key insight of the app.

**T5.5 Performance budget (P0)**
- Slider scrubbing at 60 fps on a mid-range laptop.
- Plan response < 6 s cold and < 1.5 s warm cache, for an ~800-mile trip at a 25-mile interval.
- Heatmap payload < 400 KB gzipped.
- The map bundle is code-split, and the initial JS is < 300 KB gzipped (excluding map libraries, which are lazy).
- Verify with the Chrome Performance panel and Lighthouse. Record the numbers in the README.

### Phase 6 — Quality, CI, deployment

**T6.1 Tests (P0)**
- Domain unit tests: risk, checkpoints, timeline, aggregation, recommend, corridor. Target coverage ≥ 90 % on `domain/`.
- Adapter tests with **recorded JSON fixtures** + respx: no live network in CI.
- API tests: validation errors, happy path with fake providers, throttling, 410 for an expired plan.
- Frontend: vitest for `format`, `risk-colors`, timeline interpolation, and a RouteCard render test.
- P2: a Playwright smoke test (plan a trip with mocked API, scrub the slider).

**T6.2 CI — GitHub Actions (P0)**
- Backend: `ruff check`, `ruff format --check`, `mypy`, `pytest --cov`, `pip-audit`.
- Frontend: `eslint`, `tsc --noEmit`, `vitest run`, `vite build`, `npm audit --audit-level=high`.
- Gitleaks secret scan.
- Dependabot for pip, npm, and GitHub Actions.

**T6.3 Docker & deploy (P0)**
- Multi-stage Dockerfile: Node stage builds the frontend, then a Python slim stage copies `dist/`, installs locked dependencies, and runs as a **non-root user**. The container runs `collectstatic`, then gunicorn.
- Django serves the SPA's `index.html` plus static assets via WhiteNoise (hashed filenames → immutable cache headers). One origin means no CORS and no exposed backend URL.
- Host: Render (or Railway) web service + managed Redis. Use a **paid instance (~$7/mo)** or another always-on option, because free tiers sleep and a 30–60 s cold start would make the app feel slow.
- Environment variables are set in the host dashboard only.
- The health check path is `/api/health`.
- *Done when:* the hosted URL plans the 3 test trips end-to-end, and the heatmap slider is smooth.

### Phase 7 — Documentation

**T7.1 README (P0)**
- What it is, a screenshot/GIF, and the live link.
- Architecture diagram, local setup (3 commands), env vars.
- **Logic section:** the risk table interpretation, load rules, ETA/HOS model, forecast-hour alignment, checkpoint mile attribution, recommendation order, and the No-Travel extension.
- Performance notes with measured numbers.
- Known limitations and future work.

**T7.2 DECISIONS.md (P0):** one short entry per assumption or decision.


---

## Part C — Security & Scalability Checklist

### Security

| # | Control | Where |
|---|---|---|
| S1 | All third-party API keys server-side only, read from env; the frontend never sees them (tiles need no key) | settings, integrations |
| S2 | `.env` git-ignored; `.env.example` committed; gitleaks in pre-commit + CI | repo |
| S3 | Prod settings: `DEBUG=False`, `SECRET_KEY` from env (fail fast if missing), strict `ALLOWED_HOSTS`, `CSRF_TRUSTED_ORIGINS` | settings/prod.py |
| S4 | HTTPS: `SECURE_SSL_REDIRECT`, `SECURE_PROXY_SSL_HEADER`, HSTS (1 yr, includeSubDomains), secure cookies | settings/prod.py |
| S5 | Headers: CSP (self + tile/font hosts only; no inline scripts), `X-Content-Type-Options`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, Permissions-Policy | middleware / django-csp |
| S6 | Same-origin deployment; no CORS needed. If split hosting is ever used: explicit allowlist via django-cors-headers, never `*` | deploy |
| S7 | API is stateless and uses no cookie auth: `authentication_classes=[]`, so CSRF does not apply. Admin and sessions are disabled in prod | api |
| S8 | Strict input validation and bounded sizes (Phase 3 T3.4); reject unknown fields | serializers |
| S9 | Rate limiting per IP in Redis, with the correct client IP behind the proxy (`NUM_PROXIES`); protects the upstream quota and the budget | throttles |
| S10 | No user-controlled URLs or hosts in outbound calls (no SSRF); provider base URLs are constants | integrations |
| S11 | Outbound timeouts, bounded retries, bounded thread pool → no resource exhaustion | http.py |
| S12 | No stack traces or upstream bodies in responses; generic 500 | errors.py |
| S13 | Logging without PII or secrets: no addresses, coordinates rounded to 1 dp, no query strings | logging config |
| S14 | XSS: React escaping only; no `dangerouslySetInnerHTML`; map popups via React, never `setHTML` with provider data | frontend |
| S15 | Supply chain: lockfiles (uv.lock, package-lock.json), pip-audit / npm audit in CI, Dependabot, pinned Actions | CI |
| S16 | Container runs as non-root, slim base image, no build tools in the final image | Dockerfile |
| S17 | Plan IDs are random UUID4 (unguessable), hold no personal data, and expire after 1 h | plan_store |

### Scalability

| # | Concern | Approach |
|---|---|---|
| C1 | Horizontal scaling | Stateless Django; shared Redis for cache, throttles, plans |
| C2 | Upstream cost/quota | Snapped weather cells shared across routes and users; 1 h TTL; route/geocode caches; caps on route length and heatmap cells |
| C3 | Latency | Parallel weather chunk fetches; cache-first; split plan vs heatmap endpoints so the map paints early |
| C4 | Payload size | Simplified + encoded polylines; columnar heatmap; gzip; rounded numbers |
| C5 | CPU | Risk classification is O(cells × hours) of a tiny pure function (~25k evals ≈ tens of ms); no per-request heavy GIS |
| C6 | Extensibility | Provider Protocols; risk table as data; recommendation criteria as an ordered list of key functions |
| C7 | Future growth (not built) | Celery/RQ worker for very long trips; persisting plans in Postgres for shareable links; OpenTelemetry tracing |

---

## Part D — Whole-Picture Review: Issues Found and Fixes Applied

After drafting Parts A–C, the plan was reviewed end-to-end. These problems turned up, and the fixes are already folded into the tasks above:

| # | Issue found | Impact if ignored | Fix (where) |
|---|---|---|---|
| R1 | Open-Meteo free tier counts multi-location requests roughly **per location** (≈10k/day). A 10-mi interval on 3 long routes plus a heatmap grid can mean ~800 location-calls per plan | Hosted app hits the quota after a handful of sessions → broken app | Cell snapping + cross-route dedupe (T2.4), 1 h shared cache, adaptive heatmap spacing ≤ 500 cells (T1.9), route length cap (T3.4), per-IP throttles (T3.7), optional API key env |
| R2 | Car-routing durations + no rest breaks → ETAs too early on long trips | Weather sampled at the **wrong hours**: the core requirement is silently wrong | Per-segment durations, truck speed cap, HOS rest model (T1.4) |
| R3 | Missing weather data could default to 0 → "Low" | Dangerous false safety; a route could win *because* data is missing | Explicit UNKNOWN state, excluded from average, counted as miles and warned (T1.2, T1.7, T1.8) |
| R4 | Ranking by Severe and High miles alone omits **No Travel** | A route with a No-Travel segment could be recommended over one with a few Severe miles | Criterion 0 = No-Travel miles + `no_safe_route` status (T1.8), documented |
| R5 | Risk table ranges overlap (0.25, 0.50) and have integer gaps (34.5 mph) | Inconsistent classification | Half-open intervals with exact "≥/>" edges; boundary tests (T1.2) |
| R6 | Hourly precipitation is a *preceding-hour sum*; naively rounding the ETA reads the wrong hour | Off-by-one-hour precipitation at every checkpoint | ceil-hour for precip/snow, nearest-hour for wind (T1.6) |
| R7 | ETAs can fall outside the forecast window (departure far ahead, very long trip) | Errors or fabricated values | Departure window ≤ 7 days, forecast window sized to the last ETA, UNKNOWN "beyond horizon" (T1.6, T2.4, T3.4) |
| R8 | Routing APIs often return < 3 alternatives, or near-duplicates | Fewer than 3 route options | Via-waypoint generation + overlap dedupe + explicit warning (T2.2); provider verified in spike (T0.2) |
| R9 | A density heatmap colors "many points" as hot, not "bad weather" | Misleading visualization | `aggregation: 'MEAN'` with fixed color domains; GridCellLayer fallback (T5.2) |
| R10 | Slider state in a top-level React state re-renders the whole app per tick | Janky scrubbing | Zustand slice subscribed only by heatmap/label/marker; typed-array frames; memoized layers (T5.1, T5.3) |
| R11 | A single endpoint returning routes + heatmap delays first paint | Slow perceived performance | Split endpoints; heatmap loads in parallel after the plan (T3.3, T5.1) |
| R12 | Plan stored in Redis may expire or be evicted before the heatmap call | Heatmap 500s | 410 Gone with code `plan_expired` → frontend transparently re-submits the plan once (T3.3, T4.1) |
| R13 | Free hosting tiers sleep → 30–60 s cold start | The first visit feels slow | Free tier + external keep-alive ping on `/api/health`; switch to paid if unreliable (T6.3) |
| R14 | Throttling behind a reverse proxy sees the proxy IP; LocMem throttle counters are per-worker | Either everyone shares one bucket, or throttling is ineffective | `NUM_PROXIES` config + Redis-backed cache (T3.7, S9) |
| R15 | Provider strings (addresses) injected into map popups via HTML | Stored/reflected XSS | React-rendered popups only (T4.4, S14) |
| R16 | Upstream timeouts can add up past the gunicorn worker timeout | Worker killed mid-request → 502 with no error body | 20 s request budget, per-call timeouts, gunicorn timeout 60 s (T3.1) |
| R17 | Timezone / DST confusion between browser, server, and API | ETAs shifted by hours | UTC everywhere internally; ISO with offset at the API; `timezone=GMT` + unixtime from Open-Meteo; local display with tz label (T1.4, T4.2) |
| R18 | Checkpoints use a 0.1° grid and the heatmap a coarser grid → small visual mismatch between a checkpoint color and the heatmap underneath | Confusing to users | Documented: checkpoints are the decision source, the heatmap is a corridor overview; they also represent different times (ETA vs slider hour). Legend text clarifies |
| R19 | Floating-point ties in the ranking (e.g. 12.30000001 vs 12.3 miles) | Non-deterministic or unfair recommendation | Round before comparing; stable fallback to provider order (T1.8) |
| R20 | Upstream API response shape changes or partial data | 500s deep in domain code | pydantic validation at the adapter boundary → typed `UpstreamBadResponse` → 502 (T2.1, T2.2) |
| R21 | Very short trips (< interval) or origin ≈ destination | Division by zero / empty checkpoint list | Origin + destination checkpoints always; minimum 1 mi straight-line distance (T1.5, T3.4) |
| R22 | Load-weight semantics (cargo vs gross) and the ORS truck weight restriction (tonnes) | Wrong truck restrictions | Rules use load weight as given; ORS weight = load + assumed tare, converted lb→t (documented constant) (T2.2) |

---

## Part E — Decisions

1. ~~Routing provider~~ — **decided: OpenRouteService** (free, no card). Key stored in local `.env` (git-ignored).
2. ~~Hosting~~ — **decided: Render free tier + keep-alive ping** (upgrade to paid only if cold starts become a problem).
3. **Hours-of-service model.** On by default (needed for correct ETAs), with a toggle in the UI.
4. **Interval semantics.** The 10 / 25 / 50-mile interval is user-selectable (assumed; documented in DECISIONS.md).

## Part F — Execution Order (critical path)

```
T0.1 → T0.2/T0.3 ─┐
                  ├→ T1.1 → T1.2 → T1.3 → T1.4 → T1.5 → T1.6 → T1.7 → T1.8 → T1.9
                  └→ T2.1 → T2.2 → T2.3 → T2.4
T1.* + T2.* → T3.1 → T3.2 → T3.3–T3.7
T3.3 (contract frozen) → T4.1 → T4.2 → T4.3 → T4.4 → T5.1 → T5.2 → T5.3 → T5.4
T6.1 runs continuously; T6.2 set up right after T0.1; T6.3 first deploy right after T3 (deploy early, deploy often)
T7.* last
```

**Deploy early:** the first hosted deploy (a skeleton with `/api/health`) happens by the end of Phase 0. This surfaces hosting and secret issues early.

---

## Part G — What Changed During Implementation

| Plan said | What happened | Resolution |
|---|---|---|
| ORS at `api.openrouteservice.org` | Retired 2026-11-24 (HTTP 410) | Moved to `api.heigit.org/openrouteservice`; geocoding moved to `api.heigit.org/pelias` |
| Native alternatives, waypoint fallback | Native alternatives are rejected above 100 km; avoid-polygons are capped at 200 km² | Detours through parallel highways, found with the provider's road lookup, are the main path for long trips (D1) |
| ORS per-minute limit unknown | ~40 requests/min (HTTP 429) | ≤ 5 routing calls and 2 road lookups per plan, 1 h route cache for complete results, 429s become a friendly 503 with Retry-After |
| deck.gl interleaved with MapLibre | deck.gl 9.4 reads `map.transform`, which MapLibre v6 no longer exposes | deck.gl runs in overlaid mode; CSS stacking keeps markers and popups on top |
| MapLibre worker bundled automatically | Worker file not emitted by the bundler | `setWorkerUrl()` with a Vite `?url` import |
| ~20 s request budget | Slow-provider worst case (retries + detours) could approach 60 s | Detour batches stop after 15 s; gunicorn timeout 90 s as the backstop |
| Cache full route geometry | ~7 points/mile → 1–2 MB per cached search | Geometry simplified on ingest (15 m); cache values zlib-compressed |
| deck.gl `HeatmapLayer` for the slider | Rebuilds its GPU pipeline on every change: ~300 ms per step, ~9 fps playback | Custom raster field + `BitmapLayer`: ~34 ms per step, 60 fps (DECISIONS D13) |
| Three routes visible | Shared road segments hid one route; gray route blended into the basemap | Side-by-side offsets, casing, gray alternatives, A/B/C labels; color means risk only (D12, D17) |
| Times in the viewer's timezone | Wrong for a US trip planned from abroad | Per-place IANA zones; departure in origin time (D11) |
| Drop candidates overlapping > 85 % or backtracking, counted in map points | Short detailed stretches outweighed long straight ones, so good detours were rejected | Both measured in distance; limits 80 % and 3 %; spurs trimmed (D1) |
| Route labels from the directions' road names | Long Interstate stretches are unnamed there | Names sampled along the route with the road lookup (D1) |
| Any missing weather value → UNKNOWN | Hid known hazards: 60 mph wind became "unknown" when snow was missing | Known hazards count; only "Low as far as known" is UNKNOWN (D7) |
| Ranking: No Travel → Severe → High → average → time, warning above 20 % unknown | A route without a forecast could win | Forecast coverage (10 % limit) is the second criterion; `unverified` status (D19) |
| Average risk compared to 0.001 | A few Moderate miles outweighed hours of driving | Averages within 0.05 count as equal (D8) |
| Forecasts cached per hour, ≤ 500 heatmap cells | One long trip could exceed the per-minute quota | 3-hour cache with fallback, ≤ 300 cells, shared lattice (D20) |
| Slider fixed at 0–48 h, 49 frames | Long trips never reached the destination | Extends to the latest arrival, at most 96 h (D18) |
| `datetime-local` departure in the browser's zone | Awkward picker, ambiguous zone | Typed date and 24-hour time in the origin's zone (D11) |
| Geometry as encoded polylines; TypeScript types generated from OpenAPI; eslint | Not needed at this payload size and API surface | Plain coordinates (28 KB gzipped plan); hand-written types; oxlint and prettier |
| OpenAPI schema served publicly | Adds an unthrottled endpoint nobody needs in production | Schema and docs only in development |
