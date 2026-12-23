import * as THREE from 'three'
import { Rng } from '../../../sim/core/rng.ts'
import type { SettlementLayout } from '../types.ts'
import { clamp } from './terrainNoise.ts'

/** Layers of the detail array. R brightness (0.5 = unchanged), GB normal x and z, A height. */
export const DETAIL = { grass: 0, soil: 1, rock: 2, sand: 3, snow: 4, gravel: 5, canopy: 6, water: 7, tussock: 8 } as const
const LAYERS = 9

/** Tileable fractal noise, about -1..1. */
function cloud(n: number, rng: Rng, cells: number, octaves: number, gain: number, stretch = 1): Float32Array {
  const out = new Float32Array(n * n)
  for (let o = 0, amp = 1; o < octaves; o++, amp *= gain, cells *= 2) {
    const cx = Math.max(1, Math.round(cells * stretch)), cy = cells, lat = new Float32Array(cx * cy)
    for (let i = 0; i < lat.length; i++) lat[i] = rng.next() * 2 - 1
    for (let y = 0; y < n; y++) {
      const fy = (y / n) * cy, iy = Math.floor(fy), v = fy - iy, t = v * v * (3 - 2 * v), r0 = (iy % cy) * cx, r1 = ((iy + 1) % cy) * cx
      for (let x = 0; x < n; x++) {
        const fx = (x / n) * cx, ix = Math.floor(fx), u = fx - ix, s = u * u * (3 - 2 * u), jx = (ix + 1) % cx, i0 = ix % cx
        const p = lat[r0 + i0]! + (lat[r0 + jx]! - lat[r0 + i0]!) * s, q = lat[r1 + i0]! + (lat[r1 + jx]! - lat[r1 + i0]!) * s
        out[y * n + x]! += (p + (q - p) * t) * amp
      }
    }
  }
  return out
}

/** Raises rounded stones or tree crowns: `count` domes with radii r0..r1 pixels, the highest one wins. */
function domes(h: Float32Array, n: number, rng: Rng, count: number, r0: number, r1: number, lift: number): void {
  for (let k = 0; k < count; k++) {
    const cx = rng.next() * n, cy = rng.next() * n, r = r0 + (r1 - r0) * rng.next() ** 2, sq = rng.range(0.75, 1.3), top = lift * rng.range(0.6, 1) * (r / r1) ** 0.5
    for (let y = Math.floor(cy - r * 1.3); y <= cy + r * 1.3; y++) for (let x = Math.floor(cx - r * 1.3); x <= cx + r * 1.3; x++) {
      const d = ((x - cx) * sq) ** 2 + ((y - cy) / sq) ** 2
      if (d >= r * r) continue
      const i = ((y + n) % n) * n + ((x + n) % n)
      h[i] = Math.max(h[i]!, top * Math.sqrt(1 - d / (r * r)))
    }
  }
}

