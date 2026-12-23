/** How far people can go and which way they choose: vehicles, frontiers, routes over land, sea and air. */
import { BIOMES, MODS } from '../../constants.ts'
import type { Biome } from '../../constants.ts'
import { bitHas } from '../../core/bitset.ts'
import { atan2, clamp, cos, PI, sin, TAU } from '../../core/dmath.ts'
import { cellSizeKm, isLand } from '../../core/geo.ts'
import { eachNeighbor, findPath, MAX_NEIGHBORS, nearestCell } from '../../core/grid.ts'
import type { Rng } from '../../core/rng.ts'
import type { Expedition, KnowledgeMap, Planet, Settlement, World } from '../../types.ts'
import { hasTech } from '../technology.ts'

export type Mode = Expedition['mode']
const LAND_TRAVEL = MODS.indexOf('land_travel'), SEA_TRAVEL = MODS.indexOf('sea_travel')
const ICE = BIOMES.indexOf('ice')

/** Extra effort of crossing a kind of country (0 = easy going) and how deadly it is (1 = ordinary). */
const COUNTRY: Partial<Record<Biome, [effort: number, danger: number]>> = {
  ice: [2.5, 4], tundra: [0.5, 2], alpine: [1.5, 3], desert: [1, 3], tropical_forest: [0.8, 2], wetland: [0.8, 1.6], temperate_rainforest: [0.5, 1.2], boreal_forest: [0.3, 1.4],
}
const EFFORT = BIOMES.map((b) => COUNTRY[b]?.[0] ?? 0)
export const DANGER = BIOMES.map((b) => COUNTRY[b]?.[1] ?? 1)

/** What carries a party. */
export interface Craft {
  mode: Mode
  /** Longest stretch out of sight of land, km. */
  reachKm: number
  kmPerDay: number
  /** Seaworthiness: 0.35 raft, 1 ship, more with instruments and engines. */
  quality: number
}

/** Rafts hop between shores in sight, sails cross straits, ships with star or compass navigation cross oceans. */
export function seaCraft(s: Settlement): Craft | null {
  const seaTravel = s.mods[SEA_TRAVEL]!
  if (seaTravel <= 0) return null
  let reach = 0, quality = 0
  if (hasTech(s, 'rafts')) { reach = 45; quality = 0.35 }
  if (hasTech(s, 'sail')) { reach = 160; quality = 0.6 }
  if (hasTech(s, 'shipbuilding')) { reach = hasTech(s, 'sail') ? 550 : 250; quality = 1 }
  if (reach === 0) return null
  if (quality === 1) {
    if (hasTech(s, 'celestial_navigation')) { reach *= 2; quality *= 1.25 }
    if (hasTech(s, 'compass')) { reach *= 1.5; quality *= 1.2 }
    if (hasTech(s, 'steam_engine')) { reach *= 2; quality *= 2 }
  }
  return { mode: 'sea', reachKm: reach, kmPerDay: 15 + 25 * Math.min(3, seaTravel), quality }
}
/** On foot or mounted; rafts help across lakes and narrow water. */
export const landCraft = (s: Settlement): Craft => ({ mode: 'land', reachKm: hasTech(s, 'rafts') ? 45 : 0, kmPerDay: 12 * clamp(s.mods[LAND_TRAVEL]!, 0.5, 8), quality: 0.35 })
export const airCraft = (s: Settlement): Craft | null => (hasTech(s, 'flight') ? { mode: 'air', reachKm: Infinity, kmPerDay: 600, quality: 8 } : null)

const touchesLand = (p: Planet, cell: number): boolean => {
  for (let k = 0; k < MAX_NEIGHBORS; k++) {
    const n = p.grid.neighbors[cell * MAX_NEIGHBORS + k]!
    if (n >= 0 && p.water[n] === 0) return true
  }
  return false
}

