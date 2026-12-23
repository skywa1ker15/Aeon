/** Places and numbers in plain words. */
import { distanceKm } from '../../core/geo.ts'
import { SEASONS } from '../../constants.ts'
import type { Settlement, World } from '../../types.ts'
import { localSeason } from './weather.ts'

export const percent = (x: number): string => `${Math.round(x * 100)} percent`
export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`
export const people = (n: number): string => plural(n, 'person', 'people')
export const degrees = (x: number): string => `${(Math.round(x * 10) / 10).toFixed(1)} C`
/** "autumn of year 312", in the season people at that latitude see. */
export const when = (w: World, cell: number): string => `${SEASONS[localSeason(w.planet, cell, w.tick % 4)]} of year ${Math.floor(w.tick / 4)}`

function compass(w: World, from: number, to: number): string {
  const q = w.planet.grid.pos
  const x = q[from * 3]!, y = q[from * 3 + 1]!, z = q[from * 3 + 2]!
  const dx = q[to * 3]! - x, dy = q[to * 3 + 1]! - y, dz = q[to * 3 + 2]! - z
  const r = Math.sqrt(x * x + z * z) || 1e-6
  const east = (-z * dx + x * dz) / r, north = (-y * x * dx - y * z * dz) / r + r * dy
  const ns = north > 0 ? 'north' : 'south', ew = east > 0 ? 'east' : 'west'
  return Math.abs(north) > 2.4 * Math.abs(east) ? ns : Math.abs(east) > 2.4 * Math.abs(north) ? ew : ns + ew
}

export function nearestSettlement(w: World, cell: number): { s: Settlement; km: number } | null {
  const q = w.planet.grid.pos
  let best: Settlement | null = null, bd = Infinity
  for (const s of w.settlements.all()) {
    if (s.endedTick >= 0 || s.population === 0) continue
    const dx = q[s.cell * 3]! - q[cell * 3]!, dy = q[s.cell * 3 + 1]! - q[cell * 3 + 1]!, dz = q[s.cell * 3 + 2]! - q[cell * 3 + 2]!
    const d = dx * dx + dy * dy + dz * dz
    if (d < bd) { bd = d; best = s }
  }
  return best && { s: best, km: distanceKm(w.planet, best.cell, cell) }
}

export function coordinates(w: World, cell: number): string {
  const lat = Math.round(w.planet.grid.lat[cell]! * 57.29578), lon = Math.round(w.planet.grid.lon[cell]! * 57.29578)
  return `${Math.abs(lat)} ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon)} ${lon >= 0 ? 'E' : 'W'}`
}

/** "at Orun", "60 km east of Orun", or coordinates when nobody lives within 800 km. `wide` says "around" instead of "at". */
export function locate(w: World, cell: number, town: Settlement | undefined, wide = false): string {
  if (town) return `${wide ? 'around' : 'at'} ${town.name}`
  const near = nearestSettlement(w, cell)
  if (!near || near.km > 800) return `in empty country at ${coordinates(w, cell)}`
  return near.km < 1 ? `${wide ? 'around' : 'at'} ${near.s.name}` : `${Math.max(5, Math.round(near.km / 5) * 5)} km ${compass(w, near.s.cell, cell)} of ${near.s.name}`
}
