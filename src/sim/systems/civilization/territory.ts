/** Who controls which land. Influence spreads from every settlement over terrain and the nearest reach wins. */
import type { Civ, HistoricalEvent, Planet, Settlement, SimContext, World } from '../../types.ts'
import type { Biome, CivKind, SettlementKind } from '../../constants.ts'
import { BIOMES, TICKS_PER_YEAR } from '../../constants.ts'
import { MAX_NEIGHBORS } from '../../core/grid.ts'
import { cellAreaKm2, cellSizeKm } from '../../core/geo.ts'
import { fmt, headcount, members, mod, plural, polity, recentCause } from './shared.ts'

const SIZE: Record<SettlementKind, number> = { band: 0.75, camp: 0.85, village: 1, town: 1.2, city: 1.4, metropolis: 1.6 }
const REACH: Record<CivKind, number> = { tribe: 0.9, chiefdom: 1, city_state: 1.15, kingdom: 1.1, state: 1.25, empire: 1.25, federation: 1.2, league: 1 }
const MAX_REACH_KM = 320

/** Travel cost in km over flat open ground that a settlement can still hold. */
export function reachKm(s: Settlement, civ: Civ | undefined): number {
  const people = 20 + 2.2 * Math.sqrt(s.population)
  const roads = (0.8 + 0.2 * mod(s, 'land_travel')) * (0.9 + 0.1 * mod(s, 'communication'))
  const order = civ ? REACH[civ.kind] * (civ.capitalId === s.id ? 1.2 : 1) : 0.6
  return Math.min(MAX_REACH_KM, people * SIZE[s.kind] * roads * order)
}

/** Difficulty of crossing one cell relative to open ground. */
const GOING: Partial<Record<Biome, number>> = {
  ice: 3, tundra: 1.5, boreal_forest: 1.25, temperate_forest: 1.15, temperate_rainforest: 1.35, tropical_forest: 1.5, desert: 1.7, wetland: 1.5, alpine: 2.4,
}
const GOING_BY_CODE = BIOMES.map((b) => GOING[b] ?? 1)
const GREAT_RIVER = 50

/** Cost of stepping between neighbours, in cells; Infinity when the water cannot be crossed. */
function stepCost(p: Planet, from: number, to: number, seaTravel: number): number {
  if (p.water[to] !== 0) return seaTravel > 0 ? 3 / (0.5 + seaTravel) : Infinity
  const climb = Math.abs(p.elevation[to]! - p.elevation[from]!) / 1500
  return GOING_BY_CODE[p.biome[to]!]! + 2.5 * climb + (p.river[to]! > GREAT_RIVER ? 0.6 : 0) + (p.water[from] !== 0 ? 0.3 : 0)
}

/** Cells per source and sources per level in a packed frontier entry: share of reach (20 bits), source (12), cell (18). */
const CELLS = 2 ** 18, SOURCES = 2 ** 12, LEVELS = 2 ** 20
const pack = (share: number, source: number, cell: number): number => (Math.floor(share * LEVELS) * SOURCES + source) * CELLS + cell

/** Binary heap of packed entries: nearest first, then the older settlement, then the lower cell. */
function heapPush(h: number[], x: number): void {
  let i = h.push(x) - 1
  while (i > 0) {
    const up = (i - 1) >> 1
    if (h[up]! <= x) break
    h[i] = h[up]!
    i = up
  }
  h[i] = x
}
function heapPop(h: number[]): number {
  const top = h[0]!, x = h.pop()!, n = h.length
  if (n === 0) return top
  let i = 0
  for (;;) {
    let c = 2 * i + 1
    if (c >= n) break
    if (c + 1 < n && h[c + 1]! < h[c]!) c++
    if (h[c]! >= x) break
    h[i] = h[c]!
    i = c
  }
  h[i] = x
  return top
}

/** Civs bound by a border settlement, each with the partners whose side of the line it has sworn to respect. */
function swornBorders(w: World): Map<number, Set<number>> {
  const out = new Map<number, Set<number>>()
  for (const t of w.treaties) {
    if (t.kind !== 'border' || t.endedTick >= 0 || !t.members.every((id) => (w.civs.get(id)?.endedTick ?? 0) < 0)) continue
    for (const a of t.members) for (const b of t.members) {
      if (a === b) continue
      const partners = out.get(a)
      if (partners) partners.add(b)
      else out.set(a, new Set([b]))
    }
  }
  return out
}

/**
 * The only writer of planet.owner. A multi-source Dijkstra in which every settlement spends its own
 * reach: a cell goes to whoever has used the smaller share of it. Settled independents hold their
 * own fields against their neighbours but are not owners; open water is crossed, never owned.
 * Civs with a border settlement do not enter the land the other held before, however far they reach:
 * what the partner can no longer fill stays its own as long as the treaty is all that keeps the other side out.
 */