/** East and north components of the direction from one cell to another. */
function heading(p: Planet, from: number, to: number): [east: number, north: number] {
  const g = p.grid.pos
  const x = g[from * 3]!, z = g[from * 3 + 2]!
  const dx = g[to * 3]! - x, dy = g[to * 3 + 1]! - g[from * 3 + 1]!, dz = g[to * 3 + 2]! - z
  const flat = Math.sqrt(x * x + z * z) || 1e-9
  const y = g[from * 3 + 1]!
  // Longitude is atan2(z, x), so east is the direction in which x turns toward z.
  return [(dz * x - dx * z) / flat, dy * flat - (y * (dx * x + dz * z)) / flat]
}
const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'] as const
export function direction(p: Planet, from: number, to: number): string {
  const [e, n] = heading(p, from, to)
  return COMPASS[((Math.round(atan2(e, n) / (PI / 4)) % 8) + 8) % 8]!
}

/** Picks a place to head for, preferring directions nobody at home can describe. -1 when everything in range is known. */
export function frontier(w: World, rng: Rng, map: KnowledgeMap, from: number, km: number, mode: Mode, bearings = 10, probes = 4): number {
  const p = w.planet, g = p.grid.pos
  const x = g[from * 3]!, y = g[from * 3 + 1]!, z = g[from * 3 + 2]!
  const flat = Math.sqrt(x * x + z * z) || 1e-9
  const base = rng.next() * TAU
  const weights = new Array<number>(bearings).fill(0), targets = new Array<number>(bearings).fill(from)
  for (let j = 1; j <= probes; j++) {
    const a = (km * j) / (probes * p.radiusKm), ca = cos(a), sa = sin(a)
    for (let i = 0; i < bearings; i++) {
      // Step along the great circle that leaves on this compass bearing (clockwise from north).
      const bearing = base + (i * TAU) / bearings
      const e = sin(bearing) * sa, n = cos(bearing) * sa
      const cell = nearestCell(p.grid, x * ca - (z / flat) * e - ((y * x) / flat) * n, y * ca + flat * n, z * ca + (x / flat) * e - ((y * z) / flat) * n, targets[i]!)
      targets[i] = cell
      if (!bitHas(map.cells, cell)) weights[i]!++
      // They know whether the first stretch suits their feet or their boat.
      else if (j === 1 && mode !== 'air' && isLand(p, cell) !== (mode === 'land')) weights[i]! -= 0.8 * probes
    }
  }
  const pick = rng.weighted(weights.map((v) => (v > 0 ? v * v : 0)))
  return pick < 0 ? -1 : targets[pick]!
}

export interface Trail { cells: number[]; km: number }
/** Ships put in at coasts but do not cross country. */
const MAX_PORTAGE = 2

/**
 * Walks or sails from `from` toward `target`, one cell at a time, choosing by direction, ease and curiosity, until the
 * range is used up, the target is reached or no way on is left. Open water is limited by the craft's reach.
 */
export function travel(w: World, rng: Rng, map: KnowledgeMap, craft: Craft, from: number, target: number, rangeKm: number): Trail {
  const p = w.planet, step = cellSizeKm(p)
  const { mode } = craft
  const sturdy = craft.quality >= 3
  const cells: number[] = []
  const seen = new Set([from])
  let c = from, spent = 0, leg = 0, portage = 0
  while (c !== target) {
    const [he, hn] = heading(p, c, target)
    const hl = Math.sqrt(he * he + hn * hn) || 1
    let best = -1, bestScore = -Infinity, bestCost = 1, bestLeg = 0
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const n = p.grid.neighbors[c * MAX_NEIGHBORS + k]!
      if (n < 0 || seen.has(n)) continue
      const dry = p.water[n] === 0
      let cost = 1, out = 0, aversion = 0
      if (mode !== 'air') {
        if (dry) {
          if (mode === 'sea') { if (portage >= MAX_PORTAGE) continue; aversion = 0.6 }
          else cost += EFFORT[p.biome[n]!]! + Math.abs(p.elevation[n]! - p.elevation[c]!) / 700
        } else {
          if (p.biome[n] === ICE && !sturdy) continue
          out = touchesLand(p, n) ? 0 : leg + step
          if (craft.reachKm <= 0 || out > craft.reachKm) continue
          if (mode === 'land') aversion = 0.8
        }
      }
      if (spent + step * cost > rangeKm) continue
      const [e, nn] = heading(p, c, n)
      const progress = (e * he + nn * hn) / (hl * (Math.sqrt(e * e + nn * nn) || 1))
      const score = 1.2 * progress + (bitHas(map.cells, n) ? 0 : 0.5) - 0.25 * (cost - 1) - aversion + 0.35 * rng.next()
      if (score > bestScore) { bestScore = score; best = n; bestCost = cost; bestLeg = out }
    }
    if (best < 0) break
    spent += step * bestCost
    leg = bestLeg
    portage = p.water[best] === 0 ? portage + 1 : 0
    seen.add(best)
    cells.push(best)
    c = best
  }
  return { cells, km: cells.length * step }
}

