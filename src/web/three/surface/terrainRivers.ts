import { WATER_NONE } from '../../../sim/constants.ts'
import { eachNeighbor } from '../../../sim/core/grid.ts'
import { hashInts, Rng } from '../../../sim/core/rng.ts'
import type { World } from '../../../sim/types.ts'
import { macroAt, SPAN, type Geography, type NearCell } from './terrainMacro.ts'
import { clamp, mix, smooth, type Noise2 } from './terrainNoise.ts'

/** Floats per river segment: x0 z0 y0 half-width0, x1 z1 y1 half-width1, discharge. */
export const SEG = 9
/** Longest segment, used to widen bucket queries. */
export const SEG_MAX = 130
const BUCKET = 640, SIDE = (SPAN * 2) / BUCKET

export interface Rivers {
  segs: Float32Array
  count: number
  /** Calls fn with the offset of every segment that may touch the box. */
  near(x0: number, z0: number, x1: number, z1: number, fn: (o: number) => void): void
}

/** Discharge 0.5 is the smallest channel the hydrology keeps; 100 and more is a great river. */
const RIVER_MIN = 0.5
export const halfWidth = (q: number): number => clamp(2.3 * Math.sqrt(q), 1.8, 75)

interface Node { x: number; z: number; y: number; q: number }

