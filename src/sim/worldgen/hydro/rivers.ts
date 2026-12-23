/** Drainage: where every drop goes, which basins hold lakes, and how much water each river carries. */
import { WATER_LAKE, WATER_NONE } from '../../constants.ts'
import { smoothstep } from '../../core/dmath.ts'
import { MAX_NEIGHBORS } from '../../core/grid.ts'
import type { Planet } from '../../types.ts'
import { components } from '../fields.ts'
import { isSea, maxLakeCells, meanC, potentialEvaporation, runoff, spacingOf } from './shared.ts'

/** Water behind one unit of `river`, km3 per year: a stream. */
const STREAM_KM3 = 0.4
/** Weaker flows are not rivers. */
const MIN_RIVER = 0.5
/** Basins shallower than this fill with silt and marsh; the river crosses them. Metres. */
const MIN_LAKE_DEPTH = 35

interface Drainage {
  /** Next cell on the way out, -1 at the end. Always visited earlier than the cell itself, so there are no cycles. */
  down: Int32Array
  /** Water level that lets the cell drain: its own height, or the lip of the basin it lies in. */
  level: Int16Array
  /** Land cells from the outlets upstream. */
  order: Int32Array
}

/** Priority flood: water climbs from the outlets and always enters the lowest cell next, so each cell learns its cheapest way out. */
function flood(p: Planet, outlets: readonly number[]): Drainage {
  const g = p.grid, n = g.count
  const down = new Int32Array(n).fill(-1), level = Int16Array.from(p.elevation), order = new Int32Array(n)
  const seen = new Uint8Array(n)
  let visited = 0, size = 0, serial = 0
  // Heap entries pack level, arrival number and cell into one exact double.
  const heap = new Float64Array(n + 1)
  const push = (c: number): void => {
    const key = ((level[c]! + 32768) * 262144 + serial++) * 262144 + c
    let i = size++
    while (i > 0) {
      const up = (i - 1) >> 1
      if (heap[up]! <= key) break
      heap[i] = heap[up]!
      i = up
    }
    heap[i] = key
  }
  const pop = (): number => {
    const top = heap[0]!, last = heap[--size]!
    let i = 0
    for (;;) {
      let kid = 2 * i + 1
      if (kid >= size) break
      if (kid + 1 < size && heap[kid + 1]! < heap[kid]!) kid++
      if (heap[kid]! >= last) break
      heap[i] = heap[kid]!
      i = kid
    }
    heap[i] = last
    return top % 262144
  }
  for (const c of outlets) { seen[c] = 1; push(c) }
  while (size > 0) {
    const c = pop()
    if (!isSea(p.water[c]!)) order[visited++] = c
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const o = g.neighbors[c * MAX_NEIGHBORS + k]!
      if (o < 0 || seen[o] || isSea(p.water[o]!)) continue
      seen[o] = 1
      level[o] = Math.max(level[o]!, level[c]!)
      down[o] = c
      push(o)
    }
  }
  return { down, level, order: order.slice(0, visited) }
}

/** Cells of a basin in the order rising water covers them, starting at the deepest. */
function fillingOrder(p: Planet, basin: readonly number[], limit: number): number[] {
  const g = p.grid
  const inside = new Set(basin)
  let start = basin[0]!
  for (const c of basin) if (p.elevation[c]! < p.elevation[start]!) start = c
  const out: number[] = [], edge = [start]
  inside.delete(start)
  while (edge.length > 0 && out.length < limit) {
    let low = 0
    for (let i = 1; i < edge.length; i++) if (p.elevation[edge[i]!]! < p.elevation[edge[low]!]!) low = i
    const c = edge.splice(low, 1)[0]!
    out.push(c)
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const o = g.neighbors[c * MAX_NEIGHBORS + k]!
      if (inside.delete(o)) edge.push(o)
    }
  }
  return out
}

