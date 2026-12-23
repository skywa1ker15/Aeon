import * as THREE from 'three'
import { Rng } from '../../../sim/core/rng.ts'
import { smooth } from './floraMesh.ts'

/**
 * One array texture holds every bark and leaf picture. Channels are data, not colour:
 *   R brightness detail · G 1 = leaf (takes the foliage tint), 0 = wood or petal (takes the bark tint) · B leaf-to-leaf hue position · A coverage
 * RGB is stored premultiplied by A so mip levels never pick up dark fringes. y = 0 is the base of a spray.
 */
export const LAYER = {
  BARK: 0, BIRCH: 1, PALM: 2, CACTUS: 3, BROAD: 4, TWIG: 5, SPRUCE: 6, PINE: 7, BIRCHLEAF: 8, ACACIA: 9, FROND: 10,
  JUNGLE: 11, FERN: 12, GRASS: 13, REED: 14, FLOWER: 15, WHEAT: 16, MAIZE: 17, VEG: 18, RINGS: 19, LITTER: 20, SCRUB: 21,
} as const
export const N_LAYERS = 22

type G2 = CanvasRenderingContext2D
type Paint = (g: G2, r: Rng) => void
const TAU = Math.PI * 2
const px = (lum: number, leaf: number, hue: number): string => `rgb(${Math.round(Math.min(1, lum) * 255)},${Math.round(leaf * 255)},${Math.round(hue * 255)})`

/** A folded leaf: one half lit, one in shade, with a pale midrib. */
function leaf(g: G2, x: number, y: number, a: number, len: number, wid: number, lum: number, hue: number): void {
  const c = Math.cos(a), s = Math.sin(a), tx = x + c * len, ty = y + s * len, mx = x + c * len * 0.42, my = y + s * len * 0.42
  for (const side of [1, -1]) {
    g.fillStyle = px(lum * (side > 0 ? 1.08 : 0.82), 1, hue)
    g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(mx - s * wid * side, my + c * wid * side, tx, ty); g.closePath(); g.fill()
  }
  g.strokeStyle = px(lum * 1.25, 1, hue); g.lineWidth = Math.max(0.0016, wid * 0.07)
  g.beginPath(); g.moveTo(x, y); g.lineTo(x + c * len * 0.9, y + s * len * 0.9); g.stroke()
}
function twig(g: G2, x0: number, y0: number, x1: number, y1: number, w0: number, w1: number, lum = 0.6, bow = 0): void {
  const dx = x1 - x0, dy = y1 - y0, n = 6
  g.strokeStyle = px(lum, 0, 0)
  let px0 = x0, py0 = y0
  for (let i = 1; i <= n; i++) {
    const t = i / n, b = Math.sin(t * Math.PI) * bow
    const x = x0 + dx * t - dy * b, y = y0 + dy * t + dx * b
    g.lineWidth = w0 + (w1 - w0) * t
    g.beginPath(); g.moveTo(px0, py0); g.lineTo(x, y); g.stroke()
    px0 = x; py0 = y
  }
}
interface Anchor { x: number; y: number; a: number; f: number }
/** Branching skeleton of a leafy spray; drawing it is optional so the bare and the leafy layer share one shape. */
function spray(g: G2, r: Rng, pairs: number, spread: number, len: number, fine: number): Anchor[] {
  const out: Anchor[] = []
  const top = 0.86
  twig(g, 0.5, 0, 0.5, top, 0.017, 0.005, 0.55, 0.02)
  for (let i = 0; i < pairs; i++) for (const side of [-1, 1]) {
    const f = (i + 0.35 + r.range(-0.25, 0.25) + (side > 0 ? 0.4 : 0)) / pairs
    const y0 = 0.08 + f * (top - 0.1), a = Math.PI / 2 - side * (spread - f * 0.35 + r.range(-0.12, 0.12))
    const l = len * (1 - 0.55 * f * f) * (0.55 + 0.45 * Math.sin(Math.min(1, f * 2.2 + 0.25) * Math.PI / 2)) * r.range(0.85, 1.1)
    const x1 = 0.5 + Math.cos(a) * l, y1 = y0 + Math.sin(a) * l
    twig(g, 0.5, y0, x1, y1, 0.0085, 0.0035, 0.6, side * 0.06)
    for (let k = 0; k < fine; k++) {
      const t = (k + 0.7) / fine, sx = 0.5 + (x1 - 0.5) * t, sy = y0 + (y1 - y0) * t, s2 = k % 2 === 0 ? 1 : -1
      const a2 = a + s2 * r.range(0.5, 0.9), l2 = 0.1 * r.range(0.7, 1.2)
      twig(g, sx, sy, sx + Math.cos(a2) * l2, sy + Math.sin(a2) * l2, 0.005, 0.0028, 0.62)
      out.push({ x: sx + Math.cos(a2) * l2, y: sy + Math.sin(a2) * l2, a: a2, f: t }, { x: sx, y: sy, a: a - s2 * 0.6, f: t })
    }
    out.push({ x: x1, y: y1, a, f: 1 })
  }
  out.push({ x: 0.5, y: top, a: Math.PI / 2, f: 1 })
  return out
}
function leafy(pairs: number, spread: number, len: number, fine: number, per: number, size: number, aspect: number): Paint {
  return (g, r) => {
    const at = spray(g, new Rng(77), pairs, spread, len, fine)
    for (let pass = 0; pass < 2; pass++) for (const p of at) for (let k = 0; k < per; k++) {
      const a = p.a + r.range(-1.1, 1.1), l = size * r.range(0.7, 1.25)
      const x = p.x + r.range(-0.02, 0.02), y = p.y + r.range(-0.02, 0.02)
      const ex = x + Math.cos(a) * l, ey = y + Math.sin(a) * l
      if (ex < 0.015 || ex > 0.985 || ey < 0.01 || ey > 0.985) continue
      leaf(g, x, y, a, l, l * aspect, (pass === 0 ? 0.42 : 0.7) * r.range(0.82, 1.2), r.next())
    }
  }
}

