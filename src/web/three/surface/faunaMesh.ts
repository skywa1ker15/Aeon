import * as THREE from 'three'

/**
 * Skin builder for animal bodies. A body is a set of limbs: curves with elliptical cross-sections.
 * Limbs marked `blend` form one smooth distance field; their tube vertices are pulled onto that field
 * and take its gradient as normal, so shoulders, necks and haunches flow into each other without seams
 * while the triangle count stays that of plain tubes. Everything else (horns, hair, wings, fins) is
 * laid on top. Lengths are in body units and scaled to metres once, in `build`.
 */

/** Cross-section: centre, half-height, half-width as a fraction of the half-height. */
export type Station = readonly [x: number, y: number, z: number, r: number, w: number]
/** Writes aRig (part, weight, index, second weight) into out[0..3] and aJoint (lengths) into out[4..7]. */
export type Rig = (u: number, x: number, y: number, z: number, out: number[]) => void
/** Writes linear r, g, b and gloss into out. `u` runs 0..1 along the limb. */
export type Paint = (tag: string, u: number, x: number, y: number, z: number, nx: number, ny: number, nz: number, out: number[]) => void
export type Lod = 0 | 1

/** Body parts understood by the vertex shader (faunaMaterial.ts). */
export const PART = { torso: 0, neck: 1, leg: 2, tail: 3, wing: 4, mote: 5 } as const

interface Limb { stations: readonly Station[]; rings: [number, number]; sides: [number, number]; cap: [number, number]; blend: number; ruffle: number; rig: Rig; tag: string }
interface Sheet { nu: [number, number]; nv: [number, number]; at: (u: number, v: number) => readonly [number, number, number]; thickness: number; rig: Rig; tag: string }
interface Field { seg: Float64Array; k: number; x: number; y: number; z: number; r: number }

const SEG = 10
const smooth = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
export { smooth as ramp }

/** Catmull-Rom through the stations, u in 0..1 by station index. */
function along(st: readonly Station[], u: number, out: number[]): void {
  const n = st.length - 1, f = Math.min(n - 1e-6, Math.max(0, u * n)), i = Math.floor(f), t = f - i
  const a = st[Math.max(0, i - 1)]!, b = st[i]!, c = st[i + 1]!, d = st[Math.min(n, i + 2)]!
  for (let k = 0; k < 5; k++) {
    const p = b[k]!, q = c[k]!, m0 = (q - a[k]!) / 2, m1 = (d[k]! - p) / 2, t2 = t * t, t3 = t2 * t
    out[k] = (2 * t3 - 3 * t2 + 1) * p + (t3 - 2 * t2 + t) * m0 + (3 * t2 - 2 * t3) * q + (t3 - t2) * m1
  }
  out[3] = Math.max(1e-4, out[3]!)
}

export class Skin {
  private limbs: Limb[] = []
  private sheets: Sheet[] = []
  private fields: Field[] = []

  /** `blend` > 0 merges the limb into the common skin with that smoothing radius; `ruffle` breaks a hair limb into tufts. */
  limb(tag: string, stations: readonly Station[], rig: Rig, o: { rings?: [number, number]; sides?: [number, number]; cap?: [number, number]; blend?: number; ruffle?: number } = {}): void {
    const l: Limb = { stations, rig, tag, rings: o.rings ?? [8, 3], sides: o.sides ?? [8, 4], cap: o.cap ?? [1, 1], blend: o.blend ?? 0, ruffle: o.ruffle ?? 0 }
    this.limbs.push(l)
    if (l.blend <= 0) return
    const n = (stations.length - 1) * 3, seg = new Float64Array(n * SEG), a: number[] = [], b: number[] = []
    let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9
    for (let i = 0; i < n; i++) {
      along(stations, i / n, a)
      along(stations, (i + 1) / n, b)
      seg.set([a[0]!, a[1]!, a[2]!, b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!, a[3]!, b[3]! - a[3]!, a[4]!, b[4]! - a[4]!], i * SEG)
      for (const s of [a, b]) {
        const r = s[3]! * Math.max(1, s[4]!)
        x0 = Math.min(x0, s[0]! - r); x1 = Math.max(x1, s[0]! + r); y0 = Math.min(y0, s[1]! - r); y1 = Math.max(y1, s[1]! + r); z0 = Math.min(z0, s[2]! - r); z1 = Math.max(z1, s[2]! + r)
      }
    }
    this.fields.push({ seg, k: l.blend, x: (x0 + x1) / 2, y: (y0 + y1) / 2, z: (z0 + z1) / 2, r: Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2 })
  }
  /** Mirrors a limb description to both sides of the body. */
  pair(make: (side: 1 | -1) => void): void { make(1); make(-1) }
  /** A thin two-sided surface: wings, ears, fins, hanging hair. */
  sheet(tag: string, at: Sheet['at'], rig: Rig, o: { nu: [number, number]; nv: [number, number]; thickness?: number }): void {
    this.sheets.push({ tag, at, rig, nu: o.nu, nv: o.nv, thickness: o.thickness ?? 0.004 })
  }
  ball(tag: string, x: number, y: number, z: number, r: number, rig: Rig): void {
    this.limb(tag, [[x, y, z - r * 0.5, r * 0.87, 1], [x, y, z, r, 1], [x, y, z + r * 0.5, r * 0.87, 1]], rig, { rings: [2, 1], sides: [8, 4], cap: [0.55, 0.55] })
  }

