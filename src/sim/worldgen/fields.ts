/** Helpers for scalar fields on the planet grid. */
import { MAX_NEIGHBORS, type Grid } from '../core/grid.ts'

/** Straight-line distance between two cells on the unit sphere; nearly the angle in radians at map scales. */
export function chord(g: Grid, a: number, b: number): number {
  const p = g.pos
  const x = p[a * 3]! - p[b * 3]!, y = p[a * 3 + 1]! - p[b * 3 + 1]!, z = p[a * 3 + 2]! - p[b * 3 + 2]!
  return Math.sqrt(x * x + y * y + z * z)
}

/** Distance to the nearest source cell and which one it is (-1 = none in reach). With `group`, distances do not cross group borders. */
export function spread(g: Grid, sources: readonly number[], group?: Uint8Array): { dist: Float32Array; from: Int32Array } {
  const dist = new Float32Array(g.count).fill(9)
  const from = new Int32Array(g.count).fill(-1)
  const queue = [...sources]
  for (const s of queue) { dist[s] = 0; from[s] = s }
  for (let head = 0; head < queue.length; head++) {
    const c = queue[head]!, s = from[c]!
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const n = g.neighbors[c * MAX_NEIGHBORS + k]!
      if (n < 0 || from[n] === s || (group && group[n] !== group[c])) continue
      const d = chord(g, n, s)
      if (d < dist[n]! - 1e-6) { dist[n] = d; from[n] = s; queue.push(n) }
    }
  }
  return { dist, from }
}

/** Averages a field with its neighbours. */
export function blur(g: Grid, f: Float32Array, passes: number, keep = 0.5): void {
  const src = new Float32Array(f.length)
  for (let i = 0; i < passes; i++) {
    src.set(f)
    for (let c = 0; c < f.length; c++) {
      let sum = 0, n = 0
      for (let k = 0; k < MAX_NEIGHBORS; k++) {
        const o = g.neighbors[c * MAX_NEIGHBORS + k]!
        if (o >= 0) { sum += src[o]!; n++ }
      }
      f[c] = src[c]! * keep + (sum / n) * (1 - keep)
    }
  }
}

/** Connected groups of cells for which `member` holds, in order of their first cell. */
export function components(g: Grid, member: (c: number) => boolean, same: (a: number, b: number) => boolean = () => true): number[][] {
  const seen = new Uint8Array(g.count)
  const out: number[][] = []
  for (let c = 0; c < g.count; c++) {
    if (seen[c] || !member(c)) continue
    const group = [c]
    seen[c] = 1
    for (let i = 0; i < group.length; i++) {
      for (let k = 0; k < MAX_NEIGHBORS; k++) {
        const n = g.neighbors[group[i]! * MAX_NEIGHBORS + k]!
        if (n < 0 || seen[n] || !member(n) || !same(group[i]!, n)) continue
        seen[n] = 1
        group.push(n)
      }
    }
    out.push(group)
  }
  return out
}

/** Cell indices from lowest to highest value. Packs value and index into one exact double, so the native numeric sort does the work. */
export function ascending(f: Float32Array): Uint32Array {
  let lo = Infinity, hi = -Infinity
  for (const v of f) { if (v < lo) lo = v; if (v > hi) hi = v }
  const scale = 1073741823 / (hi - lo || 1)
  const keys = new Float64Array(f.length)
  for (let i = 0; i < f.length; i++) keys[i] = Math.floor((f[i]! - lo) * scale) * 1048576 + i
  keys.sort()
  return Uint32Array.from(keys, (k) => k % 1048576)
}
/** The value below which a share `q` of the cells lies. */
export const quantile = (f: Float32Array, q: number): number => f[ascending(f)[Math.min(f.length - 1, Math.floor(q * f.length))]!]!
