/**
 * Rasterize the corridor forecast grid into a small RGBA image (a few pixels per cell),
 * bilinearly interpolating values between cell centers. The GPU then stretches the image over
 * the map with linear filtering. Updating it costs a few milliseconds, so the forecast can be
 * animated at full frame rate (deck.gl's HeatmapLayer rebuilds GPU programs on every data
 * change, which is far too slow to animate).
 */

export interface GridIndex {
  spacing: number
  lat0: number // latitude of row 0 (southmost)
  lon0: number // longitude of column 0 (westmost)
  rows: number
  cols: number
  cell: Int32Array // rows * cols -> index into the heatmap cell arrays, or -1
}

/** Lattice index over the heatmap cells (cells sit on multiples of `spacing`). */
export function buildGridIndex(lats: number[], lons: number[], spacing: number): GridIndex {
  let minLat = Infinity
  let minLon = Infinity
  let maxLat = -Infinity
  let maxLon = -Infinity
  for (let i = 0; i < lats.length; i++) {
    minLat = Math.min(minLat, lats[i]!)
    maxLat = Math.max(maxLat, lats[i]!)
    minLon = Math.min(minLon, lons[i]!)
    maxLon = Math.max(maxLon, lons[i]!)
  }
  if (lats.length === 0) {
    return { spacing, lat0: 0, lon0: 0, rows: 0, cols: 0, cell: new Int32Array(0) }
  }
  const rows = Math.round((maxLat - minLat) / spacing) + 1
  const cols = Math.round((maxLon - minLon) / spacing) + 1
  const cell = new Int32Array(rows * cols).fill(-1)
  for (let i = 0; i < lats.length; i++) {
    const r = Math.round((lats[i]! - minLat) / spacing)
    const c = Math.round((lons[i]! - minLon) / spacing)
    cell[r * cols + c] = i
  }
  return { spacing, lat0: minLat, lon0: minLon, rows, cols, cell }
}

/** [west, south, east, north] covered by the raster (half a cell beyond the outer centers). */
export function rasterBounds(g: GridIndex): [number, number, number, number] {
  const h = g.spacing / 2
  return [
    g.lon0 - h,
    g.lat0 - h,
    g.lon0 + (g.cols - 1) * g.spacing + h,
    g.lat0 + (g.rows - 1) * g.spacing + h,
  ]
}

export type Colorize = (value: number, out: Uint8ClampedArray, offset: number, coverage: number) => void

/**
 * Raster image, `scale` pixels per cell, north-up (row 0 = north). `valueOf(cell)` returns
 * NaN for unknown cells; they contribute nothing, and the corridor edge fades out because the
 * covered weight drops there.
 */
export function rasterize(
  g: GridIndex,
  valueOf: (cell: number) => number,
  colorize: Colorize,
  scale = 4,
): { width: number; height: number; data: Uint8ClampedArray } {
  const width = g.cols * scale
  const height = g.rows * scale
  const data = new Uint8ClampedArray(width * height * 4)
  if (width === 0 || height === 0) return { width, height, data }

  // Cache per-cell values once per call (valueOf may interpolate between hours).
  const values = new Float32Array(g.rows * g.cols)
  for (let k = 0; k < values.length; k++) {
    const idx = g.cell[k]!
    values[k] = idx < 0 ? Number.NaN : valueOf(idx)
  }
  const at = (r: number, c: number) =>
    r < 0 || c < 0 || r >= g.rows || c >= g.cols ? Number.NaN : values[r * g.cols + c]!

  for (let y = 0; y < height; y++) {
    // Grid row coordinate of this pixel's center, measured from the south.
    const gr = g.rows - 1 - ((y + 0.5) / scale - 0.5)
    const r0 = Math.floor(gr)
    const fr = gr - r0
    for (let x = 0; x < width; x++) {
      const gc = (x + 0.5) / scale - 0.5
      const c0 = Math.floor(gc)
      const fc = gc - c0
      let sum = 0
      let wsum = 0
      const corners: Array<[number, number]> = [
        [at(r0, c0), (1 - fr) * (1 - fc)],
        [at(r0, c0 + 1), (1 - fr) * fc],
        [at(r0 + 1, c0), fr * (1 - fc)],
        [at(r0 + 1, c0 + 1), fr * fc],
      ]
      for (const [v, w] of corners) {
        if (!Number.isNaN(v) && w > 0) {
          sum += v * w
          wsum += w
        }
      }
      if (wsum > 0) colorize(sum / wsum, data, (y * width + x) * 4, Math.min(1, wsum))
    }
  }
  return { width, height, data }
}

