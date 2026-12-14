import { describe, expect, it } from 'vitest'

import {
  dateToZonedInput,
  formatClock,
  formatInZone,
  normalizeDateText,
  normalizeTimeText,
  zonedInputToDate,
  zoneOffsetMs,
} from './time'

const H = 3_600_000

describe('zoneOffsetMs', () => {
  it('knows standard and daylight time', () => {
    expect(zoneOffsetMs(Date.UTC(2026, 0, 15), 'America/Chicago')).toBe(-6 * H)
    expect(zoneOffsetMs(Date.UTC(2026, 6, 15), 'America/Chicago')).toBe(-5 * H)
    expect(zoneOffsetMs(Date.UTC(2026, 6, 15), 'America/Phoenix')).toBe(-7 * H) // no DST
    expect(zoneOffsetMs(Date.UTC(2026, 0, 15), 'America/St_Johns')).toBe(-3.5 * H)
  })
})

describe('zonedInputToDate', () => {
  it('interprets the input as wall-clock time at the origin', () => {
    expect(zonedInputToDate('2026-12-12T08:00', 'America/Chicago')?.toISOString()).toBe(
      '2026-12-12T14:00:00.000Z',
    )
    expect(zonedInputToDate('2026-07-01T08:00', 'America/Denver')?.toISOString()).toBe(
      '2026-07-01T14:00:00.000Z',
    )
  })

  it('handles the day DST starts (2026-03-08 in the US)', () => {
    // 03:30 CDT exists (02:00-03:00 is skipped): 03:30 CDT = 08:30 UTC
    expect(zonedInputToDate('2026-03-08T03:30', 'America/Chicago')?.toISOString()).toBe(
      '2026-03-08T08:30:00.000Z',
    )
  })

  it('rejects malformed input', () => {
    expect(zonedInputToDate('tomorrow', 'America/Chicago')).toBeNull()
  })

  it('round-trips with dateToZonedInput', () => {
    const d = new Date('2026-12-12T14:00:00Z')
    expect(dateToZonedInput(d, 'America/Chicago')).toBe('2026-12-12T08:00')
    expect(zonedInputToDate(dateToZonedInput(d, 'America/Chicago'), 'America/Chicago')).toEqual(d)
  })
})

describe('clock', () => {
  it('formats a 24-hour clock', () => {
    expect(formatClock('2026-12-12T14:43:00Z', 'America/Chicago')).toBe('Sat 08:43')
  })
})

describe('formatInZone', () => {
  it('formats in the place’s own zone with its abbreviation', () => {
    expect(formatInZone('2026-12-12T14:00:00Z', 'America/Chicago')).toBe('Sat 08:00 CST')
    expect(formatInZone('2026-12-12T14:00:00Z', 'America/Denver')).toBe('Sat 07:00 MST')
  })
})

describe('typed departure', () => {
  it('rejects dates and times that do not exist instead of rolling them over', () => {
    expect(zonedInputToDate('2026-02-30T08:00', 'America/Chicago')).toBeNull()
    expect(zonedInputToDate('2026-13-01T08:00', 'America/Chicago')).toBeNull()
    expect(zonedInputToDate('2026-12-12T24:00', 'America/Chicago')).toBeNull()
    expect(zonedInputToDate('2028-02-29T08:00', 'America/Chicago')).not.toBeNull() // leap year
  })

  it('tidies common ways of typing a date', () => {
    expect(normalizeDateText('2026/12/5')).toBe('2026-12-05')
    expect(normalizeDateText(' 2026.12.05 ')).toBe('2026-12-05')
    expect(normalizeDateText('12/12/2026')).toBe('12/12/2026') // ambiguous order: left as typed
  })

  it('tidies common ways of typing a 24-hour time', () => {
    expect(normalizeTimeText('1530')).toBe('15:30')
    expect(normalizeTimeText('15.30')).toBe('15:30')
    expect(normalizeTimeText('9:5')).toBe('09:05')
    expect(normalizeTimeText('9')).toBe('09:00')
    expect(normalizeTimeText('soon')).toBe('soon')
  })
})
