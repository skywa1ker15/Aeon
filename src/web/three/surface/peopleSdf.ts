/** Signed distance fields and a surface-nets mesher on uneven grids. Used once at start to grow the human body, garments and hair. */
export type Field = (x: number, y: number, z: number) => number
type V3 = readonly [number, number, number]

/**
 * One building block of a field: a capsule with two radii, an ellipsoid or a floor plane. Later blocks blend into
 * what is already there within `k` metres. A single class keeps the inner loop fast.
 */
export class Prim {
  readonly shape: 0 | 1 | 2
  readonly k: number
  readonly cut: boolean
  /** Position, then shape numbers (see `cone` and `blob`). */
  readonly x: number; readonly y: number; readonly z: number
  readonly n: Float64Array
  constructor(shape: 0 | 1 | 2, at: V3, n: number[], k: number, cut = false) { this.shape = shape; this.x = at[0]; this.y = at[1]; this.z = at[2]; this.n = Float64Array.from(n); this.k = Math.max(1e-5, k); this.cut = cut }

  distance(x: number, y: number, z: number): number {
    const n = this.n, px = x - this.x, py = y - this.y, pz = z - this.z
    if (this.shape === 0) {
      const sx = px * n[0]!, sy = py * n[1]!, sz = pz * n[2]!, bx = n[3]!, by = n[4]!, bz = n[5]!, r1 = n[6]!, r2 = n[7]!, back = n[8]!
      const l2 = n[9]!, a2 = n[10]!, il2 = n[11]!, rr = r1 - r2, t = sx * bx + sy * by + sz * bz, u = t - l2
      const qx = sx * l2 - bx * t, qy = sy * l2 - by * t, qz = sz * l2 - bz * t
      const x2 = qx * qx + qy * qy + qz * qz, y2 = t * t * l2, z2 = u * u * l2, kk = n[12]! * x2
      const d = Math.sign(u) * a2 * z2 > kk ? Math.sqrt(x2 + z2) * il2 - r2 : Math.sign(t) * a2 * y2 < kk ? Math.sqrt(x2 + y2) * il2 - r1 : (Math.sqrt(x2 * a2 * il2) + t * rr) * il2 - r1
      return d < 0 ? d * back : d * (back + 1) * 0.5
    }
    if (this.shape === 2) return py
    const ct = n[3]!, st = n[4]!, cy = n[5]!, sy = n[6]!
    const qx = px * cy - pz * sy, q = px * sy + pz * cy, qy = py * ct + q * st, qz = q * ct - py * st
    const ax = qx * n[0]!, ay = qy * n[1]!, az = qz * n[2]!, k0 = Math.sqrt(ax * ax + ay * ay + az * az)
    if (k0 < 1e-3) return n[7]!
    const gx = ax * n[0]!, gy = ay * n[1]!, gz = az * n[2]!
    return (k0 * (k0 - 1)) / Math.sqrt(gx * gx + gy * gy + gz * gz)
  }
}
/** Capsule whose ends have different radii. `flat` squeezes it along one axis around its start point. */
export function cone(a: V3, b: V3, r1: number, r2: number, k = 0.03, flat?: { axis: 0 | 1 | 2; by: number }): Prim {
  const s = [1, 1, 1]
  if (flat) s[flat.axis] = 1 / flat.by
  const bx = (b[0] - a[0]) * s[0]!, by = (b[1] - a[1]) * s[1]!, bz = (b[2] - a[2]) * s[2]!, l2 = bx * bx + by * by + bz * bz, rr = r1 - r2
  return new Prim(0, a, [...s, bx, by, bz, r1, r2, flat ? flat.by : 1, l2, l2 - rr * rr, 1 / l2, Math.sign(rr) * rr * rr], k)
}
/** Ellipsoid, optionally tilted around the X axis (positive leans the top forward) and then around Y. */
export const blob = (c: V3, r: V3, k = 0.03, tilt = 0, turn = 0): Prim => new Prim(1, c, [1 / r[0], 1 / r[1], 1 / r[2], Math.cos(tilt), Math.sin(tilt), Math.cos(turn), Math.sin(turn), -Math.min(...r)], k)
export const carve = (p: Prim): Prim => new Prim(p.shape, [p.x, p.y, p.z], [...p.n], p.k, true)
/** Removes everything below y = 0. */
export const floor = (k: number): Prim => new Prim(2, [0, 0, 0], [], k, true)

