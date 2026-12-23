import { Rng } from '../../../sim/core/rng.ts'
import { LAYER } from './floraAtlas.ts'
import { add, along, card, cross, ellipsoid, lerp, norm, polar, QuadMesh, smooth, thin, tube, walk, type Card, type CrownShade, type Path, type V3 } from './floraMesh.ts'

export const NEAR_QUADS = 1024
export const MID_QUADS = 288

/** Which seasonal clock a plant follows; index into the uSeason uniform. */
export const CLASS = { EVERGREEN: 0, DECIDUOUS: 1, CROP: 2, HERB: 3, BLOOM: 4, FALL: 5 } as const
export interface Variant {
  name: string
  cls: number
  /** Foliage colours: two summer ends of the leaf-to-leaf range, then two autumn (or dry, or ripe) ones. sRGB. */
  tint: [number, number, number, number]
  bark: number
  /** Metres at scale 1. */
  height: number
  radius: number
  /** Distance multiplier for detail switching. */
  lod: number
  /** Layer replacing fallen leaves, or -1 when the spray simply disappears. */
  twig: number
  /** 0 stiff .. 1 whippy */
  flex: number
  /** How strongly dry weather browns it. */
  dry: number
}
export interface TreeVariant extends Variant { build: (near: QuadMesh, mid: QuadMesh) => void }

const TAU = Math.PI * 2
const GOLD = 2.39996

function emit(near: QuadMesh, mid: QuadMesh, r: Rng, cards: Card[], crown: CrownShade, max: number, midMax: number, midGrow: number): void {
  r.shuffle(cards)
  for (let i = 0; i < Math.min(max, cards.length); i++) card(near, cards[i]!, crown)
  for (let i = 0; i < Math.min(midMax, cards.length); i++) card(mid, cards[i]!, crown, midGrow, 0.18)
}

interface Branchy {
  seed: number; h: number; trunk: number
  /** Crown starts and trunk ends at these fractions of the height. */
  clear: number; top: number
  crown: number
  /** Relative crown radius at 0 (bottom) .. 1 (top) of the crown. */
  shape: (t: number) => number
  limbs: number; el0: number; el1: number; curl: number; subs: number
  card: number; cards: number; layer: number; bark: number
  /** Cards turn toward horizontal (acacia) or hang down (birch). */
  flat?: number; hang?: number
  /** Many stems from the ground. */
  shrub?: boolean
  buttress?: boolean
  broken?: boolean
  wander?: number
}

