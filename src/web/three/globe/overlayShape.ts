/** Ground heights of the globe as the overlays need them, plus grid lookups derived from the triangles. */
import type { Grid } from '../../../sim/core/grid.ts'
import type { Planet } from '../../../sim/types.ts'
import { hashArray } from './overlayShared.ts'

/** Overlays float this far above the ground, in planet radii. */
export const LIFT = 0.0012
/** Vertical exaggeration of land relief. */
const RELIEF = 6

export interface GroundShape { planet: Planet; key: number; /** Radius of the visible surface (ground or sea) per cell. */ radius: Float32Array }

export function groundKey(p: Planet): number { return hashArray(p.elevation, Math.round(p.seaLevel * 10) | 0) }
export function createGroundShape(p: Planet, key = groundKey(p)): GroundShape {
  const radius = new Float32Array(p.grid.count)
  const scale = RELIEF / (p.radiusKm * 1000)
  for (let c = 0; c < radius.length; c++) radius[c] = 1 + Math.max(p.elevation[c]! - p.seaLevel, 0) * scale
  return { planet: p, key, radius }
}

const triangleCache = new WeakMap<Grid, Int32Array>()
/** Triangle indices touching each cell, 6 per cell, -1 padded. */
export function trianglesOf(g: Grid): Int32Array {
  const hit = triangleCache.get(g)
  if (hit) return hit
  const out = new Int32Array(g.count * 6).fill(-1)
  const used = new Uint8Array(g.count)
  for (let i = 0; i < g.triangles.length; i++) {
    const c = g.triangles[i]!
    out[c * 6 + used[c]!++] = (i / 3) | 0
  }
  triangleCache.set(g, out)
  return out
}

/** The cell that completes the other triangle on edge a-b, given this triangle's third corner. */
export function acrossEdge(g: Grid, a: number, b: number, third: number): number {
  for (let i = 0; i < 6; i++) {
    const n = g.neighbors[a * 6 + i]!
    if (n < 0 || n === third) continue
    for (let j = 0; j < 6; j++) if (g.neighbors[b * 6 + j] === n) return n
  }
  return third
}