export function recomputeTerritory(ctx: SimContext): void {
  const { w } = ctx
  const p = w.planet
  const { neighbors, count } = p.grid
  const cellKm = cellSizeKm(p)
  const earlier = p.owner.slice(), borders = swornBorders(w)
  /** Partner by treaty on whose land a settlement stands, or 0. */
  const host = (s: Settlement): number => (borders.get(s.civId)?.has(earlier[s.cell]!) ? earlier[s.cell]! : 0)
  // A band camping on a partner's land is a guest there and claims none of it.
  const sources = ctx.settlements().filter((s) => (s.civId > 0 || !s.mobile) && !(s.mobile && host(s)))
  const sworn = sources.map((s) => borders.get(s.civId))
  // A town that has changed hands brings its land along, so the old line does not bind it the first time.
  const ceded = sources.map((s) => (w.tick - (s.arrivedTick ?? s.foundedTick) > TICKS_PER_YEAR ? host(s) : 0))
  const reach = sources.map((s) => reachKm(s, w.civs.get(s.civId)) / cellKm)
  const sea = sources.map((s) => mod(s, 'sea_travel'))
  const spent = new Float32Array(count).fill(2)
  const taken = new Uint8Array(count)
  const cells = new Map<number, number>()
  const frontier: number[] = [], barred: number[] = []
  p.owner.fill(0)
  p.ownerStale = false
  sources.forEach((s, i) => { spent[s.cell] = 0; heapPush(frontier, pack(0, i, s.cell)) })
  /** Empties the frontier. `kept` = over land a treaty holds for the partner, which stays the partner's. */
  const spread = (kept: boolean): void => {
    while (frontier.length > 0) {
      const entry = heapPop(frontier), cell = entry % CELLS
      if (taken[cell]) continue
      const i = Math.floor(entry / CELLS) % SOURCES
      taken[cell] = 1
      const civId = kept ? earlier[cell]! : sources[i]!.civId
      if (civId && p.water[cell] === 0) {
        p.owner[cell] = civId
        cells.set(civId, (cells.get(civId) ?? 0) + 1)
      }
      for (let k = 0; k < MAX_NEIGHBORS; k++) {
        const n = neighbors[cell * MAX_NEIGHBORS + k]!
        if (n < 0 || taken[n] || (kept && earlier[n] !== civId)) continue
        const next = spent[cell]! + stepCost(p, cell, n, sea[i]!) / reach[i]!
        if (next > 1 || next >= spent[n]!) continue
        if (!kept && sworn[i]?.has(earlier[n]!) && earlier[n] !== ceded[i]) { barred.push(n, next, i); continue }
        spent[n] = next
        heapPush(frontier, pack(next, i, n))
      }
    }
  }
  spread(false)
  // Land that only the treaty kept a civ out of, and that nobody else took, still belongs to its partner.
  for (let b = 0; b < barred.length; b += 3) {
    const n = barred[b]!, share = barred[b + 1]!
    if (taken[n] || share >= spent[n]!) continue
    spent[n] = share
    heapPush(frontier, pack(share, barred[b + 2]!, n))
  }
  spread(true)
  const cellArea = cellAreaKm2(p)
  for (const civ of ctx.civs()) {
    const before = civ.area
    civ.area = Math.round((cells.get(civ.id) ?? 0) * cellArea)
    if (before > 0) noteChange(ctx, civ, before)
  }
}

/** Territory events that report an area are results, not reasons. */
const isTransfer = (e: HistoricalEvent): boolean => e.data['after'] === undefined
/** Areas in km2 whose first crossing is worth recording. */
const MILESTONES = [100_000, 250_000, 500_000, 1_000_000, 2_000_000]
function noteChange(ctx: SimContext, civ: Civ, before: number): void {
  const now = civ.area
  const reached = MILESTONES.findLast((m) => before < m && now >= m)
  if (reached) {
    const list = members(ctx, civ)
    const why = recentCause(ctx, ['civ_merged', 'peace', 'occupation', 'territory', 'settlement_founded'], 10, [civ.id], [], isTransfer)
    ctx.emit({
      type: 'territory', importance: reached >= 500_000 ? 3 : 2, title: `${civ.name} grew past ${fmt(reached)} square km`,
      description: `The ${polity(civ)} now controls ${fmt(now)} square km around ${plural(list.length, 'settlement')} with ${plural(headcount(list), 'person', 'people')}, up from ${fmt(before)}.`,
      cause: why ? why.title : `${plural(list.length, 'settlement')} with ${plural(headcount(list), 'person', 'people')} now reach that far`,
      causes: why ? [why.id] : [], civs: [civ.id], settlements: [civ.capitalId], cell: ctx.w.settlements.get(civ.capitalId)?.cell, data: { before, after: now },
      key: `territory:${civ.id}:${reached}`, keyYears: 200,
    })
  } else if (before >= 30_000 && now < before * 0.65) {
    const why = recentCause(ctx, ['civ_split', 'territory', 'peace', 'occupation', 'settlement_destroyed', 'settlement_abandoned', 'famine', 'epidemic', 'pandemic'], 10, [civ.id], [], isTransfer)
    ctx.emit({
      type: 'territory', importance: before >= 250_000 ? 3 : 2, title: `${civ.name} lost ${fmt(before - now)} square km`,
      description: `The ${polity(civ)} controlled ${fmt(before)} square km and now holds ${fmt(now)}.`,
      cause: why ? why.title : 'Fewer people live in its settlements and its reach has shrunk',
      causes: why ? [why.id] : [], civs: [civ.id], settlements: [civ.capitalId], cell: ctx.w.settlements.get(civ.capitalId)?.cell, data: { before, after: now },
      key: `territory:loss:${civ.id}`, keyYears: 10,
    })
  }
}