/** Broadleaved trees, savanna trees, shrubs and bare snags: trunk, limbs, side branches, leaf sprays. */
function branchy(o: Branchy): (near: QuadMesh, mid: QuadMesh) => void {
  return (near, mid) => {
    const r = new Rng(o.seed), wander = o.wander ?? 0.09
    const trunk = walk(r, [0, -0.25, 0], [r.range(-0.05, 0.05), 1, r.range(-0.05, 0.05)], o.h * o.top + 0.25, 9, 0.2, wander * 0.55, o.trunk, o.trunk * (o.broken ? 0.45 : 0.22))
    trunk.r[0] = o.trunk * 1.75; trunk.r[1] = o.trunk * 1.02
    trunk.p[1] = add(trunk.p[0]!, [0, 1, 0], Math.min(1.1, o.h * 0.07) + 0.25)
    if (!o.shrub) {
      tube(near, trunk, 8, o.bark, 3, { ao0: 0.62, ao1: 0.6, sway0: 0, sway1: 0.05 })
      tube(mid, thin(trunk, 3), 4, o.bark, 2, { ao0: 0.62, ao1: 0.6, sway0: 0, sway1: 0.05 })
    }
    if (o.buttress) for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU + r.range(-0.3, 0.3), d = polar(a, 0), out = r.range(1.5, 2.6), up = r.range(2.6, 4.4), s = cross(d, [0, 1, 0])
      const base: V3 = [0, -0.3, 0]
      for (const q of [1, -1]) near.quad([add(base, s, 0.16 * q), add(add(base, d, out), s, 0.05 * q), add(add(base, d, o.trunk * 1.15), [0, up * 0.55, 0]), add(add(base, d, o.trunk * 0.7), [0, up, 0])], [mul3(s, q), mul3(s, q), mul3(s, q), mul3(s, q)], [0, 0, 1.5, 2], o.bark, 0, [0.5, 0.6, 0.8, 0.8], [0, 0, 0, 0])
    }
    const base = o.clear * o.h, cy = lerp(base, o.h, o.flat ? 0.55 : 0.46)
    const crown = ellipsoid([0, cy, 0], o.crown, (o.h - base) * (o.flat ? 0.75 : 0.62))
    const cards: Card[] = []
    const spray = (at: V3, d: V3, k: number): void => {
      let dir = norm(add(d, [r.range(-0.55, 0.55), r.range(-0.35, 0.55), r.range(-0.55, 0.55)]))
      if (o.flat) dir = norm([dir[0], dir[1] * 0.25 + 0.06, dir[2]])
      if (o.hang) dir = norm([dir[0] * 0.55, lerp(dir[1], -1, o.hang), dir[2] * 0.55])
      const roll: V3 = o.flat ? [r.range(-0.4, 0.4), 1, r.range(-0.4, 0.4)] : [r.range(-1, 1), r.range(-0.6, 0.6), r.range(-1, 1)]
      const side = norm(cross(dir, roll)), l = o.card * r.range(0.78, 1.25) * k
      cards.push({ at: add(at, dir, -l * 0.12), dir, side, l, w: l * r.range(0.9, 1.1), layer: o.layer, rand: r.next(), sway: 0.5 + 0.5 * r.next() })
    }
    for (let i = 0; i < o.limbs; i++) {
      const t = (i + r.range(0.2, 0.8)) / o.limbs, az = i * GOLD + r.range(-0.35, 0.35), el = lerp(o.el0, o.el1, t) + r.range(-0.12, 0.12)
      const yf = lerp(o.clear, o.top, Math.pow(t, 0.85)) / o.top, from = o.shrub ? { p: [Math.cos(az) * 0.1, 0, Math.sin(az) * 0.1] as V3, r: o.trunk } : along(trunk, yf)
      const reach = o.crown * o.shape(t) * r.range(0.84, 1.12), length = Math.max(0.3, o.shrub ? (o.h * r.range(0.75, 1.02)) / Math.max(0.6, Math.sin(el + 0.2)) : reach / Math.max(0.45, Math.cos(el + o.curl * 0.35)))
      const limb = walk(r, from.p, polar(az, el), length * (o.broken ? r.range(0.25, 0.8) : 1), 4, o.curl, wander, Math.min(from.r * 0.72, o.trunk * lerp(0.5, 0.24, t)), 0.02 + o.trunk * 0.045)
      tube(near, limb, 5, o.bark, 1, { ao0: 0.45, ao1: 0.75, sway0: 0.03, sway1: 0.4 })
      if (i < 11) tube(mid, thin(limb, 1), 3, o.bark, 1, { ao0: 0.45, ao1: 0.7, sway0: 0.03, sway1: 0.4 })
      for (let k = 0; k < o.subs; k++) {
        const f = lerp(0.32, 0.97, (k + r.range(0.1, 0.9)) / o.subs), a = along(limb, f), s = k % 2 ? 1 : -1
        const lateral = norm(cross(a.d, [0, 1, 0])), dir = norm(add(add(mul3(a.d, 0.62), lateral, s * r.range(0.5, 0.95)), [0, r.range(o.flat ? 0 : -0.15, 0.5), 0]))
        const sub = walk(r, a.p, dir, length * lerp(0.46, 0.24, f) * r.range(0.8, 1.2), 2, o.curl * 0.6 - (o.hang ?? 0) * 0.5, wander * 1.4, Math.max(0.014, a.r * 0.6), 0.012)
        tube(near, sub, 3, o.bark, 1, { ao0: 0.6, ao1: 0.8, sway0: 0.25, sway1: 0.6 })
        if (o.cards > 0) for (let q = 0; q < 6; q++) spray(along(sub, lerp(0.35, 1, q / 5)).p, dir, q > 3 ? 0.95 : 0.82)
      }
      if (o.cards > 0) { const e = along(limb, 1); spray(e.p, e.d, 1.05); spray(e.p, e.d, 0.95); spray(along(limb, 0.66).p, [0, 1, 0], 0.9) }
    }
    if (o.cards > 0 && !o.shrub) for (let i = 0; i < 9; i++) spray(along(trunk, r.range(0.9, 1)).p, polar(i * GOLD, r.range(0.3, 1.3)), 1)
    // Loose sprays close the gaps between limbs, mostly near the outside of the crown.
    if (o.cards > 0) for (let i = 0; i < 84; i++) {
      const a = i * GOLD, t = (i + 0.5) / 84, q = r.range(0.5, 0.92), R = o.crown * o.shape(t) * q, y = lerp(base + (o.h - base) * 0.08, o.h * (o.flat ? 0.93 : 0.96), t)
      spray([Math.cos(a) * R, y, Math.sin(a) * R], polar(a, lerp(-0.1, 1.1, t)), 0.85)
    }
    emit(near, mid, r, cards, crown, o.cards, MID_QUADS - mid.quads, Math.pow(o.cards / Math.max(1, MID_QUADS - mid.quads), 0.42))
  }
}
const mul3 = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k]

