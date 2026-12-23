/** Judging land: how well a cell suits a permanent place or a passing band, and which places people know of. */
import { BIOMES, MODS, TECH_INDEX, WATER_LAKE, WATER_NONE } from '../constants.ts'
import type { Tech } from '../constants.ts'
import { bitHas } from '../core/bitset.ts'
import { clamp01, cos, gaussian, sin, smoothstep, TAU } from '../core/dmath.ts'
import { altitude, cellSizeKm, distanceKm, isCoastal, isLand } from '../core/geo.ts'
import { MAX_NEIGHBORS, nearestCell, type Grid } from '../core/grid.ts'
import type { Rng } from '../core/rng.ts'
import type { Planet, Settlement, SimContext, War, World } from '../types.ts'
import { gameAt } from './ecology.ts'
import { carriage } from './economy/travel.ts'
import { knows } from './exploration.ts'
import type { Hold } from './settlements-size.ts'

const ICE = BIOMES.indexOf('ice')
const LAND_TRAVEL = MODS.indexOf('land_travel')
/** Person-seasons of game or fish around a cell that count as plentiful for one community. */
const PLENTY = 80
/** What people expect of land they have never seen. */
const UNKNOWN_VALUE = 0.42

export const has = (known: Uint32Array, tech: Tech): boolean => bitHas(known, TECH_INDEX[tech])

/** The climate normals already contain the rules the planet was made with; only later changes come on top. */
const originalRule = (w: World, rule: 'temperatureOffset' | 'rainfall'): number => w.rules.overrides.find((o) => o.rule === rule)?.from ?? w.rules[rule]
const yearTemp = (w: World, cell: number): number =>
  w.planet.tempMean[cell]! / 100 + w.climate.anomaly + w.rules.temperatureOffset - originalRule(w, 'temperatureOffset')
/** Degrees either side of a mild climate that people can live with. */
const tolerance = (known: Uint32Array): number =>
  8 + (has(known, 'fire') ? 1.5 : 0) + (has(known, 'sewn_clothing') ? 2.5 : 0) + (has(known, 'shelter') ? 1.5 : 0) + (has(known, 'masonry') ? 1 : 0) + (has(known, 'electricity') ? 3 : 0)

/** What a cell touches, read in one pass: sea, lake, steepest step (0..1) and how many neighbours lie clearly lower. */
function surroundings(p: Planet, cell: number): { coast: boolean; lake: boolean; slope: number; below: number } {
  let coast = false, lake = false, step = 0, below = 0
  const h = p.elevation[cell]!
  for (let k = cell * MAX_NEIGHBORS, end = k + MAX_NEIGHBORS; k < end; k++) {
    const n = p.grid.neighbors[k]!
    if (n < 0) continue
    const water = p.water[n]!, d = h - p.elevation[n]!
    if (water === WATER_LAKE) lake = true
    else if (water !== WATER_NONE) coast = true
    if (d > 40) below++
    if (d > step || -d > step) step = Math.abs(d)
  }
  return { coast, lake, slope: Math.min(1, step / 1500), below }
}

/** 0..1 worth of coastal, lake and river fishing at a cell. */
export function fishing(w: World, cell: number, known: Uint32Array, coast = isCoastal(w.planet, cell)): number {
  const river = w.planet.river[cell]!
  if (!coast && river < 5) return 0
  const water = coast ? 0.3 + 0.7 * clamp01(gameAt(w, cell, true) / PLENTY) : 0.25 + 0.3 * smoothstep(5, 100, river)
  return water * (has(known, 'fishing_gear') ? 1 : 0.4)
}

