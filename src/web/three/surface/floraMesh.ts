import { Rng } from '../../../sim/core/rng.ts'

/**
 * Every plant is a flat list of quads stored in a data texture; the vertex shader pulls vertices by id.
 * All variants of a tier share one vertex count, so one instanced draw covers every species.
 * Vertex = 8 floats: x y z packedNormal | u v layer+random ambient+sway.
 */
export type V3 = readonly [number, number, number]
export const FLOATS = 8

export const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k]
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k]
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const len = (a: V3): number => Math.hypot(a[0], a[1], a[2])
export const norm = (a: V3): V3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l] }
export const mix3 = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
export const smooth = (a: number, b: number, x: number): number => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
/** Direction from compass angle and elevation. */
export const polar = (az: number, el: number): V3 => [Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)]
const jitter = (r: Rng, k: number): V3 => [r.range(-k, k), r.range(-k, k), r.range(-k, k)]

/** Octahedral normal in 24 bits. */
function packNormal(n: V3): number {
  const s = 1 / (Math.abs(n[0]) + Math.abs(n[1]) + Math.abs(n[2]) || 1)
  let x = n[0] * s, y = n[2] * s
  if (n[1] < 0) { const ox = x; x = (1 - Math.abs(y)) * (ox < 0 ? -1 : 1); y = (1 - Math.abs(ox)) * (y < 0 ? -1 : 1) }
  return Math.round((x * 0.5 + 0.5) * 4095) * 4096 + Math.round((y * 0.5 + 0.5) * 4095)
}

export interface Shade { ao: number; sway: number; rand: number }
export class QuadMesh {
  readonly data: Float32Array
  readonly budget: number
  quads = 0
  constructor(budget: number) { this.budget = budget; this.data = new Float32Array(budget * 4 * FLOATS) }
  /** Corners in order (u0,v0) (u1,v0) (u1,v1) (u0,v1). Extra quads beyond the budget are ignored. */
  quad(p: readonly [V3, V3, V3, V3], n: readonly [V3, V3, V3, V3], uv: readonly [number, number, number, number], layer: number, rand: number, ao: readonly [number, number, number, number], sway: readonly [number, number, number, number]): void {
    if (this.quads >= this.budget) return
    let o = this.quads++ * 4 * FLOATS
    for (let i = 0; i < 4; i++, o += FLOATS) {
      const d = this.data, q = p[i]!
      d[o] = q[0]; d[o + 1] = q[1]; d[o + 2] = q[2]; d[o + 3] = packNormal(n[i]!)
      d[o + 4] = i === 0 || i === 3 ? uv[0] : uv[2]; d[o + 5] = i < 2 ? uv[1] : uv[3]
      d[o + 6] = layer + rand * 0.98
      d[o + 7] = Math.round(Math.max(0, Math.min(1, ao[i]!)) * 255) + Math.max(0, Math.min(1, sway[i]!)) * 0.98
    }
  }
}

export interface Path { p: V3[]; r: number[] }
/** Smooth tube along a path. `wrap` = texture repeats around it. */
export function tube(m: QuadMesh, path: Path, sides: number, layer: number, wrap: number, shade: { ao0: number; ao1: number; sway0: number; sway1: number }, rand = 0): void {
  const { p, r } = path, n = p.length
  let u: V3 = [1, 0, 0]
  const rings: { pos: V3[]; nor: V3[]; v: number }[] = []
  let v = 0
  for (let i = 0; i < n; i++) {
    const t = norm(sub(p[Math.min(n - 1, i + 1)]!, p[Math.max(0, i - 1)]!))
    // Carry the frame along so the tube does not twist.
    let a = sub(u, mul(t, dot(u, t)))
    if (len(a) < 1e-3) a = cross(t, [0, 0, 1])
    a = norm(a); u = a
    const b = cross(t, a)
    if (i > 0) v += (len(sub(p[i]!, p[i - 1]!)) * wrap) / (Math.PI * (r[i]! + r[i - 1]!) + 0.02)
    const pos: V3[] = [], nor: V3[] = []
    for (let k = 0; k <= sides; k++) {
      const q = (k / sides) * Math.PI * 2, d = add(mul(a, Math.cos(q)), b, Math.sin(q))
      pos.push(add(p[i]!, d, r[i]!)); nor.push(d)
    }
    rings.push({ pos, nor, v })
  }
  for (let i = 0; i < n - 1; i++) {
    const A = rings[i]!, B = rings[i + 1]!, f0 = i / (n - 1), f1 = (i + 1) / (n - 1)
    const a0 = lerp(shade.ao0, shade.ao1, f0), a1 = lerp(shade.ao0, shade.ao1, f1), s0 = lerp(shade.sway0, shade.sway1, f0), s1 = lerp(shade.sway0, shade.sway1, f1)
    for (let k = 0; k < sides; k++) m.quad([A.pos[k + 1]!, A.pos[k]!, B.pos[k]!, B.pos[k + 1]!], [A.nor[k + 1]!, A.nor[k]!, B.nor[k]!, B.nor[k + 1]!], [((k + 1) / sides) * wrap, A.v, (k / sides) * wrap, B.v], layer, rand, [a0, a0, a1, a1], [s0, s0, s1, s1])
  }
}