const BLOCK = 0.045, REACH = BLOCK * 0.95
/** Folds blocks into one field. Space is split into small cubes that remember which blocks can matter there. */
export function compose(prims: Prim[], mirror: boolean): Field {
  const blocks = new Map<number, Prim[]>()
  const gather = (i: number, j: number, l: number): Prim[] => {
    const x = (i + 0.5) * BLOCK, y = (j + 0.5) * BLOCK, z = (l + 0.5) * BLOCK, d = prims.map((p) => p.distance(x, y, z))
    let low = Infinity
    prims.forEach((p, m) => { if (!p.cut) low = Math.min(low, d[m]!) })
    return prims.filter((p, m) => (p.cut ? d[m]! < REACH + p.k : d[m]! < low + 2 * REACH + p.k))
  }
  let lastKey = -1, last: Prim[] = []
  return (x0, y, z) => {
    const x = mirror && x0 < 0 ? -x0 : x0, i = Math.floor(x / BLOCK), j = Math.floor(y / BLOCK), l = Math.floor(z / BLOCK), key = (i + 64) * 65536 + (j + 64) * 256 + l + 64
    if (key !== lastKey) {
      let b = blocks.get(key)
      if (!b) blocks.set(key, (b = gather(i, j, l)))
      last = b; lastKey = key
    }
    let d = 1e3
    for (let m = 0; m < last.length; m++) {
      const p = last[m]!, e = p.distance(x, y, z), k = p.k
      if (p.cut) { const h = k - Math.abs(d + e); d = Math.max(d, -e) + (h > 0 ? (h * h) / k * 0.25 : 0) }
      else { const h = k - Math.abs(d - e); d = Math.min(d, e) - (h > 0 ? (h * h) / k * 0.25 : 0) }
    }
    return d
  }
}

/** Grid lines from lo to hi whose spacing follows `step(position)`. */
export function lines(lo: number, hi: number, step: (v: number) => number): number[] {
  const out = [lo]
  for (let v = lo; v < hi; ) { v += step(v); out.push(v) }
  return out
}

export interface Shell { pos: number[]; nrm: number[]; idx: number[] }
export const emptyShell = (): Shell => ({ pos: [], nrm: [], idx: [] })

const E = 0.0012
/** Unit gradient of a field written to `out`; returns the field value. */
export function gradient(f: Field, x: number, y: number, z: number, out: number[]): number {
  const gx = f(x + E, y, z) - f(x - E, y, z), gy = f(x, y + E, z) - f(x, y - E, z), gz = f(x, y, z + E) - f(x, y, z - E)
  const l = Math.hypot(gx, gy, gz) || 1
  out[0] = gx / l; out[1] = gy / l; out[2] = gz / l
  return f(x, y, z)
}

/** Work done in small steps, so that a frame can stop in between. */
export type Steps<T> = Generator<void, T>
export function finish<T>(g: Steps<T>): T { for (;;) { const r = g.next(); if (r.done) return r.value } }