/** Suitability 0..1 of a cell for permanent living given technology: water, food, climate, slope, safety. */
export function siteScore(w: World, cell: number, known: Uint32Array): number {
  const p = w.planet
  if (!isLand(p, cell) || p.biome[cell] === ICE) return 0
  const mean = yearTemp(w, cell)
  const climate = gaussian(mean, 18, tolerance(known))
  const rain = (p.precip[cell]! * w.rules.rainfall) / Math.max(0.01, originalRule(w, 'rainfall'))
  const river = p.river[cell]!
  const { coast, lake, slope, below } = surroundings(p, cell)
  const water = lake || river > 0.5 ? 1 : clamp01(0.75 * smoothstep(200, 1100, rain) + (has(known, 'aqueducts') ? 0.3 : has(known, 'masonry') ? 0.12 : 0))
  const wild = 0.6 * p.vegetation[cell]! + 0.4 * clamp01(gameAt(w, cell, false) / PLENTY)
  const fish = fishing(w, cell, known, coast)
  let food = 0.7 * wild + 0.45 * fish
  if (has(known, 'agriculture')) {
    const watered = has(known, 'irrigation') && river > 3 ? 1 : smoothstep(220, 750, rain)
    const crops = p.soil[cell]! * watered * smoothstep(-2, 9, mean) * (1 - smoothstep(30, 38, mean)) * (1 - 0.6 * slope)
    food = Math.max(food, 1.1 * crops + 0.2 * wild + 0.2 * fish)
  }
  const access = (coast ? (has(known, 'sail') ? 0.1 : 0.04) : 0) + (river > 20 ? 0.05 : 0)
  const thinAir = 1 - 0.7 * smoothstep(2500, 4500, altitude(p, cell))
  // High ground above its surroundings is easier to hold.
  const base = 0.52 * clamp01(food) + 0.2 * water + 0.16 * climate + access + 0.008 * below
  return clamp01(1.12 * base * (0.3 + 0.7 * climate) * (0.4 + 0.6 * water) * (1 - 0.45 * slope) * thinAir * (1 - 0.3 * p.pollution[cell]!))
}

/** 0..1 worth of a cell to a moving band this season: plants, game, fish, water and weather. */
function campScore(w: World, cell: number, known: Uint32Array): number {
  const p = w.planet
  if (!isLand(p, cell) || p.biome[cell] === ICE) return 0
  const { coast, lake, slope } = surroundings(p, cell)
  const t = p.temp[cell]! / 100
  const plants = p.vegetation[cell]! * (0.3 + 0.7 * smoothstep(-2, 11, t)) * (1 - 0.5 * p.snow[cell]! / 255)
  const game = clamp01(gameAt(w, cell, false) / PLENTY)
  const water = lake || p.river[cell]! > 0.5 ? 1 : smoothstep(0.08, 0.45, p.moisture[cell]!) * 0.85
  const food = clamp01(0.6 * plants + 0.35 * game + 0.35 * fishing(w, cell, known, coast))
  const weather = gaussian(t, 19, tolerance(known) + 4)
  return clamp01(1.25 * (0.6 * food + 0.22 * water + 0.18 * weather) * (0.35 + 0.65 * water) * (0.45 + 0.55 * weather) * (1 - 0.4 * slope))
}

/** People of other settlements camped on or beside a cell. */
export function neighboursAt(w: World, cell: number, except: number): number {
  const { settlementAt, grid } = w.planet
  let n = 0
  for (let k = -1; k < MAX_NEIGHBORS; k++) {
    const c = k < 0 ? cell : grid.neighbors[cell * MAX_NEIGHBORS + k]!
    const id = c < 0 ? 0 : settlementAt[c]!
    if (id && id !== except) n += w.settlements.get(id)?.population ?? 0
  }
  return n
}

export const isFree = (p: Planet, cell: number): boolean => p.water[cell] === WATER_NONE && p.settlementAt[cell] === 0

/** Nearest free land to a cell, itself included; -1 when there is none within `rings`. */
export function nearestFree(p: Planet, cell: number, rings = 6): number {
  if (isFree(p, cell)) return cell
  const seen = new Set([cell])
  let edge = [cell]
  for (let r = 0; r < rings; r++) {
    const next: number[] = []
    for (const c of edge) for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const n = p.grid.neighbors[c * MAX_NEIGHBORS + k]!
      if (n < 0 || seen.has(n)) continue
      if (isFree(p, n)) return n
      seen.add(n)
      next.push(n)
    }
    edge = next
  }
  return -1
}

/** Cell about `km` away from `cell` in a direction given in radians. */
function cellToward(p: Planet, cell: number, bearing: number, km: number): number {
  const g = p.grid.pos
  const x = g[cell * 3]!, y = g[cell * 3 + 1]!, z = g[cell * 3 + 2]!
  // Two tangents: east (or +X at the poles) and north.
  let ex = z, ez = -x
  const el = Math.sqrt(ex * ex + ez * ez)
  if (el < 1e-6) { ex = 1; ez = 0 } else { ex /= el; ez /= el }
  const nx = y * ez, ny = z * ex - x * ez, nz = -y * ex
  const a = km / p.radiusKm
  const ca = cos(a), se = sin(a) * cos(bearing), sn = sin(a) * sin(bearing)
  return nearestCell(p.grid, x * ca + ex * se + nx * sn, y * ca + ny * sn, z * ca + ez * se + nz * sn, cell)
}

