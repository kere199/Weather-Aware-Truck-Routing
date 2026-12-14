# Decisions & Assumptions

Short, dated records of every non-obvious decision. Each entry gives the context, the decision, and its consequences.

---

## D1 — Routing provider: OpenRouteService `driving-hgv` (2026-12-11)

**Context.** Candidates were HERE (truck-aware, but requires billing details at signup), Mapbox (car-only), OSRM demo server (car-only, not for production use), and OpenRouteService (free, no billing).

**Findings from the spike** (live calls, 2026-12-11):

| Finding | Detail |
|---|---|
| Base URL moved | `api.openrouteservice.org` was retired on 2026-11-24 (HTTP 410). New base: `https://api.heigit.org/openrouteservice/v2/...` |
| Truck profile works | Dallas → Denver: 784 mi / 16.0 h (≈49 mph average, realistic for trucks). Chicago → LA: 2,016 mi / 38.4 h |
| Native alternatives limited | `alternative_routes` is rejected above **100 km** (error 2004) |
| Avoid-polygons unusable for detours | Max avoid area is **200 km²** (error 2003), far too small at highway scale |
| Quotas (free plan) | **2,000 directions/day** (`x-ratelimit-*` headers), and a **per-minute limit (~40/min)** that answers HTTP 429 |
| Per-step timing | Each step carries `distance`, `duration` and `way_points` (geometry index range), so arrival times can follow real road speeds |
| Geometry density | ~7 points per mile (14k points for 2,000 mi), so geometry must be simplified before sending to the browser |

**Decision.** Use ORS `driving-hgv` with the vehicle weight restriction. Generate alternatives as follows:
1. Straight-line distance < 90 km: native `alternative_routes` (1 call).
2. Otherwise: base route, then **detours through other highways**. At 50 % of the route (then 33 % and 67 %) a line of points is drawn sideways, from 6 % to 18 % of the route length away. One call to the `snap` endpoint returns the road at each point, and the biggest highway crossing the line becomes the waypoint. Two detours are requested in parallel, two more only if fewer than 3 routes survive: at most **5 routing calls and 2 snap calls** per plan (the second snap call names the routes).
3. Where a detour leaves the road only to touch its waypoint and returns the same way, that spur is cut out.
4. A candidate is kept only if **all** hold: duration ≤ 1.35 × base; overlap with every kept route < 80 % of its length; < 3 % of its distance driven back over the same road.
5. Complete results are cached for 1 h. If a detour failed (timeout, 429), the result is returned with a warning but not cached.

**Revised 2026-12-13.** The first version put waypoints at a fixed offset and measured overlap and backtracking by counting map points. Both were wrong: ORS refuses points more than 350 m from a road, which is most of the desert, and a detailed one-mile spur counted for more than a 100-mile stretch of straight highway. Only 3 of 10 common trips got three routes; now 10 of 11 do (Seattle → Portland has no third).

Route names also come from `snap`, because the directions leave long Interstate stretches unnamed (236 miles of I‑45 between Houston and Dallas).

**Consequences.** Alternatives on long trips are *generated*, not provider-native. This is documented in the README as a deliberate trade-off. The per-minute quota is the tightest constraint of the whole system, so caching and throttling are essential (see PLAN R1).

## D2 — Weather provider: Open-Meteo, no key (2026-12-11)

The free tier needs no key and allows non-commercial use. An optional `OPEN_METEO_API_KEY` switches to the commercial endpoint without code changes.

**Spike findings (2026-12-11).** Multi-location requests (comma-separated lat/lon) return a JSON **list**, but a single location returns a bare object, so the adapter normalizes both. 100 locations take ~1.0 s (~360 KB for 72 h); 200 take ~1.1 s. Hourly units are confirmed as mph and inch. `rain` and `showers` are separate fields, and the rain rate is their sum. `snowfall` is in inches of snow. `timeformat=unixtime` + `timezone=GMT` avoids timezone parsing. Precipitation values are sums over the preceding hour.

## D3 — Hosting: Render free tier + keep-alive ping (2026-12-11)

$0 cost. An external pinger on `/api/health` keeps the instance warm to avoid 30–60 s cold starts. Upgrade to a paid instance if this proves unreliable.

## D4 — Checkpoint interval is user-selectable: 10 / 25 / 50 mi

Shorter intervals show more detail; longer ones are easier to scan on long trips. The default is 25 mi.

## D5 — Risk boundaries (half-open intervals)

