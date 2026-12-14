import type { Map as MapLibreMap } from 'maplibre-gl'
import { useEffect, useMemo, useState } from 'react'
import { Marker, type MarkerDragEvent, Popup, useMap } from 'react-map-gl/maplibre'

import { api } from '../../api/client'
import type { Heatmap, Place, RoutePlan, TripPlan } from '../../api/types'
import { RISK_LABELS } from '../../lib/risk'
import { labelPosition, truckAt } from '../../lib/routes'
import { browserTimeZone } from '../../lib/time'
import { useDraft } from '../../store/draft'
import { useUi } from '../../store/ui'
import { PrecipitationRenderer } from './precipitation'
import { WindFlowRenderer } from './windFlow'

const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Address for a map point; falls back to raw coordinates if the lookup fails. */
async function placeAt(lat: number, lon: number): Promise<Place> {
  try {
    return await api.reversePlace(lat, lon)
  } catch {
    return {
      label: `${lat.toFixed(4)}, ${lon.toFixed(4)}`,
      lat,
      lon,
      kind: 'coordinates',
      tz: browserTimeZone,
    }
  }
}

// ---------- animated weather (rain, snow, wind) ----------

interface CanvasRenderer {
  start(): void
  stop(): void
}
type RendererFactory = (
  map: MapLibreMap,
  canvas: HTMLCanvasElement,
  heatmap: Heatmap,
  getHour: () => number,
) => CanvasRenderer

/** Mounts a canvas over the map and runs one animated renderer on it while enabled. */
function CanvasEffect({
  heatmap,
  enabled,
  create,
}: {
  heatmap: Heatmap | undefined
  enabled: boolean
  create: RendererFactory
}) {
  const { current: mapRef } = useMap()
  useEffect(() => {
    const map = mapRef?.getMap()
    if (!map || !heatmap || !enabled || prefersReducedMotion()) return
    const canvas = document.createElement('canvas')
    canvas.className = 'weather-fx'
    canvas.setAttribute('aria-hidden', 'true')
    map.getContainer().appendChild(canvas)
    const renderer = create(map, canvas, heatmap, () => useUi.getState().hour)
    renderer.start()
    return () => {
      renderer.stop()
      canvas.remove()
    }
  }, [mapRef, heatmap, enabled, create])
  return null
}

const createPrecipitation: RendererFactory = (map, canvas, heatmap, getHour) =>
  new PrecipitationRenderer(map, canvas, heatmap, getHour)
const createWindFlow: RendererFactory = (map, canvas, heatmap, getHour) =>
  new WindFlowRenderer(map, canvas, heatmap, getHour)

export function WeatherEffects({ heatmap }: { heatmap: Heatmap | undefined }) {
  const precipitation = useUi((s) => s.precipitationEnabled)
  const wind = useUi((s) => s.windFlowEnabled)
  return (
    <>
      <CanvasEffect heatmap={heatmap} enabled={wind} create={createWindFlow} />
      <CanvasEffect heatmap={heatmap} enabled={precipitation} create={createPrecipitation} />
    </>
  )
}

// ---------- origin / destination ----------

export function DraftPins() {
  const origin = useDraft((s) => s.origin)
  const destination = useDraft((s) => s.destination)
  const setOrigin = useDraft((s) => s.setOrigin)
  const setDestination = useDraft((s) => s.setDestination)
  const move = (set: (p: Place) => void) => async (e: MarkerDragEvent) => {
    set(await placeAt(e.lngLat.lat, e.lngLat.lng))
  }
  return (
    <>
      {origin && (
        <Marker
          longitude={origin.lon}
          latitude={origin.lat}
          anchor="center"
          draggable
          onDragEnd={move(setOrigin)}
        >
          <div className="pin pin--origin" title={`Origin: ${origin.label} (drag to move)`}>
            <span>●</span>
          </div>
        </Marker>
      )}
      {destination && (
        <Marker
          longitude={destination.lon}
          latitude={destination.lat}
          anchor="center"
          draggable
          onDragEnd={move(setDestination)}
        >
          <div className="pin pin--dest" title={`Destination: ${destination.label} (drag to move)`}>
            <span>⚑</span>
          </div>
        </Marker>
      )}
    </>
  )
}

export interface PickPoint {
  lat: number
  lon: number
}

