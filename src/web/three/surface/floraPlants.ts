import { Rng } from '../../../sim/core/rng.ts'
import { LAYER } from './floraAtlas.ts'
import { add, cross, lerp, mul, norm, polar, QuadMesh, tube, walk, type V3 } from './floraMesh.ts'
import { CLASS, type Variant } from './floraTrees.ts'

export const PLANT_NEAR_QUADS = 48
export const PLANT_FAR_QUADS = 10
/** Side of one crop patch in metres. */
export const CROP_PATCH = 3

type Build = (m: QuadMesh, near: boolean) => void
export interface PlantVariant extends Variant {
  /** 1 = small and buried when snow lies. */
  buried: number
  build: Build
}
const UP: V3 = [0, 1, 0]
const GOLD = 2.39996

/** Upright or leaning card standing on the ground. */
function stand(m: QuadMesh, at: V3, az: number, w: number, h: number, lean: number, layer: number, rand: number, repeat = 1, lit = 0.55): void {
  const s = polar(az, 0), f = cross(s, UP), up = norm(add(UP, f, lean)), top = mul(up, h)
  const a = add(at, s, -w / 2), b = add(at, s, w / 2), n0 = norm(add(add(UP, f, 0.35), s, -0.35)), n1 = norm(add(add(UP, f, 0.35), s, 0.35))
  m.quad([a, b, add(b, top), add(a, top)], [n0, n1, n1, n0], [repeat > 1 ? 0 : 0.01, 0.005, repeat > 1 ? repeat : 0.99, 0.985], layer, rand, [lit * 0.6, lit * 0.6, 1, 1], [0, 0, 1, 1])
}
/** Ring of outward leaning cards. */
const tuft = (layer: number, n: number, w: number, h: number, spread: number, lean: number, seed: number): Build => (m, near) => {
  const r = new Rng(seed), k = near ? n : Math.min(4, n)
  for (let i = 0; i < k; i++) {
    const a = i * GOLD + r.range(-0.3, 0.3), d = spread * Math.sqrt((i + 0.3) / k), g = near ? 1 : 1.25
    stand(m, [Math.cos(a) * d, -0.03, Math.sin(a) * d], a + Math.PI / 2 + r.range(-0.5, 0.5), w * g * r.range(0.8, 1.15), h * r.range(0.8, 1.12), lean * r.range(0.3, 1.2), layer, r.next())
  }
}
/** Arching strips: ferns, agaves, banana-like leaves. */
const rosette = (layer: number, n: number, l: number, w: number, el0: number, el1: number, droop: number, seed: number, taper = 0): Build => (m, near) => {
  const r = new Rng(seed), k = near ? n : Math.min(PLANT_FAR_QUADS, n), segs = near ? Math.max(1, Math.floor(PLANT_NEAR_QUADS / n)) : 1
  for (let i = 0; i < k; i++) {
    const t = i / k, az = i * GOLD, sw = polar(az + Math.PI / 2, 0), L = l * r.range(0.8, 1.12), rand = r.next()
    let e = lerp(el0, el1, t), p: V3 = [Math.cos(az) * 0.03, 0, Math.sin(az) * 0.03]
    for (let s = 0; s < segs; s++) {
      const d = polar(az, e - (near ? 0 : droop * 0.4)), q = add(p, d, L / segs), n0 = norm(add(cross(sw, d), UP, 0.5)), f0 = s / segs, f1 = (s + 1) / segs, W = w * (near ? 1 : 1.3) / 2, W0 = W * (1 - taper * f0 * f0), W1 = W * (1 - taper * f1 * f1)
      m.quad([add(p, sw, -W0), add(p, sw, W0), add(q, sw, W1), add(q, sw, -W1)], [n0, n0, n0, n0], [0.01, 0.01 + f0 * 0.97, 0.99, 0.01 + f1 * 0.97], layer, rand, [lerp(0.45, 1, f0), lerp(0.45, 1, f0), lerp(0.45, 1, f1), lerp(0.45, 1, f1)], [f0 * 0.7, f0 * 0.7, f1 * 0.7, f1 * 0.7])
      p = q; e -= droop / segs
    }
  }
}
/** A square of planted rows. Neighbouring patches join into a field. */
const crop = (layer: number, rows: number, w: number, h: number, seed: number): Build => (m, near) => {
  const r = new Rng(seed), S = CROP_PATCH
  if (near) {
    const per = Math.floor(PLANT_NEAR_QUADS / rows / 1.34)
    for (let i = 0; i < rows; i++) for (let k = 0; k < per; k++) {
      const x = ((k + 0.5) / per - 0.5) * S, z = ((i + 0.5) / rows - 0.5) * S
      stand(m, [x + r.range(-0.08, 0.08), -0.02, z + r.range(-0.05, 0.05)], r.range(-0.22, 0.22), w * 1.12, h * r.range(0.9, 1.08), r.range(-0.12, 0.12), layer, r.next(), 1, 0.4)
    }
    for (let i = 0; m.quads < m.budget; i++) stand(m, [r.range(-S / 2, S / 2), -0.02, (((i % rows) + 0.5) / rows - 0.5) * S + r.range(-0.06, 0.06)], r.range(-0.75, 0.75), w * 0.8, h * r.range(0.85, 1), r.range(-0.1, 0.1), layer, r.next(), 1, 0.4)
  } else {
    for (let i = 0; i < 5; i++) stand(m, [0, -0.02, ((i + 0.5) / 5 - 0.5) * S], 0, S, h, 0.1, layer, r.next(), Math.max(1, Math.round(S / w)), 0.45)
    for (let i = 0; i < 4; i++) stand(m, [((i + 0.5) / 4 - 0.5) * S, -0.02, 0], Math.PI / 2, S, h * 0.96, -0.1, layer, r.next(), Math.max(1, Math.round(S / w)), 0.45)
  }
}
const stump: Build = (m, near) => {
  const r = new Rng(41), h = 0.42, R = 0.3, sides = near ? 10 : 6
  tube(m, { p: [[0, -0.12, 0], [0, 0.1, 0], [0.01, h, 0.01]], r: [R * 1.45, R * 1.08, R] }, sides, LAYER.BARK, 2, { ao0: 0.45, ao1: 0.95, sway0: 0, sway1: 0 })
  const c: V3 = [0.01, h, 0.01]
  m.quad([add(c, [-R, 0, -R]), add(c, [R, 0, -R]), add(c, [R, 0.03, R]), add(c, [-R, 0.03, R])], [UP, UP, UP, UP], [0.14, 0.14, 0.86, 0.86], LAYER.RINGS, 0, [1, 1, 1, 1], [0, 0, 0, 0])
  if (near) for (let i = 0; i < 6; i++) stand(m, [Math.cos(i) * R * 1.4, 0, Math.sin(i) * R * 1.4], i + 1.5, 0.5, r.range(0.25, 0.4), 0.2, LAYER.GRASS, r.next())
}
const log: Build = (m, near) => {
  const r = new Rng(42), p = walk(r, [-1.9, 0.12, 0], [1, 0.02, 0.06], 3.8, 4, 0, 0.05, 0.21, 0.13)
  tube(m, near ? p : { p: [p.p[0]!, p.p[4]!], r: [p.r[0]!, p.r[4]!] }, near ? 7 : 5, LAYER.BARK, 2, { ao0: 0.7, ao1: 0.8, sway0: 0, sway1: 0 })
  if (near) {
    tube(m, { p: [[0.3, 0.2, 0], [0.55, 0.62, 0.22]], r: [0.06, 0.03] }, 4, LAYER.BARK, 1, { ao0: 0.7, ao1: 1, sway0: 0, sway1: 0 })
    const e = p.p[0]!, R = 0.2
    m.quad([add(e, [0, -R, -R]), add(e, [0, -R, R]), add(e, [0, R, R]), add(e, [0, R, -R])], [[-1, 0.2, 0], [-1, 0.2, 0], [-1, 0.2, 0], [-1, 0.2, 0]], [0.16, 0.16, 0.84, 0.84], LAYER.RINGS, 0, [0.8, 0.8, 0.9, 0.9], [0, 0, 0, 0])
  }
}
const litter: Build = (m, near) => {
  const r = new Rng(43)
  for (let i = 0; i < (near ? 14 : 8); i++) {
    const a = i * GOLD, d = 2.6 * Math.sqrt(i / 14), y = 0.035 + i * 0.003, w = r.range(0.85, 1.35) * (near ? 1 : 1.3), q = r.range(0, 3), s = polar(q, 0), t = polar(q + Math.PI / 2, 0), c: V3 = [Math.cos(a) * d, y, Math.sin(a) * d]
    m.quad([add(add(c, s, -w), t, -w), add(add(c, s, w), t, -w), add(add(c, s, w), t, w), add(add(c, s, -w), t, w)], [UP, UP, UP, UP], [0.01, 0.01, 0.99, 0.99], LAYER.LITTER, r.next(), [0.9, 0.9, 0.9, 0.9], [0, 0, 0, 0])
  }
}
/** Single leaves in the air; the shader moves each along its own falling path, timed by its random number. */
const falling: Build = (m, near) => {
  const r = new Rng(44)
  for (let i = 0; i < (near ? 26 : 0); i++) {
    const c: V3 = [r.range(-4.5, 4.5), 0, r.range(-4.5, 4.5)], a = norm([r.range(-1, 1), r.range(-1, 1), r.range(-1, 1)]), b = norm(cross(a, [0.3, 1, 0.2])), k = 0.055, u = 0.5 + 0.02 * (i % 5)
    m.quad([add(add(c, a, -k), b, -k), add(add(c, a, k), b, -k), add(add(c, a, k), b, k), add(add(c, a, -k), b, k)], [UP, UP, UP, UP], [u - 0.03, 0.47, u + 0.03, 0.53], LAYER.LITTER, r.next(), [1, 1, 1, 1], [0, 0, 0, 0])
  }
}

