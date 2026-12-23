/** Spatial summaries the map needs: which settlement a place belongs to, crowding, and connected areas. */
import { bitHas } from '../../../sim/core/bitset.ts'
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

/** Someone whose map can be looked at. */
export interface Viewer { key: string; mapId: number; name: string; civ: boolean; color: number; population: number }
/** Living civilizations and, separately, the most populous independent places that keep their own map. */
export function viewers(w: World): { civs: Viewer[]; places: Viewer[]; placesTotal: number } {
  const civs = w.civs.filter((c) => c.endedTick < 0 && w.maps.has(c.mapId))
    .map((c) => ({ key: `c${c.id}`, mapId: c.mapId, name: c.name, civ: true, color: c.color, population: c.population }))
    .sort((a, b) => b.population - a.population)
  const places = livingSettlements(w).filter((s) => s.civId === 0 && w.maps.has(s.mapId))
    .map((s) => ({ key: `s${s.id}`, mapId: s.mapId, name: s.name, civ: false, color: 0xb4b2aa, population: s.population }))
    .sort((a, b) => b.population - a.population)
  return { civs, places: places.slice(0, 80), placesTotal: places.length }
}

/** Cells are nearly equal in size, so shares of cells are shares of area. */
export interface Knowledge { planet: number; land: number }
export function knowledgeOf(w: World, mapId: number): Knowledge {
  const bits = w.maps.get(mapId)?.cells
  if (!bits) return { planet: 0, land: 0 }
  let all = 0, land = 0, lands = 0
  for (let c = 0; c < w.planet.grid.count; c++) {
    const dry = isLand(w.planet, c)
    if (dry) lands++
    if (bitHas(bits, c)) { all++; if (dry) land++ }
  }
  return { planet: all / w.planet.grid.count, land: lands ? land / lands : 0 }
}
export interface Comparison { both: number; onlyA: number; onlyB: number; neither: number }
export function compareMaps(w: World, a: number, b: number): Comparison {
  const x = w.maps.get(a)?.cells, y = w.maps.get(b)?.cells
  const n = w.planet.grid.count
  let both = 0, onlyA = 0, onlyB = 0
  for (let c = 0; c < n; c++) {
    const ka = !!x && bitHas(x, c), kb = !!y && bitHas(y, c)
    if (ka && kb) both++; else if (ka) onlyA++; else if (kb) onlyB++
  }
  return { both: both / n, onlyA: onlyA / n, onlyB: onlyB / n, neither: (n - both - onlyA - onlyB) / n }
}
