/** Hourly forecast frames as typed arrays, sampled at fractional hours for smooth playback. */

export type FrameField = Float32Array[] // [hour][cell]; NaN = unknown

export function toFrameField(
  rows: Array<Array<number | null>>,
  transform: (v: number) => number = (v) => v,
): FrameField {
  return rows.map((row) => {
    const out = new Float32Array(row.length)
    for (let i = 0; i < row.length; i++) {
      const v = row[i]
      out[i] = v === null || v === undefined || v < 0 ? Number.NaN : transform(v)
    }
    return out
  })
}

/**
 * Linear blend between the two hours around `t`. If one side is unknown, the nearer hour
 * decides, so an unknown hour is never painted with a neighbor's value.
 */
export function sampleField(field: FrameField, t: number, cell: number): number {
  const last = field.length - 1
  const h0 = Math.max(0, Math.min(last, Math.floor(t)))
  const h1 = Math.min(last, h0 + 1)
  const a = field[h0]![cell]!
  const b = field[h1]![cell]!
  const f = Math.max(0, Math.min(1, t - h0))
  if (Number.isNaN(a) || Number.isNaN(b)) return f < 0.5 ? a : b
  return a + (b - a) * f
}

/** Blend two angles (degrees) along the shorter arc. */
export function lerpAngle(a: number, b: number, f: number): number {
  const d = ((((b - a) % 360) + 540) % 360) - 180
  return (a + d * f + 360) % 360
}
