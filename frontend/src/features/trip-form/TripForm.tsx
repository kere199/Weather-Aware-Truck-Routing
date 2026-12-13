import { type FormEvent, useState } from 'react'

import type { TripPlanRequest } from '../../api/types'
import { soonInput, tomorrowAtInput, zoneAbbreviation } from '../../lib/time'
import { buildTripRequest, departureZone, MAX_LOAD_LB, windRuleFor } from '../../lib/trip'
import { draftSnapshot, INTERVALS, type TripDraft, useDraft } from '../../store/draft'
import { DepartureInput } from './DepartureInput'
import { PlaceAutocomplete } from './PlaceAutocomplete'

interface Props {
  busy: boolean
  /** "update" once results exist: the same action, labelled for what it does then. */
  mode: 'plan' | 'update'
  onSubmit: (request: TripPlanRequest, draft: TripDraft, departureMoved: boolean) => void
  onNewTrip: () => void
  /** Present when the form was opened from the trip summary and can fold back into it. */
  onCollapse?: () => void
}

export function TripForm({ busy, mode, onSubmit, onNewTrip, onCollapse }: Props) {
  const d = useDraft()
  const [errors, setErrors] = useState<string[]>([])
  const tz = departureZone(d)

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const result = buildTripRequest(draftSnapshot(useDraft.getState()))
    setErrors(result.errors)
    if (!result.request) return
    if (result.adjustedDeparture) d.setDeparture(result.adjustedDeparture)
    onSubmit(result.request, draftSnapshot(useDraft.getState()), result.adjustedDeparture !== null)
  }

  return (
    <form className="trip-form" onSubmit={submit} noValidate>
      <PlaceAutocomplete
        label="Origin"
        value={d.origin}
        onChange={d.setOrigin}
        placeholder="City, street address or place"
      />
      <div className="swap-row">
        <button
          type="button"
          className="btn-link"
          onClick={d.swap}
          disabled={!d.origin && !d.destination}
          aria-label="Swap origin and destination"
        >
          ⇅ Swap
        </button>
        <span className="hint">or click the map to set a point</span>
      </div>
      <PlaceAutocomplete
        label="Destination"
        value={d.destination}
        onChange={d.setDestination}
        placeholder="City, street address or place"
      />
      <div className="field">
        <DepartureInput
          value={d.departure}
          onChange={d.setDeparture}
          zoneNote={
            <span className="muted" title={tz}>
              ({d.origin ? 'origin time, ' : ''}
              {zoneAbbreviation(tz)})
            </span>
          }
        />
        <div className="presets" role="group" aria-label="Quick departure times">
          <button type="button" onClick={() => d.setDeparture(soonInput(tz), false)}>
            Now
          </button>
          <button type="button" onClick={() => d.setDeparture(soonInput(tz, 2 * 3_600_000), false)}>
            +2h
          </button>
          <button type="button" onClick={() => d.setDeparture(tomorrowAtInput(tz, 6))}>
            Tomorrow 06:00
          </button>
        </div>
      </div>
      <div className="field">
        <label htmlFor="load">Load weight (lb)</label>
        <input
          id="load"
          type="number"
          inputMode="numeric"
          min={0} // steps count from here: 38,000 goes to 38,500
          max={MAX_LOAD_LB}
          step={500}
          value={d.load}
          onChange={(e) => d.setLoad(e.target.value)}
          aria-describedby="load-hint"
          required
        />
      </div>
      <p id="load-hint" className="hint">
        {windRuleFor(d.load)}
      </p>
      <div className="field-row field-row--center">
        <fieldset className="segmented">
          <legend>Weather checkpoint every</legend>
          {INTERVALS.map((mi) => (
            <label key={mi} className={d.interval === mi ? 'is-checked' : undefined}>
              <input
                type="radio"
                name="interval"
                value={mi}
                checked={d.interval === mi}
                onChange={() => d.setInterval(mi)}
              />
              {mi} mi
            </label>
          ))}
        </fieldset>
        <label className="toggle" title="30-min break after 8 h driving, 10-h rest after 11 h driving">
          <input type="checkbox" checked={d.hos} onChange={(e) => d.setHos(e.target.checked)} />
          Hours-of-service rest stops
        </label>
      </div>
      {errors.length > 0 && (
        <ul className="form-errors" role="alert">
          {errors.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      )}
      <div className="form-actions">
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? 'Planning routes…' : mode === 'update' ? 'Update routes' : 'Plan safest route'}
        </button>
        {mode === 'update' && onCollapse && (
          <button type="button" className="btn-secondary" onClick={onCollapse} disabled={busy}>
            Done
          </button>
        )}
        {mode === 'update' && !onCollapse && (
          <button type="button" className="btn-secondary" onClick={onNewTrip} disabled={busy}>
            New trip
          </button>
        )}
      </div>
    </form>
  )
}
