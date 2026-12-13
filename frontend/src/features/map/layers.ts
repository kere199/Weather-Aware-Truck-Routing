import { COORDINATE_SYSTEM, type Layer, type PickingInfo } from '@deck.gl/core'
import { PathStyleExtension, type PathStyleExtensionProps } from '@deck.gl/extensions'
import { BitmapLayer, PathLayer, ScatterplotLayer } from '@deck.gl/layers'

import type { Checkpoint, Heatmap, RoutePlan, Stop } from '../../api/types'
import { type FrameField, sampleField, toFrameField } from '../../lib/frames'
import {
  blurPremultiplied,
  type Colorize,
  type GridIndex,
  hatchUnknown,
  rasterBounds,
  rasterize,
} from '../../lib/raster'
import { type LonLat, sliceByMiles } from '../../lib/geo'
import { type HeatVariable, RISK_COLORS, RISK_LABELS, toRiskScale } from '../../lib/risk'
import { ROUTE_ALT_COLOR, ROUTE_ALT_HOVER_COLOR, ROUTE_OFFSETS } from '../../lib/routes'
import { formatInZone } from '../../lib/time'

type RGBA = [number, number, number, number]

const hexToRgba = (hex: string, alpha: number): RGBA => [
  Number.parseInt(hex.slice(1, 3), 16),
  Number.parseInt(hex.slice(3, 5), 16),
  Number.parseInt(hex.slice(5, 7), 16),
  alpha,
]

const offsetStyle = new PathStyleExtension({ offset: true })

// ---------- routes ----------

interface Segment {
  path: LonLat[]
  color: RGBA
}

/** Risk-colored slices of a route (computed once per plan, not per render). */
export function riskSegments(route: RoutePlan): Segment[] {
  return route.risk_segments.map((s) => ({
    path: sliceByMiles(route.geometry, route.vertex_mi, s.from_mi, s.to_mi),
    color: [...RISK_COLORS[s.level], 255] as RGBA,
  }))
}

/**
 * Alternatives are thin gray lines, offset sideways so routes sharing a road appear side by
 * side instead of hiding each other (hover darkens one). The selected route is drawn on top,
 * centered, in its risk colors: on the map, color means risk only.
 */
export function routeLayers(
  routes: RoutePlan[],
  selectedId: string,
  hoveredId: string | null,
  segments: Segment[],
  onSelect: (id: string) => void,
  onHover: (id: string | null) => void,
): Layer[] {
  const others = routes.filter((r) => r.id !== selectedId)
  const selected = routes.find((r) => r.id === selectedId)
  const width = (r: RoutePlan) => (r.id === hoveredId ? 5 : 3)
  return [
    new PathLayer<RoutePlan, PathStyleExtensionProps<RoutePlan>>({
      id: 'routes-other-casing',
      data: others,
      getPath: (r) => r.geometry,
      getColor: [255, 255, 255, 230],
      getWidth: (r) => width(r) + 3,
      getOffset: (r) => ((ROUTE_OFFSETS[r.id] ?? 0) * 4) / (width(r) + 3),
      widthUnits: 'pixels',
      capRounded: true,
      jointRounded: true,
      extensions: [offsetStyle],
      updateTriggers: { getWidth: hoveredId, getOffset: hoveredId },
    }),
    new PathLayer<RoutePlan, PathStyleExtensionProps<RoutePlan>>({
      id: 'routes-other',
      data: others,
      getPath: (r) => r.geometry,
      getColor: (r) => hexToRgba(r.id === hoveredId ? ROUTE_ALT_HOVER_COLOR : ROUTE_ALT_COLOR, 255),
      getWidth: width,
      getOffset: (r) => ((ROUTE_OFFSETS[r.id] ?? 0) * 4) / width(r),
      widthUnits: 'pixels',
      capRounded: true,
      jointRounded: true,
      pickable: true,
      extensions: [offsetStyle],
      updateTriggers: { getWidth: hoveredId, getOffset: hoveredId, getColor: hoveredId },
      onClick: (info: PickingInfo<RoutePlan>) => {
        if (info.object) onSelect(info.object.id)
      },
      onHover: (info: PickingInfo<RoutePlan>) => onHover(info.object?.id ?? null),
    }),
    new PathLayer<RoutePlan>({
      id: 'route-selected-casing',
      data: selected ? [selected] : [],
      getPath: (r) => r.geometry,
      getColor: [15, 23, 42, 235],
      getWidth: 10,
      widthUnits: 'pixels',
      capRounded: true,
      jointRounded: true,
    }),
    new PathLayer<Segment>({
      id: 'route-selected-risk',
      data: segments,
      getPath: (s) => s.path,
      getColor: (s) => s.color,
      getWidth: 6,
      widthUnits: 'pixels',
      capRounded: true,
      jointRounded: true,
    }),
  ]
}

