/** Biomes from warmth and water, and the soil, moisture and plant cover a cell starts with. */
import { ROCKS, WATER_LAKE, WATER_NONE } from '../../constants.ts'
import { clamp, clamp01, exp, pow, smoothstep } from '../../core/dmath.ts'
import { eachNeighbor } from '../../core/grid.ts'
import type { Planet } from '../../types.ts'
import { BIOME, isSea, meanC, potentialEvaporation, wetness } from './shared.ts'

/** Sea floor shallower than this belongs to the shelf, metres. */
const SHELF_DEPTH = 200

/** Biome code a cell has under its climate normals, optionally with a global warming or cooling in C. */
export function biomeAt(p: Planet, c: number, anomaly = 0): number {
  const mean = meanC(p, c) + anomaly, swing = p.tempSwing[c]! / 100
  const warmest = mean + swing, coldest = mean - swing
  if (isSea(p.water[c]!)) return warmest < -1.5 ? BIOME.ice : p.seaLevel - p.elevation[c]! < SHELF_DEPTH ? BIOME.shallow_sea : BIOME.ocean
  if (p.water[c] === WATER_LAKE) return BIOME.lake
  const height = p.elevation[c]! - p.seaLevel
  const rain = p.precip[c]!, wet = rain / potentialEvaporation(mean)
  if (warmest < 1.5) return BIOME.ice
  if (warmest < 10) return height > 1300 ? BIOME.alpine : BIOME.tundra
  if (wet < 0.17) return BIOME.desert
  if (isMarsh(p, c, wet)) return BIOME.wetland
  if (mean > 18.5 && coldest > 9) {
    if (wet < 0.28) return BIOME.shrubland
    return wet < 0.72 ? BIOME.savanna : BIOME.tropical_forest
  }
  if (mean < 3.5 || coldest < -14) return wet < 0.42 ? BIOME.grassland : BIOME.boreal_forest
  if (wet > 1.9 && rain > 1250) return BIOME.temperate_rainforest
  if (wet > 0.72) return BIOME.temperate_forest
  // Too dry for closed forest: evergreen scrub where winters are mild, steppe where they are cold.
  return coldest > 4 && wet < 0.5 ? BIOME.shrubland : BIOME.grassland
}

/** Low, flat, humid ground that a river, a pit or poor drainage keeps under water for part of the year. */
function isMarsh(p: Planet, c: number, wet: number): boolean {
  if (wet < 0.25 || p.elevation[c]! - p.seaLevel > 700) return false
  const to = p.downstream[c]!, river = p.river[c]!
  const pit = to >= 0 && !isSea(p.water[to]!) && p.elevation[to]! >= p.elevation[c]!
  // Relief in metres to the next cell that still counts as flat enough.
  const flat = pit && wet > 0.65 ? 140 : river > 20 ? 90 : river > 3 && wet > 0.55 ? 70 : wet > 0.85 ? 32 : 0
  return flat > 0 && relief(p, c) < flat
}

/** Greatest height difference to a neighbour in metres. The sea counts by its surface, not its bed. */
function relief(p: Planet, c: number): number {
  let most = 0
  eachNeighbor(p.grid, c, (n) => { most = Math.max(most, Math.abs(Math.max(p.elevation[n]!, isSea(p.water[n]!) ? p.seaLevel : -Infinity) - p.elevation[c]!)) })
  return most
}

/** Share of ground under trees when the biome is in balance, in BIOMES order. */
const TREES = [0, 0, 0, 0, 0.03, 0.72, 0.75, 0.92, 0.06, 0.12, 0.2, 0.9, 0.004, 0.35, 0.08]
/** How a biome changes the soil its rock gives: grassland builds it, rain, sand and frost strip it. */
const SOIL_SHIFT = [0, 0, 0, -0.6, -0.25, -0.1, 0.05, -0.02, 0.17, 0, 0.02, -0.12, -0.33, 0.15, -0.25]
/** Fertility from bedrock alone, in ROCKS order: sedimentary, igneous, metamorphic, volcanic, limestone, oceanic. */
const ROCK_SOIL = [0.55, 0.44, 0.42, 0.74, 0.58, 0.45]
if (ROCK_SOIL.length !== ROCKS.length) throw new Error('ROCK_SOIL must cover every rock')

export function soilAt(p: Planet, c: number): number {
  if (p.water[c] !== WATER_NONE) return 0
  const steep = Math.min(1, relief(p, c) / 1500)
  // Floods spread silt over flat river land.
  const silt = 0.3 * smoothstep(1, 30, p.river[c]!) * (1 - smoothstep(0.08, 0.45, steep))
  return clamp(ROCK_SOIL[p.rock[c]!]! + SOIL_SHIFT[p.biome[c]!]! - 0.28 * steep + silt, 0.02, 1)
}
export function moistureAt(p: Planet, c: number): number {
  if (p.water[c] !== WATER_NONE) return 1
  const ground = 1 - exp(-1.15 * wetness(p, c)) + 0.22 * smoothstep(1, 60, p.river[c]!)
  return clamp01(p.biome[c] === BIOME.wetland ? Math.max(0.88, ground) : ground)
}
/** Plant cover from warmth and water (Miami model), with green ribbons along rivers. */
export function vegetationAt(p: Planet, c: number): number {
  if (p.water[c] !== WATER_NONE || p.biome[c] === BIOME.ice) return 0
  const byRain = 1 - exp(-0.000664 * (p.precip[c]! + 420 * smoothstep(1, 60, p.river[c]!)))
  const byWarmth = 1 / (1 + exp(1.315 - 0.119 * meanC(p, c)))
  return clamp01(pow(Math.min(byRain, byWarmth) / 0.85, 0.7))
}
export const forestAt = (p: Planet, c: number): number =>
  p.water[c] !== WATER_NONE ? 0 : clamp01(TREES[p.biome[c]!]! * clamp(0.7 + 0.3 * wetness(p, c), 0.7, 1.08))

/** Sets the living and seasonal layers of a cell to what its normals imply. For new worlds and land that just changed places with water. */
export function resetCell(p: Planet, c: number): void {
  p.moisture[c] = moistureAt(p, c)
  p.soil[c] = soilAt(p, c)
  p.vegetation[c] = vegetationAt(p, c)
  p.forest[c] = forestAt(p, c)
  p.temp[c] = p.tempMean[c]!
  p.rain[c] = Math.round(p.precip[c]! / 4)
  p.snow[c] = Math.round(255 * clamp01(-meanC(p, c) / 8) * smoothstep(0, 160, p.precip[c]!))
}
