import { describe, expect, it } from 'vitest'

import type { Checkpoint, RoutePlan } from '../../api/types'
import { riskOverTime } from '../../lib/routes'

const cp = (eta: string, level: Checkpoint['risk']['level']) =>
  ({ eta, risk: { level } }) as unknown as Checkpoint

describe('riskOverTime', () => {
  it('splits time at midpoints between checkpoint ETAs and merges equal levels', () => {
    const route = {
      departure: '2026-12-12T08:00:00Z',
      arrival: '2026-12-12T12:00:00Z',
      checkpoints: [
        cp('2026-12-12T08:00:00Z', 'low'),
        cp('2026-12-12T09:00:00Z', 'low'),
        cp('2026-12-12T10:00:00Z', 'severe'),
        cp('2026-12-12T12:00:00Z', 'low'),
      ],
    } as unknown as RoutePlan
    expect(riskOverTime(route, Date.parse('2026-12-12T08:00:00Z'))).toEqual([
      { from: 0, to: 1.5, level: 'low' },
      { from: 1.5, to: 3, level: 'severe' },
      { from: 3, to: 4, level: 'low' },
    ])
  })
})
