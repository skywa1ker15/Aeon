import { BIOMES, WATER_NONE, type Biome } from '../../../sim/constants.ts'
import { eachNeighbor } from '../../../sim/core/grid.ts'
import { hashInts, Rng } from '../../../sim/core/rng.ts'
import type { World } from '../../../sim/types.ts'
import { CELL_SPACING } from '../types.ts'
import { clamp, mix, smooth } from './terrainNoise.ts'

/** The stage reaches this far from the origin in each direction, metres. */
export const SPAN = 20480
export const MACRO_STEP = 320
export const MACRO_N = (SPAN * 2) / MACRO_STEP + 1
/** Real metres to scene metres, vertically. Horizontal distances shrink four to five times, so relief stays believable. */
export const V_SCALE = 0.42
/** Kernel radius of one planet cell. */
const REACH = CELL_SPACING * 1.35

export interface NearCell { cell: number; x: number; z: number }

/** Planet cells around `cell` on the tangent plane (azimuthal equidistant, +X east, +Z south). */
export function projectCells(world: World, cell: number): NearCell[] {
  const g = world.planet.grid, p = g.pos
  const ux = p[cell * 3]!, uy = p[cell * 3 + 1]!, uz = p[cell * 3 + 2]!
  // East is the way the planet turns, so the ground is not a mirror image of the globe.
  const flat = Math.hypot(ux, uz)
  const ex = flat > 1e-6 ? uz / flat : 1, ez = flat > 1e-6 ? -ux / flat : 0
  // South = east x up.
  const sx = -ez * uy, sy = ez * ux - ex * uz, sz = ex * uy
  const metres = CELL_SPACING / Math.sqrt((4 * Math.PI) / g.count * (2 / Math.sqrt(3)))
  const limit = SPAN * 1.42 + REACH
  const out: NearCell[] = [{ cell, x: 0, z: 0 }]
  const seen = new Set([cell])
  for (let i = 0; i < out.length; i++) {
    eachNeighbor(g, out[i]!.cell, (n) => {
      if (seen.has(n)) return
      seen.add(n)
      const nx = p[n * 3]!, ny = p[n * 3 + 1]!, nz = p[n * 3 + 2]!
      const e = nx * ex + nz * ez, s = nx * sx + ny * sy + nz * sz, up = nx * ux + ny * uy + nz * uz
      const across = Math.hypot(e, s), d = Math.atan2(across, up) * metres
      if (d < limit && across > 1e-9) out.push({ cell: n, x: (e / across) * d, z: (s / across) * d })
    })
  }
  return out
}

/** Hills, metres of relief, by biome. */
const HILLS: Partial<Record<Biome, number>> = {
  ice: 9, tundra: 14, boreal_forest: 26, temperate_forest: 30, temperate_rainforest: 40, grassland: 17, shrubland: 26, savanna: 11, tropical_forest: 30, desert: 10, wetland: 1.6, alpine: 45,
}
const ALPINE = BIOMES.indexOf('alpine'), DESERT = BIOMES.indexOf('desert')

/** Geography on a coarse grid. Heights are scene metres with 0 at the origin's ground. */
export interface Geography {
  base: Float32Array
  /** +1 deep inland .. -1 open water; the shore is where it crosses 0. */
  land: Float32Array
  /** Level of the nearest standing water. */
  water: Float32Array
  ridge: Float32Array
  hill: Float32Array
  dune: Float32Array
  seaY: number
  /** Raw scene height of the origin, subtracted everywhere. */
  datum: number
  /** Centre of the bay that brings the shore near the origin of a coastal cell. */
  bay: { x: number; z: number; r: number } | null
  /** Blend from the flat ground at the origin to the real relief, for a distance from the origin. */
  calm(r: number): number
}

/** Real-metre surface of each lake, by member cell. */
function lakeLevels(world: World, cells: NearCell[]): Map<number, number> {
  const p = world.planet, out = new Map<number, number>()
  for (const { cell } of cells) {
    if (p.water[cell] !== 3 || out.has(cell)) continue
    const lake = [cell], seen = new Set(lake)
    let rim = Infinity, bed = -Infinity
    for (let i = 0; i < lake.length && i < 800; i++) {
      bed = Math.max(bed, p.elevation[lake[i]!]!)
      eachNeighbor(p.grid, lake[i]!, (n) => {
        if (p.water[n] === 3) { if (!seen.has(n)) { seen.add(n); lake.push(n) } } else if (p.water[n] === WATER_NONE) rim = Math.min(rim, p.elevation[n]!)
      })
    }
    const level = rim === Infinity ? bed : rim - 8
    for (const c of lake) out.set(c, level)
  }
  return out
}

