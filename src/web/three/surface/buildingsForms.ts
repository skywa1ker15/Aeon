import { hashInts, Rng } from '../../../sim/core/rng.ts'
import { Kit, PART as P, SAIL_HUB, SPIN, WHEEL_HUB, type RoofStyle } from './buildingsKit.ts'

/**
 * Architecture: one function per building kind, drawn at the natural size given in settlementLayout.SIZE.
 * `tier` is the building era: 0 hides and brush, 1 earth and timber, 2 early masonry, 3 arches and iron,
 * 4 industrial, 5 electric and concrete, 6 digital.
 */
export interface Form { style: RoofStyle; tier: number; floors: number; variant: number; tag: string }
type Draw = (k: Kit, f: Form) => void
const TAU = Math.PI * 2

/** Roof of the local style over a plan. Returns the height of its top. */
function roof(k: Kit, style: RoofStyle, w: number, d: number, y: number, o: { ends?: number; plain?: boolean; low?: boolean } = {}): number {
  const ends = o.ends ?? P.wall
  switch (style) {
    case 'thatch': {
      const rise = d * (o.low ? 0.42 : 0.56), R = Math.max(0.3, (w - d) / 2 + d * 0.14)
      k.hip(w, d, y, rise, P.roof, { over: 0.65, t: 0.32, ridge: R })
      k.beam([-R - 0.1, y + rise + 0.3, 0], [R + 0.1, y + rise + 0.3, 0], 0.42, P.roof, 0.3)
      if (k.fine && !o.plain) for (let i = 0; i <= 3; i++) { const x = -R + (2 * R * i) / 3; k.beam([x - 0.05, y + rise - 0.02, 0.5], [x + 0.05, y + rise + 0.72, -0.16], 0.07, P.wood); k.beam([x + 0.05, y + rise - 0.02, -0.5], [x - 0.05, y + rise + 0.72, 0.16], 0.07, P.wood) }
      return y + rise + 0.6
    }
    case 'gable': {
      const rise = d * (o.low ? 0.3 : 0.42)
      k.gable(w, d, y, rise, P.roof, { over: 0.5, t: 0.14, ends })
      if (d > 5) for (const a of [Math.PI / 2, -Math.PI / 2]) k.at(0, 0, 0, a, () => k.window(0, y + rise * 0.18, w / 2 + 0.02, Math.min(0.9, d * 0.1), rise * 0.34, { frame: P.trim }))
      if (k.fine) k.beam([-w / 2 - 0.35, y + rise + 0.2, 0], [w / 2 + 0.35, y + rise + 0.2, 0], 0.22, P.roof, 0.14)
      return y + rise + 0.2
    }
    case 'flat': {
      k.terrace(w, d, y, P.wall, { rim: 0.45, deck: P.roof })
      if (k.fine && !o.plain) for (let x = -w / 2 + 0.7; x < w / 2 - 0.4; x += 1.15) k.beam([x, y - 0.18, d / 2 - 0.1], [x, y - 0.18, d / 2 + 0.42], 0.15, P.wood)
      return y + 0.45
    }
    case 'dome': {
      k.terrace(w, d, y, P.wall, { rim: 0.3, t: 0.2, deck: P.roof })
      const n = Math.max(1, Math.round(w / d - 0.2)), r = Math.min(w / n, d) * 0.4
      for (let i = 0; i < n; i++) {
        const x = (i - (n - 1) / 2) * (w / n)
        k.lathe(x, 0, [[r * 1.04, y], [r * 1.04, y + 0.35]], k.fine ? 18 : 8, P.wall)
        k.dome(x, 0, y + 0.35, r, r * 0.92, P.roof)
        if (k.fine) k.lathe(x, 0, [[0.09, y + 0.3 + r * 0.9], [0.13, y + 0.6 + r * 0.92], [0, y + 1 + r * 0.92]], 6, P.trim)
      }
      return y + r + 1
    }
    case 'tiered': {
      const rise = d * 0.3
      k.hip(w, d, y, rise, P.roof, { over: 0.95, t: 0.16, curve: 0.5, lift: 0.5, ridge: Math.max(0.5, (w - d) / 2 + d * 0.2) })
      const uw = w * 0.52, ud = d * 0.5, y1 = y + rise * 0.55
      k.box(0, y1, 0, uw, 1.5, ud, P.wall, { eave: 0.55 })
      k.sides(uw, ud, (_s, l, z) => { for (const e of [-0.27, 0.27]) k.window(l * e, y1 + 0.62, z, l * 0.24, 0.5, { frame: P.trim }) })
      k.hip(uw, ud, y1 + 1.35, rise * 0.72, P.roof, { over: 0.75, t: 0.14, curve: 0.5, lift: 0.4, ridge: Math.max(0.4, (uw - ud) / 2 + ud * 0.2) })
      if (k.fine) k.beam([-uw * 0.3, y1 + 1.5 + rise * 0.72, 0], [uw * 0.3, y1 + 1.5 + rise * 0.72, 0], 0.2, P.trim, 0.26)
      return y1 + 1.6 + rise * 0.75
    }
    case 'conical': {
      const rise = d * 0.72
      k.hip(w, d, y, rise, P.roof, { over: 0.75, t: 0.3, ridge: Math.max(0, (w - d) / 2) })
      if (k.fine) k.lathe(0, 0, [[0.26, y + rise + 0.1], [0.1, y + rise + 0.55], [0, y + rise + 0.8]], 6, P.wood)
      return y + rise + 0.8
    }
  }
}
/** Corner posts, plates, rails and braces standing slightly proud of a rectangular wall. */
function frame(k: Kit, w: number, d: number, y0: number, floors: number, fh: number): void {
  if (!k.fine) return
  const t = 0.17
  k.sides(w, d, (side, l, z) => {
    for (const e of [-1, 1]) k.beam([e * (l / 2 - 0.05), y0, z], [e * (l / 2 - 0.05), y0 + floors * fh, z], t, P.wood)
    for (let f = 0; f <= floors; f++) k.beam([-l / 2, y0 + f * fh + (f ? -0.09 : 0.09), z], [l / 2, y0 + f * fh + (f ? -0.09 : 0.09), z], t, P.wood, 0.12)
    const n = Math.max(2, Math.round(l / 2.4))
    for (let i = 1; i < n; i++) if (side !== 0) k.beam([(i / n - 0.5) * l, y0, z], [(i / n - 0.5) * l, y0 + floors * fh, z], 0.12, P.wood, 0.1)
    for (let f = 0; f < floors; f++) for (const e of [-1, 1]) k.beam([e * (l / 2 - 0.12), y0 + f * fh + fh * 0.62, z], [e * (l / 2 - 0.95), y0 + f * fh + 0.1, z], 0.1, P.wood, 0.09)
  })
}
const chimney = (k: Kit, x: number, z: number, y0: number, y1: number, t = 0.75): void => {
  k.box(x, y0, z, t, y1 - y0, t, P.stone, { top: false })
  k.box(x, y1, z, t + 0.16, 0.2, t + 0.16, P.stone, { bottom: true })
  if (k.fine) k.box(x, y1 + 0.2, z, t * 0.5, 0.28, t * 0.5, P.brick)
}
const FOOT = -1.8
const footing = (k: Kit, w: number, d: number, h = 0.25): void => k.box(0, FOOT, 0, w + 0.26, h - FOOT, d + 0.26, P.stone)

