import { beforeEach, describe, expect, it } from 'vitest'

import type { Place } from '../api/types'
import { zonedInputToDate } from '../lib/time'
import { departureZone } from '../lib/trip'
import { useDraft } from './draft'

const dallas: Place = { label: 'Dallas', lat: 32.78, lon: -96.8, kind: 'city', tz: 'America/Chicago' }
const seattle: Place = { label: 'Seattle', lat: 47.61, lon: -122.33, kind: 'city', tz: 'America/Los_Angeles' }

const instant = () => {
  const d = useDraft.getState()
  return zonedInputToDate(d.departure, departureZone(d))!.getTime()
}

describe('departure when the origin changes', () => {
  beforeEach(() => useDraft.getState().reset())

  it('keeps the default departure at the same instant in the new zone', () => {
    const before = instant()
    useDraft.getState().setOrigin(dallas)
    expect(instant()).toBe(before)
    useDraft.getState().setOrigin(seattle)
    expect(instant()).toBe(before)
  })

  it('keeps a typed time as typed', () => {
    useDraft.getState().setDeparture('2026-12-14T08:00')
    useDraft.getState().setOrigin(dallas)
    expect(useDraft.getState().departure).toBe('2026-12-14T08:00')
  })

  it('handles swapping places in different zones', () => {
    useDraft.getState().setOrigin(dallas)
    useDraft.getState().setDestination(seattle)
    const before = instant()
    useDraft.getState().swap()
    expect(useDraft.getState().origin?.label).toBe('Seattle')
    expect(instant()).toBe(before)
  })
})