/**
 * Separable box blur in premultiplied-alpha space (in place), rounding off the cell-shaped
 * corridor edges. Premultiplying first stops transparent neighbors from darkening colors.
 */
export function blurPremultiplied(
  img: { width: number; height: number; data: Uint8ClampedArray },
  radius: number,
): void {
  const { width, height, data } = img
  if (radius < 1 || width === 0 || height === 0) return
  const n = width * height
  const buf = new Float32Array(n * 4)
  for (let i = 0; i < n; i++) {
    const a = data[i * 4 + 3]! / 255
    buf[i * 4] = data[i * 4]! * a
    buf[i * 4 + 1] = data[i * 4 + 1]! * a
    buf[i * 4 + 2] = data[i * 4 + 2]! * a
    buf[i * 4 + 3] = data[i * 4 + 3]!
  }
  const tmp = new Float32Array(n * 4)
  const pass = (src: Float32Array, dst: Float32Array, horizontal: boolean) => {
    const lines = horizontal ? height : width
    const len = horizontal ? width : height
    const at = (line: number, k: number) => (horizontal ? line * width + k : k * width + line) * 4
    for (let line = 0; line < lines; line++) {
      for (let k = 0; k < len; k++) {
        let r = 0
        let g = 0
        let b = 0
        let a = 0
        for (let d = -radius; d <= radius; d++) {
          const kk = k + d
          if (kk < 0 || kk >= len) continue // outside = transparent
          const o = at(line, kk)
          r += src[o]!
          g += src[o + 1]!
          b += src[o + 2]!
          a += src[o + 3]!
        }
        const span = 2 * radius + 1
        const o = at(line, k)
        dst[o] = r / span
        dst[o + 1] = g / span
        dst[o + 2] = b / span
        dst[o + 3] = a / span
      }
    }
  }
  pass(buf, tmp, true)
  pass(tmp, buf, false)
  for (let i = 0; i < n; i++) {
    const a = buf[i * 4 + 3]!
    const k = a > 0 ? 255 / a : 0
    data[i * 4] = buf[i * 4]! * k
    data[i * 4 + 1] = buf[i * 4 + 1]! * k
    data[i * 4 + 2] = buf[i * 4 + 2]! * k
    data[i * 4 + 3] = a
  }
}

const HATCH_RGBA = [100, 116, 139, 110] as const
const HATCH_PERIOD_PX = 4

/**
 * Diagonal gray stripes over corridor cells whose value is unknown, so a gap in the forecast is
 * never mistaken for calm weather (which is left clear).
 */
export function hatchUnknown(
  img: { width: number; height: number; data: Uint8ClampedArray },
  g: GridIndex,
  valueOf: (cell: number) => number,
  scale: number,
): void {
  for (let k = 0; k < g.cell.length; k++) {
    const cell = g.cell[k]!
    if (cell < 0 || !Number.isNaN(valueOf(cell))) continue
    const x0 = (k % g.cols) * scale
    const y0 = (g.rows - 1 - Math.floor(k / g.cols)) * scale
    for (let y = y0; y < y0 + scale; y++) {
      for (let x = x0; x < x0 + scale; x++) {
        if ((x + y) % HATCH_PERIOD_PX < HATCH_PERIOD_PX / 2) img.data.set(HATCH_RGBA, (y * img.width + x) * 4)
      }
    }
  }
}
