/** Weather of every cell as a small cube map, so cloud shaders can look it up in any direction without seams. */
import * as THREE from 'three'
import type { Grid } from '../../../sim/core/grid.ts'
import type { World } from '../../../sim/types.ts'
import { cellsWithin, nearestCell } from '../../../sim/core/grid.ts'
import { CLOUD_RADIUS } from './skyScatter.ts'
import { RELIEF, systemSize } from './skySystems.ts'

/** Texels per face side; about one texel per production cell. */
const SIDE = 80
const TEXELS = SIDE * SIDE * 6
const LINKS = 4
/** Seconds a change of season takes to show, and how many uploads it may use. */
const BLEND_SECONDS = 1.6, BLEND_STEPS = 12

interface Links { cell: Uint32Array; weight: Float32Array }
const linkCache = new WeakMap<Grid, Links>()

/** Which cells each texel blends, and how much of each. */
function linksOf(g: Grid): Links {
  const hit = linkCache.get(g)
  if (hit) return hit
  const cell = new Uint32Array(TEXELS * LINKS), weight = new Float32Array(TEXELS * LINKS)
  const spacing = Math.sqrt((4 * Math.PI) / g.count) * 1.5
  const near = new Float32Array(7), ids = new Int32Array(7)
  let at = 0, seed = 0
  for (let face = 0; face < 6; face++) for (let j = 0; j < SIDE; j++) for (let i = 0; i < SIDE; i++, at += LINKS) {
    const s = ((i + 0.5) / SIDE) * 2 - 1, t = ((j + 0.5) / SIDE) * 2 - 1
    let x = s, y = -t, z = 1
    if (face === 0) { x = 1; z = -s } else if (face === 1) { x = -1; z = s } else if (face === 2) { y = 1; z = t } else if (face === 3) { y = -1; z = -t } else if (face === 5) { x = -s; z = -1 }
    const l = Math.hypot(x, y, z)
    x /= l; y /= l; z /= l
    seed = nearestCell(g, x, y, z, seed)
    for (let k = 0; k < 7; k++) {
      const c = k === 6 ? seed : g.neighbors[seed * 6 + k]!
      ids[k] = c
      near[k] = c < 0 ? 0 : Math.max(0, 1 - Math.hypot(g.pos[c * 3]! - x, g.pos[c * 3 + 1]! - y, g.pos[c * 3 + 2]! - z) / spacing) ** 2
    }
    let sum = 0
    for (let k = 0; k < LINKS; k++) {
      let best = 0
      for (let m = 1; m < 7; m++) if (near[m]! > near[best]!) best = m
      cell[at + k] = Math.max(0, ids[best]!); weight[at + k] = near[best]!
      sum += near[best]!
      near[best] = 0
    }
    for (let k = 0; k < LINKS; k++) weight[at + k]! /= sum
  }
  const links = { cell, weight }
  linkCache.set(g, links)
  return links
}

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x)
/** Cloud is drawn thinner over land than its rain would give, and thinner still around inhabited places (standard deviations), so that ground and people can be read from orbit. */
const OVER_LAND = 0.35, OVER_HOMES = 1.0, HOME_RINGS = 4

/**
 * RGBA per direction: R = noise level above which cloud appears (from this season's rain and moisture), G = how much of it
 * is tall convective cloud (heat), B = haze from pollution, A = smoke around burning cells.
 */
