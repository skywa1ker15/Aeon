/** Water, climate and living country on top of the bare terrain. The parts live in ./hydro. */
import { WATER_NONE } from '../constants.ts'
import { MAX_NEIGHBORS } from '../core/grid.ts'
import { Rng } from '../core/rng.ts'
import type { Planet, World } from '../types.ts'
import { biomeAt, resetCell } from './hydro/biomes.ts'
import { computeClimateNormals } from './hydro/climate.ts'
import { carryNames, findFeatures } from './hydro/features.ts'
import { addRegions, commonBiome, groupRegions, rehomeCells } from './hydro/regions.ts'
import { routeRivers } from './hydro/rivers.ts'
import { isSea, kindOf } from './hydro/shared.ts'
import { floodSeas } from './hydro/water.ts'

export { biomeAt, forestAt, moistureAt, soilAt, vegetationAt } from './hydro/biomes.ts'
export { computeClimateNormals } from './hydro/climate.ts'
export { routeRivers } from './hydro/rivers.ts'
export { potentialEvaporation, runoff, wetness } from './hydro/shared.ts'

/**
 * Recomputes `water` from elevation and seaLevel, keeping lakes. Call after any terrain or sea-level change; it returns
 * at once when no shore moved. Cells that changed sides get a fitting biome, soil and region, so the planet stays
 * consistent, and are returned.
 */
export function refreshWater(p: Planet): number[] {
  const generated = p.regions.length > 0
  const flipped = floodSeas(p)
  if (!generated || flipped.length === 0) return flipped
  drainNewLand(p, flipped)
  for (const c of flipped) settleCell(p, c)
  rehomeCells(p, flipped)
  return flipped
}

/** Biome and starting layers for a cell that has just been flooded or has just emerged. */
function settleCell(p: Planet, c: number): void {
  p.biome[c] = biomeAt(p, c)
  resetCell(p, c)
  p.farmed[c] = 0
  if (p.water[c] === WATER_NONE) { // bare sea bed, not yet grown over
    p.soil[c]! *= 0.6
    p.vegetation[c]! *= 0.2
    p.forest[c] = 0
  }
}

/** Ends rivers at the new shore and lengthens them across land that rose from the sea. */
function drainNewLand(p: Planet, flipped: readonly number[]): void {
  const g = p.grid
  const risen = new Set<number>()
  for (const c of flipped) {
    p.river[c] = 0
    p.downstream[c] = -1
    if (p.water[c] === WATER_NONE) risen.add(c)
  }
  const at = (c: number, k: number): number => g.neighbors[c * MAX_NEIGHBORS + k]!
  // Outward from the sea, so every new cell drains to one that already has its way out.
  const order: number[] = []
  const reach = (from: number, to: number): void => { p.downstream[from] = to; risen.delete(from); order.push(from) }
  for (const c of [...risen]) for (let k = 0; k < MAX_NEIGHBORS; k++) {
    const o = at(c, k)
    if (o >= 0 && isSea(p.water[o]!)) { reach(c, o); break }
  }
  for (let i = 0; i < order.length; i++) for (let k = 0; k < MAX_NEIGHBORS; k++) if (risen.has(at(order[i]!, k))) reach(at(order[i]!, k), order[i]!)
  for (let i = order.length - 1; i >= 0; i--) for (let k = 0; k < MAX_NEIGHBORS; k++) {
    const o = at(order[i]!, k)
    if (o >= 0 && p.downstream[o] === order[i]) p.river[order[i]!]! += p.river[o]!
  }
}

/** Biomes from normals; fills biome and initial moisture, soil, vegetation, forest and the first season's weather. */
export function assignBiomes(p: Planet): void {
  for (let c = 0; c < p.grid.count; c++) p.biome[c] = biomeAt(p, c)
  for (let c = 0; c < p.grid.count; c++) resetCell(p, c)
}

/** Groups cells into ecoregions and detects named-feature candidates (features[].name stays ''). */
export function buildRegions(p: Planet, rng: Rng): void {
  p.regions = groupRegions(p, rng)
  p.features = findFeatures(p).map((f) => f.feature)
}

/**
 * Brings the whole planet back into balance after its ground or sea level was changed by hand: seas, climate normals,
 * rivers, lakes, biomes and features. Soil, plants, farmland and pollution stay as they were except where land and water
 * changed places. Regions keep their numbers and wildlife, and known names stay on the map. Settlements, owners and people
 * are not touched: the returned lists tell the caller which cells drowned and which fell dry.
 */
export function reshapeAfterTerrainChange(w: World): { flooded: number[]; exposed: number[] } {
  const p = w.planet, n = p.grid.count
  const water = p.water.slice(), mean = p.tempMean.slice(), swing = p.tempSwing.slice(), precip = p.precip.slice(), river = p.river.slice(), biome = p.biome.slice()
  floodSeas(p)
  // The stream used at world creation, so untouched country keeps its climate.
  computeClimateNormals(p, w.rules, new Rng(w.meta.seedHash).fork('climate'))
  routeRivers(p)
  const flooded: number[] = [], exposed: number[] = [], changed = new Set<number>()
  for (let c = 0; c < n; c++) {
    if (kindOf(water[c]!) !== kindOf(p.water[c]!)) {
      settleCell(p, c)
      changed.add(c)
      if (p.water[c] === WATER_NONE) exposed.push(c)
      else if (water[c] === WATER_NONE) flooded.push(c)
      continue
    }
    // Country the change did not reach keeps the biome it has grown into.
    const same = Math.abs(p.tempMean[c]! - mean[c]!) < 30 && Math.abs(p.tempSwing[c]! - swing[c]!) < 50
      && Math.abs(p.precip[c]! - precip[c]!) <= 0.03 * precip[c]! + 5 && Math.abs(p.river[c]! - river[c]!) <= 0.1 * river[c]!
    if (!same) p.biome[c] = biomeAt(p, c, w.climate.anomaly)
  }

  const parents = addRegions(p, rehomeCells(p, [...changed]))
  const first = p.regions.length - parents.length
  if (parents.length > 0) for (const s of w.species) {
    const pop = new Float32Array(p.regions.length)
    pop.set(s.pop)
    parents.forEach((from, i) => {
      if (from < 0) return
      // Half of a region takes its share of the animals along.
      const share = p.regions[first + i]!.cells.length, moved = (pop[from]! * share) / (share + p.regions[from]!.cells.length)
      pop[first + i] = moved
      pop[from]! -= moved
    })
    s.pop = pop
  }
  const relabel = new Set<number>()
  for (let c = 0; c < n; c++) if (p.biome[c] !== biome[c]) relabel.add(p.region[c]!)
  for (const i of relabel) p.regions[i]!.biome = commonBiome(p, p.regions[i]!.cells)
  p.features = carryNames(p.features, findFeatures(p), p)
  return { flooded, exposed }
}
