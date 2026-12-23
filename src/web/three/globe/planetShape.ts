/**
 * The ground of the globe: smooth height, coast and ruggedness fields blended from the grid cells, plus seeded ridges
 * and coastal inlets. The same formulas run here and in GLSL (planetBake), so anything placed with radiusAt or
 * cellPosition stands exactly on the drawn surface.
 */
import { MAX_NEIGHBORS, nearestCell, type Grid } from '../../../sim/core/grid.ts'
import { Rng } from '../../../sim/core/rng.ts'
import type { Planet, World } from '../../../sim/types.ts'
import { GLSL_NOISE, noiseAt, TURN } from './planetNoise.ts'

/** Vertical exaggeration. Real relief on a 1,200 km planet would be invisible from orbit. */
export const RELIEF = 6
/** Reach of a cell's influence, in cell spacings. */
const REACH = 1.6
const RIDGE_SCALE = 26
const RIDGE_OCTAVES = 4
const COAST_OCTAVES = 4

/** Mean distance between neighbouring cells on the unit sphere. */
export const cellSpacing = (g: Grid): number => Math.sqrt(((4 * Math.PI) / g.count) * (2 / Math.sqrt(3)))
export const kernelReach = (g: Grid): number => REACH * cellSpacing(g)

export interface PlanetShape {
  planet: Planet
  key: number
  seedHash: number
  spacing: number
  reach: number
  /** Planet radii per kilometre of relief. */
  scale: number
  /** Noise offset of this world. */
  seed: [number, number, number]
  /** Per cell, sharpened so that the blended field meets the real value at the cell centre:
   * height in km (sea floor as -0.3 * sqrt(depth in km)), coast (+ land, - water), ruggedness 0..1 (-3 marks lakes). */
  height: Float32Array
  coast: Float32Array
  rugged: Float32Array
  /** Lazily filled surface radius at cell centres, NaN = not computed. */
  radius: Float32Array
  /** Last cell looked up; the next lookup is usually close. */
  hint: number
}

/** FNV-1a, to notice changes without keeping copies. */
export function hashInto(h: number, a: ArrayLike<number>): number {
  for (let i = 0; i < a.length; i++) h = Math.imul(h ^ a[i]!, 0x01000193)
  return h
}
const shapeKey = (p: Planet): number => hashInto(hashInto(0x811c9dc5 ^ Math.round(p.seaLevel * 16), p.elevation), p.water)

const shapes = new WeakMap<Planet, PlanetShape>()
let last: PlanetShape | null = null
/** Shape of a world. Built on first use; call refreshShape after the world object was changed in place. */
export function shapeOf(w: World): PlanetShape { return shapes.get(w.planet) ?? refreshShape(w) }
/** Rebuilds only when the relief differs. A new copy of the same relief (each sandbox update) shares the old fields. */
export function refreshShape(w: World): PlanetShape {
  const p = w.planet, key = shapeKey(p)
  let hit = shapes.get(p)
  if (hit?.key !== key) {
    const same = last && last.key === key && last.seedHash === w.meta.seedHash && last.planet.grid === p.grid && last.planet.radiusKm === p.radiusKm
    hit = same ? { ...last!, planet: p } : build(w, key)
    shapes.set(p, hit)
  }
  return (last = hit)
}

/** Blend weights at every cell centre: itself, then its neighbours. */
const centreWeights = new WeakMap<Grid, Float32Array>()
function weightsOf(g: Grid): Float32Array {
  const hit = centreWeights.get(g)
  if (hit) return hit
  const K = MAX_NEIGHBORS + 1, out = new Float32Array(g.count * K), R2 = kernelReach(g) ** 2, P = g.pos
  for (let c = 0; c < g.count; c++) {
    let sum = (out[c * K] = 1)
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const n = g.neighbors[c * MAX_NEIGHBORS + k]!
      if (n < 0) continue
      const d2 = (P[c * 3]! - P[n * 3]!) ** 2 + (P[c * 3 + 1]! - P[n * 3 + 1]!) ** 2 + (P[c * 3 + 2]! - P[n * 3 + 2]!) ** 2
      sum += out[c * K + k + 1] = Math.max(0, 1 - d2 / R2) ** 3
    }
    for (let k = 0; k < K; k++) out[c * K + k]! /= sum
  }
  centreWeights.set(g, out)
  return out
}
/** Blended value of a field at every cell centre. */
function blend(g: Grid, v: Float32Array, out: Float32Array): void {
  const W = weightsOf(g), K = MAX_NEIGHBORS + 1
  for (let c = 0; c < g.count; c++) {
    let s = v[c]! * W[c * K]!
    for (let k = 0; k < MAX_NEIGHBORS; k++) { const n = g.neighbors[c * MAX_NEIGHBORS + k]!; if (n >= 0) s += v[n]! * W[c * K + k + 1]! }
    out[c] = s
  }
}

