/**
 * Deterministic transcendental math.
 *
 * ECMAScript lets every engine pick its own approximation for Math.sin, Math.exp
 * and friends, so a world could diverge between Node (GitHub Actions) and a
 * visitor's browser. These versions only use IEEE-754 basic operations, which are
 * exactly specified. Engine code must use this module instead of Math.<fn> for:
 * sin cos tan asin acos atan atan2 exp log log2 log10 pow cbrt tanh hypot.
 * Math.sqrt/abs/floor/ceil/round/min/max/imul/fround/sign/trunc are exact and fine.
 */
export const PI = 3.141592653589793
export const TAU = 6.283185307179586
const HALF_PI = 1.5707963267948966
const LN2 = 0.6931471805599453
const LN2_HI = 0.693147180369123816490
const LN2_LO = 1.90821492927058770002e-10

const f64 = new Float64Array(1)
const u32 = new Uint32Array(f64.buffer)

const ldexp = (x: number, e: number): number => {
  while (e > 1000) { x *= 2 ** 1000; e -= 1000 }
  while (e < -1000) { x *= 2 ** -1000; e += 1000 }
  f64[0] = 1
  u32[1] = (e + 1023) << 20
  u32[0] = 0
  return x * f64[0]!
}

export function exp(x: number): number {
  if (x !== x) return NaN
  if (x > 709.78) return Infinity
  if (x < -745.13) return 0
  const k = Math.round(x / LN2)
  const r = x - k * LN2_HI - k * LN2_LO
  let sum = 1
  let term = 1
  for (let i = 1; i <= 14; i++) { term *= r / i; sum += term }
  return ldexp(sum, k)
}

/** 1/23, 1/21 .. 1/1. */
const ODD = Float64Array.from({ length: 12 }, (_, k) => 1 / (23 - 2 * k))

export function log(x: number): number {
  if (x !== x || x < 0) return NaN
  if (x === 0) return -Infinity
  if (x === Infinity) return Infinity
  let e = 0
  if (x < 2.2250738585072014e-308) { x *= 2 ** 54; e -= 54 }
  f64[0] = x
  e += ((u32[1]! >>> 20) & 0x7ff) - 1023
  u32[1] = (u32[1]! & 0x000fffff) | 0x3ff00000
  let m = f64[0]!
  if (m > 1.4142135623730951) { m /= 2; e += 1 }
  const s = (m - 1) / (m + 1)
  const z = s * s
  let sum = 0
  for (let k = 0; k < 12; k++) sum = sum * z + ODD[k]!
  return e * LN2_HI + (2 * s * sum + e * LN2_LO)
}

export const log2 = (x: number): number => log(x) / LN2
export const log10 = (x: number): number => log(x) / 2.302585092994046

export function pow(x: number, y: number): number {
  if (y === 0) return 1
  if (x === 0) return y > 0 ? 0 : Infinity
  if (Number.isInteger(y) && Math.abs(y) <= 64) {
    let n = Math.abs(y), b = x, r = 1
    while (n > 0) { if (n & 1) r *= b; b *= b; n >>= 1 }
    return y < 0 ? 1 / r : r
  }
  if (x < 0) return NaN
  return exp(y * log(x))
}

/** sin for r in [-PI/4, PI/4] and cos for the same range. */
const kSin = (r: number): number => {
  const z = r * r
  return r * (1 + z * (-1 / 6 + z * (1 / 120 + z * (-1 / 5040 + z * (1 / 362880 + z * (-1 / 39916800 + z / 6227020800))))))
}
const kCos = (r: number): number => {
  const z = r * r
  return 1 + z * (-1 / 2 + z * (1 / 24 + z * (-1 / 720 + z * (1 / 40320 + z * (-1 / 3628800 + z * (1 / 479001600 - z / 87178291200))))))
}

export function sin(x: number): number {
  if (!Number.isFinite(x)) return NaN
  const n = Math.round(x / HALF_PI)
  const r = x - n * 1.5707963267341256 - n * 6.077100506506192e-11
  switch (((n % 4) + 4) % 4) {
    case 0: return kSin(r)
    case 1: return kCos(r)
    case 2: return -kSin(r)
    default: return -kCos(r)
  }
}
export const cos = (x: number): number => sin(x + HALF_PI)
export const tan = (x: number): number => sin(x) / cos(x)

export function atan(x: number): number {
  if (x < 0) return -atan(-x)
  if (x > 1) return HALF_PI - atan(1 / x)
  // Two half-angle reductions bring the argument under 0.199.
  let k = 1
  for (let i = 0; i < 2; i++) { x = x / (1 + Math.sqrt(1 + x * x)); k *= 2 }
  const z = x * x
  let sum = 0
  for (let k = 1; k < 12; k++) sum = ODD[k]! - z * sum
  return k * x * sum
}
export function atan2(y: number, x: number): number {
  if (x > 0) return atan(y / x)
  if (x < 0) return y >= 0 ? atan(y / x) + PI : atan(y / x) - PI
  return y > 0 ? HALF_PI : y < 0 ? -HALF_PI : 0
}
export function asin(x: number): number {
  if (x >= 1) return HALF_PI
  if (x <= -1) return -HALF_PI
  return atan(x / Math.sqrt(1 - x * x))
}
export const acos = (x: number): number => HALF_PI - asin(x)
export function tanh(x: number): number {
  if (x > 20) return 1
  if (x < -20) return -1
  const e = exp(2 * x)
  return (e - 1) / (e + 1)
}
export const hypot = (x: number, y: number, z = 0): number => Math.sqrt(x * x + y * y + z * z)

export const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x)
export const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x)
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
export const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}
/** Logistic curve: 0.5 at x=0, slope k. */
export const sigmoid = (x: number, k = 1): number => 1 / (1 + exp(-k * x))
/** Converts a yearly probability into the probability for `dt` years. */
export const rateToChance = (perYear: number, dt: number): number => 1 - exp(-Math.max(0, perYear) * dt)
/** exp(-((x-mu)/sigma)^2 / 2) */
export const gaussian = (x: number, mu: number, sigma: number): number => {
  const d = (x - mu) / sigma
  return exp(-0.5 * d * d)
}
