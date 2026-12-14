import 'maplibre-gl/dist/maplibre-gl.css'

import type { Layer } from '@deck.gl/core'
import { MapboxOverlay, type MapboxOverlayProps } from '@deck.gl/mapbox'
import { setWorkerUrl } from 'maplibre-gl'
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Map, {
  AttributionControl,
  type MapLayerMouseEvent,
  type MapRef,
  NavigationControl,
  Popup,
  useControl,
} from 'react-map-gl/maplibre'

import type { Checkpoint, Heatmap, RoutePlan, TripPlan } from '../../api/types'
import { formatNumber } from '../../lib/format'
import { boundsOf } from '../../lib/geo'
import { buildGridIndex } from '../../lib/raster'
import { RISK_LABELS } from '../../lib/risk'
import { describeDrivers, truckAt } from '../../lib/routes'
import { formatInZone } from '../../lib/time'
import { useUi } from '../../store/ui'
import { RiskBadge } from '../results/RiskBadge'
import {
  buildHeatField,
  checkpointLayer,
  fieldLayer,
  insertBefore,
  trailLayer,
  riskSegments,
  routeLayers,
  stopLayer,
  tooltipFor,
} from './layers'
import {
  DangerPulses,
  DraftPins,
  PickPopup,
  type PickPoint,
  RouteLabels,
  Truck,
  WeatherEffects,
} from './overlays'

// MapLibre resolves its worker relative to its own module, which bundling breaks; point it at
// the worker file Vite emits (same origin, so the CSP's `worker-src 'self'` allows it).
setWorkerUrl(maplibreWorkerUrl)

const MAP_STYLE = 'https://tiles.openfreemap.org/styles/positron'
const INITIAL_VIEW = { longitude: -98.5, latitude: 39.5, zoom: 3.6 }
/** Leave room for the floating forecast panel on desktop; on phones it sits below the map. */
const fitPadding = () =>
  window.matchMedia('(max-width: 900px)').matches
    ? { top: 40, bottom: 40, left: 30, right: 30 }
    : { top: 60, bottom: 190, left: 60, right: 60 }

/** deck.gl draws in its own canvas over the map (overlaid mode). Interleaved mode relies on
 * MapLibre internals (`map.transform`) that MapLibre v6 no longer exposes. */
function DeckOverlay({
  overlayRef,
  ...props
}: MapboxOverlayProps & { overlayRef: RefObject<MapboxOverlay | null> }) {
  const overlay = useControl<MapboxOverlay>(() => new MapboxOverlay({ ...props, interleaved: false }))
  overlay.setProps(props)
  useEffect(() => {
    overlayRef.current = overlay
  }, [overlay, overlayRef])
  return null
}

/**
 * Owns the deck.gl overlay and is the only part of the map that follows the forecast
 * playhead, so animating the forecast re-renders this component alone.
 */
function ForecastDeck({
  overlayRef,
  heatmap,
  staticLayers,
  selected,
}: {
  overlayRef: RefObject<MapboxOverlay | null>
  heatmap: Heatmap | undefined
  staticLayers: Layer[]
  selected: RoutePlan | undefined
}) {
  const hour = useUi((s) => s.hour)
  const variable = useUi((s) => s.variable)
  const visible = useUi((s) => s.heatmapVisible)
  const grid = useMemo(
    () => (heatmap ? buildGridIndex(heatmap.cells.lat, heatmap.cells.lon, heatmap.spacing_deg) : null),
    [heatmap],
  )
  const field = useMemo(() => (heatmap ? buildHeatField(heatmap, variable) : null), [heatmap, variable])
  const forecast = useMemo(
    () => (grid && field && visible ? fieldLayer(grid, field, hour) : null),
    [grid, field, visible, hour],
  )
  const truckMile = selected ? (truckAt(selected, hour)?.mile ?? 0) : 0
  const trail = useMemo(() => (selected ? trailLayer(selected, truckMile) : null), [selected, truckMile])
  const layers = useMemo(() => {
    const withTrail = insertBefore(staticLayers, 'stops', trail)
    return forecast ? [forecast, ...withTrail] : withTrail
  }, [forecast, staticLayers, trail])
  return <DeckOverlay overlayRef={overlayRef} layers={layers} getTooltip={tooltipFor} />
}

interface Props {
  plan: TripPlan | undefined
  heatmap: Heatmap | undefined
}

