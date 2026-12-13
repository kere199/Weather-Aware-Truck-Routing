/**
 * Precipitation intensity tiers for the weather animation. Tiers follow the risk
 * thresholds, plus a "light" tier for measurable precipitation that is still Low risk.
 */

export type PrecipKind = 'rain' | 'snow'
export type Tier = 0 | 1 | 2 | 3 | 4 // none, light, moderate, heavy (High), severe (Severe+)

const TIER_BREAKS: Record<PrecipKind, [number, number, number, number]> = {
  rain: [0.01, 0.1, 0.25, 0.5], // in/hr: light, Moderate, High, Severe
  snow: [0.05, 0.5, 1.0, 2.0],
}

export function precipTier(kind: PrecipKind, inPerHour: number | null | undefined): Tier {
  if (inPerHour === null || inPerHour === undefined || Number.isNaN(inPerHour)) return 0
  const b = TIER_BREAKS[kind]
  if (inPerHour >= b[3]) return 4
  if (inPerHour >= b[2]) return 3
  if (inPerHour >= b[1]) return 2
  if (inPerHour >= b[0]) return 1
  return 0
}

/** Particles per 10,000 px² of map, by tier. */
export const DENSITY: Record<PrecipKind, [number, number, number, number, number]> = {
  rain: [0, 3, 7, 13, 22],
  snow: [0, 3, 6, 11, 18],
}

/** Fall speed in px/s, by tier. */
export const SPEED: Record<PrecipKind, [number, number, number, number, number]> = {
  rain: [0, 420, 560, 720, 900],
  snow: [0, 38, 50, 64, 80],
}

/**
 * Screen-space drift (px per px of fall) from meteorological wind: `fromDeg` is where the wind
 * blows *from* (0 = north wind, blowing south). Returns the horizontal component used to slant
 * rain and push snow, capped so strong wind stays readable.
 */
export function windDrift(fromDeg: number | null | undefined, mph: number | null | undefined): number {
  if (fromDeg === null || fromDeg === undefined || mph === null || mph === undefined) return 0
  const towardRad = ((fromDeg + 180) * Math.PI) / 180
  const east = Math.sin(towardRad) // screen x points east
  return Math.max(-0.6, Math.min(0.6, east * (mph / 40)))
}