/** Follows planet.river and planet.downstream around the origin and turns each step into a meandering channel. */
export function buildRivers(world: World, cells: NearCell[], geo: Geography, noise: Noise2): Rivers {
  const p = world.planet, home = cells[0]!.cell
  const near = new Map(cells.map((c) => [c.cell, c]))
  const isRiver = (c: number): boolean => p.water[c] === WATER_NONE && p.river[c]! > RIVER_MIN
  const feeder = new Map<number, number>()
  for (const { cell } of cells) {
    const d = p.downstream[cell]!
    if (d < 0 || p.river[cell]! <= RIVER_MIN || !near.has(d)) continue
    const best = feeder.get(d)
    if (best === undefined || p.river[cell]! > p.river[best]!) feeder.set(d, cell)
  }
  const groundAt = (x: number, z: number): number => macroAt(geo.base, x, z) * geo.calm(Math.hypot(x, z))
  const nodes = new Map<number, Node>()
  const node = (c: number): Node => {
    const known = nodes.get(c)
    if (known) return known
    const at = near.get(c)!, rng = new Rng(hashInts(world.meta.seedHash, c, 23)), q = p.river[c]!
    const n: Node = { x: at.x, z: at.z, y: 0, q }
    if (p.water[c] !== WATER_NONE) n.y = macroAt(geo.water, at.x, at.z)
    else if (c === home) {
      // Beside the origin, never through it: the settlement stands on the bank.
      const up = feeder.get(c), down = p.downstream[c]!, a = up === undefined ? null : near.get(up)!, b = down < 0 ? null : near.get(down)!
      const dx = (b?.x ?? 0) - (a?.x ?? -(b?.x ?? 1)), dz = (b?.z ?? 0) - (a?.z ?? -(b?.z ?? 0)), l = Math.hypot(dx, dz) || 1
      const side = rng.chance(0.5) ? 1 : -1, d = halfWidth(q) + rng.range(125, 175)
      n.x = (-dz / l) * d * side; n.z = (dx / l) * d * side
      n.y = -1.1 - 0.03 * halfWidth(q)
    } else {
      n.x += rng.range(-1000, 1000); n.z += rng.range(-1000, 1000)
      n.y = groundAt(n.x, n.z) - 2.5
    }
    nodes.set(c, n)
    return n
  }
  const land = cells.filter(({ cell }) => isRiver(cell)).map(({ cell }) => cell)
  for (const c of land) node(c)
  // Water runs downhill: lower what lies downstream, then lift whatever still falls below its outlet. The level at home stays.
  const fixed = new Set([home])
  for (const c of land) {
    const trail: number[] = []
    for (let x = c; x >= 0 && isRiver(x) && trail.length < 40; x = p.downstream[x]!) { trail.push(x); if (x === home) { for (const t of trail) fixed.add(t); break } }
  }
  const settle = (fn: (n: Node, d: Node, dc: number) => boolean): void => {
    for (let pass = 0, moved = true; moved && pass < 60; pass++) {
      moved = false
      for (const c of land) {
        const d = p.downstream[c]!
        if (d >= 0 && near.has(d) && p.river[d]! > 0) moved = fn(node(c), node(d), d) || moved
      }
    }
  }
  settle((n, d, dc) => { if (d.y <= n.y - 0.39 || fixed.has(dc) || p.water[dc] !== WATER_NONE) return false; d.y = n.y - 0.4; return true })
  settle((n, d) => { if (n.y >= d.y + 0.19) return false; n.y = d.y + 0.2; return true })

  const out: number[] = []
  const channel = (a: Node, b: Node, before: { x: number; z: number }, after: { x: number; z: number }, hw0: number, hw1: number, q: number, seed: number): void => {
    const len = Math.hypot(b.x - a.x, b.z - a.z)
    if (len < 1) return
    const close = Math.min(Math.hypot(a.x, a.z), Math.hypot(b.x, b.z)) < 5600
    const n = Math.max(8, Math.ceil((len * 1.15) / (close ? 15 : 75)))
    const m0x = (b.x - before.x) * 0.5, m0z = (b.z - before.z) * 0.5, m1x = (after.x - a.x) * 0.5, m1z = (after.z - a.z) * 0.5
    const flat = 1 - 0.45 * smooth(0.01, 0.12, Math.abs(a.y - b.y) / len), wave = Math.max(270, Math.max(hw0, hw1) * 25), swing = Math.min(wave * 0.45, 380) * flat
    const xs: number[] = [], zs: number[] = []
    let shore = n
    for (let i = 0; i <= n; i++) {
      const t = i / n, t2 = t * t, t3 = t2 * t
      const h0 = 2 * t3 - 3 * t2 + 1, h1 = t3 - 2 * t2 + t, h2 = 3 * t2 - 2 * t3, h3 = t3 - t2
      let x = h0 * a.x + h1 * m0x + h2 * b.x + h3 * m1x, z = h0 * a.z + h1 * m0z + h2 * b.z + h3 * m1z
      const tx = (b.x - a.x) / len, tz = (b.z - a.z) / len, s = t * len
      const off = (noise(s / wave, seed * 3.71) * 1.5 + noise(s / (wave * 3.3), seed * 5.13 + 40) * 1.6 * smooth(0, 1500, Math.min(s, len - s))) * swing * smooth(0, 420, Math.min(s, len - s)) + noise(s / 85, seed * 2.17 + 9) * 13 * smooth(0, 90, Math.min(s, len - s))
      x -= tz * off; z += tx * off
      // Bends may wander, but not through the middle of the settlement.
      const r = Math.hypot(x, z), keep = Math.max(hw0, hw1) + 100
      if (r < keep) { x *= keep / Math.max(r, 1); z *= keep / Math.max(r, 1) }
      xs.push(x); zs.push(z)
      if (shore === n && i > 0 && a.y > b.y && macroAt(geo.land, x, z) < 0.13) shore = i
    }
    for (let i = 0; i < n; i++) {
      if (macroAt(geo.land, xs[i + 1]!, zs[i + 1]!) < -0.16 && macroAt(geo.land, xs[i]!, zs[i]!) < -0.16) continue
      // Down to the level of the next reach well before meeting it, so streams that join run side by side at one height.
      const u = clamp(i / shore, 0, 1), v = clamp((i + 1) / shore, 0, 1), e = (t: number): number => smooth(0, 0.82, t)
      out.push(xs[i]!, zs[i]!, mix(a.y, b.y, e(u)), mix(hw0, hw1, u * u * u), xs[i + 1]!, zs[i + 1]!, mix(a.y, b.y, e(v)), mix(hw0, hw1, v * v * v), q)
    }
  }
  for (const { cell: c } of cells) {
    const d = p.downstream[c]!, onward = d >= 0 && near.has(d)
    if (p.river[c]! <= RIVER_MIN) continue
    const n = node(c), dry = isRiver(c), fed = feeder.get(c), w0 = halfWidth(n.q)
    let before: { x: number; z: number } = fed === undefined ? n : node(fed), to = onward ? node(d) : n
    if (onward && p.water[d] !== WATER_NONE && c === home && geo.bay) to = { x: geo.bay.x, z: geo.bay.z, y: macroAt(geo.water, geo.bay.x, geo.bay.z), q: 0 }
    if (dry && fed === undefined) {
      // Head of the river: a brook that comes down from the highest ground nearby.
      let top = -1
      eachNeighbor(p.grid, c, (m) => { if (m !== d && m !== home && near.has(m) && p.water[m] === WATER_NONE && (top < 0 || p.elevation[m]! > p.elevation[top]!)) top = m })
      if (top >= 0) {
        const t = near.get(top)!, x = mix(n.x, t.x, 0.45), z = mix(n.z, t.z, 0.45)
        before = { x, z }
        channel({ x, z, y: Math.max(n.y + 1, groundAt(x, z) + macroAt(geo.ridge, x, z) * 0.3), q: n.q }, n, before, onward ? to : { x: 2 * n.x - x, z: 2 * n.z - z }, 0.7, w0, n.q * 0.6, c + 7919)
      }
    }
    if (onward && (isRiver(d) || dry)) {
      const dd = p.downstream[d]!, main = feeder.get(d) === c
      // The main stem flows on; a tributary comes in at an angle.
      const after = main && isRiver(d) && dd >= 0 && near.has(dd) ? node(dd) : to
      channel(n, to, before, after, w0, isRiver(d) ? Math.min(halfWidth(to.q), w0 * 1.6) : w0 * 1.5, n.q, c)
    }
  }

  const segs = Float32Array.from(out), count = segs.length / SEG
  const buckets: (number[] | undefined)[] = new Array(SIDE * SIDE)
  for (let i = 0; i < count; i++) {
    const o = i * SEG, bi = Math.floor(((segs[o]! + segs[o + 4]!) / 2 + SPAN) / BUCKET), bj = Math.floor(((segs[o + 1]! + segs[o + 5]!) / 2 + SPAN) / BUCKET)
    if (bi < 0 || bj < 0 || bi >= SIDE || bj >= SIDE) continue
    ;(buckets[bj * SIDE + bi] ??= []).push(o)
  }
  return {
    segs, count,
    near(x0, z0, x1, z1, fn) {
      const i0 = Math.max(0, Math.floor((x0 - SEG_MAX + SPAN) / BUCKET)), i1 = Math.min(SIDE - 1, Math.floor((x1 + SEG_MAX + SPAN) / BUCKET))
      const j0 = Math.max(0, Math.floor((z0 - SEG_MAX + SPAN) / BUCKET)), j1 = Math.min(SIDE - 1, Math.floor((z1 + SEG_MAX + SPAN) / BUCKET))
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const list = buckets[j * SIDE + i]
        if (list) for (const o of list) fn(o)
      }
    },
  }
}
