import type { TripPlan } from '../../api/types'
import { shortPlace } from '../../lib/routes'
import { formatClock, zoneAbbreviation } from '../../lib/time'

/** The planned trip in one line; Edit reopens the full form. */
export function TripSummary({
  plan,
  onEdit,
  onNewTrip,
}: {
  plan: TripPlan
  onEdit: () => void
  onNewTrip: () => void
}) {
  const { origin, destination, departure_time: departure, load_weight_lb: load } = plan.inputs
  return (
    <section className="trip-summary" aria-label="Planned trip">
      <div>
        <h2>
          {shortPlace(origin.label)} → {shortPlace(destination.label)}
        </h2>
        <p className="muted">
          <span className="num">
            {formatClock(departure, origin.tz)} {zoneAbbreviation(origin.tz, new Date(departure))}
          </span>{' '}
          · <span className="num">{load.toLocaleString()} lb</span> · every{' '}
          {plan.inputs.checkpoint_interval_mi} mi ·{' '}
          {plan.inputs.hos_enabled ? 'rest stops on' : 'no rest stops'}
        </p>
      </div>
      <div className="trip-summary__actions">
        <button type="button" className="btn-secondary btn-compact" onClick={onEdit}>
          Edit
        </button>
        <button type="button" className="btn-link" onClick={onNewTrip}>
          New trip
        </button>
      </div>
    </section>
  )
}