interface Conifer { seed: number; h: number; trunk: number; clear: number; crown: number; taper: number; whorls: number; per: number; el: number; droop: number; layer: number; wide: number; ragged: number }
/** Straight trunk with whorls of drooping boughs. */
function conifer(o: Conifer): (near: QuadMesh, mid: QuadMesh) => void {
  return (near, mid) => {
    const r = new Rng(o.seed)
    const trunk = walk(r, [0, -0.25, 0], [r.range(-0.03, 0.03), 1, r.range(-0.03, 0.03)], o.h + 0.2, 8, 0.1, 0.012, o.trunk, 0.03)
    trunk.r[0] = o.trunk * 1.6
    tube(near, trunk, 7, LAYER.BARK, 2, { ao0: 0.6, ao1: 0.7, sway0: 0, sway1: 0.05 })
    tube(mid, thin(trunk, 3), 4, LAYER.BARK, 2, { ao0: 0.6, ao1: 0.7, sway0: 0, sway1: 0.05 })
    const width = (t: number): number => o.crown * Math.pow(1 - t, o.taper) + 0.12
    const crown: CrownShade = (p) => {
      const t = Math.max(0, Math.min(1, (p[1] / o.h - o.clear) / (1 - o.clear))), d = Math.hypot(p[0], p[2]) / width(t * 0.98)
      return { n: norm([p[0], 0.42 * Math.hypot(p[0], p[2]) + 0.25, p[2]]), ao: lerp(0.26, 1, smooth(0.15, 1, d)) * lerp(0.68, 1, t) }
    }
    const bough = (m: QuadMesh, at: V3, az: number, el: number, l: number, w: number, roll: number, segs: number, rand: number): void => {
      let p = at, e = el
      const out = polar(az, 0), sw = polar(az + Math.PI / 2, 0)
      for (let s = 0; s < segs; s++) {
        const d = polar(az, e), q = add(p, d, l / segs), up = cross(sw, d), side = norm(add(mul3(sw, Math.cos(roll)), up, Math.sin(roll)))
        const w0 = w * (segs === 1 ? 1 : 1), a: V3 = add(p, side, -w0 / 2), b = add(p, side, w0 / 2), c1 = add(q, side, w0 / 2), d1 = add(q, side, -w0 / 2)
        const sh = [a, b, c1, d1].map(crown), v0 = 0.01 + (s / segs) * 0.97, v1 = 0.01 + ((s + 1) / segs) * 0.97, f0 = s / segs, f1 = (s + 1) / segs
        const nn = sh.map((x) => norm(add(add(x.n, out, 0.15), [0, 0.35, 0]))) as [V3, V3, V3, V3]
        m.quad([a, b, c1, d1], nn, [0.01, v0, 0.99, v1], o.layer, rand, [sh[0]!.ao, sh[1]!.ao, sh[2]!.ao, sh[3]!.ao], [0.15 + f0 * 0.6, 0.15 + f0 * 0.6, 0.15 + f1 * 0.6, 0.15 + f1 * 0.6])
        p = q; e -= o.droop / segs
      }
    }
    for (let i = 0; i < o.whorls; i++) {
      const t0 = 1 - Math.pow(1 - i / o.whorls, 1.42), n = Math.max(4, Math.round(o.per * lerp(1.1, 0.7, t0)))
      for (let k = 0; k < n; k++) {
        // Boughs climb in a loose spiral, never in level tiers.
        const t = Math.min(0.99, t0 + (r.range(-0.6, 0.6) + k / n) / o.whorls * 1.1), y = o.h * lerp(o.clear, 0.975, Math.max(0, t)), R = width(Math.max(0, t)), at = along(trunk, y / o.h), az = (k / n) * TAU + i * 1.13 + r.range(-0.3, 0.3), l = Math.max(0.6, R * r.range(1 - o.ragged, 1.08)), el = lerp(o.el, o.el + 0.75, t * t) + r.range(-0.2, 0.16), w = Math.max(0.42, l * o.wide), rand = r.next()
        if (t < 0.62) tube(near, { p: [at.p, add(at.p, polar(az, el), l * 0.6)], r: [Math.max(0.02, at.r * 0.3), 0.012] }, 3, LAYER.BARK, 1, { ao0: 0.35, ao1: 0.5, sway0: 0.05, sway1: 0.3 })
        const start = add(at.p, polar(az, el), l * 0.06)
        bough(near, start, az, el, l, w, k % 2 ? 0.35 : -0.35, 2, rand)
        // Twigs hang from the outer half of each bough like shingles; they carry the silhouette.
        const hang = add(at.p, polar(az, el), l * 0.42), drop = el - r.range(0.75, 1.05), hl = l * 0.62 + 0.35, hw = w * 1.05 + 0.15
        bough(near, hang, az + r.range(-0.25, 0.25), drop, hl, hw, r.range(-0.25, 0.25), 1, rand)
        bough(mid, hang, az, drop + 0.1, hl * 1.12, hw * 1.25, r.range(-0.2, 0.2), 1, rand)
        if (k % 2 === 0) bough(mid, start, az, el - o.droop * 0.3, l * 1.04, w * 1.2, 0.3, 1, rand)
      }
    }
    const top = along(trunk, 1).p
    for (let k = 0; k < 3; k++) for (const m of [near, mid]) bough(m, add(top, [0, -0.95, 0]), k * 1.05, Math.PI / 2 - 0.02, 1.25, 0.6, 0, 1, r.next())
  }
}

