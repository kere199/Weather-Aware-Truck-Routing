/**
 * Trip draft <-> API request <-> URL. Pure functions, so the form, the page address and the
 * "results are out of date" check all use exactly the same rules.
 */

import type { Place, TripPlanRequest } from '../api/types'
import { INTERVALS, type IntervalMi, type TripDraft } from '../store/draft'
import { browserTimeZone, dateToZonedInput, nextFullHourInput, zonedInputToDate } from './time'

export const MAX_LOAD_LB = 80_000
const PAST_SLACK_MS = 15 * 60_000
const MAX_AHEAD_MS = 7 * 86_400_000

export const departureZone = (d: TripDraft) => d.origin?.tz ?? browserTimeZone

/** Coordinates are rounded to 5 decimals (~1 m) everywhere, so a request rebuilt from a URL is
 * identical to the original one (same cache key, same plan). */
const round5 = (v: number) => Math.round(v * 1e5) / 1e5
const placeInput = (p: Place) => ({ label: p.label, lat: round5(p.lat), lon: round5(p.lon) })

export interface BuildResult {
  request: TripPlanRequest | null
  errors: string[]
  /** Set when a past departure was moved to the next full hour (the new input value). */
  adjustedDeparture: string | null
}

/** Validate a draft and build the API request. A departure in the past is moved to the next
 * full hour (with a notice) instead of failing, since that is almost always what was meant. */
export function buildTripRequest(draft: TripDraft, now: number = Date.now()): BuildResult {
  const errors: string[] = []
  if (!draft.origin) errors.push('Pick an origin from the suggestions or click the map.')
  if (!draft.destination) errors.push('Pick a destination from the suggestions or click the map.')
  const load = Number(draft.load)
  if (!Number.isFinite(load) || load < 1 || load > MAX_LOAD_LB)
    errors.push(`Load weight must be between 1 and ${MAX_LOAD_LB.toLocaleString()} lb.`)

  const tz = departureZone(draft)
  let departureInput = draft.departure
  let adjustedDeparture: string | null = null
  let departure = zonedInputToDate(departureInput, tz)
  if (!departure) {
    errors.push('Enter a departure date and time.')
  } else if (departure.getTime() < now - PAST_SLACK_MS) {
    departureInput = nextFullHourInput(tz, new Date(now))
    adjustedDeparture = departureInput
    departure = zonedInputToDate(departureInput, tz)
  } else if (departure.getTime() > now + MAX_AHEAD_MS) {
    errors.push('Departure must be within the next 7 days (forecast range).')
  }

  if (errors.length || !draft.origin || !draft.destination || !departure) {
    return { request: null, errors, adjustedDeparture }
  }
  return {
    request: {
      origin: placeInput(draft.origin),
      destination: placeInput(draft.destination),
      departure_time: departure.toISOString(),
      load_weight_lb: load,
      checkpoint_interval_mi: draft.interval,
      hos_enabled: draft.hos,
    },
    errors,
    adjustedDeparture,
  }
}

/** Identity of a draft's inputs, for "are the shown results still for these inputs?". */
export function draftKey(d: TripDraft): string {
  const place = (p: Place | null) => (p ? `${p.lat.toFixed(5)},${p.lon.toFixed(5)}` : '-')
  return [
    place(d.origin),
    place(d.destination),
    d.departure,
    departureZone(d),
    d.load.trim(),
    d.interval,
    d.hos,
  ].join('|')
}

// ---------- URL ----------

const coord = (p: Place) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`

/** Shareable query string for a planned trip (departure as an absolute UTC instant). */
export function tripToSearch(draft: TripDraft, request: TripPlanRequest): string {
  const q = new URLSearchParams()
  if (draft.origin && draft.destination) {
    q.set('from', coord(draft.origin))
    q.set('from_name', draft.origin.label)
    q.set('from_tz', draft.origin.tz)
    q.set('to', coord(draft.destination))
    q.set('to_name', draft.destination.label)
    q.set('to_tz', draft.destination.tz)
  }
  q.set('depart', request.departure_time.replace(/:00\.000Z$/, 'Z'))
  q.set('load', String(request.load_weight_lb))
  q.set('every', String(request.checkpoint_interval_mi))
  q.set('hos', request.hos_enabled ? '1' : '0')
  return `?${q.toString()}`
}

function isTimeZone(tz: string | null): tz is string {
  if (!tz) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

function parsePlace(value: string | null, name: string | null, tz: string | null): Place | null {
  const m = /^(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)$/.exec(value ?? '')
  if (!m) return null
  const lat = Number(m[1])
  const lon = Number(m[2])
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
  return {
    lat,
    lon,
    label: (name ?? '').slice(0, 200) || `${lat.toFixed(4)}, ${lon.toFixed(4)}`,
    kind: 'place',
    tz: isTimeZone(tz) ? tz : browserTimeZone,
  }
}

/** Whether a query string is meant to be a trip (and not, say, a tracking parameter). */
export function isTripLink(search: string): boolean {
  const q = new URLSearchParams(search)
  return ['from', 'to', 'depart'].some((k) => q.has(k))
}

/** Draft from a shared URL, or null if it does not describe a complete trip. Every value
 * is validated; anything malformed falls back to the default. */
export function searchToDraft(search: string, fallback: TripDraft): TripDraft | null {
  const q = new URLSearchParams(search)
  const origin = parsePlace(q.get('from'), q.get('from_name'), q.get('from_tz'))
  const destination = parsePlace(q.get('to'), q.get('to_name'), q.get('to_tz'))
  if (!origin || !destination) return null
  const depart = new Date(q.get('depart') ?? '')
  const every = Number(q.get('every')) as IntervalMi
  const load = Number(q.get('load'))
  return {
    origin,
    destination,
    departure: Number.isNaN(depart.getTime()) ? fallback.departure : dateToZonedInput(depart, origin.tz),
    load: Number.isFinite(load) && load > 0 ? String(load) : fallback.load,
    interval: INTERVALS.includes(every) ? every : fallback.interval,
    hos: q.get('hos') !== '0',
  }
}

/** The one wind rule that applies to this weight (instead of always listing both). */
export function windRuleFor(loadText: string): string {
  const lb = Number(loadText)
  if (!Number.isFinite(lb) || lb <= 0)
    return 'Load weight changes the wind thresholds (over 30,000 lb and over 40,000 lb).'
  const at = `At ${lb.toLocaleString()} lb`
  if (lb > 40_000) return `${at}: 35–44 mph wind is Severe and 45+ mph is No Travel.`
  if (lb > 30_000) return `${at}: 45–54 mph wind is No Travel (instead of Severe).`
  return `${at}: standard wind thresholds; 55+ mph is No Travel.`
}