Bands written as whole numbers (25–34, 35–44) leave gaps for values like 34.5 mph, and shared edges (0.25, 0.50) belong to two bands at once. So every band includes its lower bound and excludes its upper bound. The exceptions: **No Travel** for rain/snow is strictly `> 1.00` / `> 3.0`, so exactly 1.00 in/hr rain is Severe. Wind No Travel is `≥ 55`. Load rules use strict `>` (exactly 30,000 lb does not trigger).

## D6 — Wind metric: sustained 10 m wind speed

The table is applied to sustained wind (`wind_speed_10m`). Gusts are shown for information only. Applying the table to gusts would classify most windy days as High. This is configurable in `domain/risk.py`.

## D7 — Missing data is UNKNOWN, never Low

A checkpoint whose ETA is beyond the forecast horizon, or whose known factors are all Low while another is missing, is UNKNOWN. A known hazard still counts when another factor is missing, because the missing one can only make it worse. UNKNOWN miles are reported separately, excluded from the average, and never count as safe.

## D8 — Recommendation adds "No Travel miles" as the first criterion

Ranking by Severe miles → High miles → average risk → time says nothing about No Travel. A No-Travel segment is strictly worse than Severe, so the ranking is: No-Travel miles → forecast coverage (D19) → Severe miles → High miles → average risk → travel time. Values are rounded (0.1 mi, 0.001 risk, 1 s) before comparison. Average risks within 0.05 of the lowest count as equal, and the fastest of those routes wins. That is the effect of 5 % of the route being one level higher; without this, 10 Moderate miles in 2,000 decided against a route 4 hours faster. If every route contains No-Travel miles, the status is `no_safe_route` and the UI suggests a later departure.

## D9 — Truck ETA: truck speed cap + simplified Hours-of-Service

Per-segment durations come from ORS steps, capped at 65 mph. When HOS is enabled (default), a 30-min break is inserted after 8 h of cumulative driving and a 10-h rest after 11 h of driving; the driver is assumed to start fresh, and the 14-h on-duty window is not modelled. ETAs, and therefore weather sampling, use the wall-clock time including stops.

## D10 — Forecast hour alignment

Wind is an instantaneous value, so the forecast hour **nearest** the ETA is used. Rain/snow values at hour T are sums over (T−1h, T], so the hour **ending after** the ETA (`ceil`) is used.

## D11 — Times are shown in the local time of the place they refer to

A US driver plans in local time, not in the viewer's browser zone. The backend resolves each checkpoint's, stop's, origin's and destination's IANA zone offline with `tzfpy` (memoized on a ~1 km grid). The browser formats times with `Intl` in that zone. The departure is typed as a date and a 24-hour time at the **origin**. The default (the next full hour) keeps its instant when the origin moves to another zone; a typed time stays as typed. It is converted to UTC with a two-pass offset resolution that is correct across daylight-saving transitions.

## D12 — Routes that share roads are drawn side by side

Generated alternatives often share long stretches with each other, so one line hid another and only two routes appeared. Unselected routes are now drawn with a sideways pixel offset (deck.gl `PathStyleExtension`) and a white casing, as gray lines, because color is reserved for risk (D17). Each route gets an A/B/C label at the point where it diverges most from the others.

## D13 — Forecast field is a custom raster, not deck.gl's HeatmapLayer

Measured on an Apple M4: `HeatmapLayer` re-creates its GPU transform on every data or weight change and reads back the maximum weight, costing about 300 ms per slider step and about 9 fps during playback. The replacement interpolates values in JS:
- a 6 px-per-cell raster, bilinear between cell centers, with a premultiplied-alpha edge blur
- displayed with a `BitmapLayer` laid out in lat/lon

Result: about 34 ms per slider step (two painted frames) and 60 fps playback. The field itself updates about 30 times per second during playback. It is also more faithful: it shows the value field rather than point density, colors sit on the risk thresholds, Low weather stays clear right up to the Moderate threshold, and unknown cells are hatched (D19).

## D14 — Rain and snow animation

Intensity tiers follow the risk thresholds, plus a "light" tier for measurable but Low precipitation. Rain: 0.01 / 0.10 / 0.25 / 0.50 in/hr. Snow: 0.05 / 0.5 / 1.0 / 2.0 in/hr. Density, speed and opacity rise with the tier, and rain streaks and snow drift follow the forecast wind direction (`wind_direction_10m`, display only). Particle counts are capped and randomly rounded so they stay visible at overview zoom. The animation is off under `prefers-reduced-motion`.

