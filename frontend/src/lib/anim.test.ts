import { describe, expect, it } from 'vitest'

import { lerpAngle, sampleField, toFrameField } from './frames'
import { precipTier, windDrift } from './precip'

describe('frame sampling', () => {
  const field = toFrameField([
    [0, 4, null],
    [2, 4, 1],
  ])

  it('treats null and negative (unknown) values as NaN', () => {
    expect(Number.isNaN(field[0]![2]!)).toBe(true)
  })

  it('blends linearly between hours and falls back when one side is unknown', () => {
    expect(sampleField(field, 0.5, 0)).toBeCloseTo(1)
    expect(sampleField(field, 0.25, 1)).toBe(4)
    expect(sampleField(field, 0.5, 2)).toBe(1) // hour 0 unknown, hour 1 is as near -> hour 1
    expect(Number.isNaN(sampleField(field, 0.2, 2))).toBe(true) // nearer hour unknown -> unknown
    expect(sampleField(field, 9, 0)).toBe(2) // clamped to the last frame
  })

  it('blends angles along the shorter arc', () => {
    expect(lerpAngle(350, 10, 0.5)).toBeCloseTo(0)
    expect(lerpAngle(90, 180, 0.5)).toBeCloseTo(135)
  })
})

describe('precipitation tiers', () => {
  it('follow the risk table thresholds', () => {
    expect(precipTier('rain', 0)).toBe(0)
    expect(precipTier('rain', 0.05)).toBe(1) // measurable but Low risk
    expect(precipTier('rain', 0.1)).toBe(2) // Moderate
    expect(precipTier('rain', 0.25)).toBe(3) // High
    expect(precipTier('rain', 0.5)).toBe(4) // Severe
    expect(precipTier('snow', 1.0)).toBe(3)
    expect(precipTier('snow', null)).toBe(0)
  })
})

describe('wind drift', () => {
  it('pushes toward where the wind is going', () => {
    expect(windDrift(270, 40)).toBeCloseTo(0.6) // west wind blows east -> +x (capped)
    expect(windDrift(90, 20)).toBeCloseTo(-0.5) // east wind blows west -> -x
    expect(windDrift(0, 30)).toBeCloseTo(0) // north wind: no sideways drift
    expect(windDrift(null, 30)).toBe(0)
  })
})
