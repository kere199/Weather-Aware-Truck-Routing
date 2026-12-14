# Weather-Aware Truck Routing

A React + Django app that helps a truck driver pick the safest route. It generates three truck routes, samples the forecast at every checkpoint **for the hour the truck will actually be there**, classifies risk from wind, rain, snow and load weight, and recommends a route that balances weather risk against travel time.

**Live app:** _link added after deploy_

![Plan view: three routes, risk-colored recommended route, corridor heatmap and forecast slider](docs/screenshot-plan.png)

---

## What it does

| Feature | How it works |
|---|---|
| Origin, destination, departure, load | Autocomplete for cities, **street addresses** and places (US & Canada), or **click the map** / drag the pins. Departure is entered in the **origin's local time**. Load in lb (1–80,000) |
| 3 route options | OpenRouteService **truck profile** (`driving-hgv`, gross weight restriction). Long trips get generated alternatives (see [Routing](#routing-three-real-alternatives)) |
| Weather every 10 / 25 / 50 mi at the truck's ETA | User-selected interval. ETA per checkpoint from per-step road timing, a 65 mph truck cap and optional Hours-of-Service stops |
| Risk rules | A threshold table per weather factor plus load rules, with every boundary tested ([`domain/risk.py`](backend/domain/risk.py)) |
| Recommendation | Fewest No-Travel → Severe → High miles → lowest average risk → shortest time (routes with too little forecast data rank below verified ones). Stated decision-first: *“Take Route A. It avoids 22 mi of Severe wind on Route B (miles 140–162, Sat 06:00–08:00 CST) and is 12m slower than Route B.”* When the pick is not the fastest route, the sentence explains it against the fastest one. Pairwise comparisons are behind “How routes are ranked” |
| Map | All three routes, labelled A/B/C and drawn **side by side where they share a road**; the selected route colored by risk; checkpoints with ETA (in **local time** at that point), weather and risk; rest stops; pulsing Severe/No-Travel markers; route cards with miles per risk level (hovering a card highlights its line on the map) |
| Heatmap + 0–48 h slider | Corridor grid × hourly frames for 0–48 h (extended to the arrival for longer trips), prefetched in one request. Rendered as a smooth forecast field that **blends between hours** during playback, with **animated rain and snow** (intensity tiers follow the risk thresholds, slanted by the forecast wind) and **wind flow** (streaks advected by the forecast wind field; length = speed, color = wind risk band). Low risk is left clear, so only weather that matters is shaded; cells **without a forecast are hatched**, so a gap never looks like calm weather. A truck glides along the selected route, leaving a fading trail, to where it will be at that time. Play follows it from departure to arrival |

**Planning several trips.** Results follow an edit-then-update model:
- Changing any input (places, departure, load, interval, rest stops) dims the current results and labels them as out of date until you click **Update routes**. Nothing re-plans on every keystroke, which would burn provider quota.
- Each planned trip is written to the page URL, so links are shareable, a refresh restores the trip, and browser **Back/Forward** move between trips. Recently seen plans are reused for 30 minutes, so going Back is instant and costs no API calls.
- **New trip** starts from a clean form and map.
- A link whose departure is now in the past is planned from the next full hour, with a notice that stays on screen. Links that cannot be read say so.

![Checkpoint details and the truck on its 30-minute break at +8 h](docs/screenshot-checkpoint.png)

![Rain animation: density and speed by intensity, slanted by wind (sample storm injected into the map layer only, so the route cards still show the real, calm forecast)](docs/screenshot-weather-effects.png)

---

## How it works

```
Browser (React + TS)                        Django + DRF (stateless)                         Third parties
────────────────────                        ────────────────────────                         ─────────────
TripForm ── POST /api/v1/trip-plans ──────► api/ validate · throttle · present
                                            services/plan_trip
                                              1. RouteFinder ─────────────────────────────► OpenRouteService (truck)
                                              2. Timeline per route (speed cap + HOS)
                                              3. Checkpoints every N mi, ETA each
                                              4. WeatherService (cache-first, batched) ───► Open-Meteo (hourly)
                                              5. risk.assess() per checkpoint
                                              6. summarize() → recommend()
Map + cards ◄── routes, checkpoints, recommendation, plan_id
Slider ──── GET /trip-plans/{id}/heatmap ─► services/heatmap: corridor grid × 49+ h, same risk engine
                                            Redis: forecasts · routes · plans · rate limits
```

- **`backend/domain/`**: pure Python with no Django and no I/O. All the core logic lives here: risk, timeline/HOS, checkpoints, aggregation, recommendation, corridor grid, highway names, alternative filtering. It is unit-tested in isolation.
- **`backend/integrations/`**: one adapter per provider behind a `Protocol`. Responses are validated with pydantic, and every failure maps to one of four typed errors.
- **`backend/services/`**: orchestration and caching.
- **`backend/api/`**: validation, rate limiting, presentation, and a single error envelope.
- **`frontend/src/`**: `api/` (typed client + TanStack Query), `features/` (form, results, map, forecast), `lib/` (risk scale, geometry, formatting), `store/` (Zustand UI state), `styles/` (CSS by area).
- **`docs/`**: [`DECISIONS.md`](docs/DECISIONS.md) explains why things work the way they do. [`PLAN.md`](docs/PLAN.md) is the original plan, kept for reference, with a list of what changed.

## The logic, precisely

### Risk classification

Each checkpoint is classified per factor, and its overall risk is the **worst** factor.

| Factor | Low | Moderate | High | Severe | No Travel |
|---|---|---|---|---|---|
| Wind (mph, sustained) | < 25 | 25 – < 35 | 35 – < 45 | 45 – < 55 | **≥ 55** |
| Rain (in/hr) | < 0.10 | 0.10 – < 0.25 | 0.25 – < 0.50 | 0.50 – 1.00 | **> 1.00** |
| Snow (in/hr) | < 0.5 | 0.5 – < 1.0 | 1.0 – < 2.0 | 2.0 – 3.0 | **> 3.0** |

**Load rules** (wind only): 45–54 mph with **> 30,000 lb** → No Travel, and 35–44 mph with **> 40,000 lb** → Severe.

Interpretation choices, each documented in [`docs/DECISIONS.md`](docs/DECISIONS.md):
- Every band includes its lower bound, so there are no gaps or overlaps between bands. The exceptions are the No-Travel limits for rain and snow, which are strict ("> 1.00", "> 3.0"). So exactly 1.00 in/hr of rain is Severe.
- Rain rate = Open-Meteo `rain` + `showers`. Snow = `snowfall` (inches of snow per hour).
- Wind uses sustained 10 m wind. Gusts are shown but not classified.
- **Missing data is `unknown`, never `low`.** A known hazard still counts when another value is missing (60 mph wind is No Travel whatever the snow). Unknown miles are reported and excluded from the average.

### Forecast at the right time

- The ETA at each checkpoint comes from the provider's **per-step durations**, spread along each step by distance. No segment may be faster than **65 mph**.
- With **Hours-of-Service** on (the default), the driver takes a 30-min break after 8 h of driving and a 10-h rest after 11 h. Without this, a 2,000-mile trip's later checkpoints would be sampled about 20 hours too early.
- **Times are local.** Every ETA is shown in the time zone of the place it refers to, resolved offline from coordinates with `tzfpy`, including daylight-saving time and half-hour zones.
- Wind uses the **nearest** forecast hour. Precipitation uses the hour **ending after** the ETA, because Open-Meteo's hourly precipitation is the sum over the *preceding* hour.

### Recommendation

Routes are ranked lexicographically by:

1. **No-Travel miles** (a No-Travel segment is worse than any Severe one)
2. **Forecast coverage**: routes with more than 10 % of their length lacking a forecast come after the others
3. Severe miles
4. High miles
5. Distance-weighted average risk (Low = 0 … No Travel = 4), where routes within 0.05 of the lowest count as equal, so that a few Moderate miles on a long trip do not cost hours
6. Total travel time, including stops

Miles per level come from each checkpoint's **represented segment**: the road from the midpoint with the previous checkpoint to the midpoint with the next. The segments tile the route exactly, so the miles always sum to the route length; a property test checks this. Values are rounded before comparison so float noise never decides. If every route crosses No-Travel conditions, the app says so and suggests a later departure.

Without the coverage criterion, a route with missing data would win for having no known hazards. If even the best route is in that state, the banner turns amber and says **“Weather not verified”** instead of recommending it.

### Routing: three real alternatives

ORS rejects native alternative routes above 100 km. For longer trips the app requests the base route and then **detours through other highways beside it**: one lookup checks a line of points on each side for roads and picks the biggest highway that crosses it. Two detours are requested in parallel, and two more only if needed. Out-and-back spurs to a waypoint are trimmed. A candidate is kept only if:
- it takes ≤ 1.35× the base duration,
- it overlaps any kept route by < 80 %, and
- it drives < 3 % of its distance back over the same road.

On 11 trips checked against the live service, 10 got three routes; Seattle → Portland got two, because nothing else there is meaningfully different from I‑5. That is at most 5 routing calls and 2 road lookups per plan. Results are cached for an hour, except when the service failed or was busy: then the app says so, and planning again can find the rest.

## Performance

Measured locally against the live providers:

| | Cold | Cached |
|---|---|---|
| Plan, Dallas → Denver (785 mi, 25-mi checkpoints) | ~5 s | **60 ms** |
| Plan, Chicago → LA (2,016 mi, 10-mi checkpoints, 639 checkpoints) | ~6 s | **71 ms** |
| Heatmap (≈80–300 cells × 49 h) | 1–3.5 s | **8 ms** |
| Plan / heatmap payload (gzip) | 28 KB / 22 KB | |
| Forecast playback with field + rain/snow (Chrome, Apple M4) | **60 fps** map and particles; the forecast field itself updates ~30×/s | |
| One slider step, including 2 painted frames | **≈ 34 ms**, no network | |

How:
- **Weather is fetched per grid cell, not per checkpoint.** Points snap to a fixed lattice (0.1° for checkpoints, ≥ 0.25° for the heatmap), so routes, users and requests share each cell's cached hourly series for 3 hours. Trips with many checkpoints use the heatmap's 0.25° lattice, so both share most of their forecasts. Fetches are batched (100 locations per call) and run in parallel.
- **The heatmap is one request with all its frames.** The client turns them into typed arrays once. Each frame, it blends the two neighboring hours, rasterizes the grid into a small image (6 px per cell, bilinear, with an edge blur that works in premultiplied alpha), and lets the GPU stretch it with a `BitmapLayer`. deck.gl's `HeatmapLayer` was replaced because it rebuilds its GPU pipeline on every data change: about 300 ms per hour step on an M4, about 9 fps during playback.
- **Rain, snow and wind** are capped canvas particle systems (≤ 1,800 precipitation and ≤ 900 wind particles), each on its own toggle. Positions are geographic, so particles stay on the ground while the map moves. They are disabled for `prefers-reduced-motion`.
- **Rendering is isolated.** The playhead lives in a Zustand store; only the deck overlay, the truck and the slider subscribe to it, so playback never re-renders the sidebar or the route layers.
- **Lighter geometry.** Route geometry is simplified on ingest (15 m) and for display (40 m). The map stack is lazy-loaded (initial JS is 93 KB gzipped), and hashed assets are served pre-compressed with immutable caching.

## Security

- **API keys stay on the server.** They are read from env and never logged. The routing key travels in the `Authorization` header; the browser never receives any key.
- **Searched addresses stay out of the app's logs:** the access log records paths without query strings, and `httpx` URL logging is silenced. The browser talks only to our origin and to the map tile server, which needs no key.
- **Strict input validation.** Unknown fields are rejected; bodies are limited to 64 KB; coordinates (US and Canada), load (≤ 80,000 lb), interval and departure window (−15 min … +7 days, with a timezone offset) are bounded; queries are length-limited.
- **Per-IP rate limits** (Redis-backed, proxy-aware): plan 10/min and 200/day, heatmap 30/min, suggest 60/min. These protect the free provider quotas.
- **Production settings fail fast** if the secret key, ORS key or Redis is missing. HTTPS redirect, HSTS, a strict **CSP**, `X-Frame-Options: DENY`, `nosniff` and a strict referrer policy all apply.
- **No server-side request forgery surface:** provider URLs are constants. Upstream errors become a generic envelope, with no stack traces or raw upstream bodies.
- **No HTML injection:** map tooltips are plain text, and popups are rendered by React.
- **Hardened delivery:** the container runs as a non-root user. CI includes `pip-audit`, `npm audit` and gitleaks, plus Dependabot.

## Mobile

Below 900 px wide the layout stacks. The form comes first until a trip is planned; after that the order is map, forecast panel, then the trip summary and results. Touch targets are enlarged, and the map uses compact attribution.

## Run locally

Prerequisites: Python 3.12 + [uv](https://docs.astral.sh/uv/), Node 22, and a free [openrouteservice](https://openrouteservice.org) API key. Weather needs no key.

```bash
cp .env.example .env          # then set ORS_API_KEY=...
make install
make dev-backend              # API on http://127.0.0.1:8000
make dev-frontend             # app on http://localhost:5173 (proxies /api)
```

Production-like run (the real Docker image + Redis): `make docker`, then open http://localhost:8000.

## Tests & quality

```bash
make test    # backend: 182 tests (pytest + Hypothesis), frontend: 80 (Vitest + Testing Library)
make lint    # ruff, ruff format, mypy --strict, oxlint, prettier, tsc --strict
```

- **Domain:** every table boundary and load-rule edge, monotonicity properties, HOS sequences, forecast-hour alignment, segment tiling, and each recommendation criterion in isolation, including missing forecasts.
- **Adapters:** replayed real provider responses (`tests/fixtures`) plus failure modes (timeouts, 5xx retry, 429 not retried, bad payloads).
- **API end-to-end with fake providers:** a storm on the fastest route flips the recommendation; provider outages, recovery after them, caching, validation, rate limits, plan expiry and security headers.

## Deployment

`render.yaml` defines a Docker web service and a private Redis (allkeys-LRU). Create a Blueprint from the repo on Render and enter `ORS_API_KEY` when prompted; `DJANGO_SECRET_KEY` is generated and the hostname is detected automatically. The free tier sleeps when idle, so an external ping of `/api/health` every 10 minutes keeps it warm.

### After deploying

Check that rate limits see the real visitor: from two different networks, send 11 plan requests within a minute from the first. Only the first network should get HTTP 429. If both do, the platform adds more proxies than expected; raise `NUM_PROXIES`.

## Limitations & next steps

- **Generated alternatives.** Alternatives on long trips are detours we generate, not provider-native routes. They are realistic and filtered, but not "the 2nd best route" in a strict sense.
- **Simplified HOS model.** The 14-hour on-duty window and the 70-hour cycle are not modelled, and the driver is assumed to start fresh.
- **Free-tier quotas are the scaling limit.** Open-Meteo allows 600 locations per minute and 10,000 per day. A new trip uses about 100 (Houston → Dallas) to 510 (Chicago → LA at 10 mi), so one or two new long trips fit in a minute and roughly 20–30 in a day; repeated trips come from the cache. When the quota runs out, the app falls back to the previous cached forecast, marks what is missing as unknown, and asks again. ORS allows ~40 routes per minute. Production would use paid keys, already supported via `OPEN_METEO_API_KEY`.
- **Possible next steps:** persisted, shareable plans; departure-time suggestions ("leave 6 h later to avoid the storm"); a Playwright E2E suite in CI.

---

Routing © [openrouteservice.org](https://openrouteservice.org) by HeiGIT · Map data © OpenStreetMap contributors · Tiles: [OpenFreeMap](https://openfreemap.org) · Weather: [Open-Meteo.com](https://open-meteo.com) (CC BY 4.0)
