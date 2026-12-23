import * as THREE from 'three'
import { hashInts, Rng } from '../../../sim/core/rng.ts'

/**
 * One array texture holds every building and ground material. Each texel: R,G tangent-space normal, B brightness
 * around 0.5 (multiplies the instance colour), A a second tone (mortar, rust, gaps; for `stalks` it is coverage).
 */
export const LAYERS = [
  'daub', 'mudbrick', 'planks', 'logs', 'rubble', 'ashlar', 'brick', 'concrete', 'thatch', 'tile', 'shingle', 'hide', 'metal', 'cloth', 'earth', 'cobble', 'asphalt', 'stalks',
] as const
export type LayerName = (typeof LAYERS)[number]
export const LAYER = Object.fromEntries(LAYERS.map((n, i) => [n, i])) as Record<LayerName, number>
/** Metres covered by one repeat of each layer. */
export const TILE: readonly number[] = [3.2, 2.4, 2, 2, 2.6, 2.4, 2.4, 4.8, 2, 2, 2, 2.6, 2.4, 1.2, 4, 2.2, 5, 1.6]

const S = 256, M = S - 1
type Field = Float32Array
const at = (f: Field, x: number, y: number): number => f[((y & M) << 8) | (x & M)]!

/** Tileable value noise, `px` by `py` lattice cells per repeat, `oct` octaves, result about 0..1. */
function noise(rng: Rng, px: number, py: number, oct: number): Field {
  const out = new Float32Array(S * S)
  let amp = 1, sum = 0
  for (let o = 0; o < oct; o++) {
    const lat = new Float32Array(px * py)
    for (let i = 0; i < lat.length; i++) lat[i] = rng.next()
    for (let y = 0; y < S; y++) {
      const v = (y / S) * py, y0 = Math.floor(v), fy = v - y0, sy = fy * fy * (3 - 2 * fy), r0 = y0 * px, r1 = ((y0 + 1) % py) * px
      for (let x = 0; x < S; x++) {
        const u = (x / S) * px, x0 = Math.floor(u), fx = u - x0, sx = fx * fx * (3 - 2 * fx), x1 = (x0 + 1) % px
        const a = lat[r0 + x0]!, b = lat[r0 + x1]!, c = lat[r1 + x0]!, d = lat[r1 + x1]!
        out[(y << 8) | x]! += amp * (a + (b - a) * sx + (c - a + (a - b - c + d) * sx) * sy)
      }
    }
    sum += amp; amp *= 0.5; px = Math.min(S, px * 2); py = Math.min(S, py * 2)
  }
  for (let i = 0; i < out.length; i++) out[i]! /= sum
  return out
}

/** Tileable cells, n across and `rows` up: distance to the border between the two nearest stones, and a random tone per stone. */
function cells(rng: Rng, n: number, rows: number, jitter: number): { edge: Field; tone: Field } {
  const px = new Float32Array(n * rows), py = new Float32Array(n * rows), id = new Float32Array(n * rows)
  for (let i = 0; i < n * rows; i++) { px[i] = (i % n) + 0.5 + rng.range(-jitter, jitter); py[i] = Math.floor(i / n) + 0.5 + rng.range(-jitter, jitter); id[i] = rng.next() }
  const edge = new Float32Array(S * S), tone = new Float32Array(S * S)
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = (x / S) * n, v = (y / S) * rows, cx = Math.floor(u), cy = Math.floor(v)
    let f1 = 9, f2 = 9, k = 0
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const gx = (cx + i + n) % n, gy = (cy + j + rows) % rows, q = gy * n + gx
      const dx = px[q]! - gx + cx + i - u, dy = py[q]! - gy + cy + j - v, d = Math.sqrt(dx * dx + dy * dy)
      if (d < f1) { f2 = f1; f1 = d; k = q } else if (d < f2) f2 = d
    }
    edge[(y << 8) | x] = f2 - f1; tone[(y << 8) | x] = id[k]!
  }
  return { edge, tone }
}

const clamp = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x)
const step = (a: number, b: number, x: number): number => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t) }
/** Running-bond masonry: distance to the joint in pixels and a random tone per unit. */
function bond(tones: Float32Array, x: number, y: number, cols: number, rows: number, out: { e: number; t: number }): void {
  const row = Math.floor((y / S) * rows), h = S / rows, w = S / cols
  const xx = (x + (row & 1 ? w / 2 : 0)) % S, col = Math.floor(xx / w)
  out.e = Math.min(xx - col * w, (col + 1) * w - xx, y - row * h, (row + 1) * h - y)
  out.t = tones[(row * 31 + col * 7) % tones.length]!
}

let shared: { tex: THREE.DataArrayTexture; users: number } | null = null

