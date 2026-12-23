/** Knowledge maps: one bitset per civ or independent settlement. Creation, growth, sharing and forgetting. */
import { bitCount, bitEach, bitHas, bitUnion, popcount32 } from '../../core/bitset.ts'
import { cellSizeKm } from '../../core/geo.ts'
import { cellsWithin, disc, MAX_NEIGHBORS } from '../../core/grid.ts'
import { cos } from '../../core/dmath.ts'
import type { Deposit, KnowledgeMap, Settlement, SimContext, World } from '../../types.ts'
import { hasTech } from '../technology.ts'

const NEIGHBOR_SLOTS = [0, 1, 2, 3, 4, 5] as const

export function createMap(w: World): KnowledgeMap {
  return w.maps.create((id) => ({ id, cells: new Uint32Array(Math.ceil(w.planet.grid.count / 32)), count: 0, ores: [] }))
}

export const knows = (w: World, mapId: number, cell: number): boolean => {
  const m = w.maps.get(mapId)
  return !!m && bitHas(m.cells, cell)
}

/** Share of the whole planet a map covers, 0..1. */
export const explorationShare = (w: World, mapId: number): number => (w.maps.get(mapId)?.count ?? 0) / w.planet.grid.count

function mark(m: KnowledgeMap, cell: number): number {
  const word = cell >>> 5, bit = 1 << (cell & 31)
  if (m.cells[word]! & bit) return 0
  m.cells[word]! |= bit
  m.count++
  return 1
}

/** Neighbour-of-neighbour recursion: revisits cells, but allocates nothing and is quick for the small rings used every season. */
function spread(m: KnowledgeMap, neighbors: Int32Array, cell: number, rings: number): number {
  let n = mark(m, cell)
  if (rings > 0) for (const k of NEIGHBOR_SLOTS) {
    const next = neighbors[cell * MAX_NEIGHBORS + k]!
    if (next >= 0) n += spread(m, neighbors, next, rings - 1)
  }
  return n
}

/** Marks cells within `rings` of `cell` as known; returns how many were new. */
export function reveal(w: World, mapId: number, cell: number, rings: number): number {
  const m = w.maps.get(mapId)
  if (!m || cell < 0) return 0
  const g = w.planet.grid
  if (rings <= 3) return spread(m, g.neighbors, cell, rings)
  let n = 0
  for (const c of cellsWithin(g, cell, rings)) n += mark(m, c)
  return n
}

// ───────── buried resources
/** Position of a deposit id in the ascending list, or where it belongs. */
function slotOf(ores: readonly number[], id: number): number {
  let lo = 0, hi = ores.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (ores[mid]! < id) lo = mid + 1; else hi = mid }
  return lo
}
/** True when the people who use a map know that the deposit is there. */
export function knowsDeposit(w: World, mapId: number, id: number): boolean {
  const ores = w.maps.get(mapId)?.ores
  return !!ores && ores[slotOf(ores, id)] === id
}
/** The people who use a map learn of a deposit and where it lies. False when they already knew. */
export function noteDeposit(w: World, mapId: number, d: Deposit): boolean {
  const m = w.maps.get(mapId)
  if (!m) return false
  const ores = (m.ores ??= []), at = slotOf(ores, d.id)
  if (ores[at] === d.id) return false
  ores.splice(at, 0, d.id)
  mark(m, d.cell)
  d.discovered = true
  return true
}
/** Everyone who has the place on their map learns of a deposit. */
export function announceDeposit(w: World, d: Deposit): void {
  d.discovered = true
  for (const m of w.maps) if (bitHas(m.cells, d.cell)) noteDeposit(w, m.id, d)
}
/** Tells the users of one map about the deposits another people knows, as far as `where` allows. */
export function shareDeposits(w: World, from: KnowledgeMap, to: KnowledgeMap, where: (cell: number) => boolean = () => true): void {
  // Both lists ascend, so what is known already is passed over in step.
  const told = from.ores ?? [], known = to.ores ?? []
  let at = 0
  for (let i = 0; i < told.length; i++) {
    const id = told[i]!
    while (at < known.length && known[at]! < id) at++
    if (known[at] === id) continue
    const d = w.planet.deposits.get(id)
    if (d && where(d.cell)) noteDeposit(w, to.id, d)
  }
}

/** Everyone on `map` has now met the people of this culture. False when they already had. */
export function rememberPeople(map: KnowledgeMap, cultureId: number): boolean {
  if (map.met?.includes(cultureId)) return false
  ;(map.met ??= []).push(cultureId)
  return true
}

/** Copies everything one map knows into another; returns how many cells were new to it. */
export function shareMap(ctx: SimContext, fromMapId: number, toMapId: number): number {
  const from = ctx.w.maps.get(fromMapId), to = ctx.w.maps.get(toMapId)
  if (!from || !to || from === to) return 0
  const before = to.count
  bitUnion(to.cells, from.cells)
  to.count = bitCount(to.cells)
  for (const culture of from.met ?? []) rememberPeople(to, culture)
  shareDeposits(ctx.w, from, to)
  return to.count - before
}

/** A new map holding the same knowledge, for a people that splits off. */
export function copyMap(w: World, mapId: number): KnowledgeMap {
  const from = w.maps.get(mapId), to = createMap(w)
  if (!from) return to
  to.cells.set(from.cells)
  to.count = from.count
  if (from.met) to.met = [...from.met]
  if (from.ores) to.ores = [...from.ores]
  return to
}

