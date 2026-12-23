import { cos, log, TAU } from './dmath.ts'

/** 32-bit string hash (FNV-1a with a final avalanche). */
export function hashString(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return mix32(h)
}
export function mix32(h: number): number {
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}
/** Order-sensitive hash of several integers. */
export function hashInts(...xs: number[]): number {
  let h = 0x9e3779b9
  for (const x of xs) h = mix32((Math.imul(h, 31) + (x | 0)) | 0)
  return h
}

/**
 * Seeded generator (sfc32). There is no saved RNG state anywhere in AEON: every
 * consumer derives a fresh stream from (world seed, stream key, tick), so a world
 * restored from disk continues exactly as if it had never stopped.
 */
export class Rng {
  private a: number
  private b: number
  private c: number
  private d: number

  constructor(seed: number) {
    this.a = mix32(seed ^ 0x9e3779b9) | 0
    this.b = mix32(seed ^ 0x243f6a88) | 0
    this.c = mix32(seed ^ 0xb7e15162) | 0
    this.d = 1
    for (let i = 0; i < 12; i++) this.u32()
  }
  u32(): number {
    const t = (((this.a + this.b) | 0) + this.d) | 0
    this.d = (this.d + 1) | 0
    this.a = this.b ^ (this.b >>> 9)
    this.b = (this.c + (this.c << 3)) | 0
    this.c = (this.c << 21) | (this.c >>> 11)
    this.c = (this.c + t) | 0
    return t >>> 0
  }
  /** Uniform in [0, 1). */
  next(): number { return this.u32() / 4294967296 }
  range(lo: number, hi: number): number { return lo + (hi - lo) * this.next() }
  /** Integer in [lo, hi], both inclusive. */
  int(lo: number, hi: number): number { return lo + Math.floor(this.next() * (hi - lo + 1)) }
  chance(p: number): boolean { return this.next() < p }
  normal(mean = 0, sd = 1): number {
    const u = 1 - this.next()
    return mean + sd * Math.sqrt(-2 * log(u)) * cos(TAU * this.next())
  }
  /** Poisson draw; normal approximation above 30. */
  poisson(lambda: number): number {
    if (lambda <= 0) return 0
    if (lambda > 30) return Math.max(0, Math.round(this.normal(lambda, Math.sqrt(lambda))))
    let k = 0
    let acc = -log(1 - this.next())
    while (acc < lambda) { k++; acc -= log(1 - this.next()) }
    return k
  }
  pick<T>(xs: readonly T[]): T { return xs[Math.floor(this.next() * xs.length)]! }
  /** Index drawn in proportion to weights; -1 when all weights are zero. */
  weighted(weights: ArrayLike<number>): number {
    let sum = 0
    for (let i = 0; i < weights.length; i++) sum += Math.max(0, weights[i]!)
    if (sum <= 0) return -1
    let r = this.next() * sum
    for (let i = 0; i < weights.length; i++) {
      r -= Math.max(0, weights[i]!)
      if (r < 0) return i
    }
    return weights.length - 1
  }
  shuffle<T>(xs: T[]): T[] {
    for (let i = xs.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1))
      const t = xs[i]!
      xs[i] = xs[j]!
      xs[j] = t
    }
    return xs
  }
  /** Independent child stream. Does not advance this generator. */
  fork(label: string | number): Rng {
    return new Rng(hashInts(this.a, this.b, this.c, this.d, typeof label === 'number' ? label : hashString(label)))
  }
}
