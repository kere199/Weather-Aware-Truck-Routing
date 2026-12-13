import { describe, expect, it } from 'vitest'

import { buildGridIndex } from './raster'
import { sampleVector, windField } from './wind'

describe('windField', () => {
  it('points where the air goes (meteorological "from" flipped)', () => {
    const { u, v } = windField([[20, 10]], [[270, 0]], 0)
    expect(u[0]).toBeCloseTo(20) // west wind blows east
    expect(v[0]).toBeCloseTo(0)
    expect(u[1]).toBeCloseTo(0) // north wind blows south
    expect(v[1]).toBeCloseTo(-10)
  })

  it('blends speed and direction between hours along the short arc', () => {
    const { u, v } = windField([[10], [30]], [[350], [10]], 0.5)
    expect(Math.hypot(u[0]!, v[0]!)).toBeCloseTo(20)
    expect(u[0]).toBeCloseTo(0) // from due north, not from due south
    expect(v[0]).toBeCloseTo(-20)
  })

  it('marks unknown cells', () => {
    expect(Number.isNaN(windField([[null]], [[90]], 0).u[0]!)).toBe(true)
  })
})

describe('sampleVector', () => {
  const grid = buildGridIndex([35, 35], [-100, -99.75], 0.25)
  const field = { u: new Float32Array([10, 20]), v: new Float32Array([0, 0]) }

  it('interpolates between cell centers', () => {
    expect(sampleVector(grid, field, -99.875, 35)![0]).toBeCloseTo(15)
  })

  it('returns null away from the corridor', () => {
    expect(sampleVector(grid, field, -90, 35)).toBeNull()
  })
})