/** Needles along a line, both sides. */
function needles(g: G2, r: Rng, x0: number, y0: number, x1: number, y1: number, len: number, step: number, lum: number): void {
  const L = Math.hypot(x1 - x0, y1 - y0), a = Math.atan2(y1 - y0, x1 - x0)
  g.lineWidth = 0.0042
  for (let d = 0; d < L; d += step) for (const s of [-1, 1]) {
    const t = d / L, na = a + s * r.range(0.5, 0.95), l = len * r.range(0.75, 1.15) * (1 - 0.45 * t)
    const x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t
    g.strokeStyle = px(lum * r.range(0.6, 1.3), 1, r.next() * 0.55 + t * 0.4)
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(na) * l, y + Math.sin(na) * l); g.stroke()
  }
}

/** Long tapering blade from the bottom edge. */
function blade(g: G2, x: number, y: number, lean: number, h: number, w: number, lum: number, hue: number, mask = 1): { x: number; y: number } {
  const tx = x + lean, ty = y + h, cx = x + lean * 0.25, cy = y + h * 0.62
  const grad = g.createLinearGradient(0, y, 0, y + h)
  grad.addColorStop(0, px(lum * 0.45, mask, hue)); grad.addColorStop(0.5, px(lum, mask, hue)); grad.addColorStop(1, px(lum * 1.2, mask, hue))
  g.fillStyle = grad
  g.beginPath(); g.moveTo(x - w / 2, y); g.quadraticCurveTo(cx - w / 2, cy, tx, ty); g.quadraticCurveTo(cx + w / 2, cy, x + w / 2, y); g.closePath(); g.fill()
  return { x: tx, y: ty }
}

