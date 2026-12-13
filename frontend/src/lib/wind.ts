/**
 * Wind as a vector field over the corridor grid, for the animated wind flow.
 *
 * Forecast direction is meteorological (where the wind blows FROM, clockwise from north).
 * Vectors here point where the air is GOING: u = eastward, v = northward, in mph.
 */

import { lerpAngle } from './frames'
import type { GridIndex } from './raster'

export interface VectorField {
  u: Float32Array // per heatmap cell; NaN = unknown
  v: Float32Array
}

/** Per-cell wind vectors at a (fractional) hour, blending speed and direction between hours. */
export function windField(
  speeds: Array<Array<number | null>>,
  dirs: Array<Array<number | null>>,
  t: number,
): VectorField {
  const last = speeds.length - 1
  const h0 = Math.max(0, Math.min(last, Math.floor(t)))
  const h1 = Math.min(last, h0 + 1)
  const f = Math.max(0, Math.min(1, t - h0))
  const n = speeds[h0]?.length ?? 0
  const u = new Float32Array(n)
  const v = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const s0 = speeds[h0]![i]
    const s1 = speeds[h1]![i]
    const d0 = dirs[h0]?.[i]
    const d1 = dirs[h1]?.[i]
    if (s0 == null || d0 == null) {
      u[i] = v[i] = Number.NaN
      continue
    }
    const speed = s1 == null ? s0 : s0 + (s1 - s0) * f
    const from = d1 == null ? d0 : lerpAngle(d0, d1, f)
    const toward = ((from + 180) * Math.PI) / 180
    u[i] = speed * Math.sin(toward)
    v[i] = speed * Math.cos(toward)
  }
  return { u, v }
}

/** Bilinear wind vector at a point, or null outside the known corridor. */
export function sampleVector(
  g: GridIndex,
  field: VectorField,
  lon: number,
  lat: number,
): [number, number] | null {
  const gr = (lat - g.lat0) / g.spacing
  const gc = (lon - g.lon0) / g.spacing
  const r0 = Math.floor(gr)
  const c0 = Math.floor(gc)
  const fr = gr - r0
  const fc = gc - c0
  let su = 0
  let sv = 0
  let w = 0
  for (const [dr, dc, wt] of [
    [0, 0, (1 - fr) * (1 - fc)],
    [0, 1, (1 - fr) * fc],
    [1, 0, fr * (1 - fc)],
    [1, 1, fr * fc],
  ] as const) {
    const r = r0 + dr
    const c = c0 + dc
    if (r < 0 || c < 0 || r >= g.rows || c >= g.cols || wt === 0) continue
    const cell = g.cell[r * g.cols + c]!
    if (cell < 0) continue
    const cu = field.u[cell]!
    const cv = field.v[cell]!
    if (Number.isNaN(cu)) continue
    su += cu * wt
    sv += cv * wt
    w += wt
  }
  return w > 0.25 ? [su / w, sv / w] : null // require some real coverage, not a far corner
}
