import type { Map as MapLibreMap } from 'maplibre-gl'

import type { Heatmap } from '../../api/types'
import { buildGridIndex, type GridIndex } from '../../lib/raster'
import { sampleVector, type VectorField, windField } from '../../lib/wind'

const MAX_PARTICLES = 900
const DENSITY_PER_10K_PX = 2.2
const PX_PER_SEC_PER_MPH = 1.6 // 30 mph wind -> 48 px/s on screen, at any zoom
const LIFE_S: [number, number] = [1.6, 3.2]
const RESAMPLE_MS = 500 // how often visible cells / target count are recomputed

/** Streak color per wind band (risk table thresholds); calm wind stays a faint neutral gray. */
const BANDS: Array<{ minMph: number; rgb: string; alpha: number }> = [
  { minMph: 0, rgb: '71, 85, 105', alpha: 0.32 },
  { minMph: 25, rgb: '202, 138, 4', alpha: 0.75 },
  { minMph: 35, rgb: '234, 88, 12', alpha: 0.85 },
  { minMph: 45, rgb: '220, 38, 38', alpha: 0.9 },
  { minMph: 55, rgb: '106, 27, 154', alpha: 0.95 },
]
const ALPHA_BUCKETS = 3

const bandOf = (mph: number) => {
  let b = 0
  for (let i = 1; i < BANDS.length; i++) if (mph >= BANDS[i]!.minMph) b = i
  return b
}

/**
 * Animated wind flow over the forecast corridor: short-lived particles advected by the
 * interpolated wind field, drawn as streaks (length = speed, color = wind risk band).
 * Positions are geographic, so the flow stays on the ground while the map pans and zooms.
 */
export class WindFlowRenderer {
  private readonly map: MapLibreMap
  private readonly canvas: HTMLCanvasElement
  private readonly heatmap: Heatmap
  private readonly getHour: () => number
  private readonly ctx: CanvasRenderingContext2D
  private readonly grid: GridIndex
  private raf = 0
  private last = 0
  private lastResample = -Infinity
  private visibleCells: number[] = []
  private target = 0
  private count = 0
  private field: VectorField | null = null
  private fieldHour = Number.NaN
  private readonly lon = new Float64Array(MAX_PARTICLES)
  private readonly lat = new Float64Array(MAX_PARTICLES)
  private readonly age = new Float32Array(MAX_PARTICLES)
  private readonly life = new Float32Array(MAX_PARTICLES)

  constructor(map: MapLibreMap, canvas: HTMLCanvasElement, heatmap: Heatmap, getHour: () => number) {
    this.map = map
    this.canvas = canvas
    this.heatmap = heatmap
    this.getHour = getHour
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('2D canvas unavailable')
    this.ctx = ctx
    this.grid = buildGridIndex(heatmap.cells.lat, heatmap.cells.lon, heatmap.spacing_deg)
  }

  start(): void {
    this.last = performance.now()
    this.raf = requestAnimationFrame(this.frame)
  }

  stop(): void {
    cancelAnimationFrame(this.raf)
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
  }

