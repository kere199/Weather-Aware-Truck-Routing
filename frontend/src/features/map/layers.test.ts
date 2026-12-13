import { describe, expect, it } from 'vitest'

import type { Heatmap } from '../../api/types'
import { sampleField } from '../../lib/frames'
import { toRiskScale } from '../../lib/risk'
import { buildHeatField, colorizeRisk } from './layers'

const heatmap: Heatmap = {
  frame_start: '2026-12-12T08:00:00Z',
  times: ['2026-12-12T08:00:00Z', '2026-12-12T09:00:00Z'],
  spacing_deg: 0.25,
  complete: true,
  cells: { lat: [35, 35.25, 35.5], lon: [-100, -100, -100] },
  risk: [
    [0, 4, -1],
    [1, 1, 1],
  ],
  wind_mph: [
    [10, 60, null],
    [25, 25, 25],
  ],
  rain_in_hr: [
    [0, 0, null],
    [0, 0, 0],
  ],
  snow_in_hr: [
    [0, 0, null],
    [0, 0, 0],
  ],
  wind_dir_deg: [
    [270, 270, null],
    [270, 270, 270],
  ],
}

describe('forecast field', () => {
  it('keeps risk levels as-is and marks unknown cells', () => {
    const field = buildHeatField(heatmap, 'risk')
    expect(Array.from(field[0]!.slice(0, 2))).toEqual([0, 4])
    expect(Number.isNaN(field[0]![2]!)).toBe(true)
  })

  it('maps raw variables onto the shared risk scale', () => {
    const field = buildHeatField(heatmap, 'wind')
    expect(sampleField(field, 1, 0)).toBe(1) // 25 mph = Moderate boundary
    expect(sampleField(field, 0, 1)).toBe(4) // 60 mph = No Travel
  })
})

describe('colorizeRisk', () => {
  const px = (v: number, coverage = 1) => {
    const out = new Uint8ClampedArray(4)
    colorizeRisk(v, out, 0, coverage)
    return Array.from(out)
  }

  it('leaves Low nearly clear and makes worse levels progressively stronger', () => {
    const alphas = [0, 1, 2, 3, 4].map((v) => px(v)[3]!)
    expect(alphas[0]).toBeLessThan(20)
    expect([...alphas].sort((a, b) => a - b)).toEqual(alphas)
  })

  it('keeps Low weather clear up to the Moderate threshold', () => {
    expect(px(toRiskScale('wind', 20))).toEqual(px(0)) // 20 mph is Low and must not look tinted
    expect(px(toRiskScale('wind', 25))[3]).toBeGreaterThan(100)
  })

  it('uses the exact risk colors at whole levels', () => {
    expect(px(3).slice(0, 3)).toEqual([198, 47, 40]) // Severe
  })

  it('scales alpha with coverage at the corridor edge', () => {
    expect(px(2, 0.5)[3]).toBeCloseTo(px(2)[3]! / 2, -1)
  })
})