const PAINT: Partial<Record<number, Paint>> = {
  [LAYER.BROAD]: leafy(6, 1.05, 0.44, 4, 1, 0.1, 0.34),
  [LAYER.TWIG]: (g) => { spray(g, new Rng(77), 6, 1.05, 0.44, 4) },
  [LAYER.BIRCHLEAF]: leafy(8, 0.85, 0.38, 4, 1, 0.068, 0.44),
  [LAYER.JUNGLE]: leafy(5, 1.0, 0.38, 3, 1, 0.18, 0.27),
  [LAYER.SCRUB]: leafy(7, 0.75, 0.4, 5, 1, 0.07, 0.4),
  [LAYER.SPRUCE]: (g, r) => {
    twig(g, 0.5, 0, 0.5, 0.95, 0.016, 0.005, 0.45)
    for (let i = 0; i < 14; i++) for (const s of [-1, 1]) {
      const f = (i + r.range(0, 0.7)) / 14, y = 0.03 + f * 0.88, l = 0.46 * Math.pow(1 - f, 0.8) * r.range(0.62, 1.08) + 0.03
      const a = Math.PI / 2 - s * r.range(0.85, 1.05), x1 = 0.5 + Math.cos(a) * l, y1 = y + Math.sin(a) * l
      twig(g, 0.5, y, x1, y1, 0.007, 0.003, 0.4)
      needles(g, r, 0.5, y, x1, Math.min(0.97, y1), 0.032, 0.0095, 0.62)
      // secondary twiglets
      for (let k = 1; k < 4; k++) if (l > 0.16) {
        const t = k / 4, sx = 0.5 + (x1 - 0.5) * t, sy = y + (y1 - y) * t, a2 = a + s * (k % 2 ? 0.7 : -0.7), l2 = l * 0.26
        needles(g, r, sx, sy, sx + Math.cos(a2) * l2, sy + Math.sin(a2) * l2, 0.027, 0.011, 0.74)
      }
    }
    needles(g, r, 0.5, 0.05, 0.5, 0.96, 0.036, 0.007, 0.75)
  },
  [LAYER.PINE]: (g, r) => {
    const at = spray(g, r, 4, 0.95, 0.34, 1)
    for (const p of at) {
      const n = 30
      g.lineWidth = 0.0045
      for (let i = 0; i < n; i++) {
        const a = p.a + r.normal(0, 0.95), l = 0.125 * r.range(0.7, 1.15)
        g.strokeStyle = px(0.68 * r.range(0.5, 1.35), 1, r.next())
        g.beginPath(); g.moveTo(p.x, p.y); g.quadraticCurveTo(p.x + Math.cos(a) * l * 0.6, p.y + Math.sin(a) * l * 0.6, p.x + Math.cos(a + 0.12) * l, p.y + Math.sin(a + 0.12) * l); g.stroke()
      }
    }
  },
  [LAYER.ACACIA]: (g, r) => {
    const at = spray(g, r, 6, 1.1, 0.42, 3)
    for (const p of at) for (let k = 0; k < 2; k++) {
      const a = p.a + r.range(-0.9, 0.9), l = 0.12 * r.range(0.8, 1.2), hue = r.next(), lum = r.range(0.5, 0.95)
      g.lineWidth = 0.0058
      for (let i = 0; i < 9; i++) for (const s of [-1, 1]) {
        const t = (i + 0.6) / 9, x = p.x + Math.cos(a) * l * t, y = p.y + Math.sin(a) * l * t, b = a + s * 1.15, m = 0.026 * (1 - 0.5 * t)
        g.strokeStyle = px(lum * r.range(0.8, 1.2), 1, hue)
        g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(b) * m, y + Math.sin(b) * m); g.stroke()
      }
    }
  },
  [LAYER.FROND]: (g, r) => {
    for (let i = 0; i < 46; i++) for (const s of [-1, 1]) {
      const f = (i + r.range(0, 0.5)) / 46, y = 0.02 + f * 0.93, reach = 0.47 * Math.pow(Math.sin(Math.min(1, f * 1.4 + 0.24) * Math.PI / 2), 0.7) * Math.pow(1 - f, 0.32) + 0.02
      const x1 = 0.5 + s * reach, y1 = Math.min(0.985, y + reach * r.range(0.32, 0.5)), lum = r.range(0.5, 0.95), hue = r.next()
      for (const half of [1, -1]) {
        g.fillStyle = px(lum * (half > 0 ? 1.1 : 0.75), 1, hue)
        g.beginPath(); g.moveTo(0.5, y); g.quadraticCurveTo(0.5 + s * reach * 0.45, y + (y1 - y) * 0.2 + half * 0.012, x1, y1); g.lineTo(0.5, y); g.fill()
      }
    }
    twig(g, 0.5, 0, 0.5, 0.97, 0.02, 0.004, 0.9)
  },
  [LAYER.FERN]: (g, r) => {
    for (let i = 0; i < 22; i++) for (const s of [-1, 1]) {
      const f = (i + 0.3) / 22, y = 0.1 + f * 0.85, l = 0.44 * Math.pow(1 - f, 0.75) * Math.min(1, f * 5 + 0.45), a = Math.PI / 2 - s * 1.18, hue = r.next(), lum = r.range(0.6, 0.95)
      const n = Math.max(3, Math.round(l * 40))
      for (let k = 0; k < n; k++) for (const q of [-1, 1]) {
        const t = k / n, x = 0.5 + Math.cos(a) * l * t, yy = y + Math.sin(a) * l * t
        leaf(g, x, yy, a + q * 1.05, 0.027 * (1.15 - t), 0.009, lum * r.range(0.8, 1.15), hue)
      }
    }
    twig(g, 0.5, 0, 0.5, 0.95, 0.012, 0.003, 0.8)
  },
  [LAYER.GRASS]: (g, r) => {
    for (let i = 0; i < 44; i++) {
      const back = i < 22, h = r.range(0.45, 0.96) * (back ? 1 : 0.86), x = 0.5 + r.normal(0, 0.15)
      const lean = (x - 0.5) * r.range(0.5, 1.5) + r.range(-0.12, 0.12)
      if (x + lean < 0.03 || x + lean > 0.97) continue
      const tip = blade(g, x, 0, lean, h, r.range(0.012, 0.024), (back ? 0.55 : 0.85) * r.range(0.85, 1.15), r.next())
      if (back && h > 0.8 && r.chance(0.5)) for (let k = 0; k < 7; k++) leaf(g, tip.x + r.range(-0.004, 0.004), tip.y - 0.03 - k * 0.013, Math.PI / 2 + (k % 2 ? 0.45 : -0.45), 0.026, 0.006, 0.95, 0.95)
    }
  },
  [LAYER.REED]: (g, r) => {
    for (let i = 0; i < 26; i++) {
      const x = r.range(0.2, 0.8), lean = (x - 0.5) * 0.6 + r.range(-0.12, 0.12)
      if (x + lean < 0.03 || x + lean > 0.97) continue
      blade(g, x, 0, lean, r.range(0.55, 0.95), r.range(0.016, 0.028), r.range(0.5, 0.95), r.next())
    }
    for (let i = 0; i < 5; i++) {
      const x = 0.28 + i * 0.11 + r.range(-0.03, 0.03), h = r.range(0.7, 0.88)
      twig(g, x, 0, x + 0.02, h, 0.009, 0.006, 0.8)
      g.strokeStyle = px(0.5, 0, 0); g.lineWidth = 0.026; g.lineCap = 'round'
      g.beginPath(); g.moveTo(x + 0.02, h - 0.13); g.lineTo(x + 0.02, h - 0.02); g.stroke()
      twig(g, x + 0.02, h, x + 0.021, h + 0.06, 0.006, 0.003, 0.8)
    }
  },
  [LAYER.FLOWER]: (g, r) => {
    for (let i = 0; i < 26; i++) { const x = r.range(0.22, 0.78); blade(g, x, 0, (x - 0.5) * 0.6, r.range(0.2, 0.55), 0.024, r.range(0.5, 0.85), r.next()) }
    for (let i = 0; i < 11; i++) {
      const x = r.range(0.25, 0.75), h = r.range(0.45, 0.9), tx = Math.min(0.92, Math.max(0.08, x + (x - 0.5) * 0.55)), R = r.range(0.034, 0.052)
      g.strokeStyle = px(0.6, 1, 0.4); g.lineWidth = 0.007
      g.beginPath(); g.moveTo(x, 0); g.quadraticCurveTo(x, h * 0.6, tx, h); g.stroke()
      const n = r.int(6, 9), off = r.range(0, TAU), sq = r.range(0.5, 0.95)
      for (let k = 0; k < n; k++) {
        const a = off + (k / n) * TAU
        g.fillStyle = px(r.range(0.78, 1), 0, 0)
        g.beginPath(); g.ellipse(tx + Math.cos(a) * R * 0.62, h + Math.sin(a) * R * 0.62 * sq, R * 0.55, R * 0.27, a, 0, TAU); g.fill()
      }
      g.fillStyle = px(1, 1, 1); g.beginPath(); g.ellipse(tx, h, R * 0.27, R * 0.27 * sq, 0, 0, TAU); g.fill()
    }
  },
  [LAYER.WHEAT]: (g, r) => {
    for (let i = 0; i < 46; i++) {
      const front = i > 22, x = 0.03 + (i % 23) * 0.042 + r.range(-0.015, 0.015), h = r.range(0.68, 0.86) * (front ? 0.95 : 1), lean = r.range(-0.035, 0.035), lum = (front ? 0.85 : 0.5) * r.range(0.85, 1.15), hue = r.next()
      if (x < 0.02 || x > 0.97) continue
      blade(g, x, 0, lean, h, 0.012, lum, hue)
      if (i % 2) blade(g, x, h * 0.3, r.range(-0.07, 0.07), h * 0.42, 0.013, lum * 0.8, hue)
      for (let k = 0; k < 8; k++) for (const s of [-1, 1]) leaf(g, x + lean, h - 0.05 + k * 0.0125, Math.PI / 2 - s * 0.5, 0.026, 0.0085, lum * 1.12, hue)
      g.strokeStyle = px(lum * 1.2, 1, hue); g.lineWidth = 0.0022
      for (let k = 0; k < 5; k++) { g.beginPath(); g.moveTo(x + lean, h + 0.03); g.lineTo(x + lean + (k - 2) * 0.012, Math.min(0.985, h + 0.12)); g.stroke() }
    }
  },
  [LAYER.MAIZE]: (g, r) => {
    for (let i = 0; i < 5; i++) {
      const x = 0.14 + i * 0.18 + r.range(-0.03, 0.03), h = r.range(0.76, 0.86), lum = i % 2 ? 0.85 : 0.6
      blade(g, x, 0, 0, h, 0.026, lum, 0.4)
      for (let k = 0; k < 9; k++) {
        const s = k % 2 ? 1 : -1, y = 0.1 + k * 0.078, reach = 0.17 * r.range(0.8, 1.15) * (1 - k * 0.035), x1 = Math.max(0.01, Math.min(0.99, x + s * reach)), hue = r.next()
        g.fillStyle = px(lum * r.range(0.75, 1.2), 1, hue)
        g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + (x1 - x) * 0.55, y + 0.13, x1, y + 0.02); g.quadraticCurveTo(x + (x1 - x) * 0.5, y + 0.085, x, y - 0.012); g.closePath(); g.fill()
      }
      for (let k = -2; k <= 2; k++) { g.strokeStyle = px(0.95, 1, 1); g.lineWidth = 0.007; g.beginPath(); g.moveTo(x, h - 0.03); g.lineTo(x + k * 0.017, Math.min(0.98, h + 0.1)); g.stroke() }
      g.fillStyle = px(0.9, 1, 0.9); g.beginPath(); g.ellipse(x + 0.025, 0.42, 0.017, 0.06, -0.25, 0, TAU); g.fill()
    }
  },
  [LAYER.VEG]: (g, r) => {
    for (let i = 0; i < 30; i++) {
      const c = 0.2 + (i % 3) * 0.3, a = Math.PI / 2 + r.range(-1.25, 1.25), l = r.range(0.2, 0.44)
      const x = c + Math.cos(a) * l, y = 0.03 + Math.sin(a) * l * 1.3
      if (x < 0.02 || x > 0.98 || y > 0.97) continue
      g.strokeStyle = px(0.8, 1, 0.8); g.lineWidth = 0.008; g.beginPath(); g.moveTo(c, 0); g.lineTo((c + x) / 2, y * 0.62); g.stroke()
      leaf(g, (c + x) / 2, y * 0.55, Math.atan2(y * 0.45, (x - c) / 2 + 0.001), l * 0.62, l * 0.4, r.range(0.5, 1), r.next())
    }
  },
  [LAYER.LITTER]: (g, r) => {
    for (let i = 0; i < 130; i++) {
      const a = r.range(0, TAU), d = Math.sqrt(r.next()) * 0.42
      leaf(g, 0.5 + Math.cos(a) * d, 0.5 + Math.sin(a) * d, r.range(0, TAU), 0.06 * r.range(0.7, 1.2), 0.021, r.range(0.4, 0.95), r.next())
    }
  },
}

