import * as THREE from 'three'

/** What a face is made of. The shader looks colour and texture up per building, so one shape serves many looks. */
export const PART = {
  wall: 0, roof: 1, wood: 2, glass: 3, stone: 4, trim: 5, cloth: 6, metal: 7, earth: 8, dark: 9, straw: 10, accent: 11, concrete: 12, curtain: 13, ember: 14, lamp: 15, plaster: 16, brick: 17, hull: 18, solar: 19,
} as const
export type Part = (typeof PART)[keyof typeof PART]
/** Vertex motion: sails about Z, water wheels about X, cloth in the wind. Hubs are fixed so the shader needs no pivot attribute. */
export const SPIN = { none: 0, sails: 1, wheel: 2, wave: 3 } as const
export const SAIL_HUB = [0, 10.2, 4.1] as const
export const WHEEL_HUB = [5.4, 1.5, 0] as const

export type RoofStyle = 'thatch' | 'flat' | 'gable' | 'dome' | 'tiered' | 'conical'
type P3 = readonly [number, number, number]

/**
 * Small modelling kit. Every face gets flat normals (lathes get smooth ones), texture coordinates in metres and a
 * part id. `fine` is false when building the distant version: callers skip small parts.
 */
export class Kit {
  readonly fine: boolean
  private pos: number[] = []
  private nor: number[] = []
  private uv: number[] = []
  private kit: number[] = []
  private idx: number[] = []
  private ox = 0
  private oy = 0
  private oz = 0
  private c = 1
  private s = 0
  spin = 0
  /** 0..1 darkening baked into following faces. */
  shade = 1
  private rnd = 1

  constructor(fine: boolean) { this.fine = fine }

