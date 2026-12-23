/** Seas: which cells lie under water, and how the ocean divides into named basins. */
import { WATER_LAKE, WATER_NONE, WATER_OCEAN, WATER_SEA } from '../../constants.ts'
import { MAX_NEIGHBORS, type Grid } from '../../core/grid.ts'
import type { Planet } from '../../types.ts'
import { components } from '../fields.ts'
import { isSea, kindOf, maxLakeCells, ringsFrom } from './shared.ts'

/** Basins above this share of the planet are oceans, smaller ones seas. */
const OCEAN_SHARE = 0.035
/** Two waters are one basin when the passage between them is at least this wide compared with the smaller one. */
const OPEN_PASSAGE = 0.62

export interface SeaBasin { cells: number[]; ocean: boolean }

/**
 * Splits the sea into basins at straits and narrows. Cells join from the middle of the widest waters towards the
 * shores; where two growing basins meet, they merge only if the opening between them is wide or one of them is tiny.
 */
export const seaBasins = (p: Planet): SeaBasin[] => basinsOf(p.grid, (c) => isSea(p.water[c]!))
/** The same for any coastline: `wet` tells which cells the sea covers. */
export function basinsOf(g: Grid, wet: (c: number) => boolean): SeaBasin[] {
  const n = g.count
  const width = ringsFrom(g, (c) => !wet(c))
  const byWidth: number[][] = []
  for (let c = 0; c < n; c++) if (width[c]! > 0) (byWidth[width[c]!] ??= []).push(c)
  const parent = new Int32Array(n).fill(-1), size = new Int32Array(n), peak = new Int16Array(n)
  const root = (c: number): number => {
    while (parent[c] !== c) { parent[c] = parent[parent[c]!]!; c = parent[c]! }
    return c
  }
  const small = Math.max(4, n * 0.004)
  const join = (a: number, b: number): number => {
    const [big, little] = size[a]! >= size[b]! ? [a, b] : [b, a]
    parent[little] = big
    size[big]! += size[little]!
    peak[big] = Math.max(peak[big]!, peak[little]!)
    return big
  }
  for (let w = byWidth.length - 1; w > 0; w--) for (const c of byWidth[w] ?? []) {
    let mine = -1
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const o = g.neighbors[c * MAX_NEIGHBORS + k]!
      if (o < 0 || parent[o] === -1) continue
      const r = root(o)
      if (mine === -1) { mine = r; continue }
      if (r === mine) continue
      const open = w >= OPEN_PASSAGE * Math.min(peak[r]!, peak[mine]!)
      if (open || Math.min(size[r]!, size[mine]!) < small) mine = join(mine, r)
      else if (peak[r]! > peak[mine]!) mine = r
    }
    if (mine === -1) { parent[c] = c; size[c] = 1; peak[c] = w } else { parent[c] = mine; size[mine]!++ }
  }
  const groups = new Map<number, number[]>()
  for (let c = 0; c < n; c++) {
    if (parent[c] === -1) continue
    const r = root(c), list = groups.get(r)
    if (list) list.push(c)
    else groups.set(r, [c])
  }
  const basins = [...groups.values()].sort((a, b) => b.length - a.length || a[0]! - b[0]!)
  return basins.map((cells, i) => ({ cells, ocean: i === 0 || cells.length >= n * OCEAN_SHARE }))
}

/**
 * Applies elevation and sea level to `water` and returns the cells that changed between land, lake and sea. A low basin floods only
 * when it touches the sea; one that is cut off from the sea becomes a lake. On a planet without water yet, every large
 * basin below sea level fills.
 */
export function floodSeas(p: Planet): number[] {
  const g = p.grid, n = g.count
  let anySea = false, changed = false
  for (let c = 0; c < n && !(anySea && changed); c++) {
    const sea = isSea(p.water[c]!)
    if (sea) anySea = true
    if (sea !== p.elevation[c]! < p.seaLevel) changed = changed || sea || touchesSea(p, c)
  }
  if (anySea && !changed) return []

  const pools = components(g, (c) => p.elevation[c]! < p.seaLevel).sort((a, b) => b.length - a.length || a[0]! - b[0]!)
  const before = p.water.slice()
  for (let c = 0; c < n; c++) if (isSea(p.water[c]!)) p.water[c] = WATER_NONE
  pools.forEach((cells, i) => {
    const large = i === 0 || cells.length > maxLakeCells(g)
    if (anySea ? !cells.some((c) => isSea(before[c]!)) : !large) return
    for (const c of cells) p.water[c] = large ? WATER_OCEAN : WATER_LAKE
  })
  for (const b of seaBasins(p)) if (!b.ocean) for (const c of b.cells) p.water[c] = WATER_SEA
  const flipped: number[] = []
  for (let c = 0; c < n; c++) if (kindOf(before[c]!) !== kindOf(p.water[c]!)) flipped.push(c)
  return flipped
}

function touchesSea(p: Planet, c: number): boolean {
  for (let k = 0; k < MAX_NEIGHBORS; k++) {
    const o = p.grid.neighbors[c * MAX_NEIGHBORS + k]!
    if (o >= 0 && isSea(p.water[o]!)) return true
  }
  return false
}