/** Popup shown where the user clicked empty map: set that point as origin or destination. */
export function PickPopup({ point, onClose }: { point: PickPoint; onClose: () => void }) {
  const setOrigin = useDraft((s) => s.setOrigin)
  const setDestination = useDraft((s) => s.setDestination)
  const [busy, setBusy] = useState(false)
  const choose = (set: (p: Place) => void) => async () => {
    setBusy(true)
    set(await placeAt(point.lat, point.lon))
    onClose()
  }
  return (
    <Popup
      longitude={point.lon}
      latitude={point.lat}
      anchor="bottom"
      offset={8}
      onClose={onClose}
      closeOnClick={false}
    >
      <div className="pick">
        <p className="muted">
          {point.lat.toFixed(4)}, {point.lon.toFixed(4)}
        </p>
        <button type="button" className="btn-small" disabled={busy} onClick={choose(setOrigin)}>
          Set as origin
        </button>
        <button type="button" className="btn-small" disabled={busy} onClick={choose(setDestination)}>
          Set as destination
        </button>
        {busy && <p className="muted">Looking up address…</p>}
      </div>
    </Popup>
  )
}

// ---------- route identity ----------

export function RouteLabels({ routes }: { routes: RoutePlan[] }) {
  const selectRoute = useUi((s) => s.selectRoute)
  const hoverRoute = useUi((s) => s.hoverRoute)
  const selectedId = useUi((s) => s.selectedRouteId)
  const positions = useMemo(
    () =>
      routes.map((r) => ({
        id: r.id,
        at: labelPosition(
          r,
          routes.filter((o) => o.id !== r.id),
        ),
      })),
    [routes],
  )
  return (
    <>
      {positions.map(({ id, at }) => (
        <Marker key={id} longitude={at[0]} latitude={at[1]} anchor="center">
          <button
            type="button"
            className={`route-tag${id === selectedId ? ' is-selected' : ''}`}
            onClick={() => selectRoute(id)}
            onMouseEnter={() => hoverRoute(id)}
            onMouseLeave={() => hoverRoute(null)}
            aria-label={`Select route ${id}`}
          >
            {id}
          </button>
        </Marker>
      ))}
    </>
  )
}

// ---------- danger & truck ----------

const MAX_PULSES = 40

/** Gently pulsing rings on Severe / No-Travel checkpoints of the selected route. */
export function DangerPulses({ route }: { route: RoutePlan }) {
  const danger = route.checkpoints
    .filter((c) => c.risk.level === 'severe' || c.risk.level === 'no_travel')
    .slice(0, MAX_PULSES)
  return (
    <>
      {danger.map((c) => (
        <Marker
          key={c.index}
          longitude={c.lon}
          latitude={c.lat}
          anchor="center"
          style={{ pointerEvents: 'none' }}
        >
          <span
            className={`pulse pulse--${c.risk.level}`}
            title={`${RISK_LABELS[c.risk.level]} at mile ${c.mile}`}
          />
        </Marker>
      ))}
    </>
  )
}

const TRUCK_LABEL = {
  not_departed: 'not departed yet',
  driving: 'driving',
  stopped: 'at a mandatory rest stop',
  arrived: 'arrived',
} as const

const ARROW = { d: 'M14 6.5 20 20l-6-3.4L8 20z' }
const TRUCK_ICON = {
  not_departed: ARROW,
  driving: ARROW,
  stopped: { d: 'M11 9.5v9M17 9.5v9', strokeWidth: 2.6, strokeLinecap: 'round' },
  arrived: { d: 'm8.8 14.4 3.6 3.6 7-7.6', strokeWidth: 2.6, strokeLinecap: 'round', fill: 'none' },
} as const

/**
 * The truck at the forecast playhead, gliding along the road between hourly frames. While
 * driving it is an arrow rotated to the road's heading; at a rest stop it shows a pause sign,
 * and at the destination a check mark.
 */
export function Truck({ plan, route }: { plan: TripPlan; route: RoutePlan }) {
  const hour = useUi((s) => s.hour)
  const truck = truckAt(route, hour)
  if (!truck) return null
  // Parked at either end it stands on the pin itself, which can be a little way off the road.
  const { origin, destination } = plan.inputs
  const pin = truck.status === 'arrived' ? destination : truck.mile === 0 ? origin : null
  const [lon, lat] = pin ? [pin.lon, pin.lat] : truck.position
  const heading = truck.status === 'driving' || truck.status === 'not_departed'
  return (
    <Marker
      longitude={lon}
      latitude={lat}
      anchor="center"
      rotation={heading ? truck.heading : 0}
      rotationAlignment="map"
      style={{ pointerEvents: 'none' }}
    >
      <div
        className={`truck truck--${truck.status}`}
        role="img"
        aria-label={`Truck ${TRUCK_LABEL[truck.status]}`}
      >
        <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
          <circle cx="14" cy="14" r="12" />
          <path {...TRUCK_ICON[truck.status]} />
        </svg>
      </div>
    </Marker>
  )
}