// ───────────────────────── dwellings
const hut: Draw = (k, f) => {
  if (f.tier === 0) { hideTent(k, f.variant); return }
  if (f.style === 'flat' || f.style === 'dome') {
    k.box(0, FOOT, 0, 4.7, 2.5 - FOOT, 4.4, P.wall, { top: false, eave: 0.9, taper: 0.95 })
    if (f.style === 'flat') k.terrace(4.46, 4.18, 2.5, P.wall, { rim: 0.3, t: 0.22 }); else k.dome(0, 0, 2.4, 2.25, 1.9, P.roof)
    k.at(0, 0, 0.0, 0, () => { k.door(f.variant ? 0.8 : -0.6, 0, 2.17, 0.95, 1.8, { step: false }); if (k.fine) for (let x = -1.7; x < 2; x += 0.85) k.beam([x, 2.2, 1.9], [x, 2.2, 2.5], 0.13, P.wood) })
    k.at(0, 0, 0, Math.PI / 2, () => k.window(0, 1.3, 2.32, 0.5, 0.45))
    return
  }
  if (f.style === 'gable' || f.style === 'tiered') {
    k.box(0, FOOT, 0, 4.9, 1.9 - FOOT, 4, P.wall, { top: false, eave: 0.6 })
    if (f.style === 'gable') k.gable(4.9, 4, 1.9, 1.75, P.roof, { over: 0.55, t: 0.26, ends: P.wall }); else k.hip(4.9, 4, 1.9, 1.7, P.roof, { over: 0.7, t: 0.18, curve: 0.4, lift: 0.25, ridge: 1 })
    k.door(f.variant ? 0.9 : -0.8, 0, 2, 0.95, 1.65, { step: false })
    if (k.fine) for (const e of [-1, 1]) for (const g of [-1, 1]) k.post(e * 2.4, 0, g * 1.95, 0.1, 1.9, P.wood, 5)
    return
  }
  // Round house: low wall, deep conical thatch.
  const r = 2.35, wh = 1.65, seg = k.fine ? 18 : 9
  k.lathe(0, 0, [[r, FOOT], [r, 0], [r * 0.98, wh]], seg, P.wall, { shades: [0.8, 0.85, 0.55] })
  const top = f.style === 'conical' ? 4.2 : 3.7
  k.lathe(0, 0, [[r + 0.55, wh - 0.42], [r + 0.62, wh - 0.12], [r * 0.55, wh + (top - wh) * 0.52], [0.16, top], [0, top + 0.02]], seg, P.roof, { shades: [0.6, 0.95, 1, 1, 1] })
  if (k.fine) {
    k.lathe(0, 0, [[r * 0.7, wh + 0.3], [r + 0.55, wh - 0.42]], seg, P.wood, { shades: [0.3, 0.5] })
    k.lathe(0, 0, [[0.24, top - 0.25], [0.2, top + 0.12], [0.05, top + 0.42]], 7, P.straw)
    for (let i = 0; i < 9; i++) { const a = (i / 9) * TAU + 0.35; k.post(Math.cos(a) * (r + 0.06), 0, Math.sin(a) * (r + 0.06), 0.055, wh, P.wood, 5) }
  }
  k.door(0, 0, r + 0.02, 0.95, 1.5, { step: false })
}
/** Hide tents: a tall pole cone or a low ridge shelter. */
function hideTent(k: Kit, variant: number): void {
  if (variant % 2 === 0) {
    const seg = k.fine ? 13 : 8, r = 2.35, h = 3.7
    k.lathe(0, 0, [[r, -0.5], [r * 0.99, 0.05], [r * 0.55, h * 0.47], [0.24, h]], seg, P.wall, { shades: [0.6, 0.8, 1, 0.8], squash: 0.94 })
    // Smoke-blackened flaps and the poles crossing at the top.
    k.face([[-0.5, 0, r * 0.94], [0.5, 0, r * 0.94], [0.08, 1.7, r * 0.55], [-0.08, 1.7, r * 0.55]], P.dark)
    k.face([[0.5, 0, r * 0.95], [1.05, 0.05, r * 0.86], [0.12, 1.75, r * 0.55], [0.1, 1.72, r * 0.56]], P.wall, [0.7, 0.8, 0.9, 0.9])
    const n = k.fine ? 8 : 4
    for (let i = 0; i < n; i++) { const a = (i / n) * TAU + 0.2; k.beam([Math.cos(a) * 0.3, h - 0.35, Math.sin(a) * 0.3], [-Math.cos(a) * 0.42, h + 0.85 + (i % 3) * 0.16, -Math.sin(a) * 0.42], 0.06, P.wood) }
    if (k.fine) for (let i = 0; i < 9; i++) { const a = (i / 9) * TAU + 0.3; k.box(Math.cos(a) * (r + 0.1), -0.15, Math.sin(a) * (r + 0.1), 0.3, 0.32, 0.26, P.stone) }
  } else {
    const L = 2.1, W = 1.7, h = 1.9
    k.beam([-L - 0.35, h, 0], [L + 0.35, h + 0.05, 0], 0.09, P.wood)
    k.face([[-L, 0, W], [L, 0, W], [L, h, 0.03], [-L, h, 0.03]], P.wall, [0.75, 0.75, 1, 1])
    k.face([[L, 0, -W], [-L, 0, -W], [-L, h, -0.03], [L, h, -0.03]], P.wall, [0.75, 0.75, 1, 1])
    k.face([[-L, 0, -W], [-L, 0, W], [-L, h, 0]], P.wall, [0.6, 0.6, 0.8])
    k.face([[L, 0, W], [L, 0, -W], [L, h, 0]], P.dark)
    k.face([[L, 0, -W * 0.2], [L + 0.12, 0, -W], [L + 0.02, h, 0]], P.wall)
    for (const e of [-1, 1]) { k.beam([e * (L + 0.1), 0, 0.7], [e * (L + 0.1), h + 0.28, -0.1], 0.08, P.wood); k.beam([e * (L + 0.1), 0, -0.7], [e * (L + 0.1), h + 0.28, 0.1], 0.08, P.wood) }
  }
}
const house: Draw = (k, f) => {
  const v = f.variant, modern = f.tier >= 5, fh = 2.55
  if (f.style === 'conical' && f.floors === 1 && !modern) {
    // Two joined round rooms under steep cones.
    for (const [x, z, r] of v === 1 ? ([[0, 0, 3.1]] as const) : ([[-1.4, 0, 2.75], [2.35, -0.5, 1.95]] as const)) {
      const seg = k.fine ? 20 : 10, wh = 2.1
      k.lathe(x, z, [[r + 0.12, FOOT], [r + 0.12, 0.2], [r, 0.22], [r * 0.99, wh]], seg, P.wall, { shades: [0.7, 0.8, 0.85, 0.55] })
      k.lathe(x, z, [[r + 0.6, wh - 0.45], [r + 0.68, wh - 0.12], [r * 0.52, wh + r * 0.82], [0.14, wh + r * 1.55], [0, wh + r * 1.56]], seg, P.roof, { shades: [0.6, 0.95, 1, 1, 1] })
      if (k.fine) { k.lathe(x, z, [[r * 0.7, wh + 0.3], [r + 0.6, wh - 0.45]], seg, P.wood, { shades: [0.3, 0.5] }); k.lathe(x, z, [[0.24, wh + r * 1.45], [0.06, wh + r * 1.55 + 0.6]], 6, P.wood) }
      k.at(x, 0, z, 0, () => { k.door(0, 0.2, r + 0.02, 1, 1.75); k.at(0, 0, 0, 1.15, () => k.window(0, 1, r + 0.01, 0.55, 0.6, { frame: P.trim })) })
    }
    return
  }
  const w = v === 2 ? 6.6 : 8, d = v === 2 ? 6.4 : 5.8, wh = f.floors * fh + 0.2, y0 = 0.28
  footing(k, w, d, y0)
  k.box(0, y0, 0, w, wh, d, P.wall, { top: false, eave: 0.62 })
  const timbered = f.tier >= 1 && f.tier <= 3 && (f.style === 'gable' || f.style === 'tiered' || f.style === 'thatch') && v !== 1
  if (timbered) frame(k, w, d, y0, f.floors, (wh - 0.02) / f.floors)
  const glass = f.tier >= 3, ww = modern ? 1.5 : glass ? 0.95 : 0.6, hh = modern ? 1.35 : glass ? 1.2 : 0.65
  const opt = { frame: P.trim, sill: true, shutters: !modern && f.tier >= 1 && f.style !== 'flat' }
  k.sides(w, d, (side, l, z) => {
    for (let q = 0; q < f.floors; q++) {
      const y = y0 + q * fh + 0.95
      if (side === 0) {
        if (q === 0) { k.door(v === 1 ? -l * 0.3 : -0.4, y0, z, 1, 2, { frame: P.wood }); k.window(l * 0.3, y, z, ww, hh, opt); if (v !== 1) k.window(-l * 0.34, y, z, ww * 0.9, hh, opt); else k.window(l * 0.02, y, z, ww, hh, opt) }
        else for (const x of [-0.31, 0.01, 0.32]) k.window(l * x, y, z, ww * 0.9, hh, opt)
      } else if (side === 2) { for (const x of [-0.25, 0.25]) k.window(l * x, y, z, ww * 0.85, hh * 0.9, { frame: P.trim }) }
      else if (side === 1 || q > 0) k.window(l * 0.12, y, z, ww * 0.85, hh, { frame: P.trim })
    }
  })
  const top = roof(k, f.style, w, d, y0 + wh)
  if (f.tier >= 2 && f.style !== 'dome' && (v !== 1 || f.tier >= 4)) chimney(k, w * 0.27, f.style === 'flat' ? -d * 0.28 : -d * 0.16, y0 + wh - 0.4, f.style === 'flat' ? top + 1 : top + 0.35, f.tier >= 4 ? 0.62 : 0.78)
  if (v === 1) {
    // Lean-to store against the side.
    const lx = -w / 2 - 1.2, y1 = y0 + 2.3
    k.box(lx, FOOT, -0.4, 2.4, 1.75 - FOOT, d * 0.72, P.wood, { top: false, eave: 0.6 })
    k.face([[lx - 1.45, y1 - 0.75, d * 0.36 - 0.1], [-w / 2, y1 + 0.15, d * 0.36 - 0.1], [-w / 2, y1 + 0.15, -d * 0.36 - 0.8], [lx - 1.45, y1 - 0.75, -d * 0.36 - 0.8]], P.roof)
    k.face([[lx - 1.45, y1 - 0.9, d * 0.36 - 0.1], [-w / 2, y1, d * 0.36 - 0.1], [-w / 2, y1 + 0.15, d * 0.36 - 0.1], [lx - 1.45, y1 - 0.75, d * 0.36 - 0.1]], P.roof, [0.6, 0.6, 0.8, 0.8])
  } else if (v === 0 && k.fine) {
    // Porch.
    for (const x of [-1.6, 0.8]) k.beam([x, -0.7, d / 2 + 1.35], [x, 2.35, d / 2 + 1.35], 0.13, P.wood)
    k.beam([-1.75, 2.36, d / 2 + 1.35], [0.95, 2.36, d / 2 + 1.35], 0.13, P.wood)
    k.face([[-1.9, 2.42, d / 2 + 1.6], [1.1, 2.42, d / 2 + 1.6], [1.1, 2.95, d / 2], [-1.9, 2.95, d / 2]], P.roof)
    k.face([[-1.9, 2.34, d / 2 + 1.6], [1.1, 2.34, d / 2 + 1.6], [1.1, 2.42, d / 2 + 1.6], [-1.9, 2.42, d / 2 + 1.6]], P.wood)
  }
  if (f.style === 'flat' && k.fine) { k.beam([w * 0.2, y0, d / 2 + 1], [w * 0.2, y0 + wh + 0.7, d / 2 + 0.02], 0.08, P.wood); k.beam([w * 0.2 + 0.5, y0, d / 2 + 1], [w * 0.2 + 0.5, y0 + wh + 0.7, d / 2 + 0.02], 0.08, P.wood); for (let i = 1; i < 8; i++) { const t = i / 8; k.beam([w * 0.2, y0 + (wh + 0.7) * t, d / 2 + 1 - 0.98 * t], [w * 0.2 + 0.5, y0 + (wh + 0.7) * t, d / 2 + 1 - 0.98 * t], 0.05, P.wood) } }
}
const apartment: Draw = (k, f) => {
  const w = 18, d = 13, n = f.floors, fh = 3, H = n * fh
  footing(k, w, d, 0.4)
  if (f.tier <= 4) {
    // Masonry block: arcaded shops below, regular windows above, cornice, local roof.
    k.box(0, 0.4, 0, w, H, d, P.wall, { top: false, eave: 0.8 })
    k.box(0, 0.4 + fh, 0, w + 0.24, 0.22, d + 0.24, P.trim, { bottom: true })
    k.sides(w, d, (side, l, z) => {
      const cols = Math.round(l / 2.9)
      for (let q = 0; q < n; q++) for (let c = 0; c < cols; c++) {
        const x = ((c + 0.5) / cols - 0.5) * l
        if (q === 0 && side === 0) { if (c === Math.floor(cols / 2)) k.door(x, 0.4, z, 1.5, 2.4, { double: true, frame: P.trim }); else { k.window(x, 0.75, z, 1.9, 1.9, { frame: P.wood }); if (k.fine && c % 2 === f.variant % 2) k.face([[x - 1.2, 2.55, z + 1.2], [x + 1.2, 2.55, z + 1.2], [x + 1.2, 3.05, z + 0.02], [x - 1.2, 3.05, z + 0.02]], P.accent) } }
        else if (q > 0 || c % 2) k.window(x, 0.4 + q * fh + 0.85, z, 1.05, 1.6, { frame: n <= 5 ? P.trim : undefined, sill: true, shutters: f.tier < 4 && f.variant === 0 })
      }
    })
    if (f.tier === 4) { k.box(0, 0.4 + H - 0.2, 0, w + 0.7, 0.45, d + 0.7, P.trim, { bottom: true }); k.terrace(w + 0.2, d + 0.2, 0.65 + H, P.wall, { rim: 0.6 }); for (const x of [-6, 0.6, 6.4]) chimney(k, x, -3, 0.6 + H, 2.8 + H, 0.9) }
    else roof(k, f.style, w, d, 0.4 + H, { plain: true, low: true })
    return
  }
  if (n >= 8) {
    // Tower: podium, glazed shaft with a set-back crown, plant room and mast.
    k.box(0, 0.4, 0, w, 4.2, d, P.concrete, { top: true })
    k.sides(w, d, (_s, l, z) => k.face([[-l / 2 + 0.7, 0.8, z + 0.03], [l / 2 - 0.7, 0.8, z + 0.03], [l / 2 - 0.7, 3.9, z + 0.03], [-l / 2 + 0.7, 3.9, z + 0.03]], P.curtain))
    const y1 = 4.6, h = H - 4.2
    if (f.variant === 0) {
      // Slab with a solid service core standing proud of it.
      k.box(-1.4, y1, 0, w * 0.74, h, d * 0.62, P.curtain, { foot: 1 })
      k.box(w * 0.34, y1, -0.6, 3.6, h + 3, d * 0.5, P.concrete)
      k.box(-3, y1 + h, 0, 5, 1.8, 4, P.metal)
    } else if (f.variant === 1) {
      // Stepped shaft.
      const W = w * 0.72, D = d * 0.84, a = h * 0.52, b = h * 0.3
      k.box(0, y1, 0, W, a, D, P.curtain, { foot: 1 })
      k.box(-W * 0.08, y1 + a, 0, W * 0.8, b, D * 0.8, P.curtain, { foot: 1 })
      k.box(-W * 0.14, y1 + a + b, 0, W * 0.52, h - a - b, D * 0.56, P.curtain, { foot: 1 })
      k.box(-W * 0.14, y1 + h, 0, W * 0.3, 1.6, D * 0.3, P.concrete); k.post(-W * 0.14, y1 + h + 1.6, 0, 0.12, 7, P.metal, 5, 0.04)
    } else {
      // Bowed front: an oval plan drawn as facets, so the bays stay flat.
      const n = k.fine ? 18 : 10, p = Array.from({ length: n }, (_, i) => { const a = (-i / n) * TAU; return [Math.cos(a) * w * 0.36, Math.sin(a) * d * 0.44] as const })
      let run = 0
      for (let i = 0; i < n; i++) { const [x0, z0] = p[i]!, [x1, z1] = p[(i + 1) % n]!, l = Math.hypot(x1 - x0, z1 - z0); k.face([[x0, y1, z0], [x1, y1, z1], [x1, y1 + h, z1], [x0, y1 + h, z0]], P.curtain, undefined, [[run, 0], [run + l, 0], [run + l, h], [run, h]]); run += l }
      k.face(p.map(([x, z]) => [x, y1 + h, z] as const), P.concrete)
      k.box(0, y1 + h, 0, 5, 2, 4.4, P.metal)
    }
    return
  }
  // Slab block: balconies along the sunny side, stair cores, flat roof.
  k.box(0, 0.4, 0, w, H, d, P.wall, { top: false })
  k.terrace(w, d, 0.4 + H, P.wall, { rim: 0.7, deck: P.concrete })
  for (let q = 0; q < n; q++) {
    const y = 0.4 + q * fh
    k.sides(w, d, (side, l, z) => { if (side % 2 === 0) for (let c = 0; c < 6; c++) { const x = ((c + 0.5) / 6 - 0.5) * l; if (side === 0 && q === 0 && c === 2) k.door(x, 0.4, z, 1.7, 2.5, { double: true, part: P.glass, frame: P.metal }); else k.window(x, y + 0.75, z, 1.9, 1.55, { frame: n <= 5 ? P.trim : undefined }) } else k.window(0, y + 0.8, z, 1.2, 1.4) })
    if (q > 0) for (const x of [-6, 0, 6]) {
      k.box(x, y - 0.12, d / 2 + 0.65, 4.6, 0.16, 1.3, P.concrete, { bottom: true })
      k.box(x, y + 0.04, d / 2 + 1.26, 4.6, 0.95, 0.07, f.variant === 1 ? P.glass : P.trim, { bottom: true })
    }
  }
  k.box(-4, 0.4 + H, -2, 4, 2.4, 4, P.concrete)
  if (k.fine) for (let i = 0; i < 5; i++) k.box(2 + (i % 3) * 2, 0.45 + H, -3 + Math.floor(i / 3) * 3, 1.1, 0.9, 1.1, P.metal)
}

