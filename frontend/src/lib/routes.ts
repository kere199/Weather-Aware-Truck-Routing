import type { Checkpoint, RiskLevel, RoutePlan } from '../api/types'
import { formatMiles } from './format'
import { RISK_LABELS } from './risk'
import { type LonLat, pointAtMile } from './geo'

/** Routes are told apart by letter badges and line weight, never by hue: color is reserved
 * for risk. Alternatives draw as thin gray lines; the selected route in its risk colors. */
export const ROUTE_ALT_COLOR = '#9aa2a8'
export const ROUTE_ALT_HOVER_COLOR = '#59626a'

/** Sideways offsets (in line widths) so routes sharing a road are drawn side by side. */
export const ROUTE_OFFSETS: Record<string, number> = { A: 0, B: 1.4, C: -1.4 }

/** One-line explanation of what drives a checkpoint's risk. */
export function describeDrivers(c: Checkpoint): string {
  if (c.risk.level === 'unknown') {
    return c.risk.unknown_reason === 'beyond_forecast_horizon'
      ? 'Beyond forecast range'
      : 'No complete forecast'
  }
  const gap = c.risk.unknown_reason ? ' (part of the forecast is missing, so it may be worse)' : ''
  if (c.risk.load_rule_applied) return `Load rule: ${c.risk.load_rule_applied}${gap}`
  if (c.risk.drivers.length === 0) return 'Calm'
  return `Driven by ${c.risk.drivers.join(' + ')}${gap}`
}

/** Where to put a route's map label: the point of the route farthest from the other routes,
 * i.e. where it visibly diverges (ends of the trip excluded, since all routes share them). */
export function labelPosition(route: RoutePlan, others: RoutePlan[]): LonLat {
  const coords = route.geometry
  const n = coords.length
  const fallback = coords[Math.floor(n / 2)]!
  if (others.length === 0 || n < 3) return fallback
  const sample = (path: LonLat[], every: number) => path.filter((_, i) => i % every === 0)
  const theirs = others.flatMap((o) => sample(o.geometry, Math.max(1, Math.floor(o.geometry.length / 300))))
  const step = Math.max(1, Math.floor(n / 200))
  let best = fallback
  let bestDist = -1
  for (let i = Math.floor(n * 0.15); i < n * 0.85; i += step) {
    const [x, y] = coords[i]!
    const kx = Math.cos((y * Math.PI) / 180)
    let nearest = Infinity
    for (const [ox, oy] of theirs) {
      const d = ((x - ox) * kx) ** 2 + (y - oy) ** 2
      if (d < nearest) nearest = d
    }
    if (nearest > bestDist) {
      bestDist = nearest
      best = coords[i]!
    }
  }
  return best
}

export interface TruckAt {
  mile: number
  position: LonLat
  /** Direction of travel on screen, degrees clockwise from north (map is never rotated). */
  heading: number
  status: RoutePlan['frames'][number]['status']
}

const HEADING_LOOKAROUND_MI = 0.5

/** Screen heading of the road at a milepost, in Web Mercator so it matches what is drawn. */
export function headingAt(route: RoutePlan, mile: number): number {
  const last = route.vertex_mi[route.vertex_mi.length - 1] ?? 0
  const from = Math.max(0, Math.min(mile, last) - HEADING_LOOKAROUND_MI)
  const to = Math.min(last, from + 2 * HEADING_LOOKAROUND_MI)
  const [lon1, lat1] = pointAtMile(route.geometry, route.vertex_mi, from)
  const [lon2, lat2] = pointAtMile(route.geometry, route.vertex_mi, to)
  const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))
  const dx = ((lon2 - lon1) * Math.PI) / 180
  const dy = mercY(lat2) - mercY(lat1)
  if (dx === 0 && dy === 0) return 0
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360
}

/** The truck at a (fractional) forecast hour: interpolated by milepost between known frames,
 * then placed on the road geometry (so it follows curves instead of cutting corners). */
export function truckAt(route: RoutePlan, hour: number): TruckAt | null {
  const { frames } = route
  if (frames.length === 0) return null
  let i = frames.length - 1
  while (i > 0 && frames[i]!.hour > hour) i--
  const a = frames[i]!
  const b = frames[i + 1] ?? a
  const f = b === a ? 0 : Math.min(1, Math.max(0, (hour - a.hour) / (b.hour - a.hour)))
  const mile = a.mile + (b.mile - a.mile) * f
  return {
    mile,
    position: pointAtMile(route.geometry, route.vertex_mi, mile),
    heading: headingAt(route, mile),
    status: a.status,
  }
}

// ---------- summaries shared by cards, timeline and trip summary ----------

const HOUR_MS = 3_600_000
const NOT_LOW: RiskLevel[] = ['moderate', 'high', 'severe', 'no_travel', 'unknown']

/** Text equivalent of the ribbon: the miles that are not Low, or "Low the whole way". */
export function riskSummary(r: RoutePlan): string {
  const parts = NOT_LOW.filter((l) => r.miles_by_level[l] >= 0.5).map(
    (l) => `${RISK_LABELS[l]} ${formatMiles(r.miles_by_level[l])}`,
  )
  return parts.length ? parts.join(' · ') : 'Low risk the whole way'
}

export interface Span {
  from: number // hours after frame start
  to: number
  level: RoutePlan['checkpoints'][number]['risk']['level']
}

/** Each checkpoint colors the time the truck spends around it (midpoints between ETAs). */
export function riskOverTime(route: RoutePlan, frameStartMs: number): Span[] {
  const cps = route.checkpoints
  const hoursAt = (iso: string) => (new Date(iso).getTime() - frameStartMs) / HOUR_MS
  const etas = cps.map((c) => hoursAt(c.eta))
  const spans: Span[] = []
  for (let i = 0; i < cps.length; i++) {
    const from = i === 0 ? hoursAt(route.departure) : (etas[i - 1]! + etas[i]!) / 2
    const to = i === cps.length - 1 ? hoursAt(route.arrival) : (etas[i]! + etas[i + 1]!) / 2
    const level = cps[i]!.risk.level
    const last = spans[spans.length - 1]
    if (last && last.level === level) last.to = to
    else spans.push({ from, to, level })
  }
  return spans
}

/** "Dallas, TX, USA" -> "Dallas, TX" (enough to recognize the trip at a glance). */
export const shortPlace = (label: string) => label.split(',').slice(0, 2).join(',').trim()
