/** Ecoregions: patches of similar country that wildlife lives in. */
import { BIOMES, WATER_LAKE, WATER_NONE } from '../../constants.ts'
import { MAX_NEIGHBORS } from '../../core/grid.ts'
import type { Rng } from '../../core/rng.ts'
import type { Planet, Region } from '../../types.ts'
import { components } from '../fields.ts'

/** Biomes that share wildlife, in BIOMES order: open sea, shelf, lake, frozen, frozen, boreal, temperate woods, woods, open, open, savanna, jungle, desert, marsh, frozen. */
const CLASS = [0, 1, 2, 3, 3, 4, 5, 5, 6, 6, 7, 8, 9, 10, 3]
const LAND = 0, SEA = 1, LAKE = 2
const domainOf = (p: Planet, c: number): number => (p.water[c] === WATER_NONE ? LAND : p.water[c] === WATER_LAKE ? LAKE : SEA)

/** Cells per region on this grid. Coarse grids use smaller patches so that a test world still has several. */
export function regionSize(p: Planet): { min: number; max: number; hops: number } {
  const hops = Math.max(3, p.grid.level + 1)
  return { min: Math.round(0.5 * hops * hops), max: Math.round(1.85 * hops * hops), hops }
}

/**
 * Groups cells into contiguous regions of one biome class, land and water apart. Large tracts are divided around evenly
 * spread seeds, slivers join a neighbour of their own domain, and only islets and lakes stay small.
 */
export function groupRegions(p: Planet, rng: Rng): Region[] {
  const g = p.grid, n = g.count
  const { min, max, hops } = regionSize(p)
  const at = (c: number, k: number): number => g.neighbors[c * MAX_NEIGHBORS + k]!
  const id = new Int32Array(n).fill(-1)
  const size: number[] = []

  // 1. Divide every tract. A cell can hold a seed when no other seed of its tract stands within `hops` steps.
  const kind = (c: number): number => domainOf(p, c) * 16 + CLASS[p.biome[c]!]!
  const reach = new Uint8Array(n)
  for (const tract of components(g, () => true, (a, b) => kind(a) === kind(b))) {
    const seeds: number[] = []
    const lake = domainOf(p, tract[0]!) === LAKE
    if (lake || tract.length <= max) seeds.push(tract[0]!)
    else for (const c of rng.shuffle(tract.slice())) {
      if (reach[c]! > 0) continue
      seeds.push(c)
      claimAround(c)
    }
    const queue: number[] = []
    for (const s of seeds) { id[s] = size.length; size.push(1); queue.push(s) }
    for (let i = 0; i < queue.length; i++) for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const o = at(queue[i]!, k)
      if (o < 0 || id[o] !== -1 || kind(o) !== kind(queue[i]!)) continue
      id[o] = id[queue[i]!]!
      size[id[o]!]!++
      queue.push(o)
    }
  }
  function claimAround(seed: number): void {
    // `reach` counts down with distance, so a farther seed never overwrites a nearer one.
    reach[seed] = hops
    let edge = [seed]
    for (let left = hops - 1; left > 0; left--) {
      const next: number[] = []
      for (const c of edge) for (let k = 0; k < MAX_NEIGHBORS; k++) {
        const o = at(c, k)
        if (o < 0 || reach[o]! >= left || kind(o) !== kind(seed)) continue
        reach[o] = left
        next.push(o)
      }
      edge = next
    }
  }

  // 2. Merge slivers, smallest first, into the neighbour they share most border with; the same class counts triple.
  const members: number[][] = size.map(() => [])
  for (let c = 0; c < n; c++) members[id[c]!]!.push(c)
  const order = size.map((_, i) => i).filter((i) => size[i]! < min && domainOf(p, members[i]![0]!) !== LAKE).sort((a, b) => size[a]! - size[b]! || a - b)
  for (const r of order) {
    if (members[r]!.length === 0 || members[r]!.length >= min) continue
    const own = members[r]!, domain = domainOf(p, own[0]!), border = new Map<number, number>()
    for (const c of own) for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const o = at(c, k)
      if (o < 0 || id[o] === r || domainOf(p, o) !== domain) continue
      border.set(id[o]!, (border.get(id[o]!) ?? 0) + (CLASS[p.biome[o]!] === CLASS[p.biome[c]!] ? 3 : 1))
    }
    let to = -1, best = 0
    for (const [o, shared] of border) {
      const score = shared * (members[o]!.length + own.length > max ? 0.2 : 1)
      if (score > best || (score === best && o < to)) { best = score; to = o }
    }
    if (to < 0) continue
    for (const c of own) { id[c] = to; members[to]!.push(c) }
    members[r] = []
  }

  // 3. Number them in order of their first cell and look up neighbours.
  const regions: Region[] = []
  const alive = members.filter((m) => m.length > 0)
  for (const cells of alive) cells.sort((a, b) => a - b)
  alive.sort((a, b) => a[0]! - b[0]!)
  for (const cells of alive) {
    const index = regions.length
    for (const c of cells) p.region[c] = index
    regions.push({ index, cells, neighbors: [], biome: commonBiome(p, cells), marine: domainOf(p, cells[0]!) !== LAND, habitat: 1 })
  }
  for (const r of regions) r.neighbors = neighborsOf(p, r)
  return regions
}

