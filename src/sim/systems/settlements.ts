import type { Settlement, SimContext, System } from '../types.ts'
import { MODS, SETTLEMENT_KINDS } from '../constants.ts'
import { clamp01 } from '../core/dmath.ts'
import { isLand } from '../core/geo.ts'
import type { Rng } from '../core/rng.ts'
import { cultureDistance } from './culture.ts'
import { capacity, civicKinds, construct, decay, waterSecurity } from './settlements-buildings.ts'
import { flee, migrate, pushOf } from './settlements-migration.ts'
import type { Push } from './settlements-migration.ts'
import { endSettlement, lastDeaths, people } from './settlements-records.ts'
import { campShelter, escapeWater, maybeJoin, maybeSettle, maybeSplit, maybeUnsettle, roam, troubleOf } from './settlements-roaming.ts'
import { createScratch } from './settlements-sites.ts'
import type { Scratch } from './settlements-sites.ts'

export { endSettlement, foundSettlement, moveSettlement, newSettlement } from './settlements-records.ts'
export { siteScore } from './settlements-sites.ts'

/** Population and number of civic building kinds at which a permanent place reaches each kind, by SETTLEMENT_KINDS index. */
const SIZE = [0, 0, 50, 200, 600, 1600], CIVIC = [0, 0, 0, 1, 4, 8]
/** A place keeps its rank until it falls this far below the size that earned it. */
const KEEP = 0.7
/** Seasons a camp must stand before it counts as a village. */
const VILLAGE_AGE = 12
const GROWN = [
  '', '',
  'Families have put up homes to stay, and fields or fishing grounds belong to the place',
  'It draws goods and people from the country around and holds more than farmers',
  'Crafts, trade and rule are now the work of thousands of days a year inside its streets',
  'No single district holds its trades, temples and offices any more',
]
const LEISURE = MODS.indexOf('leisure')

export const settlementsSystem: System = {
  name: 'settlements',
  run(ctx) {
    const x = createScratch(ctx)
    for (const s of x.list) {
      if (s.endedTick >= 0) continue
      if (s.population === 0) {
        s.population = ctx.residents(s.id).length
        if (s.population === 0) { finishEmpty(ctx, s); continue }
      }
      if (!isLand(ctx.w.planet, s.cell)) { escapeWater(ctx, s); if (s.endedTick >= 0) continue }
      const yearly = (ctx.tick + s.id) % 4 === 0
      if (yearly && review(ctx, x, s, ctx.rng(`settlements:year:${s.id}`))) continue
      if (s.mobile) roam(ctx, x, s)
      else construct(ctx, x, s)
      flee(ctx, x, s, measure(ctx, x, s))
    }
  },
}

/** Once a year a community takes stock: join others, settle or leave, split, let people go, repair and be counted. True when it ended. */
function review(ctx: SimContext, x: Scratch, s: Settlement, rng: Rng): boolean {
  if (maybeJoin(ctx, x, s, rng)) return true
  if (s.mobile) maybeSettle(ctx, s, rng)
  else if (!maybeUnsettle(ctx, s, rng)) decay(ctx, s, rng)
  maybeSplit(ctx, x, s, rng)
  migrate(ctx, x, s, rng)
  rank(ctx, s)
  return false
}

