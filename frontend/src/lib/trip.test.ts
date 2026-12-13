import { describe, expect, it } from 'vitest'

import type { Place } from '../api/types'
import type { TripDraft } from '../store/draft'
import { buildTripRequest, draftKey, isTripLink, searchToDraft, tripToSearch } from './trip'

const dallas: Place = {
  label: 'Dallas, TX, USA',
  lat: 32.7767,
  lon: -96.797,
  kind: 'city',
  tz: 'America/Chicago',
}
const denver: Place = {
  label: 'Denver, CO, USA',
  lat: 39.7392,
  lon: -104.9903,
  kind: 'city',
  tz: 'America/Denver',
}
const NOW = Date.parse('2026-12-12T12:00:00Z') // 06:00 in Dallas

const draft = (over: Partial<TripDraft> = {}): TripDraft => ({
  origin: dallas,
  destination: denver,
  departure: '2026-12-12T08:00',
  load: '38000',
  interval: 25,
  hos: true,
  ...over,
})

describe('buildTripRequest', () => {
  it('builds a request with the departure interpreted at the origin', () => {
    const { request, errors } = buildTripRequest(draft(), NOW)
    expect(errors).toEqual([])
    expect(request?.departure_time).toBe('2026-12-12T14:00:00.000Z') // 08:00 CST
    expect(request?.load_weight_lb).toBe(38000)
  })

  it('moves a past departure to the next full hour instead of failing', () => {
    const { request, adjustedDeparture } = buildTripRequest(draft({ departure: '2026-12-11T08:00' }), NOW)
    expect(adjustedDeparture).toBe('2026-12-12T07:00')
    expect(request?.departure_time).toBe('2026-12-12T13:00:00.000Z')
  })

  it('reports every problem at once', () => {
    const { request, errors } = buildTripRequest(draft({ origin: null, load: '90000' }), NOW)
    expect(request).toBeNull()
    expect(errors).toHaveLength(2)
  })

  it('rejects departures beyond the forecast range', () => {
    expect(buildTripRequest(draft({ departure: '2026-12-25T08:00' }), NOW).errors[0]).toMatch(/7 days/)
  })
})

describe('draftKey', () => {
  it('changes when any input changes', () => {
    const base = draftKey(draft())
    expect(draftKey(draft())).toBe(base)
    for (const change of [
      { load: '20000' },
      { interval: 50 as const },
      { hos: false },
      { departure: '2026-12-12T09:00' },
      { destination: dallas },
    ]) {
      expect(draftKey(draft(change))).not.toBe(base)
    }
  })
})

describe('trip URL', () => {
  it('round-trips through the query string', () => {
    const d = draft()
    const { request } = buildTripRequest(d, NOW)
    const search = tripToSearch(d, request!)
    expect(search).toContain('depart=2026-12-12T14%3A00Z')
    const back = searchToDraft(search, draft({ origin: null, destination: null }))
    expect(back?.origin?.label).toBe('Dallas, TX, USA')
    expect(back?.origin?.tz).toBe('America/Chicago')
    expect(back?.departure).toBe('2026-12-12T08:00') // shown in origin time again
    expect(back?.interval).toBe(25)
  })

  it('rebuilds exactly the same request from the URL (so cached plans are reused)', () => {
    const precise = draft({ origin: { ...dallas, lat: 32.776664123, lon: -96.796988456 } })
    const original = buildTripRequest(precise, NOW).request!
    const restored = searchToDraft(tripToSearch(precise, original), precise)!
    expect(buildTripRequest(restored, NOW).request).toEqual(original)
  })

  it('tells a broken trip link from unrelated parameters', () => {
    expect(isTripLink('?from=32.7,-96.8')).toBe(true)
    expect(isTripLink('?utm_source=mail')).toBe(false)
  })

  it('ignores incomplete or malformed links', () => {
    const fallback = draft()
    expect(searchToDraft('?from=32.7,-96.8', fallback)).toBeNull()
    expect(searchToDraft('?from=999,1&to=1,1', fallback)).toBeNull()
    const odd = searchToDraft('?from=32.7,-96.8&to=39.7,-105&from_tz=Not/AZone&every=13&load=abc', fallback)
    expect(odd?.interval).toBe(25)
    expect(odd?.load).toBe('38000')
    expect(odd?.origin?.tz).not.toBe('Not/AZone')
  })
})