// ───────────────────────── food, water, crafts
const hearth: Draw = (k, f) => {
  const rng = new Rng(hashInts(71, f.variant)), n = k.fine ? 11 : 6
  for (let i = 0; i < n; i++) { const a = (i / n) * TAU, r = 0.78 + rng.range(-0.06, 0.06); k.at(Math.cos(a) * r, -0.14, Math.sin(a) * r, rng.range(0, 3), () => k.box(0, 0, 0, rng.range(0.24, 0.4), rng.range(0.26, 0.4), rng.range(0.2, 0.32), P.stone, { taper: 0.75 })) }
  k.lathe(0, 0, [[0.72, 0.02], [0.4, 0.09], [0, 0.12]], 9, P.ember)
  for (let i = 0; i < 5; i++) { const a = (i / 5) * TAU + 0.4; k.beam([Math.cos(a) * 0.62, 0.05, Math.sin(a) * 0.62], [Math.cos(a) * 0.05, 0.42, Math.sin(a) * 0.05], 0.1, P.wood) }
  if (f.tag !== 'plain' && k.fine) for (let i = 0; i < 3; i++) { const a = (i / 3) * TAU + 0.9; k.at(Math.cos(a) * 2, 0.16, Math.sin(a) * 2, -a + Math.PI / 2, () => k.beam([-0.8, 0, 0], [0.8, 0.02, 0], 0.32, P.wood)) }
}
const well: Draw = (k, f) => {
  const seg = k.fine ? 14 : 8
  k.lathe(0, 0, [[0.95, -1], [0.95, 0.82], [0.68, 0.82], [0.66, 0.1]], seg, P.stone, { shades: [0.7, 1, 1, 0.3] })
  k.lathe(0, 0, [[0.67, 0.18], [0, 0.18]], seg, P.dark)
  for (const e of [-1, 1]) k.beam([e * 0.98, -0.2, 0], [e * 0.98, 2.1, 0], 0.13, P.wood)
  k.beam([-1.05, 1.55, 0], [1.05, 1.55, 0], 0.14, P.wood)
  if (f.tier >= 1) k.gable(2.3, 1.7, 2.05, 0.62, P.roof, { over: 0.15, t: 0.1, overEnd: 0.1 })
  if (k.fine) { k.beam([0.1, 0.9, 0], [0.1, 1.5, 0], 0.03, P.straw); k.lathe(0.1, 0, [[0.13, 0.62], [0.17, 0.92]], 8, P.wood); k.post(1.55, -0.1, 0.5, 0.24, 0.45, P.wood, 9, 0.29) }
}
const granary: Draw = (k, f) => {
  if (f.tier >= 4) {
    for (const [x, z, h] of [[-1.7, 0, 7.4], [1.7, 0.3, 6.2]] as const) { k.lathe(x, z, [[1.6, FOOT], [1.6, h], [0.3, h + 1.1], [0, h + 1.1]], k.fine ? 18 : 9, P.metal); if (k.fine) for (let y = 1; y < h; y += 1.3) k.lathe(x, z, [[1.63, y], [1.65, y + 0.06], [1.63, y + 0.12]], 18, P.metal) }
    k.beam([-1.7, 8.4, 0], [1.7, 7.3, 0.3], 0.24, P.metal)
    return
  }
  if (f.style === 'thatch' || f.style === 'conical') {
    // Woven bins on stone feet.
    for (const [x, z, s] of f.variant ? ([[0, 0, 1.25]] as const) : ([[-1.45, 0.3, 1], [1.5, -0.4, 0.88]] as const)) {
      const seg = k.fine ? 16 : 8
      for (let i = 0; i < 5; i++) { const a = (i / 5) * TAU; k.post(x + Math.cos(a) * 0.95 * s, -0.8, z + Math.sin(a) * 0.95 * s, 0.13, 1.45, k.fine ? P.stone : P.wood, 6) }
      k.lathe(x, z, [[0, 0.62], [1.3 * s, 0.64], [1.36 * s, 0.8], [1.5 * s, 1.9 * s], [1.3 * s, 2.9 * s]], seg, P.wall, { shades: [0.4, 0.5, 0.85, 1, 0.6] })
      k.lathe(x, z, [[1.85 * s, 2.55 * s], [1.9 * s, 2.75 * s], [0.9 * s, 3.9 * s], [0.08, 4.9 * s], [0, 4.92 * s]], seg, P.roof, { shades: [0.6, 1, 1, 1, 1] })
      k.at(x, 0, z, 0, () => k.face([[-0.3, 1.5, 1.52 * s], [0.3, 1.5, 1.52 * s], [0.3, 2.1, 1.5 * s], [-0.3, 2.1, 1.5 * s]], P.wood))
    }
    return
  }
  for (const x of [-2, 0, 2]) for (const z of [-1.8, 1.8]) k.post(x, -0.9, z, 0.18, 1.7, P.stone, 6, 0.26)
  k.box(0, 0.8, 0, 5, 2.6, 4.6, f.style === 'gable' ? P.wood : P.wall, { bottom: true, top: false, eave: 0.6 })
  k.door(0, 0.95, 2.3, 1.2, 1.7, { step: false })
  if (k.fine) { for (const e of [-0.45, 0.45]) k.beam([e, 0, 3.7], [e, 0.95, 2.4], 0.08, P.wood); for (let i = 1; i < 4; i++) k.beam([-0.45, i * 0.24, 3.7 - i * 0.32], [0.45, i * 0.24, 3.7 - i * 0.32], 0.07, P.wood) }
  roof(k, f.style, 5, 4.6, 3.4, { ends: P.wood, plain: true })
}
const farm: Draw = (k, f) => {
  const metal = f.tier >= 5, w = 13, d = 8, wh = 3.4
  footing(k, w, d, 0.3)
  const body = metal ? P.metal : f.style === 'flat' || f.style === 'dome' ? P.wall : P.wood
  k.box(0, 0.3, 0, w, wh, d, body, { top: false, eave: 0.6 })
  const s: RoofStyle = f.style === 'flat' || f.style === 'dome' ? 'flat' : f.style === 'gable' ? 'gable' : f.style === 'tiered' ? 'gable' : 'thatch'
  const top = roof(k, s, w, d, 0.3 + wh, { ends: body, plain: true })
  k.door(-1.6, 0.3, d / 2, 3, 2.9, { double: true, step: false, part: P.wood })
  k.window(3.6, 1.3, d / 2, 0.8, 0.8, { frame: P.trim })
  k.at(0, 0, 0, Math.PI / 2, () => { k.window(0, 1.3, w / 2, 0.8, 0.8, { frame: P.trim }); if (s === 'gable') k.face([[-0.6, 3.9, w / 2 + 0.03], [0.6, 3.9, w / 2 + 0.03], [0.6, 5.1, w / 2 + 0.03], [-0.6, 5.1, w / 2 + 0.03]], P.dark) })
  if (k.fine) { k.box(4.7, 0, d / 2 + 0.5, 1.8, 0.75, 0.8, P.straw, { taper: 0.8 }); k.post(5.9, -0.1, d / 2 + 0.6, 0.34, 0.85, P.wood, 9); for (let i = 0; i < 5; i++) k.beam([-5.6 + i * 0.35, 0, d / 2 + 0.5], [-5.6 + i * 0.35, 1.9, d / 2 + 0.04], 0.06, P.wood) }
  if (metal) k.lathe(w / 2 + 2, 0, [[1.5, FOOT], [1.5, 7], [0.9, 8], [0, 8.4]], k.fine ? 16 : 8, P.metal)
  else if (f.tier >= 3 && s !== 'flat') chimney(k, 5, -2.2, 3, top + 0.2)
}
const pasture: Draw = (k, f) => {
  // Open shelter: back and side walls, posts in front.
  k.box(0, -0.8, -2, 7, 3.0, 0.22, P.wood, { eave: 0.6 })
  for (const e of [-1, 1]) k.box(e * 3.4, -0.8, -0.4, 0.2, 2.8, 3.2, P.wood, { eave: 0.6 })
  for (const x of [-3.3, 0, 3.3]) k.beam([x, -0.4, 1.7], [x, 2.5, 1.7], 0.17, P.wood)
  k.face([[-3.9, 2.45, 2.2], [3.9, 2.45, 2.2], [3.9, 3.1, -2.4], [-3.9, 3.1, -2.4]], f.style === 'flat' || f.style === 'dome' ? P.wood : P.roof)
  k.face([[-3.9, 2.25, 2.2], [3.9, 2.25, 2.2], [3.9, 2.45, 2.2], [-3.9, 2.45, 2.2]], P.wood)
  if (k.fine) k.face([[3.9, 2.25, 2.2], [-3.9, 2.25, 2.2], [-3.9, 2.9, -2.4], [3.9, 2.9, -2.4]], P.wood, [0.5, 0.5, 0.3, 0.3])
  k.face([[-3.3, 0.02, 1.7], [3.3, 0.02, 1.7], [3.3, 0.02, -1.9], [-3.3, 0.02, -1.9]], P.straw, [0.9, 0.9, 0.4, 0.4])
  if (k.fine) k.box(0.6, 0, 2.6, 2.4, 0.5, 0.6, P.wood)
}
const workshop: Draw = (k, f) => {
  const w = 9, d = 7, wh = 2.9
  footing(k, w, d, 0.18)
  k.box(1.9, 0.18, 0, w - 3.8, wh, d, P.wall, { top: false, eave: 0.62 })
  k.box(-w / 2 + 1.9, 0.18, -d / 2 + 0.12, 3.8, wh, 0.24, P.wood, { eave: 0.6 })
  for (const [x, z] of [[-w / 2 + 0.15, d / 2 - 0.2], [-w / 2 + 0.15, -0.2], [-1, d / 2 - 0.2]] as const) k.beam([x, 0, z], [x, 0.18 + wh, z], 0.2, P.wood)
  k.door(1.5, 0.18, d / 2, 1.2, 2.1)
  k.window(3.4, 1.1, d / 2, 0.95, 0.95, { frame: P.trim })
  k.at(0, 0, 0, Math.PI / 2, () => k.window(0.6, 1.1, w / 2, 0.95, 0.95, { frame: P.trim }))
  const top = roof(k, f.style === 'conical' ? 'thatch' : f.style, w, d, 0.18 + wh, { ends: P.wood, plain: true })
  if (f.tier >= 3) chimney(k, 3.2, -1.4, 2.6, top + 0.2, 0.7)
  if (k.fine) {
    k.box(-2.7, 0.18, -1.6, 2.4, 0.85, 0.8, P.wood)
    k.box(-3.2, 1.03, -1.6, 0.4, 0.28, 0.4, P.straw)
    k.post(-4, -0.1, 1.9, 0.33, 0.85, P.wood, 9)
    k.post(-3.2, -0.1, 2.2, 0.3, 0.8, P.wood, 9)
    for (let i = 0; i < 4; i++) k.beam([-1.6, 0.25 + i * 0.16, -2.9], [-4, 0.25 + i * 0.16, -2.9], 0.15, P.wood)
  }
}
const forge: Draw = (k, f) => {
  const w = 9, d = 7, wh = 3
  footing(k, w, d, 0.15)
  k.box(0, 0.15, -d / 2 + 0.2, w, wh, 0.4, P.stone, { eave: 0.6 })
  k.box(w / 2 - 0.2, 0.15, 0, 0.4, wh, d, P.stone, { eave: 0.6 })
  k.box(-w / 2 + 0.2, 0.15, -1.2, 0.4, wh, d * 0.62, P.stone, { eave: 0.6 })
  for (const x of [-w / 2 + 0.25, 0, w / 2 - 0.25]) k.beam([x, 0, d / 2 - 0.2], [x, 0.15 + wh, d / 2 - 0.2], 0.24, P.wood)
  k.face([[-w / 2 + 0.4, 0.17, d / 2], [w / 2 - 0.4, 0.17, d / 2], [w / 2 - 0.4, 0.17, -d / 2 + 0.4], [-w / 2 + 0.4, 0.17, -d / 2 + 0.4]], P.earth, [0.6, 0.6, 0.35, 0.35])
  const top = roof(k, f.style === 'conical' || f.style === 'dome' ? (f.style === 'dome' ? 'flat' : 'thatch') : f.style, w, d, 0.15 + wh, { ends: P.wood, plain: true })
  // Hearth, hood and stack.
  k.box(1.6, 0.15, -2.2, 2.2, 0.9, 1.7, P.stone)
  k.face([[0.8, 1.07, -1.5], [2.4, 1.07, -1.5], [2.4, 1.07, -2.8], [0.8, 1.07, -2.8]], P.ember)
  k.box(1.6, 2.1, -2.4, 2.3, 1, 1.7, P.stone, { taper: 0.5 })
  k.box(1.6, 3, -2.4, 1.15, top - 2, 1.1, P.stone, { taper: 0.82 })
  if (k.fine) { k.post(-0.6, 0.1, -0.4, 0.28, 0.55, P.wood, 8); k.box(-0.6, 0.65, -0.4, 0.75, 0.24, 0.26, P.metal); k.box(-3, 0.15, 0.6, 1.5, 0.6, 0.9, P.dark); k.post(-3.6, 0, 2.6, 0.36, 0.8, P.wood, 9) }
}
const mine: Draw = (k, f) => {
  const mat = f.tier >= 4 ? P.metal : P.wood, rng = new Rng(9001 + f.variant)
  // Hillock with a timbered mouth.
  k.lathe(0, -2.5, [[7, -1.5], [5.8, 1], [3.6, 3], [1.3, 3.9], [0, 4]], k.fine ? 15 : 9, P.earth, { squash: 0.8 })
  k.box(0, 0, 2.1, 3, 2.5, 2.4, P.earth, { taper: 0.92 })
  for (const e of [-1, 1]) k.beam([e * 1.15, -0.3, 3.4], [e * 1, 2.45, 3.4], 0.3, P.wood)
  k.beam([-1.5, 2.5, 3.4], [1.5, 2.5, 3.4], 0.32, P.wood)
  k.face([[-1, 0, 3.33], [1, 0, 3.33], [0.9, 2.35, 3.33], [-0.9, 2.35, 3.33]], P.dark)
  // Headframe over the shaft.
  const h = f.tier >= 4 ? 10 : 6.5
  k.at(4.6, 0, 1.2, 0.3, () => {
    for (const x of [-1, 1]) for (const z of [-1, 1]) k.beam([x * 1.4, -1, z * 1.3], [x * 0.5, h, z * 0.5], 0.24, mat)
    for (const y of [0.3, 0.6]) { const s = 1.4 - 0.9 * y; for (const x of [-1, 1]) { k.beam([x * s, h * y, -s], [x * s, h * y, s], 0.15, mat); k.beam([-s, h * y, x * s], [s, h * y, x * s], 0.15, mat) } }
    k.beam([-0.8, h, 0], [0.8, h, 0], 0.22, mat)
    k.at(0, h + 0.2, 0, 0, () => { for (let i = 0; i < 10; i++) { const a = (i / 10) * TAU, b = ((i + 1) / 10) * TAU; k.beam([0, Math.sin(a) * 0.75, Math.cos(a) * 0.75], [0, Math.sin(b) * 0.75, Math.cos(b) * 0.75], 0.1, P.metal) } })
    k.box(0, -0.8, 0, 2.6, 1.4, 2.6, P.wood)
  })
  // Spoil, tracks and a tub.
  k.lathe(-4.8, 3.2, [[2.8, -0.6], [1.6, 0.7], [0, 1.7]], k.fine ? 11 : 7, P.earth)
  if (k.fine) {
    for (const e of [-0.45, 0.45]) k.beam([e, 0.07, 3], [e, 0.07, 7], 0.07, P.metal)
    for (let z = 3.4; z < 7; z += 0.7) k.beam([-0.8, 0, z], [0.8, 0, z], 0.12, P.wood)
    k.box(0, 0.28, 5.4, 1, 0.7, 1.4, P.wood); k.box(0, 0.9, 5.4, 0.8, 0.25, 1.1, P.earth, { taper: 0.6 })
    for (let i = 0; i < 7; i++) k.box(-4.8 + rng.range(-2.6, 2.6), 0, 4.6 + rng.range(-1, 1.6), 0.5, 0.35, 0.45, P.stone, { taper: 0.7 })
  }
}
const mill: Draw = (k, f) => {
  if (f.tag === 'water') {
    footing(k, 8, 6.4, 0.5)
    k.box(0, 0.5, 0, 8, 2.4, 6.4, P.stone, { top: false })
    k.box(0, 2.9, 0, 8.2, 2.6, 6.6, P.wall, { top: false, eave: 0.6 })
    k.door(-1.4, 0.5, 3.2, 1.3, 2.1); k.window(1.8, 1.2, 3.2, 0.9, 1, { frame: P.trim })
    k.at(0, 0, 0, 0, () => { for (const x of [-2.2, 0, 2.2]) k.window(x, 3.7, 3.3, 0.8, 0.95, { frame: P.trim }) })
    roof(k, f.style === 'conical' || f.style === 'dome' ? 'thatch' : f.style, 8.2, 6.6, 5.5, { ends: P.wood, plain: true })
    const [hx, hy] = WHEEL_HUB
    k.beam([3.8, hy, 0], [hx + 0.7, hy, 0], 0.26, P.wood)
    k.spin = SPIN.wheel
    const n = k.fine ? 14 : 8, R = 2.3
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU, b = ((i + 1) / n) * TAU, c = Math.cos(a), s = Math.sin(a)
      for (const e of [-0.5, 0.5]) { k.beam([hx + e, hy + s * R, c * R], [hx + e, hy + Math.sin(b) * R, Math.cos(b) * R], 0.12, P.wood, 0.2); if (i % 2 === 0) k.beam([hx + e, hy, 0], [hx + e, hy + s * R, c * R], 0.11, P.wood) }
      k.face([[hx - 0.5, hy + s * R * 0.8, c * R * 0.8], [hx + 0.5, hy + s * R * 0.8, c * R * 0.8], [hx + 0.5, hy + s * R * 1.12, c * R * 1.12], [hx - 0.5, hy + s * R * 1.12, c * R * 1.12]], P.wood)
      k.face([[hx + 0.5, hy + s * R * 0.8, c * R * 0.8], [hx - 0.5, hy + s * R * 0.8, c * R * 0.8], [hx - 0.5, hy + s * R * 1.12, c * R * 1.12], [hx + 0.5, hy + s * R * 1.12, c * R * 1.12]], P.wood)
    }
    k.spin = SPIN.none
    return
  }
  const seg = k.fine ? 18 : 9
  k.lathe(0, 0, [[3.7, FOOT], [3.6, 0.5], [2.5, 8.6]], seg, f.tier >= 2 ? P.stone : P.wall, { shades: [0.7, 0.9, 0.7] })
  if (k.fine) { k.lathe(0, 0, [[3.5, 3.9], [4.6, 3.95], [4.6, 4.1], [3.4, 4.1]], seg, P.wood, { shades: [0.5, 0.5, 1, 1] }); for (let i = 0; i < 12; i++) { const a = (i / 12) * TAU; k.beam([Math.cos(a) * 4.5, 4.1, Math.sin(a) * 4.5], [Math.cos(a) * 4.5, 5, Math.sin(a) * 4.5], 0.08, P.wood) } }
  k.lathe(0, 0, [[2.75, 8.5], [2.8, 8.8], [2.2, 10.4], [0.9, 11.6], [0, 11.9]], seg, P.roof, { shades: [0.6, 1, 1, 1, 1] })
  k.door(0, 0.2, 3.55, 1.2, 2.1)
  k.at(0, 0, 0, 0.9, () => k.window(0, 5.2, 3.02, 0.7, 0.9, { frame: P.trim }))
  k.at(0, 0, 0, -1.2, () => k.window(0, 2, 3.4, 0.8, 0.9, { frame: P.trim }))
  const [, hy, hz] = SAIL_HUB
  k.beam([0, hy, 1.4], [0, hy, hz + 0.3], 0.42, P.wood)
  k.spin = SPIN.sails
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + 0.3, c = Math.cos(a), s = Math.sin(a), R = 7
    k.beam([0, hy, hz], [c * R, hy + s * R, hz], 0.2, P.wood)
    const q = (r: number, o: number, dz: number): readonly [number, number, number] => [c * r - s * o, hy + s * r + c * o, hz + 0.1 + dz]
    k.face([q(1.4, 0, 0), q(R - 0.1, 0, 0), q(R - 0.1, 1.35, -0.32), q(1.4, 1.35, -0.32)], P.cloth)
    k.face([q(1.4, 1.35, -0.34), q(R - 0.1, 1.35, -0.34), q(R - 0.1, 0, -0.03), q(1.4, 0, -0.03)], P.cloth, [0.7, 0.7, 0.7, 0.7])
    if (k.fine) for (let r = 1.4; r < R; r += 0.9) k.beam(q(r, 0, 0.03), q(r, 1.38, -0.3), 0.05, P.wood)
  }
  k.spin = SPIN.none
}