  /** Runs `fn` in a frame moved to (x, y, z) and turned by `ry`. */
  at(x: number, y: number, z: number, ry: number, fn: () => void): void {
    const { ox, oy, oz, c, s } = this
    this.ox = ox + x * c + z * s; this.oy = oy + y; this.oz = oz - x * s + z * c
    const cr = Math.cos(ry), sr = Math.sin(ry)
    this.c = c * cr - s * sr; this.s = s * cr + c * sr
    fn()
    this.ox = ox; this.oy = oy; this.oz = oz; this.c = c; this.s = s
  }
  private vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, part: number, shade: number): number {
    this.pos.push(this.ox + x * this.c + z * this.s, this.oy + y, this.oz - x * this.s + z * this.c)
    this.nor.push(nx * this.c + nz * this.s, ny, -nx * this.s + nz * this.c)
    this.uv.push(u, v)
    this.kit.push(part, this.rnd, this.spin, Math.round(shade * 255))
    return this.pos.length / 3 - 1
  }
  /** Convex face, counter-clockwise seen from outside. The first edge sets the horizontal of the texture. */
  face(p: readonly P3[], part: number, shades?: readonly number[], uvs?: readonly (readonly [number, number])[]): void {
    let nx = 0, ny = 0, nz = 0
    for (let i = 0; i < p.length; i++) {
      const a = p[i]!, b = p[(i + 1) % p.length]!
      nx += (a[1] - b[1]) * (a[2] + b[2]); ny += (a[2] - b[2]) * (a[0] + b[0]); nz += (a[0] - b[0]) * (a[1] + b[1])
    }
    const l = Math.hypot(nx, ny, nz)
    if (l < 1e-6) return
    nx /= l; ny /= l; nz /= l
    let ux = p[1]![0] - p[0]![0], uy = p[1]![1] - p[0]![1], uz = p[1]![2] - p[0]![2]
    const ul = Math.hypot(ux, uy, uz) || 1
    ux /= ul; uy /= ul; uz /= ul
    const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux
    const first = this.pos.length / 3
    p.forEach((q, i) => {
      const t = uvs?.[i]
      this.vertex(q[0], q[1], q[2], nx, ny, nz, t ? t[0] : q[0] * ux + q[1] * uy + q[2] * uz, t ? t[1] : q[0] * vx + q[1] * vy + q[2] * vz, part, (shades?.[i] ?? 1) * this.shade)
    })
    for (let i = 2; i < p.length; i++) this.idx.push(first, first + i - 1, first + i)
  }
  /** Box standing on y0, without a bottom unless asked. `taper` shrinks the top, `eave` darkens the upper edge of the sides. */
  box(cx: number, y0: number, cz: number, w: number, h: number, d: number, part: number, o: { top?: boolean; bottom?: boolean; taper?: number; eave?: number; foot?: number } = {}): void {
    const x = w / 2, z = d / 2, t = o.taper ?? 1, X = x * t, Z = z * t, y1 = y0 + h
    const sh = [o.foot ?? 0.88, o.foot ?? 0.88, o.eave ?? 1, o.eave ?? 1]
    const f = (a: P3, b: P3, c: P3, d2: P3): void => this.face([a, b, c, d2], part, sh)
    f([cx - x, y0, cz + z], [cx + x, y0, cz + z], [cx + X, y1, cz + Z], [cx - X, y1, cz + Z])
    f([cx + x, y0, cz + z], [cx + x, y0, cz - z], [cx + X, y1, cz - Z], [cx + X, y1, cz + Z])
    f([cx + x, y0, cz - z], [cx - x, y0, cz - z], [cx - X, y1, cz - Z], [cx + X, y1, cz - Z])
    f([cx - x, y0, cz - z], [cx - x, y0, cz + z], [cx - X, y1, cz + Z], [cx - X, y1, cz - Z])
    if (o.top !== false) this.face([[cx - X, y1, cz + Z], [cx + X, y1, cz + Z], [cx + X, y1, cz - Z], [cx - X, y1, cz - Z]], part)
    if (o.bottom) this.face([[cx - x, y0, cz - z], [cx + x, y0, cz - z], [cx + x, y0, cz + z], [cx - x, y0, cz + z]], part, [0.5, 0.5, 0.5, 0.5])
  }
  /** Squared timber (or wall bar) between two points. */
  beam(a: P3, b: P3, t: number, part: number, t2 = t): void {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], l = Math.hypot(dx, dy, dz) || 1
    const ax = dx / l, ay = dy / l, az = dz / l
    // side = axis × up (or × x when vertical), over = side × axis
    let sx = -az, sy = 0, sz = ax
    if (Math.abs(ay) > 0.95) { sx = 1; sz = 0 }
    const sl = Math.hypot(sx, sy, sz); sx /= sl; sz /= sl
    const ox = sy * az - sz * ay, oy = sz * ax - sx * az, oz = sx * ay - sy * ax
    const h = t / 2, k = t2 / 2
    const c = (e: P3, i: number, j: number): P3 => [e[0] + sx * h * i + ox * k * j, e[1] + sy * h * i + oy * k * j, e[2] + sz * h * i + oz * k * j]
    const ring = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const
    for (let i = 0; i < 4; i++) { const [p, q] = ring[i]!, [r, s] = ring[(i + 1) % 4]!; this.face([c(a, p, q), c(b, p, q), c(b, r, s), c(a, r, s)], part) }
    this.face(ring.map(([p, q]) => c(b, p, q)).reverse(), part)
    this.face(ring.map(([p, q]) => c(a, p, q)), part)
  }
  /** Surface of revolution from [radius, height] pairs, bottom to top. */
  lathe(cx: number, cz: number, profile: readonly (readonly [number, number])[], seg: number, part: number, o: { shades?: readonly number[]; squash?: number } = {}): void {
    const rMax = Math.max(...profile.map((p) => p[0])), around = Math.max(1, Math.round((Math.PI * 2 * rMax) / 2.4)) * 2.4
    const sq = o.squash ?? 1
    let len = 0
    for (let j = 1; j < profile.length; j++) {
      const [r0, y0] = profile[j - 1]!, [r1, y1] = profile[j]!, dl = Math.hypot(r1 - r0, y1 - y0)
      if (dl < 1e-5) continue
      const nr = (y1 - y0) / dl, ny = (r0 - r1) / dl, first = this.pos.length / 3
      for (let i = 0; i <= seg; i++) {
        const t = i / seg, a = t * Math.PI * 2, c = Math.cos(a), s = Math.sin(a)
        this.vertex(cx + c * r0, y0, cz + s * r0 * sq, c * nr, ny, s * nr, -t * around, len, part, (o.shades?.[j - 1] ?? 1) * this.shade)
        this.vertex(cx + c * r1, y1, cz + s * r1 * sq, c * nr, ny, s * nr, -t * around, len + dl, part, (o.shades?.[j] ?? 1) * this.shade)
        if (i > 0) { const k = first + i * 2; this.idx.push(k, k - 2, k - 1, k, k - 1, k + 1) }
      }
      len += dl
    }
  }
  /** Round post or pipe, capped. */
  post(x: number, y0: number, z: number, r: number, h: number, part: number, seg = 6, top = r): void { this.lathe(x, z, [[r, y0], [top, y0 + h], [0, y0 + h]], seg, part) }

  // ── openings, on a wall facing +Z of the current frame
  window(x: number, y: number, z: number, w: number, h: number, o: { shutters?: boolean; frame?: number | undefined; sill?: boolean } = {}): void {
    this.rnd = (this.rnd * 73 + 41) % 251 + 1
    if (this.fine && o.frame !== undefined) {
      const t = 0.09, d = 0.07
      this.box(x, y - t, z + d / 2, w + t * 2, t, d + (o.sill ? 0.08 : 0), o.frame, { foot: 0.7 })
      this.box(x, y + h, z + d / 2, w + t * 2, t * 1.3, d, o.frame, { bottom: true })
      this.box(x - w / 2 - t / 2, y, z + d / 2, t, h, d, o.frame, { top: false })
      this.box(x + w / 2 + t / 2, y, z + d / 2, t, h, d, o.frame, { top: false })
    }
    this.face([[x - w / 2, y, z + 0.025], [x + w / 2, y, z + 0.025], [x + w / 2, y + h, z + 0.025], [x - w / 2, y + h, z + 0.025]], PART.glass, undefined, [[0, 0], [1, 0], [1, 1], [0, 1]])
    if (this.fine && o.shutters) for (const e of [-1, 1]) this.box(x + e * (w / 2 + w * 0.27 + 0.1), y, z + 0.03, w * 0.5, h, 0.06, PART.trim)
  }
  door(x: number, y: number, z: number, w: number, h: number, o: { frame?: number; double?: boolean; part?: number; step?: boolean } = {}): void {
    const f = o.frame ?? PART.wood
    if (this.fine) {
      this.box(x, y + h, z + 0.07, w + 0.36, 0.16, 0.14, f, { bottom: true })
      for (const e of [-1, 1]) this.box(x + e * (w / 2 + 0.09), y, z + 0.06, 0.16, h, 0.12, f, { top: false })
      if (o.step !== false) this.box(x, y - 0.5, z + 0.36, w + 0.5, 0.42, 0.72, PART.stone)
    }
    const leaf = (x0: number, x1: number): void => this.face([[x0, y, z + 0.03], [x1, y, z + 0.03], [x1, y + h, z + 0.03], [x0, y + h, z + 0.03]], o.part ?? PART.wood, [0.7, 0.7, 0.62, 0.62])
    if (o.double) { leaf(x - w / 2, x - 0.02); leaf(x + 0.02, x + w / 2) } else leaf(x - w / 2, x + w / 2)
  }
  /** Runs `fn` once per side wall with that wall's outside turned to +Z. Sides: 0 front, 1 right, 2 back, 3 left. */
  sides(w: number, d: number, fn: (side: number, length: number, z: number) => void): void {
    for (let i = 0; i < 4; i++) this.at(0, 0, 0, (i * Math.PI) / 2, () => fn(i, i % 2 ? d : w, (i % 2 ? w : d) / 2))
  }

  // ── roofs over a w × d plan, ridge along X
  gable(w: number, d: number, y: number, rise: number, part: number, o: { over?: number; t?: number; ends?: number; overEnd?: number } = {}): void {
    const oz = o.over ?? 0.5, ox = o.overEnd ?? 0.35, t = o.t ?? 0.14, W = w / 2 + ox, D = d / 2 + oz, ye = y - (rise * oz) / (d / 2), r = y + rise
    const T = t * 1.15
    this.face([[-W, ye + T, D], [W, ye + T, D], [W, r + T, 0], [-W, r + T, 0]], part, [1, 1, 0.94, 0.94])
    this.face([[W, ye + T, -D], [-W, ye + T, -D], [-W, r + T, 0], [W, r + T, 0]], part, [1, 1, 0.94, 0.94])
    this.face([[-W, ye, D], [W, ye, D], [W, ye + T, D], [-W, ye + T, D]], part, [0.6, 0.6, 0.85, 0.85])
    this.face([[W, ye, -D], [-W, ye, -D], [-W, ye + T, -D], [W, ye + T, -D]], part, [0.6, 0.6, 0.85, 0.85])
    const edge = t > 0.25 ? part : PART.wood
    for (const e of [1, -1]) {
      const q = (a: P3, b: P3, c: P3, f: P3): void => this.face(e > 0 ? [a, b, c, f] : [b, a, f, c], edge)
      q([e * W, ye, D], [e * W, r, 0], [e * W, r + T, 0], [e * W, ye + T, D])
      q([e * W, r, 0], [e * W, ye, -D], [e * W, ye + T, -D], [e * W, r + T, 0])
      if (o.ends !== undefined) { const p: P3[] = [[(e * w) / 2, y, (e * d) / 2], [(e * w) / 2, y, (-e * d) / 2], [(e * w) / 2, r, 0]]; this.face(p, o.ends, [0.95, 0.95, 0.7]) }
    }
    if (this.fine) {
      this.face([[W, ye, D], [-W, ye, D], [-W, r, 0], [W, r, 0]], PART.wood, [0.55, 0.55, 0.3, 0.3])
      this.face([[-W, ye, -D], [W, ye, -D], [W, r, 0], [-W, r, 0]], PART.wood, [0.55, 0.55, 0.3, 0.3])
    }
  }
  /** Hipped roof. `ridge` is half its ridge length; `curve` bends the slope and `lift` raises the corners. */
  hip(w: number, d: number, y: number, rise: number, part: number, o: { over?: number; t?: number; ridge?: number; curve?: number; lift?: number } = {}): void {
    const over = o.over ?? 0.5, t = o.t ?? 0.16, R = o.ridge ?? Math.max(0, (w - d) / 2), curve = o.curve ?? 0, lift = o.lift ?? 0
    const W = w / 2 + over, D = d / 2 + over, ye = y - (rise * over) / (d / 2) * (curve ? 0.35 : 1), H = y + rise - ye
    const bands = curve ? (this.fine ? 4 : 2) : 1, cols = lift && this.fine ? 6 : 1
    const point = (side: number, f: number, s: number, dy: number): P3 => {
      const hx = W + (R - W) * f, hz = D * (1 - f), yy = ye + H * (f + (f * f - f) * curve) + lift * Math.abs(s) ** 3 * (1 - f) ** 2 + dy
      return side === 0 ? [s * hx, yy, hz] : side === 1 ? [hx, yy, -s * hz] : side === 2 ? [-s * hx, yy, -hz] : [-hx, yy, s * hz]
    }
    for (let side = 0; side < 4; side++) for (let c = 0; c < cols; c++) {
      const s0 = -1 + (2 * c) / cols, s1 = -1 + (2 * (c + 1)) / cols
      for (let b = 0; b < bands; b++) this.face([point(side, b / bands, s0, t), point(side, b / bands, s1, t), point(side, (b + 1) / bands, s1, t), point(side, (b + 1) / bands, s0, t)], part)
      this.face([point(side, 0, s0, 0), point(side, 0, s1, 0), point(side, 0, s1, t), point(side, 0, s0, t)], part, [0.6, 0.6, 0.85, 0.85])
      if (this.fine) this.face([point(side, 0, s1, 0), point(side, 0, s0, 0), point(side, 0.5, s0, 0), point(side, 0.5, s1, 0)], PART.wood, [0.55, 0.55, 0.3, 0.3])
    }
  }
  /** Flat roof with parapet; returns nothing to walk into, just a rim and a deck. */
  terrace(w: number, d: number, y: number, part: number, o: { rim?: number; t?: number; deck?: number } = {}): void {
    const rim = o.rim ?? 0.5, t = o.t ?? 0.28
    this.face([[-w / 2 + t, y + 0.05, d / 2 - t], [w / 2 - t, y + 0.05, d / 2 - t], [w / 2 - t, y + 0.05, -d / 2 + t], [-w / 2 + t, y + 0.05, -d / 2 + t]], o.deck ?? PART.roof, [0.8, 0.8, 0.8, 0.8])
    this.sides(w, d, (_s, l, z) => {
      this.face([[-l / 2, y, z], [l / 2, y, z], [l / 2, y + rim, z], [-l / 2, y + rim, z]], part)
      this.face([[-l / 2, y + rim, z], [l / 2, y + rim, z], [l / 2 - t, y + rim, z - t], [-l / 2 + t, y + rim, z - t]], part)
      this.face([[l / 2 - t, y, z - t], [-l / 2 + t, y, z - t], [-l / 2 + t, y + rim, z - t], [l / 2 - t, y + rim, z - t]], part, [0.6, 0.6, 0.9, 0.9])
    })
  }
  dome(cx: number, cz: number, y: number, r: number, h: number, part: number, seg = this.fine ? 20 : 10): void {
    const n = this.fine ? 7 : 4
    // Slightly pointed, so it reads as built rather than inflated.
    this.lathe(cx, cz, Array.from({ length: n + 1 }, (_, i) => { const a = (i / n) * Math.PI * 0.5; return [r * Math.cos(a) ** 0.92, y + h * (Math.sin(a) * 0.93 + (i / n) ** 4 * 0.07)] as const }), seg, part)
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2))
    g.setAttribute('aKit', new THREE.BufferAttribute(new Uint8Array(this.kit), 4))
    g.setIndex(this.idx)
    return g
  }
}
