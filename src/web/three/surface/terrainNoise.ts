import { Rng } from '../../../sim/core/rng.ts'

const DIRS = 256
/** Seeded 2D gradient noise, about -1..1. Lattice period 256 cells. */
export interface Noise2 {
  (x: number, y: number): number
  /** Value; the slope with respect to x and y is left in `dx` and `dy`. */
  slope(x: number, y: number): number
  dx: number
  dy: number
}

export function makeNoise(seed: number): Noise2 {
  const rng = new Rng(seed)
  const perm = new Uint8Array(1024), gx = new Float32Array(DIRS), gy = new Float32Array(DIRS)
  const order = rng.shuffle(Array.from({ length: 256 }, (_, i) => i))
  for (let i = 0; i < 1024; i++) perm[i] = order[i & 255]!
  for (let i = 0; i < DIRS; i++) {
    const a = (i / DIRS) * Math.PI * 2
    gx[i] = Math.cos(a) * 1.55
    gy[i] = Math.sin(a) * 1.55
  }
  const noise = ((x: number, y: number): number => {
    const fx = Math.floor(x), fy = Math.floor(y)
    const X = fx & 255, Y = fy & 255, u = x - fx, v = y - fy, u1 = u - 1, v1 = v - 1
    const a = perm[X]! + Y, b = perm[X + 1]! + Y
    const g0 = perm[a]!, g1 = perm[b]!, g2 = perm[a + 1]!, g3 = perm[b + 1]!
    const n0 = gx[g0]! * u + gy[g0]! * v, n1 = gx[g1]! * u1 + gy[g1]! * v
    const n2 = gx[g2]! * u + gy[g2]! * v1, n3 = gx[g3]! * u1 + gy[g3]! * v1
    const s = u * u * u * (u * (u * 6 - 15) + 10), t = v * v * v * (v * (v * 6 - 15) + 10)
    const p = n0 + (n1 - n0) * s
    return p + (n2 + (n3 - n2) * s - p) * t
  }) as Noise2
  noise.dx = noise.dy = 0
  noise.slope = (x, y) => {
    const fx = Math.floor(x), fy = Math.floor(y)
    const X = fx & 255, Y = fy & 255, u = x - fx, v = y - fy, u1 = u - 1, v1 = v - 1
    const a = perm[X]! + Y, b = perm[X + 1]! + Y
    const g0 = perm[a]!, g1 = perm[b]!, g2 = perm[a + 1]!, g3 = perm[b + 1]!
    const n0 = gx[g0]! * u + gy[g0]! * v, n1 = gx[g1]! * u1 + gy[g1]! * v
    const n2 = gx[g2]! * u + gy[g2]! * v1, n3 = gx[g3]! * u1 + gy[g3]! * v1
    const s = u * u * u * (u * (u * 6 - 15) + 10), t = v * v * v * (v * (v * 6 - 15) + 10)
    const ds = 30 * u * u * (u - 1) * (u - 1), dt = 30 * v * v * (v - 1) * (v - 1)
    const p = n0 + (n1 - n0) * s, q = n2 + (n3 - n2) * s
    const g0x = gx[g0]!, g0y = gy[g0]!, g2x = gx[g2]!, g2y = gy[g2]!
    const px = g0x + (gx[g1]! - g0x) * s + (n1 - n0) * ds, qx = g2x + (gx[g3]! - g2x) * s + (n3 - n2) * ds
    const py = g0y + (gy[g1]! - g0y) * s, qy = g2y + (gy[g3]! - g2y) * s
    noise.dx = px + (qx - px) * t
    noise.dy = py + (qy - py) * t + (q - p) * dt
    return p + (q - p) * t
  }
  return noise
}

export const PATCH_N = 256
/**
 * Four tileable cloud-like noises (RGBA bytes, mean about 128). The ground shader and `sample` read the same
 * table, so the forest a visitor sees in the distance is the forest the trees are planted in.
 */
export function makePatchNoise(seed: number): Uint8Array {
  const out = new Uint8Array(PATCH_N * PATCH_N * 4)
  for (let ch = 0; ch < 4; ch++) {
    const rng = new Rng(seed + ch * 7919)
    const acc = new Float32Array(PATCH_N * PATCH_N)
    let amp = 1
    for (let cells = 5; cells <= 80; cells *= 2, amp *= 0.55) {
      const lattice = new Float32Array(cells * cells)
      for (let i = 0; i < lattice.length; i++) lattice[i] = rng.next() * 2 - 1
      for (let y = 0; y < PATCH_N; y++) {
        const fy = (y / PATCH_N) * cells, iy = Math.floor(fy), v = fy - iy, t = v * v * (3 - 2 * v)
        const r0 = (iy % cells) * cells, r1 = ((iy + 1) % cells) * cells
        for (let x = 0; x < PATCH_N; x++) {
          const fx = (x / PATCH_N) * cells, ix = Math.floor(fx), u = fx - ix, s = u * u * (3 - 2 * u), jx = (ix + 1) % cells
          const p = lattice[r0 + ix]! + (lattice[r0 + jx]! - lattice[r0 + ix]!) * s
          const q = lattice[r1 + ix]! + (lattice[r1 + jx]! - lattice[r1 + ix]!) * s
          acc[y * PATCH_N + x]! += (p + (q - p) * t) * amp
        }
      }
    }
    let sq = 0
    for (const a of acc) sq += a * a
    const k = 46 / Math.sqrt(sq / acc.length)
    for (let i = 0; i < acc.length; i++) out[i * 4 + ch] = Math.max(0, Math.min(255, 128 + acc[i]! * k))
  }
  return out
}
/** Bilinear read of one channel, 0..1, matching GL sampling with repeat wrapping. */
export function patchAt(tex: Uint8Array, ch: number, u: number, v: number): number {
  const x = u * PATCH_N - 0.5, y = v * PATCH_N - 0.5, ix = Math.floor(x), iy = Math.floor(y), s = x - ix, t = y - iy
  const m = PATCH_N - 1, x0 = ix & m, x1 = (ix + 1) & m, y0 = (iy & m) * PATCH_N, y1 = ((iy + 1) & m) * PATCH_N
  const a = tex[(y0 + x0) * 4 + ch]!, b = tex[(y0 + x1) * 4 + ch]!, c = tex[(y1 + x0) * 4 + ch]!, d = tex[(y1 + x1) * 4 + ch]!
  return (a + (b - a) * s + (c + (d - c) * s - a - (b - a) * s) * t) / 255
}

export const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x)
export const mix = (a: number, b: number, t: number): number => a + (b - a) * t
export const smooth = (lo: number, hi: number, x: number): number => {
  const t = clamp((x - lo) / (hi - lo), 0, 1)
  return t * t * (3 - 2 * t)
}
