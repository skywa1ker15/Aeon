/** Where the first people stand: habitability survey, landmasses, and the spread of groups and bands. */
import { BIOMES, WATER_NONE } from '../constants.ts'
import type { Biome } from '../constants.ts'
import { cellSizeKm, hasFreshWater, isCoastal, ruggedness } from '../core/geo.ts'
import { clamp01, gaussian, pow, smoothstep } from '../core/dmath.ts'
import { cellsWithin, eachNeighbor } from '../core/grid.ts'
import { gameAt } from '../systems/ecology.ts'
import type { Rng } from '../core/rng.ts'
import type { Planet, World } from '../types.ts'

/** cluster: neighbours in one district; chain: strung out one after another; scattered: spread widely; apart: other landmasses or the far side. */
export type Layout = 'cluster' | 'chain' | 'scattered' | 'apart'

export interface Survey {
  /** 0..1 worth of each cell to people without farming; 0 on water. */
  hab: Float32Array
  /** Landmass number per cell, -1 on water. */
  mass: Int32Array
  masses: { cells: number; /** Rough number of foragers it can feed. */ capacity: number }[]
  landCells: number
  coast: Uint8Array
  fresh: Uint8Array
}
/** 0..1+ preference of a scenario for a cell; 0 rules it out. */
export type Bias = (p: Planet, s: Survey, cell: number) => number

const ICE = BIOMES.indexOf('ice')
/** Foragers a perfect cell feeds in the long run. */
const FORAGERS_PER_CELL = 25

/** Scores every land cell by water, food plants, climate, slope and coast under the starting climate. */
export function surveyPlanet(w: World): Survey {
  const p = w.planet
  const n = p.grid.count
  const s: Survey = { hab: new Float32Array(n), mass: new Int32Array(n).fill(-1), masses: [], landCells: 0, coast: new Uint8Array(n), fresh: new Uint8Array(n) }
  for (let c = 0; c < n; c++) {
    if (p.water[c] !== WATER_NONE) continue
    s.landCells++
    const mean = p.tempMean[c]! / 100 + w.climate.anomaly
    const winter = mean - p.tempSwing[c]! / 100
    const rain = p.precip[c]!
    const fresh = hasFreshWater(p, c), coast = isCoastal(p, c)
    s.fresh[c] = fresh ? 1 : 0
    s.coast[c] = coast ? 1 : 0
    const climate = gaussian(mean, 19, 9.5) * (winter < -15 ? 0.6 : 1)
    const water = fresh ? 1 : 0.75 * smoothstep(200, 1100, rain)
    const food = 0.55 * p.vegetation[c]! + 0.45 * smoothstep(120, 900, rain) * climate
    const score = (0.42 * food + 0.28 * water + 0.2 * climate + (coast ? 0.1 : 0)) * (0.35 + 0.65 * climate) * (1 - 0.55 * ruggedness(p, c))
    // Never exactly zero on land, so that even a frozen or barren planet has a least bad place.
    s.hab[c] = p.biome[c] === ICE ? 0.001 : Math.max(0.005, clamp01(score))
  }
  for (let start = 0; start < n; start++) {
    if (s.mass[start] !== -1 || p.water[start] !== WATER_NONE) continue
    const id = s.masses.length
    const stack = [start]
    let cells = 0, worth = 0
    s.mass[start] = id
    while (stack.length > 0) {
      const c = stack.pop()!
      cells++
      worth += s.hab[c]!
      eachNeighbor(p.grid, c, (m) => { if (s.mass[m] === -1 && p.water[m] === WATER_NONE) { s.mass[m] = id; stack.push(m) } })
    }
    s.masses.push({ cells, capacity: worth * FORAGERS_PER_CELL })
  }
  return s
}

/** Straight-line distance on the unit sphere; close to the angle for short distances. */
const chord = (p: Planet, a: number, b: number): number => {
  const v = p.grid.pos
  const dx = v[a * 3]! - v[b * 3]!, dy = v[a * 3 + 1]! - v[b * 3 + 1]!, dz = v[a * 3 + 2]! - v[b * 3 + 2]!
  return Math.sqrt(dx * dx + dy * dy + dz * dz)
}
/** A group this far from everyone else (chord, about 37 degrees of arc) will not meet them for a long time. */
export const ISOLATION = 0.63

export interface CoreRequest { people: number; /** Truly isolated from all other groups. */ stray: boolean }

/**
 * Picks one home cell per group. Weights combine habitability, the scenario's bias and the spacing
 * its layout asks for. How picky the first people were differs from world to world: some sit in the
 * best country, others were caught in cold, dry or poor places.
 */
