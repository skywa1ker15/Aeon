import { clamp } from '../core/dmath.ts'
import { MAX_NEIGHBORS, type Grid } from '../core/grid.ts'
import { ascending } from './fields.ts'

const PASSES = 6

/**
 * Wears the raw relief down in place. Each pass lets oversteep slopes slump, then runs water from the highest cell to
 * the lowest: it cuts in proportion to slope and the square root of the area drained, and drops its load where the
 * slope eases, in pits and at the coast. `sea` is the provisional sea level.
 */
export function erode(g: Grid, height: Float32Array, sea: number, spacingKm: number): void {
  const talus = clamp(80 * spacingKm, 1400, 3200)
  const drained = new Float32Array(g.count), load = new Float32Array(g.count)
  for (let pass = 0; pass < PASSES; pass++) {
    for (let c = 0; c < g.count; c++) {
      if (height[c]! < sea) continue
      for (let k = 0; k < MAX_NEIGHBORS; k++) {
        const n = g.neighbors[c * MAX_NEIGHBORS + k]!
        if (n < 0) continue
        const excess = height[c]! - height[n]! - talus
        if (excess <= 0) continue
        height[c]! -= excess * 0.2
        height[n]! += excess * 0.2
      }
    }
    drained.fill(1)
    load.fill(0)
    const order = ascending(height)
    for (let i = g.count - 1; i >= 0; i--) {
      const c = order[i]!
      if (height[c]! < sea) break
      let to = -1, low = Infinity
      for (let k = 0; k < MAX_NEIGHBORS; k++) {
        const n = g.neighbors[c * MAX_NEIGHBORS + k]!
        if (n >= 0 && height[n]! < low) { low = height[n]!; to = n }
      }
      const drop = height[c]! - low
      if (drop <= 0) { // a pit: silt it up towards its outlet
        height[c]! += Math.min(load[c]!, 1 - drop)
        continue
      }
      const flow = Math.sqrt(drained[c]!)
      const cut = Math.min(0.3 * drop, 0.022 * flow * drop)
      const carried = load[c]! + cut
      const dropped = Math.min(0.25 * drop, 0.3 * Math.max(0, carried - 0.12 * flow * drop))
      height[c]! += dropped - cut
      drained[to]! += drained[c]!
      if (low < sea) height[to]! += Math.min(0.3 * (carried - dropped), 0.5 * (sea - low)) // delta
      else load[to]! += carried - dropped
    }
  }
}
