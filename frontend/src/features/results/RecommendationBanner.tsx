import type { TripPlan } from '../../api/types'

const TONES = {
  ok: { className: 'banner--ok', eyebrow: 'Recommended' },
  unverified: { className: 'banner--warn', eyebrow: 'Best guess' },
  no_safe_route: { className: 'banner--danger', eyebrow: 'No safe route' },
} as const

/** Decision first ("Take Route A."), one sentence of why, comparisons on demand. */
export function RecommendationBanner({ plan }: { plan: TripPlan }) {
  const { recommendation: rec } = plan
  const tone = TONES[rec.status]
  return (
    <section className={`banner ${tone.className}`} aria-live="polite">
      <p className="banner__eyebrow">
        <span className={`badge-route${rec.status === 'ok' ? ' is-selected' : ''}`}>{rec.route_id}</span>
        {tone.eyebrow}
      </p>
      <h2 className="banner__lead">{rec.headline}</h2>
      <p className="banner__why">{rec.summary}</p>
      {plan.warnings.length > 0 && (
        <ul className="banner__warnings">
          {plan.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      <details className="banner__how">
        <summary>How routes are ranked</summary>
        <p>
          Fewest No-Travel miles, then fewest Severe miles, then fewest High miles, then lowest average risk,
          then shortest total time (including rest stops). Routes with too little forecast data rank below
          routes with enough.
        </p>
        <ul>
          {rec.reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      </details>
    </section>
  )
}