/** Curved ringed trunk, arching fronds folded along the rib, a skirt of dead ones. */
function palm(seed: number, h: number, bend: number, fronds: number, frond: number): (near: QuadMesh, mid: QuadMesh) => void {
  return (near, mid) => {
    const r = new Rng(seed), az0 = r.range(0, TAU), p: V3[] = [], rad: number[] = []
    for (let i = 0; i <= 10; i++) { const t = i / 10, x = bend * t * t; p.push([Math.cos(az0) * x, h * t - 0.2, Math.sin(az0) * x]); rad.push(lerp(0.24, 0.13, t) + (i === 0 ? 0.14 : 0) + (i === 10 ? 0.05 : 0)) }
    const trunk: Path = { p, r: rad }
    tube(near, trunk, 8, LAYER.PALM, 1, { ao0: 0.7, ao1: 0.6, sway0: 0, sway1: 0.04 })
    tube(mid, thin(trunk, 4), 4, LAYER.PALM, 1, { ao0: 0.7, ao1: 0.6, sway0: 0, sway1: 0.04 })
    const top = p[10]!
    const strip = (m: QuadMesh, az: number, el: number, l: number, w: number, fold: number, segs: number, droop: number, rand: number): void => {
      const sw = polar(az + Math.PI / 2, 0)
      let q = add(top, [0, 0.05, 0]), e = el
      for (let s = 0; s < segs; s++) {
        const d = polar(az, e), z = add(q, d, l / segs), d2 = polar(az, e - droop / segs), up0 = cross(sw, d), up1 = cross(sw, d2)
        const f0 = s / segs, f1 = (s + 1) / segs, v0 = 0.01 + f0 * 0.97, v1 = 0.01 + f1 * 0.97, ao0 = lerp(0.45, 1, f0), ao1 = lerp(0.45, 1, f1)
        for (const side of [-1, 1]) {
          const wing0 = norm(add(mul3(sw, side), up0, -fold)), wing1 = norm(add(mul3(sw, side), up1, -fold)), n = norm(add(add(up0, sw, side * 0.45), [0, 0.3, 0]))
          m.quad([q, add(q, wing0, w), add(z, wing1, w), z], [n, n, n, n], [0.5, v0, side > 0 ? 0.99 : 0.01, v1], LAYER.FROND, rand, [ao0, ao0, ao1, ao1], [f0 * 0.6, f0 * 0.8, f1 * 0.9, f1 * 0.7])
        }
        q = z; e -= droop / segs
      }
    }
    for (let i = 0; i < fronds; i++) {
      const t = i / fronds, az = i * GOLD, el = lerp(-0.25, 1.25, Math.pow(t, 0.8)) + r.range(-0.1, 0.1), l = frond * r.range(0.85, 1.1), w = l * 0.17
      strip(near, az, el, l, w, 0.35, 6, lerp(0.9, 1.5, t), 0.1 + t * 0.6)
      if (i % 5 < 3) strip(mid, az, el, l, w * 1.25, 0.3, 2, lerp(0.9, 1.5, t), 0.1 + t * 0.6)
    }
    for (let i = 0; i < 9; i++) strip(near, i * GOLD + 1, -1.05 + r.range(-0.15, 0.1), frond * 0.6, frond * 0.09, 0.2, 2, 0.35, 0.95)
  }
}

