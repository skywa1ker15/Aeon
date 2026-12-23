/** Spatial summaries the map needs: which settlement a place belongs to, crowding, and connected areas. */
import { bitHas, bitUnion } from '../../../sim/core/bitset.ts'
import { cellAreaKm2, isLand } from '../../../sim/core/geo.ts'
import { eachNeighbor, MAX_NEIGHBORS, type Grid } from '../../../sim/core/grid.ts'
import type { Settlement, World } from '../../../sim/types.ts'

export type Seen = (cell: number) => boolean
/** How far the culture, faith and language of a settlement are drawn into the country around it. */
export const REACH_KM = 110
/** Radius over which people are averaged for the density layer. */
export const DENSITY_KM = 80

export const livingSettlements = (w: World): Settlement[] => w.settlements.filter((s) => s.endedTick < 0 && s.population > 0)

const km = (w: World, a: number, b: number): number => {
  const p = w.planet.grid.pos, x = p[a * 3]! - p[b * 3]!, y = p[a * 3 + 1]! - p[b * 3 + 1]!, z = p[a * 3 + 2]! - p[b * 3 + 2]!
  return Math.sqrt(x * x + y * y + z * z) * w.planet.radiusKm
}

/** Settlement id nearest to every land cell within REACH_KM, spreading over land only; 0 = none. */
export function nearestSettlement(w: World): Uint32Array {
  const p = w.planet, g = p.grid
  const near = new Uint32Array(g.count), dist = new Float32Array(g.count).fill(REACH_KM), home = new Int32Array(g.count).fill(-1)
  const queue: number[] = []
  for (const s of livingSettlements(w)) { near[s.cell] = s.id; dist[s.cell] = 0; home[s.cell] = s.cell; queue.push(s.cell) }
  for (let i = 0; i < queue.length; i++) {
    const c = queue[i]!, from = home[c]!
    eachNeighbor(g, c, (n) => {
      if (home[n] === from || !isLand(p, n)) return
      const d = km(w, n, from)
      if (d < dist[n]!) { dist[n] = d; home[n] = from; near[n] = near[from]!; queue.push(n) }
    })
  }
  return near
}

/** People per 1,000 km2, averaged over DENSITY_KM with nearby places counting most. The total is preserved. */
export function peopleDensity(w: World): Float32Array {
  const p = w.planet, g = p.grid
  const values = new Float32Array(g.count), mark = new Uint32Array(g.count)
  const perCell = 1000 / cellAreaKm2(p)
  let stamp = 0
  for (const s of livingSettlements(w)) {
    stamp++
    mark[s.cell] = stamp
    const cells = [s.cell], weight = [1]
    let total = 1
    for (let i = 0; i < cells.length; i++) eachNeighbor(g, cells[i]!, (n) => {
      if (mark[n] === stamp || !isLand(p, n)) return
      mark[n] = stamp
      const d = km(w, n, s.cell) / DENSITY_KM
      if (d >= 1) return
      const k = (1 - d * d) ** 2
      cells.push(n); weight.push(k); total += k
    })
    for (let i = 0; i < cells.length; i++) values[cells[i]!]! += (s.population * weight[i]! * perCell) / total
  }
  return values
}

export interface Area { id: number; /** Cells in all parts together. */ total: number; /** Cells and middle of the largest connected part. */ size: number; cell: number }
/** Connected areas per category, largest part first for labels. Category 0 is skipped. */
export function areasOf(g: Grid, category: Uint32Array, seen: Seen): Map<number, Area> {
  const out = new Map<number, Area>()
  const done = new Uint8Array(g.count)
  const stack = new Int32Array(g.count)
  for (let c0 = 0; c0 < g.count; c0++) {
    const id = category[c0]!
    if (id === 0 || done[c0] || !seen(c0)) continue
    let n = 0, x = 0, y = 0, z = 0
    stack[n++] = c0
    done[c0] = 1
    for (let i = 0; i < n; i++) {
      const c = stack[i]!
      x += g.pos[c * 3]!; y += g.pos[c * 3 + 1]!; z += g.pos[c * 3 + 2]!
      for (let k = 0; k < MAX_NEIGHBORS; k++) {
        const o = g.neighbors[c * MAX_NEIGHBORS + k]!
        if (o >= 0 && !done[o] && category[o] === id && seen(o)) { done[o] = 1; stack[n++] = o }
      }
    }
    const area = out.get(id)
    if (area && area.size >= n) { area.total += n; continue }
    let cell = c0, best = -Infinity
    for (let i = 0; i < n; i++) {
      const c = stack[i]!, d = g.pos[c * 3]! * x + g.pos[c * 3 + 1]! * y + g.pos[c * 3 + 2]! * z
      if (d > best) { best = d; cell = c }
    }
    out.set(id, { id, total: (area?.total ?? 0) + n, size: n, cell })
  }
  return out
}

