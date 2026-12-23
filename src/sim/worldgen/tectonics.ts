import { clamp01 } from '../core/dmath.ts'
import { MAX_NEIGHBORS, type Grid } from '../core/grid.ts'
import type { Rng } from '../core/rng.ts'
import { components } from './fields.ts'
import type { Noise } from './noise.ts'

export interface Plates {
  count: number
  /** Plate index per cell. */
  id: Uint8Array
  /** Angular velocity vector per plate (xyz). The ground at p moves with spin x p. */
  spin: Float64Array
  /** Plates that carry continental crust. */
  continental: boolean[]
  /** Unique per plate. Where two oceanic plates meet, the denser one sinks. */
  density: number[]
}

/** Motion and crust along plate borders. Arrays are per cell and zero away from borders. */
export interface Borders {
  cells: number[]
  /** Closing speed: positive converges, negative spreads apart. */
  closing: Float32Array
  /** Speed of sliding past each other. */
  sliding: Float32Array
  /** 0..1 continental share of the crust on this side and on the far side. */
  own: Float32Array
  far: Float32Array
  /** 1 where this side is the lighter plate and rides over the other. */
  rides: Uint8Array
}

export function randomDirection(rng: Rng): [number, number, number] {
  for (;;) {
    const x = rng.range(-1, 1), y = rng.range(-1, 1), z = rng.range(-1, 1)
    const l = x * x + y * y + z * z
    if (l > 1 || l < 0.01) continue
    const s = Math.sqrt(l)
    return [x / s, y / s, z / s]
  }
}

/** Splits the sphere into 9 to 20 plates of uneven size with wandering borders, each one connected. */
export function makePlates(g: Grid, rng: Rng, warp: Noise): Plates {
  const count = rng.int(9, 20)
  const seeds: [number, number, number][] = []
  const reach: number[] = []
  for (let i = 0; i < count; i++) {
    // Best of a few candidates keeps the seeds apart without making them regular.
    let best = randomDirection(rng), bestGap = -1
    for (let t = 0; t < 6; t++) {
      const d = randomDirection(rng)
      let gap = 9
      for (const s of seeds) gap = Math.min(gap, (d[0] - s[0]) ** 2 + (d[1] - s[1]) ** 2 + (d[2] - s[2]) ** 2)
      if (gap > bestGap) { bestGap = gap; best = d }
    }
    seeds.push(best)
    reach.push(rng.range(0, 0.28))
  }
  const id = new Uint8Array(g.count)
  for (let c = 0; c < g.count; c++) {
    const x = g.pos[c * 3]!, y = g.pos[c * 3 + 1]!, z = g.pos[c * 3 + 2]!
    const wx = x + 0.55 * warp.fbm(x, y, z, 1.7, 5, 0.55)
    const wy = y + 0.55 * warp.fbm(x + 11.3, y, z, 1.7, 5, 0.55)
    const wz = z + 0.55 * warp.fbm(x, y + 17.9, z, 1.7, 5, 0.55)
    let best = Infinity
    for (let i = 0; i < count; i++) {
      const s = seeds[i]!
      const dx = wx - s[0], dy = wy - s[1], dz = wz - s[2]
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) - reach[i]!
      if (d < best) { best = d; id[c] = i }
    }
  }
  joinFragments(g, id)

  const spin = new Float64Array(count * 3)
  for (let i = 0; i < count; i++) {
    const axis = randomDirection(rng), rate = rng.range(0.35, 1)
    for (let k = 0; k < 3; k++) spin[i * 3 + k] = axis[k]! * rate
  }
  const order = rng.shuffle(Array.from({ length: count }, (_, i) => i))
  const carriers = Math.max(4, Math.round(count * rng.range(0.42, 0.68)))
  const continental = new Array<boolean>(count).fill(false)
  for (let i = 0; i < carriers; i++) continental[order[i]!] = true
  return { count, id, spin, continental, density: rng.shuffle(Array.from({ length: count }, (_, i) => i / count)) }
}

