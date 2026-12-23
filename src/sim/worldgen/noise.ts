import type { Rng } from '../core/rng.ts'

const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10)
/** The 12 cube-edge gradients of Perlin's improved noise, four of them twice: xyz per hash value. A table has no branches to mispredict. */
const EDGES = Float64Array.from([
  1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1,
  0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 1, 1, 0, 0, -1, 1, -1, 1, 0, 0, -1, -1,
])
const grad = (h: number, x: number, y: number, z: number): number => {
  const i = (h & 15) * 3
  return EDGES[i]! * x + EDGES[i + 1]! * y + EDGES[i + 2]! * z
}

const MAX_OCTAVES = 10

/** Seeded 3D gradient noise. Pure IEEE basic arithmetic, so it is identical in every engine. */
export class Noise {
  private perm = new Uint8Array(512)
  /** Every octave samples a different part of the lattice, which hides the grid at the planet's centre. */
  private shift = new Float64Array(MAX_OCTAVES * 3)

  constructor(rng: Rng) {
    const p = rng.shuffle(Array.from({ length: 256 }, (_, i) => i))
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255]!
    for (let i = 0; i < this.shift.length; i++) this.shift[i] = rng.range(-128, 128)
  }

  /** Smooth value in about -1..1, zero mean. */
  at(x: number, y: number, z: number): number {
    const p = this.perm
    const fx = Math.floor(x), fy = Math.floor(y), fz = Math.floor(z)
    const X = fx & 255, Y = fy & 255, Z = fz & 255
    x -= fx; y -= fy; z -= fz
    const u = fade(x), v = fade(y), w = fade(z)
    const a = p[X]! + Y, b = p[X + 1]! + Y
    const aa = p[a & 255]! + Z, ab = p[(a + 1) & 255]! + Z, ba = p[b & 255]! + Z, bb = p[(b + 1) & 255]! + Z
    const x00 = grad(p[aa]!, x, y, z), x10 = grad(p[ab]!, x, y - 1, z)
    const x01 = grad(p[aa + 1]!, x, y, z - 1), x11 = grad(p[ab + 1]!, x, y - 1, z - 1)
    const y00 = x00 + u * (grad(p[ba]!, x - 1, y, z) - x00)
    const y10 = x10 + u * (grad(p[bb]!, x - 1, y - 1, z) - x10)
    const y01 = x01 + u * (grad(p[ba + 1]!, x - 1, y, z - 1) - x01)
    const y11 = x11 + u * (grad(p[bb + 1]!, x - 1, y - 1, z - 1) - x11)
    const z0 = y00 + v * (y10 - y00), z1 = y01 + v * (y11 - y01)
    return z0 + w * (z1 - z0)
  }

  /** Fractal sum of octaves, scaled back to about -1..1. */
  fbm(x: number, y: number, z: number, freq: number, octaves: number, gain = 0.5): number {
    const s = this.shift
    let sum = 0, amp = 1, total = 0
    for (let o = 0; o < octaves; o++) {
      sum += amp * this.at(x * freq + s[o * 3]!, y * freq + s[o * 3 + 1]!, z * freq + s[o * 3 + 2]!)
      total += amp
      amp *= gain
      freq *= 2.03
    }
    return sum / total
  }

  /** Ridged multifractal, 0..1: sharp crests with detail concentrated on the high ground. */
  ridged(x: number, y: number, z: number, freq: number, octaves: number, gain = 0.5): number {
    const s = this.shift
    let sum = 0, amp = 1, total = 0, carry = 1
    for (let o = 0; o < octaves; o++) {
      let v = 1 - Math.abs(this.at(x * freq + s[o * 3]!, y * freq + s[o * 3 + 1]!, z * freq + s[o * 3 + 2]!))
      v = v * v * carry
      carry = Math.min(1, v * 1.6)
      sum += amp * v
      total += amp
      amp *= gain
      freq *= 2.03
    }
    return Math.max(0, Math.min(1, sum / total))
  }
}
