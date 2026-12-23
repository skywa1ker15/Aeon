/** The yearly survey of a region, and how well a species fits it. */
import { BIOMES, WATER_LAKE, WATER_NONE } from '../../constants.ts'
import { cellAreaKm2 } from '../../core/geo.ts'
import { clamp01 } from '../../core/dmath.ts'
import type { Region, Species, World } from '../../types.ts'
import { riverShare, ruleForcing } from '../environment-weather.ts'

// Slots of region.eco
/** Running mean temperature and half the seasonal swing, in C. */
export const TEMP = 0, SWING = 1
/** Means over the region's own medium, 0..1. WOOD_REF is the forest cover the land remembers. */
export const VEG = 2, WOOD = 3, WOOD_REF = 4, FARM = 5, DIRT = 6
/** Share of cells with a stream or lake. Streams that run low count in part. */
export const STREAM = 7
/** Habitable area in km2 and most common biome (index in BIOMES). */
export const AREA = 8, BIOME = 9
/** Food taken by hunters since the last yearly pass, in person-seasons. */
export const HUNTED = 10
export const ECO_SLOTS = 11

// Slots of species.losses. The first counts animals killed by people since the last tally; the
// others are fading sums of yearly losses as shares of the world population.
export const KILLED = 0, BY_HUNTING = 1, BY_HABITAT = 2, BY_CLIMATE = 3, BY_HUNGER = 4, BY_DISEASE = 5, BY_RIVALS = 6
export const LOSS_SLOTS = 7

/** Coarse test grids have huge cells. Counting at most this many km2 keeps wildlife per cell alike at every grid level. */
const MAX_CELL_KM2 = 600
export const cellKm2 = (w: World): number => Math.min(MAX_CELL_KM2, cellAreaKm2(w.planet))

export const isWaterRegion = (r: Region): boolean => r.marine || r.biome === 'lake' || r.biome === 'ocean' || r.biome === 'shallow_sea'

/** The cell where a region's climate is read. */
const station = (r: Region): number => r.cells[r.cells.length >> 1]!

/** Gives every region its survey; needed once at genesis, and for worlds saved before it existed. */
export function ensureSurveys(w: World): void {
  const counts = new Uint16Array(BIOMES.length)
  for (const r of w.planet.regions) {
    if (r.eco) continue
    r.eco = new Float32Array(ECO_SLOTS)
    if (r.cells.length === 0) continue
    r.eco[TEMP] = w.planet.tempMean[station(r)]! / 100 + w.climate.anomaly
    survey(w, r, 0, -1, counts)
    r.eco[WOOD_REF] = r.eco[WOOD]!
  }
}

/** What the thermometers of all regions say. */
export interface Weather { water: Uint8Array; /** This season's temperature on land, C. */ now: Float32Array; /** Usual winter on land, C. */ winter: Float32Array }

/**
 * Reads this season's temperatures and folds them into each region's running mean (memory about 12
 * years). Seas change slowly, so each is read every third season, which still covers all seasons.
 */
export function readThermometers(w: World): Weather {
  const regions = w.planet.regions, temp = w.planet.temp
  const out: Weather = { water: new Uint8Array(regions.length), now: new Float32Array(regions.length), winter: new Float32Array(regions.length) }
  for (let i = 0; i < regions.length; i++) {
    const r = regions[i]!
    const water = isWaterRegion(r)
    if (water) out.water[i] = 1
    if (r.cells.length === 0 || (water && (i + w.tick) % 3 !== 0)) continue
    const e = r.eco!, t = temp[station(r)]! / 100
    e[TEMP]! += (t - e[TEMP]!) * (water ? 0.06 : 0.02)
    out.now[i] = t
    out.winter[i] = e[TEMP]! - e[SWING]!
  }
  return out
}

/**
 * Refreshes the region's survey from the planet layers. Each year looks at every other cell and
 * averages with the year before (`half` 0 or 1); -1 looks at all. Seas are uniform, so a sample of
 * them is enough. `counts` is scratch, one slot per biome.
 */
