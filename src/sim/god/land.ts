/** What follows an edit of the ground: water finds its new level, imposed features return, and people on drowned land move. */
import { BIOMES, GOODS, N_BUILDINGS, WATER_LAKE, WATER_NONE } from '../constants.ts'
import { clamp } from '../core/dmath.ts'
import { cellSizeKm, distanceKm } from '../core/geo.ts'
import { cellsWithin, eachNeighbor } from '../core/grid.ts'
import { recomputeTerritory } from '../systems/civilization.ts'
import { takeStock } from '../systems/economy.ts'
import { reveal } from '../systems/exploration.ts'
import { endSettlement, siteScore } from '../systems/settlements.ts'
import { refreshMods } from '../systems/technology.ts'
import type { PhysicalRules, Planet, Settlement, World } from '../types.ts'
import { reshapeAfterTerrainChange } from '../worldgen/hydrology.ts'
import { rehomeCells } from '../worldgen/hydro/regions.ts'
import { OWNER, plural, sentence, type Act } from './power.ts'
import { nearestSettlement } from './spawn.ts'
import { withoutImposedWeather } from './weather.ts'

export const DEEPEST = -11000, HIGHEST = 9500
const LAKE_BIOME = BIOMES.indexOf('lake')
/** How far people look for new ground, in cells. */
const SEARCH_RINGS = 14

/** Cells whose centre lies within `km` of a cell, with their distance. */
export function cellsInRadius(p: Planet, cell: number, km: number): { cell: number; km: number }[] {
  const rings = Math.ceil(km / (cellSizeKm(p) * 0.8))
  return cellsWithin(p.grid, cell, rings).map((c) => ({ cell: c, km: distanceKm(p, cell, c) })).filter((x) => x.km <= km || x.cell === cell)
}
export function landInRadius(p: Planet, cell: number, km: number): number[] {
  return cellsInRadius(p, cell, km).filter((x) => p.water[x.cell] === WATER_NONE).map((x) => x.cell)
}
export function setElevation(p: Planet, cell: number, metres: number): void {
  p.elevation[cell] = clamp(Math.round(metres), DEEPEST, HIGHEST)
}

/**
 * Climate normals hold the sun, tilt and rain this world began with; the environment adds later rule changes
 * on top. They must therefore be recomputed with the original rules, or changes would count twice.
 */
function withOriginalRules<T>(w: World, fn: () => T): T {
  const now = w.rules
  const original: PhysicalRules = { ...now }
  for (const rule of ['solarConstant', 'axialTilt', 'temperatureOffset', 'rainfall'] as const) original[rule] = now.overrides.find((o) => o.rule === rule)?.from ?? now[rule]
  w.rules = original
  try { return fn() } finally { w.rules = now }
}

/** Raised ground no longer holds a lake that was made there before. */
export function forgetLakes(p: Planet, cells: readonly number[]): void {
  if (p.imposed) p.imposed.lakes = p.imposed.lakes.filter((c) => !cells.includes(c))
}

/** Adds a spring's water to the river it feeds, all the way down to the sea or a closed lake. Returns the cells it passes. */
export function feedRiver(p: Planet, source: number, flow: number): number[] {
  const course: number[] = []
  for (let c = source; c >= 0 && p.water[c] === WATER_NONE && course.length < p.grid.count; c = p.downstream[c]!) {
    p.river[c] = p.river[c]! + flow
    course.push(c)
  }
  return course
}

/** Fills cells with lake water whatever the climate. */
function fillLake(p: Planet, cells: readonly number[]): void {
  const dry = cells.filter((c) => p.water[c] === WATER_NONE)
  for (const c of dry) {
    p.water[c] = WATER_LAKE
    p.biome[c] = LAKE_BIOME
    p.soil[c] = p.vegetation[c] = p.forest[c] = p.farmed[c] = p.river[c] = p.snow[c] = 0
    p.moisture[c] = 1
  }
  if (dry.length > 0) rehomeCells(p, dry)
}

export interface Aftermath { moved: string[]; ended: string[]; drowned: number; flooded: number; exposed: number }

/** Call after changing elevation or sea level. Restores the balance of the planet and takes care of everyone whose home is now under water. */
export function settleLand(a: Act): Aftermath {
  const { w } = a, p = w.planet, before = p.water.slice()
  withoutImposedWeather(w, () => withOriginalRules(w, () => reshapeAfterTerrainChange(w)))
  const made = p.imposed
  if (made) {
    fillLake(p, made.lakes)
    for (const s of made.springs) feedRiver(p, s.cell, s.flow)
  }
  const out: Aftermath = { moved: [], ended: [], drowned: 0, flooded: 0, exposed: 0 }
  for (let c = 0; c < before.length; c++) {
    if (before[c] === WATER_NONE && p.water[c] !== WATER_NONE) out.flooded++
    else if (before[c] !== WATER_NONE && p.water[c] === WATER_NONE) out.exposed++
  }
  for (const s of a.ctx.settlements()) {
    if (s.destCell >= 0 && p.water[s.destCell] !== WATER_NONE) s.destCell = -1
    if (p.water[s.cell] !== WATER_NONE) relocate(a, s, out)
  }
  for (const army of w.armies) if (before[army.cell] === WATER_NONE && p.water[army.cell] !== WATER_NONE) army.cell = nearestDry(p, army.cell) ?? army.cell
  recomputeTerritory(a.ctx)
  return out
}

