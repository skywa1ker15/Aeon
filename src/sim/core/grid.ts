/**
 * Geodesic planet grid. Cells are the vertices of a subdivided icosahedron:
 * level L has 10*4^L + 2 nearly equal cells, each with 6 neighbours (12 have 5).
 * Level 6 = 40,962 cells (production), level 4 = 2,562 (tests).
 * The grid is a pure function of the level, so it is never saved.
 */
export interface Grid {
  level: number
  count: number
  /** Unit positions, xyz per cell. +Y is the north pole. */
  pos: Float32Array
  /** Latitude and longitude in radians. Longitude is atan2(z, x). */
  lat: Float32Array
  lon: Float32Array
  /** 6 neighbours per cell, -1 padded. */
  neighbors: Int32Array
  /** Triangles (3 cell indices each, counter-clockwise from outside) for rendering. */
  triangles: Uint32Array
}
import { asin, atan2 } from './dmath.ts'

export const MAX_NEIGHBORS = 6
const cache = new Map<number, Grid>()

export function getGrid(level: number): Grid {
  const hit = cache.get(level)
  if (hit) return hit
  const t = (1 + Math.sqrt(5)) / 2
  const verts: number[] = []
  const push = (x: number, y: number, z: number): number => {
    const l = Math.sqrt(x * x + y * y + z * z)
    verts.push(x / l, y / l, z / l)
    return verts.length / 3 - 1
  }
  for (const [x, y, z] of [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t],
    [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ] as const) push(x, y, z)
  let faces: number[] = [
    0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
    3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1,
  ]
  for (let l = 0; l < level; l++) {
    const mids = new Map<number, number>()
    const mid = (a: number, b: number): number => {
      const key = a < b ? a * 1048576 + b : b * 1048576 + a
      const known = mids.get(key)
      if (known !== undefined) return known
      const m = push(
        verts[a * 3]! + verts[b * 3]!,
        verts[a * 3 + 1]! + verts[b * 3 + 1]!,
        verts[a * 3 + 2]! + verts[b * 3 + 2]!,
      )
      mids.set(key, m)
      return m
    }
    const next: number[] = []
    for (let i = 0; i < faces.length; i += 3) {
      const a = faces[i]!, b = faces[i + 1]!, c = faces[i + 2]!
      const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a)
      next.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca)
    }
    faces = next
  }
  const count = verts.length / 3
  const neighbors = new Int32Array(count * MAX_NEIGHBORS).fill(-1)
  const link = (a: number, b: number): void => {
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const at = a * MAX_NEIGHBORS + k
      if (neighbors[at] === b) return
      if (neighbors[at] === -1) { neighbors[at] = b; return }
    }
  }
  for (let i = 0; i < faces.length; i += 3) {
    const a = faces[i]!, b = faces[i + 1]!, c = faces[i + 2]!
    link(a, b); link(b, a); link(b, c); link(c, b); link(c, a); link(a, c)
  }
  const lat = new Float32Array(count)
  const lon = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    lat[i] = asin(verts[i * 3 + 1]!)
    lon[i] = atan2(verts[i * 3 + 2]!, verts[i * 3]!)
  }
  const grid: Grid = {
    level, count, pos: Float32Array.from(verts), lat, lon, neighbors, triangles: Uint32Array.from(faces),
  }
  cache.set(level, grid)
  return grid
}

/** Great-circle angle in radians between two cells. Multiply by planet.radiusKm for distance. */
export function cellAngle(g: Grid, a: number, b: number): number {
  const p = g.pos
  const dx = p[a * 3]! - p[b * 3]!, dy = p[a * 3 + 1]! - p[b * 3 + 1]!, dz = p[a * 3 + 2]! - p[b * 3 + 2]!
  return 2 * asin(Math.min(1, Math.sqrt(dx * dx + dy * dy + dz * dz) / 2))
}

/** Calls fn for every neighbour of a cell. */
export function eachNeighbor(g: Grid, cell: number, fn: (n: number) => void): void {
  for (let k = 0; k < MAX_NEIGHBORS; k++) {
    const n = g.neighbors[cell * MAX_NEIGHBORS + k]!
    if (n >= 0) fn(n)
  }
}

