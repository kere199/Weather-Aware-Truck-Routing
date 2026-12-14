import { useEffect } from 'react'

import type { Checkpoint, Heatmap, RoutePlan, TripPlan } from '../../api/types'
import { formatDuration, timelineTicks } from '../../lib/format'
import { isAtEnd, playbackFrom } from '../../lib/playback'
import { truckAt } from '../../lib/routes'
import { formatClock, zoneAbbreviation } from '../../lib/time'
import { useUi } from '../../store/ui'
import { RiskBadge } from '../results/RiskBadge'
import { TripStrip } from './TripStrip'

/** Store updates are capped (~30/s): smooth to the eye, light on React. */
const MIN_FRAME_MS = 33

interface Props {
  plan: TripPlan
  heatmap: Heatmap | undefined
  loading: boolean
  error: string | null
}

/** Moves the playhead while playing; stops where the trip (or the forecast) ends. */
function usePlayback(enabled: boolean, arrival: number) {
  const playing = useUi((s) => s.playing)
  useEffect(() => {
    if (!playing || !enabled) return
    const { hour: start, maxHour, setHour, setPlaying } = useUi.getState()
    const { from, to, hoursPerSecond } = playbackFrom(start, arrival, maxHour)
    setHour(from)
    let raf = 0
    let last = performance.now()
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick)
      const dt = now - last
      if (dt < MIN_FRAME_MS) return
      last = now
      const next = useUi.getState().hour + (Math.min(dt, 100) / 1000) * hoursPerSecond
      setHour(Math.min(next, to))
      if (next >= to) setPlaying(false)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, enabled, arrival])
}

/** The checkpoint the truck is at (nearest by milepost); its forecast is for the hour the truck is there. */
function checkpointNear(route: RoutePlan, mile: number): Checkpoint | undefined {
  let best: Checkpoint | undefined
  for (const c of route.checkpoints)
    if (!best || Math.abs(c.mile - mile) < Math.abs(best.mile - mile)) best = c
  return best
}

function TruckStatus({ route, hour }: { route: RoutePlan; hour: number }) {
  const truck = truckAt(route, hour)
  if (!truck) return null
  if (truck.status === 'not_departed')
    return <span className="muted">Route {route.id} has not departed yet</span>
  if (truck.status === 'arrived') return <span className="muted">Route {route.id} has arrived</span>
  const cp = checkpointNear(route, truck.mile)
  const w = cp?.weather
  const precip =
    !w || w.snow_in_hr === null || w.rain_in_hr === null
      ? 'No complete forecast'
      : (w.snow_in_hr ?? 0) >= 0.05
        ? `Snow ${w.snow_in_hr?.toFixed(2)} in/hr`
        : (w.rain_in_hr ?? 0) >= 0.01
          ? `Rain ${w.rain_in_hr?.toFixed(2)} in/hr`
          : 'Dry'
  return (
    <span className="dock__truck">
      Route {route.id} · <span className="num">mile {truck.mile.toFixed(0)}</span>
      {truck.status === 'stopped' && ' · resting'}
      {cp && (
        <>
          {' '}
          <RiskBadge level={cp.risk.level} />
          <span className="muted">
            {' '}
            {w?.wind_mph != null ? `Wind ${w.wind_mph.toFixed(0)} mph · ` : ''}
            {precip}
          </span>
        </>
      )}
    </span>
  )
}

/** Timeline dock: play, scrub the forecast (0-48 h, or to the arrival), follow the truck. */
export function ForecastPanel({ plan, heatmap, loading, error }: Props) {
  const hour = useUi((s) => s.hour)
  const setHour = useUi((s) => s.setHour)
  const playing = useUi((s) => s.playing)
  const setPlaying = useUi((s) => s.setPlaying)
  const selectedId = useUi((s) => s.selectedRouteId)
  const whole = Math.round(hour)
  const originTz = plan.inputs.origin.tz
  const frameTime = new Date(new Date(plan.frame_start).getTime() + hour * 3_600_000)
  const route = plan.routes.find((r) => r.id === selectedId)
  const arrival = route
    ? (new Date(route.arrival).getTime() - new Date(plan.frame_start).getTime()) / 3_600_000
    : plan.timeline_hours
  usePlayback(Boolean(heatmap), arrival)
  const replay = !playing && isAtEnd(hour, arrival, plan.timeline_hours)

  return (
    <section className="forecast" aria-label="Forecast timeline">
      <div className="forecast__row">
        <button
          type="button"
          className="btn-icon"
          onClick={() => setPlaying(!playing)}
          aria-label={
            playing ? 'Pause forecast animation' : replay ? 'Replay the trip' : 'Play forecast animation'
          }
          disabled={!heatmap}
        >
          {playing ? '❚❚' : replay ? '↻' : '▶'}
        </button>
        <div className="forecast__slider">
          <label htmlFor="forecast-hour" className="forecast__time">
            <strong className="num">{formatClock(frameTime, originTz)}</strong>{' '}
            <span className="muted">
              {zoneAbbreviation(originTz, frameTime)} ·{' '}
              <span className="num">+{whole ? formatDuration(whole * 3600) : '0h'}</span>
            </span>
            {route && (
              <>
                {' · '}
                <TruckStatus route={route} hour={hour} />
              </>
            )}
            {heatmap && !heatmap.complete && (
              <span className="muted"> · parts of the corridor have no forecast yet, retrying</span>
            )}
            {loading && <span className="muted"> · loading corridor forecast…</span>}
            {error && <span className="forecast__error"> · {error}</span>}
          </label>
          <input
            id="forecast-hour"
            type="range"
            min={0}
            max={plan.timeline_hours}
            step={playing ? 'any' : 1}
            value={hour}
            onChange={(e) => {
              setPlaying(false)
              setHour(Math.round(Number(e.target.value)))
            }}
            onKeyDown={(e) => {
              // Shift + arrow jumps 6 hours (plain arrows step 1 hour).
              if (e.shiftKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
                e.preventDefault()
                setPlaying(false)
                setHour(Math.round(hour) + (e.key === 'ArrowRight' ? 6 : -6))
              }
            }}
            aria-valuetext={`${whole} hours after departure, ${formatClock(frameTime, originTz)}`}
          />
          {route && (
            <TripStrip
              route={route}
              frameStart={plan.frame_start}
              timelineHours={plan.timeline_hours}
              destinationTz={plan.inputs.destination.tz}
            />
          )}
          <div className="forecast__ticks num" aria-hidden="true">
            {timelineTicks(plan.timeline_hours).map((h) => (
              <span key={h} style={{ left: `${(h / plan.timeline_hours) * 100}%` }}>
                {h}h
              </span>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