function nearestDry(p: Planet, from: number): number | undefined {
  return cellsWithin(p.grid, from, SEARCH_RINGS).find((c) => p.water[c] === WATER_NONE)
}

/** Best free dry cell near a drowned settlement: good ground, but not too far to walk. */
function refuge(w: World, s: Settlement): number {
  const p = w.planet
  let best = -1, top = -Infinity
  for (const { cell, km } of cellsInRadius(p, s.cell, SEARCH_RINGS * cellSizeKm(p))) {
    if (p.water[cell] !== WATER_NONE || p.settlementAt[cell]! !== 0) continue
    const score = siteScore(w, cell, s.known) - km / (SEARCH_RINGS * cellSizeKm(p))
    if (score > top) { top = score; best = cell }
  }
  return best
}

/** Moves a drowned settlement to dry land without its buildings, sends its people to another place, or lets them drown when there is no land. */
function relocate(a: Act, s: Settlement, out: Aftermath): void {
  const { w, ctx } = a, p = w.people
  const rows = ctx.residents(s.id), old = s.cell, to = refuge(w, s)
  const link = { settlements: [s.id], civs: [s.civId], causes: a.causes, cause: `The ground of ${s.name} was put under water by ${OWNER}` }
  const scar = (): void => {
    for (const r of rows) {
      p.stress[r] = Math.min(1, p.stress[r]! + 0.35)
      p.remember(r, 'lost_home', -70, w.tick, a.causes[0]!)
    }
  }
  if (to >= 0) {
    w.planet.settlementAt[old] = 0
    w.planet.settlementAt[to] = s.id
    s.cell = to
    s.destCell = -1
    if (s.arrivedTick !== undefined) s.arrivedTick = w.tick
    s.buildings = new Uint16Array(N_BUILDINGS)
    if (s.works) s.works = null
    s.housing = Math.min(s.housing, 0.2)
    // People carry what they can; the rest is under water.
    for (const good of GOODS) takeStock(ctx, s, good, s.stock[GOODS.indexOf(good)]! * 0.5)
    reveal(w, s.mapId, to, 2)
    refreshMods(ctx, s, w.civs.get(s.civId))
    scar()
    const km = Math.round(distanceKm(w.planet, old, to))
    ctx.signals.hardship.set(s.id, ctx.emit({
      type: 'migration', importance: rows.length >= 100 ? 3 : 2, title: `${s.name} moved to higher ground`, cell: to, ...link,
      description: `Water covered ${s.name}. Its ${plural(rows.length, 'resident')} left their buildings and half of their goods behind and settled again ${km} km away.`, data: { distanceKm: km, population: rows.length, fromCellId: old },
    }))
    out.moved.push(s.name)
    return
  }
  const host = nearestDryTown(w, s)
  if (host) { scar(); for (const r of rows) ctx.move(r, host.id) }
  else for (const r of rows) { ctx.kill(r, 'drowning', { causes: a.causes }); out.drowned++ }
  s.population = 0
  endSettlement(ctx, s, host ? `Water covered ${s.name} and its people fled to ${host.name}` : `Water covered ${s.name} and there was no land left to flee to`, a.causes, true)
  out.ended.push(s.name)
}
function nearestDryTown(w: World, s: Settlement): Settlement | undefined {
  const first = nearestSettlement(w, s.cell, s.id)
  if (first && w.planet.water[first.cell] === WATER_NONE) return first
  return w.settlements.filter((x) => x.endedTick < 0 && x.id !== s.id && w.planet.water[x.cell] === WATER_NONE)
    .sort((x, y) => distanceKm(w.planet, s.cell, x.cell) - distanceKm(w.planet, s.cell, y.cell) || x.id - y.id)[0]
}

/** One sentence for the owner about what the change did to coasts and people; empty when nothing moved. */
export function afterwords(x: Aftermath): string {
  const said: string[] = []
  if (x.flooded > 0) said.push(`${plural(x.flooded, 'stretch', 'stretches')} of land went under water`)
  if (x.exposed > 0) said.push(`${plural(x.exposed, 'stretch', 'stretches')} of sea or lake bed fell dry`)
  if (x.moved.length > 0) said.push(`${list(x.moved)} moved to dry land`)
  if (x.ended.length > 0) said.push(`${list(x.ended)} ${x.ended.length === 1 ? 'was' : 'were'} lost${x.drowned > 0 ? ` and ${plural(x.drowned, 'person', 'people')} drowned` : ', its people fled'}`)
  return said.length > 0 ? ` ${said.map(sentence).join('. ')}.` : ''
}
const list = (names: string[]): string => (names.length <= 4 ? names.join(', ') : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more settlements`)

/** Lowest dry neighbour height around a set of cells; undefined when it touches no land. */
export function lowestRim(p: Planet, cells: readonly number[]): number | undefined {
  const inside = new Set(cells)
  let low: number | undefined
  for (const c of cells) eachNeighbor(p.grid, c, (n) => { if (!inside.has(n) && p.water[n] === WATER_NONE) low = Math.min(low ?? Infinity, p.elevation[n]!) })
  return low
}