// ───────────────────────── exchange, power, belief
const stallAt = (k: Kit, tone: number): void => {
  for (const x of [-1.25, 1.25]) { k.beam([x, -0.2, 0.85], [x, 2.15, 0.85], 0.08, P.wood); k.beam([x, -0.2, -0.85], [x, 2.45, -0.85], 0.08, P.wood) }
  k.spin = SPIN.wave
  k.face([[-1.45, 2.1, 1.2], [1.45, 2.1, 1.2], [1.45, 2.5, -1], [-1.45, 2.5, -1]], tone)
  k.face([[1.45, 2.08, 1.2], [-1.45, 2.08, 1.2], [-1.45, 2.48, -1], [1.45, 2.48, -1]], tone, [0.55, 0.55, 0.5, 0.5])
  k.face([[-1.45, 1.86, 1.22], [1.45, 1.86, 1.22], [1.45, 2.1, 1.2], [-1.45, 2.1, 1.2]], tone)
  k.spin = SPIN.none
  k.box(0, 0.12, 0.4, 2.5, 0.72, 0.9, P.wood)
  if (k.fine) for (let i = 0; i < 5; i++) k.at(-0.95 + i * 0.48, 0.84, 0.4, i, () => (i % 2 ? k.lathe(0, 0, [[0.12, 0], [0.2, 0.13], [0.1, 0.3], [0.13, 0.34]], 8, P.brick) : k.box(0, 0, 0, 0.36, 0.16, 0.36, i % 4 ? P.straw : P.accent, { taper: 0.8 })))
}
const market: Draw = (k, f) => {
  const w = 22, d = 15
  footing(k, w * 0.86, d * 0.66, 0.35)
  if (f.tier >= 5) {
    k.box(0, 0.35, 0, w * 0.86, 4.4, d * 0.66, P.curtain, { top: false }); k.gable(w * 0.86, d * 0.66, 4.75, 1.6, P.metal, { over: 1, ends: P.curtain })
    k.door(0, 0.35, d * 0.33, 3, 2.8, { double: true, part: P.glass, frame: P.metal })
    return
  }
  // Open hall on posts, stalls under it.
  const W = w * 0.8, D = d * 0.56, mat = f.tier >= 3 ? P.plaster : P.wood
  for (let i = 0; i < 5; i++) for (const z of [-1, 0, 1]) { const x = (i / 4 - 0.5) * W, zz = (z * D) / 2; if (mat === P.plaster) { k.post(x, 0.3, zz, 0.3, 3.1, mat, k.fine ? 10 : 6, 0.25); if (k.fine) k.box(x, 3.3, zz, 0.75, 0.24, 0.75, mat) } else k.beam([x, 0.3, zz], [x, 3.5, zz], 0.26, mat) }
  for (const z of [-1, 1]) k.beam([-W / 2 - 0.2, 3.62, (z * D) / 2], [W / 2 + 0.2, 3.62, (z * D) / 2], 0.28, P.wood)
  roof(k, f.style === 'conical' ? 'thatch' : f.style === 'dome' ? 'flat' : f.style, W, D, 3.75, { ends: P.wood, low: true, plain: true })
  for (let i = 0; i < 6; i++) k.at((i % 3 - 1) * 4.6, 0.35, i < 3 ? 2 : -2, i < 3 ? 0 : Math.PI, () => { k.box(0, 0, 0, 2.6, 0.8, 0.9, P.wood); if (k.fine) for (let j = 0; j < 3; j++) k.box(-0.8 + j * 0.8, 0.8, 0, 0.55, 0.2, 0.55, j % 2 ? P.straw : P.accent, { taper: 0.75 }) })
  for (const [x, z, a] of [[-8.6, 5.7, 0.1], [-3, 6.2, 0], [3, 6.1, -0.1], [8.6, 5.6, -0.2]] as const) k.at(x, 0, z, a, () => stallAt(k, (x > 0) === (a === 0) ? P.cloth : P.accent))
}
const port: Draw = (k, f) => {
  // Warehouse on a quay, hoist, bales and barrels.
  k.box(0, -3, 0, 20, 3.6, 10, f.tier >= 2 ? P.stone : P.wood)
  if (k.fine) for (let x = -9; x <= 9; x += 3) k.post(x, -3, 5.15, 0.2, 4.4, P.wood, 7)
  const y = 0.6
  k.at(-3.5, y, -1.4, 0, () => {
    k.box(0, 0, 0, 11.5, 3.6, 6.2, f.tier >= 5 ? P.metal : P.wall, { top: false, eave: 0.6 })
    k.door(-1.5, 0, 3.1, 2.6, 2.7, { double: true, step: false }); k.window(2.8, 1.2, 3.1, 0.95, 1, { frame: P.trim })
    roof(k, f.style === 'conical' || f.style === 'dome' ? (f.style === 'dome' ? 'flat' : 'thatch') : f.style, 11.5, 6.2, 3.6, { ends: P.wood, plain: true, low: true })
  })
  k.at(6.5, y, 2, 0, () => {
    const m = f.tier >= 4 ? P.metal : P.wood, h = f.tier >= 4 ? 9 : 5
    k.beam([0, 0, 0], [0, h, 0], 0.36, m); k.beam([0, h - 0.4, 0], [0.6, h + 1.4, 5.2], 0.24, m); k.beam([0, h * 0.4, 0], [0.45, h + 0.9, 3.6], 0.16, m)
    k.beam([0.6, h + 1.3, 5.1], [0.6, h * 0.45, 5.1], 0.04, P.straw); k.box(0.6, h * 0.45 - 0.7, 5.1, 0.9, 0.7, 0.9, P.straw)
  })
  if (k.fine) for (let i = 0; i < 9; i++) (i % 3 === 0 ? k.box(4 + (i % 4) * 1.1, y, -2.5 + Math.floor(i / 4) * 1.2, 0.9, 0.8, 0.9, P.wood) : k.post(4 + (i % 4) * 1.1, y, -2.5 + Math.floor(i / 4) * 1.2, 0.36, 0.95, P.wood, 9))
}
const shrine: Draw = (k, f) => {
  if (f.tier <= 1) {
    // Ring of standing stones about a carved post.
    const rng = new Rng(4242 + f.variant)
    for (let i = 0; i < 7; i++) { const a = (i / 7) * TAU + 0.45; k.at(Math.cos(a) * 2.3, -0.4, Math.sin(a) * 2.3, -a + rng.range(-0.3, 0.3), () => k.box(0, 0, 0, 0.36, rng.range(1.3, 2.1), 0.8, P.stone, { taper: 0.72 })) }
    k.lathe(0, 0, [[0.24, -0.3], [0.28, 1], [0.2, 1.25], [0.32, 1.6], [0.3, 2.3], [0.16, 2.6], [0.24, 2.95], [0, 3.2]], k.fine ? 9 : 6, P.wood)
    k.lathe(0, 0, [[0.33, 1.65], [0.34, 1.95]], 9, P.accent)
    k.box(0, -0.1, 1.15, 1, 0.5, 0.6, P.stone)
    return
  }
  k.box(0, -1, 0, 5, 1.35, 5, P.stone); k.box(0, 0.35, 0, 4.2, 0.3, 4.2, P.stone)
  if (k.fine) k.box(0, -0.4, 2.9, 1.8, 0.72, 0.9, P.stone)
  for (const e of [-1, 1]) for (const g of [-1, 1]) { if (f.style === 'flat' || f.style === 'dome') k.box(e * 1.55, 0.65, g * 1.55, 0.5, 2.4, 0.5, P.wall); else k.post(e * 1.6, 0.65, g * 1.6, 0.16, 2.4, P.trim, 8) }
  k.box(0, 0.65, -0.3, 1.2, 0.9, 0.8, P.stone); k.lathe(0, -0.3, [[0.2, 1.55], [0.32, 1.9], [0.16, 2.3], [0.2, 2.45], [0, 2.7]], 8, P.accent)
  roof(k, f.style === 'conical' ? 'thatch' : f.style, 3.8, 3.8, 3.05, { ends: P.trim, plain: true })
}
const temple: Draw = (k, f) => {
  const w = 22, d = 17
  if (f.style === 'flat') {
    // Stepped platform with a sanctuary on top.
    let y = -1.5
    for (let i = 0; i < 4; i++) { const s = 1 - i * 0.2, h = i === 0 ? 3.6 : 2.2; k.box(0, y, 0, w * s, h, d * s, P.wall, { taper: 0.96 }); if (k.fine) k.box(0, y + h - 0.35, 0, w * s * 0.968, 0.4, d * s * 0.968, P.trim); y += h }
    for (let i = 0; i < 14; i++) k.box(0, -1.5, d / 2 + 3.4 - i * 0.52, 4.2, 1.6 + (i + 1) * 0.62, 0.54, P.stone)
    k.at(0, y, -0.4, 0, () => { k.box(0, 0, 0, 6.6, 3.2, 5, P.wall, { top: false, eave: 0.9 }); k.door(0, 0, 2.5, 1.7, 2.4, { frame: P.trim, part: P.dark, step: false }); k.terrace(6.6, 5, 3.2, P.trim, { rim: 0.5 }); for (const e of [-1, 1]) k.post(e * 2.4, 0, 3.1, 0.1, 5.2, P.wood, 5) })
    return
  }
  if (f.style === 'tiered') {
    k.box(0, -1.5, 0, w * 0.8, 2.6, d * 0.95, P.stone)
    let y = 1.1, s = 1
    for (let i = 0; i < 3 + (f.tier >= 3 ? 1 : 0); i++) {
      const W = 11.5 * s, D = 9.4 * s, h = i === 0 ? 3.6 : 2.2 * s + 0.5
      k.box(0, y, 0, W, h, D, i === 0 ? P.wall : P.trim, { top: false, eave: 0.55 })
      k.sides(W, D, (side, l, z) => { const n = 3; for (let c = 0; c < n; c++) { const x = ((c + 0.5) / n - 0.5) * l * 0.92; if (i === 0 && side === 0 && c === 1) k.door(x, y, z, 1.8, 2.6, { double: true, frame: P.trim }); else k.window(x, y + h * 0.3, z, l / 5, h * 0.42, { frame: P.trim }) } if (k.fine) for (let c = 0; c <= n; c++) k.post((c / n - 0.5) * l * 0.98, y, z + 0.1, 0.16, h, P.trim, 7) })
      k.hip(W, D, y + h, 1.9 * s + 0.5, P.roof, { over: 1.7 * s, t: 0.2, curve: 0.55, lift: 0.8 * s, ridge: Math.max(0.3, W * 0.25) })
      y += h + 1.1 * s; s *= 0.76
    }
    k.lathe(0, 0, [[0.4, y - 0.2], [0.22, y + 0.6], [0.34, y + 1.1], [0.1, y + 1.6], [0, y + 2.9]], 8, P.accent)
    return
  }
  if (f.style === 'dome') {
    k.box(0, -1.5, 0, w * 0.92, 2.1, d * 0.98, P.stone)
    k.box(0, 0.6, 0, 14, 6, 13, P.wall, { top: true, eave: 0.9 })
    k.sides(14, 13, (side, l, z) => { for (const c of [-0.32, 0, 0.32]) if (side === 0 && c === 0) { k.box(0, 0.6, z + 0.4, 4.6, 5.8, 0.9, P.trim); k.door(0, 0.6, z + 0.86, 2.2, 3.9, { double: true, frame: P.accent }) } else k.window(l * c, 2, z, 1.1, 2.7, { frame: P.trim }) })
    k.lathe(0, 0, [[5.2, 6.6], [5.2, 8.2]], k.fine ? 24 : 12, P.trim); k.dome(0, 0, 8.2, 5.2, 5, P.roof, k.fine ? 28 : 12)
    k.lathe(0, 0, [[0.18, 13], [0.32, 13.5], [0.08, 13.9], [0, 15]], 8, P.accent)
    for (const e of [-1, 1]) for (const g of f.tier >= 3 ? [-1, 1] : [1]) { k.lathe(e * 8.8, g * 7, [[0.95, -1], [0.8, 10], [1.15, 10.2], [1.15, 10.6], [0.62, 10.7], [0.6, 12.4]], k.fine ? 12 : 7, P.wall); k.dome(e * 8.8, g * 7, 12.4, 0.72, 1.1, P.roof, 10) }
    return
  }
  if (f.style === 'thatch' || f.style === 'conical' || f.tier < 2) {
    // Great timber house: soaring roof, carved posts, bright gable.
    footing(k, 13, 10, 0.7)
    k.box(0, 0.7, 0, 13, 2.2, 10, P.wood, { top: false, eave: 0.5 })
    if (f.style === 'conical') {
      k.lathe(0, 0, [[7.6, 2.4], [7.7, 2.8], [4.4, 7], [0.6, 11.6], [0, 11.8]], k.fine ? 26 : 12, P.roof, { shades: [0.5, 1, 1, 1, 1] }); k.lathe(0, 0, [[4, 4], [7.6, 2.4]], 18, P.wood, { shades: [0.3, 0.45] })
      k.lathe(0, 0, [[0.7, 11.2], [0.3, 12], [0.44, 12.5], [0, 13.6]], 8, P.accent)
    } else {
      k.gable(13, 10, 2.9, 8, P.roof, { over: 0.9, overEnd: 1.4, t: 0.42, ends: P.trim })
      for (const e of [-1, 1]) { k.beam([e * 7.9, 9.6, -0.9], [e * 7.9, 12.8, 0.9], 0.24, P.trim); k.beam([e * 7.9, 9.6, 0.9], [e * 7.9, 12.8, -0.9], 0.24, P.trim) }
    }
    k.door(0, 0.7, 5, 2, 2.1, { double: true, frame: P.accent, step: false })
    k.box(0, -0.6, 6, 4, 0.9, 1.6, P.stone)
    for (const x of [-5.5, -2.4, 2.4, 5.5]) { k.lathe(x, 7.2, [[0.32, -0.5], [0.34, 1.6], [0.22, 1.9], [0.4, 2.4], [0.36, 3.2], [0.18, 3.5], [0, 3.9]], k.fine ? 9 : 6, P.trim) }
    return
  }
  // Columned house on steps.
  for (let i = 0; i < 4; i++) k.box(0, i === 0 ? -1.5 : i * 0.42 - 0.02, 0, w * 0.96 - i * 0.9, i === 0 ? 1.92 : 0.42, d * 0.98 - i * 0.9, P.stone)
  const y = 1.66, W = 17, D = 12.4, H = 6
  k.box(0, y, -0.4, W - 4.6, H, D - 4.8, P.wall, { top: false })
  k.door(0, y, (D - 4.8) / 2 - 0.4, 2.2, 4, { double: true, frame: P.trim, step: false })
  const col = (x: number, z: number): void => { k.lathe(x, z, [[0.62, y], [0.6, y + 0.24], [0.48, y + 0.3], [0.46, y + H * 0.4], [0.39, y + H - 0.5], [0.62, y + H - 0.24], [0.62, y + H]], k.fine ? 14 : 7, P.plaster) }
  for (let i = 0; i < 7; i++) for (const e of [-1, 1]) col((i / 6 - 0.5) * (W - 1), (e * (D - 1)) / 2)
  for (let i = 1; i < 4; i++) for (const e of [-1, 1]) col((e * (W - 1)) / 2, (i / 4 - 0.5) * (D - 1))
  k.box(0, y + H, 0, W + 0.4, 0.8, D + 0.4, P.trim, { bottom: true })
  k.at(0, 0, 0, 0, () => k.gable(W + 0.4, D + 0.4, y + H + 0.8, 2.9, P.roof, { over: 0.4, ends: P.trim }))
  if (f.tier >= 3) { k.at(-W / 2 - 1.2, 0, -D / 2 + 2, 0, () => { k.box(0, -1, 0, 3.6, 13.4, 3.6, P.wall, { top: false }); k.sides(3.6, 3.6, (_s, _l, z) => k.window(0, 9.6, z, 1.2, 2, { frame: P.trim })); k.hip(3.6, 3.6, 12.4, 4.4, P.roof, { over: 0.35 }); k.post(0, 16.8, 0, 0.06, 1.5, P.metal, 5) }) }
}
const hall: Draw = (k, f) => {
  const w = 20, d = 10, wh = f.tier >= 2 ? 4.6 : 3
  footing(k, w, d, 0.5)
  k.box(0, 0.5, 0, w, wh, d, P.wall, { top: false, eave: 0.55 })
  if (f.tier <= 3 && f.style !== 'flat' && f.style !== 'dome') frame(k, w, d, 0.5, 1, wh)
  k.door(0, 0.5, d / 2, 2.4, 2.7, { double: true, frame: P.trim })
  for (const x of [-7.6, -4.4, 4.4, 7.6]) k.window(x, 1.6, d / 2, 1, 1.6, { frame: P.trim })
  k.at(0, 0, 0, Math.PI, () => { for (const x of [-6, -2, 2, 6]) k.window(x, 1.6, d / 2, 1, 1.6, { frame: P.trim }) })
  const top = roof(k, f.style, w, d, 0.5 + wh)
  // Entrance canopy and banners in the ruler's colour.
  for (const x of [-2.2, 2.2]) k.post(x, 0, d / 2 + 2.2, 0.18, 3.6, P.trim, 8)
  k.gable(5, 2.6, 3.7, 1, P.roof, { over: 0.3, t: 0.16, overEnd: 0.2, ends: P.trim })
  k.at(0, 0, d / 2 + 1.1, 0, () => { k.gable(5, 2.8, 3.6, 1.1, P.roof, { over: 0.3, t: 0.16, ends: P.trim }) })
  k.spin = SPIN.wave
  for (const x of [-6, 6]) { k.face([[x - 0.45, 1.1, d / 2 + 0.7], [x + 0.45, 1.1, d / 2 + 0.7], [x + 0.45, 3.4, d / 2 + 0.7], [x - 0.45, 3.4, d / 2 + 0.7]], P.accent); k.face([[x + 0.45, 1.1, d / 2 + 0.69], [x - 0.45, 1.1, d / 2 + 0.69], [x - 0.45, 3.4, d / 2 + 0.69], [x + 0.45, 3.4, d / 2 + 0.69]], P.accent) }
  k.spin = SPIN.none
  for (const x of [-6, 6]) { k.beam([x, -0.2, d / 2 + 0.7], [x, 3.7, d / 2 + 0.7], 0.09, P.wood); k.beam([x - 0.5, 3.42, d / 2 + 0.7], [x + 0.5, 3.42, d / 2 + 0.7], 0.07, P.wood) }
  if (f.tier >= 3) { k.box(-w * 0.36, top - 2.2, 0, 2.2, 3.4, 2.2, P.trim, { top: false }); k.hip(2.2, 2.2, top + 1.2, 2, P.roof, { over: 0.35 }) }
}
const palace: Draw = (k, f) => {
  const w = 40, d = 32, wh = f.tier >= 3 ? 6.4 : 4.6
  footing(k, w, d, 0.5)
  k.face([[-w / 2 + 3, 0.53, d / 2 - 3], [w / 2 - 3, 0.53, d / 2 - 3], [w / 2 - 3, 0.53, -d / 2 + 3], [-w / 2 + 3, 0.53, -d / 2 + 3]], P.stone, [0.9, 0.9, 0.8, 0.8])
  const wing = (x: number, z: number, W: number, D: number, h: number, ry: number, cols: number): void => k.at(x, 0.5, z, ry, () => {
    k.box(0, 0, 0, W, h, D, P.wall, { top: false, eave: 0.6 })
    k.box(0, 0, 0, W + 0.2, 0.7, D + 0.2, P.stone)
    k.sides(W, D, (side, l, zz) => { if (side % 2) return; for (let c = 0; c < cols; c++) { const xx = ((c + 0.5) / cols - 0.5) * l; k.window(xx, 1.4, zz, 0.95, 1.9, { frame: P.trim }); if (h > 5.4) k.window(xx, 4.1, zz, 0.95, 1.4, { frame: P.trim }) } })
    roof(k, f.style === 'conical' ? 'thatch' : f.style === 'dome' ? 'flat' : f.style, W, D, h, { plain: true, low: true })
  })
  wing(0, -d / 2 + 4.6, 24, 9, wh + 2, 0, 7)
  wing(-w / 2 + 4, 0.5, 20, 7, wh, Math.PI / 2, 5); wing(w / 2 - 4, 0.5, 20, 7, wh, Math.PI / 2, 5)
  // Front range and gatehouse.
  for (const e of [-1, 1]) { k.box(e * 10.5, 0.5, d / 2 - 1.4, 12.5, 3.6, 1.6, P.wall, { top: true }); if (k.fine) for (let i = 0; i < 7; i++) k.box(e * 10.5 - 5.4 + i * 1.8, 4.1, d / 2 - 1.4, 0.9, 0.7, 1.6, P.wall) }
  k.at(0, 0.5, d / 2 - 2, 0, () => { k.box(0, 0, 0, 8.4, 6.6, 4.6, P.wall, { top: false, eave: 0.7 }); k.door(0, 0, 2.3, 3, 4, { double: true, frame: P.trim, step: false }); for (const e of [-1, 1]) k.window(e * 2.8, 3.6, 2.3, 0.7, 1.3, { frame: P.trim }); roof(k, f.style === 'conical' ? 'thatch' : f.style, 8.4, 4.6, 6.6, { plain: true }) })
  for (const e of [-1, 1]) for (const g of [-1, 1]) k.at(e * (w / 2 - 2.6), 0, g * (d / 2 - 2.6), 0, () => {
    const h = wh + (g < 0 ? 6 : 3.4)
    if (f.style === 'dome' || f.style === 'conical') { k.lathe(0, 0, [[2.5, FOOT], [2.3, h]], k.fine ? 16 : 8, P.wall); if (f.style === 'dome') k.dome(0, 0, h, 2.4, 2.6, P.roof); else k.lathe(0, 0, [[2.9, h - 0.2], [1.4, h + 2.4], [0, h + 4.6]], k.fine ? 16 : 8, P.roof) }
    else { k.box(0, FOOT, 0, 4.6, h - FOOT, 4.6, P.wall, { top: false, eave: 0.7 }); k.sides(4.6, 4.6, (_s, _l, z) => k.window(0, h - 2.2, z, 0.8, 1.4, { frame: P.trim })); roof(k, f.style, 4.6, 4.6, h, { plain: true }) }
  })
  k.spin = SPIN.wave
  for (const e of [-1, 1]) { k.face([[e * 5.2 - 0.6, 2, d / 2 + 0.6], [e * 5.2 + 0.6, 2, d / 2 + 0.6], [e * 5.2 + 0.6, 5.2, d / 2 + 0.6], [e * 5.2 - 0.6, 5.2, d / 2 + 0.6]], P.accent) }
  k.spin = SPIN.none
  k.lathe(0, 2, [[1.9, 0.5], [1.9, 1.1], [1.6, 1.1], [1.5, 0.8], [0, 0.8]], k.fine ? 16 : 8, P.stone)
}
const barracks: Draw = (k, f) => {
  const w = 25, d = 7
  k.at(0, 0, -2, 0, () => {
    footing(k, w, d, 0.3)
    k.box(0, 0.3, 0, w, 3, d, P.wall, { top: false, eave: 0.55 })
    for (let i = 0; i < 4; i++) { const x = -9.4 + i * 6.2; k.door(x, 0.3, d / 2, 1.1, 2.1); k.window(x + 2.7, 1.3, d / 2, 0.8, 0.8, { frame: P.wood }) }
    roof(k, f.style === 'conical' || f.style === 'dome' ? (f.style === 'dome' ? 'flat' : 'thatch') : f.style, w, d, 3.3, { ends: P.wood, plain: true, low: true })
  })
  // Watch tower and practice posts.
  k.at(w / 2 - 2, 0, 3.6, 0, () => { for (const e of [-1, 1]) for (const g of [-1, 1]) k.beam([e * 1.5, -0.6, g * 1.5], [e * 1.1, 6, g * 1.1], 0.24, P.wood); k.box(0, 6, 0, 2.8, 0.2, 2.8, P.wood, { bottom: true }); k.sides(2.8, 2.8, (_s, l, z) => k.box(0, 6.2, z, l, 0.9, 0.1, P.wood)); for (const e of [-1, 1]) for (const g of [-1, 1]) k.beam([e * 1.25, 6.2, g * 1.25], [e * 1.25, 8.2, g * 1.25], 0.14, P.wood); k.hip(2.8, 2.8, 8.2, 1.3, P.roof, { over: 0.4 }) })
  if (k.fine) for (let i = 0; i < 4; i++) { const x = -9 + i * 3.4; k.beam([x, 0, 4.6], [x, 1.8, 4.6], 0.16, P.wood); k.beam([x - 0.55, 1.35, 4.6], [x + 0.55, 1.35, 4.6], 0.11, P.wood); k.post(x, 1, 4.6, 0.24, 0.65, P.straw, 7) }
}
/** Shared by schools, libraries and hospitals: a dignified block with a portico, plain and glazed when modern. */
function institution(k: Kit, f: Form, w: number, d: number, floors: number, o: { portico?: boolean; cupola?: boolean; wings?: boolean }): void {
  const wh = floors * 3.2, modern = f.tier >= 5
  footing(k, w, d, 0.6)
  if (modern) {
    k.box(0, 0.6, 0, w, wh, d, P.concrete, { top: false })
    k.sides(w, d, (_s, l, z) => { for (let q = 0; q < floors; q++) k.face([[-l / 2 + 0.5, 1.4 + q * 3.2, z + 0.03], [l / 2 - 0.5, 1.4 + q * 3.2, z + 0.03], [l / 2 - 0.5, 3.3 + q * 3.2, z + 0.03], [-l / 2 + 0.5, 3.3 + q * 3.2, z + 0.03]], P.curtain) })
    k.terrace(w + 0.5, d + 0.5, 0.6 + wh, P.trim, { rim: 0.6, deck: P.concrete })
    k.box(0, 3.3, d / 2 + 1.6, 6, 0.3, 3.2, P.concrete, { bottom: true }); for (const e of [-1, 1]) k.post(e * 2.6, 0, d / 2 + 2.9, 0.13, 3.3, P.metal, 7)
    k.door(0, 0.6, d / 2 + 0.03, 2.6, 2.5, { double: true, part: P.glass, frame: P.metal })
    if (k.fine) for (let i = 0; i < 3; i++) k.box(-w * 0.3 + i * 3, 0.7 + wh, -1, 1.6, 1.2, 1.6, P.metal)
    return
  }
  k.box(0, 0.6, 0, w, wh, d, P.wall, { top: false, eave: 0.65 })
  k.sides(w, d, (side, l, z) => { const n = Math.round(l / 2.9); for (let q = 0; q < floors; q++) for (let c = 0; c < n; c++) { const x = ((c + 0.5) / n - 0.5) * l; if (side === 0 && q === 0 && Math.abs(x) < 1.6) continue; k.window(x, 1.5 + q * 3.2, z, 1, 1.75, { frame: P.trim, sill: true }) } })
  k.door(0, 0.6, d / 2, 1.8, 2.6, { double: true, frame: P.trim })
  const top = roof(k, f.style === 'conical' ? 'thatch' : f.style, w, d, 0.6 + wh, { plain: true, low: true })
  if (o.portico) { k.box(0, -0.8, d / 2 + 1.5, 8.6, 1.35, 3.2, P.stone); for (const x of [-3.4, -1.3, 1.3, 3.4]) k.lathe(x, d / 2 + 2.5, [[0.36, 0.55], [0.3, 0.8], [0.26, 3.9], [0.4, 4.15]], k.fine ? 11 : 6, P.plaster); k.box(0, 4.15, d / 2 + 1.5, 8.4, 0.5, 2.8, P.trim, { bottom: true }); k.at(0, 0, d / 2 + 1.5, 0, () => k.gable(2.9, 8.4, 4.65, 1.5, P.roof, { over: 0.2, overEnd: 0.1, ends: P.trim })) }
  if (o.cupola) { k.box(0, top - 1.4, 0, 1.9, 2.4, 1.9, P.trim, { top: false }); k.sides(1.9, 1.9, (_s, _l, z) => k.window(0, top - 0.4, z, 0.8, 1.1)); k.hip(1.9, 1.9, top + 1, 1.5, P.roof, { over: 0.3 }) }
  if (o.wings) for (const e of [-1, 1]) k.at(e * (w / 2 - 2.6), 0, d / 2 + 1, 0, () => { k.box(0, FOOT, 0, 5.2, 0.6 + wh - FOOT, 4, P.wall, { top: false, eave: 0.6 }); k.window(0, 1.6, 2, 1.5, 1.8, { frame: P.trim }); k.at(0, 0, 0, Math.PI / 2, () => k.gable(5, 5.2, 0.6 + wh, 1.9, P.roof, { ends: P.wall })) })
}
const school: Draw = (k, f) => institution(k, f, 20, 9.6, 1, { cupola: f.tier >= 2 })
const library: Draw = (k, f) => institution(k, f, 20, 11, 2, { portico: f.tier >= 2 })
const hospital: Draw = (k, f) => institution(k, f, 25, 10, 2, { wings: true })
const monument: Draw = (k, f) => {
  if (f.tier <= 1) { k.lathe(0, 0, [[3, -0.8], [2.7, 0.5], [0, 0.7]], k.fine ? 13 : 8, P.earth); k.at(0, 0.3, 0, 0.2, () => k.box(0, 0, 0, 1.9, 5.2, 0.95, P.stone, { taper: 0.62 })); for (const e of [-1, 1]) k.at(e * 1.9, 0.2, 0.5, e * 0.4, () => k.box(0, 0, 0, 0.9, 2.5, 0.7, P.stone, { taper: 0.7 })); return }
  for (let i = 0; i < 3; i++) k.box(0, i === 0 ? -1.2 : i * 0.42 - 0.02, 0, 6 - i * 1.3, i === 0 ? 1.62 : 0.42, 6 - i * 1.3, P.stone)
  if (f.tier <= 3 || f.variant === 1) { k.box(0, 1.24, 0, 1.9, 1.1, 1.9, P.stone); k.box(0, 2.34, 0, 1.4, 7.6, 1.4, P.trim, { taper: 0.66 }); k.hip(0.93, 0.93, 9.94, 0.9, P.accent, { over: 0, t: 0 }) }
  else { k.box(0, 1.24, 0, 2.2, 1.6, 2.2, P.stone); k.lathe(0, 0, [[0.8, 2.84], [0.62, 3.1], [0.5, 8], [0.85, 8.4], [0.85, 8.7]], k.fine ? 16 : 8, P.stone); k.lathe(0, 0, [[0.3, 8.7], [0.36, 9.3], [0.24, 9.9], [0.4, 10.3], [0.34, 10.8], [0.13, 10.95], [0.2, 11.2], [0, 11.45]], 9, P.accent) }
}