/** Longest stretch of open water on a path that ends at a shore, and where that shore is. */
export function longestCrossing(p: Planet, from: number, path: readonly number[]): { km: number; landfall: number; middle: number } {
  const step = cellSizeKm(p)
  let start = -1, best = { km: 0, landfall: -1, middle: -1 }
  path.forEach((c, i) => {
    const open = p.water[c] !== 0 && !touchesLand(p, c)
    if (open) { if (start < 0) start = i; return }
    if (start >= 0) {
      const km = (i - start + 1) * step
      if (km > best.km) best = { km, landfall: c, middle: path[(start + i) >> 1] ?? from }
      start = -1
    }
  })
  return best
}

/** Turns around the planet's axis along a path: about 1 or -1 after a full circle. */
export function windings(p: Planet, from: number, path: readonly number[]): number {
  let sum = 0, prev = p.grid.lon[from]!
  for (const c of path) {
    const lon = p.grid.lon[c]!
    let d = lon - prev
    if (d > PI) d -= TAU
    else if (d < -PI) d += TAU
    sum += d
    prev = lon
  }
  return sum / TAU
}

/** A sea route right around the world and back to port, or null when land or ice bars the way. */
export function roundTheWorld(w: World, rng: Rng, port: number): Trail | null {
  const p = w.planet, g = p.grid
  const turn = rng.chance(0.5) ? 1 : -1
  const cost = (_from: number, to: number): number => (to === port ? 1 : p.water[to] === 0 || p.water[to] === 3 || p.biome[to] === ICE ? Infinity : 1)
  const cells: number[] = []
  let from = port
  for (let third = 1; third <= 3; third++) {
    const to = third === 3 ? port : seaNear(p, g.lon[port]! + (turn * third * TAU) / 3, clamp(g.lat[port]!, -0.8, 0.8))
    const leg = to < 0 ? null : findPath(g, from, to, cost, 12000)
    if (!leg) return null
    cells.push(...leg.path)
    from = to
  }
  return Math.abs(windings(p, port, cells)) > 0.9 ? { cells, km: cells.length * cellSizeKm(p) } : null
}
/** Ice-free sea on a meridian, as close as possible to the wanted latitude. */
function seaNear(p: Planet, lon: number, lat: number): number {
  for (let i = 0; i < 12; i++) {
    const l = lat + (i % 2 === 0 ? 1 : -1) * Math.ceil(i / 2) * 0.17
    const c = nearestCell(p.grid, cos(l) * cos(lon), sin(l), cos(l) * sin(lon))
    if ((p.water[c] === 1 || p.water[c] === 2) && p.biome[c] !== ICE) return c
  }
  return -1
}

/** Neighbours and the path itself: everything a party passes close by, once each, in order. */
export function alongside(p: Planet, path: readonly number[]): Set<number> {
  const seen = new Set<number>()
  for (const c of path) {
    seen.add(c)
    eachNeighbor(p.grid, c, (n) => seen.add(n))
  }
  return seen
}