export function commonBiome(p: Planet, cells: readonly number[]): Region['biome'] {
  const count = new Uint32Array(BIOMES.length)
  let best = p.biome[cells[0]!]!
  for (const c of cells) count[p.biome[c]!]!++
  for (let b = 0; b < count.length; b++) if (count[b]! > count[best]!) best = b
  return BIOMES[best]!
}
export function neighborsOf(p: Planet, r: Region): number[] {
  const out = new Set<number>()
  for (const c of r.cells) for (let k = 0; k < MAX_NEIGHBORS; k++) {
    const o = p.grid.neighbors[c * MAX_NEIGHBORS + k]!
    if (o >= 0 && p.region[o] !== r.index) out.add(p.region[o]!)
  }
  return [...out].sort((a, b) => a - b)
}

const regionDomain = (r: Region): number => (!r.marine ? LAND : r.biome === 'lake' ? LAKE : SEA)

/**
 * After land, lake and sea trade places: hands each such cell to an adjacent region of its new kind. Region numbers never
 * change, because wildlife and weather records are kept by region. Returns the cells that found no region to join.
 */
export function rehomeCells(p: Planet, cells: readonly number[]): number[] {
  const touched = new Set<number>()
  let waiting = cells.filter((c) => { const r = p.regions[p.region[c]!]; return r !== undefined && regionDomain(r) !== domainOf(p, c) })
  // A cell in the middle of changed ground can join once its neighbour has, so repeat until nothing moves.
  for (let moved = true; moved && waiting.length > 0;) {
    moved = false
    waiting = waiting.filter((c) => {
      const from = p.regions[p.region[c]!]!, domain = domainOf(p, c)
      // The last cell stays, so that no region is ever empty.
      if (from.cells.length === 1) { from.habitat = 0; return true }
      for (let k = 0; k < MAX_NEIGHBORS; k++) {
        const o = p.grid.neighbors[c * MAX_NEIGHBORS + k]!
        const to = o >= 0 ? p.regions[p.region[o]!] : undefined
        if (!to || regionDomain(to) !== domain || domainOf(p, o) !== domain) continue
        from.cells.splice(from.cells.indexOf(c), 1)
        to.cells.push(c)
        p.region[c] = to.index
        touched.add(from.index).add(to.index)
        moved = true
        return false
      }
      return true
    })
  }
  for (const i of touched) p.regions[i]!.cells.sort((a, b) => a - b)
  relink(p, touched)
  return waiting
}

/** Looks up neighbours again for regions whose borders moved and for those next to them. */
function relink(p: Planet, touched: ReadonlySet<number>): void {
  const stale = new Set(touched)
  for (const i of touched) for (const o of [...p.regions[i]!.neighbors, ...neighborsOf(p, p.regions[i]!)]) stale.add(o)
  for (const i of stale) p.regions[i]!.neighbors = neighborsOf(p, p.regions[i]!)
}

/**
 * Appends regions where edits made them necessary: one for every sizeable new island or lake among `homeless`, and halves
 * of regions that have grown far too large. Returns the parent region of each new one, -1 for new ground.
 */
export function addRegions(p: Planet, homeless: readonly number[]): number[] {
  const { min, max } = regionSize(p)
  const parents: number[] = [], touched = new Set<number>()
  const found = (cells: number[], from: Region | null): void => {
    const taken = new Set(cells), index = p.regions.length
    for (const c of cells) touched.add(p.region[c]!)
    for (const i of new Set(cells.map((c) => p.region[c]!))) p.regions[i]!.cells = p.regions[i]!.cells.filter((c) => !taken.has(c))
    for (const c of cells) p.region[c] = index
    p.regions.push({ index, cells: cells.sort((a, b) => a - b), neighbors: [], biome: commonBiome(p, cells), marine: domainOf(p, cells[0]!) !== LAND, habitat: from?.habitat ?? 0.5 })
    parents.push(from?.index ?? -1)
    touched.add(index)
  }
  const left = new Set(homeless)
  for (const group of components(p.grid, (c) => left.has(c), (a, b) => domainOf(p, a) === domainOf(p, b))) {
    const free = group.filter((c) => p.regions[p.region[c]!]!.cells.length > 1)
    if (free.length === group.length && group.length >= min / 5) found(group, null)
  }
  for (let i = 0; i < p.regions.length; i++) while (p.regions[i]!.cells.length > 2 * max) {
    const half = farHalf(p, p.regions[i]!)
    if (half.length === 0) break
    found(half, p.regions[i]!)
  }
  relink(p, touched)
  return parents
}

/** The cells of a region nearer to its far end than to its first cell. */
function farHalf(p: Planet, r: Region): number[] {
  const g = p.grid, side = new Map<number, number>()
  const walk = (starts: number[]): number[] => {
    side.clear()
    starts.forEach((c, i) => side.set(c, i))
    const queue = [...starts]
    for (let i = 0; i < queue.length; i++) for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const o = g.neighbors[queue[i]! * MAX_NEIGHBORS + k]!
      if (o < 0 || p.region[o] !== r.index || side.has(o)) continue
      side.set(o, side.get(queue[i]!)!)
      queue.push(o)
    }
    return queue
  }
  const end = walk([r.cells[0]!]).at(-1)!, start = walk([end]).at(-1)!
  return start === end ? [] : walk([start, end]).filter((c) => side.get(c) === 1)
}
