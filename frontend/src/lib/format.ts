/** "4h 43m", "45m", "3h". */
export function formatDuration(seconds: number): string {
  const minutes = Math.round(Math.abs(seconds) / 60)
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (h === 0) return `${m}m`
  return m === 0 ? `${h}h` : `${h}h ${String(m).padStart(2, '0')}m`
}

/** Signed difference for comparing against the recommended route: "+51m", "−12 mi", "same". */
export function formatDelta(value: number, unit: 'time' | 'miles'): string {
  if (unit === 'time') {
    if (Math.abs(value) < 60) return 'same'
    return `${value > 0 ? '+' : '−'}${formatDuration(value)}`
  }
  if (Math.abs(value) < 0.5) return 'same'
  return `${value > 0 ? '+' : '−'}${Math.round(Math.abs(value))} mi`
}

export function formatMiles(miles: number, digits = 0): string {
  return `${miles.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits })} mi`
}

export function formatNumber(value: number | null, digits: number, unit = ''): string {
  return value === null ? '—' : `${value.toFixed(digits)} ${unit}`.trim()
}

/** Round hour labels for the slider: every 12 h up to 48 h, every 24 h beyond. */
export function timelineTicks(hours: number): number[] {
  const step = hours <= 48 ? 12 : 24
  const ticks: number[] = []
  for (let h = 0; h <= hours; h += step) ticks.push(h)
  return ticks
}
