/**
 * Civilizations. Nothing is predefined: polities form when settlements with common ground unite, grow while
 * they can hold their members, change form with size and administration, and end by merger, conquest or collapse.
 *  civilization/registry   beginnings, endings and transfers (all bookkeeping)
 *  civilization/territory  who controls which land
 *  civilization/union      formation, growth, mergers, vassals
 *  civilization/stability  cohesion, secession, partition, collapse
 *  civilization/kinds      tribe, chiefdom, kingdom ... from measured shape
 */
import type { Civ, Settlement, SimContext, System } from '../types.ts'
import { reviewKind } from './civilization/kinds.ts'
import { assign, dissolve, foundCiv, moveCapital, moveSettlement, refreshCiv, shareCivMap } from './civilization/registry.ts'
import type { CivOptions } from './civilization/registry.ts'
import { livingCiv, recentCause } from './civilization/shared.ts'
import { reviewStability } from './civilization/stability.ts'
import { recomputeTerritory } from './civilization/territory.ts'
import { attractNeighbours, formPolities, mergePolities, runVassals } from './civilization/union.ts'
import type { Groups } from './civilization/union.ts'

export { members } from './civilization/shared.ts'
export { reachKm, recomputeTerritory } from './civilization/territory.ts'
export { kindFor, setKind, shapeOf } from './civilization/kinds.ts'
export { setOverlord } from './civilization/registry.ts'
export { adminReachKm, cohesion, strains } from './civilization/stability.ts'
export { mergeCivs } from './civilization/union.ts'
export { tiesBetween, tradeIndex } from './civilization/ties.ts'

/** Creates a civ from one or more settlements with event, colour, government, leader and merged map. */
export function createCiv(ctx: SimContext, joining: Settlement[], opts: CivOptions): Civ { return foundCiv(ctx, joining, opts).civ }
/** Ends a civ; member settlements pass to `absorbedBy` or become independent unless already transferred. */
export function endCiv(ctx: SimContext, civ: Civ, cause: string, causes: number[] = [], absorbedBy = 0): void { dissolve(ctx, civ, cause, causes, absorbedBy) }
/** Moves a settlement between civs (0 = independent) with all bookkeeping: capital, leader, territory flag, maps, caches. A civ that loses its last settlement ends. */
export function transferSettlement(ctx: SimContext, s: Settlement, toCivId: number, cause: string, causes: number[] = [], told = false): void { moveSettlement(ctx, s, toCivId, cause, causes, told) }

/** Every tick: no civ keeps a dead settlement, a dead or foreign capital, or no settlement at all. Returns members by civ. */
function tidy(ctx: SimContext): Groups {
  const { w } = ctx
  const groups: Groups = new Map()
  const lost = new Map<number, Settlement>()
  for (const s of w.settlements) {
    if (s.civId === 0) continue
    const civ = livingCiv(w, s.civId)
    if (s.endedTick >= 0 || !civ) {
      if (civ && (s.id === civ.capitalId || !lost.has(civ.id))) lost.set(civ.id, s)
      assign(ctx, s, undefined)
      continue
    }
    if (s.mapId !== civ.mapId) shareCivMap(ctx, s, civ)
    const list = groups.get(civ.id)
    if (list) list.push(s)
    else groups.set(civ.id, [s])
  }
  for (const civ of ctx.civs()) {
    const list = groups.get(civ.id)
    if (list) civ.population = list.reduce((n, s) => n + s.population, 0)
    if (list?.some((s) => s.id === civ.capitalId)) continue
    const old = lost.get(civ.id) ?? w.settlements.get(civ.capitalId)
    const end = old && recentCause(ctx, ['settlement_abandoned', 'settlement_destroyed'], 2, [], [old.id])
    const cause = !old ? `${civ.name} had no capital` : old.endedTick < 0 ? `${old.name} no longer belongs to ${civ.name}` : `${old.name} was lost: ${old.endCause || 'nobody lives there any more'}`
    if (list) moveCapital(ctx, civ, list, cause, end ? [end.id] : [])
    else dissolve(ctx, civ, cause, end ? [end.id] : [])
  }
  return groups
}

/** A civ takes on the culture and language of most of its people once they clearly outnumber its own. Its faith belongs to religion.ts. */
function identify(civ: Civ, list: readonly Settlement[]): void {
  const lead = (of: (s: Settlement) => number, now: number): number => {
    const n = new Map<number, number>()
    for (const s of list) n.set(of(s), (n.get(of(s)) ?? 0) + s.population)
    let best = now, most = (n.get(now) ?? 0) * 1.5
    for (const [id, people] of n) if (id && id !== now && people > most) { best = id; most = people }
    return best
  }
  civ.cultureId = lead((s) => s.cultureId, civ.cultureId)
  civ.languageId = lead((s) => s.languageId, civ.languageId)
}

/** Yearly in season 1: census, form of rule, and whether each civ holds together. */
function census(ctx: SimContext, groups: Groups): void {
  for (const [id, list] of groups) {
    const civ = ctx.w.civs.must(id)
    if (civ.endedTick >= 0) continue
    refreshCiv(civ, list)
    identify(civ, list)
    if (!reviewStability(ctx, civ, list)) reviewKind(ctx, civ, list)
  }
  recomputeTerritory(ctx)
}

/** Yearly work is split over two seasons. */
const CENSUS_SEASON = 1, UNION_SEASON = 3
export const civilizationSystem: System = {
  name: 'civilization',
  run(ctx) {
    const groups = tidy(ctx)
    if (ctx.season === CENSUS_SEASON) census(ctx, groups)
    else if (ctx.season === UNION_SEASON) {
      attractNeighbours(ctx, groups)
      formPolities(ctx)
      runVassals(ctx, groups)
      mergePolities(ctx, groups)
    }
    if (ctx.w.planet.ownerStale) recomputeTerritory(ctx)
  },
}
