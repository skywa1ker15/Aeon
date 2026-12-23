/** Slow layers of the land. Forest takes a two-year step and soil an eight-year step, an even part of the planet each season. */
import { WATER_NONE } from '../constants.ts'
import { ruggedness } from '../core/geo.ts'
import type { SimContext } from '../types.ts'
import { forestAt, soilAt } from '../worldgen/hydrology.ts'
import { dynamicsOf, forestPpm } from './environment-climate.ts'
import { fertilisation } from './environment-weather.ts'

const FOREST_TICKS = 8, SOIL_TICKS = 32

export function runLand(ctx: SimContext): void {
  growForest(ctx)
  workSoil(ctx)
}

/** Trees return to cleared land over decades and thin out when drought, haze or poison keeps all plants poor. */
function growForest(ctx: SimContext): void {
  const { w } = ctx, p = w.planet, { water, forest, vegetation, farmed } = p
  const n = water.length, part = ctx.tick % FOREST_TICKS, years = FOREST_TICKS * ctx.dt
  const growth = 0.08 * years * fertilisation(w) * w.config.rates.ecology
  let grown = 0
  for (let c = Math.floor((n * part) / FOREST_TICKS), end = Math.floor((n * (part + 1)) / FOREST_TICKS); c < end; c++) {
    if (water[c] !== WATER_NONE) continue
    const trees = forest[c]!, plants = vegetation[c]!
    const room = forestAt(p, c) * Math.min(1, 3.8 * plants) * (1 - farmed[c]!)
    forest[c] = trees + (room - trees) * (trees < room ? Math.min(1, growth * plants) : 0.04 * years)
    grown += forest[c]! - trees
  }
  // Growing forest binds carbon at once; losses made by others are booked in the yearly carbon count.
  const d = dynamicsOf(w), bound = grown * forestPpm(w)
  d.forest += grown
  d.clearing = Math.max(0, d.clearing - Math.max(0, bound))
  w.climate.co2 -= bound
}

/** Ploughed and stripped slopes wash away in the rain. Living ground makes new soil, but over centuries. */
function workSoil(ctx: SimContext): void {
  const { w } = ctx, p = w.planet, { water, soil, farmed, forest, vegetation, precip } = p
  const years = SOIL_TICKS * ctx.dt, build = 0.002 * w.config.rates.ecology * years
  for (let c = ctx.tick % SOIL_TICKS; c < water.length; c += SOIL_TICKS) {
    if (water[c] !== WATER_NONE) continue
    const used = farmed[c]!, plants = vegetation[c]!, depth = soil[c]!
    // Ploughed fields lie open; where trees were lost, grass and scrub hold only part of the ground.
    const exposed = 0.7 * used + (1 - used) * 0.5 * Math.max(0, forestAt(p, c) - forest[c]!) * Math.max(0, 0.85 - plants)
    let next = depth
    if (exposed > 0.01) next *= 1 - Math.min(0.5, 0.07 * years * exposed * ruggedness(p, c) * Math.min(2, precip[c]! / 800))
    const full = soilAt(p, c)
    if (next < full) next += (full - next) * build * (0.4 + plants)
    soil[c] = next
  }
}