/** Ribbed column with upturned arms. */
function cactus(seed: number, h: number, arms: number): (near: QuadMesh, mid: QuadMesh) => void {
  return (near, mid) => {
    const r = new Rng(seed)
    const column = (path: Path, sides: number, midSegs: number): void => {
      tube(near, path, sides, LAYER.CACTUS, 1, { ao0: 0.75, ao1: 1, sway0: 0, sway1: 0 }, 0.4)
      tube(mid, thin(path, midSegs), 5, LAYER.CACTUS, 1, { ao0: 0.75, ao1: 1, sway0: 0, sway1: 0 }, 0.4)
    }
    const capped = (p: V3[], w: number, foot: number): Path => ({ p, r: p.map((_, i) => { const e = p.length - 1 - i; return w * (e === 0 ? 0.05 : e === 1 ? 0.62 : e === 2 ? 0.92 : 1) * (i === 0 ? foot : 1) }) })
    const body: V3[] = [0, 0.12, 0.3, 0.5, 0.68, 0.82, 0.9, 0.955, 0.985, 1].map((t) => [0.03 * h * Math.sin(t * 2), t * h - 0.1 * (1 - t), 0])
    column(capped(body, 0.27, 0.86), 14, 5)
    for (let i = 0; i < arms; i++) {
      const az = i * GOLD + r.range(-0.3, 0.3), y = h * r.range(0.34, 0.6), d = polar(az, 0), out = r.range(0.6, 0.95), up = Math.min(h * 0.94 - y, h * r.range(0.22, 0.46))
      const at = (x: number, z: number): V3 => add([0, y + z, 0], d, x)
      column(capped([at(0.15, 0), at(out * 0.6, 0.02), at(out * 0.93, 0.16), at(out, 0.42), at(out, 0.42 + up * 0.5), at(out, 0.42 + up * 0.85), at(out, 0.42 + up * 0.95), at(out, 0.42 + up)], 0.17, 0.8), 10, 4)
    }
  }
}

const oak = (t: number): number => 0.72 + 0.4 * Math.sin((t * 0.85 + 0.08) * Math.PI) - 0.35 * t
const egg = (t: number): number => Math.sin((0.2 + 0.72 * t) * Math.PI) * 0.9 + 0.2
const B = LAYER.BROAD, OAK = { limbs: 12, el0: 0.12, el1: 1.05, curl: 0.45, subs: 4, layer: B, bark: LAYER.BARK }

const v = (name: string, cls: number, tint: Variant['tint'], bark: number, height: number, radius: number, twig: number, flex: number, dry: number, build: TreeVariant['build']): TreeVariant =>
  ({ name, cls, tint, bark, height, radius, lod: Math.max(0.34, Math.min(1.45, height / 17)), twig, flex, dry, build })
const E = CLASS.EVERGREEN, D = CLASS.DECIDUOUS, T = LAYER.TWIG