// ───────────────────────── industry and after
const stack = (k: Kit, x: number, z: number, r: number, h: number, part: number): void => { k.lathe(x, z, [[r * 1.25, FOOT], [r * 1.2, 1.6], [r, 1.8], [r * 0.72, h - 1], [r * 0.84, h - 0.8], [r * 0.84, h], [r * 0.62, h], [r * 0.6, h - 1.5]], k.fine ? 16 : 8, part, { shades: [0.8, 1, 1, 0.85, 0.7, 0.7, 0.4, 0.2] }) }
const factory: Draw = (k, f) => {
  const w = 44, d = 26, H = 7
  footing(k, w, d, 0.4)
  const body = f.tier >= 5 ? P.metal : P.brick
  k.box(0, 0.4, 0, w, H, d * 0.8, body, { top: false })
  k.sides(w, d * 0.8, (side, l, z) => { const n = Math.round(l / 4.4); for (let c = 0; c < n; c++) { const x = ((c + 0.5) / n - 0.5) * l; if (side === 0 && c === 2) k.door(x, 0.4, z, 3.6, 4, { double: true, step: false }); else k.window(x, 1.9, z, 2.4, 3.6, { frame: k.fine ? P.trim : undefined }); if (k.fine && body === P.brick) k.box(x + l / n / 2, 0.4, z + 0.12, 0.6, H, 0.24, P.brick) } })
  // Saw-tooth roof with north lights.
  const n = 5, sw = w / n, D = (d * 0.8) / 2, y = 0.4 + H
  for (let i = 0; i < n; i++) {
    const x = -w / 2 + i * sw
    k.face([[x, y, D], [x + sw, y + 3, D], [x + sw, y + 3, -D], [x, y, -D]], f.tier >= 5 ? P.metal : P.roof)
    k.face([[x + sw, y, D], [x + sw, y, -D], [x + sw, y + 3, -D], [x + sw, y + 3, D]], P.curtain)
    k.face([[x, y, D], [x + sw, y, D], [x + sw, y + 3, D]], body); k.face([[x + sw, y, -D], [x, y, -D], [x + sw, y + 3, -D]], body)
  }
  if (f.tier < 6) stack(k, w * 0.34, -d * 0.44, 1.5, 24, P.brick)
  if (f.variant && f.tier < 6) stack(k, w * 0.22, -d * 0.44, 1.3, 20, P.brick)
  k.at(-w * 0.32, 0, d * 0.44, 0, () => { k.box(0, FOOT, 0, 11, 5 - FOOT, 5, body, { top: false }); k.terrace(11, 5, 5, P.trim, { rim: 0.5 }); for (const x of [-3.6, 0, 3.6]) k.window(x, 1.6, 2.5, 1.5, 1.9, { frame: P.trim }) })
  for (let i = 0; i < 3; i++) { k.lathe(-w * 0.3 + i * 4.4, -d * 0.47, [[1.8, -1], [1.8, 5.4], [1.2, 6.2], [0, 6.5]], k.fine ? 14 : 7, P.metal); if (k.fine) k.beam([-w * 0.3 + i * 4.4, 6.2, -d * 0.47], [-w * 0.3 + i * 4.4, 6.6, -d * 0.3], 0.3, P.metal) }
}
const powerPlant: Draw = (k, f) => {
  if (f.tag === 'solar') {
    for (let r = 0; r < 6; r++) for (let c = 0; c < 4; c++) { const x = -18 + c * 12, z = -14 + r * 5.6; k.face([[x - 5, 0.6, z + 1.3], [x + 5, 0.6, z + 1.3], [x + 5, 2.4, z - 1.3], [x - 5, 2.4, z - 1.3]], P.solar); k.face([[x + 5, 0.55, z + 1.3], [x - 5, 0.55, z + 1.3], [x - 5, 2.35, z - 1.3], [x + 5, 2.35, z - 1.3]], P.metal, [0.5, 0.5, 0.5, 0.5]); for (const e of [-3.5, 3.5]) k.beam([x + e, -1, z - 0.6], [x + e, 1.9, z - 0.6], 0.14, P.metal) }
    k.box(20, FOOT, 15.4, 6, 3.4 - FOOT, 3.4, P.concrete)
    return
  }
  footing(k, 48, 34, 0.2)
  k.at(-6, 0, 6, 0, () => { k.box(0, 0.2, 0, 32, 13, 15, P.metal, { top: true }); k.box(0, 0.2, 0, 32.2, 3, 15.2, P.concrete); k.sides(32, 15, (_s, l, z) => k.face([[-l / 2 + 1, 8.4, z + 0.04], [l / 2 - 1, 8.4, z + 0.04], [l / 2 - 1, 11.4, z + 0.04], [-l / 2 + 1, 11.4, z + 0.04]], P.curtain)); k.box(-6, 13.2, -2, 13, 6, 9, P.metal) })
  if (f.tag === 'nuclear') {
    for (const x of [-12, 10]) k.lathe(x, -9, [[9.4, FOOT], [8.6, 2], [6.4, 15], [5.7, 22], [6, 28], [6.4, 31], [6, 31], [5.6, 27]], k.fine ? 30 : 14, P.concrete, { shades: [0.8, 1, 1, 1, 1, 1, 0.5, 0.3] })
    k.lathe(18.5, 6, [[4.8, FOOT], [4.8, 9]], k.fine ? 22 : 12, P.concrete); k.dome(18.5, 6, 9, 4.8, 4.4, P.concrete)
  } else {
    stack(k, -14, -9, 2, 36, P.concrete); stack(k, -4, -9, 2, 36, P.concrete)
    k.lathe(10, -8, [[6, -1], [3, 3], [0, 5.6]], k.fine ? 14 : 8, P.dark); k.beam([10, 5.4, -8], [2, 13, 4], 1.1, P.metal)
    for (let i = 0; i < 3; i++) k.box(14 + i * 3.4, 0.2, 10, 2.4, 3, 3, P.metal)
  }
}
const railway: Draw = (k, f) => {
  k.box(0, -1.5, -4, 24, 2.3, 3.4, P.stone)
  k.at(0, 0.0, 1.2, 0, () => { footing(k, 15, 5.4, 0.6); k.box(0, 0.6, 0, 15, 4, 5.4, f.tier >= 5 ? P.concrete : P.wall, { top: false, eave: 0.6 }); for (const s of [0, Math.PI]) k.at(0, 0, 0, s, () => { k.door(0, 0.6, 2.7, 1.8, 2.6, { double: true, frame: P.trim }); for (const x of [-5.4, -2.7, 2.7, 5.4]) k.window(x, 1.5, 2.7, 1.1, 1.8, { frame: P.trim }) }); roof(k, f.style === 'flat' || f.style === 'dome' ? 'flat' : f.style === 'conical' ? 'thatch' : f.style, 15, 5.4, 4.6, { plain: true, low: true }) })
  // Platform canopy.
  for (let x = -10; x <= 10; x += 5) k.post(x, 0.8, -4.2, 0.12, 3.2, P.metal, 7)
  k.face([[-11.4, 4.1, -5.9], [-11.4, 4.3, -2], [11.4, 4.3, -2], [11.4, 4.1, -5.9]], P.roof)
  k.face([[11.4, 4, -5.9], [11.4, 4.2, -2], [-11.4, 4.2, -2], [-11.4, 4, -5.9]], P.wood, [0.5, 0.5, 0.5, 0.5])
}
const laboratory: Draw = (k, f) => {
  footing(k, 24, 17, 0.4)
  k.box(-3, 0.4, -1, 17, 7.6, 12, P.concrete, { top: false }); k.at(-3, 0, -1, 0, () => { k.sides(17, 12, (_s, l, z) => { for (let q = 0; q < 2; q++) k.face([[-l / 2 + 0.5, 1.2 + q * 3.7, z + 0.03], [l / 2 - 0.5, 1.2 + q * 3.7, z + 0.03], [l / 2 - 0.5, 3.4 + q * 3.7, z + 0.03], [-l / 2 + 0.5, 3.4 + q * 3.7, z + 0.03]], P.curtain) }); k.terrace(17.4, 12.4, 8, P.trim, { rim: 0.6, deck: P.concrete }) })
  k.lathe(8.4, 2.6, [[3.7, FOOT], [3.7, 5.4]], k.fine ? 22 : 10, P.trim); k.dome(8.4, 2.6, 5.4, 3.8, 3.7, P.metal)
  k.at(-7, 8.2, -2, 0.6, () => { k.beam([0, 0, 0], [0, 1.6, 0], 0.3, P.metal); k.lathe(0, 0, [[0.2, 1.6], [1.2, 2], [2, 2.9]], k.fine ? 18 : 9, P.metal); k.lathe(0, 0, [[2, 2.9], [1.2, 2.05], [0.2, 1.65]], k.fine ? 18 : 9, P.trim) })
  k.door(-3, 0.4, 5.03, 2.4, 2.5, { double: true, part: P.glass, frame: P.metal })
  if (k.fine) for (let i = 0; i < 3; i++) k.box(-2 + i * 2.6, 8.1, -3, 1.6, 1.1, 1.5, P.metal)
}
const airfield: Draw = (k, _f) => {
  const w = 30, d = 24, n = k.fine ? 14 : 8, H = 9.6
  // Barrel hangar.
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI, b = ((i + 1) / n) * Math.PI, x0 = (Math.cos(a) * w) / 2, x1 = (Math.cos(b) * w) / 2, y0 = Math.sin(a) * H, y1 = Math.sin(b) * H
    k.face([[x0, y0 - (i === 0 ? 1.5 : 0), d / 2], [x0, y0 - (i === 0 ? 1.5 : 0), -d / 2], [x1, y1, -d / 2], [x1, y1, d / 2]], P.metal)
    k.face([[x1, 0, -d / 2], [x0, 0, -d / 2], [x0, y0, -d / 2], [x1, y1, -d / 2]].reverse() as [number, number, number][], P.metal)
    k.face([[x1, 0, d / 2 - 0.4], [x0, 0, d / 2 - 0.4], [x0, y0, d / 2 - 0.4], [x1, y1, d / 2 - 0.4]], Math.abs(x0 + x1) < w * 0.72 ? P.dark : P.metal)
  }
  k.at(w / 2 + 5, 0, 5, 0, () => { k.box(0, -1.5, 0, 3.6, 13, 3.6, P.concrete, { taper: 0.9 }); k.box(0, 11.5, 0, 5.4, 0.4, 5.4, P.concrete, { bottom: true }); k.box(0, 11.9, 0, 4.6, 2.3, 4.6, P.curtain, { top: false }); k.box(0, 14.2, 0, 5.4, 0.35, 5.4, P.concrete, { bottom: true }); k.post(0, 14.5, 0, 0.07, 4, P.metal, 5) })
}
const spaceport: Draw = (k, _f) => {
  const seg = k.fine ? 26 : 12
  k.lathe(0, 0, [[20, -2], [19, 0.6], [0, 0.6]], seg, P.concrete); k.box(0, 0.6, 0, 12, 1.6, 12, P.concrete, { taper: 0.9 }); k.box(0, 2.2, 0, 5, 0.1, 5, P.dark)
  // Vehicle on the pad.
  k.lathe(0, 0, [[1.2, 3], [2.1, 4.6], [2.1, 27], [2.3, 27.6], [2.3, 38], [1.9, 41.5], [1, 45], [0, 47]], seg, P.trim)
  k.lathe(0, 0, [[2.13, 26.4], [2.32, 27.6]], seg, P.metal); k.lathe(0, 0, [[2.12, 12], [2.12, 14]], seg, P.accent)
  for (let i = 0; i < 4; i++) { const a = (i / 4) * TAU + 0.4; k.lathe(Math.cos(a) * 2.5, Math.sin(a) * 2.5, [[0.5, 3], [0.8, 4], [0.8, 17], [0, 20]], k.fine ? 12 : 7, P.trim) }
  // Service tower.
  const h = 52
  for (const x of [-1, 1]) for (const z of [-1, 1]) k.beam([-9 + x * 1.9, 0, z * 1.9], [-9 + x * 1.7, h, z * 1.7], 0.4, P.metal)
  for (let y = 4; y < h; y += k.fine ? 4 : 8) { for (const e of [-1, 1]) { k.beam([-10.8, y, e * 1.8], [-7.2, y, e * 1.8], 0.22, P.metal); k.beam([-9 + e * 1.8, y, -1.8], [-9 + e * 1.8, y, 1.8], 0.22, P.metal); if (k.fine) k.beam([-10.8, y, e * 1.8], [-7.2, y + 4, e * 1.8], 0.14, P.metal) } }
  for (const y of [16, 30, 40]) k.beam([-7.2, y, 0], [-2.2, y, 0], 0.7, P.metal)
  for (const e of [-1, 1]) { k.lathe(12, e * 9, [[3.2, 0], [3.2, 4]], seg, P.metal); k.dome(12, e * 9, 4, 3.2, 2.6, P.trim) }
  k.at(-6, 0, 16.5, 0, () => { k.box(0, -1, 0, 12, 5, 5, P.concrete); k.face([[-5.4, 1.6, 2.53], [5.4, 1.6, 2.53], [5.4, 3.3, 2.53], [-5.4, 3.3, 2.53]], P.curtain) })
}