  /** Signed distance to the merged skin. */
  private dist(x: number, y: number, z: number): number {
    let d = 1e9
    for (const f of this.fields) {
      const bx = x - f.x, by = y - f.y, bz = z - f.z
      if (Math.sqrt(bx * bx + by * by + bz * bz) - f.r > d + f.k) continue
      const s = f.seg
      let m = 1e9
      for (let i = 0; i < s.length; i += SEG) {
        const px = x - s[i]!, py = y - s[i + 1]!, pz = z - s[i + 2]!, ex = s[i + 3]!, ey = s[i + 4]!, ez = s[i + 5]!
        let h = (px * ex + py * ey + pz * ez) / (ex * ex + ey * ey + ez * ez + 1e-12)
        h = h < 0 ? 0 : h > 1 ? 1 : h
        const qx = (px - ex * h) / (s[i + 8]! + s[i + 9]! * h), qy = py - ey * h, qz = pz - ez * h
        const e = Math.sqrt(qx * qx + qy * qy + qz * qz) - s[i + 6]! - s[i + 7]! * h
        if (e < m) m = e
      }
      const h = Math.max(0, f.k - Math.abs(d - m)) / f.k
      d = Math.min(d, m) - h * h * f.k * 0.25
    }
    return d
  }

  build(lod: Lod, scale: number, paint: Paint): THREE.BufferGeometry {
    const pos: number[] = [], rig: number[] = [], joint: number[] = [], index: number[] = []
    const info: { tag: string; u: number; skin: boolean }[] = []
    const s: number[] = [0, 0, 0, 0, 0], t0: number[] = [0, 0, 0, 0, 0], t1: number[] = [0, 0, 0, 0, 0], out: number[] = [0, 0, 0, 0, 0, 0, 0, 0]
    const put = (l: { tag: string; rig: Rig }, u: number, skin: boolean, x: number, y: number, z: number): number => {
      pos.push(x, y, z)
      out.fill(0)
      l.rig(u, x, y, z, out)
      rig.push(out[0]!, out[1]!, out[2]!, out[3]!)
      joint.push(out[4]! * scale, out[5]! * scale, out[6]! * scale, out[7]! * scale)
      return info.push({ tag: l.tag, u, skin }) - 1
    }

    for (const l of this.limbs) {
      const n = l.rings[lod], sides = l.sides[lod], skin = l.blend > 0
      let sx = 1, sy = 0, sz = 0
      const ring = (u: number, shift: number, shrink: number): number => {
        along(l.stations, u, s)
        along(l.stations, u - 0.02, t0)
        along(l.stations, u + 0.02, t1)
        let tx = t1[0]! - t0[0]!, ty = t1[1]! - t0[1]!, tz = t1[2]! - t0[2]!
        const tl = Math.hypot(tx, ty, tz) || 1
        tx /= tl; ty /= tl; tz /= tl
        // Carry the side vector along the curve; restart it from +Z when the curve runs along X.
        let k = sx * tx + sy * ty + sz * tz
        if (Math.abs(k) > 0.9) { sx = 0; sy = 0; sz = 1; k = tz }
        sx -= k * tx; sy -= k * ty; sz -= k * tz
        const sl = Math.hypot(sx, sy, sz) || 1
        sx /= sl; sy /= sl; sz /= sl
        const ux = ty * sz - tz * sy, uy = tz * sx - tx * sz, uz = tx * sy - ty * sx, r = s[3]!, w = s[4]!
        const cx = s[0]! + tx * shift * r, cy = s[1]! + ty * shift * r, cz = s[2]! + tz * shift * r
        if (shrink === 0) return put(l, u, skin, cx, cy, cz)
        const first = info.length
        for (let i = 0; i < sides; i++) {
          const a = ((i + 0.5) / sides) * Math.PI * 2, tuft = 1 + l.ruffle * (Math.sin(a * 7 + u * 5) * 0.6 + Math.sin(a * 4 - u * 19 + 2) * Math.sin(u * 13 + a) * 0.8), c = Math.cos(a) * r * w * shrink * tuft, e = Math.sin(a) * r * shrink * tuft
          put(l, u, skin, cx + sx * c + ux * e, cy + sy * c + uy * e, cz + sz * c + uz * e)
        }
        return first
      }
      // Rounded ends: two extra rings where the limb is wide enough to show them.
      const dome = lod === 0 ? (sides > 10 ? [0.36, 0.68, 0.92] : [0.7]) : []
      const pole = ring(0, -l.cap[0], 0), rings: number[] = []
      if (l.cap[0] > 0.3) for (const q of dome.toReversed()) rings.push(ring(0, -l.cap[0] * q, Math.sqrt(1 - q * q)))
      for (let j = 0; j <= n; j++) rings.push(ring(j / n, 0, 1))
      if (l.cap[1] > 0.3) for (const q of dome) rings.push(ring(1, l.cap[1] * q, Math.sqrt(1 - q * q)))
      const end = ring(1, l.cap[1], 0)
      for (let i = 0; i < sides; i++) {
        const k = (i + 1) % sides
        index.push(pole, rings[0]! + k, rings[0]! + i, end, rings.at(-1)! + i, rings.at(-1)! + k)
        for (let j = 0; j + 1 < rings.length; j++) {
          const a = rings[j]!, b = rings[j + 1]!
          index.push(a + i, a + k, b + i, a + k, b + k, b + i)
        }
      }
    }
    for (const q of this.sheets) {
      const nu = q.nu[lod], nv = q.nv[lod], e = 1e-3
      for (const face of [1, -1]) {
        const first = info.length
        for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) {
          const u = i / nu, v = j / nv, p = q.at(u, v), a = q.at(Math.min(1, u + e), v), a0 = q.at(Math.max(0, u - e), v), b = q.at(u, Math.min(1, v + e)), b0 = q.at(u, Math.max(0, v - e))
          const ax = a[0] - a0[0], ay = a[1] - a0[1], az = a[2] - a0[2], bx = b[0] - b0[0], by = b[1] - b0[1], bz = b[2] - b0[2]
          const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx, k = (face * q.thickness * Math.sin(Math.PI * Math.min(0.9, Math.max(0.1, v)))) / (Math.hypot(nx, ny, nz) || 1)
          put(q, u, false, p[0] + nx * k, p[1] + ny * k, p[2] + nz * k)
          // Wings tell the shader which skin is the underside, so it can be tucked away when they fold.
          if (face < 0 && rig.at(-4) === PART.wing) rig[rig.length - 1] = 1
        }
        for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
          const a = first + i * (nv + 1) + j, b = a + nv + 1
          if (face > 0) index.push(a, b, a + 1, b, b + 1, a + 1)
          else index.push(a, a + 1, b, b, a + 1, b + 1)
        }
      }
    }

    // Pull skin vertices onto the merged surface by Newton steps along the gradient.
    const count = info.length, p = new Float32Array(pos), grad = new Float32Array(count * 3), h = 0.004
    for (let i = 0; i < count; i++) {
      if (!info[i]!.skin) continue
      let x = p[i * 3]!, y = p[i * 3 + 1]!, z = p[i * 3 + 2]!, gx = 0, gy = 0, gz = 0
      for (let it = 0; it < 5; it++) {
        const d = this.dist(x, y, z)
        gx = (this.dist(x + h, y, z) - d) / h; gy = (this.dist(x, y + h, z) - d) / h; gz = (this.dist(x, y, z + h) - d) / h
        if (Math.abs(d) < 4e-4) break
        const g = gx * gx + gy * gy + gz * gz + 1e-9, step = Math.max(-0.12, Math.min(0.12, d / Math.sqrt(g))) / Math.sqrt(g)
        x -= gx * step; y -= gy * step; z -= gz * step
      }
      p[i * 3] = x; p[i * 3 + 1] = y; p[i * 3 + 2] = z
      const g = Math.hypot(gx, gy, gz) || 1
      grad[i * 3] = gx / g; grad[i * 3 + 1] = gy / g; grad[i * 3 + 2] = gz / g
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(p, 3))
    geo.setIndex(index)
    geo.computeVertexNormals()
    const nrm = geo.getAttribute('normal').array as Float32Array, coat = new Uint8Array(count * 4), c: number[] = [0, 0, 0, 0]
    for (let i = 0; i < count; i++) {
      const f = info[i]!, k = i * 3
      if (f.skin) { nrm[k] = grad[k]!; nrm[k + 1] = grad[k + 1]!; nrm[k + 2] = grad[k + 2]! }
      const x = p[k]!, y = p[k + 1]!, z = p[k + 2]!, nx = nrm[k]!, ny = nrm[k + 1]!, nz = nrm[k + 2]!
      c[3] = 0
      paint(f.tag, f.u, x, y, z, nx, ny, nz, c)
      // Soft contact shade where limbs meet, read from how fast the field opens up along the normal.
      const ao = f.skin ? 0.5 + 0.5 * smooth(0.1, 0.95, this.dist(x + nx * 0.1, y + ny * 0.1, z + nz * 0.1) / 0.1) : 1
      for (let j = 0; j < 3; j++) coat[i * 4 + j] = Math.round(255 * Math.sqrt(Math.min(1, Math.max(0, c[j]! * ao))))
      coat[i * 4 + 3] = Math.round(255 * Math.min(1, Math.max(0, c[3]!)))
    }
    for (let i = 0; i < p.length; i++) p[i]! *= scale
    geo.setAttribute('aRig', new THREE.BufferAttribute(new Float32Array(rig), 4))
    geo.setAttribute('aJoint', new THREE.BufferAttribute(new Float32Array(joint), 4))
    geo.setAttribute('aCoat', new THREE.BufferAttribute(coat, 4, true))
    geo.computeBoundingSphere()
    // Poses reach beyond the rest shape: raised necks, stretched legs, beating wings.
    geo.boundingSphere!.radius *= 1.25
    return geo
  }
}
