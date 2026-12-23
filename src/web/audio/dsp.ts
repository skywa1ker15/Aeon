/** Sample-level building blocks. Everything here fills plain Float32Arrays, so it runs anywhere. */
import { Rng } from '../../sim/core/rng.ts'

/** Sample rate of every rendered sound. 32 kHz keeps rain and insects crisp at two thirds of the memory. */
export const RATE = 32000
export const TAU = Math.PI * 2
export const seconds = (s: number): Float32Array<ArrayBuffer> => new Float32Array(Math.round(s * RATE))
export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v)
/** 0 below a, 1 above b, eased between. */
export const ramp = (a: number, b: number, v: number): number => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t) }

/** State-variable filter that stays stable while its frequency is swept every few samples. */
export class Filter {
  private s1 = 0
  private s2 = 0
  private g = 0
  private k = 1
  low = 0
  band = 0
  high = 0
  constructor(freq: number, q = 0.7) { this.tune(freq, q) }
  tune(freq: number, q = 1 / this.k): void { this.g = Math.tan((Math.PI * Math.min(freq, RATE * 0.45)) / RATE); this.k = 1 / q }
  /** Feeds one sample; read `low`, `band` (peak gain 1) or `high`. */
  run(x: number): this {
    const { g, k } = this
    const v1 = (this.s1 + g * (x - this.s2)) / (1 + g * (g + k))
    const v2 = this.s2 + g * v1
    this.s1 = 2 * v1 - this.s1
    this.s2 = 2 * v2 - this.s2
    this.low = v2
    this.band = v1 * k
    this.high = x - k * v1 - v2
    return this
  }
}

export const white = (n: number, rng: Rng): Float32Array<ArrayBuffer> => { const o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = rng.next() * 2 - 1; return o }
/** Equal energy per octave (Kellet's filter bank). */
export function pink(n: number, rng: Rng): Float32Array<ArrayBuffer> {
  const o = new Float32Array(n)
  let a = 0, b = 0, c = 0
  for (let i = 0; i < n; i++) {
    const w = rng.next() * 2 - 1
    a = 0.99765 * a + w * 0.099046
    b = 0.963 * b + w * 0.2965164
    c = 0.57 * c + w * 1.0526913
    o[i] = (a + b + c + w * 0.1848) * 0.2
  }
  return o
}
/** Leaky integrated noise: the body of thunder, tremors and engines. */
export function brown(n: number, rng: Rng, leak = 0.996): Float32Array<ArrayBuffer> {
  const o = new Float32Array(n)
  let v = 0
  for (let i = 0; i < n; i++) { v = v * leak + (rng.next() * 2 - 1) * 0.1; o[i] = v }
  return o
}
/** Smooth random curve in 0..1 with about `hz` turns a second. Periodic over n, so it loops. */
export function wander(n: number, hz: number, rng: Rng): Float32Array<ArrayBuffer> {
  const o = new Float32Array(n)
  const steps = Math.max(3, Math.round((n / RATE) * hz))
  const p = Array.from({ length: steps }, () => rng.next())
  for (let i = 0; i < n; i++) {
    const x = (i / n) * steps
    const k = Math.floor(x)
    const t = x - k
    o[i] = p[k % steps]! + (p[(k + 1) % steps]! - p[k % steps]!) * t * t * (3 - 2 * t)
  }
  return o
}
/** Folds the last `fade` seconds over the start with equal power, so a noise loop has no seam. */
export function seamless(x: Float32Array<ArrayBuffer>, fade: number): Float32Array<ArrayBuffer> {
  const f = Math.round(fade * RATE)
  const n = x.length - f
  const o = x.slice(0, n)
  for (let i = 0; i < f; i++) { const t = (i / f) * (Math.PI / 2); o[i] = x[i]! * Math.sin(t) + x[n + i]! * Math.cos(t) }
  return o
}
/** Removes any constant offset, then scales to a loudness (RMS) without letting a peak pass `ceiling`. */
export function level(x: Float32Array<ArrayBuffer>, rms: number, ceiling = 0.9): Float32Array<ArrayBuffer> {
  let mean = 0
  for (const v of x) mean += v
  mean /= x.length
  let sum = 0, peak = 1e-9
  for (let i = 0; i < x.length; i++) { const v = (x[i]! -= mean); sum += v * v; if (Math.abs(v) > peak) peak = Math.abs(v) }
  const g = Math.min(rms / Math.max(1e-9, Math.sqrt(sum / x.length)), ceiling / peak)
  for (let i = 0; i < x.length; i++) x[i]! *= g
  return x
}
/** One-shots: peak level, plus a short fade at both ends against clicks. */
export function shot(x: Float32Array<ArrayBuffer>, peak = 0.8, tail = 0.02): Float32Array<ArrayBuffer> {
  let max = 1e-9
  for (const v of x) max = Math.max(max, Math.abs(v))
  const t = Math.min(x.length, Math.round(tail * RATE))
  for (let i = 0; i < x.length; i++) x[i]! *= (peak / max) * Math.min(1, i / 24, (x.length - 1 - i) / t)
  return x
}
/** Adds a decaying partial: the ring of struck wood, stone, metal or glass. */
export function ring(o: Float32Array<ArrayBuffer>, at: number, freq: number, amp: number, decay: number, attack = 0.0005): void {
  const from = Math.max(0, Math.round(at * RATE))
  const to = Math.min(o.length, from + Math.round(decay * 7 * RATE))
  const w = (TAU * freq) / RATE
  for (let i = from; i < to; i++) { const t = (i - from) / RATE; o[i]! += Math.sin(w * (i - from)) * amp * Math.exp(-t / decay) * Math.min(1, t / attack) }
}
/** Adds a decaying puff of filtered noise: the thud, scrape or hiss of a contact. */
export function puff(o: Float32Array<ArrayBuffer>, at: number, freq: number, q: number, amp: number, decay: number, rng: Rng, attack = 0.001): void {
  const from = Math.max(0, Math.round(at * RATE))
  const to = Math.min(o.length, from + Math.round((attack + decay * 7) * RATE))
  const f = new Filter(freq, q)
  for (let i = from; i < to; i++) {
    const t = (i - from) / RATE
    o[i]! += f.run(rng.next() * 2 - 1).band * amp * (t < attack ? t / attack : Math.exp(-(t - attack) / decay))
  }
}
/** Band-limited enough sawtooth value for a phase in 0..1 and phase step dt. */
export function saw(phase: number, dt: number): number {
  let v = 2 * phase - 1
  if (phase < dt) { const t = phase / dt; v -= t + t - t * t - 1 } else if (phase > 1 - dt) { const t = (phase - 1) / dt; v -= t * t + t + t + 1 }
  return v
}