/** Index in this list = variant id stored in instances. */
export const TREES: TreeVariant[] = [
  v('oak', D, [0x405424, 0x667a36, 0x6e5232, 0x927244], 0x6b5a48, 16, 7.4, T, 0.5, 0.5, branchy({ ...OAK, seed: 1, h: 16, trunk: 0.46, clear: 0.2, top: 0.72, crown: 7, shape: oak, card: 2.1, cards: 430 })),
  v('oak', D, [0x445828, 0x6c7e39, 0x6a4b33, 0x8c683f], 0x64543f, 18, 6.6, T, 0.5, 0.5, branchy({ ...OAK, seed: 2, h: 18, trunk: 0.42, clear: 0.27, top: 0.76, crown: 6.1, shape: oak, card: 2.05, cards: 430 })),
  v('beech', D, [0x46602b, 0x748a3e, 0x7f5836, 0xa88545], 0x857b6d, 20, 5.6, T, 0.6, 0.5, branchy({ ...OAK, seed: 3, h: 20, trunk: 0.36, clear: 0.24, top: 0.82, crown: 5.2, shape: egg, el0: 0.3, el1: 1.2, card: 1.95, cards: 440 })),
  v('maple', D, [0x4a642c, 0x7a8d40, 0x7d4634, 0xaa7742], 0x7a6d5e, 17, 5.8, T, 0.6, 0.5, branchy({ ...OAK, seed: 4, h: 17, trunk: 0.34, clear: 0.2, top: 0.8, crown: 5.4, shape: egg, el0: 0.35, el1: 1.2, card: 1.95, cards: 440 })),
  v('birch', D, [0x4e6832, 0x778c45, 0x9a8040, 0xbca35c], 0xd6cfc0, 15, 3.6, T, 0.95, 0.5, branchy({ seed: 5, h: 15, trunk: 0.17, clear: 0.24, top: 0.92, crown: 3.1, shape: egg, limbs: 15, el0: 0.55, el1: 1.2, curl: 0.15, subs: 3, card: 1.55, cards: 420, layer: LAYER.BIRCHLEAF, bark: LAYER.BIRCH, hang: 0.62, wander: 0.07 })),
  v('birch', D, [0x526b35, 0x7b8f48, 0xa08644, 0xc2aa62], 0xd2cab9, 17, 3.4, T, 0.95, 0.5, branchy({ seed: 6, h: 17, trunk: 0.18, clear: 0.32, top: 0.93, crown: 2.9, shape: egg, limbs: 15, el0: 0.6, el1: 1.25, curl: 0.1, subs: 3, card: 1.55, cards: 420, layer: LAYER.BIRCHLEAF, bark: LAYER.BIRCH, hang: 0.7, wander: 0.08 })),
  v('spruce', E, [0x303f24, 0x55663c, 0x303f24, 0x55663c], 0x5d4b3c, 22, 3.6, -1, 0.35, 0.2, conifer({ seed: 7, h: 22, trunk: 0.28, clear: 0.07, crown: 3.4, taper: 0.86, whorls: 33, per: 5.4, el: -0.08, droop: 0.55, layer: LAYER.SPRUCE, wide: 0.72, ragged: 0.24 })),
  v('spruce', E, [0x354528, 0x5c6d41, 0x354528, 0x5c6d41], 0x5a4838, 17, 3.2, -1, 0.35, 0.2, conifer({ seed: 8, h: 17, trunk: 0.23, clear: 0.04, crown: 3.1, taper: 0.95, whorls: 31, per: 5.4, el: 0.05, droop: 0.5, layer: LAYER.SPRUCE, wide: 0.74, ragged: 0.3 })),
  v('pine', E, [0x34492a, 0x647a42, 0x34492a, 0x647a42], 0x7d6450, 20, 4.2, -1, 0.4, 0.3, branchy({ seed: 9, h: 20, trunk: 0.3, clear: 0.5, top: 0.92, crown: 3.8, shape: (t) => 1.02 - 0.5 * t, limbs: 13, el0: 0.12, el1: 0.95, curl: 0.35, subs: 4, card: 1.75, cards: 400, layer: LAYER.PINE, bark: LAYER.BARK, wander: 0.1 })),
  v('pine', E, [0x374d2c, 0x6a7f45, 0x374d2c, 0x6a7f45], 0x79604c, 16, 4.6, -1, 0.4, 0.3, branchy({ seed: 10, h: 16, trunk: 0.3, clear: 0.42, top: 0.86, crown: 4.3, shape: (t) => 1 - 0.35 * t, limbs: 12, el0: 0.05, el1: 0.8, curl: 0.45, subs: 4, card: 1.8, cards: 400, layer: LAYER.PINE, bark: LAYER.BARK, wander: 0.14 })),
  v('acacia', E, [0x4e5f2b, 0x7f8c46, 0x8b7f45, 0xa8945a], 0x6e5c49, 8.5, 6.6, -1, 0.4, 1, branchy({ seed: 11, h: 8.5, trunk: 0.27, clear: 0.42, top: 0.62, crown: 6.2, shape: (t) => 1.05 - 0.55 * t, limbs: 10, el0: 0.42, el1: 0.85, curl: -0.28, subs: 5, card: 1.75, cards: 430, layer: LAYER.ACACIA, bark: LAYER.BARK, flat: 1, wander: 0.13 })),
  v('acacia', E, [0x53622f, 0x87914a, 0x94864a, 0xb09b60], 0x67553f, 6.8, 5, -1, 0.4, 1, branchy({ seed: 12, h: 6.8, trunk: 0.21, clear: 0.36, top: 0.6, crown: 4.6, shape: (t) => 1.05 - 0.45 * t, limbs: 9, el0: 0.5, el1: 0.9, curl: -0.3, subs: 5, card: 1.55, cards: 400, layer: LAYER.ACACIA, bark: LAYER.BARK, flat: 1, wander: 0.16 })),
  v('palm', E, [0x41602a, 0x7b8d3c, 0x8a7a45, 0xa08a55], 0x8d7f6a, 11, 4.2, -1, 0.7, 0.4, palm(13, 10, 2.1, 27, 3.7)),
  v('palm', E, [0x3f5e2b, 0x74893b, 0x8a7a45, 0xa08a55], 0x86775f, 8, 4, -1, 0.7, 0.4, palm(14, 6.6, 0.8, 25, 3.5)),
  v('emergent', E, [0x34492a, 0x5f7339, 0x686b38, 0x848047], 0x8d8476, 36, 10.5, -1, 0.35, 0.2, branchy({ seed: 15, h: 36, trunk: 0.72, clear: 0.6, top: 0.84, crown: 10, shape: (t) => 1.05 - 0.4 * t, limbs: 12, el0: 0.35, el1: 1, curl: 0.12, subs: 4, card: 3.3, cards: 430, layer: LAYER.JUNGLE, bark: LAYER.BARK, buttress: true })),
  v('jungle', E, [0x314727, 0x5a6f36, 0x5c6732, 0x7d8344], 0x6f6351, 19, 5.8, -1, 0.5, 0.2, branchy({ ...OAK, seed: 16, h: 19, trunk: 0.32, clear: 0.3, top: 0.8, crown: 5.5, shape: egg, el0: 0.3, el1: 1.1, card: 2.3, cards: 420, layer: LAYER.JUNGLE })),
  v('jungle', E, [0x384f2b, 0x667c3d, 0x636e33, 0x858a4a], 0x77695a, 14, 5, -1, 0.5, 0.2, branchy({ ...OAK, seed: 17, h: 14, trunk: 0.26, clear: 0.22, top: 0.76, crown: 4.8, shape: egg, el0: 0.25, el1: 1.1, card: 2.2, cards: 420, layer: LAYER.JUNGLE })),
  v('snag', E, [0x6e675b, 0x6e675b, 0x6e675b, 0x6e675b], 0x736a5d, 10, 3, -1, 0.15, 0, branchy({ seed: 18, h: 13, trunk: 0.27, clear: 0.3, top: 0.76, crown: 3.4, shape: egg, limbs: 11, el0: 0.2, el1: 0.9, curl: 0.25, subs: 4, card: 1, cards: 0, layer: B, bark: LAYER.BARK, broken: true, wander: 0.2 })),
  v('snag', E, [0x6a6358, 0x6a6358, 0x6a6358, 0x6a6358], 0x6b6256, 13, 3, -1, 0.15, 0, branchy({ seed: 19, h: 17, trunk: 0.3, clear: 0.25, top: 0.8, crown: 2.6, shape: (t) => 1 - 0.6 * t, limbs: 16, el0: -0.05, el1: 0.6, curl: -0.1, subs: 2, card: 1, cards: 0, layer: B, bark: LAYER.BARK, broken: true, wander: 0.1 })),
  v('shrub', D, [0x4a6129, 0x7d8b3f, 0x8b5b26, 0xa97a30], 0x6b5a47, 2.6, 1.9, T, 0.7, 0.6, branchy({ seed: 20, h: 2.6, trunk: 0.045, clear: 0.02, top: 0.4, crown: 1.9, shape: () => 1, limbs: 11, el0: 0.65, el1: 1.35, curl: 0.12, subs: 5, card: 0.72, cards: 440, layer: B, bark: LAYER.BARK, shrub: true, wander: 0.13 })),
  v('scrub', E, [0x5c6638, 0x8d8f58, 0x8a7d50, 0xa5966a], 0x75644f, 1.6, 1.4, -1, 0.5, 0.9, branchy({ seed: 21, h: 1.6, trunk: 0.034, clear: 0.02, top: 0.4, crown: 1.5, shape: () => 1, limbs: 12, el0: 0.45, el1: 1.3, curl: 0.2, subs: 5, card: 0.52, cards: 420, layer: LAYER.SCRUB, bark: LAYER.BARK, shrub: true, wander: 0.2 })),
  v('cactus', E, [0x55713f, 0x7d9258, 0x6f7a4a, 0x8d8f60], 0xe2d8b8, 6, 1.3, -1, 0, 0.3, cactus(22, 6, 4)),
  v('cactus', E, [0x587542, 0x82955c, 0x6f7a4a, 0x8d8f60], 0xe2d8b8, 4.2, 1.1, -1, 0, 0.3, cactus(23, 4.2, 2)),
]
export const TREE = { OAK: 0, OAK2: 1, BEECH: 2, MAPLE: 3, BIRCH: 4, BIRCH2: 5, SPRUCE: 6, SPRUCE2: 7, PINE: 8, PINE2: 9, ACACIA: 10, ACACIA2: 11, PALM: 12, PALM2: 13, EMERGENT: 14, JUNGLE: 15, JUNGLE2: 16, SNAG: 17, SNAG2: 18, SHRUB: 19, SCRUB: 20, CACTUS: 21, CACTUS2: 22 } as const

