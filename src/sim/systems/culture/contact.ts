/** How closely settlements are linked, and what life there teaches. */
import { MODS, WATER_OCEAN, WATER_SEA } from '../../constants.ts'
import { nearestCell, type Grid } from '../../core/grid.ts'
import type { Settlement, SimContext, World } from '../../types.ts'
import { kmBetween, livedAxes, livelihood, strongestFactor } from './means.ts'
import type { Factor, Livelihood, Lived } from './means.ts'
import { findRecent } from './works.ts'
import { valueName } from './text.ts'

const LAND = MODS.indexOf('land_travel'), SEA = MODS.indexOf('sea_travel'), TALK = MODS.indexOf('communication')
/** Distance at which contact falls to a quarter for people on foot, km. */
const WALKING_REACH = 130

const halfways = new WeakMap<Grid, Map<number, number>>()
/** The cell halfway between two others. A pure function of the grid, so it is cached: every pair of neighbours asks each year. */
function halfway(g: Grid, a: number, b: number): number {
  let known = halfways.get(g)
  if (!known) halfways.set(g, (known = new Map()))
  const from = Math.min(a, b), to = Math.max(a, b), key = from * g.count + to
  let half = known.get(key)
  if (half === undefined) {
    const p = g.pos, i = from * 3, j = to * 3
    if (known.size > 100_000) known.clear()
    known.set(key, (half = nearestCell(g, p[i]! + p[j]!, p[i + 1]! + p[j + 1]!, p[i + 2]! + p[j + 2]!, from)))
  }
  return half
}
/** Metres by which the ground halfway has to overlook both places before it counts as a mountain barrier. */
const RIDGE = 500
/** Share of everyday contact that the ground between two places lets through: open sea without boats 0.25, a mountain ridge 0.4, otherwise 1. */
export function passage(w: World, a: Settlement, b: Settlement): number {
  const { grid, water, elevation } = w.planet, half = halfway(grid, a.cell, b.cell)
  if (water[half] === WATER_OCEAN || water[half] === WATER_SEA) return a.mods[SEA]! > 1 || b.mods[SEA]! > 1 ? 1 : 0.25
  return elevation[half]! - Math.max(elevation[a.cell]!, elevation[b.cell]!) > RIDGE ? 0.4 : 1
}
/** Fairs, courts, marriages and work bring the places of one state together. A border between two states keeps most people on their own side. */
export const sharedRule = (a: Settlement, b: Settlement): number => (a.civId === 0 || b.civId === 0 ? 1 : a.civId === b.civId ? 1.4 : 0.3)

/** 1 neighbours .. 0 out of touch. Grows with roads, animals to ride and long-distance messages; sea and mountains cut it. */
export function closeness(w: World, a: Settlement, b: Settlement): number {
  const p = w.planet.grid.pos, i = a.cell * 3, j = b.cell * 3, ma = a.mods, mb = b.mods
  const x = p[i]! - p[j]!, y = p[i + 1]! - p[j + 1]!, z = p[i + 2]! - p[j + 2]!
  const travel = Math.min(25, Math.max(0.5, (ma[LAND]! + mb[LAND]!) / 2) * Math.max(1, Math.sqrt(ma[TALK]! * mb[TALK]!)))
  const reach = (WALKING_REACH * travel) / w.planet.radiusKm
  const d = (x * x + y * y + z * z) / (reach * reach)
  if (d > 4) return 0
  const k = 1 / ((1 + d) * (1 + d))
  return k < 0.15 || k > 0.9 ? k : k * passage(w, a, b)
}
/** Settlement id -> trading partners over open routes. */
export function tradePartners(w: World): Map<number, number[]> {
  const out = new Map<number, number[]>()
  const add = (a: number, b: number): void => { const list = out.get(a); if (list) list.push(b); else out.set(a, [b]) }
  for (const r of w.tradeRoutes) if (r.closedTick < 0 && r.blockedBy === 0) { add(r.from, r.to); add(r.to, r.from) }
  return out
}

