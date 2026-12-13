export type LonLat = [number, number]

/** Binary search: largest i with xs[i] <= x. */
function floorIndex(xs: number[], x: number): number {
  let lo = 0
  let hi = xs.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (xs[mid]! <= x) lo = mid
    else hi = mid - 1
  }
  return lo
}

/** Point at `mile` along a polyline whose vertices have cumulative miles `vertexMi`. */
export function pointAtMile(coords: LonLat[], vertexMi: number[], mile: number): LonLat {
  if (mile <= vertexMi[0]!) return coords[0]!
  const last = coords.length - 1
  if (mile >= vertexMi[last]!) return coords[last]!
  const i = floorIndex(vertexMi, mile)
  const a = coords[i]!
  const b = coords[i + 1]!
  const span = vertexMi[i + 1]! - vertexMi[i]!
  const t = span > 0 ? (mile - vertexMi[i]!) / span : 0
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}

/** The sub-polyline between two mileposts (inclusive, interpolated ends). */
export function sliceByMiles(coords: LonLat[], vertexMi: number[], from: number, to: number): LonLat[] {
  const out: LonLat[] = [pointAtMile(coords, vertexMi, from)]
  for (let i = 0; i < coords.length; i++) {
    const m = vertexMi[i]!
    if (m > from && m < to) out.push(coords[i]!)
  }
  out.push(pointAtMile(coords, vertexMi, to))
  return out
}

export function boundsOf(paths: LonLat[][]): [[number, number], [number, number]] {
  let minLon = Infinity
  let minLat = Infinity
  let maxLon = -Infinity
  let maxLat = -Infinity
  for (const path of paths) {
    for (const [lon, lat] of path) {
      if (lon < minLon) minLon = lon
      if (lon > maxLon) maxLon = lon
      if (lat < minLat) minLat = lat
      if (lat > maxLat) maxLat = lat
    }
  }
  return [
    [minLon, minLat],
    [maxLon, maxLat],
  ]
}