export function chooseCores(w: World, s: Survey, rng: Rng, layout: Layout, bias: Bias, groups: CoreRequest[]): number[] {
  const p = w.planet
  const n = p.grid.count
  const step = cellSizeKm(p) / p.radiusKm
  const everyone = groups.reduce((sum, g) => sum + g.people, 0)
  const near = new Float32Array(n).fill(Infinity)
  const weights = new Float32Array(n)
  const pickiness = rng.range(1.2, 3)
  const looks = Math.round(pickiness)
  const appeal = Float32Array.from(s.hab, (h) => (h > 0 ? pow(h, pickiness) : 0))
  const chosen: number[] = []
  const used = new Set<number>()
  let last = -1

  const spacing = (c: number, stray: boolean): number => {
    if (chosen.length === 0) return 1
    const d = near[c]!
    const elsewhere = !used.has(s.mass[c]!)
    if (stray) return d < ISOLATION ? 0 : d * d * (elsewhere ? 3 : 1)
    if (layout === 'cluster') return d >= 6 * step && d <= 16 * step && !elsewhere ? 1 : 0
    if (layout === 'chain') { const e = chord(p, c, last); return d >= 7 * step && e >= 8 * step && e <= 24 * step && s.mass[c] === s.mass[last] ? 1 : 0 }
    if (layout === 'scattered') return d < 12 * step ? 0 : Math.min(1, d / (45 * step))
    return elsewhere && d > 8 * step ? 1 : d < 0.7 ? 0 : 0.25 * d * d
  }
  const draw = (weigh: (c: number) => number): number => {
    for (let c = 0; c < n; c++) weights[c] = s.hab[c]! > 0 ? weigh(c) : 0
    let best = -1, bestScore = -1
    // A few looks around, keeping the place with the most plants, water and game.
    for (let i = 0; i < looks; i++) {
      const c = rng.weighted(weights)
      if (c < 0) return -1
      const game = gameAt(w, c, false) + (s.coast[c] ? gameAt(w, c, true) : 0)
      const score = s.hab[c]! + 0.25 * (game / (game + 60))
      if (score > bestScore) { bestScore = score; best = c }
    }
    return best
  }

  for (const g of groups) {
    const need = 2 * (layout === 'cluster' || layout === 'chain' ? everyone : g.people)
    const roomy = (c: number): boolean => s.masses[s.mass[c]!]!.capacity >= need
    let c = draw((x) => (roomy(x) ? appeal[x]! * bias(p, s, x) * spacing(x, g.stray) : 0))
    if (c < 0) c = draw((x) => appeal[x]! * spacing(x, g.stray))
    if (c < 0) c = draw((x) => (near[x]! < 4 * step ? 0 : appeal[x]! / (1 + (chosen.length ? near[x]! / step : 0))))
    if (c < 0) c = draw((x) => (chosen.includes(x) ? 0 : appeal[x]!))
    if (c < 0) throw new Error('Genesis: the planet has no free land for the first people')
    chosen.push(c)
    used.add(s.mass[c]!)
    if (!g.stray) last = c
    if (last < 0) last = c
    for (let x = 0; x < n; x++) if (s.hab[x]! > 0) near[x] = Math.min(near[x]!, chord(p, x, c))
  }
  return chosen
}

/** Spreads the bands of one group over good cells around its core, keeping a few cells between any two bands. */
export function placeBands(w: World, s: Survey, rng: Rng, core: number, count: number, taken: Set<number>): number[] {
  const p = w.planet
  const cells: number[] = []
  const claim = (c: number): void => { cells.push(c); taken.add(c) }
  if (!taken.has(core)) claim(core)
  const around = cellsWithin(p.grid, core, 5 + count, (c) => p.water[c] === WATER_NONE)
  const overWater = (): number[] => cellsWithin(p.grid, core, 8 + 2 * count).filter((c) => s.hab[c]! > 0)
  for (let gap = 3; gap >= 0 && cells.length < count; gap--) {
    const pool = gap > 0 ? around : overWater()
    // Breadth-first order: a later position is farther from the core.
    const ranked = pool
      .map((c, i) => ({ c, v: s.hab[c]! * rng.range(0.7, 1.3) * (1 - 0.4 * (i / pool.length)) }))
      .sort((a, b) => b.v - a.v || a.c - b.c)
    for (const { c } of ranked) {
      if (cells.length >= count) break
      if (taken.has(c) || (gap > 0 && cellsWithin(p.grid, c, gap - 1).some((x) => taken.has(x)))) continue
      claim(c)
    }
  }
  return cells
}

const COUNTRY: Partial<Record<Biome, string>> = { alpine: 'high alpine country', ice: 'permanent ice', wetland: 'marshland' }

/** Plain description of a cell from its real properties. */
export function describeSite(w: World, s: Survey, cell: number): string {
  const p = w.planet
  const lat = Math.round((p.grid.lat[cell]! * 180) / Math.PI)
  const river = p.river[cell]!
  const water = river > 0.5 ? (river >= 100 ? ' beside a great river' : ' beside a river') : s.fresh[cell] ? ' on a lake shore' : ''
  const coast = s.coast[cell] ? (water ? ', close to the sea' : ' on the coast') : ''
  const biome = BIOMES[p.biome[cell]!]!
  return `${COUNTRY[biome] ?? biome.replaceAll('_', ' ')}${water}${coast} at ${Math.abs(lat)}° ${lat < 0 ? 'south' : 'north'}`
}
