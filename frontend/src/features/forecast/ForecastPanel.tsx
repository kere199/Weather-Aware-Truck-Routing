import { useEffect } from 'react'

import type { Checkpoint, Heatmap, RoutePlan, TripPlan } from '../../api/types'
import { formatDuration, timelineTicks } from '../../lib/format'
import { truckAt } from '../../lib/routes'
import { formatClock, zoneAbbreviation } from '../../lib/time'
import { useUi } from '../../store/ui'
import { RiskBadge } from '../results/RiskBadge'
import { TripStrip } from './TripStrip'

/** Forecast hours advanced per second of playback. */
const PLAYBACK_HOURS_PER_SECOND = 3
/** Store updates are capped (~30/s): smooth to the eye, light on React. */
const MIN_FRAME_MS = 33

interface Props {
  plan: TripPlan
  heatmap: Heatmap | undefined
  loading: boolean
  error: string | null
}

/** Advances the playhead continuously while playing, looping at the end of the window. */
function usePlayback(enabled: boolean) {
  const playing = useUi((s) => s.playing)
  useEffect(() => {
    if (!playing || !enabled) return
    let raf = 0
    let last = performance.now()
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick)
      const dt = now - last
      if (dt < MIN_FRAME_MS) return
      last = now
      const { hour, maxHour, setHour } = useUi.getState()
      const next = hour + (Math.min(dt, 100) / 1000) * PLAYBACK_HOURS_PER_SECOND
      setHour(next >= maxHour ? 0 : next)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, enabled])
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
  usePlayback(Boolean(heatmap))

  const whole = Math.round(hour)
  const originTz = plan.inputs.origin.tz
  const frameTime = new Date(new Date(plan.frame_start).getTime() + hour * 3_600_000)
  const route = plan.routes.find((r) => r.id === selectedId)

  return (
    <section className="forecast" aria-label="Forecast timeline">
      <div className="forecast__row">
        <button
          type="button"
          className="btn-icon"
          onClick={() => setPlaying(!playing)}
          aria-label={playing ? 'Pause forecast animation' : 'Play forecast animation'}
          disabled={!heatmap}
        >
          {playing ? '❚❚' : '▶'}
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
