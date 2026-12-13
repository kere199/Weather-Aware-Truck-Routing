/**
 * Time-zone aware formatting and conversion with the built-in Intl API (no tz library).
 *
 * Times are shown in the local time of the place they refer to (a checkpoint, the
 * destination...), because that is what a driver plans with. The departure input is a
 * wall-clock time at the origin.
 */

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(timeZone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${timeZone}|${JSON.stringify(options)}`
  let f = formatters.get(key)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone, ...options })
    formatters.set(key, f)
  }
  return f
}

/** "Sat 20:48 CST" in the given IANA zone. */
export function formatInZone(iso: string | Date, timeZone: string): string {
  const date = typeof iso === 'string' ? new Date(iso) : iso
  return `${formatClock(date, timeZone)} ${zoneAbbreviation(timeZone, date)}`
}

/** Short zone name at a given instant, e.g. "CST" / "CDT" / "GMT+7". */
export function zoneAbbreviation(timeZone: string, at: Date = new Date()): string {
  return (
    formatter(timeZone, { timeZoneName: 'short' })
      .formatToParts(at)
      .find((p) => p.type === 'timeZoneName')?.value ?? timeZone
  )
}

export const browserTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone

const PARTS: Intl.DateTimeFormatOptions = {
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
}

function wallClockParts(ms: number, timeZone: string): Record<string, number> {
  const out: Record<string, number> = {}
  for (const p of formatter(timeZone, PARTS).formatToParts(new Date(ms))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value)
  }
  return out
}

/** Offset of `timeZone` from UTC at instant `ms`, in milliseconds (e.g. -6 h for CST). */
export function zoneOffsetMs(ms: number, timeZone: string): number {
  const p = wallClockParts(ms, timeZone)
  const asUtc = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!)
  return asUtc - Math.floor(ms / 1000) * 1000
}

/** True for a real calendar date and clock time (rejects 2026-02-30 or 25:00). */
function isRealDateTime(y: number, mo: number, d: number, h: number, mi: number): boolean {
  if (mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59) return false
  const daysInMonth = new Date(Date.UTC(y, mo, 0)).getUTCDate()
  return d <= daysInMonth
}

/** "2026-12-12T08:00" (wall-clock time at `timeZone`) -> Date, or null if not a real time. */
export function zonedInputToDate(value: string, timeZone: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value)
  if (!m) return null
  const [, y, mo, d, h, mi] = m.map(Number) as [number, number, number, number, number, number]
  if (!isRealDateTime(y, mo, d, h, mi)) return null
  const wall = Date.UTC(y, mo - 1, d, h, mi)
  // Two passes resolve the offset correctly around DST transitions.
  let ms = wall - zoneOffsetMs(wall, timeZone)
  const second = zoneOffsetMs(ms, timeZone)
  if (second !== wall - ms) ms = wall - second
  return new Date(ms)
}

/** Date -> "YYYY-MM-DDTHH:mm" wall-clock value in `timeZone`. */
export function dateToZonedInput(date: Date, timeZone: string): string {
  const p = wallClockParts(date.getTime(), timeZone)
  const pad = (n: number | undefined) => String(n ?? 0).padStart(2, '0')
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`
}

/** The same instant as a wall-clock value in another zone (unchanged if it is not a time yet). */
export function rezoneInput(value: string, from: string, to: string): string {
  const date = from === to ? null : zonedInputToDate(value, from)
  return date ? dateToZonedInput(date, to) : value
}

/** "Sat 08:43" (24-hour) in `timeZone`; the zone is shown separately, once. */
export function formatClock(iso: string | Date, timeZone: string): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso
  const p = formatter(timeZone, { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(d)
    .reduce<Record<string, string>>((acc, part) => ({ ...acc, [part.type]: part.value }), {})
  return `${p.weekday} ${p.hour}:${p.minute}`
}

/** `now + offset`, rounded up to the next 5 minutes, as an input value in `timeZone`. */
export function soonInput(timeZone: string, offsetMs = 0, now: Date = new Date()): string {
  const step = 5 * 60_000
  return dateToZonedInput(new Date(Math.ceil((now.getTime() + offsetMs) / step) * step), timeZone)
}

/** Tomorrow at `hour`:00 in `timeZone`, as an input value. */
export function tomorrowAtInput(timeZone: string, hour: number, now: Date = new Date()): string {
  const today = dateToZonedInput(now, timeZone).slice(0, 10)
  const noon = zonedInputToDate(`${today}T12:00`, timeZone)!
  const tomorrow = dateToZonedInput(new Date(noon.getTime() + 86_400_000), timeZone).slice(0, 10)
  return `${tomorrow}T${String(hour).padStart(2, '0')}:00`
}

/** Next full hour from `now`, as a wall-clock input value in `timeZone`. */
export function nextFullHourInput(timeZone: string, now: Date = new Date()): string {
  const next = new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000 + 3_600_000)
  return dateToZonedInput(next, timeZone)
}

/**
 * Tidy a typed date into YYYY-MM-DD: "2026/12/5" or "2026.12.05" -> "2026-12-05".
 * Returns the text unchanged when it does not look like a year-month-day date.
 */
export function normalizeDateText(text: string): string {
  const m = /^\s*(\d{4})[-/. ](\d{1,2})[-/. ](\d{1,2})\s*$/.exec(text)
  if (!m) return text.trim()
  return `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}`
}

/**
 * Tidy a typed 24-hour time into HH:MM: "1530", "15.30", "9:5", "9" -> "15:30", "09:05", "09:00".
 * Returns the text unchanged when it does not look like a time.
 */
export function normalizeTimeText(text: string): string {
  const t = text.trim()
  const sep = /^(\d{1,2})[:.h ](\d{1,2})$/.exec(t)
  const digits = /^(\d{1,2})(\d{2})?$/.exec(t)
  const m = sep ?? digits
  if (!m) return t
  return `${m[1]!.padStart(2, '0')}:${(m[2] ?? '0').padStart(2, '0')}`
}
