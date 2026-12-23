import { WATER_NONE } from '../../constants.ts'
import type { World } from '../../types.ts'
import { along, prevailingWind } from '../disasters/weather.ts'
import { reach } from './turn.ts'

/** Shares of smoke and waste that fall where they are made and that the wind carries next door. Rain and drains wash the rest downstream. */
const FALLS = 0.5, BLOWN = 0.25
/** Share of what a river carries that settles in each cell on the way to the sea, and the longest way followed. */
const SETTLES = 0.1, FARTHEST = 40

/**
 * Dirties the land, the river and the sea around a cell. `amount` is measured in cells fouled to the worst level. What the home
 * ground cannot hold any more goes with the wind; what reaches the sea spreads over the water around the mouth.
 */
export function foul(w: World, cell: number, amount: number): void {
  if (!(amount > 0)) return
  const p = w.planet, { pollution, water, downstream, grid } = p
  const settle = (c: number, x: number): number => {
    const before = pollution[c]
    pollution[c] = Math.min(1, before + x)
    return Math.max(0, x - (pollution[c] - before))
  }
  let washed = (1 - FALLS - BLOWN) * amount, c = cell
  for (let i = 0; i < FARTHEST && washed > 1e-6 && water[c] === WATER_NONE && downstream[c] >= 0; i++) {
    c = downstream[c]
    if (water[c] === WATER_NONE) {
      const mud = SETTLES * washed
      washed -= mud - settle(c, mud)
      continue
    }
    const bay = reach(grid, c, 2).filter((n) => water[n] !== WATER_NONE)
    for (const n of bay) settle(n, washed / bay.length)
    washed = 0
  }
  // Ground without a way to the water keeps its waste.
  const blown = BLOWN * amount + settle(cell, FALLS * amount + washed)
  const wind = prevailingWind(p, cell), near = reach(grid, cell, 1)
  let sum = 0
  for (let i = 1; i < near.length; i++) sum += 0.2 + Math.max(0, along(p, cell, near[i], wind))
  for (let i = 1; i < near.length; i++) settle(near[i], (blown * (0.2 + Math.max(0, along(p, cell, near[i], wind)))) / sum)
}