const WORK: Record<keyof Livelihood, string> = {
  forage: 'gathering', hunt: 'hunting', fish: 'fishing', farm: 'farming', herd: 'herding', craft: 'making and building', trade: 'trading', soldier: 'soldiering', scholar: 'study', priest: 'tending the rites',
}
const percent = (x: number): string => `${Math.round(x * 100)} percent`
/** Names the measured condition that pushes a value up or down in a settlement, with the event behind it when known.
 * With `from`, first checks that current life really pushes away from that level; if not, the change was chance drift. */
export function reasonFor(ctx: SimContext, s: Settlement, e: Lived, axis: number, up: boolean, from?: number): { text: string; causes: number[] } {
  if (from !== undefined && (livedAxes(e)[axis]! - from) * (up ? 1 : -1) < 0.05) return { text: `Nothing in how ${s.name} lives called for it: in a place of ${s.population} people, the habits of a few families spread to the rest.`, causes: [] }
  const f = strongestFactor(axis, up, e), n = s.name, { land } = e
  const recent = (...types: string[]): number[] => { const x = findRecent(ctx.w, 60, [s.id], (h) => types.includes(h.type)); return x ? [x.id] : [] }
  const say = (text: string, causes: number[] = []): { text: string; causes: number[] } => ({ text, causes: causes.filter((x) => x > 0) })
  const work = (k: keyof Livelihood): { text: string; causes: number[] } => say(`${percent(e.f[k])} of the work in ${n} is ${WORK[k]}.`)
  switch (f) {
    case 'war': return e.war ? say(`${n} has lived with ${e.war.name} since year ${Math.floor(e.war.startTick / 4)}.`, [e.war.eventId]) : say(`${n} is held by a foreign power.`, recent('occupation', 'siege'))
    case 'hunger': return say(s.hungerSeasons > 0 ? `${n} has gone hungry for ${s.hungerSeasons} season${s.hungerSeasons === 1 ? '' : 's'}.` : `${n} has only ${percent(s.foodSecurity)} of the food it needs.`, [ctx.signals.hardship.get(s.id) ?? 0, ...recent('famine')])
    case 'trade': return say(e.tradeLinks ? `${e.tradeLinks} trade route${e.tradeLinks === 1 ? '' : 's'} bring outsiders to ${n}.` : `Traders do ${percent(e.f.trade / 4)} of the work in ${n}.`, recent('trade_route'))
    case 'urban': return say(`${n} has grown to ${s.population} people.`)
    case 'letters': return say(`People in ${n} read and write.`, recent('writing', 'invention', 'discovery', 'knowledge_spread'))
    case 'science': return say(`People in ${n} test claims by experiment.`)
    case 'law': return say(`Disputes in ${n} are settled by written law.`, recent('law'))
    case 'inequality': return say(`Wealth in ${n} is held unevenly, with a Gini index of ${s.inequality.toFixed(2)}.`)
    case 'prosperity': return say(`Prosperity in ${n} stands at ${Math.round(s.prosperity * 100)} of 100, so people have more than bare necessities.`)
    case 'zeal': return say(`The faith followed in ${n} asks for strict observance.`)
    case 'cold': return say(`${n} has an average temperature of ${Math.round(land.tempC)} degrees C, with winters near ${Math.round(land.winterC)}.`)
    case 'dry': return say(`${n} gets only ${Math.round(land.rainMm)} mm of rain a year.`)
    case 'forest': return say(`Forest covers ${percent(land.forest)} of the land around ${n} and keeps it apart from other places.`)
    case null: {
      const life = livelihood(s, land)
      const top = (Object.keys(WORK) as (keyof Livelihood)[]).reduce((a, b) => (life[b] > life[a] ? b : a))
      return say(`${n} now lives mostly by ${WORK[top]}, where ${valueName(axis, !up)} counts for less.`)
    }
    default: return work(f satisfies Factor as keyof Livelihood)
  }
}