/** Near-ground surfaces, seeded and tileable. */
export function makeDetailTexture(n: number): THREE.DataArrayTexture {
  const data = new Uint8Array(n * n * LAYERS * 4), k = n / 256
  const write = (layer: number, height: Float32Array, light: (i: number, h: number) => number, bump: number): void => {
    let lo = Infinity, hi = -Infinity
    for (const v of height) { lo = Math.min(lo, v); hi = Math.max(hi, v) }
    for (let y = 0, i = 0; y < n; y++) for (let x = 0; x < n; x++, i++) {
      const o = (layer * n * n + i) * 4, hs = (height[i]! - lo) / (hi - lo)
      const dx = height[y * n + ((x + 1) % n)]! - height[y * n + ((x + n - 1) % n)]!, dy = height[((y + 1) % n) * n + x]! - height[((y + n - 1) % n) * n + x]!
      const nx = -dx * bump, ny = -dy * bump, l = 1 / Math.sqrt(1 + nx * nx + ny * ny)
      data[o] = clamp(light(i, hs) * 128, 0, 255)
      data[o + 1] = 128 + nx * l * 127; data[o + 2] = 128 + ny * l * 127; data[o + 3] = hs * 255
    }
  }
  const rng = new Rng(77003)
  { // Turf: tufts of short blades over a soft mottling.
    const soft = cloud(n, rng, 6, 4, 0.6), h = Float32Array.from(soft, (v) => v * 0.25)
    for (let b = 0; b < 15000 * k * k; b++) {
      const a = rng.next() * Math.PI * 2, len = rng.range(4, 11) * k, x0 = rng.next() * n, y0 = rng.next() * n, top = rng.range(0.25, 1)
      for (let s = 0; s < len; s++) {
        const i = ((Math.floor(y0 + Math.sin(a) * s) + n) % n) * n + ((Math.floor(x0 + Math.cos(a) * s) + n) % n)
        h[i] = Math.max(h[i]!, top * (0.3 + 0.7 * (s / len)))
      }
    }
    write(DETAIL.grass, h, (i, v) => 0.62 + v * 0.62 + soft[i]! * 0.16, 1.1)
  }
  { // Earth: crumbs and small stones.
    const a = cloud(n, rng, 5, 6, 0.62), h = Float32Array.from(a, (v) => v * 0.55)
    domes(h, n, rng, 420, 1.2 * k, 5 * k, 0.9)
    write(DETAIL.soil, h, (i, v) => 0.74 + v * 0.36 + a[i]! * 0.16, 1.4)
  }
  { // Rock: broken plates and cracks.
    const a = cloud(n, rng, 3, 6, 0.56), b = cloud(n, rng, 4, 5, 0.5), h = new Float32Array(n * n)
    for (let i = 0; i < h.length; i++) { const c = Math.abs(b[i]!); h[i] = a[i]! * 0.7 + Math.min(1, c * 5) * 0.55 + Math.floor((a[i]! + 1.2) * 4) * 0.14 }
    write(DETAIL.rock, h, (i, v) => 0.52 + v * 0.62 + a[i]! * 0.12, 2.3)
  }
  { // Sand: wind ripples, bent and broken.
    const w = cloud(n, rng, 3, 3, 0.5), g = cloud(n, rng, 90, 1, 1), h = new Float32Array(n * n)
    for (let i = 0; i < h.length; i++) { const p = ((i % n) / n) * Math.PI * 2 * 15 + w[i]! * 5.5; h[i] = (0.5 + 0.5 * Math.sin(p + 0.5 * Math.sin(p))) * (0.55 + 0.35 * w[(i * 7) % h.length]!) + g[i]! * 0.05 }
    write(DETAIL.sand, h, (i, v) => 0.86 + v * 0.18 + g[i]! * 0.06, 2.1)
  }
  { // Snow: soft drifts with a fine grain.
    const a = cloud(n, rng, 3, 4, 0.45), g = cloud(n, rng, 100, 1, 1)
    write(DETAIL.snow, Float32Array.from(a, (v, i) => v * 0.8 + g[i]! * 0.03), (i, v) => 0.93 + v * 0.1 + g[i]! * 0.02, 1.8)
  }
  { // Gravel and scree.
    const a = cloud(n, rng, 6, 4, 0.6), h = Float32Array.from(a, (v) => v * 0.12)
    domes(h, n, rng, 1500, 2.5 * k, 9 * k, 1)
    write(DETAIL.gravel, h, (i, v) => 0.5 + v * 0.62 + a[i]! * 0.2, 1.7)
  }
  { // Forest from above: crowns and the dark between them.
    const a = cloud(n, rng, 5, 3, 0.5), h = Float32Array.from(a, (v) => v * 0.06)
    domes(h, n, rng, 620, 5 * k, 12.5 * k, 1)
    write(DETAIL.canopy, h, (i, v) => 0.24 + v * 1.0 + a[i]! * 0.14, 2.4)
  }
  { // Uneven ground seen from some way off: tussocks, hollows, animal tracks.
    const a = cloud(n, rng, 9, 5, 0.68), b = cloud(n, rng, 14, 4, 0.6), h = new Float32Array(n * n)
    for (let i = 0; i < h.length; i++) h[i] = a[i]! * 0.55 + (1 - Math.min(1, Math.abs(b[i]!) * 1.8)) * 0.4
    write(DETAIL.tussock, h, (_, v) => 0.6 + v * 0.8, 1.5)
  }
  { // Water: waves that repeat over the tile, travelling mostly one way.
    const h = new Float32Array(n * n)
    for (let w = 0; w < 38; w++) {
      const f = 2 + Math.floor(rng.next() ** 1.4 * 20), a = rng.normal(0, 1.15), fx = Math.round(Math.cos(a) * f), fy = Math.round(Math.sin(a) * f), ph = rng.next() * 6.283, amp = 1 / (2 + Math.hypot(fx, fy)) ** 1.15
      for (let y = 0, i = 0; y < n; y++) for (let x = 0; x < n; x++, i++) { const s = Math.sin(((fx * x + fy * y) / n) * 6.28318 + ph); h[i]! += amp * (s + 0.25 * s * s) }
    }
    write(DETAIL.water, h, () => 1, 3.4 * k)
  }
  const t = new THREE.DataArrayTexture(data, n, n, LAYERS)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.minFilter = THREE.LinearMipmapLinearFilter
  t.magFilter = THREE.LinearFilter
  t.generateMipmaps = true
  t.anisotropy = 4
  t.needsUpdate = true
  return t
}