/** Meshes the zero level of `f` on the given grid lines. Open where the surface leaves the box. */
export function* surfaceNets(f: Field, xs: number[], ys: number[], zs: number[]): Steps<Shell> {
  const nx = xs.length, ny = ys.length, nz = zs.length, at = (i: number, j: number, k: number): number => i + nx * (j + ny * k)
  const v = new Float32Array(nx * ny * nz)
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) v[at(i, j, k)] = f(xs[i]!, ys[j]!, zs[k]!)
    if (k % 3 === 0) yield
  }
  const cell = new Int32Array(nx * ny * nz).fill(-1)
  const out = emptyShell(), g = [0, 0, 0]
  for (let k = 0; k < nz - 1; k++, yield) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    let sx = 0, sy = 0, sz = 0, n = 0
    const edge = (a: number, b: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number): void => {
      const va = v[a]!, vb = v[b]!
      if (va < 0 === vb < 0) return
      const t = va / (va - vb)
      sx += ax + (bx - ax) * t; sy += ay + (by - ay) * t; sz += az + (bz - az) * t; n++
    }
    const x0 = xs[i]!, x1 = xs[i + 1]!, y0 = ys[j]!, y1 = ys[j + 1]!, z0 = zs[k]!, z1 = zs[k + 1]!
    for (let q = 0; q < 4; q++) {
      const a = q & 1, b = q >> 1
      edge(at(i, j + a, k + b), at(i + 1, j + a, k + b), x0, a ? y1 : y0, b ? z1 : z0, x1, a ? y1 : y0, b ? z1 : z0)
      edge(at(i + a, j, k + b), at(i + a, j + 1, k + b), a ? x1 : x0, y0, b ? z1 : z0, a ? x1 : x0, y1, b ? z1 : z0)
      edge(at(i + a, j + b, k), at(i + a, j + b, k + 1), a ? x1 : x0, b ? y1 : y0, z0, a ? x1 : x0, b ? y1 : y0, z1)
    }
    if (n === 0) continue
    let x = sx / n, y = sy / n, z = sz / n
    // Pull the averaged point onto the true surface, but never out of its cell's neighbourhood.
    for (let s = 0; s < 2; s++) {
      const d = gradient(f, x, y, z, g), m = Math.min(x1 - x0, y1 - y0, z1 - z0) * 0.6, c = Math.max(-m, Math.min(m, d))
      x -= g[0]! * c; y -= g[1]! * c; z -= g[2]! * c
    }
    gradient(f, x, y, z, g)
    cell[at(i, j, k)] = out.pos.length / 3
    out.pos.push(x, y, z)
    out.nrm.push(g[0]!, g[1]!, g[2]!)
  }
  const quad = (a: number, b: number, c: number, d: number, flip: boolean): void => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return
    const p = out.pos, len = (m: number, n: number): number => (p[m * 3]! - p[n * 3]!) ** 2 + (p[m * 3 + 1]! - p[n * 3 + 1]!) ** 2 + (p[m * 3 + 2]! - p[n * 3 + 2]!) ** 2
    const t = len(a, c) <= len(b, d) ? [a, b, c, a, c, d] : [b, c, d, b, d, a]
    if (flip) out.idx.push(t[0]!, t[2]!, t[1]!, t[3]!, t[5]!, t[4]!)
    else out.idx.push(...t)
  }
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const a = v[at(i, j, k)]! < 0
    if (a !== v[at(i + 1, j, k)]! < 0) quad(cell[at(i, j - 1, k - 1)]!, cell[at(i, j, k - 1)]!, cell[at(i, j, k)]!, cell[at(i, j - 1, k)]!, !a)
  }
  for (let k = 1; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const a = v[at(i, j, k)]! < 0
    if (a !== v[at(i, j + 1, k)]! < 0) quad(cell[at(i - 1, j, k - 1)]!, cell[at(i - 1, j, k)]!, cell[at(i, j, k)]!, cell[at(i, j, k - 1)]!, !a)
  }
  for (let k = 0; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const a = v[at(i, j, k)]! < 0
    if (a !== v[at(i, j, k + 1)]! < 0) quad(cell[at(i - 1, j - 1, k)]!, cell[at(i, j - 1, k)]!, cell[at(i, j, k)]!, cell[at(i - 1, j, k)]!, !a)
  }
  return out
}
