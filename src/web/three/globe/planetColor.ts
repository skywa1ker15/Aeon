/** Ground colours as a satellite sees them, and the climate overlay scales. Everything returned is linear light. */
import * as THREE from 'three'
import { BIOMES, ROCKS, type Biome } from '../../../sim/constants.ts'
import { MAX_NEIGHBORS } from '../../../sim/core/grid.ts'
import type { Planet } from '../../../sim/types.ts'
import type { Overlays } from '../../state/store.ts'

export type ClimateMode = Exclude<Overlays['climate'], 'none'>
type Rgb = readonly [number, number, number]
const scratch = new THREE.Color()
const linear = (hex: number): Rgb => { scratch.setHex(hex); return [scratch.r, scratch.g, scratch.b] }
const clamp01 = (v: number): number => Math.max(0, Math.min(1, v))
const step = (a: number, b: number, v: number): number => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t) }

// ───────── natural colour
const ROCK: Record<(typeof ROCKS)[number], Rgb> = {
  sedimentary: linear(0xb58e66), igneous: linear(0x94867a), metamorphic: linear(0x887f76), volcanic: linear(0x57504b), limestone: linear(0xc4b89c), oceanic: linear(0x6d6862),
}
const SAND = linear(0xd0b088), SOIL = linear(0x65503a), DRY_GRASS = linear(0x9b8b61), LUSH_GRASS = linear(0x5a6a3a), COLD_GRASS = linear(0x716a50), RAIN_GRASS = linear(0x47662c)
const ICE = linear(0xe4eaee), MARSH = linear(0x46523a)
const rockOf = ROCKS.map((r) => ROCK[r])
const B = Object.fromEntries(BIOMES.map((b, i) => [b, i])) as Record<Biome, number>

const out: [number, number, number] = [0, 0, 0]
const toward = (c: Rgb, t: number): void => { for (let k = 0; k < 3; k++) out[k]! += (c[k]! - out[k]!) * t }
/** Open ground of a cell without trees, crops or snow. Returned array is reused. */
function openGround(p: Planet, c: number): Rgb {
  const biome = p.biome[c]!, wet = clamp01(p.moisture[c]!), green = clamp01(p.vegetation[c]!), mean = p.tempMean[c]! / 100
  const rock = rockOf[p.rock[c]!] ?? rockOf[0]!
  out[0] = rock[0]; out[1] = rock[1]; out[2] = rock[2]
  if (biome === B.desert) toward(SAND, 0.62)
  toward(SOIL, (biome === B.desert ? 0.15 : 0.35 + 0.4 * clamp01(p.soil[c]!)) * step(0.05, 0.6, wet))
  const cover = step(0.03, 0.62, green)
  const lush = step(0.18, 0.62, wet) * (0.45 + 0.55 * green)
  for (let k = 0; k < 3; k++) {
    let g = DRY_GRASS[k]! + (LUSH_GRASS[k]! - DRY_GRASS[k]!) * lush
    g += (RAIN_GRASS[k]! - g) * step(20, 26, mean) * step(0.5, 0.8, wet)
    g += (COLD_GRASS[k]! - g) * step(4, -6, mean)
    out[k]! += (g - out[k]!) * cover
  }
  if (biome === B.wetland) toward(MARSH, 0.6)
  else if (biome === B.ice) toward(ICE, 0.9)
  else if (biome === B.alpine) toward(rock, 0.45)
  return out
}

/** Water cells near the shore, each with the land around it: they borrow its colours so coasts do not darken. */
export function shoreCells(p: Planet): Int32Array[] {
  const g = p.grid, rings: Int32Array[] = []
  const known = Uint8Array.from(p.water, (w) => (w === 0 ? 1 : 0))
  for (let ring = 0; ring < 2; ring++) {
    const found: number[] = []
    for (let c = 0; c < g.count; c++) {
      if (known[c]) continue
      for (let k = 0; k < MAX_NEIGHBORS; k++) { const n = g.neighbors[c * MAX_NEIGHBORS + k]!; if (n >= 0 && known[n]) { found.push(c); break } }
    }
    rings.push(Int32Array.from(found))
    for (const c of found) known[c] = 1
  }
  return rings
}
function borrow(p: Planet, shore: Int32Array[], data: Float32Array, channels: readonly number[]): void {
  const g = p.grid, ready = Uint8Array.from(p.water, (w) => (w === 0 ? 1 : 0))
  for (const ring of shore) {
    for (const c of ring) {
      let n = 0
      for (const k of channels) data[c * 4 + k] = 0
      for (let i = 0; i < MAX_NEIGHBORS; i++) {
        const m = g.neighbors[c * MAX_NEIGHBORS + i]!
        if (m < 0 || !ready[m]) continue
        n++
        for (const k of channels) data[c * 4 + k]! += data[m * 4 + k]!
      }
      for (const k of channels) data[c * 4 + k]! /= n
    }
    for (const c of ring) ready[c] = 1
  }
}

