/**
 * Static triangles of the planet grid for the flat map. Colours and heights live in per-cell
 * textures, so a new layer, a new season or another central meridian never touches these buffers.
 *
 * Vertex layout, 7 words: [reference east, east - reference, stretch, height] as floats and the
 * three cells of the triangle as unsigned integers. The corner is gl_VertexID % 3.
 */
import type { Grid } from '../../../sim/core/grid.ts'
import { projectGrid, wrap } from './projection.ts'

export const VERTEX_WORDS = 7
export interface MapGeometry {
  data: ArrayBuffer
  vertices: number
  /** Reference longitude of every triangle, ascending: the ones near the map edge are drawn twice. */
  order: Float32Array
}
const cache = new WeakMap<Grid, MapGeometry>()

export function buildGeometry(g: Grid): MapGeometry {
  const hit = cache.get(g)
  if (hit) return hit
  const { east, stretch, height } = projectGrid(g)
  const isPole = (c: number): boolean => Math.abs(g.lat[c]!) > Math.PI / 2 - 1e-3
  // Six numbers per triangle: three cells and the longitude of each corner.
  const tris: number[] = []
  for (let i = 0; i < g.triangles.length; i += 3) {
    const t = [g.triangles[i]!, g.triangles[i + 1]!, g.triangles[i + 2]!]
    const k = t.findIndex(isPole)
    if (k < 0) { tris.push(t[0]!, t[1]!, t[2]!, east[t[0]!]!, east[t[1]!]!, east[t[2]!]!); continue }
    // A pole is a line on this map: the triangle becomes a quad between two meridians.
    const p = t[k]!, a = t[(k + 1) % 3]!, b = t[(k + 2) % 3]!
    tris.push(a, b, p, east[a]!, east[b]!, east[b]!, a, p, p, east[a]!, east[b]!, east[a]!)
  }
  const n = tris.length / 6
  const ref = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const a = tris[i * 6 + 3]!, b = tris[i * 6 + 4]!, c = tris[i * 6 + 5]!
    ref[i] = wrap(a + (wrap(b - a) + wrap(c - a)) / 3)
  }
  const sorted = Uint32Array.from({ length: n }, (_, i) => i).sort((a, b) => ref[a]! - ref[b]!)
  const data = new ArrayBuffer(n * 3 * VERTEX_WORDS * 4)
  const f = new Float32Array(data), u = new Uint32Array(data)
  let o = 0
  for (const i of sorted) {
    for (let k = 0; k < 3; k++) {
      const c = tris[i * 6 + k]!
      f[o] = ref[i]!
      f[o + 1] = wrap(tris[i * 6 + 3 + k]! - ref[i]!)
      f[o + 2] = stretch[c]!
      f[o + 3] = height[c]!
      u[o + 4] = tris[i * 6]!
      u[o + 5] = tris[i * 6 + 1]!
      u[o + 6] = tris[i * 6 + 2]!
      o += VERTEX_WORDS
    }
  }
  const out: MapGeometry = { data, vertices: n * 3, order: Float32Array.from(sorted, (i) => ref[i]!) }
  cache.set(g, out)
  return out
}

/** First index in an ascending array that is not below v. */
export function lowerBound(a: Float32Array, v: number): number {
  let lo = 0, hi = a.length
  while (lo < hi) { const m = (lo + hi) >> 1; if (a[m]! < v) lo = m + 1; else hi = m }
  return lo
}