// ───────────────────────── small things
const boat: Draw = (k, f) => {
  const big = f.tier >= 4 ? 2.3 : f.tier >= 2 ? 1.5 : 0.8, L = 3.6 * big, B = 0.85 * big, H = 0.75 * big, n = k.fine ? 8 : 5
  const rib = (i: number): { z: number; b: number; y: number } => { const t = (i / n) * 2 - 1; return { z: t * L, b: B * (1 - Math.abs(t) ** 2.4) + 0.03, y: H * (0.72 + 0.5 * t * t) } }
  const part = f.tier >= 4 ? P.metal : P.hull
  for (let i = 0; i < n; i++) {
    const a = rib(i), b = rib(i + 1)
    for (const e of [1, -1]) {
      const q = [[e * a.b * 0.45, -H * 0.5, a.z * 0.9], [e * b.b * 0.45, -H * 0.5, b.z * 0.9], [e * b.b, b.y, b.z], [e * a.b, a.y, a.z]] as [number, number, number][]
      k.face(e > 0 ? [q[1]!, q[0]!, q[3]!, q[2]!] : q, part); k.face(e > 0 ? q : [q[1]!, q[0]!, q[3]!, q[2]!], P.wood, [0.35, 0.35, 0.8, 0.8])
    }
    k.face([[-a.b * 0.8, H * 0.12, a.z * 0.97], [a.b * 0.8, H * 0.12, a.z * 0.97], [b.b * 0.8, H * 0.12, b.z * 0.97], [-b.b * 0.8, H * 0.12, b.z * 0.97]].reverse() as [number, number, number][], P.wood, [0.6, 0.6, 0.6, 0.6])
  }
  if (f.tier >= 4) { k.box(0, H * 0.3, -L * 0.15, B * 1.2, 1.9, L * 0.55, P.trim); k.at(0, H * 0.3, -L * 0.05, 0, () => { for (const x of [-0.8, 0.8]) k.window(x, 0.8, L * 0.18, 0.6, 0.6) }); k.post(0, H * 0.3 + 1.9, -L * 0.2, 0.42, 1.9, P.accent, 10) }
  else if (f.tag !== 'plain') { const m = 4.2 * big; k.post(0, 0, 0.3, 0.07 * big, m, P.wood, 6, 0.05); k.beam([-0.1, m * 0.96, 0.3], [0.1, m * 0.96, 0.3], 0.1, P.wood); k.beam([-B * 1.7, m * 0.9, 0.36], [B * 1.7, m * 0.9, 0.36], 0.09 * big, P.wood)
    // Furled sail while moored.
    k.beam([-B * 1.6, m * 0.86, 0.38], [B * 1.6, m * 0.86, 0.38], 0.24 * big, P.cloth, 0.3 * big) }
  else for (const z of [-0.5, 0.35]) k.beam([-B * 0.95, H * 0.62, z * L * 0.6], [B * 0.95, H * 0.62, z * L * 0.6], 0.13, P.wood)
}
const cart: Draw = (k, _f) => {
  k.box(0, 0.78, 0, 1.4, 0.12, 2.5, P.wood, { bottom: true })
  for (const e of [-1, 1]) { k.box(e * 0.68, 0.9, 0, 0.07, 0.5, 2.5, P.wood); k.beam([e * 0.5, 0.82, 1.2], [e * 0.38, 0.42, 3.2], 0.09, P.wood) }
  k.box(0, 0.9, -1.22, 1.36, 0.5, 0.07, P.wood)
  k.box(0, 0.92, -0.2, 1.15, 0.5, 1.8, P.straw, { taper: 0.7 })
  const n = k.fine ? 14 : 8
  for (const e of [-1, 1]) { const x = e * 0.86; for (let i = 0; i < n; i++) { const a = (i / n) * TAU, b = ((i + 1) / n) * TAU; k.beam([x, 0.66 + Math.sin(a) * 0.62, -0.1 + Math.cos(a) * 0.62], [x, 0.66 + Math.sin(b) * 0.62, -0.1 + Math.cos(b) * 0.62], 0.09, P.wood); if (i % 2 === 0) k.beam([x, 0.66, -0.1], [x, 0.66 + Math.sin(a) * 0.6, -0.1 + Math.cos(a) * 0.6], 0.05, P.wood) } }
}
const train: Draw = (k, f) => {
  const electric = f.tier >= 5
  k.box(0, 0.75, 0, 2.7, 0.35, 12.4, P.dark, { bottom: true })
  for (const z of [-4.4, -3, 3, 4.4]) for (const e of [-1, 1]) k.at(e * 1, 0.45, z, Math.PI / 2, () => { for (let i = 0; i < 6; i++) { const a = (i / 6) * TAU, b = ((i + 1) / 6) * TAU; k.face([[0, 0, e * 0.12], [Math.cos(e > 0 ? a : b) * 0.45, Math.sin(e > 0 ? a : b) * 0.45, e * 0.12], [Math.cos(e > 0 ? b : a) * 0.45, Math.sin(e > 0 ? b : a) * 0.45, e * 0.12]], P.metal) } })
  if (f.tag === 'engine' && !electric) {
    // Boiler along Z built from staves.
    const n = 12
    for (let i = 0; i < n; i++) { const a = (i / n) * TAU, b = ((i + 1) / n) * TAU; k.face([[Math.cos(a) * 1.05, 2.3 + Math.sin(a) * 1.05, -1.5], [Math.cos(b) * 1.05, 2.3 + Math.sin(b) * 1.05, -1.5], [Math.cos(b) * 1.05, 2.3 + Math.sin(b) * 1.05, 5.8], [Math.cos(a) * 1.05, 2.3 + Math.sin(a) * 1.05, 5.8]], P.metal); k.face([[0, 2.3, 5.8], [Math.cos(a) * 1.05, 2.3 + Math.sin(a) * 1.05, 5.8], [Math.cos(b) * 1.05, 2.3 + Math.sin(b) * 1.05, 5.8]], P.dark) }
    k.post(0, 3.2, 4.8, 0.3, 1.3, P.dark, 10, 0.42); k.post(0, 3.2, 1.6, 0.42, 0.6, P.trim, 10, 0.3)
    k.box(0, 1.1, -3.4, 2.6, 2.8, 3.4, P.trim, { top: false }); k.gable(3.4, 2.6, 3.9, 0.4, P.dark, { over: 0.2 })
    k.at(0, 0, -3.4, Math.PI / 2, () => k.window(0, 2.5, 1.3, 1.2, 0.9)); k.at(0, 0, -3.4, -Math.PI / 2, () => k.window(0, 2.5, 1.3, 1.2, 0.9))
  } else {
    k.box(0, 1.1, 0, 2.7, 2.5, 12.2, f.tag === 'engine' ? P.metal : P.trim, { top: false }); k.at(0, 0, 0, Math.PI / 2, () => k.gable(12.2, 2.7, 3.6, 0.38, P.metal, { over: 0.12, overEnd: 0.1, ends: P.metal }))
    for (const s of [Math.PI / 2, -Math.PI / 2]) k.at(0, 0, 0, s, () => { for (let i = 0; i < 6; i++) k.window(-4.9 + i * 1.96, 2.1, 1.35, 1.2, 0.95) })
  }
}
const plane: Draw = (k, _f) => {
  const n = k.fine ? 12 : 7, prof = [[0.05, -5.2], [0.35, -4], [0.72, -1], [0.75, 1.6], [0.55, 3.2], [0.1, 3.9]] as const
  for (let j = 1; j < prof.length; j++) for (let i = 0; i < n; i++) { const a = (i / n) * TAU, b = ((i + 1) / n) * TAU, [r0, z0] = prof[j - 1]!, [r1, z1] = prof[j]!; k.face([[Math.cos(b) * r0, 1.5 + Math.sin(b) * r0, z0], [Math.cos(a) * r0, 1.5 + Math.sin(a) * r0, z0], [Math.cos(a) * r1, 1.5 + Math.sin(a) * r1, z1], [Math.cos(b) * r1, 1.5 + Math.sin(b) * r1, z1]].reverse() as [number, number, number][], P.metal) }
  k.box(0, 1.25, 0.9, 11, 0.14, 1.5, P.trim, { bottom: true }); k.box(0, 1.6, -4.5, 3.8, 0.1, 0.9, P.trim, { bottom: true }); k.box(0, 1.6, -4.6, 0.1, 1.5, 1, P.accent, { taper: 0.7 })
  k.box(0, 2.1, 1.3, 0.8, 0.5, 1.4, P.glass, { taper: 0.7 }); k.box(0, 0.55, 3.98, 0.16, 1.9, 0.05, P.wood, { bottom: true })
  for (const e of [-1, 1]) k.beam([e * 1.2, 0, 1.1], [e * 0.6, 1.1, 1.1], 0.12, P.dark)
}
const fixtures: Record<string, Draw> = {
  tent: (k, f) => hideTent(k, f.variant),
  campfire: hearth,
  stall: (k, f) => stallAt(k, f.variant % 2 ? P.accent : P.cloth),
  cart, boat, train, plane,
  fence: (k) => { for (const x of [-1.5, 0]) k.beam([x, -0.5, 0], [x, 1.15, 0], 0.13, P.wood); for (const y of [0.45, 0.9]) k.beam([-1.55, y, 0.07], [1.55, y + 0.03, 0.07], 0.09, P.wood) },
  lamp: (k) => { k.post(0, -0.4, 0, 0.09, 4.4, P.metal, 6, 0.06); k.beam([0, 3.95, 0], [0, 4.1, 0.9], 0.07, P.metal); k.box(0, 3.95, 0.95, 0.3, 0.12, 0.5, P.metal); k.box(0, 3.86, 0.95, 0.2, 0.09, 0.38, P.lamp, { top: false, bottom: true, foot: 1 }) },
  haystack: (k) => { k.lathe(0, 0, [[1.5, -0.3], [1.75, 0.8], [1.5, 1.8], [0.6, 2.9], [0, 3.2]], k.fine ? 13 : 8, P.straw, { shades: [0.6, 0.9, 1, 1, 1] }); k.post(0, 2.9, 0, 0.05, 0.8, P.wood, 5) },
  woodpile: (k) => { const n = k.fine ? 4 : 2; for (let r = 0; r < n; r++) for (let i = 0; i < 6 - r; i++) k.beam([-0.42, 0.13 + r * 0.2, -0.6 + i * 0.24 + r * 0.12], [0.42, 0.13 + r * 0.2, -0.6 + i * 0.24 + r * 0.12], 0.21, P.wood) },
  rack: (k) => { for (const x of [-1.2, 1.2]) { k.beam([x, -0.2, 0.4], [x, 1.9, -0.05], 0.07, P.wood); k.beam([x, -0.2, -0.4], [x, 1.9, 0.05], 0.07, P.wood) } k.beam([-1.45, 1.75, 0], [1.45, 1.75, 0], 0.06, P.wood); for (let i = 0; i < 5; i++) { const x = -1 + i * 0.5; k.face([[x - 0.17, 0.95, 0], [x + 0.17, 0.95, 0], [x + 0.2, 1.72, 0], [x - 0.2, 1.72, 0]], P.brick); k.face([[x + 0.17, 0.95, 0], [x - 0.17, 0.95, 0], [x - 0.2, 1.72, 0], [x + 0.2, 1.72, 0]], P.brick) } },
  pier: (k) => { k.box(0, 0.62, 0, 3, 0.16, 22, P.wood, { bottom: true }); for (let z = -10; z <= 11; z += 3.4) for (const e of [-1, 1]) k.post(e * 1.4, -5, z, 0.17, 6.3, P.wood, 6) },
  // ── town wall pieces, 7 m long along X, outside toward +Z
  palisade: (k) => { const n = k.fine ? 16 : 7, t = 7 / n; for (let i = 0; i < n; i++) k.post(-3.5 + (i + 0.5) * t, -2.4, (i % 2) * 0.08, t * 0.52, 5.3 + ((i * 7) % 5) * 0.09, P.wood, k.fine ? 6 : 4, 0.02); k.beam([-3.5, 1.7, -0.3], [3.5, 1.7, -0.3], 0.16, P.wood) },
  rampart: (k) => { k.box(0, -4, 0, 7.05, 9.4, 2.3, P.wall, { taper: 0.985 }); k.box(0, 5.4, 0.95, 7.05, 0.5, 0.4, P.wall, { bottom: true }); for (let i = 0; i < 4; i++) k.box(-2.6 + i * 1.75, 5.9, 0.95, 0.95, 0.75, 0.4, P.wall); k.box(0, 5.4, -1, 7.05, 0.35, 0.25, P.wall); if (k.fine) k.box(0, 0.6, 1.18, 7.05, 0.2, 0.14, P.stone) },
  tower: (k, f) => { k.box(0, -4, 0, 5.4, 12.6, 5.4, P.wall, { top: true, taper: 0.95 }); k.box(0, 8.6, 0, 5.9, 0.5, 5.9, P.stone, { bottom: true }); if (f.style === 'flat' || f.style === 'dome') k.sides(5.9, 5.9, (_s, l, z) => { for (let i = 0; i < 3; i++) k.box((i - 1) * l * 0.36, 9.1, z - 0.2, 0.95, 0.85, 0.4, P.wall) }); else { for (const e of [-1, 1]) for (const g of [-1, 1]) k.beam([e * 2.5, 9.1, g * 2.5], [e * 2.5, 11, g * 2.5], 0.26, P.wood); k.hip(5.4, 5.4, 11, 2.7, P.roof, { over: 0.6, curve: f.style === 'tiered' ? 0.5 : 0, lift: f.style === 'tiered' ? 0.5 : 0 }) } k.sides(5.2, 5.2, (_s, _l, z) => k.window(0, 4.4, z - 0.02, 0.35, 1.1)) },
  gate: (k, f) => { for (const e of [-1, 1]) k.at(e * 4.4, 0, 0, 0, () => fixtures['tower']!(k, f)); k.box(0, 4.4, 0, 3.6, 3, 3, P.wall, { bottom: true }); k.beam([-1.8, 4.4, 1.4], [1.8, 4.4, 1.4], 0.3, P.wood); for (const e of [-1, 1]) k.at(e * 1.7, 0, 1.3, -e * 1.25, () => k.box(-e * 0.85, 0, 0, 1.7, 4.2, 0.16, P.wood)); k.face([[-0.6, 4.9, 1.56], [0.6, 4.9, 1.56], [0.6, 7, 1.56], [-0.6, 7, 1.56]], P.accent) },
  timbergate: (k) => { for (const e of [-1, 1]) { k.post(e * 1.9, -1.5, 0, 0.32, 6.6, P.wood, 8, 0.26); k.at(e * 1.7, 0, 0.2, -e * 1.2, () => k.box(-e * 0.8, 0.1, 0, 1.6, 2.9, 0.14, P.wood)) } k.beam([-2.6, 4.3, 0], [2.6, 4.3, 0], 0.34, P.wood); k.beam([-2.3, 4.9, 0], [2.3, 4.9, 0], 0.22, P.wood) },
  /** One 8 m aqueduct span: channel, arch and piers that run down into the ground. */
  span: (k) => {
    const n = k.fine ? 8 : 4, R = 3, y = -4
    for (const e of [-1, 1]) k.box(e * 3.5, -26, 0, 1.02, 22, 1.9, P.stone, { top: false, foot: 1 })
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI, b = ((i + 1) / n) * Math.PI, x0 = -Math.cos(a) * R, x1 = -Math.cos(b) * R, y0 = y + Math.sin(a) * R, y1 = y + Math.sin(b) * R
      for (const e of [1, -1]) { const q = [[x0, y0, e * 0.95], [x1, y1, e * 0.95], [x1, 0, e * 0.95], [x0, 0, e * 0.95]] as [number, number, number][]; k.face(e > 0 ? q : [q[1]!, q[0]!, q[3]!, q[2]!], P.stone) }
      k.face([[x1, y1, 0.95], [x0, y0, 0.95], [x0, y0, -0.95], [x1, y1, -0.95]], P.stone, [0.45, 0.45, 0.45, 0.45])
    }
    for (const e of [-1, 1]) k.box(e * 3.5, y, 0, 1.02, -y, 1.9, P.stone, { top: false, foot: 1 })
    k.box(0, 0, 0, 8.05, 1.1, 2.2, P.stone, { bottom: true })
  },
}