/** Tileable value noise on an integer lattice. */
function tileNoise(seed: number, nx: number, ny: number): (u: number, v: number) => number {
  const r = new Rng(seed), t = Float32Array.from({ length: nx * ny }, () => r.next())
  return (u, v) => {
    const x = u * nx, y = v * ny, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy)
    const at = (i: number, j: number): number => t[(((y0 + j) % ny) + ny) % ny * nx + (((x0 + i) % nx) + nx) % nx]!
    return (at(0, 0) * (1 - sx) + at(1, 0) * sx) * (1 - sy) + (at(0, 1) * (1 - sx) + at(1, 1) * sx) * sy
  }
}
/** Opaque bark layers: [brightness, leaf mask]. */
const SOLID: Partial<Record<number, (u: number, v: number) => [number, number]>> = (() => {
  const wide = tileNoise(11, 9, 3), ridge = tileNoise(12, 22, 6), fine = tileNoise(13, 62, 38), dash = tileNoise(14, 7, 46), patch = tileNoise(15, 5, 7), hair = tileNoise(16, 110, 13)
  return {
    [LAYER.BARK]: (u, v) => {
      // Long furrows between plates, with short cross breaks at a different height in each strip.
      const s = u * 13 + wide(u, v) * 2.2 + ridge(u, v) * 0.9, i = ((Math.floor(s) % 13) + 13) % 13, f = Math.abs(s - Math.floor(s) - 0.5) * 2
      const y = v * 5 + i * 0.37 + ridge(u, v) * 0.5, furrow = smooth(0.5, 0.98, f), gap = smooth(0.86, 1, Math.abs(y - Math.floor(y) - 0.5) * 2) * 0.55
      return [0.82 - 0.56 * Math.max(furrow, gap) + 0.26 * (fine(u, v) - 0.5) + 0.2 * (hair(u, v) - 0.5), 0]
    },
    [LAYER.BIRCH]: (u, v) => {
      const d = dash(u, v), p = patch(u, v), cut = p > 0.74 ? Math.min(1, (p - 0.74) * 9) : 0
      const line = d > 0.8 ? Math.min(1, (d - 0.8) * 9) : 0
      return [Math.max(0.12, 0.93 + 0.1 * (fine(u, v) - 0.5) - 0.62 * line * (0.4 + p) - 0.78 * cut), 0]
    },
    [LAYER.PALM]: (u, v) => {
      const ring = Math.abs((((v + 0.02 * ridge(u, v)) * 12) % 1) - 0.5) * 2
      return [0.42 + 0.42 * Math.min(1, ring * 1.8) + 0.22 * (hair(u, v) - 0.5), 0]
    },
    [LAYER.CACTUS]: (u, v) => {
      const rib = Math.abs(((u * 14) % 1) - 0.5) * 2, spine = rib < 0.16 && ((v * 26) % 1) < 0.2 ? 0.5 : 0
      return [0.4 + 0.48 * (1 - rib) * (1 - rib) + 0.12 + 0.12 * (fine(u, v) - 0.5) + spine, spine > 0 ? 0 : 1]
    },
    [LAYER.RINGS]: (u, v) => {
      const x = u - 0.5, y = v - 0.5, d = Math.hypot(x, y) * 2, a = Math.atan2(y, x), wob = 0.05 * Math.sin(a * 3 + 1) + 0.03 * Math.sin(a * 5)
      const ring = 0.5 + 0.5 * Math.sin((d + wob * d) * 62), crack = Math.abs(Math.sin(a * 2.5 + 0.7)) < 0.03 + 0.03 * d ? 0.35 : 0
      return [d > 0.93 ? 0.3 : 0.82 + 0.16 * ring - crack - 0.12 * d, 0]
    },
  }
})()