/** Cells within `rings` steps of `cell` (including it), in breadth-first order. */
export function cellsWithin(g: Grid, cell: number, rings: number, passable?: (c: number) => boolean): number[] {
  const out = [cell], { neighbors } = g
  // The cells listed so far, in an open hash table that stays at most a quarter full: far quicker than a Set for the usual handful of rings.
  let size = 128
  while (size < 12 * rings * (rings + 1) + 4 && size < 4 * g.count) size *= 2
  const seen: number[] = new Array<number>(size).fill(-1), mask = size - 1
  seen[cell & mask] = cell
  let from = 0
  for (let r = 0; r < rings && from < out.length; r++) {
    const to = out.length
    for (let i = from; i < to; i++) {
      const at = out[i]! * MAX_NEIGHBORS
      for (let k = 0; k < MAX_NEIGHBORS; k++) {
        const n = neighbors[at + k]!
        if (n < 0) continue
        let slot = n & mask
        while (seen[slot] !== -1 && seen[slot] !== n) slot = (slot + 1) & mask
        if (seen[slot] === n || (passable && !passable(n))) continue
        seen[slot] = n
        out.push(n)
      }
    }
    from = to
  }
  return out
}

const discs = new WeakMap<Grid, Map<number, readonly number[]>>()
/** The same for up to three rings without obstacles, for callers that only read. A pure function of the grid, so it is cached: every settlement asks about its surroundings many times a year. */
export function disc(g: Grid, cell: number, rings: number): readonly number[] {
  let known = discs.get(g)
  if (!known) discs.set(g, (known = new Map()))
  const key = cell * 4 + rings
  let cells = known.get(key)
  if (!cells) {
    if (known.size > 40_000) known.clear()
    known.set(key, (cells = cellsWithin(g, cell, rings)))
  }
  return cells
}

/** Nearest cell to a unit direction. Greedy walk from `start`; exact on this convex mesh. */
export function nearestCell(g: Grid, x: number, y: number, z: number, start = 0): number {
  const p = g.pos
  const dot = (c: number): number => p[c * 3]! * x + p[c * 3 + 1]! * y + p[c * 3 + 2]! * z
  let best = start
  let bd = dot(best)
  for (;;) {
    let moved = false
    const from = best
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const n = g.neighbors[from * MAX_NEIGHBORS + k]!
      if (n < 0) continue
      const d = dot(n)
      if (d > bd) { bd = d; best = n; moved = true }
    }
    if (!moved) return best
  }
}

/**
 * Cheapest path by A*. `cost(from, to)` is the cost of entering `to`; return
 * Infinity for impassable. Returns the cells after `from` up to `to`, or null.
 */
export function findPath(
  g: Grid, from: number, to: number, cost: (from: number, to: number) => number, maxVisited = 6000,
): { path: number[]; cost: number } | null {
  if (from === to) return { path: [], cost: 0 }
  const step = cellAngle(g, 0, g.neighbors[0]!)
  const h = (c: number): number => (cellAngle(g, c, to) / step) * 0.8
  const dist = new Map<number, number>([[from, 0]])
  const prev = new Map<number, number>()
  const done = new Set<number>()
  const heap: { c: number; f: number }[] = [{ c: from, f: h(from) }]
  const less = (a: { c: number; f: number }, b: { c: number; f: number }): boolean => a.f < b.f || (a.f === b.f && a.c < b.c)
  while (heap.length > 0 && done.size < maxVisited) {
    const top = heap[0]!
    const last = heap.pop()!
    if (heap.length > 0) {
      heap[0] = last
      let i = 0
      for (;;) {
        const l = 2 * i + 1, r = l + 1
        let m = i
        if (l < heap.length && less(heap[l]!, heap[m]!)) m = l
        if (r < heap.length && less(heap[r]!, heap[m]!)) m = r
        if (m === i) break
        const t = heap[i]!; heap[i] = heap[m]!; heap[m] = t
        i = m
      }
    }
    const c = top.c
    if (done.has(c)) continue
    if (c === to) {
      const path: number[] = []
      for (let x = to; x !== from; x = prev.get(x)!) path.push(x)
      return { path: path.reverse(), cost: dist.get(to)! }
    }
    done.add(c)
    const d = dist.get(c)!
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const n = g.neighbors[c * MAX_NEIGHBORS + k]!
      if (n < 0 || done.has(n)) continue
      const nd = d + cost(c, n)
      if (nd === Infinity || nd >= (dist.get(n) ?? Infinity)) continue
      dist.set(n, nd)
      prev.set(n, c)
      heap.push({ c: n, f: nd + h(n) })
      let i = heap.length - 1
      while (i > 0) {
        const p = (i - 1) >> 1
        if (!less(heap[i]!, heap[p]!)) break
        const t = heap[i]!; heap[i] = heap[p]!; heap[p] = t
        i = p
      }
    }
  }
  return null
}
