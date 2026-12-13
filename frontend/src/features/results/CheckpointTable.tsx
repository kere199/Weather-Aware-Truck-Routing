import type { RoutePlan } from '../../api/types'
import { formatNumber } from '../../lib/format'
import { describeDrivers } from '../../lib/routes'
import { formatInZone } from '../../lib/time'
import { useUi } from '../../store/ui'
import { RiskBadge } from './RiskBadge'

export function CheckpointTable({ route }: { route: RoutePlan }) {
  const focus = useUi((s) => s.focus)
  const focusCheckpoint = useUi((s) => s.focusCheckpoint)
  return (
    <details className="checkpoints" open>
      <summary>
        Route {route.id} checkpoints <span className="muted">({route.checkpoints.length}, local times)</span>
      </summary>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Mile</th>
              <th scope="col">ETA</th>
              <th scope="col">
                Wind <small>mph</small>
              </th>
              <th scope="col">
                Rain <small>in/h</small>
              </th>
              <th scope="col">
                Snow <small>in/h</small>
              </th>
              <th scope="col">Risk</th>
            </tr>
          </thead>
          <tbody>
            {route.checkpoints.map((c) => {
              const active = focus?.routeId === route.id && focus.checkpointIndex === c.index
              return (
                <tr
                  key={c.index}
                  className={active ? 'is-active' : undefined}
                  tabIndex={0}
                  onClick={() => focusCheckpoint({ routeId: route.id, checkpointIndex: c.index })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      focusCheckpoint({ routeId: route.id, checkpointIndex: c.index })
                    }
                  }}
                  title={describeDrivers(c)}
                >
                  <td>{c.mile.toFixed(0)}</td>
                  <td>{formatInZone(c.eta, c.tz)}</td>
                  <td>{formatNumber(c.weather.wind_mph, 0)}</td>
                  <td>{formatNumber(c.weather.rain_in_hr, 2)}</td>
                  <td>{formatNumber(c.weather.snow_in_hr, 2)}</td>
                  <td>
                    <RiskBadge level={c.risk.level} />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </details>
  )
}