export function buildGeography(world: World, cells: NearCell[]): Geography {
  const p = world.planet, n = MACRO_N * MACRO_N, home = cells[0]!.cell
  const lakes = lakeLevels(world, cells)
  const levelOf = (c: number): number => (p.water[c] === 3 ? lakes.get(c)! : p.seaLevel) * V_SCALE
  const land = new Float32Array(n), base = new Float32Array(n), water = new Float32Array(n), ridge = new Float32Array(n), hill = new Float32Array(n), dune = new Float32Array(n)
  const wl = new Float32Array(n), ww = new Float32Array(n)
  let homeRaw = 0, homeWater = -Infinity
  let bx = 0, bz = 0, wet = 0
  const near = new Map(cells.map((c) => [c.cell, c]))

  for (const { cell, x, z } of cells) {
    const dry = p.water[cell] === WATER_NONE
    let y: number, rug = 0, hills = 0, dunes = 0
    if (dry) {
      let relief = 0, floor = -Infinity
      eachNeighbor(p.grid, cell, (m) => {
        if (p.water[m] !== WATER_NONE) {
          floor = Math.max(floor, levelOf(m) + 5)
          relief = Math.max(relief, (p.elevation[cell]! - levelOf(m) / V_SCALE) * 0.6)
          if (cell === home) {
            const w = near.get(m)!
            homeWater = Math.max(homeWater, levelOf(m)); bx += w.x; bz += w.z; wet++
          }
        } else relief = Math.max(relief, Math.abs(p.elevation[m]! - p.elevation[cell]!))
      })
      y = Math.max(p.elevation[cell]! * V_SCALE, floor)
      const alpine = p.biome[cell] === ALPINE ? 1 : 0, high = clamp((p.elevation[cell]! - 1400) / 2600, 0, 1)
      rug = clamp((relief - 170) / 1500, 0, 1.15) + alpine * 0.18 + high * 0.2
      hills = (HILLS[BIOMES[p.biome[cell]!]!] ?? 20) * (0.75 + clamp(relief / 500, 0, 1.4))
      dunes = p.biome[cell] === DESERT ? 21 * clamp(1 - rug * 2.2, 0, 1) : 0
    } else y = levelOf(cell)
    if (cell === home) homeRaw = y
    const i0 = Math.max(0, Math.ceil((x - REACH + SPAN) / MACRO_STEP)), i1 = Math.min(MACRO_N - 1, Math.floor((x + REACH + SPAN) / MACRO_STEP))
    const j0 = Math.max(0, Math.ceil((z - REACH + SPAN) / MACRO_STEP)), j1 = Math.min(MACRO_N - 1, Math.floor((z + REACH + SPAN) / MACRO_STEP))
    for (let j = j0; j <= j1; j++) {
      const dz = j * MACRO_STEP - SPAN - z
      for (let i = i0; i <= i1; i++) {
        const dx = i * MACRO_STEP - SPAN - x, q = 1 - (dx * dx + dz * dz) / (REACH * REACH)
        if (q <= 0) continue
        const w = q * q * q, k = j * MACRO_N + i
        ww[k]! += w
        if (dry) { land[k]! += w; base[k]! += w * y; ridge[k]! += w * rug * 600; hill[k]! += w * hills; dune[k]! += w * dunes } else { wl[k]! += w; water[k]! += w * y }
      }
    }
  }

  // A cell of twenty kilometres meets the sea somewhere; people settle where it does. Pull the shore of a coastal cell to within a walk.
  const rng = new Rng(hashInts(world.meta.seedHash, home, 11))
  let bay: Geography['bay'] = null
  if (p.water[home] === WATER_NONE && wet > 0) {
    const l = Math.hypot(bx, bz), a = l > CELL_SPACING * 0.4 ? Math.atan2(bz, bx) : rng.range(0, Math.PI * 2), r = rng.range(1050, 1300)
    const d = r + rng.range(330, 460)
    bay = { x: Math.cos(a) * d, z: Math.sin(a) * d, r }
    homeRaw = Math.min(homeRaw, homeWater + rng.range(9, 17))
  }
  const datum = homeRaw
  const calm = (r: number): number => smooth(190, 2300, r)
  for (let j = 0, k = 0; j < MACRO_N; j++) {
    const z = j * MACRO_STEP - SPAN
    for (let i = 0; i < MACRO_N; i++, k++) {
      const x = i * MACRO_STEP - SPAN, l = land[k]!, w = ww[k]! || 1
      water[k] = wl[k]! > 0 ? water[k]! / wl[k]! - datum : -1e4
      base[k] = l > 0 ? base[k]! / l - datum : water[k]! + 5
      ridge[k] = l > 0 ? ridge[k]! / l : 0
      hill[k] = l > 0 ? hill[k]! / l : 0
      dune[k] = l > 0 ? dune[k]! / l : 0
      let s = ww[k]! > 0 ? (2 * l) / w - 1 : 1
      if (bay) {
        const shore = (Math.hypot(x - bay.x, z - bay.z) - bay.r) / 1750, h = clamp(0.5 + (0.5 * (shore - s)) / 0.3, 0, 1)
        s = mix(shore, s, h) - 0.3 * h * (1 - h)
      }
      land[k] = s
    }
  }
  return { base, land, water, ridge, hill, dune, seaY: p.seaLevel * V_SCALE - datum, datum, bay, calm }
}

