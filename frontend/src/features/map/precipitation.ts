import type { Map as MapLibreMap } from 'maplibre-gl'

import type { Heatmap } from '../../api/types'
import { DENSITY, type PrecipKind, precipTier, SPEED, type Tier, windDrift } from '../../lib/precip'

const MAX_PARTICLES = 1800
const MAX_PER_CELL = 60
const KIND_RAIN = 0
const KIND_SNOW = 1

const RAIN_ALPHA = [0, 0.35, 0.5, 0.65, 0.82]
const RAIN_WIDTH = [0, 1, 1.2, 1.5, 1.9]
const RAIN_LENGTH = [0, 8, 11, 15, 20]
const SNOW_RADIUS = [0, 1.4, 1.8, 2.2, 2.7]

interface ActiveCell {
  lon: number
  lat: number
  drift: number
}

/**
 * Canvas particle renderer for rain and snow over the forecast corridor.
 *
 * Particles live in cell-local coordinates (u, v in [0, 1)), so they stay attached to the
 * ground while the map pans and zooms; only the cell centers are re-projected each frame.
 * Allocation is redone only when the forecast hour, zoom level or canvas size changes.
 */
export class PrecipitationRenderer {
  private readonly map: MapLibreMap
  private readonly canvas: HTMLCanvasElement
  private readonly heatmap: Heatmap
  private readonly getHour: () => number
  private readonly ctx: CanvasRenderingContext2D
  private raf = 0
  private last = 0
  private allocationKey = ''
  private cells: ActiveCell[] = []
  private count = 0
  private readonly cell = new Int32Array(MAX_PARTICLES)
  private readonly kind = new Uint8Array(MAX_PARTICLES)
  private readonly tier = new Uint8Array(MAX_PARTICLES)
  private readonly u = new Float32Array(MAX_PARTICLES)
  private readonly v = new Float32Array(MAX_PARTICLES)
  private readonly phase = new Float32Array(MAX_PARTICLES)

  constructor(map: MapLibreMap, canvas: HTMLCanvasElement, heatmap: Heatmap, getHour: () => number) {
    this.map = map
    this.canvas = canvas
    this.heatmap = heatmap
    this.getHour = getHour
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('2D canvas unavailable')
    this.ctx = ctx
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
    const { width, height, dpr } = this.resize()
    const cellPx = this.cellSizePx()
    this.allocate(cellPx, width, height)
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    this.ctx.clearRect(0, 0, width, height)
    if (this.count === 0 || cellPx < 2) return

    const centers = this.cells.map((c) => this.map.project([c.lon, c.lat]))
    this.step(dt, cellPx, now)
    this.drawRain(centers, cellPx, width, height)
    this.drawSnow(centers, cellPx, width, height)
  }

  private resize(): { width: number; height: number; dpr: number } {
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const width = this.canvas.clientWidth
    const height = this.canvas.clientHeight
    if (this.canvas.width !== Math.round(width * dpr) || this.canvas.height !== Math.round(height * dpr)) {
      this.canvas.width = Math.round(width * dpr)
      this.canvas.height = Math.round(height * dpr)
    }
    return { width, height, dpr }
  }

  /** Projected width of one grid cell at the current view. */
  private cellSizePx(): number {
    const c = this.map.getCenter()
    const a = this.map.project([c.lng, c.lat])
    const b = this.map.project([c.lng + this.heatmap.spacing_deg, c.lat])
    return Math.abs(b.x - a.x)
  }