/** Groups of trees merged into one far billboard: [variant, x, z, scale]. */
export const CLUMPS: { of: number; trees: [number, number, number, number][] }[] = (() => {
  const make = (seed: number, of: number, kinds: number[], n: number, R: number): { of: number; trees: [number, number, number, number][] } => {
    const r = new Rng(seed)
    return { of, trees: Array.from({ length: n }, (_, i) => { const d = Math.sqrt((i + 0.4) / n) * R, a = i * GOLD; return [kinds[i % kinds.length]!, Math.cos(a) * d + r.range(-1, 1), Math.sin(a) * d + r.range(-1, 1), r.range(0.78, 1.15)] }) }
  }
  return [
    make(1, TREE.OAK, [TREE.OAK, TREE.BEECH, TREE.OAK2, TREE.MAPLE], 12, 17), make(2, TREE.BIRCH, [TREE.BIRCH, TREE.BIRCH2], 16, 15), make(3, TREE.SPRUCE, [TREE.SPRUCE, TREE.SPRUCE2], 20, 17),
    make(4, TREE.PINE, [TREE.PINE, TREE.PINE2], 15, 16), make(5, TREE.ACACIA, [TREE.ACACIA, TREE.ACACIA2], 4, 15), make(6, TREE.JUNGLE, [TREE.JUNGLE, TREE.EMERGENT, TREE.JUNGLE2, TREE.JUNGLE], 12, 17),
  ]
})()
/** Clump that stands in for a tree kind at the horizon. */
export const clumpOf = (tree: number): number => tree <= 3 ? 0 : tree <= 5 ? 1 : tree <= 7 ? 2 : tree <= 9 ? 3 : tree <= 11 ? 4 : tree >= 14 && tree <= 16 ? 5 : -1

export function buildTree(i: number): { near: QuadMesh; mid: QuadMesh } {
  const near = new QuadMesh(NEAR_QUADS), mid = new QuadMesh(MID_QUADS)
  TREES[i]!.build(near, mid)
  return { near, mid }
}