/** ground = open ground colour and snow cover; life = forest, farmland, temperature in C, pollution. */
export function writeCells(p: Planet, shore: Int32Array[], ground: Float32Array, life: Float32Array): void {
  for (let c = 0, o = 0; c < p.grid.count; c++, o += 4) {
    life[o + 2] = p.temp[c]! / 100
    life[o + 3] = p.pollution[c]!
    if (p.water[c] !== 0) { ground.fill(0, o, o + 4); life[o] = life[o + 1] = 0; continue }
    const a = openGround(p, c)
    ground[o] = a[0]; ground[o + 1] = a[1]; ground[o + 2] = a[2]
    ground[o + 3] = Math.max(p.snow[c]! / 255, p.biome[c] === B.ice ? 0.95 : 0)
    life[o] = p.forest[c]!
    life[o + 1] = p.farmed[c]!
  }
  borrow(p, shore, ground, [0, 1, 2, 3])
  borrow(p, shore, life, [0, 1])
}

// ───────── climate overlays
/** Scales of the ranked overlays: evenly spaced colours between min and max, mixed in OKLab so equal steps look equal. */
export const CLIMATE_SCALES: Record<Exclude<ClimateMode, 'biome'>, { unit: string; min: number; max: number; colors: readonly number[] }> = {
  temperature: { unit: '°C', min: -32, max: 42, colors: [0x2d2f63, 0x3f64a0, 0x74a7c2, 0xc9d8cf, 0xe6d59a, 0xd9994f, 0xb3482f, 0x6d1d22] },
  rain: { unit: 'mm this season', min: 0, max: 800, colors: [0xe9ddbf, 0xc3cfa4, 0x86b79c, 0x4595a0, 0x2a6794, 0x24386f] },
  vegetation: { unit: 'share of the ground', min: 0, max: 1, colors: [0xe6d8b4, 0xc6c483, 0x8fab5b, 0x4f8644, 0x215a35, 0x0f3527] },
}
export const BIOME_COLORS: Record<Biome, number> = {
  ocean: 0x1f3f5c, shallow_sea: 0x3a6d86, lake: 0x4a86a0, ice: 0xe2e9ec, tundra: 0xa9a68e, boreal_forest: 0x3f6656, temperate_forest: 0x5c8a4c, temperate_rainforest: 0x2f6f58,
  grassland: 0xb5b865, shrubland: 0xb99a63, savanna: 0xd3a94e, tropical_forest: 0x1f6b36, desert: 0xe3c791, wetland: 0x5b8f8a, alpine: 0x8d8791,
}
type Lab = [number, number, number]
function toLab(hex: number): Lab {
  const [r, g, b] = linear(hex)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s]
}
function fromLab([L, a, b]: Lab): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [clamp01(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s), clamp01(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s), clamp01(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)]
}
const STEPS = 128
const tables = new Map<string, Rgb[]>()
function table(mode: Exclude<ClimateMode, 'biome'>): Rgb[] {
  let t = tables.get(mode)
  if (!t) {
    const labs = CLIMATE_SCALES[mode].colors.map(toLab)
    t = Array.from({ length: STEPS + 1 }, (_, i) => {
      const x = (i / STEPS) * (labs.length - 1), k = Math.min(labs.length - 2, Math.floor(x)), u = x - k
      return fromLab(labs[k]!.map((v, j) => v + (labs[k + 1]![j]! - v) * u) as Lab)
    })
    tables.set(mode, t)
  }
  return t
}
const biomeColors = BIOMES.map((b) => linear(BIOME_COLORS[b]))

/** Overlay colour per cell, alpha 1 where the overlay applies. Biomes and plants are land matters; warmth and rain cover the sea too. */
export function writeTint(p: Planet, mode: ClimateMode, shore: Int32Array[], data: Float32Array): void {
  const landOnly = mode === 'biome' || mode === 'vegetation'
  for (let c = 0, o = 0; c < p.grid.count; c++, o += 4) {
    if (landOnly && p.water[c] !== 0) { data.fill(0, o, o + 4); continue }
    let rgb: Rgb
    if (mode === 'biome') rgb = biomeColors[p.biome[c]!]!
    else {
      const v = mode === 'temperature' ? p.temp[c]! / 100 : mode === 'rain' ? p.rain[c]! : p.vegetation[c]!
      const { min, max } = CLIMATE_SCALES[mode], t = clamp01((v - min) / (max - min))
      // Rain is spread over the scale by its square root, so dry lands can still be told apart.
      rgb = table(mode)[Math.round((mode === 'rain' ? Math.sqrt(t) : t) * STEPS)]!
    }
    data[o] = rgb[0]; data[o + 1] = rgb[1]; data[o + 2] = rgb[2]; data[o + 3] = 1
  }
  if (landOnly) borrow(p, shore, data, [0, 1, 2, 3])
}