function build(w: World, key: number): PlanetShape {
  const p = w.planet, g = p.grid, n = g.count
  const height = new Float32Array(n), coast = new Float32Array(n), rugged = new Float32Array(n), seen = new Float32Array(n)
  for (let c = 0; c < n; c++) {
    const km = (p.elevation[c]! - p.seaLevel) / 1000
    const sea = p.water[c] === 1 || p.water[c] === 2
    height[c] = sea ? -0.3 * Math.sqrt(Math.max(0.01, -km)) : Math.max(0.01, km)
    coast[c] = sea ? -Math.min(0.75, 0.48 - km / 9) : p.water[c] === 3 ? -0.52 : Math.min(0.75, 0.48 + km / 8)
  }
  for (let c = 0; c < n; c++) {
    if (coast[c]! < 0) { if (p.water[c] === 3) rugged[c] = -3; continue }
    let lo = height[c]!, hi = lo
    for (let k = 0; k < MAX_NEIGHBORS; k++) { const m = g.neighbors[c * MAX_NEIGHBORS + k]!; if (m >= 0) { const h = Math.max(0, height[m]!); lo = Math.min(lo, h); hi = Math.max(hi, h) } }
    // Slope is what makes ground rugged; great height alone adds a little.
    rugged[c] = Math.min(1, ((hi - lo) * 0.0188) / (cellSpacing(g) * 1.9) + Math.max(0, height[c]! - 1) * 0.12)
  }
  // Sharpen: blending softens peaks and swallows islets, so push the control values until the blend comes close.
  const target = height.slice(), side = coast.slice(), W = weightsOf(g), K = MAX_NEIGHBORS + 1
  for (let pass = 0; pass < 3; pass++) {
    blend(g, height, seen)
    for (let c = 0; c < n; c++) height[c]! += 0.75 * (target[c]! - seen[c]!)
  }
  // The coast must leave every cell centre on its true side with room for the inlets added later.
  for (let pass = 0; pass < 8; pass++) {
    blend(g, coast, seen)
    for (let c = 0; c < n; c++) {
      const s = Math.sign(side[c]!), short = 0.46 - seen[c]! * s
      if (short > 0) coast[c]! += (s * Math.min(1.2, short)) / W[c * K]!
    }
  }
  const rng = new Rng(w.meta.seedHash).fork('globe')
  return {
    planet: p, key, seedHash: w.meta.seedHash, spacing: cellSpacing(g), reach: kernelReach(g), scale: RELIEF / p.radiusKm, seed: [rng.range(0, 12), rng.range(0, 12), rng.range(0, 12)],
    height, coast, rugged, radius: new Float32Array(n).fill(NaN), hint: 0,
  }
}

/** Cells exactly two steps away, 12 per cell, -1 padded. */
const outerRings = new WeakMap<Grid, Int32Array>()
function outerRing(g: Grid): Int32Array {
  const hit = outerRings.get(g)
  if (hit) return hit
  const N = MAX_NEIGHBORS, out = new Int32Array(g.count * 12).fill(-1), stamp = new Int32Array(g.count).fill(-1)
  for (let c = 0; c < g.count; c++) {
    stamp[c] = c
    for (let k = 0; k < N; k++) { const a = g.neighbors[c * N + k]!; if (a >= 0) stamp[a] = c }
    let used = 0
    for (let k = 0; k < N; k++) {
      const a = g.neighbors[c * N + k]!
      if (a >= 0) for (let j = 0; j < N; j++) {
        const b = g.neighbors[a * N + j]!
        if (b >= 0 && stamp[b] !== c) { stamp[b] = c; out[c * 12 + used++] = b }
      }
    }
  }
  outerRings.set(g, out)
  return out
}

const field = { h: 0, s: 0, r: 0 }
/** Blended height, coast and ruggedness at a unit direction, into the shared `field`. */
function sampleField(o: PlanetShape, x: number, y: number, z: number): void {
  const g = o.planet.grid, P = g.pos, R2 = o.reach * o.reach, ring = outerRing(g)
  const at = (o.hint = nearestCell(g, x, y, z, o.hint))
  let sum = 0, h = 0, s = 0, r = 0
  for (let k = -1; k < MAX_NEIGHBORS + 12; k++) {
    const c = k < 0 ? at : k < MAX_NEIGHBORS ? g.neighbors[at * MAX_NEIGHBORS + k]! : ring[at * 12 + k - MAX_NEIGHBORS]!
    if (c < 0) continue
    const t = 1 - ((P[c * 3]! - x) ** 2 + (P[c * 3 + 1]! - y) ** 2 + (P[c * 3 + 2]! - z) ** 2) / R2
    if (t <= 0) continue
    const w = t * t * t
    sum += w; h += w * o.height[c]!; s += w * o.coast[c]!; r += w * o.rugged[c]!
  }
  field.h = h / sum; field.s = s / sum; field.r = r / sum
}