/** Rivers and lakes from elevation and precip: fills downstream, river and lake cells. Reusable after terrain edits. */
export function routeRivers(p: Planet): void {
  const g = p.grid, n = g.count
  const outlets: number[] = []
  for (let c = 0; c < n; c++) {
    if (p.water[c] === WATER_LAKE) p.water[c] = WATER_NONE
    if (!isSea(p.water[c]!)) continue
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const o = g.neighbors[c * MAX_NEIGHBORS + k]!
      if (o >= 0 && !isSea(p.water[o]!)) { outlets.push(c); break }
    }
  }
  if (outlets.length === 0) { // a world without a sea drains to its lowest point
    let low = 0
    for (let c = 1; c < n; c++) if (p.elevation[c]! < p.elevation[low]!) low = c
    if (!isSea(p.water[low]!)) outlets.push(low)
  }

  /** Yearly gain of each cell in mm, and the share of passing water that desert riverbeds lose. */
  const gain = new Float32Array(n), loss = new Float32Array(n)
  const step = spacingOf(g) / 0.0175
  for (let c = 0; c < n; c++) {
    if (isSea(p.water[c]!)) continue
    const thirst = potentialEvaporation(meanC(p, c))
    // Where even midsummer stays below freezing, snow builds ice instead of rivers.
    gain[c] = runoff(p.precip[c]!, meanC(p, c)) * smoothstep(-3, 4, meanC(p, c) + p.tempSwing[c]! / 100)
    loss[c] = Math.min(0.5, 0.025 * step * (1 - smoothstep(0.1, 0.5, p.precip[c]! / thirst)))
  }

  let net = flood(p, outlets)
  const limit = maxLakeCells(g)
  const basins = components(g, (c) => net.level[c]! > p.elevation[c]! && !isSea(p.water[c]!), (a, b) => net.level[a] === net.level[b])
    .filter((cells) => cells.some((c) => net.level[c]! - p.elevation[c]! >= MIN_LAKE_DEPTH))
  const basinOf = new Int32Array(n).fill(-1)
  basins.forEach((cells, i) => { for (const c of cells) basinOf[c] = i })

  // Follow the water down once to learn which basins overflow. In dry country the sun drinks the lake first and it has no outlet.
  const flow = Float64Array.from(gain)
  const inflow = new Float64Array(basins.length)
  const closed: number[] = []
  for (let i = net.order.length - 1; i >= 0; i--) {
    const c = net.order[i]!, to = net.down[c]!, b = basinOf[c]!
    let out = flow[c]! * (1 - loss[c]!)
    if (b >= 0) {
      inflow[b]! += out
      if (to >= 0 && basinOf[to] === b) continue
      // Last cell of the basin: everything upstream has arrived.
      const lake = fillingOrder(p, basins[b]!, limit)
      out = inflow[b]!
      let covered = 0
      for (const l of lake) {
        const evaporated = potentialEvaporation(meanC(p, l)) - p.precip[l]! + gain[l]!
        if (evaporated > out * (covered === 0 ? 2 : 1)) break
        out -= evaporated
        covered++
      }
      const full = covered === lake.length
      for (let j = 0; j < covered; j++) p.water[lake[j]!] = WATER_LAKE
      if (!full) { closed.push(lake[0]!); continue }
    }
    if (to >= 0) flow[to]! += Math.max(0, out)
  }
  if (closed.length > 0) net = flood(p, [...outlets, ...closed])

  flow.set(gain)
  for (let c = 0; c < n; c++) if (p.water[c] === WATER_LAKE) flow[c] = p.precip[c]! - potentialEvaporation(meanC(p, c))
  const dead = new Uint8Array(n)
  for (const c of closed) markLake(p, c, dead)
  const unit = (4 * Math.PI * p.radiusKm * p.radiusKm) / n / 1e6 / STREAM_KM3
  p.river.fill(0)
  p.downstream.fill(-1)
  for (let i = net.order.length - 1; i >= 0; i--) {
    const c = net.order[i]!, to = net.down[c]!
    const lake = p.water[c] === WATER_LAKE
    if (!lake) {
      const size = flow[c]! * unit
      p.river[c] = size >= MIN_RIVER ? size : 0
    }
    if (dead[c] || to < 0) continue
    p.downstream[c] = to
    flow[to]! += Math.max(0, lake ? flow[c]! : flow[c]! * (1 - loss[c]!))
  }
}

/** Marks the lake around a closed basin's lowest cell: rivers end there. */
function markLake(p: Planet, start: number, dead: Uint8Array): void {
  dead[start] = 1
  if (p.water[start] !== WATER_LAKE) return
  const stack = [start]
  while (stack.length > 0) {
    const c = stack.pop()!
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const o = p.grid.neighbors[c * MAX_NEIGHBORS + k]!
      if (o >= 0 && !dead[o] && p.water[o] === WATER_LAKE) { dead[o] = 1; stack.push(o) }
    }
  }
}