export default function TripMap({ plan, heatmap }: Props) {
  // State, not a ref: the map can become ready after the plan (a refresh or a shared link), and
  // the effects below must run again when it does.
  const [map, setMap] = useState<MapRef | null>(null)
  const overlayRef = useRef<MapboxOverlay | null>(null)
  const [pick, setPick] = useState<PickPoint | null>(null)
  const selectedId = useUi((s) => s.selectedRouteId)
  const hoveredId = useUi((s) => s.hoveredRouteId)
  const selectRoute = useUi((s) => s.selectRoute)
  const hoverRoute = useUi((s) => s.hoverRoute)
  const focus = useUi((s) => s.focus)
  const focusCheckpoint = useUi((s) => s.focusCheckpoint)
  const heatmapVisible = useUi((s) => s.heatmapVisible)

  const selected = plan?.routes.find((r) => r.id === selectedId) ?? plan?.routes[0]

  // Fit the whole trip whenever a new plan arrives.
  useEffect(() => {
    if (!plan || !map) return
    const [sw, ne] = boundsOf(plan.routes.map((r) => r.geometry))
    map.fitBounds([sw, ne], { padding: fitPadding(), duration: 900 })
  }, [plan, map])

  const focused: Checkpoint | undefined =
    focus && selected && focus.routeId === selected.id
      ? selected.checkpoints.find((c) => c.index === focus.checkpointIndex)
      : undefined

  useEffect(() => {
    if (focused && map) {
      map.flyTo({
        center: [focused.lon, focused.lat],
        zoom: Math.max(map.getZoom(), 7),
        duration: 700,
      })
    }
  }, [focused, map])

  // ---- static layers: rebuilt only when the plan, selection or hover changes ----
  const segments = useMemo(() => (selected ? riskSegments(selected) : []), [selected])
  const onPickCheckpoint = useCallback(
    (c: Checkpoint) => selected && focusCheckpoint({ routeId: selected.id, checkpointIndex: c.index }),
    [selected, focusCheckpoint],
  )
  const staticLayers = useMemo(() => {
    if (!plan || !selected) return []
    return [
      ...routeLayers(plan.routes, selected.id, hoveredId, segments, selectRoute, hoverRoute),
      stopLayer(selected),
      checkpointLayer(selected, focused?.index ?? null, onPickCheckpoint),
    ]
  }, [plan, selected, hoveredId, segments, selectRoute, hoverRoute, focused, onPickCheckpoint])

  const onMapClick = useCallback((e: MapLayerMouseEvent) => {
    // Clicks on routes/checkpoints are handled by their layers; empty map opens the picker.
    if (overlayRef.current?.pickObject({ x: e.point.x, y: e.point.y, radius: 6 })) return
    setPick({ lat: e.lngLat.lat, lon: e.lngLat.lng })
  }, [])

  return (
    <Map
      ref={setMap}
      initialViewState={INITIAL_VIEW}
      mapStyle={MAP_STYLE}
      style={{ width: '100%', height: '100%' }}
      onClick={onMapClick}
      dragRotate={false}
      touchPitch={false}
      cursor="crosshair"
      attributionControl={false}
    >
      <AttributionControl compact position="bottom-right" />
      <NavigationControl position="top-right" showCompass={false} />
      <ForecastDeck
        overlayRef={overlayRef}
        heatmap={heatmap}
        staticLayers={staticLayers}
        selected={selected}
      />
      <WeatherEffects heatmap={heatmapVisible ? heatmap : undefined} />
      <DraftPins />
      {plan && <RouteLabels routes={plan.routes} />}
      {selected && <DangerPulses route={selected} />}
      {plan && selected && <Truck plan={plan} route={selected} />}
      {pick && <PickPopup point={pick} onClose={() => setPick(null)} />}

      {focused && (
        <Popup
          longitude={focused.lon}
          latitude={focused.lat}
          anchor="bottom"
          offset={14}
          closeOnClick={false}
          onClose={() => focusCheckpoint(null)}
          maxWidth="290px"
        >
          <div className="popup">
            <div className="popup__head">
              <strong>Mile {focused.mile.toFixed(0)}</strong>
              <RiskBadge level={focused.risk.level} />
            </div>
            <div>ETA {formatInZone(focused.eta, focused.tz)}</div>
            <dl>
              <dt>Wind</dt>
              <dd>
                {formatNumber(focused.weather.wind_mph, 0, 'mph')}{' '}
                <span className="muted">(gusts {formatNumber(focused.weather.gust_mph, 0, 'mph')})</span> ·{' '}
                {RISK_LABELS[focused.risk.wind]}
              </dd>
              <dt>Rain</dt>
              <dd>
                {formatNumber(focused.weather.rain_in_hr, 2, 'in/hr')} · {RISK_LABELS[focused.risk.rain]}
              </dd>
              <dt>Snow</dt>
              <dd>
                {formatNumber(focused.weather.snow_in_hr, 2, 'in/hr')} · {RISK_LABELS[focused.risk.snow]}
              </dd>
            </dl>
            <p className="popup__why">{describeDrivers(focused)}</p>
          </div>
        </Popup>
      )}
    </Map>
  )
}