/** Gives stray pieces of a plate to whichever plate surrounds them, so each plate is one body. */
function joinFragments(g: Grid, id: Uint8Array): void {
  const pieces = components(g, () => true, (a, b) => id[a] === id[b])
  const main = new Map<number, number[]>()
  for (const p of pieces) {
    const plate = id[p[0]!]!
    if (p.length > (main.get(plate)?.length ?? 0)) main.set(plate, p)
  }
  const queue: number[] = []
  const settled = new Uint8Array(g.count)
  for (const p of main.values()) for (const c of p) { settled[c] = 1; queue.push(c) }
  for (let head = 0; head < queue.length; head++) {
    const c = queue[head]!
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const n = g.neighbors[c * MAX_NEIGHBORS + k]!
      if (n < 0 || settled[n]) continue
      settled[n] = 1
      id[n] = id[c]!
      queue.push(n)
    }
  }
}

/** Works out how plates move against each other along every border. `crust` is 0 oceanic .. 1 continental. */
export function traceBorders(g: Grid, plates: Plates, crust: Float32Array): Borders {
  const { id, spin, density } = plates
  const cells: number[] = []
  const other = new Int16Array(g.count).fill(-1)
  const normal = new Float32Array(g.count * 3)
  const own = new Float32Array(g.count), far = new Float32Array(g.count)
  const p = g.pos
  for (let c = 0; c < g.count; c++) {
    let n = 0
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const o = g.neighbors[c * MAX_NEIGHBORS + k]!
      if (o < 0 || id[o] === id[c]) continue
      if (other[c]! < 0) other[c] = id[o]!
      if (id[o] !== other[c]) continue
      for (let a = 0; a < 3; a++) normal[c * 3 + a]! += p[o * 3 + a]! - p[c * 3 + a]!
      far[c]! += crust[o]!
      n++
    }
    if (n === 0) continue
    far[c]! /= n
    own[c] = crust[c]!
    cells.push(c)
  }
  // Single cells make a jagged line; averaging along the border recovers its real direction.
  const along = (fields: Float32Array[], width: number, passes: number): void => {
    for (let i = 0; i < passes; i++) {
      for (const f of fields) {
        const next = cells.map((c) => {
          const sum = [f[c * width]!, width > 1 ? f[c * width + 1]! : 0, width > 1 ? f[c * width + 2]! : 0]
          let n = 1
          for (let k = 0; k < MAX_NEIGHBORS; k++) {
            const o = g.neighbors[c * MAX_NEIGHBORS + k]!
            if (o < 0 || id[o] !== id[c] || other[o] !== other[c]) continue
            for (let a = 0; a < width; a++) sum[a]! += f[o * width + a]!
            n++
          }
          return sum.map((s) => s / n)
        })
        cells.forEach((c, j) => { for (let a = 0; a < width; a++) f[c * width + a] = next[j]![a]! })
      }
    }
  }
  along([normal], 3, 6)
  along([own, far], 1, 3)

  const closing = new Float32Array(g.count), sliding = new Float32Array(g.count), rides = new Uint8Array(g.count)
  for (const c of cells) {
    const a = id[c]! * 3, b = other[c]! * 3
    const x = p[c * 3]!, y = p[c * 3 + 1]!, z = p[c * 3 + 2]!
    const sx = spin[b]! - spin[a]!, sy = spin[b + 1]! - spin[a + 1]!, sz = spin[b + 2]! - spin[a + 2]!
    const vx = sy * z - sz * y, vy = sz * x - sx * z, vz = sx * y - sy * x
    const nx = normal[c * 3]!, ny = normal[c * 3 + 1]!, nz = normal[c * 3 + 2]!
    const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
    const toward = (vx * nx + vy * ny + vz * nz) / nl
    closing[c] = -toward
    sliding[c] = Math.sqrt(Math.max(0, vx * vx + vy * vy + vz * vz - toward * toward))
    // Continental crust always floats over oceanic crust; otherwise the lighter plate does.
    const lift = own[c]! - far[c]!
    rides[c] = Math.abs(lift) > 0.35 ? (lift > 0 ? 1 : 0) : density[id[c]!]! < density[other[c]!]! ? 1 : 0
  }
  along([closing, sliding], 1, 2)
  return { cells, closing, sliding, own, far, rides }
}

/** 0..1 strength of a border speed. */
export const strength = (speed: number): number => clamp01(speed / 0.85)