const smooth = (a: number, b: number, v: number): number => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t) }
const M = TURN
/** Position on the coast scale after inlets and headlands: above 0 is land. Mirrors GLSL coastAt. */
function coastAt(o: PlanetShape, x: number, y: number, z: number, s: number): number {
  const f = 0.62 / o.spacing
  let px = x * f + o.seed[0], py = y * f + o.seed[1], pz = z * f + o.seed[2], a = 0.85, sum = 0
  for (let i = 0; i < COAST_OCTAVES; i++) {
    sum += a * noiseAt(px, py, pz)
    const qx = (M[0] * px + M[3] * py + M[6] * pz) * 2.13, qy = (M[1] * px + M[4] * py + M[7] * pz) * 2.13
    pz = (M[2] * px + M[5] * py + M[8] * pz) * 2.13; px = qx; py = qy
    a *= 0.62
  }
  // Free to wander between cells, held back near their centres so every cell stays on its true side.
  const reach = 0.95 - 0.67 * smooth(0.12, 0.44, Math.abs(s))
  return s + Math.max(-1, Math.min(1, sum)) * reach
}
/** Mountain ridges and valleys, about -0.75..1. Mirrors GLSL ridges. */
function ridges(o: PlanetShape, x: number, y: number, z: number): number {
  let px = x * RIDGE_SCALE + o.seed[1], py = y * RIDGE_SCALE + o.seed[2], pz = z * RIDGE_SCALE + o.seed[0], a = 0.5, keep = 1, sum = 0
  for (let i = 0; i < RIDGE_OCTAVES; i++) {
    let v = Math.max(0, 1 - 1.9 * Math.abs(noiseAt(px, py, pz)))
    v *= v
    sum += a * keep * v
    keep = Math.min(1, v * 1.6)
    a *= 0.52
    const qx = (M[0] * px + M[3] * py + M[6] * pz) * 2.07, qy = (M[1] * px + M[4] * py + M[7] * pz) * 2.07
    pz = (M[2] * px + M[5] * py + M[8] * pz) * 2.07; px = qx; py = qy
  }
  return sum * 2.1 - 0.75
}
/** Radius of the visible surface (ground, lake or sea) in a unit direction; 1 = sea level. */
function surface(o: PlanetShape, x: number, y: number, z: number): number {
  sampleField(o, x, y, z)
  const { h, s, r } = field
  const c = coastAt(o, x, y, z, s), lake = smooth(-0.05, -0.4, r)
  let km = Math.max(h, 0) * (lake + (1 - lake) * smooth(0, 0.16, c))
  if (c > 0) km = Math.max(0.006, km + (0.03 + 0.75 * Math.max(r, 0)) * ridges(o, x, y, z) * smooth(0.02, 0.55, c))
  return 1 + km * o.scale
}

/** Surface radius in the direction (x, y, z), which need not be normalised. */
export function radiusAt(world: World, x: number, y: number, z: number): number {
  const l = 1 / Math.sqrt(x * x + y * y + z * z)
  return surface(shapeOf(world), x * l, y * l, z * l)
}
/** Point on the surface at a cell's centre, raised by `lift` planet radii. */
export function cellPosition<T extends { set(x: number, y: number, z: number): unknown }>(world: World, cell: number, lift: number, out: T): T {
  const o = shapeOf(world), P = o.planet.grid.pos
  const x = P[cell * 3]!, y = P[cell * 3 + 1]!, z = P[cell * 3 + 2]!
  let r = o.radius[cell]!
  if (r !== r) r = o.radius[cell] = surface(o, x, y, z)
  r += lift
  out.set(x * r, y * r, z * r)
  return out
}

const f = (v: number): string => v.toFixed(5)
/** GLSL twins of the functions above. uSeed and uSpacing come from the shape. */
export const GLSL_SHAPE = /* glsl */ `
uniform vec3 uSeed; uniform float uSpacing;
${GLSL_NOISE}
float coastAt(vec3 n, float s) {
  vec3 p = n * (0.62 / uSpacing) + uSeed; float a = 0.85, sum = 0.0;
  for (int i = 0; i < ${COAST_OCTAVES}; i++) { sum += a * noise(p).x; p = TURN * p * 2.13; a *= 0.62; }
  return s + clamp(sum, -1.0, 1.0) * (0.95 - 0.67 * smoothstep(0.12, 0.44, abs(s)));
}
float ridges(vec3 n) {
  vec3 p = n * ${f(RIDGE_SCALE)} + uSeed.yzx; float a = 0.5, keep = 1.0, sum = 0.0;
  for (int i = 0; i < ${RIDGE_OCTAVES}; i++) {
    float v = max(0.0, 1.0 - 1.9 * abs(noise(p).x));
    v *= v; sum += a * keep * v; keep = min(1.0, v * 1.6); a *= 0.52; p = TURN * p * 2.07;
  }
  return sum * 2.1 - 0.75;
}`