export function survey(w: World, r: Region, years: number, half: number, counts: Uint16Array): void {
  const { water: medium, biome, river, pollution, vegetation, forest, farmed, tempSwing } = w.planet
  const e = r.eco!, cells = r.cells, water = isWaterRegion(r)
  const partial = half >= 0 && cells.length >= 16
  const stride = (partial ? 2 : 1) * (water ? Math.max(1, cells.length >> 4) : 1)
  const flow = cells.length > 0 ? riverShare(w, cells[0]!) : 1
  let seen = 0, own = 0, veg = 0, wood = 0, farm = 0, dirt = 0, stream = 0
  counts.fill(0)
  for (let k = partial ? half * (stride >> 1) : 0; k < cells.length; k += stride) {
    const c = cells[k]!
    seen++
    const wet = medium[c]!
    if (!water && (wet === WATER_LAKE || river[c]! >= 1)) stream += wet === WATER_LAKE ? 1 : Math.min(1, river[c]! * flow)
    if ((wet !== WATER_NONE) !== water) continue
    own++
    counts[biome[c]!]!++
    dirt += pollution[c]!
    if (water) continue
    veg += vegetation[c]!
    wood += forest[c]!
    farm += farmed[c]!
  }
  // Waste gathers around a few river mouths, which a sample of the sea would miss or count many times over.
  if (water && stride > 1) {
    dirt = 0
    for (let k = 0; k < cells.length; k++) dirt += pollution[cells[k]!]!
    dirt *= own / cells.length
  }
  const n = Math.max(1, own), keep = partial ? 0.5 : 0
  const mix = (slot: number, x: number): void => { e[slot] = e[slot]! * keep + x * (1 - keep) }
  mix(VEG, veg / n)
  mix(WOOD, wood / n)
  mix(FARM, clamp01(farm / n))
  mix(DIRT, clamp01(dirt / n))
  mix(STREAM, stream / Math.max(1, seen))
  mix(AREA, cellKm2(w) * cells.length * (own / Math.max(1, seen)))
  e[SWING] = (tempSwing[station(r)]! / 100) * ruleForcing(w.rules).swing
  let top = own > 0 ? 0 : BIOMES.indexOf(r.biome)
  for (let b = 1; b < counts.length; b++) if (counts[b]! > counts[top]!) top = b
  e[BIOME] = top
  // Cleared land counts as damage for centuries, until open country becomes the new normal.
  e[WOOD_REF] = Math.max(e[WOOD]!, e[WOOD_REF]! + (e[WOOD]! - e[WOOD_REF]!) * Math.min(1, 0.0015 * years))
}

export const biomeMask = (s: Species): number => s.biomes.reduce((m, b) => m | (1 << BIOMES.indexOf(b)), 0)

/** 0..1: how well a region's seasons suit a species. Full marks 2.5 C inside its limits, none 2.5 C outside. */
export function climateFit(e: Float32Array, tempMin: number, tempMax: number): number {
  const cold = (e[TEMP]! - e[SWING]! - tempMin) / 5 + 0.5
  const warm = (tempMax - e[TEMP]! - e[SWING]!) / 5 + 0.5
  return (cold < 0 ? 0 : cold > 1 ? 1 : cold) * (warm < 0 ? 0 : warm > 1 ? 1 : warm)
}

/** Regions whose medium and present habitat suit a species, whatever the temperature. */
export const rangeOf = (w: World, s: Pick<Species, 'marine' | 'biomes'>): number[] => w.planet.regions
  .filter((r) => r.eco !== undefined && r.cells.length > 0 && isWaterRegion(r) === s.marine && s.biomes.includes(BIOMES[r.eco[BIOME]!]!))
  .map((r) => r.index)

/** Connected groups of regions of the same medium: landmasses and seas. Returns the group per region. */
export function landmasses(w: World): Int32Array {
  const regions = w.planet.regions
  const group = new Int32Array(regions.length).fill(-1)
  let next = 0
  for (let start = 0; start < regions.length; start++) {
    if (group[start] !== -1) continue
    const water = isWaterRegion(regions[start]!)
    const stack = [start]
    group[start] = next
    while (stack.length > 0) {
      for (const n of regions[stack.pop()!]!.neighbors) {
        if (group[n] !== -1 || isWaterRegion(regions[n]!) !== water) continue
        group[n] = next
        stack.push(n)
      }
    }
    next++
  }
  return group
}
