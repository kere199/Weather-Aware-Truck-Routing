import type { RoutePlan, TripPlan } from '../../api/types'
import { formatDelta, formatDuration, formatMiles } from '../../lib/format'
import { RISK_LABELS, rgb } from '../../lib/risk'
import { riskSummary } from '../../lib/routes'
import { formatClock, zoneAbbreviation } from '../../lib/time'
import { useUi } from '../../store/ui'
import { RiskBadge } from './RiskBadge'

export function RouteCards({ plan }: { plan: TripPlan }) {
  const selected = useUi((s) => s.selectedRouteId)
  const selectRoute = useUi((s) => s.selectRoute)
  const hoverRoute = useUi((s) => s.hoverRoute)
  const recommended = plan.routes.find((r) => r.id === plan.recommendation.route_id)
  return (
    <div className="route-cards" role="radiogroup" aria-label="Route options">
      {plan.routes.map((r) => (
        <RouteCard
          key={r.id}
          route={r}
          baseline={r.id === recommended?.id ? undefined : recommended}
          recommended={r.id === recommended?.id && plan.recommendation.status === 'ok'}
          selected={r.id === selected}
          arrivalTz={plan.inputs.destination.tz}
          onSelect={() => selectRoute(r.id)}
          onHover={(on) => hoverRoute(on ? r.id : null)}
        />
      ))}
    </div>
  )
}

interface CardProps {
  route: RoutePlan
  /** The recommended route, to show differences against (absent on its own card). */
  baseline: RoutePlan | undefined
  recommended: boolean
  selected: boolean
  arrivalTz: string
  onSelect: () => void
  onHover?: (hovering: boolean) => void
}

export function RouteCard({
  route: r,
  baseline,
  recommended,
  selected,
  arrivalTz,
  onSelect,
  onHover,
}: CardProps) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      className={`route-card${selected ? ' is-selected' : ''}`}
      onClick={onSelect}
      onMouseEnter={() => onHover?.(true)}
      onMouseLeave={() => onHover?.(false)}
      onFocus={() => onHover?.(true)}
      onBlur={() => onHover?.(false)}
    >
      <div className="route-card__head">
        <span className={`badge-route${selected ? ' is-selected' : ''}`} aria-hidden="true">
          {r.id}
        </span>
        <span className="route-card__name">
          Route {r.id}
          {recommended && <span className="pill pill--ok">Recommended</span>}
        </span>
        <RiskBadge level={r.max_level} />
      </div>
      <div className="route-card__via" title={r.label}>
        {r.label}
      </div>
      <Ribbon route={r} />
      <p className="route-card__risk">{riskSummary(r)}</p>
      <dl className="route-card__metrics">
        <div>
          <dt>Drive</dt>
          <dd className="num">{formatDuration(r.drive_time_s)}</dd>
          {baseline && (
            <dd className="delta num">{formatDelta(r.drive_time_s - baseline.drive_time_s, 'time')}</dd>
          )}
        </div>
        <div>
          <dt>Distance</dt>
          <dd className="num">{formatMiles(r.distance_mi)}</dd>
          {baseline && (
            <dd className="delta num">{formatDelta(r.distance_mi - baseline.distance_mi, 'miles')}</dd>
          )}
        </div>
        <div>
          <dt>Arrive</dt>
          <dd className="num">{formatClock(r.arrival, arrivalTz)}</dd>
          {baseline ? (
            <dd className="delta num">{formatDelta(r.total_time_s - baseline.total_time_s, 'time')}</dd>
          ) : (
            <dd className="delta">{zoneAbbreviation(arrivalTz, new Date(r.arrival))}</dd>
          )}
        </div>
      </dl>
      {r.stop_time_s > 0 && (
        <p className="route-card__note">
          Total {formatDuration(r.total_time_s)} incl. {formatDuration(r.stop_time_s)} of required rest
        </p>
      )}
    </button>
  )
}

/** The route's risk along its length (where, not just how much), on the shared scale. */
function Ribbon({ route }: { route: RoutePlan }) {
  return (
    <div className="ribbon" role="img" aria-label={`Risk along route ${route.id}: ${riskSummary(route)}`}>
      {route.risk_segments.map((s) => (
        <span
          key={`${s.from_mi}-${s.level}`}
          style={{ flexGrow: Math.max(0.01, s.to_mi - s.from_mi), background: rgb(s.level) }}
          title={`${RISK_LABELS[s.level]}: miles ${s.from_mi.toFixed(0)}–${s.to_mi.toFixed(0)}`}
        />
      ))}
    </div>
  )
}
