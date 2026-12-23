import { BUILDINGS } from '../../../sim/constants.ts'
import type { SettlementLayout, TerrainField } from '../types.ts'

/** Small things people walk around at arm's length rather than avoid like a house. */
const LOW = new Set(['hearth', 'well', 'market', 'monument'].map((b) => BUILDINGS.indexOf(b as (typeof BUILDINGS)[number])))

/** Radius in metres of the small fixtures a layout may carry beside its buildings. Others can be stepped over. */
const SOLID: Record<string, number> = { tent: 2.2, campfire: 1, stall: 1.3, cart: 1.3, haystack: 1.4, woodpile: 1, rack: 0.8, train: 3, plane: 5 }

/** Walking grid over a settlement: houses, walls and water block, streets are preferred. Ground checks and heights are filled in as needed. */
export class NavGrid {
  readonly half: number
  private readonly n: number
  private readonly cell: number
  private readonly x0: number
  private readonly z0: number
  /** 0 not looked at, 1 free, 2 street, 3 blocked. */
  private readonly kind: Uint8Array
  private readonly ground: Float32Array
  private readonly field: TerrainField
  // Search state, reused by every search.
  private readonly cost: Float32Array
  private readonly from: Int32Array
  private readonly seen: Uint32Array
  private readonly heap: Int32Array
  private readonly rank: Float32Array
  private run = 0

