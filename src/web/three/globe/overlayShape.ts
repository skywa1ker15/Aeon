/** The ground as the overlays need it, taken from the planet's own shape so lines and signs sit exactly on the drawn surface. */
import type { Grid } from '../../../sim/core/grid.ts'
import type { Planet, World } from '../../../sim/types.ts'
import { cellPosition, refreshShape, type PlanetShape } from './planetShape.ts'

/** Overlays float this far above the ground, in planet radii. */
export const LIFT = 0.0012

export interface GroundShape { world: World; planet: Planet; form: PlanetShape; key: number; /** Surface radius at each cell centre, NaN until asked for. */ radius: Float32Array }

/** Current shape of a world; the same object is returned while the ground is unchanged. */
export function groundOf(world: World, previous: GroundShape | null): GroundShape {
  const form = refreshShape(world)
  if (previous?.form === form && previous.world === world) return previous
  // A sandbox sends a new world object for every step; the ground under it is usually the same.
  const same = previous !== null && previous.key === form.key && previous.world.meta.seed === world.meta.seed && previous.radius.length === world.planet.grid.count
  const radius = same ? previous.radius : new Float32Array(world.planet.grid.count).fill(NaN)
  return { world, planet: world.planet, form, key: form.key, radius }
}
const at = { r: 0, set(x: number, y: number, z: number): void { this.r = Math.sqrt(x * x + y * y + z * z) } }
export function radiusOf(shape: GroundShape, cell: number): number {
  let r = shape.radius[cell]!
  if (r !== r) { cellPosition(shape.world, cell, 0, at); r = shape.radius[cell] = at.r }
  return r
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
