import { useEffect, useId, useRef, useState } from 'react'

import { HEAT_VARIABLES, type HeatVariable, KNOWN_LEVELS, RISK_LABELS, rgb } from '../../lib/risk'
import { useUi } from '../../store/ui'

/** One "Layers" popover for everything that changes how the map is drawn, plus the legend. */
export function LayersControl() {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const panelId = useId()
  const variable = useUi((s) => s.variable)
  const setVariable = useUi((s) => s.setVariable)
  const heatmap = useUi((s) => s.heatmapVisible)
  const setHeatmap = useUi((s) => s.setHeatmapVisible)
  const precip = useUi((s) => s.precipitationEnabled)
  const setPrecip = useUi((s) => s.setPrecipitationEnabled)
  const wind = useUi((s) => s.windFlowEnabled)
  const setWind = useUi((s) => s.setWindFlowEnabled)

  useEffect(() => {
    if (!open) return
    const onPointer = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const cfg = HEAT_VARIABLES[variable]
  return (
    <div className="layers" ref={root}>
      <button
        type="button"
        className="layers__button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          aria-hidden="true"
        >
          <path d="M8 2 1.5 5.5 8 9l6.5-3.5zM1.5 9 8 12.5 14.5 9" />
        </svg>
        Layers · {cfg.label}
      </button>
      {open && (
        <div id={panelId} className="layers__panel" role="dialog" aria-label="Map layers">
          <fieldset>
            <legend>Shade the corridor by</legend>
            {(Object.keys(HEAT_VARIABLES) as HeatVariable[]).map((v) => (
              <label key={v} className="layers__option">
                <input
                  type="radio"
                  name="heat-variable"
                  checked={variable === v}
                  onChange={() => setVariable(v)}
                />
                {HEAT_VARIABLES[v].label}
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend>Show</legend>
            <label className="layers__option">
              <input type="checkbox" checked={heatmap} onChange={(e) => setHeatmap(e.target.checked)} />
              Corridor forecast
            </label>
            <label className="layers__option">
              <input type="checkbox" checked={precip} onChange={(e) => setPrecip(e.target.checked)} />
              Rain &amp; snow animation
            </label>
            <label className="layers__option">
              <input type="checkbox" checked={wind} onChange={(e) => setWind(e.target.checked)} />
              Wind flow
            </label>
          </fieldset>
          <div className="legend" aria-label="Legend">
            {KNOWN_LEVELS.map((level, i) => (
              <span key={level} className="legend__item">
                <span
                  className={`legend__swatch${level === 'low' ? ' legend__swatch--clear' : ''}`}
                  style={{ background: rgb(level) }}
                />
                {RISK_LABELS[level]}
                {variable !== 'risk' && (
                  <span className="muted num">
                    {' '}
                    {i === 0 ? `<${cfg.breaks[1]}` : i === 4 ? `≥${cfg.breaks[4]}` : `${cfg.breaks[i]}+`}
                  </span>
                )}
              </span>
            ))}
            <span className="legend__item">
              <span className="legend__swatch legend__swatch--unknown" />
              No forecast
            </span>
          </div>
          <p className="layers__note">
            Shading shows the weather around all routes at the time on the timeline; Low is left clear. Dots
            on the route show the weather when the truck gets there.
            {variable !== 'risk' && ` Values in ${cfg.unit}; load rules apply only to Overall risk.`}
          </p>
        </div>
      )}
    </div>
  )
}