const PLAN_N = 1024
/**
 * What people did to the ground: R worn earth (roads, squares, doorsteps), G tilled fields, B direction of the furrows.
 * Drawn once per plan. `rect` receives the centre and half-size in metres.
 */
export function drawPlan(canvas: HTMLCanvasElement, layout: SettlementLayout | null, rect: THREE.Vector4): void {
  canvas.width = canvas.height = PLAN_N
  const g = canvas.getContext('2d')!
  g.fillStyle = '#000'
  g.fillRect(0, 0, PLAN_N, PLAN_N)
  if (!layout) { rect.set(0, 0, 100, 0); return }
  let half = layout.radius * 1.15
  for (const f of layout.fields) half = Math.max(half, Math.hypot(f.x - layout.center.x, f.z - layout.center.z) + Math.max(f.w, f.d) * 0.7)
  half = clamp(half, 80, 1500)
  rect.set(layout.center.x, layout.center.z, half, 1)
  const s = PLAN_N / (half * 2)
  g.setTransform(s, 0, 0, s, PLAN_N / 2 - layout.center.x * s, PLAN_N / 2 - layout.center.z * s)
  for (const f of layout.fields) {
    const turn = (((-f.rot / Math.PI) % 1) + 1) % 1
    g.save()
    g.translate(f.x, f.z)
    g.rotate(-f.rot)
    g.fillStyle = `rgb(0,255,${Math.round(turn * 255)})`
    g.fillRect(-f.w / 2, -f.d / 2, f.w, f.d)
    g.restore()
  }
  g.globalCompositeOperation = 'lighter'
  g.lineCap = g.lineJoin = 'round'
  const wear = (a: number): string => `rgb(${Math.round(a * 255)},0,0)`
  for (const [grow, a] of [[3.2, 0.22], [1.2, 0.35], [-0.6, 0.45]] as const) {
    g.strokeStyle = g.fillStyle = wear(a)
    for (const r of layout.roads) {
      if (r.points.length < 4) continue
      g.lineWidth = Math.max(0.5, r.width + grow)
      g.beginPath()
      g.moveTo(r.points[0]!, r.points[1]!)
      for (let i = 2; i < r.points.length; i += 2) g.lineTo(r.points[i]!, r.points[i + 1]!)
      g.stroke()
    }
    for (const p of layout.plazas) { g.beginPath(); g.arc(p.x, p.z, Math.max(1, p.r + grow), 0, 6.3); g.fill() }
    if (grow < 0) continue
    g.fillStyle = wear(a * 0.6)
    for (const b of layout.buildings) {
      g.save()
      g.translate(b.x, b.z)
      g.rotate(-b.rot)
      g.fillRect(-b.w / 2 - grow, -b.d / 2 - grow, b.w + grow * 2, b.d + grow * 2)
      g.restore()
    }
  }
  g.globalCompositeOperation = 'source-over'
  g.setTransform(1, 0, 0, 1, 0, 0)
}