/** Shared and reference counted: call releaseTextures once for each acquire. */
export function acquireTextures(anisotropy: number): THREE.DataArrayTexture {
  if (!shared) shared = { tex: paint(anisotropy), users: 0 }
  shared.users++
  return shared.tex
}
export function releaseTextures(): void {
  if (shared && --shared.users === 0) { shared.tex.dispose(); shared = null }
}

function paint(anisotropy: number): THREE.DataArrayTexture {
  const rng = new Rng(hashInts(0xae0, 17))
  const soft = noise(rng, 4, 4, 5), grain = noise(rng, 40, 40, 3), fibreV = noise(rng, 64, 4, 3), fibreH = noise(rng, 4, 64, 3), streak = noise(rng, 22, 2, 4)
  const stones = cells(rng, 6, 11, 0.34), setts = cells(rng, 14, 14, 0.3), pebble = cells(rng, 24, 24, 0.45)
  const tones = Float32Array.from({ length: 997 }, () => rng.next())
  const h = new Float32Array(S * S), q = { e: 0, t: 0 }
  const data = new Uint8Array(S * S * 4 * LAYERS.length)
  LAYERS.forEach((name, layer) => {
    const base = layer * S * S * 4
    // Bump strength in texels of height.
    const k = ({ daub: 3, mudbrick: 5, planks: 4, logs: 9, rubble: 3.6, ashlar: 4, brick: 3.4, concrete: 1.6, thatch: 5, tile: 7, shingle: 5, hide: 3, metal: 5, cloth: 1.6, earth: 5, cobble: 6, asphalt: 2, stalks: 0 } as Record<LayerName, number>)[name]
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const i = (y << 8) | x, n = soft[i]!, g = grain[i]!, fv = fibreV[i]!, fh = fibreH[i]!, st = streak[i]!
      let hh = 0, b = 1, m = 0
      switch (name) {
        case 'daub': { const crack = 1 - step(0, 0.016, Math.abs(at(soft, x * 2, y * 2) - 0.5)); hh = n * 1.4 + g * 0.5 - crack * 0.5; b = 0.8 + n * 0.25 + g * 0.18 - crack * 0.22; m = step(0.55, 0.8, st); break }
        case 'mudbrick': { bond(tones, x, y, 6, 16, q); // Mud render over most of it; the bricks show where rain has taken the render off.
          const bare = step(0.5, 0.62, at(soft, x + 60, y + 170) + (g - 0.5) * 0.2), e = step(0.4, 3.4, q.e + (g - 0.5) * 3); hh = (e * 0.9 - 0.7) * bare + g * 0.4 + n * 0.8; b = 0.82 + n * 0.22 + g * 0.16 + (q.t * 0.16 - 0.12) * bare; m = (1 - e) * bare; break }
        case 'planks': { const c = Math.floor((x / S) * 10), w = S / 10, e = Math.min(x - c * w, (c + 1) * w - x), t = tones[c * 13]!, gap = step(0.3, 1.8, e); hh = gap * 1.1 + at(fibreV, x + c * 37, y + c * 61) * 0.6; b = (0.66 + t * 0.34 + at(fibreV, x + c * 37, y + c * 61) * 0.34) * (0.42 + gap * 0.58); m = step(0.6, 0.85, n); break }
        case 'logs': { const w = S / 8, r = (y % w) / w, t = tones[Math.floor(y / w) * 17]!, c = Math.sqrt(Math.max(0, 1 - (r * 2 - 1) ** 2)); hh = c * 2 + fh * 0.4; b = (0.72 + t * 0.26 + fh * 0.32) * (0.4 + c * 0.62); m = 1 - step(0.16, 0.42, c); break }
        case 'rubble': { const e = step(0.02, 0.16, stones.edge[i]! + (g - 0.5) * 0.1); hh = Math.min(1, stones.edge[i]! * 4) + g * 0.5 + n * 0.5; b = 0.68 + stones.tone[i]! * 0.3 + g * 0.22 + n * 0.12; m = 1 - e; break }
        case 'ashlar': { bond(tones, x, y, 4, 8, q); const e = step(0.3, 2.2, q.e); hh = e + g * 0.35 + n * 0.3; b = 0.82 + q.t * 0.18 + g * 0.12 + n * 0.1; m = 1 - e; break }
        case 'brick': { bond(tones, x, y, 10, 32, q); const e = step(0.2, 1.5, q.e); hh = e + g * 0.3; b = 0.7 + q.t * 0.42 + g * 0.16; m = 1 - e; break }
        case 'concrete': { const px = x % 128, py = y % 128, e = step(0, 1.6, Math.min(px, 128 - px, py, 128 - py)); hh = e + g * 0.25; b = (0.84 + n * 0.2 + g * 0.1) * (0.82 + e * 0.18) - step(0.6, 0.9, st) * 0.12; m = step(0.6, 0.9, st); break }
        case 'thatch': {
          // Bundles of straw: fine fibres in every direction near vertical, with only a soft ragged hint of the courses.
          const lean = ((at(soft, x * 2, y * 2) - 0.5) * 18) | 0, fine = at(fibreV, x * 2 + lean, y), finer = at(fibreV, x * 4 - lean, y * 2), row = (y / S) * 3 + at(grain, x, y >> 3) * 0.55 + (n - 0.5) * 0.5, f = row - Math.floor(row)
          hh = fine * 1.5 + finer * 0.9 + (1 - f) * 0.45; b = 0.5 + fine * 0.5 + finer * 0.36 + g * 0.1 - 0.13 * (1 - step(0, 0.3, f)); m = 0.35 + n * 0.5; break
        }
        case 'tile': { const row = Math.floor(y / (S / 7)), w = S / 10, xx = x + 0, c = Math.floor(xx / w), u = (xx - c * w) / w, f = (y - row * (S / 7)) / (S / 7), arch = Math.sin(u * Math.PI), t = tones[(row * 41 + c * 11) % 997]!; hh = arch * 1.6 + (1 - f) * 0.7; b = (0.66 + t * 0.5 + g * 0.14) * (0.5 + 0.5 * step(0, 0.55, arch)) * (0.62 + 0.38 * step(0, 0.14, f)); m = 0.25 + n * 0.55; break }
        case 'shingle': { bond(tones, x, y, 9, 11, q); const f = ((y / S) * 11) % 1, e = step(0.2, 1.5, q.e); hh = (1 - f) + fv * 0.4; b = (0.66 + q.t * 0.4 + fv * 0.2) * (0.55 + 0.45 * step(0, 0.16, f)) * (0.62 + 0.38 * e); m = 0.25 + n * 0.55; break }
        case 'hide': { const sx = Math.abs(((x + n * 40) % 128) - 64), seam = 1 - step(0.6, 2.4, sx), stitch = seam * step(0.35, 0.5, Math.abs(((y / 7) % 1) - 0.5)); hh = n * 1.4 - seam * 0.7 + g * 0.2; b = 0.72 + n * 0.42 + g * 0.14 - seam * 0.24 - stitch * 0.2; m = step(0.52, 0.72, at(soft, x + 90, y + 40)); break }
        case 'metal': { const r = Math.abs(Math.sin((x / S) * Math.PI * 16)); hh = r * 1.2; b = 0.86 + r * 0.12 + n * 0.1; m = step(0.6, 0.85, n * 0.7 + st * 0.4); break }
        case 'cloth': { hh = Math.sin((x / S) * Math.PI * 128) * 0.2 + Math.sin((y / S) * Math.PI * 128) * 0.2 + n; b = 0.84 + n * 0.22 + g * 0.1; m = (x % 64) < 26 ? 1 : 0; break }
        case 'earth': { const p = step(0.05, 0.3, pebble.edge[i]!) * step(0.72, 0.9, pebble.tone[i]!); hh = n * 1.2 + g + p * 0.8; b = 0.72 + n * 0.3 + g * 0.26 + p * 0.14; m = p; break }
        case 'cobble': { const e = step(0.02, 0.24, setts.edge[i]!); hh = Math.min(1, setts.edge[i]! * 2) + g * 0.2; b = 0.66 + setts.tone[i]! * 0.34 + g * 0.16; m = 1 - e; break }
        case 'asphalt': { const c = 1 - step(0, 0.01, Math.abs(at(soft, x + 30, y + 80) - 0.52)); hh = g * 0.8 - c; b = 0.82 + g * 0.24 + n * 0.12 - c * 0.3; m = step(0.62, 0.66, at(soft, x, y + 128)); break }
        case 'stalks': { const stalk = at(fibreV, x * 2, (y * 0.2) | 0), top = y / S; b = 0.6 + top * 0.45 + g * 0.3; m = stalk + (top < 0.62 ? 0.16 : 0.16 - (top - 0.62) * 0.9) + (top > 0.6 && top < 0.86 ? g * 0.22 : 0); break }
      }
      h[i] = hh
      data[base + i * 4 + 2] = clamp(b * 0.5) * 255
      data[base + i * 4 + 3] = clamp(m) * 255
    }
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const i = base + ((y << 8) | x) * 4
      const dx = (at(h, x - 1, y) - at(h, x + 1, y)) * k * 0.5, dy = (at(h, x, y - 1) - at(h, x, y + 1)) * k * 0.5, l = 1 / Math.sqrt(dx * dx + dy * dy + 1)
      data[i] = (dx * l * 0.5 + 0.5) * 255
      data[i + 1] = (dy * l * 0.5 + 0.5) * 255
    }
  })
  const tex = new THREE.DataArrayTexture(data, S, S, LAYERS.length)
  tex.format = THREE.RGBAFormat
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.generateMipmaps = true
  tex.anisotropy = anisotropy
  tex.needsUpdate = true
  return tex
}
