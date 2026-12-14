/**
 * What the play button does: drive the selected route from departure to arrival and stop there.
 * Started later than that (the user scrubbed ahead), it plays the rest of the forecast instead.
 * All values are hours on the timeline.
 */

const HOURS_PER_SECOND = 3
/** Short trips play slower, so the drive always lasts long enough to follow. */
const MIN_DRIVE_SECONDS = 12

export interface Playback {
  from: number
  to: number
  hoursPerSecond: number
}

/** The full hour at which playback of a trip ends: the first one with the truck at its destination. */
const endOfTrip = (arrival: number, maxHour: number) => Math.min(maxHour, Math.ceil(arrival))

/** True where play would start over: the truck just arrived, or the forecast ended. */
export function isAtEnd(hour: number, arrival: number, maxHour: number): boolean {
  return hour === endOfTrip(arrival, maxHour) || hour >= maxHour
}

export function playbackFrom(hour: number, arrival: number, maxHour: number): Playback {
  const end = endOfTrip(arrival, maxHour)
  const from = isAtEnd(hour, arrival, maxHour) ? 0 : hour
  if (from > end) return { from, to: maxHour, hoursPerSecond: HOURS_PER_SECOND }
  return { from, to: end, hoursPerSecond: Math.min(HOURS_PER_SECOND, end / MIN_DRIVE_SECONDS) }
}