## D15 — Wind flow and truck trail

Wind particles live in lon/lat and are advected by a bilinear sample of the hour-blended wind vector field. Direction is blended along the shorter arc, and screen speed is 1.6 px/s per mph at any zoom. Each particle draws as a streak whose length grows with speed and whose color is the wind risk band; calm air is faint gray. Lifetimes are short and randomized, with fade in and out, so the flow never shows grid artefacts.

The backend sends the truck's position at every full hour and at the exact moments it departs, stops, drives on and arrives. Between those, the position is interpolated by milepost and then placed on the road geometry. The same helper drives the marker and its fading 120-mile trail. The marker is an arrow rotated to the road's heading at that milepost, computed in Web Mercator so it matches the drawn line; during a mandatory rest it shows a pause sign, and at the destination a check mark. Pins are centered on their point, so the truck covers them cleanly at both ends. An emoji truck was dropped because it cannot point in the direction of travel.

**Playback** follows the selected route from departure to arrival and stops there; pressing it again replays the trip. Short trips play slower, so the drive always takes at least 12 seconds to watch. Scrubbing past the arrival and pressing play shows the rest of the forecast.

## D16 — Multi-trip flow: edit, then update; trip in the URL

Results are never re-planned automatically. Each plan costs up to 5 routing calls, and the provider allows ~40 per minute. Instead:
- Any input change marks the results as out of date (dimmed, with a notice), and the button becomes **Update routes**. With nothing changed it reads **Done** and closes the form.
- Each successful plan is pushed to browser history as a validated query string. Refresh, shareable links and Back/Forward all work.
- Plans seen in the session are reused for 30 minutes, keyed by the exact request; coordinates are normalized to 5 decimals so URL-restored requests match.
- A past departure is moved to the next full hour rather than rejected, with a notice that names the new time.
- A plan with gaps (D19) is not reused, and a link that does not describe a trip says so.

## D17 — UI redesign rules (from the design-system review)

- **Color means risk only.** Alternatives are thin gray lines told apart by A/B/C badges; the selected route draws in risk colors. The risk palette's lightness falls from Low to No Travel, so it reads in grayscale and for color-blind users.
- **Decision first.** The banner states the pick, one reason, and the cost against the route a dispatcher would question.
- **Comparable cards.** Each card has a risk ribbon along the route, monospace metrics, and differences from the recommended route.
- **The form collapses after planning** into a one-line trip summary.
- **The timeline strip** shows the selected route's risk over time, its rest stops and its arrival. Layers and the legend live in a single popover.
- **Not adopted:** zooming the slider to the trip, because a fixed 0–48 h range makes trips comparable; hiding checkpoint spacing under "Advanced", because it decides how much detail the results show; a dark theme, which is extra scope.

## D18 — Trips longer than 48 hours

The slider covers at least 0–48 h. When the latest arrival is later than +48 h, the timeline stretches to that arrival (capped at 96 h, above the longest allowed trip), so playback takes every truck to its destination. The corridor forecast frames and truck positions are produced for every hour of that range, and slider labels switch from every 12 h to every 24 h. Risk and ranking always use each checkpoint's own arrival time, whatever the slider range.

## D19 — A route without a forecast is not a safe route

Ranking by known hazards alone rewards missing data: a route with no forecast at all has zero Severe miles. So a route with more than 10 % of its length unknown ranks below every route with enough data, right after the No-Travel criterion (a known No-Travel stretch is still worse than not knowing). When even the winner lacks data the status is `unverified`, the banner is amber, and nothing is called "Low risk". On the map, corridor cells without a forecast are hatched.

Gaps are temporary, so results with gaps are never cached by the server, the browser or the session, and the corridor forecast is requested again every 65 s (the provider's quota window is one minute), up to 5 times.

## D20 — Forecast quota

Open-Meteo counts each location as a call (600 per minute, 10,000 per day on the free tier). To keep one trip well inside a minute's quota:
- Checkpoints use a 0.1° lattice up to 120 cells. Beyond that they use 0.25°, the heatmap's lattice, so the two share cells.
- The heatmap is limited to 300 cells, and its spacing is always a multiple of 0.25°.
- Forecasts are shared for 3 hours and kept 3 more as a fallback when the provider fails.

Measured: Chicago → LA at 10 mi went from about 720 locations to 512; Dallas → Denver needs about 350, Houston → Dallas about 100.
