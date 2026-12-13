import { describe, expect, it } from 'vitest'

import { ApiError, describeError } from '../api/client'
import { formatDelta, formatDuration, timelineTicks } from './format'
import { pointAtMile, sliceByMiles } from './geo'
import type { RoutePlan } from '../api/types'
import { toRiskScale } from './risk'
import { headingAt, truckAt } from './routes'

describe('toRiskScale', () => {
  it('puts the risk table thresholds exactly on level boundaries', () => {
    expect(toRiskScale('wind', 0)).toBe(0)
    expect(toRiskScale('wind', 25)).toBe(1)
    expect(toRiskScale('wind', 30)).toBeCloseTo(1.5)
    expect(toRiskScale('wind', 55)).toBe(4)
    expect(toRiskScale('wind', 80)).toBe(4)
    expect(toRiskScale('rain', 0.25)).toBe(2)
    expect(toRiskScale('snow', 2)).toBe(3)
  })
})

describe('geometry', () => {
  const coords: Array<[number, number]> = [
    [0, 0],
    [1, 0],
    [2, 0],
  ]
  const miles = [0, 10, 20]

  it('interpolates a point at a milepost and clamps at the ends', () => {
    expect(pointAtMile(coords, miles, 15)).toEqual([1.5, 0])
    expect(pointAtMile(coords, miles, -5)).toEqual([0, 0])
    expect(pointAtMile(coords, miles, 99)).toEqual([2, 0])
  })

  it('slices a polyline between mileposts, keeping inner vertices', () => {
    expect(sliceByMiles(coords, miles, 5, 15)).toEqual([
      [0.5, 0],
      [1, 0],
      [1.5, 0],
    ])
  })
})

describe('formatDuration', () => {
  it('formats hours and minutes', () => {
    expect(formatDuration(45 * 60)).toBe('45m')
    expect(formatDuration(3600)).toBe('1h')
    expect(formatDuration(26 * 3600 + 36 * 60)).toBe('26h 36m')
  })

  it('formats deltas against the recommended route', () => {
    expect(formatDelta(51 * 60, 'time')).toBe('+51m')
    expect(formatDelta(-30, 'time')).toBe('same')
    expect(formatDelta(23.4, 'miles')).toBe('+23 mi')
    expect(formatDelta(-12, 'miles')).toBe('−12 mi')
  })
})

describe('describeError', () => {
  it('flattens validation details into readable lines', () => {
    const err = new ApiError(400, 'validation_error', 'Some inputs are invalid.', {
      load_weight_lb: ['Ensure this value is less than or equal to 80000.'],
      origin: { lat: ['Too big.'] },
    })
    expect(describeError(err)).toEqual([
      'load weight lb: Ensure this value is less than or equal to 80000.',
      'origin lat: Too big.',
    ])
  })

  it('uses the server message for other errors', () => {
    expect(describeError(new ApiError(503, 'upstream_busy', 'Busy, retry in 30 s'))).toEqual([
      'Busy, retry in 30 s',
    ])
    expect(describeError(new Error('x'))).toEqual(['Something went wrong.'])
  })
})

describe('truckAt', () => {
  const route = {
    geometry: [
      [0, 0],
      [1, 0],
      [2, 0],
    ],
    vertex_mi: [0, 50, 100],
    frames: [
      { hour: 0, lat: 0, lon: 0, mile: 0, status: 'driving' },
      { hour: 1, lat: 0, lon: 1, mile: 50, status: 'driving' },
      { hour: 2, lat: 0, lon: 1, mile: 50, status: 'stopped' },
    ],
  } as unknown as RoutePlan

  it('glides along the road between hourly frames', () => {
    const t = truckAt(route, 0.5)!
    expect(t.mile).toBe(25)
    expect(t.position).toEqual([0.5, 0])
    expect(t.status).toBe('driving')
  })

  it('keeps the frame status while parked and clamps past the last frame', () => {
    expect(truckAt(route, 2.5)!.status).toBe('stopped')
    expect(truckAt(route, 9)!.mile).toBe(50)
  })
})

describe('truckAt with events between hours', () => {
  const route = {
    geometry: [
      [0, 0],
      [2, 0],
    ],
    vertex_mi: [0, 100],
    frames: [
      { hour: 0, mile: 0, status: 'not_departed' },
      { hour: 0.5, mile: 0, status: 'driving' }, // leaves at half past
      { hour: 1, mile: 30, status: 'driving' },
      { hour: 1.25, mile: 45, status: 'stopped' },
      { hour: 1.75, mile: 45, status: 'driving' },
      { hour: 2, mile: 60, status: 'driving' },
    ],
  } as unknown as RoutePlan

  it('does not move before the departure', () => {
    expect(truckAt(route, 0.4)).toMatchObject({ mile: 0, status: 'not_departed' })
    expect(truckAt(route, 0.75)).toMatchObject({ mile: 15, status: 'driving' })
  })

  it('stands still for exactly the length of a stop', () => {
    expect(truckAt(route, 1.3)).toMatchObject({ mile: 45, status: 'stopped' })
    expect(truckAt(route, 1.7)).toMatchObject({ mile: 45, status: 'stopped' })
    expect(truckAt(route, 1.8)!.mile).toBeGreaterThan(45)
  })
})

describe('headingAt', () => {
  const along = (geometry: Array<[number, number]>) =>
    ({ geometry, vertex_mi: [0, 50, 100] }) as unknown as RoutePlan

  it('points the way the road goes, clockwise from north', () => {
    expect(
      headingAt(
        along([
          [0, 0],
          [1, 0],
          [2, 0],
        ]),
        50,
      ),
    ).toBeCloseTo(90) // eastbound
    expect(
      headingAt(
        along([
          [2, 0],
          [1, 0],
          [0, 0],
        ]),
        50,
      ),
    ).toBeCloseTo(270) // westbound
    expect(
      headingAt(
        along([
          [0, 0],
          [0, 1],
          [0, 2],
        ]),
        50,
      ),
    ).toBeCloseTo(0) // northbound
    expect(
      headingAt(
        along([
          [0, 2],
          [0, 1],
          [0, 0],
        ]),
        50,
      ),
    ).toBeCloseTo(180) // southbound
  })

  it('still has a direction at the very end of the route', () => {
    expect(
      headingAt(
        along([
          [0, 0],
          [1, 0],
          [2, 0],
        ]),
        100,
      ),
    ).toBeCloseTo(90)
  })
})

describe('timelineTicks', () => {
  it('keeps the 0-48 h labels for normal trips', () => {
    expect(timelineTicks(48)).toEqual([0, 12, 24, 36, 48])
  })
  it('uses whole days for longer timelines', () => {
    expect(timelineTicks(76)).toEqual([0, 24, 48, 72])
  })
})