  private readonly frame = (now: number) => {
    this.raf = requestAnimationFrame(this.frame)
    // The first rAF timestamp can precede the start time; never step backwards. The upper
    // clamp avoids a jump after the tab was hidden.
    const dt = Math.max(0, Math.min(0.05, (now - this.last) / 1000))
    this.last = now
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const width = this.canvas.clientWidth
    const height = this.canvas.clientHeight
    if (this.canvas.width !== Math.round(width * dpr) || this.canvas.height !== Math.round(height * dpr)) {
      this.canvas.width = Math.round(width * dpr)
      this.canvas.height = Math.round(height * dpr)
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    this.ctx.clearRect(0, 0, width, height)

    const hour = this.getHour()
    if (!this.field || Math.abs(hour - this.fieldHour) > 0.01) {
      this.field = windField(this.heatmap.wind_mph, this.heatmap.wind_dir_deg, hour)
      this.fieldHour = hour
    }
    if (now - this.lastResample > RESAMPLE_MS) {
      this.resample(width, height)
      this.lastResample = now
    }
    if (this.visibleCells.length === 0) return
    while (this.count < this.target) this.spawn(this.count++, true)
    if (this.count > this.target) this.count = this.target

    this.stepAndDraw(dt, width, height)
  }

  /** Cells inside the viewport, and how many particles they warrant at this zoom. */
  private resample(width: number, height: number): void {
    const { lat, lon } = this.heatmap.cells
    const s = this.heatmap.spacing_deg
    const visible: number[] = []
    for (let i = 0; i < lat.length; i++) {
      if (Number.isNaN(this.field!.u[i]!)) continue
      const p = this.map.project([lon[i]!, lat[i]!])
      if (p.x > -50 && p.y > -50 && p.x < width + 50 && p.y < height + 50) visible.push(i)
    }
    this.visibleCells = visible
    const c = this.map.getCenter()
    const a = this.map.project([c.lng, c.lat])
    const b = this.map.project([c.lng + s, c.lat])
    const cellPx = Math.abs(b.x - a.x)
    this.target = Math.min(
      MAX_PARTICLES,
      Math.round(visible.length * ((cellPx * cellPx) / 10_000) * DENSITY_PER_10K_PX),
    )
  }

  private spawn(i: number, randomAge: boolean): void {
    const cell = this.visibleCells[Math.floor(Math.random() * this.visibleCells.length)]!
    const s = this.heatmap.spacing_deg
    this.lon[i] = this.heatmap.cells.lon[cell]! + (Math.random() - 0.5) * s
    this.lat[i] = this.heatmap.cells.lat[cell]! + (Math.random() - 0.5) * s
    this.life[i] = LIFE_S[0] + Math.random() * (LIFE_S[1] - LIFE_S[0])
    this.age[i] = randomAge ? Math.random() * this.life[i]! : 0 // stagger the first batch
  }

  private stepAndDraw(dt: number, width: number, height: number): void {
    // Degrees per screen pixel at the current zoom (MapLibre uses 512 px tiles).
    const degPerPx = 360 / (512 * 2 ** this.map.getZoom())
    const paths: Path2D[][] = BANDS.map(() => Array.from({ length: ALPHA_BUCKETS }, () => new Path2D()))
    for (let i = 0; i < this.count; i++) {
      this.age[i]! += dt
      const vec = sampleVector(this.grid, this.field!, this.lon[i]!, this.lat[i]!)
      if (this.age[i]! > this.life[i]! || !vec) {
        this.spawn(i, false)
        continue
      }
      const [u, v] = vec
      const cosLat = Math.cos((this.lat[i]! * Math.PI) / 180)
      this.lon[i]! += u * PX_PER_SEC_PER_MPH * dt * degPerPx
      this.lat[i]! += v * PX_PER_SEC_PER_MPH * dt * degPerPx * cosLat
      const p = this.map.project([this.lon[i]!, this.lat[i]!])
      if (p.x < -30 || p.y < -30 || p.x > width + 30 || p.y > height + 30) {
        this.spawn(i, false)
        continue
      }
      const mph = Math.hypot(u, v)
      if (mph < 1) continue
      const len = Math.min(26, 4 + mph * 0.45)
      // Screen y grows downward, so northward wind (v > 0) draws upward.
      const tx = p.x - (u / mph) * len
      const ty = p.y + (v / mph) * len
      const fade = Math.max(0, Math.min(1, Math.sin((Math.PI * this.age[i]!) / this.life[i]!))) // in and out
      const bucket = Math.min(ALPHA_BUCKETS - 1, Math.floor(fade * ALPHA_BUCKETS))
      const path = paths[bandOf(mph)]![bucket]!
      path.moveTo(tx, ty)
      path.lineTo(p.x, p.y)
    }
    const ctx = this.ctx
    ctx.lineCap = 'round'
    BANDS.forEach((band, b) => {
      ctx.lineWidth = b === 0 ? 1.1 : 1.8
      for (let k = 0; k < ALPHA_BUCKETS; k++) {
        ctx.strokeStyle = `rgba(${band.rgb}, ${(band.alpha * (k + 1)) / ALPHA_BUCKETS})`
        ctx.stroke(paths[b]![k]!)
      }
    })
  }
}