// ---------- checkpoints & stops ----------

export function checkpointLayer(
  route: RoutePlan,
  focusedIndex: number | null,
  onPick: (c: Checkpoint) => void,
): Layer {
  return new ScatterplotLayer<Checkpoint>({
    id: 'checkpoints',
    data: route.checkpoints,
    getPosition: (c) => [c.lon, c.lat],
    getFillColor: (c) => [...RISK_COLORS[c.risk.level], 255] as RGBA,
    getLineColor: (c) => (c.index === focusedIndex ? [15, 23, 42, 255] : [255, 255, 255, 255]),
    getRadius: (c) => (c.index === focusedIndex ? 8 : 5),
    radiusUnits: 'pixels',
    lineWidthUnits: 'pixels',
    getLineWidth: (c) => (c.index === focusedIndex ? 3 : 1.5),
    stroked: true,
    pickable: true,
    updateTriggers: {
      getLineColor: focusedIndex,
      getRadius: focusedIndex,
      getLineWidth: focusedIndex,
    },
    onClick: (info: PickingInfo<Checkpoint>) => {
      if (info.object) onPick(info.object)
    },
  })
}

export function stopLayer(route: RoutePlan): Layer {
  return new ScatterplotLayer<Stop>({
    id: 'stops',
    data: route.stops,
    getPosition: (s) => [s.lon, s.lat],
    getFillColor: [15, 23, 42, 255],
    getLineColor: [255, 255, 255, 255],
    getRadius: 7,
    radiusUnits: 'pixels',
    stroked: true,
    lineWidthUnits: 'pixels',
    getLineWidth: 2,
    pickable: true,
  })
}

/** Plain-text tooltips (never HTML: provider strings must not reach innerHTML). */
export function tooltipFor(info: PickingInfo): { text: string } | null {
  if (!info.object || !info.layer) return null
  switch (info.layer.id) {
    case 'checkpoints': {
      const c = info.object as Checkpoint
      const w = c.weather
      const num = (v: number | null, d: number) => (v === null ? '—' : v.toFixed(d))
      const why =
        c.risk.load_rule_applied ?? (c.risk.drivers.length ? `driven by ${c.risk.drivers.join(' + ')}` : '')
      return {
        text: [
          `Mile ${c.mile.toFixed(0)} · ${formatInZone(c.eta, c.tz)}`,
          `${RISK_LABELS[c.risk.level]} risk${why ? ` (${why})` : ''}`,
          `Wind ${num(w.wind_mph, 0)} mph, gusts ${num(w.gust_mph, 0)} mph`,
          `Rain ${num(w.rain_in_hr, 2)} in/hr · Snow ${num(w.snow_in_hr, 2)} in/hr`,
        ].join('\n'),
      }
    }
    case 'stops': {
      const s = info.object as Stop
      const kind = s.kind === 'rest_10h' ? '10-hour rest' : '30-minute break'
      return {
        text: `${kind} at mile ${s.mile.toFixed(0)}\n${formatInZone(s.start, s.tz)} → ${formatInZone(s.end, s.tz)}`,
      }
    }
    case 'routes-other':
      return { text: `Route ${(info.object as RoutePlan).id}: click to select` }
    default:
      return null
  }
}

// ---------- truck trail ----------

const TRAIL_MI = 120

