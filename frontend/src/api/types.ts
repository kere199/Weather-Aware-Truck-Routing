/** Mirrors backend/api/presenters.py. All times are ISO-8601 UTC strings. */

export const RISK_LEVELS = ['low', 'moderate', 'high', 'severe', 'no_travel'] as const
export type KnownRiskLevel = (typeof RISK_LEVELS)[number]
export type RiskLevel = KnownRiskLevel | 'unknown'

export interface PlaceInput {
  label: string
  lat: number
  lon: number
}

/** A place as the UI knows it: what the user picked, plus its IANA timezone. */
export interface Place extends PlaceInput {
  kind: string
  tz: string
}

export interface PlannedPlace extends PlaceInput {
  tz: string
}

export interface TripPlanRequest {
  origin: PlaceInput
  destination: PlaceInput
  departure_time: string
  load_weight_lb: number
  checkpoint_interval_mi: 10 | 25 | 50
  hos_enabled: boolean
}

export interface CheckpointWeather {
  wind_mph: number | null
  gust_mph: number | null
  rain_in_hr: number | null
  snow_in_hr: number | null
  wind_dir_deg: number | null
  wind_valid_at: string | null
  precip_valid_at: string | null
}

export interface CheckpointRisk {
  level: RiskLevel
  wind: RiskLevel
  rain: RiskLevel
  snow: RiskLevel
  drivers: Array<'wind' | 'rain' | 'snow'>
  load_rule_applied: string | null
  unknown_reason: 'missing_data' | 'beyond_forecast_horizon' | null
}

export interface Checkpoint {
  index: number
  mile: number
  lat: number
  lon: number
  eta: string
  tz: string
  segment_mi: [number, number]
  weather: CheckpointWeather
  risk: CheckpointRisk
}

export interface RiskSegment {
  from_mi: number
  to_mi: number
  level: RiskLevel
}

export interface Stop {
  kind: 'break_30m' | 'rest_10h'
  mile: number
  lat: number
  lon: number
  tz: string
  start: string
  end: string
}

export type TruckStatus = 'not_departed' | 'driving' | 'stopped' | 'arrived'

/** Where the truck is at each whole hour and whenever it departs, stops, drives on or arrives. */
export interface TruckFrame {
  hour: number // after frame_start; fractional for events between hours
  lat: number
  lon: number
  mile: number
  status: TruckStatus
}

export interface RoutePlan {
  id: string
  label: string
  generated: boolean
  geometry: Array<[number, number]> // [lon, lat]
  vertex_mi: number[]
  distance_mi: number
  drive_time_s: number
  stop_time_s: number
  total_time_s: number
  departure: string
  arrival: string
  miles_by_level: Record<RiskLevel, number>
  avg_risk: number | null
  max_level: RiskLevel
  risk_segments: RiskSegment[]
  checkpoints: Checkpoint[]
  stops: Stop[]
  frames: TruckFrame[]
}

export interface Recommendation {
  route_id: string
  /** unverified: too much of even the best route has no forecast to call it safe. */
  status: 'ok' | 'no_safe_route' | 'unverified'
  /** Decision first: "Take Route A." */
  headline: string
  /** Why, and what it costs vs the route a dispatcher would question. */
  summary: string
  ranking: string[]
  /** Pairwise comparisons, shown on demand. */
  reasons: string[]
}

export interface TripPlan {
  plan_id: string
  generated_at: string
  inputs: Omit<TripPlanRequest, 'origin' | 'destination'> & {
    origin: PlannedPlace
    destination: PlannedPlace
  }
  recommendation: Recommendation
  frame_start: string
  /** The slider runs 0..timeline_hours: 48, or longer so the latest arrival is included. */
  timeline_hours: number
  routes: RoutePlan[]
  /** False when a provider failure left gaps; planning again later may fill them. */
  complete: boolean
  warnings: string[]
}

export interface Heatmap {
  frame_start: string
  times: string[]
  spacing_deg: number
  /** False when some cells could not be fetched yet (asked for again automatically). */
  complete: boolean
  cells: { lat: number[]; lon: number[] }
  risk: number[][] // [hour][cell]; 0..4, -1 = unknown
  wind_mph: Array<Array<number | null>>
  rain_in_hr: Array<Array<number | null>>
  snow_in_hr: Array<Array<number | null>>
  wind_dir_deg: Array<Array<number | null>> // direction the wind blows FROM, degrees
}