/** What is left: broken walls, charred posts, or a heap, by what the building was made of. */
function ruin(k: Kit, f: Form): void {
  const rng = new Rng(hashInts(515, f.variant)), w = 8, d = 6.4
  if (f.tag === 'light') {
    k.lathe(0, 0, [[2.6, -0.3], [2, 0.25], [0.8, 0.5], [0, 0.55]], k.fine ? 13 : 8, P.earth)
    for (let i = 0; i < 9; i++) { const a = rng.range(0, TAU), r = rng.range(1.2, 2.5); k.beam([Math.cos(a) * r, -0.2, Math.sin(a) * r], [Math.cos(a) * r + rng.range(-0.8, 0.8), rng.range(0.3, 1.9), Math.sin(a) * r + rng.range(-0.8, 0.8)], 0.13, P.wood) }
    return
  }
  const stone = f.tag === 'stone', part = stone ? P.wall : P.wood, n = k.fine ? 7 : 4, t = stone ? 0.5 : 0.24
  if (stone) footing(k, w, d, 0.2)
  k.sides(w, d, (side, l, z) => {
    let h = rng.range(0.4, 3.2)
    for (let i = 0; i < n; i++) {
      const x0 = -l / 2 + (i / n) * l, x1 = x0 + l / n
      let g = Math.max(0.15, Math.min(4, h + rng.range(-1.2, 1.1)))
      if (side === 0 && i === (n >> 1)) g = 0.15
      if (stone) k.face([[x0, 0, z], [x1, 0, z], [x1, g, z], [x0, h, z]], part, [0.8, 0.8, 1, 1])
      if (stone) { k.face([[x1, 0, z - t], [x0, 0, z - t], [x0, h, z - t], [x1, g, z - t]], part, [0.6, 0.6, 0.9, 0.9]); k.face([[x0, h, z], [x1, g, z], [x1, g, z - t], [x0, h, z - t]], P.stone) }
      else if (rng.chance(0.6)) k.beam([x0, -0.3, z], [x0 + rng.range(-0.3, 0.3), h, z + rng.range(-0.3, 0.3)], 0.2, part)
      h = g
    }
  })
  for (let i = 0; i < (k.fine ? 16 : 7); i++) k.at(rng.range(-w / 2, w / 2), -0.1, rng.range(-d / 2, d / 2 + 1), rng.range(0, 3), () => { if (stone || rng.chance(0.3)) k.box(0, 0, 0, rng.range(0.3, 0.9), rng.range(0.2, 0.6), rng.range(0.3, 0.7), stone ? P.wall : P.stone, { taper: 0.8 }); else k.beam([-1.4, 0.15, 0], [1.4, rng.range(0.1, 1.2), 0.2], 0.18, P.wood) })
  k.lathe(rng.range(-1.5, 1.5), rng.range(-1, 1), [[2.7, 0], [1.5, 0.45], [0, 0.75]], k.fine ? 11 : 7, P.earth)
}

const FORMS: Record<string, Draw> = {
  hearth, hut, house, apartment, well, granary, farm, pasture, workshop, forge, mine, mill, market, port, shrine, temple, hall, palace, barracks, school, library, hospital, monument, factory,
  power_plant: powerPlant, railway, laboratory, airfield, spaceport, ruin, ...fixtures,
}

/** Key format: name:style:tier:floors:variant:tag. */
export const formKey = (name: string, style: RoofStyle, tier: number, floors = 1, variant = 0, tag = ''): string => `${name}:${style}:${tier}:${floors}:${variant}:${tag}`
export function buildForm(key: string, fine: boolean): ReturnType<Kit['build']> {
  const [name = '', style = 'gable', tier = '1', floors = '1', variant = '0', tag = ''] = key.split(':')
  const k = new Kit(fine)
  FORMS[name]?.(k, { style: style as RoofStyle, tier: +tier, floors: +floors, variant: +variant, tag })
  return k.build()
}