/** A fading trail over the last miles the truck has driven (transparent tail, bright head). */
export function trailLayer(route: RoutePlan, mile: number): Layer | null {
  const from = Math.max(0, mile - TRAIL_MI)
  if (mile - from < 0.5) return null
  const path = sliceByMiles(route.geometry, route.vertex_mi, from, mile)
  const colors = path.map((_, i) => [255, 255, 255, Math.round(235 * (i / (path.length - 1)) ** 1.5)] as RGBA)
  return new PathLayer<{ path: LonLat[]; colors: RGBA[] }>({
    id: 'truck-trail',
    data: [{ path, colors }],
    getPath: (d) => d.path,
    getColor: (d) => d.colors, // one color per vertex
    getWidth: 3,
    widthUnits: 'pixels',
    capRounded: true,
    jointRounded: true,
  })
}

/** Insert a layer just before the layer with `id` (keeps checkpoints and stops on top). */
export function insertBefore(layers: Layer[], id: string, layer: Layer | null): Layer[] {
  if (!layer) return layers
  const at = layers.findIndex((l) => l.id === id)
  return at < 0 ? [...layers, layer] : [...layers.slice(0, at), layer, ...layers.slice(at)]
}

// ---------- corridor forecast field ----------

/** Per-variable hourly frames on the shared 0..4 risk scale. Built once per (heatmap, variable). */
export function buildHeatField(h: Heatmap, variable: HeatVariable): FrameField {
  switch (variable) {
    case 'risk':
      return toFrameField(h.risk)
    case 'wind':
      return toFrameField(h.wind_mph, (v) => toRiskScale('wind', v))
    case 'rain':
      return toFrameField(h.rain_in_hr, (v) => toRiskScale('rain', v))
    case 'snow':
      return toFrameField(h.snow_in_hr, (v) => toRiskScale('snow', v))
  }
}

/** RGB plus opacity in 0..1. */
type ColorStop = [number, number, number, number]

/** Below Moderate the field stays clear until just before the threshold: 20 mph wind is Low and
 * must look Low. The short ramp only keeps the edge of a Moderate area smooth. */
const LOW_CLEAR_UNTIL = 0.9

/** Color stops at risk levels 0..4. */
const FIELD_STOPS: ColorStop[] = [
  [...RISK_COLORS.low, 0.06],
  [...RISK_COLORS.moderate, 0.5],
  [...RISK_COLORS.high, 0.58],
  [...RISK_COLORS.severe, 0.66],
  [...RISK_COLORS.no_travel, 0.75],
]

export const colorizeRisk: Colorize = (value, out, o, coverage) => {
  const s = Math.max(0, Math.min(4, value))
  const i = Math.min(3, Math.floor(s))
  const f = i === 0 ? Math.max(0, (s - LOW_CLEAR_UNTIL) / (1 - LOW_CLEAR_UNTIL)) : s - i
  const a = FIELD_STOPS[i]!
  const b = FIELD_STOPS[i + 1]!
  out[o] = a[0] + (b[0] - a[0]) * f
  out[o + 1] = a[1] + (b[1] - a[1]) * f
  out[o + 2] = a[2] + (b[2] - a[2]) * f
  out[o + 3] = (a[3] + (b[3] - a[3]) * f) * coverage * 255
}

const FIELD_PX_PER_CELL = 6
const FIELD_BLUR_PX = 4

/** The forecast field at a (fractional) hour, as a GPU-stretched raster image. */
export function fieldLayer(grid: GridIndex, field: FrameField, t: number): Layer | null {
  if (grid.rows === 0) return null
  const valueOf = (cell: number) => sampleField(field, t, cell)
  const img = rasterize(grid, valueOf, colorizeRisk, FIELD_PX_PER_CELL)
  blurPremultiplied(img, FIELD_BLUR_PX)
  hatchUnknown(img, grid, valueOf, FIELD_PX_PER_CELL)
  return new BitmapLayer({
    id: 'forecast-field',
    image: new ImageData(img.data as Uint8ClampedArray<ArrayBuffer>, img.width, img.height),
    bounds: rasterBounds(grid),
    // The image is laid out in lat/lon (equirectangular); deck reprojects it per pixel.
    _imageCoordinateSystem: COORDINATE_SYSTEM.LNGLAT,
    textureParameters: { minFilter: 'linear', magFilter: 'linear' },
    pickable: false,
  })
}