  constructor(field: TerrainField, layout: SettlementLayout) {
    this.field = field
    // Armies camp outside the settlement and have to find their way as well.
    const camps = (layout as { camps?: { x: number; z: number; r: number }[] }).camps ?? []
    this.half = Math.min(430, Math.max(70, layout.radius * 1.3 + 35, ...camps.map((c) => Math.max(Math.abs(c.x - layout.center.x), Math.abs(c.z - layout.center.z)) + c.r + 12)))
    this.cell = Math.max(1.4, (this.half * 2) / 256)
    this.n = Math.ceil((this.half * 2) / this.cell)
    this.x0 = layout.center.x - this.half
    this.z0 = layout.center.z - this.half
    const size = this.n * this.n
    this.kind = new Uint8Array(size)
    this.ground = new Float32Array((this.n + 1) * (this.n + 1)).fill(NaN)
    this.cost = new Float32Array(size)
    this.from = new Int32Array(size)
    this.seen = new Uint32Array(size)
    this.heap = new Int32Array(size)
    this.rank = new Float32Array(size)
    for (const r of layout.roads) this.stroke(r.points, r.width * 0.5, 2)
    if (layout.walls) {
      this.stroke(layout.walls.points, 1.1, 3)
      for (const g of layout.walls.gates) this.disc(g.x, g.z, 4.5, 2)
    }
    for (const f of (layout as { fixtures?: { type: string; x: number; z: number; size: number }[] }).fixtures ?? []) if (SOLID[f.type]) this.disc(f.x, f.z, SOLID[f.type]! * (f.type === 'tent' ? f.size || 1 : 1), 3)
    for (const b of layout.buildings) {
      const pad = LOW.has(b.kind) ? -0.1 : 0.45, hw = b.w / 2 + pad, hd = b.d / 2 + pad, c = Math.cos(b.rot), s = Math.sin(b.rot), step = this.cell * 0.7
      if (LOW.has(b.kind) && b.w > 8) continue
      for (let u = -hw; u <= hw + step; u += step) for (let v = -hd; v <= hd + step; v += step) { const a = Math.min(u, hw), q = Math.min(v, hd); this.mark(b.x + a * c + q * s, b.z - a * s + q * c, 3) }
    }
  }
  private index(x: number, z: number): number {
    const i = Math.floor((x - this.x0) / this.cell), j = Math.floor((z - this.z0) / this.cell)
    return i < 0 || j < 0 || i >= this.n || j >= this.n ? -1 : j * this.n + i
  }
  private mark(x: number, z: number, k: number): void { const i = this.index(x, z); if (i >= 0) this.kind[i] = k }
  private disc(x: number, z: number, r: number, k: number): void { for (let a = -r; a <= r; a += this.cell * 0.7) for (let b = -r; b <= r; b += this.cell * 0.7) if (a * a + b * b <= r * r) this.mark(x + a, z + b, k) }
  private stroke(p: number[], r: number, k: number): void {
    for (let i = 2; i < p.length; i += 2) {
      const dx = p[i]! - p[i - 2]!, dz = p[i + 1]! - p[i - 1]!, m = Math.max(1, Math.ceil(Math.hypot(dx, dz) / (this.cell * 0.7)))
      for (let q = 0; q <= m; q++) this.disc(p[i - 2]! + (dx * q) / m, p[i - 1]! + (dz * q) / m, r, k)
    }
  }
  private at(i: number): number {
    let k = this.kind[i]!
    if (k === 0 || k === 2) {
      if (k === 2) return 2
      const x = this.x0 + ((i % this.n) + 0.5) * this.cell, z = this.z0 + (Math.floor(i / this.n) + 0.5) * this.cell
      k = this.kind[i] = this.field.walkable(x, z) ? 1 : 3
    }
    return k
  }
  free(x: number, z: number): boolean { const i = this.index(x, z); return i < 0 ? this.field.walkable(x, z) : this.at(i) !== 3 }
  /** Moves a point to open ground close by. Returns false when there is none within reach. */
  settle(p: { x: number; z: number }, reach = 14): boolean {
    if (this.free(p.x, p.z)) return true
    for (let r = this.cell; r <= reach; r += this.cell) for (let a = 0; a < 12; a++) {
      const x = p.x + Math.cos(a * 0.5236 + r) * r, z = p.z + Math.sin(a * 0.5236 + r) * r
      if (this.free(x, z)) { p.x = x; p.z = z; return true }
    }
    return false
  }
  /** Ground height, exact outside the grid and interpolated from cached corners inside it. */
  height(x: number, z: number): number {
    const u = (x - this.x0) / this.cell, v = (z - this.z0) / this.cell, i = Math.floor(u), j = Math.floor(v)
    if (i < 0 || j < 0 || i >= this.n || j >= this.n) return this.field.heightAt(x, z)
    const a = this.corner(i, j), b = this.corner(i + 1, j), c = this.corner(i, j + 1), d = this.corner(i + 1, j + 1), s = u - i, t = v - j
    return (a + (b - a) * s) * (1 - t) + (c + (d - c) * s) * t
  }
  private corner(i: number, j: number): number {
    const k = j * (this.n + 1) + i
    let h = this.ground[k]!
    if (h !== h) h = this.ground[k] = this.field.heightAt(this.x0 + i * this.cell, this.z0 + j * this.cell)
    return h
  }
  clear(ax: number, az: number, bx: number, bz: number): boolean {
    const d = Math.hypot(bx - ax, bz - az), m = Math.ceil(d / (this.cell * 0.6))
    for (let i = 1; i < m; i++) if (!this.free(ax + ((bx - ax) * i) / m, az + ((bz - az) * i) / m)) return false
    return true
  }
  /** Waypoints from a to b as [x, z, x, z, ...]; a straight line when no better way is found. */
  path(ax: number, az: number, bx: number, bz: number): number[] {
    const start = this.index(ax, az), goal = this.index(bx, bz)
    if (start < 0 || goal < 0 || start === goal || this.clear(ax, az, bx, bz)) return [bx, bz]
    const { n, cost, from, seen, heap, rank } = this, run = ++this.run, gi = goal % n, gj = Math.floor(goal / n)
    let size = 0, budget = 24000
    const guess = (i: number): number => { const dx = Math.abs((i % n) - gi), dz = Math.abs(Math.floor(i / n) - gj); return (Math.max(dx, dz) + 0.414 * Math.min(dx, dz)) * 0.8 }
    const push = (i: number, f: number): void => {
      if (size >= heap.length) return
      let k = size++
      while (k > 0) { const up = (k - 1) >> 1; if (rank[up]! <= f) break; heap[k] = heap[up]!; rank[k] = rank[up]!; k = up }
      heap[k] = i; rank[k] = f
    }
    const pop = (): number => {
      const top = heap[0]!, i = heap[--size]!, f = rank[size]!
      let k = 0
      for (;;) { let c = 2 * k + 1; if (c >= size) break; if (c + 1 < size && rank[c + 1]! < rank[c]!) c++; if (rank[c]! >= f) break; heap[k] = heap[c]!; rank[k] = rank[c]!; k = c }
      heap[k] = i; rank[k] = f
      return top
    }
    seen[start] = run; cost[start] = 0; from[start] = -1
    push(start, guess(start))
    let found = false
    while (size > 0 && budget-- > 0) {
      const c = pop()
      if (c === goal) { found = true; break }
      const ci = c % n, cj = Math.floor(c / n), base = cost[c]!
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue
        const i = ci + di, j = cj + dj
        if (i < 0 || j < 0 || i >= n || j >= n) continue
        const t = j * n + i, k = t === goal ? 1 : this.at(t)
        if (k === 3 || (di && dj && (this.at(cj * n + i) === 3 || this.at(j * n + ci) === 3))) continue
        const g = base + (di && dj ? 1.414 : 1) * (k === 2 ? 0.8 : 1.15)
        if (seen[t] === run && cost[t]! <= g) continue
        seen[t] = run; cost[t] = g; from[t] = c
        push(t, g + guess(t))
      }
    }
    if (!found) return [bx, bz]
    const cells: number[] = []
    for (let c = goal; c >= 0; c = from[c]!) cells.push(c)
    cells.reverse()
    // Pull the string tight: keep only corners that are needed to see around things.
    const out: number[] = [], px = (c: number): number => this.x0 + ((c % n) + 0.5) * this.cell, pz = (c: number): number => this.z0 + (Math.floor(c / n) + 0.5) * this.cell
    let x = ax, z = az, i = 1
    while (i < cells.length) {
      let j = i
      while (j + 1 < cells.length && j - i < 40 && this.clear(x, z, px(cells[j + 1]!), pz(cells[j + 1]!))) j++
      x = px(cells[j]!); z = pz(cells[j]!)
      if (j < cells.length - 1) out.push(x, z)
      i = j + 1
    }
    out.push(bx, bz)
    return out
  }
}