/** Longest open-water crossing people can make with their boats, km. */
export const seaRangeKm = (known: Uint32Array): number =>
  has(known, 'shipbuilding') ? 900 : has(known, 'sail') ? 300 : has(known, 'rafts') ? 90 : 0

/** True when the straight line between two cells runs over sea. */
export function crossesSea(p: Planet, a: number, b: number): boolean {
  const g = p.grid.pos
  let at = a
  for (let i = 1; i < 6; i++) {
    const t = i / 6
    const x = g[a * 3]! * (1 - t) + g[b * 3]! * t, y = g[a * 3 + 1]! * (1 - t) + g[b * 3 + 1]! * t, z = g[a * 3 + 2]! * (1 - t) + g[b * 3 + 2]! * t
    at = nearestCell(p.grid, x, y, z, at)
    if (p.water[at] === 1 || p.water[at] === 2) return true
  }
  return false
}

/** Effort of walking from one cell to the next, with everything a family carries, against open grassland: 1 on a plain, 2 to 4 over ranges, ice and deep snow. Infinity where there is water. */
export function footing(w: World): (from: number, to: number) => number {
  const step = carriage(w, 0)
  return (from, to) => step(from, to) / 2
}
/** Footing of light woods and gentle hills, the country in which people reach as far as `reachKm` says. */
export const ORDINARY = 1.35
const ways = new WeakMap<Grid, Map<number, readonly number[]>>()
/** The cells passed on the straight way between two others, the last one included. A pure function of the grid, so it is cached: neighbours ask every year. */
function straightWay(g: Grid, from: number, to: number): readonly number[] {
  let known = ways.get(g)
  if (!known) ways.set(g, (known = new Map()))
  const key = from * g.count + to, hit = known.get(key)
  if (hit) return hit
  const { pos, neighbors } = g, x = pos[to * 3]!, y = pos[to * 3 + 1]!, z = pos[to * 3 + 2]!
  const way: number[] = []
  for (let at = from; at !== to;) {
    let next = at, nearest = -2
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const n = neighbors[at * MAX_NEIGHBORS + k]!
      if (n < 0) continue
      const dot = pos[n * 3]! * x + pos[n * 3 + 1]! * y + pos[n * 3 + 2]! * z
      if (dot > nearest) { nearest = dot; next = n }
    }
    way.push(next)
    at = next
  }
  if (known.size > 50_000) known.clear()
  known.set(key, way)
  return way
}
/**
 * Length of the straight way between two cells in kilometres of ordinary country. Mountains, ice, jungle and snow on the
 * way make it longer; pack animals, wheels and engines take part of that away. Water counts as easy: boats are asked elsewhere.
 */
export function walkKm(w: World, s: Settlement, to: number): number {
  const p = w.planet, step = footing(w), way = straightWay(p.grid, s.cell, to), cells = way.length
  let at = s.cell, effort = 0
  for (let i = 0; i < cells; i++) {
    const next = way[i]!
    effort += p.water[at] === WATER_NONE && p.water[next] === WATER_NONE ? step(at, next) : ORDINARY
    at = next
  }
  const hard = cells > 0 ? Math.max(0, effort / (cells * ORDINARY) - 1) : 0
  return distanceKm(p, s.cell, to) * (1 + hard / Math.max(1, s.mods[LAND_TRAVEL]!))
}

/** How far news, kin and migrants of a settlement usually travel, km. */
export const reachKm = (w: World, s: Settlement): number =>
  Math.max(3.2 * cellSizeKm(w.planet), Math.min(600, 160 * Math.max(1, s.mods[LAND_TRAVEL]!)))

/** Cheap test on straight chords, to skip exact distances for everyone out of reach. */
export function withinKm(p: Planet, a: number, b: number, km: number): boolean {
  const g = p.grid.pos
  const dx = g[a * 3]! - g[b * 3]!, dy = g[a * 3 + 1]! - g[b * 3 + 1]!, dz = g[a * 3 + 2]! - g[b * 3 + 2]!
  const reach = km / p.radiusKm
  return dx * dx + dy * dy + dz * dz <= reach * reach
}

