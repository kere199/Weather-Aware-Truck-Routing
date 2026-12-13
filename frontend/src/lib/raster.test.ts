import { describe, expect, it } from 'vitest'

import {
  blurPremultiplied,
  buildGridIndex,
  type Colorize,
  hatchUnknown,
  rasterBounds,
  rasterize,
} from './raster'

// Colorize: red channel = value * 50, alpha = coverage * 255.
const probe: Colorize = (v, out, o, coverage) => {
  out[o] = v * 50
  out[o + 3] = coverage * 255
}

describe('grid index', () => {
  it('places cells on the lattice and computes bounds', () => {
    const g = buildGridIndex([35, 35, 35.25], [-100, -99.75, -100], 0.25)
    expect([g.rows, g.cols]).toEqual([2, 2])
    expect(g.cell[0]).toBe(0) // (35, -100)
    expect(g.cell[1]).toBe(1) // (35, -99.75)
    expect(g.cell[2]).toBe(2) // (35.25, -100)
    expect(g.cell[3]).toBe(-1) // (35.25, -99.75) not in the corridor
    expect(rasterBounds(g)).toEqual([-100.125, 34.875, -99.625, 35.375])
  })
})

describe('rasterize', () => {
  it('interpolates between cell centers and is north-up', () => {
    const g = buildGridIndex([35, 35.25], [-100, -100], 0.25) // 2 rows x 1 col
    const img = rasterize(g, (i) => (i === 0 ? 0 : 4), probe, 2)
    expect([img.width, img.height]).toEqual([2, 4])
    const red = (x: number, y: number) => img.data[(y * img.width + x) * 4]!
    expect(red(0, 0)).toBe(200) // top pixel = north cell (value 4)
    expect(red(0, 3)).toBe(0) // bottom pixel = south cell (value 0)
    expect(red(0, 1)).toBeGreaterThan(red(0, 2)) // smooth gradient in between
  })

  it('leaves unknown cells transparent instead of painting them', () => {
    const g = buildGridIndex([35, 35.25], [-100, -100], 0.25)
    const img = rasterize(g, (i) => (i === 0 ? Number.NaN : 2), probe, 2)
    const alpha = (y: number) => img.data[y * img.width * 4 + 3]!
    expect(alpha(0)).toBeGreaterThan(0) // known north cell is painted
    expect(alpha(2)).toBeLessThan(alpha(1)) // fading out towards the unknown neighbor
    expect(alpha(3)).toBe(0) // unknown south cell stays clear
  })
})

describe('blurPremultiplied', () => {
  it('softens an edge without darkening the color', () => {
    const width = 6
    const data = new Uint8ClampedArray(width * 4)
    for (let x = 0; x < 3; x++) data.set([200, 100, 50, 255], x * 4) // left half opaque, right clear
    const img = { width, height: 1, data }
    blurPremultiplied(img, 1)
    const px = (x: number) => Array.from(data.slice(x * 4, x * 4 + 4))
    expect(px(2)[3]).toBeLessThan(255) // edge pixel now partly transparent
    expect(px(3)[3]).toBeGreaterThan(0) // and the first clear pixel picks up some color
    expect(px(3).slice(0, 3)).toEqual([200, 100, 50]) // same hue, not darkened
  })
})

describe('hatchUnknown', () => {
  it('stripes unknown corridor cells and nothing else', () => {
    const g = buildGridIndex([35, 35, 35.25], [-100, -99.75, -100], 0.25) // north-east is outside
    const scale = 4
    const valueOf = (i: number) => (i === 1 ? Number.NaN : 0) // only the south-east cell is unknown
    const img = { width: 8, height: 8, data: new Uint8ClampedArray(8 * 8 * 4) }
    hatchUnknown(img, g, valueOf, scale)
    const painted: Array<[number, number]> = []
    for (let i = 0; i < 64; i++) if (img.data[i * 4 + 3]! > 0) painted.push([i % 8, Math.floor(i / 8)])
    expect(painted).toHaveLength(8) // half of its 16 pixels: stripes
    expect(painted.every(([x, y]) => x >= 4 && y >= 4)).toBe(true)
  })
})
