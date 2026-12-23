/** Finds the places worth a name: continents, seas, great rivers, ranges, deserts, peaks. Names come later, from the people who map them. */
import { WATER_LAKE, WATER_NONE } from '../../constants.ts'
import { MAX_NEIGHBORS } from '../../core/grid.ts'
import type { GeoFeature, Planet } from '../../types.ts'
import { blur, chord, components } from '../fields.ts'
import { BIOME, innermost, isSea } from './shared.ts'
import { seaBasins } from './water.ts'

/** A feature with the cells it covers, needed to carry names over when the map changes. */
export interface FoundFeature { feature: GeoFeature; cells: number[] }

/** Limits per kind keep the list to places a map would label. */
const LIMIT = { island: 40, lake: 40, river: 30, mountains: 24, desert: 16, forest: 24, peak: 14 } as const
/** Landmasses above this share of the planet are continents. */
const CONTINENT_SHARE = 0.012

/**
 * `size` is a cell count for areas, the length in cells for rivers, and metres above the sea for peaks and volcanoes.
 * `cell` is the middle of an area, the mouth of a river, the summit of a peak.
 */
export function findFeatures(p: Planet): FoundFeature[] {
  const g = p.grid, n = g.count
  const out: FoundFeature[] = []
  const add = (kind: GeoFeature['kind'], cells: number[], cell = innermost(g, cells), size = cells.length): void => {
    out.push({ feature: { kind, name: '', cell, size, namedByCulture: 0 }, cells })
  }
  const largest = (groups: number[][], min: number, limit: number): number[][] =>
    groups.filter((x) => x.length >= min).sort((a, b) => b.length - a.length || a[0]! - b[0]!).slice(0, limit)
  const height = (c: number): number => Math.round(p.elevation[c]! - p.seaLevel)

  const lands = largest(components(g, (c) => !isSea(p.water[c]!)), 1, n)
  lands.forEach((cells, i) => { if (i === 0 || cells.length >= n * CONTINENT_SHARE) add('continent', cells) })
  for (const cells of lands.slice(1).filter((x) => x.length < n * CONTINENT_SHARE).slice(0, LIMIT.island)) add('island', cells)
  for (const b of seaBasins(p)) if (b.ocean || b.cells.length >= n * 0.0015) add(b.ocean ? 'ocean' : 'sea', b.cells)
  for (const cells of largest(components(g, (c) => p.water[c] === WATER_LAKE), 1, LIMIT.lake)) add('lake', cells)
  for (const stem of mainRivers(p, LIMIT.river)) add('river', stem, stem[0]!)

  // Ranges stand well above the country around them; plateaus alone do not count.
  const around = new Float32Array(n)
  for (let c = 0; c < n; c++) around[c] = Math.max(0, height(c))
  const own = around.slice()
  blur(g, own, 1)
  blur(g, around, Math.round((g.level * g.level) / 3))
  const range = (c: number): boolean => p.water[c] === WATER_NONE && own[c]! > 900 && own[c]! > around[c]! + 160
  const small = Math.max(2, Math.round(n / 4500))
  for (const cells of largest(components(g, range), small, LIMIT.mountains)) add('mountains', cells)
  for (const cells of largest(components(g, (c) => p.biome[c] === BIOME.desert), small * 2, LIMIT.desert)) add('desert', cells)
  const wood = (c: number): number => {
    const b = p.biome[c]!
    return b === BIOME.tropical_forest ? 1 : b === BIOME.boreal_forest ? 2 : b === BIOME.temperate_forest || b === BIOME.temperate_rainforest ? 3 : 0
  }
  for (const cells of largest(components(g, (c) => wood(c) > 0, (a, b) => wood(a) === wood(b)), small * 3, LIMIT.forest)) add('forest', cells)

  const summits: number[] = []
  const high: number[] = []
  for (let c = 0; c < n; c++) if (p.water[c] === WATER_NONE && height(c) > 1200) high.push(c)
  high.sort((a, b) => p.elevation[b]! - p.elevation[a]! || a - b)
  for (const c of high) {
    if (summits.length >= LIMIT.peak) break
    if (summits.some((s) => chord(g, s, c) < 0.12)) continue
    summits.push(c)
    add('peak', [c], c, height(c))
  }
  for (const v of p.volcanoes) if (p.water[v.cell] === WATER_NONE) add('volcano', [v.cell], v.cell, height(v.cell))
  return out
}

/** Main stems from mouth to source, largest discharge first. At each fork the greater branch keeps the name. */
export function mainRivers(p: Planet, limit: number): number[][] {
  const g = p.grid, n = g.count
  const enough = 12
  const mouths: number[] = []
  for (let c = 0; c < n; c++) {
    if (p.river[c]! < enough) continue
    const to = p.downstream[c]!
    if (to < 0 || p.water[to] !== WATER_NONE) mouths.push(c)
  }
  mouths.sort((a, b) => p.river[b]! - p.river[a]! || a - b)
  const stems: number[][] = []
  for (const mouth of mouths) {
    const stem = [mouth]
    for (let c = mouth; ;) {
      let up = -1
      for (let k = 0; k < MAX_NEIGHBORS; k++) {
        const o = g.neighbors[c * MAX_NEIGHBORS + k]!
        if (o >= 0 && p.downstream[o] === c && p.water[o] === WATER_NONE && p.river[o]! > (up < 0 ? 0 : p.river[up]!)) up = o
      }
      if (up < 0) break
      stem.push(up)
      c = up
    }
    if (stem.length >= 3) stems.push(stem)
    if (stems.length >= limit) break
  }
  return stems
}

/** The new list of features under the names people already use. Named places too small to be found again stay as long as their ground does. */
export function carryNames(old: readonly GeoFeature[], found: readonly FoundFeature[], p: Planet): GeoFeature[] {
  const family = (kind: GeoFeature['kind']): string =>
    kind === 'island' || kind === 'continent' ? 'land' : kind === 'sea' || kind === 'ocean' ? 'sea' : kind
  const stands = (f: GeoFeature): boolean => {
    const water = p.water[f.cell]!
    return family(f.kind) === 'sea' ? isSea(water) : f.kind === 'lake' ? water === WATER_LAKE : water === WATER_NONE && (f.kind !== 'river' || p.river[f.cell]! > 0)
  }
  const covers = found.map((f) => new Set(f.cells)), out = found.map((f) => f.feature)
  for (const o of old.filter((x) => x.name !== '').sort((a, b) => b.size - a.size)) {
    let best = -1, bestDistance = 0.1 // a peak or river mouth may have shifted a few cells
    for (let i = 0; i < found.length; i++) {
      const f = found[i]!.feature
      if (f.name !== '' || family(f.kind) !== family(o.kind)) continue
      const d = covers[i]!.has(o.cell) ? 0 : chord(p.grid, f.cell, o.cell)
      if (d < bestDistance) { best = i; bestDistance = d }
    }
    if (best >= 0) { out[best]!.name = o.name; out[best]!.namedByCulture = o.namedByCulture }
    else if (stands(o)) out.push(o)
  }
  return out
}
