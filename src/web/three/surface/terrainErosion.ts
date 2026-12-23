import { Rng } from '../../../sim/core/rng.ts'

/** Slope left once a stream drains so many nodes. The first few are hillside: plain faces between crest and stream. */
const HILLSIDE = 5
const FALL = Float32Array.from({ length: 8000 }, (_, a) => (Math.max(a, HILLSIDE) / HILLSIDE) ** -0.36)

/**
 * Mountains shaped by running water. Every node drains to its steepest neighbour, and in a landscape that has come to rest
 * the slope along a stream falls with a power of the area it drains. Repeating "find the drainage, rebuild heights
 * upstream from the outlets" a dozen times turns noise into branching valleys with sharp divides between them.
 *
 * `slope` is the slope of an undrained hillside, `base` the regional ground the result is laid on, `fixed` marks outlets
 * (rivers, shores, the origin). Returns height above the regional ground, on an n x n grid.
 */
export function carveDrainage(n: number, step: number, slope: Float32Array, base: Float32Array, fixed: Uint8Array, start: Float32Array, seed: number, rounds = 14): Float32Array {
  const N = n * n, rng = new Rng(seed)
  const h = Float32Array.from(start), to = new Int32Array(N), run = new Float32Array(N), area = new Float32Array(N)
  const first = new Int32Array(N + 1), donors = new Int32Array(N), order = new Int32Array(N), steep = new Float32Array(N)
  // Uneven rock breaks up the grid directions.
  for (let i = 0; i < N; i++) steep[i] = slope[i]! * rng.range(0.78, 1.22)
  const DO = [-n - 1, -n, -n + 1, -1, 1, n - 1, n, n + 1], DL = [1, 0, 1, 0, 0, 1, 0, 1].map((d) => (d ? step * Math.SQRT2 : step))
  for (let round = 0; round < rounds; round++) {
    first.fill(0)
    for (let i = 0; i < N; i++) {
      to[i] = i
      const x = i % n
      if (fixed[i] || x === 0 || x === n - 1 || i < n || i >= N - n) continue
      const me = base[i]! + h[i]!
      let best = 0
      for (let k = 0; k < 8; k++) {
        const j = i + DO[k]!, fall = (me - base[j]! - h[j]!) / DL[k]!
        if (fall > best) { best = fall; to[i] = j; run[i] = DL[k]! }
      }
      if (to[i] !== i) first[to[i]! + 1]!++
    }
    for (let i = 0; i < N; i++) first[i + 1]! += first[i]!
    const at = first.slice(0, N)
    for (let i = 0; i < N; i++) if (to[i] !== i) donors[at[to[i]!]!++] = i
    let filled = 0
    for (let i = 0; i < N; i++) if (to[i] === i) order[filled++] = i
    for (let k = 0; k < filled; k++) { const i = order[k]!; for (let d = first[i]!; d < first[i + 1]!; d++) order[filled++] = donors[d]! }
    area.fill(1)
    for (let k = filled - 1; k >= 0; k--) { const i = order[k]!; if (to[i] !== i) area[to[i]!]! += area[i]! }
    for (let k = 0; k < filled; k++) {
      const i = order[k]!, j = to[i]!
      // A closed hollow sinks until it finds a way out.
      if (j === i) { if (!fixed[i]) h[i]! *= 0.86; continue }
      h[i] = h[i]! * 0.35 + 0.65 * (h[j]! + run[i]! * steep[i]! * FALL[Math.min(area[i]!, FALL.length - 1)]!)
    }
  }
  // One soft pass takes the grid out of the faces.
  const out = Float32Array.from(h)
  for (let i = n + 1; i < N - n - 1; i++) {
    if (!fixed[i]) out[i] = h[i]! * 0.36 + (h[i - 1]! + h[i + 1]! + h[i - n]! + h[i + n]!) * 0.11 + (h[i - n - 1]! + h[i - n + 1]! + h[i + n - 1]! + h[i + n + 1]!) * 0.05
  }
  return out
}