/** True when people in `s` know where `t` is: one realm, on their map, or next door. */
export const inContact = (w: World, s: Settlement, t: Settlement): boolean =>
  (s.civId !== 0 && s.civId === t.civId) || s.mapId === t.mapId || knows(w, s.mapId, t.cell) || distanceKm(w.planet, s.cell, t.cell) < 1.7 * cellSizeKm(w.planet)

export function atWar(w: World, a: number, b: number): boolean {
  if (!a || !b || a === b) return false
  for (const x of w.wars) {
    if (x.endTick >= 0) continue
    if ((x.attackers.includes(a) && x.defenders.includes(b)) || (x.attackers.includes(b) && x.defenders.includes(a))) return true
  }
  return false
}

/** Values that several steps of one tick share, computed on first use. */
export interface Scratch {
  /** Living settlements at the start of the tick. */
  list: Settlement[]
  /** Wars going on at the start of the tick. */
  wars: War[]
  /** Severity of active hazards per cell. */
  danger(cell: number): number
  /** Abandoned permanent place on a cell, most recent first. */
  ruin(cell: number): Settlement | undefined
  /** True where a known, unspent deposit lies on or beside a cell. */
  ore(cell: number): boolean
  /** What places can hold and how good life looks there, by settlement id. */
  holds: Map<number, Hold>
  appeal: Map<number, number>
  /** Yearly trade volume by settlement id. */
  trade: Map<number, number> | null
}
export function createScratch(ctx: SimContext): Scratch {
  let cells: Map<number, number> | null = null, ruins: Map<number, Settlement> | null = null, seams: Set<number> | null = null
  return {
    list: ctx.settlements(), wars: ctx.w.wars.filter((x) => x.endTick < 0), holds: new Map(), appeal: new Map(), trade: null,
    ruin(cell) {
      if (!ruins) {
        ruins = new Map()
        for (const s of ctx.w.settlements) if (s.endedTick >= 0 && !s.mobile && s.endedTick >= (ruins.get(s.cell)?.endedTick ?? 0)) ruins.set(s.cell, s)
      }
      return ruins.get(cell)
    },
    ore(cell) {
      if (!seams) {
        const { grid, deposits } = ctx.w.planet
        seams = new Set()
        for (const d of deposits) if (d.discovered && d.remaining > 0) {
          seams.add(d.cell)
          for (let k = 0; k < MAX_NEIGHBORS; k++) seams.add(grid.neighbors[d.cell * MAX_NEIGHBORS + k]!)
        }
      }
      return seams.has(cell)
    },
    danger(cell) {
      if (ctx.w.hazards.size === 0) return 0
      if (!cells) {
        cells = new Map()
        for (const h of ctx.w.hazards) for (const c of h.cells) cells.set(c, Math.max(h.severity, cells.get(c) ?? 0))
      }
      return cells.get(cell) ?? 0
    },
  }
}

/** Net worth of a cell to a band: the land itself, less neighbours, foreign claims and active hazards. */
export function bandValue(w: World, x: Scratch, s: Settlement, cell: number, seen = true): number {
  const land = seen ? campScore(w, cell, s.known) : isLand(w.planet, cell) ? UNKNOWN_VALUE : 0
  if (land <= 0) return 0
  const owner = w.planet.owner[cell]!
  const foreign = owner !== 0 && owner !== s.civId ? (atWar(w, owner, s.civId) ? 0.4 : 0.1) : 0
  return land - Math.min(0.35, neighboursAt(w, cell, s.id) / 160) - foreign - 0.5 * x.danger(cell)
}

/** Best of `tries` random places between `minKm` and `maxKm` away by `value`; -1 when none beats `floor`. `reachable` is asked only about leaders. */
export function searchAround(w: World, rng: Rng, from: number, tries: number, minKm: number, maxKm: number, floor: number, value: (cell: number) => number, reachable: (cell: number) => boolean = () => true): number {
  const p = w.planet
  let best = -1, bv = floor
  for (let i = 0; i < tries; i++) {
    // Square root keeps the samples even over the area.
    const km = Math.sqrt(minKm * minKm + (maxKm * maxKm - minKm * minKm) * rng.next())
    const c = cellToward(p, from, rng.next() * TAU, km)
    if (c === from || !isFree(p, c)) continue
    const v = value(c)
    if (v > bv && reachable(c)) { bv = v; best = c }
  }
  return best
}
