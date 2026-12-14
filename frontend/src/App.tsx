import { lazy, Suspense, useEffect, useState } from 'react'

import { describeError } from './api/client'
import { useHeatmap } from './api/hooks'
import { ForecastPanel } from './features/forecast/ForecastPanel'
import { LayersControl } from './features/map/LayersControl'
import { CheckpointTable } from './features/results/CheckpointTable'
import { RecommendationBanner } from './features/results/RecommendationBanner'
import { RouteCards } from './features/results/RouteCards'
import { useTripSession } from './features/trip/useTripSession'
import { TripForm } from './features/trip-form/TripForm'
import { TripSummary } from './features/trip-form/TripSummary'
import { useUi } from './store/ui'

// The map stack (MapLibre + deck.gl) is the heaviest code; load it in parallel with the form.
const TripMap = lazy(() => import('./features/map/TripMap'))

/** Seconds since planning started, so a cold 5-10 s plan never looks frozen. */
function Elapsed() {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const t = window.setInterval(() => setSeconds((s) => s + 1), 1000)
    return () => window.clearInterval(t)
  }, [])
  return <span className="muted-inverse">{seconds} s</span>
}

export default function App() {
  const session = useTripSession()
  const { plan, isPending, stale } = session
  const heatmap = useHeatmap(plan?.plan_id, session.onPlanExpired)
  const selectedId = useUi((s) => s.selectedRouteId)
  const selected = plan?.routes.find((r) => r.id === selectedId)
  // Results stay visible (dimmed) while editing or re-planning, so nothing flashes or jumps.
  const outdated = stale || isPending
  // After planning, the form folds into a one-line summary so the decision fits on screen.
  // It reopens on Edit, and on its own when inputs change (map click, dragged pin).
  const [editing, setEditing] = useState(false)
  const [shownPlan, setShownPlan] = useState(plan)
  if (plan !== shownPlan) {
    setShownPlan(plan)
    setEditing(false)
  }
  const showForm = !plan || editing || stale || isPending

  return (
    <div className={`app${plan ? ' has-plan' : ''}`}>
      <aside className="sidebar">
        <header className="sidebar__header">
          <h1>Weather-Aware Truck Routing</h1>
          {!plan && (
            <p className="muted">
              Three route options, forecast weather at each checkpoint for the hour the truck gets there, and
              a recommendation based on risk, load and travel time.
            </p>
          )}
        </header>
        {session.notice && (
          <p className="notice" role="status">
            {session.notice}
          </p>
        )}
        {showForm ? (
          <TripForm
            busy={isPending}
            mode={plan ? 'update' : 'plan'}
            onSubmit={(...trip) => {
              setEditing(false)
              session.submit(...trip)
            }}
            onNewTrip={session.newTrip}
            onCollapse={plan?.complete && !stale ? () => setEditing(false) : undefined}
          />
        ) : (
          plan && <TripSummary plan={plan} onEdit={() => setEditing(true)} onNewTrip={session.newTrip} />
        )}
        {session.isError && (
          <div className="alert" role="alert">
            {describeError(session.error).map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        )}
        {plan && (
          <div className={`results${outdated ? ' is-outdated' : ''}`} aria-busy={isPending}>
            {stale && !isPending && (
              <p className="notice" role="status">
                These results are for your previous inputs. Click <strong>Update routes</strong> to refresh
                them.
              </p>
            )}
            <RecommendationBanner plan={plan} />
            <RouteCards plan={plan} />
            {selected && <CheckpointTable route={selected} />}
          </div>
        )}
        <footer className="sidebar__footer muted">
          Routing © openrouteservice.org / OpenStreetMap contributors · Weather: Open-Meteo.com
        </footer>
      </aside>
      <main className={`map-area${outdated ? ' is-outdated' : ''}`}>
        <div className="map-canvas">
          <Suspense fallback={<div className="map-placeholder">Loading map…</div>}>
            <TripMap plan={plan} heatmap={heatmap.data} />
          </Suspense>
        </div>
        {isPending && (
          <div className="map-busy" role="status">
            <span className="spinner" aria-hidden="true" /> Finding routes and sampling forecasts along each
            one… <Elapsed />
          </div>
        )}
        {plan && <LayersControl />}
        {plan && (
          <ForecastPanel
            plan={plan}
            heatmap={heatmap.data}
            loading={heatmap.isLoading}
            error={heatmap.isError ? (describeError(heatmap.error)[0] ?? null) : null}
          />
        )}
      </main>
    </div>
  )
}