/** A leaf spray: base point, growth direction, width direction. */
export interface Card { at: V3; dir: V3; side: V3; l: number; w: number; layer: number; rand: number; sway: number }
export type CrownShade = (p: V3) => { n: V3; ao: number }
export function card(m: QuadMesh, c: Card, crown: CrownShade, grow = 1, facing = 0.3): void {
  const l = c.l * grow, w = (c.w * grow) / 2, end = add(c.at, c.dir, l)
  const p: [V3, V3, V3, V3] = [add(c.at, c.side, -w), add(c.at, c.side, w), add(end, c.side, w), add(end, c.side, -w)]
  // Shading follows the crown volume; a little of the card's own facing keeps clumps distinct.
  let f = cross(c.side, c.dir)
  const mid = crown(add(c.at, c.dir, l / 2))
  if (dot(f, mid.n) < 0) f = mul(f, -1)
  const s = p.map((q) => crown(q))
  const n = s.map((q) => norm(add(q.n, f, facing))) as [V3, V3, V3, V3]
  m.quad(p, n, [0.01, 0.01, 0.99, 0.985], c.layer, c.rand, [s[0]!.ao * 0.85, s[1]!.ao * 0.85, s[2]!.ao, s[3]!.ao], [c.sway * 0.7, c.sway * 0.7, c.sway, c.sway])
}
/** Volume shading for an ellipsoid crown: normals point outward, the inside is dark. */
export function ellipsoid(c: V3, rx: number, ry: number, floor = 0.46): CrownShade {
  return (p) => {
    const d: V3 = [(p[0] - c[0]) / rx, (p[1] - c[1]) / ry, (p[2] - c[2]) / rx], q = len(d)
    const n = norm([d[0] / rx * ry, d[1] + 0.12, d[2] / rx * ry])
    return { n, ao: lerp(floor, 1, smooth(0.25, 1.0, q)) * lerp(0.72, 1, smooth(-1, 0.6, d[1])) }
  }
}

/** Walks a branch: start, direction, length, upward curl, noise. */
export function walk(r: Rng, at: V3, dir: V3, length: number, segs: number, curl: number, wander: number, r0: number, r1: number): Path {
  const p: V3[] = [at], rad = [r0]
  let d = norm(dir)
  for (let i = 1; i <= segs; i++) {
    p.push(add(p[i - 1]!, d, length / segs))
    rad.push(lerp(r0, r1, Math.pow(i / segs, 0.8)))
    d = norm(add([d[0], d[1] + curl / segs, d[2]], jitter(r, wander)))
  }
  return { p, r: rad }
}
export function along(path: Path, f: number): { p: V3; d: V3; r: number } {
  const x = Math.min(path.p.length - 1.001, Math.max(0, f * (path.p.length - 1))), i = Math.floor(x), a = path.p[i]!, b = path.p[i + 1]!
  return { p: mix3(a, b, x - i), d: norm(sub(b, a)), r: lerp(path.r[i]!, path.r[i + 1]!, x - i) }
}
/** Fewer points, for the simplified tier. */
export const thin = (path: Path, keep: number): Path => {
  const n = path.p.length - 1, idx = Array.from({ length: keep + 1 }, (_, i) => Math.round((i / keep) * n))
  return { p: idx.map((i) => path.p[i]!), r: idx.map((i) => path.r[i]!) }
}