/** Names what a permanent place has become. Rising is news; shrinking happens quietly. */
export function rank(ctx: SimContext, s: Settlement): void {
  if (s.mobile) { s.kind = 'band'; return }
  const now = SETTLEMENT_KINDS.indexOf(s.kind)
  const civic = civicKinds(s)
  let next = 1
  for (let k = 2; k < SIZE.length; k++) {
    const held = now >= k
    if (s.population < SIZE[k]! * (held ? KEEP : 1)) break
    if (!held && (civic < CIVIC[k]! || (k === 2 && ctx.tick - (s.arrivedTick ?? s.foundedTick) < VILLAGE_AGE))) break
    next = k
  }
  if (next === now) return
  const kind = SETTLEMENT_KINDS[next]!
  s.kind = kind
  if (next < now || next < 2) return
  const { w } = ctx
  const first = !w.settlements.find((o) => o.id !== s.id && SETTLEMENT_KINDS.indexOf(o.kind) >= next)
  // Villages come by the dozen: only the first of its people or of the world is told.
  if (next === 2 && !first && w.settlements.find((o) => o.id !== s.id && o.endedTick < 0 && SETTLEMENT_KINDS.indexOf(o.kind) >= next && (s.civId ? o.civId === s.civId : o.cultureId === s.cultureId))) return
  const parent = w.settlements.get(s.parentId)
  const importance = Math.min(5, next - 1 + (first ? 1 : 0)) as 1 | 2 | 3 | 4 | 5
  ctx.emit({
    type: 'settlement_grew', importance, title: first ? `${s.name} became the first ${kind}` : `${s.name} grew into a ${kind}`,
    description: `${s.name} counted ${people(s.population)}${civic > 0 ? ` and ${civic} ${civic === 1 ? 'kind' : 'kinds'} of public building` : ''}, ${Math.max(1, Math.round((ctx.tick - s.foundedTick) / 4))} years after ${parent ? `people from ${parent.name} founded it` : 'its people first camped together'}.`,
    cause: `${GROWN[next]!}; food covered ${Math.round(s.foodSecurity * 100)} percent of the need`, cell: s.cell, settlements: [s.id], civs: [s.civId],
    data: { population: s.population, kind }, key: `settlements:grew:${s.id}:${kind}`, keyYears: 150,
  })
}

/** Homes, water and temper, every season. Returns what drives people away. */
function measure(ctx: SimContext, x: Scratch, s: Settlement): Push {
  const { w } = ctx
  s.housing = s.mobile ? campShelter(s) : clamp01(capacity(s) / Math.max(1, s.population))
  s.waterSecurity = waterSecurity(w, s)
  const push = pushOf(ctx, x, s)
  if (push.crowding > 0.1) {
    // Later systems read crowding as a reason for friction.
    const f = ctx.signals.pushFactors.get(s.id)
    if (f) f.crowding = Math.max(f.crowding, push.crowding)
    else ctx.signals.pushFactors.set(s.id, { hunger: 0, danger: 0, crowding: push.crowding, oppression: 0, eventId: 0 })
  }
  const target = grievance(ctx, s, push)
  // Anger flares faster than it cools.
  s.unrest = clamp01(s.unrest + (target - s.unrest) * (target > s.unrest ? 0.2 : 0.1))
  return push
}

/** Level of unrest the present conditions would lead to in the long run, 0..1. */
export function grievance(ctx: SimContext, s: Settlement, push: Push): number {
  const { w } = ctx
  const civ = w.civs.get(s.civId)
  let g = 0.5 * push.hunger + 0.14 * push.crowding + 0.55 * Math.max(0, s.inequality - 0.25) * (s.mobile ? 0.4 : 1) + 0.1 * push.danger
  if (s.occupierId && s.occupierId !== s.civId) g += 0.3
  if (civ) {
    const { legitimacy, taxRate, corruption } = civ.government
    g += 0.35 * Math.max(0, 0.65 - legitimacy) + 0.5 * Math.max(0, taxRate - 0.08) + 0.15 * corruption * (1 - legitimacy)
    if (civ.cultureId !== s.cultureId) g += 0.18 * cultureDistance(w, civ.cultureId, s.cultureId)
    if (civ.religionId !== s.religionId && civ.laws.some((l) => l.law === 'state_religion')) g += 0.08
  }
  return clamp01(g * (1.08 - 0.3 * s.prosperity) - 0.03 * Math.min(2, s.mods[LEISURE]! - 1))
}

function finishEmpty(ctx: SimContext, s: Settlement): void {
  const trouble = troubleOf(ctx, s)
  const d = lastDeaths(ctx.w, s)
  endSettlement(ctx, s, d.cause, [...d.events, trouble])
}