export function createWeatherMap() {
  const faces = Array.from({ length: 6 }, () => new THREE.DataTexture(new Uint8Array(SIDE * SIDE * 4), SIDE, SIDE, THREE.RGBAFormat))
  const texture = new THREE.CubeTexture(faces as unknown as HTMLImageElement[])
  texture.format = THREE.RGBAFormat
  texture.type = THREE.UnsignedByteType
  texture.colorSpace = THREE.NoColorSpace
  texture.minFilter = texture.magFilter = THREE.LinearFilter
  texture.generateMipmaps = false
  const shown = faces.map((f) => f.image.data as Uint8Array)
  const from = new Uint8Array(TEXELS * 4), target = new Uint8Array(TEXELS * 4)
  let raw = new Float32Array(0), smooth = new Float32Array(0)
  let clock = -1, step = 0, first = true

  function paint(k: number): void {
    const n = SIDE * SIDE * 4
    for (let f = 0; f < 6; f++) {
      const out = shown[f]!, o = f * n
      for (let i = 0; i < n; i++) out[i] = from[o + i]! + (target[o + i]! - from[o + i]!) * k
    }
    texture.needsUpdate = true
  }

  return {
    texture,
    setWorld(w: World): void {
      const p = w.planet, g = p.grid, n = g.count
      if (raw.length !== n * 4) { raw = new Float32Array(n * 4); smooth = new Float32Array(n * 4) }
      // Height at which the ground, drawn with exaggerated relief, reaches the cloud deck.
      const deck = ((CLOUD_RADIUS - 1) * p.radiusKm * 1000) / RELIEF
      for (let c = 0; c < n; c++) {
        const warm = clamp01((p.temp[c]! / 100 - 8) / 18)
        const cover = 0.05 + 0.6 * (1 - Math.exp(-p.rain[c]! / 240)) + 0.12 * (p.moisture[c]! - 0.5) + (p.water[c] ? 0.03 : 0)
        const x = Math.min(0.8, Math.max(0.03, cover))
        // Level of a normal distribution that this share of the sky exceeds, in standard deviations.
        // Peaks stand above the deck, so it opens around them instead of being cut by the slope.
        raw[c * 4] = -Math.log(x / (1 - x)) / 1.7 + 3 * clamp01(((p.elevation[c]! - p.seaLevel) / deck - 0.55) / 0.4)
        raw[c * 4 + 1] = warm * (0.35 + 0.65 * Math.min(1, p.rain[c]! / 350))
        raw[c * 4 + 2] = clamp01(p.pollution[c]!)
        raw[c * 4 + 3] = 0
      }
      const homes = new Set<number>()
      for (const s of w.settlements) if (s.endedTick < 0) for (const c of cellsWithin(g, s.cell, HOME_RINGS)) homes.add(c)
      for (let c = 0; c < n; c++) if (homes.has(c)) raw[c * 4]! += OVER_HOMES; else if (p.water[c] === 0) raw[c * 4]! += OVER_LAND
      for (const h of w.hazards) {
        if (h.kind === 'wildfire') for (const c of h.cells) raw[c * 4 + 3] = Math.max(raw[c * 4 + 3]!, 0.3 + 0.5 * h.severity)
        // The deck thins around a cyclone, which draws the surrounding cloud into its own spiral.
        const size = h.kind === 'hurricane' || h.kind === 'storm' ? systemSize(w, h) : 0
        if (size === 0) continue
        const x = g.pos[h.cell * 3]!, y = g.pos[h.cell * 3 + 1]!, z = g.pos[h.cell * 3 + 2]!
        for (let c = 0; c < n; c++) {
          const d = Math.hypot(g.pos[c * 3]! - x, g.pos[c * 3 + 1]! - y, g.pos[c * 3 + 2]! - z) / size
          if (d < 1.3) raw[c * 4]! += 1.1 * (1 - clamp01((d - 0.55) / 0.75))
        }
      }
      for (let c = 0; c < n; c++) {
        let m = 0
        for (let k = 0; k < 4; k++) smooth[c * 4 + k] = 0
        for (let k = 0; k < 6; k++) {
          const q = g.neighbors[c * 6 + k]!
          if (q < 0) continue
          m++
          for (let v = 0; v < 4; v++) smooth[c * 4 + v]! += raw[q * 4 + v]!
        }
        for (let v = 0; v < 4; v++) smooth[c * 4 + v] = 0.4 * raw[c * 4 + v]! + (0.6 * smooth[c * 4 + v]!) / m
      }
      const { cell, weight } = linksOf(g)
      for (let f = 0; f < 6; f++) from.set(shown[f]!, f * SIDE * SIDE * 4)
      for (let i = 0; i < TEXELS; i++) {
        let level = 0, tall = 0, haze = 0, smoke = 0
        for (let k = i * LINKS; k < (i + 1) * LINKS; k++) {
          const o = cell[k]! * 4, q = weight[k]!
          level += smooth[o]! * q; tall += smooth[o + 1]! * q; haze += smooth[o + 2]! * q; smoke += smooth[o + 3]! * q
        }
        target[i * 4] = Math.round(clamp01(0.5 + level / 6) * 255)
        target[i * 4 + 1] = Math.round(clamp01(tall) * 255)
        target[i * 4 + 2] = Math.round(haze * 255)
        target[i * 4 + 3] = Math.round(clamp01(smoke) * 255)
      }
      if (first) { first = false; paint(1) } else { clock = 0; step = 0 }
    },
    /** Eases the sky from the last season to the new one. */
    update(dt: number): void {
      if (clock < 0) return
      clock += dt
      const now = Math.min(BLEND_STEPS, Math.floor((clock / BLEND_SECONDS) * BLEND_STEPS))
      if (now === step) return
      step = now
      const k = step / BLEND_STEPS
      paint(k * k * (3 - 2 * k))
      if (step === BLEND_STEPS) clock = -1
    },
    dispose(): void { texture.dispose() },
  }
}