// ───────── living values, refreshed whenever the world moves on
export const ECO = { vegetation: 0, forest: 1, moisture: 2, snow: 3, farmed: 4, temp: 5, desert: 6, wetland: 7, mean: 8, swing: 9, ground: 10, bare: 11 } as const
export const ECO_N = 12
const WETLAND = BIOMES.indexOf('wetland'), ICE = BIOMES.indexOf('ice')

/** Blended cell values, ECO_N floats per macro node. Water cells count only for temperature. */
export function buildEcology(world: World, cells: NearCell[], datum: number, out: Float32Array = new Float32Array(MACRO_N * MACRO_N * ECO_N)): Float32Array {
  const p = world.planet, n = MACRO_N * MACRO_N
  out.fill(0)
  const wl = new Float32Array(n), wa = new Float32Array(n)
  for (const { cell, x, z } of cells) {
    const dry = p.water[cell] === WATER_NONE, b = p.biome[cell]
    const t = p.temp[cell]! / 100, mean = p.tempMean[cell]! / 100, swing = p.tempSwing[cell]! / 100
    const veg = p.vegetation[cell]!, forest = p.forest[cell]!, moist = p.moisture[cell]!, snow = p.snow[cell]! / 255, farmed = p.farmed[cell]!
    const desert = b === DESERT ? 1 : 0, bog = b === WETLAND ? 1 : 0, ice = b === ICE ? 1 : 0, ground = p.elevation[cell]! * V_SCALE - datum
    const i0 = Math.max(0, Math.ceil((x - REACH + SPAN) / MACRO_STEP)), i1 = Math.min(MACRO_N - 1, Math.floor((x + REACH + SPAN) / MACRO_STEP))
    const j0 = Math.max(0, Math.ceil((z - REACH + SPAN) / MACRO_STEP)), j1 = Math.min(MACRO_N - 1, Math.floor((z + REACH + SPAN) / MACRO_STEP))
    for (let j = j0; j <= j1; j++) {
      const dz = j * MACRO_STEP - SPAN - z
      for (let i = i0; i <= i1; i++) {
        const dx = i * MACRO_STEP - SPAN - x, q = 1 - (dx * dx + dz * dz) / (REACH * REACH)
        if (q <= 0) continue
        const w = q * q * q, k = j * MACRO_N + i, o = k * ECO_N
        wa[k]! += w
        out[o + 5]! += w * t; out[o + 8]! += w * mean; out[o + 9]! += w * swing
        if (!dry) continue
        wl[k]! += w
        out[o]! += w * veg; out[o + 1]! += w * forest; out[o + 2]! += w * moist; out[o + 3]! += w * Math.max(snow, ice)
        out[o + 4]! += w * farmed; out[o + 6]! += w * desert; out[o + 7]! += w * bog; out[o + 10]! += w * ground; out[o + 11]! += w * (1 - p.soil[cell]!)
      }
    }
  }
  for (let k = 0; k < n; k++) {
    const a = wa[k]! || 1, l = wl[k]! || 1, o = k * ECO_N
    for (let c = 0; c < ECO_N; c++) out[o + c]! /= c === 5 || c === 8 || c === 9 ? a : l
  }
  return out
}

/** Changes only when the shape of the land around the cell does, so living values can move without a rebuild. */
export function geographyKey(world: World, cells: NearCell[]): number {
  const p = world.planet
  let h = hashInts(world.meta.seedHash, p.grid.level, Math.round(p.seaLevel))
  for (const { cell } of cells) h = hashInts(h, cell, Math.round(p.elevation[cell]! / 8), p.water[cell]!, p.biome[cell]!, p.downstream[cell]!, p.river[cell]! > 0.5 ? Math.round(Math.log2(p.river[cell]!) * 2) + 9 : 0)
  return h
}

/** Bilinear read of one macro channel at a point. */
export function macroAt(src: Float32Array, x: number, z: number, stride = 1, offset = 0): number {
  const fx = clamp((x + SPAN) / MACRO_STEP, 0, MACRO_N - 1.001), fz = clamp((z + SPAN) / MACRO_STEP, 0, MACRO_N - 1.001)
  const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, a = (j * MACRO_N + i) * stride + offset, b = a + MACRO_N * stride
  const s = src[a]! + (src[a + stride]! - src[a]!) * u
  return s + (src[b]! + (src[b + stride]! - src[b]!) * u - s) * v
}