/** Passes on only what lies within `rings` of `cell`, the way a traveller describes home. */
export function shareAround(w: World, fromMapId: number, toMapId: number, cell: number, rings: number): number {
  const from = w.maps.get(fromMapId), to = w.maps.get(toMapId)
  if (!from || !to || from === to) return 0
  let n = 0
  const around = disc(w.planet.grid, cell, rings)
  for (let i = 0; i < around.length; i++) if (bitHas(from.cells, around[i]!)) n += mark(to, around[i]!)
  if (from.ores?.length) shareDeposits(w, from, to, (c) => around.includes(c))
  return n
}

/** One chart: every `sheets`-th word of the bitset, starting at `sheet`. Counts what is new, and copies it when `copy` is set. */
export function chart(from: KnowledgeMap, to: KnowledgeMap, sheet: number, sheets: number, copy: boolean): number {
  let n = 0
  for (let i = sheet; i < from.cells.length; i += sheets) {
    const news = from.cells[i]! & ~to.cells[i]!
    if (news === 0) continue
    n += popcount32(news)
    if (copy) to.cells[i]! |= news
  }
  if (copy) to.count += n
  return n
}

/** Satellites see everything. Returns how many cells were new. */
export function revealAll(w: World, mapId: number): number {
  const m = w.maps.get(mapId)
  const total = w.planet.grid.count
  if (!m || m.count === total) return 0
  const news = total - m.count
  m.cells.fill(0xffffffff)
  if (total & 31) m.cells[m.cells.length - 1] = 2 ** (total & 31) - 1
  m.count = total
  return news
}

/** The map a settlement draws on: its civ's when it belongs to one. */
export function mapOf(w: World, s: Settlement): number {
  const civ = s.civId ? w.civs.get(s.civId) : undefined
  return civ && civ.endedTick < 0 && w.maps.has(civ.mapId) ? civ.mapId : s.mapId
}

/**
 * Keeps the rule "one map per civ, one per independent settlement": newcomers bring their map into the civ, places that
 * left keep a copy, and maps nobody uses any more are forgotten. Returns the living holders of each map.
 */
export function reconcileMaps(ctx: SimContext): Map<number, Settlement[]> {
  const { w } = ctx
  const holders = new Map<number, Settlement[]>()
  for (const civ of ctx.civs()) {
    if (!w.maps.has(civ.mapId)) civ.mapId = createMap(w).id
    else if (holders.has(civ.mapId)) civ.mapId = copyMap(w, civ.mapId).id
    holders.set(civ.mapId, [])
  }
  for (const s of ctx.settlements()) {
    const civ = s.civId ? w.civs.get(s.civId) : undefined
    if (civ && civ.endedTick < 0) {
      if (s.mapId !== civ.mapId) { shareMap(ctx, s.mapId, civ.mapId); s.mapId = civ.mapId }
      holders.get(civ.mapId)!.push(s)
      continue
    }
    if (!w.maps.has(s.mapId)) s.mapId = createMap(w).id
    else if (holders.has(s.mapId)) s.mapId = copyMap(w, s.mapId).id
    holders.set(s.mapId, [s])
  }
  for (const m of w.maps.filter((x) => !holders.has(x.id))) w.maps.remove(m.id)
  return holders
}

/** Each part of a map is reviewed once in this many years, so far country fades over generations. */
const FADE_SLICES = 16
/** Land this close to a living home is walked often enough never to be forgotten. */
const LIVING_MEMORY_KM = 220

/**
 * Far country that nobody has drawn or written down drops out of memory from the edges inwards. Charts or writing halve
 * the loss, both together stop it.
 */
export function fade(ctx: SimContext, m: KnowledgeMap, homes: readonly Settlement[]): number {
  const { w } = ctx
  const kept = (homes.some((s) => hasTech(s, 'cartography')) ? 1 : 0) + (homes.some((s) => hasTech(s, 'writing')) ? 1 : 0)
  if (kept === 2 || homes.length === 0) return 0
  const g = w.planet.grid, pos = g.pos
  const near = cos(Math.min(3, (LIVING_MEMORY_KM + cellSizeKm(w.planet)) / w.planet.radiusKm))
  const rng = ctx.rng(`fade:${m.id}`)
  const chance = kept === 1 ? 0.2 : 0.4
  const lost: number[] = []
  for (let i = ctx.year % FADE_SLICES; i < m.cells.length; i += FADE_SLICES) bitEach(m.cells, (bit) => {
    const c = bit + i * 32
    let edge = false
    for (const k of NEIGHBOR_SLOTS) {
      const n = g.neighbors[c * MAX_NEIGHBORS + k]!
      if (n >= 0 && !bitHas(m.cells, n)) { edge = true; break }
    }
    if (!edge || !rng.chance(chance)) return
    for (const s of homes) {
      if (pos[c * 3]! * pos[s.cell * 3]! + pos[c * 3 + 1]! * pos[s.cell * 3 + 1]! + pos[c * 3 + 2]! * pos[s.cell * 3 + 2]! > near) return
    }
    lost.push(c)
  }, i, 1)
  for (const c of lost) m.cells[c >>> 5]! &= ~(1 << (c & 31))
  m.count -= lost.length
  // What lay in forgotten country is forgotten with it.
  if (lost.length > 0 && m.ores?.length) m.ores = m.ores.filter((id) => bitHas(m.cells, w.planet.deposits.get(id)?.cell ?? 0))
  return lost.length
}
