import type { KnownRiskLevel, RiskLevel } from '../api/types'

type RGB = [number, number, number]

/** One palette for badges, route segments, checkpoints and the heatmap. */
/** Lightness falls from Low to No Travel, so the scale also reads in grayscale and for
 * color-blind users. Color on the map means risk and only risk. */
export const RISK_COLORS: Record<RiskLevel, RGB> = {
  low: [143, 205, 161],
  moderate: [240, 180, 41],
  high: [228, 111, 35],
  severe: [198, 47, 40],
  no_travel: [70, 18, 92],
  unknown: [148, 163, 184],
}

export const RISK_LABELS: Record<RiskLevel, string> = {
  low: 'Low',
  moderate: 'Moderate',
  high: 'High',
  severe: 'Severe',
  no_travel: 'No Travel',
  unknown: 'Unknown',
}

/** Short glyphs so risk is never conveyed by color alone. */
export const RISK_GLYPHS: Record<RiskLevel, string> = {
  low: '✓',
  moderate: '!',
  high: '!!',
  severe: '▲',
  no_travel: '⛔',
  unknown: '?',
}

export const KNOWN_LEVELS: KnownRiskLevel[] = ['low', 'moderate', 'high', 'severe', 'no_travel']

export const rgb = (level: RiskLevel): string => `rgb(${RISK_COLORS[level].join(',')})`

// ---- Heatmap variables mapped onto the same 0..4 risk scale (thresholds from the risk table) ----

export type HeatVariable = 'risk' | 'wind' | 'rain' | 'snow'

export const HEAT_VARIABLES: Record<HeatVariable, { label: string; unit: string; breaks: number[] }> = {
  risk: { label: 'Overall risk', unit: '', breaks: [0, 1, 2, 3, 4] },
  wind: { label: 'Wind', unit: 'mph', breaks: [0, 25, 35, 45, 55] },
  rain: { label: 'Rain', unit: 'in/hr', breaks: [0, 0.1, 0.25, 0.5, 1.0] },
  snow: { label: 'Snow', unit: 'in/hr', breaks: [0, 0.5, 1.0, 2.0, 3.0] },
}

/** Piecewise-linear position of a raw value on the 0..4 risk scale, so every variable shares
 * one color ramp whose stops sit exactly at the risk table's thresholds. */
export function toRiskScale(variable: HeatVariable, value: number): number {
  const b = HEAT_VARIABLES[variable].breaks
  if (value <= b[0]!) return 0
  for (let i = 1; i < b.length; i++) {
    const hi = b[i]!
    if (value <= hi) {
      const lo = b[i - 1]!
      return i - 1 + (value - lo) / (hi - lo)
    }
  }
  return 4
}
