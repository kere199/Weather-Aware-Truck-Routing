import { create } from 'zustand'

import type { Place } from '../api/types'
import { browserTimeZone, nextFullHourInput, rezoneInput } from '../lib/time'

export const INTERVALS = [10, 25, 50] as const
export type IntervalMi = (typeof INTERVALS)[number]

/** Everything the trip form holds. `departure` is a wall-clock value at the origin. */
export interface TripDraft {
  origin: Place | null
  destination: Place | null
  departure: string // "YYYY-MM-DDTHH:mm"
  load: string // raw input text, validated on submit
  interval: IntervalMi
  hos: boolean
}

interface DraftState extends TripDraft {
  /**
   * Whether `departure` is a local time somebody chose ("leave at 08:00") or stands for an
   * instant (the default, "Now", "+2h"). Choosing an origin in another time zone keeps the
   * former as typed and converts the latter.
   */
  departureIsLocal: boolean
  setOrigin: (place: Place | null) => void
  setDestination: (place: Place | null) => void
  setDeparture: (value: string, isLocal?: boolean) => void
  setLoad: (value: string) => void
  setInterval: (value: IntervalMi) => void
  setHos: (value: boolean) => void
  swap: () => void
  replace: (draft: TripDraft) => void
  reset: () => void
}

export function emptyDraft(): TripDraft {
  return {
    origin: null,
    destination: null,
    departure: nextFullHourInput(browserTimeZone),
    load: '38000',
    interval: 25,
    hos: true,
  }
}

/** Change the origin, keeping an untouched departure at the same instant in its time zone. */
function withOrigin(s: DraftState, origin: Place | null): Partial<DraftState> {
  if (s.departureIsLocal) return { origin }
  const zone = (p: Place | null) => p?.tz ?? browserTimeZone
  return { origin, departure: rezoneInput(s.departure, zone(s.origin), zone(origin)) }
}

/** The trip being edited. Shared so the form, map clicks, dragged pins and the URL all edit
 * the same values. */
export const useDraft = create<DraftState>((set) => ({
  ...emptyDraft(),
  departureIsLocal: false,
  setOrigin: (origin) => set((s) => withOrigin(s, origin)),
  setDestination: (destination) => set({ destination }),
  setDeparture: (departure, departureIsLocal = true) => set({ departure, departureIsLocal }),
  setLoad: (load) => set({ load }),
  setInterval: (interval) => set({ interval }),
  setHos: (hos) => set({ hos }),
  swap: () => set((s) => ({ ...withOrigin(s, s.destination), destination: s.origin })),
  replace: (draft) => set({ ...draft, departureIsLocal: true }),
  reset: () => set({ ...emptyDraft(), departureIsLocal: false }),
}))

/** Plain draft values (without the store's actions). */
export function draftSnapshot(s: TripDraft): TripDraft {
  return {
    origin: s.origin,
    destination: s.destination,
    departure: s.departure,
    load: s.load,
    interval: s.interval,
    hos: s.hos,
  }
}
