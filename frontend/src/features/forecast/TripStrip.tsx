import type { RoutePlan } from '../../api/types'
import { formatDuration } from '../../lib/format'
import { RISK_LABELS, rgb } from '../../lib/risk'
import { riskOverTime } from '../../lib/routes'
import { formatClock } from '../../lib/time'

const HOUR_MS = 3_600_000

/**
 * The selected route on the slider's time scale: risk over time (the hour the truck is at
 * each place), mandatory stops hatched, arrival marked.
 */
export function TripStrip({
  route,
  frameStart,
  timelineHours,
  destinationTz,
}: {
  route: RoutePlan
  frameStart: string
  timelineHours: number
  destinationTz: string
}) {
  const start = new Date(frameStart).getTime()
  const hoursAt = (iso: string) => (new Date(iso).getTime() - start) / HOUR_MS
  /** Position on the slider scale, as a percentage. */
  const pct = (hours: number) => (Math.max(0, Math.min(timelineHours, hours)) / timelineHours) * 100
  const arrive = hoursAt(route.arrival)
  const beyond = arrive > timelineHours
  const spans = riskOverTime(route, start)
  const label = beyond
    ? `Route ${route.id} continues past +${timelineHours} h · arrives ${formatClock(route.arrival, destinationTz)}`
    : `Route ${route.id} arrives +${formatDuration(arrive * 3600)} · ${formatClock(route.arrival, destinationTz)}`
  return (
    <div className="trip-strip">
      <div className="trip-strip__track" aria-hidden="true">
        {spans.map((s) => (
          <span
            key={`${s.from}-${s.level}`}
            className="trip-strip__risk"
            style={{
              left: `${pct(s.from)}%`,
              width: `${Math.max(0.4, pct(s.to) - pct(s.from))}%`,
              background: rgb(s.level),
            }}
            title={`${RISK_LABELS[s.level]} risk`}
          />
        ))}
        {route.stops.map((s) => (
          <span
            key={s.start}
            className="trip-strip__stop"
            style={{
              left: `${pct(hoursAt(s.start))}%`,
              width: `${pct(hoursAt(s.end)) - pct(hoursAt(s.start))}%`,
            }}
            title={s.kind === 'rest_10h' ? '10-hour rest' : '30-minute break'}
          />
        ))}
        {!beyond && <span className="trip-strip__arrival" style={{ left: `${pct(arrive)}%` }} />}
      </div>
      <span className="trip-strip__label">{label}</span>
    </div>
  )
}