const p = (name: string, cls: number, tint: Variant['tint'], bark: number, height: number, radius: number, flex: number, dry: number, buried: number, build: Build, lod = 1): PlantVariant =>
  ({ name, cls, tint, bark, height, radius, lod, twig: -1, flex, dry, buried, build })
const { HERB, BLOOM, EVERGREEN, CROP, DECIDUOUS, FALL } = CLASS
const STEM: Variant['tint'] = [0x4d6a2c, 0x87993f, 0x7d7a3c, 0xa39550]
export const PLANTS: PlantVariant[] = [
  p('fern', HERB, [0x405c2a, 0x67803a, 0x705a34, 0x927245], 0x5a4a30, 0.7, 0.9, 0.6, 0.4, 1, rosette(LAYER.FERN, 14, 0.95, 0.42, 0.5, 1.35, 1.25, 31)),
  p('reeds', HERB, [0x5d7134, 0x93984e, 0xa88f56, 0xc5ae74], 0x5a3a22, 2.1, 0.7, 0.8, 0.1, 0, tuft(LAYER.REED, 16, 1.1, 2.1, 0.75, 0.12, 32), 2),
  p('flowers white', BLOOM, STEM, 0xf2efe6, 0.45, 0.5, 0.8, 0.3, 1, tuft(LAYER.FLOWER, 9, 0.5, 0.46, 0.5, 0.25, 33)),
  p('flowers yellow', BLOOM, STEM, 0xe2b21f, 0.4, 0.5, 0.8, 0.3, 1, tuft(LAYER.FLOWER, 9, 0.46, 0.4, 0.55, 0.25, 34)),
  p('flowers violet', BLOOM, STEM, 0x7668b0, 0.5, 0.45, 0.8, 0.3, 1, tuft(LAYER.FLOWER, 9, 0.48, 0.5, 0.45, 0.2, 35)),
  p('flowers red', BLOOM, STEM, 0xb8301c, 0.45, 0.5, 0.8, 0.3, 1, tuft(LAYER.FLOWER, 8, 0.48, 0.46, 0.5, 0.25, 36)),
  p('tussock', HERB, [0x68793a, 0x9a9a52, 0xa8935a, 0xc4ad74], 0x6a5a40, 0.85, 0.6, 1, 1, 1, tuft(LAYER.GRASS, 12, 0.85, 0.85, 0.3, 0.38, 37), 1.4),
  p('heath', EVERGREEN, [0x4f5a34, 0x7c7a4c, 0x6d5c3c, 0x8f7a55], 0x6b5847, 0.45, 0.6, 0.4, 0.6, 1, rosette(LAYER.SCRUB, 24, 0.55, 0.5, 0.2, 1.4, 0.3, 38)),
  p('agave', EVERGREEN, [0x6c8066, 0x93a184, 0x7b7f5c, 0x9a9a72], 0x6b5a47, 0.6, 0.7, 0.05, 0.2, 0, rosette(LAYER.CACTUS, 24, 0.75, 0.11, 0.15, 1.35, -0.25, 39, 0.94)),
  p('broadleaf herb', EVERGREEN, [0x354f2b, 0x627a3c, 0x5f6c30, 0x838a45], 0x5f523f, 1.3, 1.1, 0.5, 0.2, 0, rosette(LAYER.JUNGLE, 16, 1.5, 0.95, 0.5, 1.35, 0.9, 40), 1.4),
  p('stump', EVERGREEN, STEM, 0x9a7a52, 0.5, 0.5, 0, 0.4, 0, stump, 1.2),
  p('log', EVERGREEN, STEM, 0x74665a, 0.5, 2, 0, 0, 0, log, 1.2),
  p('leaf litter', DECIDUOUS, [0x7a5a2c, 0x96713a, 0x8a4f1e, 0xb98230], 0x6b5a47, 0.1, 3, 0, 0, 1, litter, 0.8),
  p('falling leaves', FALL, [0xa06a24, 0xc48b2c, 0xa8521c, 0xd09a30], 0x6b5a47, 1, 5, 0, 0, 0, falling, 0.4),
  p('grain', CROP, [0x4a5f30, 0x6d7d40, 0xa2844a, 0xc2a86c], 0x8a7446, 1.05, 2, 0.9, 0.6, 0, crop(LAYER.WHEAT, 6, 0.55, 1.05, 45), 7),
  p('maize', CROP, [0x40592c, 0x667a3a, 0x9c8449, 0xbca66c], 0x8a7446, 2.1, 2, 0.6, 0.6, 0, crop(LAYER.MAIZE, 4, 0.95, 2.1, 46), 7),
  p('vegetables', CROP, [0x435b30, 0x6b7c44, 0x747f3e, 0x90904c], 0x8a7446, 0.5, 2, 0.3, 0.6, 0, crop(LAYER.VEG, 5, 0.65, 0.5, 47), 6),
  p('flax', CROP, [0x4e6638, 0x74874b, 0xa08e52, 0xbfac72], 0x6f83b8, 0.75, 2, 1, 0.6, 0, crop(LAYER.GRASS, 6, 0.6, 0.75, 48), 7),
]
export const PLANT = { FERN: 0, REEDS: 1, WHITE: 2, YELLOW: 3, VIOLET: 4, RED: 5, TUSSOCK: 6, HEATH: 7, AGAVE: 8, HERB: 9, STUMP: 10, LOG: 11, LITTER: 12, FALLING: 13, GRAIN: 14, MAIZE: 15, VEG: 16, FLAX: 17 } as const
export const CROPS = [PLANT.GRAIN, PLANT.MAIZE, PLANT.VEG, PLANT.FLAX] as const

export function buildPlant(i: number): { near: QuadMesh; mid: QuadMesh } {
  const near = new QuadMesh(PLANT_NEAR_QUADS), mid = new QuadMesh(PLANT_FAR_QUADS)
  PLANTS[i]!.build(near, true); PLANTS[i]!.build(mid, false)
  return { near, mid }
}
