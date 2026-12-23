/** Sun position, day light colour and local weather. Weather only restates the cell's real season and active hazards. */
import * as THREE from 'three'
import { hashInts } from '../../../sim/core/rng.ts'
import { eachNeighbor } from '../../../sim/core/grid.ts'
import type { World } from '../../../sim/types.ts'
import type { ViewContext } from '../types.ts'

const HOUR = Math.PI / 12, YEAR = Math.PI / 2
const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x)
export const wrap24 = (h: number): number => ((h % 24) + 24) % 24

/**
 * The planet turns under a fixed grid. Seen from outside with north up, east is toward falling `lon`
 * (lon = atan2(z, x) on a right-handed globe), so places at a larger lon see the sun later.
 */
export const localHour = (universal: number, lon: number): number => wrap24(universal - lon / HOUR)
export const universalHour = (local: number, lon: number): number => wrap24(local + lon / HOUR)
/** Season 0 opens at the spring equinox, season 1 at the northern summer solstice. */
export const declination = (tiltDeg: number, seasonPhase: number): number => THREE.MathUtils.degToRad(tiltDeg) * Math.sin(seasonPhase * YEAR)

/** Direction to the sun in globe space. */
export function globeSun(out: THREE.Vector3, universal: number, decl: number): void {
  const lon = (universal - 12) * HOUR
  out.set(Math.cos(decl) * Math.cos(lon), Math.sin(decl), Math.cos(decl) * Math.sin(lon))
}
/** Direction to the sun on the local stage: +X east, +Y up, +Z south. */
export function surfaceSun(out: THREE.Vector3, lat: number, hour: number, decl: number): void {
  const h = (hour - 12) * HOUR, sl = Math.sin(lat), cl = Math.cos(lat), sd = Math.sin(decl), cd = Math.cos(decl)
  out.set(-cd * Math.sin(h), sl * sd + cl * cd * Math.cos(h), sl * cd * Math.cos(h) - cl * sd)
}

const NOON = new THREE.Color(0xfff3e2), GOLD = new THREE.Color(0xffb87a), DUSK = new THREE.Color(0xe08a62), NIGHT = new THREE.Color(0x8ea6cc)
/** Colour of direct light for the sine of the sun's height. */
export function sunTint(out: THREE.Color, height: number): void {
  if (height > 0.1) out.copy(GOLD).lerp(NOON, THREE.MathUtils.smoothstep(height, 0.1, 0.5))
  else if (height > -0.05) out.copy(DUSK).lerp(GOLD, (height + 0.05) / 0.15)
  else out.copy(DUSK).lerp(NIGHT, clamp01((-0.05 - height) / 0.1))
}

/** Smooth value noise over time, 0..1. */
function wave(seed: number, t: number): number {
  const i = Math.floor(t), f = t - i, a = hashInts(seed, i) / 4294967296, b = hashInts(seed, i + 1) / 4294967296
  return a + (b - a) * f * f * (3 - 2 * f)
}

export type Weather = ViewContext['weather']
export const calmWeather = (): Weather => ({ rain: 0, snow: 0, fog: 0.05, wind: 0.25, cloud: 0.2, storm: 0, smoke: 0, ash: 0 })

export class LocalWeather {
  private world: World | null = null
  private cell = -1
  private rev = -1
  private seed = 0
  private wet = 0
  private temp = 15
  private damp = 0.5
  private snap = true
  private readonly hazard = { storm: 0, fire: 0, ash: 0, dry: 0 }
  private readonly goal = calmWeather()

  /** Reads the cell again when the place or the world changed. */
  observe(world: World, cell: number, rev: number): void {
    if (cell === this.cell && rev === this.rev && world === this.world) return
    this.snap ||= cell !== this.cell
    this.world = world
    this.cell = cell
    this.rev = rev
    const p = world.planet, h = this.hazard
    this.seed = hashInts(world.meta.seedHash, cell)
    this.wet = clamp01(p.rain[cell]! / 420)
    this.temp = p.temp[cell]! / 100
    this.damp = p.moisture[cell]!
    h.storm = h.fire = h.ash = h.dry = 0
    if (world.hazards.size === 0) return
    const near = new Set<number>()
    eachNeighbor(p.grid, cell, (n) => near.add(n))
    for (const z of world.hazards.all()) {
      if (z.startTick > world.tick || z.endTick < world.tick) continue
      const reach = z.cell === cell || z.cells.includes(cell) ? 1 : z.cells.some((c) => near.has(c)) ? 0.5 : 0
      if (reach === 0) continue
      const s = z.severity * reach
      if (z.kind === 'storm' || z.kind === 'hurricane') h.storm = Math.max(h.storm, s)
      else if (z.kind === 'flood') h.storm = Math.max(h.storm, s * 0.6)
      else if (z.kind === 'wildfire') h.fire = Math.max(h.fire, s)
      else if (z.kind === 'eruption') h.ash = Math.max(h.ash, s)
      else if (z.kind === 'drought' || z.kind === 'heatwave') h.dry = Math.max(h.dry, s)
    }
  }
  /** Showers come and go; how often follows this season's rainfall in the cell. */
  update(out: Weather, dt: number, time: number, hour: number): void {
    const g = this.goal, h = this.hazard, dry = 1 - 0.9 * h.dry
    const chance = 0.6 * this.wet * dry
    const spell = THREE.MathUtils.smoothstep(wave(this.seed, time / 75), 1 - chance, 1.12 - chance)
    const fall = Math.max(spell * (0.35 + 0.65 * this.wet), h.storm > 0 ? 0.55 + 0.45 * h.storm : 0)
    const frozen = 1 - THREE.MathUtils.smoothstep(this.temp, -0.5, 2.5)
    const dawn = Math.exp(-(((hour - 6.2) / 1.6) ** 2))
    g.rain = fall * (1 - frozen)
    g.snow = fall * frozen
    g.cloud = clamp01(0.12 + 0.45 * this.wet * dry + 0.2 * wave(this.seed + 1, time / 140) + 0.45 * fall)
    g.storm = h.storm
    g.wind = clamp01(0.15 + 0.35 * wave(this.seed + 2, time / 50) + 0.15 * fall + 0.6 * h.storm)
    g.fog = clamp01(0.04 + 0.45 * dawn * THREE.MathUtils.smoothstep(this.damp, 0.35, 0.8) * (1 - 0.6 * g.wind) + 0.14 * g.rain + 0.22 * g.snow)
    g.smoke = h.fire
    g.ash = h.ash
    const k = this.snap ? 1 : 1 - Math.exp(-dt / 2.5)
    this.snap = false
    for (const key of KEYS) out[key] += (g[key] - out[key]) * k
  }
}
const KEYS = ['rain', 'snow', 'fog', 'wind', 'cloud', 'storm', 'smoke', 'ash'] as const