/** Every map that living civilizations and settlements keep. Members of a civilization share one. */
export function livingMaps(w: World): Uint32Array[] {
  const ids = new Set<number>()
  for (const x of w.civs) if (x.endedTick < 0) ids.add(x.mapId)
  for (const x of w.settlements) if (x.endedTick < 0) ids.add(x.mapId)
  return [...ids].flatMap((id) => { const m = w.maps.get(id); return m ? [m.cells] : [] })
}

/** Someone whose map can be looked at. `cells` has a bit for every cell they know, `ores` the ids of the deposits they know. */
export interface Viewer { key: string; cells: Uint32Array; ores: ReadonlySet<number>; name: string; civ: boolean; color: number; population: number }
export const EVERYONE = 'all'
/** All living peoples as one, then living civilizations and, separately, the most populous independent places that keep their own map. */
export function viewers(w: World): { everyone: Viewer | null; civs: Viewer[]; places: Viewer[]; placesTotal: number } {
  const maps = livingMaps(w), together = new Uint32Array(maps[0]?.length ?? 0)
  for (const m of maps) bitUnion(together, m)
  const oresOf = (id: number): ReadonlySet<number> => new Set(w.maps.get(id)?.ores)
  const found = new Set(w.maps.all().flatMap((m) => m.ores ?? []))
  const everyone = maps.length ? { key: EVERYONE, cells: together, ores: found, name: 'All living peoples', civ: false, color: 0xb4b2aa, population: w.people.count } : null
  const civs = w.civs.filter((c) => c.endedTick < 0 && w.maps.has(c.mapId))
    .map((c) => ({ key: `c${c.id}`, cells: w.maps.get(c.mapId)!.cells, ores: oresOf(c.mapId), name: c.name, civ: true, color: c.color, population: c.population }))
    .sort((a, b) => b.population - a.population)
  const places = livingSettlements(w).filter((s) => s.civId === 0 && w.maps.has(s.mapId))
    .map((s) => ({ key: `s${s.id}`, cells: w.maps.get(s.mapId)!.cells, ores: oresOf(s.mapId), name: s.name, civ: false, color: 0xb4b2aa, population: s.population }))
    .sort((a, b) => b.population - a.population)
  return { everyone, civs, places: places.slice(0, 80), placesTotal: places.length }
}

/** Cells are nearly equal in size, so shares of cells are shares of area. */
export interface Knowledge { planet: number; land: number }
export function knowledgeOf(w: World, bits: Uint32Array): Knowledge {
  let all = 0, land = 0, lands = 0
  for (let c = 0; c < w.planet.grid.count; c++) {
    const dry = isLand(w.planet, c)
    if (dry) lands++
    if (bitHas(bits, c)) { all++; if (dry) land++ }
  }
  return { planet: all / w.planet.grid.count, land: lands ? land / lands : 0 }
}
export interface Comparison { both: number; onlyA: number; onlyB: number; neither: number }
export function compareMaps(w: World, x: Uint32Array, y: Uint32Array): Comparison {
  const n = w.planet.grid.count
  let both = 0, onlyA = 0, onlyB = 0
  for (let c = 0; c < n; c++) {
    const ka = bitHas(x, c), kb = bitHas(y, c)
    if (ka && kb) both++; else if (ka) onlyA++; else if (kb) onlyB++
  }
  return { both: both / n, onlyA: onlyA / n, onlyB: onlyB / n, neither: (n - both - onlyA - onlyB) / n }
}