/** Paints one layer into `out` (bytes of that layer). */
function paintLayer(layer: number, size: number, canvas: HTMLCanvasElement, out: Uint8Array): void {
  const solid = SOLID[layer]
  if (solid) {
    for (let y = 0, i = 0; y < size; y++) for (let x = 0; x < size; x++, i += 4) {
      const [l, m] = solid((x + 0.5) / size, (y + 0.5) / size)
      out[i] = Math.max(0, Math.min(255, l * 255)); out[i + 1] = m * 255; out[i + 2] = 128; out[i + 3] = 255
    }
    return
  }
  const g = canvas.getContext('2d', { willReadFrequently: true })!
  g.setTransform(1, 0, 0, 1, 0, 0)
  g.clearRect(0, 0, size, size)
  g.setTransform(size, 0, 0, size, 0, 0)
  g.lineCap = 'round'
  PAINT[layer]!(g, new Rng(1000 + layer))
  const d = g.getImageData(0, 0, size, size).data
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3]!
    out[i] = (d[i]! * a) / 255; out[i + 1] = (d[i + 1]! * a) / 255; out[i + 2] = (d[i + 2]! * a) / 255; out[i + 3] = a
  }
}

/** The texture is usable once every returned step has run; steps let the caller spread the work over frames. */
export function createAtlas(size: number): { texture: THREE.DataArrayTexture; steps: (() => void)[] } {
  const bytes = size * size * 4
  const data = new Uint8Array(bytes * N_LAYERS)
  const texture = new THREE.DataArrayTexture(data, size, size, N_LAYERS)
  texture.format = THREE.RGBAFormat
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.generateMipmaps = true
  texture.anisotropy = 4
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const steps = Array.from({ length: N_LAYERS }, (_, l) => () => {
    paintLayer(l, size, canvas, data.subarray(l * bytes, (l + 1) * bytes))
    if (l === N_LAYERS - 1) texture.needsUpdate = true
  })
  return { texture, steps }
}