  private allocate(cellPx: number, width: number, height: number): void {
    const hour = Math.round(this.getHour())
    const key = `${hour}|${Math.round(cellPx)}|${width}x${height}`
    if (key === this.allocationKey) return
    this.allocationKey = key

    const h = this.heatmap
    const rain = h.rain_in_hr[hour] ?? []
    const snow = h.snow_in_hr[hour] ?? []
    const wind = h.wind_mph[hour] ?? []
    const dir = h.wind_dir_deg[hour] ?? []
    const wanted: Array<{ cell: number; kind: number; tier: Tier; n: number }> = []
    this.cells = []
    const area = (cellPx * cellPx) / 10_000
    for (let i = 0; i < h.cells.lat.length; i++) {
      const rainTier = precipTier('rain', rain[i])
      const snowTier = precipTier('snow', snow[i])
      if (rainTier === 0 && snowTier === 0) continue
      const idx = this.cells.length
      this.cells.push({ lon: h.cells.lon[i]!, lat: h.cells.lat[i]!, drift: windDrift(dir[i], wind[i]) })
      const add = (kindName: PrecipKind, kind: number, tier: Tier) => {
        if (tier > 0) {
          wanted.push({
            cell: idx,
            kind,
            tier,
            n: Math.min(MAX_PER_CELL, stochasticRound(DENSITY[kindName][tier] * area)),
          })
        }
      }
      add('rain', KIND_RAIN, rainTier)
      add('snow', KIND_SNOW, snowTier)
    }

    const total = wanted.reduce((s, w) => s + w.n, 0)
    const scale = total > MAX_PARTICLES ? MAX_PARTICLES / total : 1
    let n = 0
    for (const w of wanted) {
      const k = Math.floor(w.n * scale)
      for (let j = 0; j < k && n < MAX_PARTICLES; j++, n++) {
        this.cell[n] = w.cell
        this.kind[n] = w.kind
        this.tier[n] = w.tier
        this.u[n] = Math.random()
        this.v[n] = Math.random()
        this.phase[n] = Math.random() * Math.PI * 2
      }
    }
    this.count = n
  }

  private step(dt: number, cellPx: number, now: number): void {
    for (let i = 0; i < this.count; i++) {
      const drift = this.cells[this.cell[i]!]!.drift
      const isSnow = this.kind[i] === KIND_SNOW
      const speed = (isSnow ? SPEED.snow : SPEED.rain)[this.tier[i]!]! / cellPx
      const sway = isSnow ? Math.sin(this.phase[i]! + now / 700) * 0.25 : 0
      this.v[i] = wrap(this.v[i]! + speed * dt)
      this.u[i] = wrap(this.u[i]! + (drift + sway) * speed * dt)
    }
  }

  private drawRain(
    centers: Array<{ x: number; y: number }>,
    cellPx: number,
    width: number,
    height: number,
  ): void {
    const ctx = this.ctx
    for (let t = 1; t <= 4; t++) {
      ctx.beginPath()
      const len = RAIN_LENGTH[t]!
      for (let i = 0; i < this.count; i++) {
        if (this.kind[i] !== KIND_RAIN || this.tier[i] !== t) continue
        const c = centers[this.cell[i]!]!
        const x = c.x + (this.u[i]! - 0.5) * cellPx
        const y = c.y + (this.v[i]! - 0.5) * cellPx
        if (x < -20 || y < -20 || x > width + 20 || y > height + 20) continue
        const drift = this.cells[this.cell[i]!]!.drift
        ctx.moveTo(x, y)
        ctx.lineTo(x - drift * len, y - len)
      }
      ctx.strokeStyle = `rgba(30, 64, 175, ${RAIN_ALPHA[t]})`
      ctx.lineWidth = RAIN_WIDTH[t]!
      ctx.lineCap = 'round'
      ctx.stroke()
    }
  }

  private drawSnow(
    centers: Array<{ x: number; y: number }>,
    cellPx: number,
    width: number,
    height: number,
  ): void {
    const ctx = this.ctx
    ctx.beginPath()
    for (let i = 0; i < this.count; i++) {
      if (this.kind[i] !== KIND_SNOW) continue
      const c = centers[this.cell[i]!]!
      const x = c.x + (this.u[i]! - 0.5) * cellPx
      const y = c.y + (this.v[i]! - 0.5) * cellPx
      if (x < -10 || y < -10 || x > width + 10 || y > height + 10) continue
      const r = SNOW_RADIUS[this.tier[i]!]!
      ctx.moveTo(x + r, y)
      ctx.arc(x, y, r, 0, Math.PI * 2)
    }
    ctx.fillStyle = 'rgba(255, 255, 255, 0.95)'
    ctx.strokeStyle = 'rgba(51, 65, 85, 0.55)'
    ctx.lineWidth = 0.8
    ctx.fill()
    ctx.stroke()
  }
}

function wrap(x: number): number {
  return x - Math.floor(x)
}

/** Rounds up with probability equal to the fraction, so small zoomed-out cells still show
 * precipitation on average instead of always rounding down to zero particles. */
function stochasticRound(x: number): number {
  const floor = Math.floor(x)
  return floor + (Math.random() < x - floor ? 1 : 0)
}
