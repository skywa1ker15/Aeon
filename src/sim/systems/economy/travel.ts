import { BIOMES, WATER_LAKE, WATER_NONE, WATER_SEA, type Biome } from '../../constants.ts'
import { cellSizeKm } from '../../core/geo.ts'
import { cellAngle } from '../../core/grid.ts'
import type { Settlement, World } from '../../types.ts'
import { hasTech } from '../technology.ts'
import { M } from './goods.ts'

/** Extra effort of crossing a cell on foot or with animals. Open grass is the reference. */
const ROUGH: Record<Biome, number> = {
  ocean: 0, shallow_sea: 0, lake: 0, ice: 4, tundra: 0.6, boreal_forest: 0.7, temperate_forest: 0.4, temperate_rainforest: 0.9,
  grassland: 0, shrubland: 0.2, savanna: 0.1, tropical_forest: 1.2, desert: 0.9, wetland: 1.2, alpine: 1.6,
}
const ROUGHNESS = Float64Array.from(BIOMES, (b) => ROUGH[b])
const SHALLOW = BIOMES.indexOf('shallow_sea')

/** 0 no boats, 0.4 rafts along the shore, 0.9 enclosed seas, 1.5 and more the open ocean. */
export const seamanship = (s: Settlement): number =>
  hasTech(s, 'rafts') || hasTech(s, 'sail') || hasTech(s, 'shipbuilding') || hasTech(s, 'steam_engine') ? Math.max(0, s.mods[M.sea_travel]) : 0

/** Effort of moving goods from one cell to the next: 2 on open ground, less by river, 0.8 by water. */
export function carriage(w: World, sea: number): (from: number, to: number) => number {
  const p = w.planet
  return (from, to) => {
    const water = p.water[to], loading = (p.water[from] === WATER_NONE) === (water === WATER_NONE) ? 0 : 1.5
    if (water === WATER_NONE) {
      const climb = Math.abs(p.elevation[to] - Math.max(p.seaLevel, p.elevation[from])) / 300
      const ground = 2 + ROUGHNESS[p.biome[to]] + Math.min(4, climb) + (1.5 * p.snow[to]) / 255
      return ground * (sea > 0 && p.river[to] > 5 && p.river[from] > 5 ? 0.6 : 1) + loading
    }
    const needed = water === WATER_LAKE ? 0.2 : p.biome[to] === SHALLOW ? 0.4 : water === WATER_SEA ? 0.9 : 1.5
    return sea >= needed ? 0.8 + loading : Infinity
  }
}
/** Total effort of a stored route under present conditions; Infinity when it can no longer be travelled. */
export function routeEffort(w: World, start: number, path: readonly number[], sea: number): number {
  const step = carriage(w, sea)
  let sum = 0
  for (let i = 0; i < path.length; i++) sum += step(i ? path[i - 1] : start, path[i])
  return sum
}
export const cellsApart = (w: World, a: number, b: number): number => (cellAngle(w.planet.grid, a, b) * w.planet.radiusKm) / cellSizeKm(w.planet)
