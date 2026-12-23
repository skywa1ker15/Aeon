/** Banishment: whoever loses a struggle for power leaves, with spouse and children, for the nearest people not under the same rulers. */
import { FLAG } from '../../constants.ts'
import { distanceKm } from '../../core/geo.ts'
import type { Settlement, SimContext } from '../../types.ts'
import { household, relocate } from '../settlements-records.ts'
import { crossesSea, reachKm, seaRangeKm } from '../settlements-sites.ts'

/** Ticks after which somebody driven out counts as one of the people who took them in. */
const SETTLED_IN = 40
/** People with nothing to lose walk farther than families who look for better fields. */
const FAR = 3

/** Closest place outside the state of `from` that people on foot, or with its boats, can get to. */
function refuge(ctx: SimContext, from: Settlement): Settlement | undefined {
  const { w } = ctx, range = FAR * reachKm(w, from), sail = seaRangeKm(from.known)
  let best: Settlement | undefined, least = Infinity
  for (const s of ctx.settlements()) {
    if (s.population === 0 || s.besiegedBy || s.id === from.id || (s.civId !== 0 && s.civId === from.civId)) continue
    const km = distanceKm(w.planet, from.cell, s.cell)
    if (km < least && km <= range && (km <= sail || !crossesSea(w.planet, from.cell, s.cell))) { best = s; least = km }
  }
  return best
}

/**
 * Strips a living person of rank and drives them out with their household. When nobody else can take them in they
 * stay where they are without rank, which is no exile. Returns what became of them, to follow their name in a sentence.
 */
export function banish(ctx: SimContext, personId: number, eventId: number): string {
  const { w } = ctx, p = w.people, r = p.row(personId)
  if (r < 0 || p.dead[r]) return 'was already gone'
  p.flags[r]! &= ~(FLAG.leader | FLAG.noble)
  p.status[r] = Math.min(p.status[r]!, 0.25)
  const home = w.settlements.get(p.settlement[r]!), to = home && home.endedTick < 0 ? refuge(ctx, home) : undefined
  if (!home || !to) {
    p.remember(r, 'defeat', -70, ctx.tick, eventId)
    return `lost all rank${home ? ` and stayed in ${home.name}, watched by the new rulers` : ''}`
  }
  const family = household(w, r, ctx.residents(home.id), ctx.tick).filter((x) => x === r || (!p.army[x] && !(p.flags[x]! & (FLAG.leader | FLAG.captive))))
  p.flags[r]! |= FLAG.exile
  const gone = relocate(ctx, family, home, to, 'exile', -80, eventId)
  ctx.schedule(ctx.tick + SETTLED_IN, 'politics:settled_in', { personId })
  return `was driven out and found refuge in ${to.name}${gone > 1 ? ` with ${gone - 1} of the family` : ''}`
}

/** Ten years on, an exile belongs to the people among whom they live. */
export function settleIn(ctx: SimContext, payload: Record<string, unknown>): void {
  const p = ctx.w.people, r = p.row(Number(payload['personId']))
  if (r >= 0 && !p.dead[r]) p.flags[r]! &= ~FLAG.exile
}
