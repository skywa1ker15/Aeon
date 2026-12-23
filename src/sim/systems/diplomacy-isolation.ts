/** Peoples who have lost touch with every other: noticed about a generation after the last border, open route, foreign resident, treaty bond or war. */
import type { Civ, HistoricalEvent, SimContext } from '../types.ts'
import { otherIn, relationsOf, treatyBetween } from './diplomacy-relations.ts'
import type { Survey } from './diplomacy-survey.ts'
import { crossesSea } from './settlements-sites.ts'

/** Ticks without any contact after which a people counts as cut off. */
const ALONE = 80
type Touch = NonNullable<Civ['touch']>

/** What ties a civ to the outside world this year, the firmest first. */
function touchOf(ctx: SimContext, sv: Survey | undefined, me: Civ): Touch | undefined {
  const { w, tick } = ctx
  let best: Touch | undefined, rank = 0
  const offer = (r: number, how: Touch['how'], civId: number): void => { if (r > rank) { rank = r; best = { tick, how, civId } } }
  for (const rel of relationsOf(w, me.id)) {
    const other = otherIn(rel, me.id)
    if (rel.atWar) offer(2, 'war', other)
    else if (treatyBetween(w, me.id, other, 'vassalage')) offer(3, 'tribute', other)
  }
  if (!sv) return best
  for (const [key, f] of sv.pairs) {
    const a = Math.floor(key / 0x400000), b = key % 0x400000
    if (a !== me.id && b !== me.id) continue
    const other = a === me.id ? b : a
    if (f.border > 0) offer(5, 'border', other)
    else if (f.volume > 0) offer(4, 'route', other)
    else if (f.settled[0] + f.settled[1] > 0) offer(1, 'people', other)
  }
  return best
}

const yearsSince = (ctx: SimContext, tick: number): number => Math.max(1, Math.round((ctx.tick - tick) / 4))

/** Why the last tie broke, in words, with the event behind it when one is on record. */
function whyAlone(ctx: SimContext, me: Civ, last: Touch): { cause: string; causes: number[] } {
  const { w } = ctx, other = w.civs.get(last.civId), name = other?.name ?? 'its last neighbour', year = Math.floor(last.tick / 4)
  if (other && other.endedTick >= 0) {
    const end = w.history.recent.findLast((e: HistoricalEvent) => (e.type === 'civ_collapsed' || e.type === 'civ_merged') && e.civs[0] === other.id)
    return { cause: `${name}, the last people it had dealings with, had come to an end in year ${Math.floor(other.endedTick / 4)}, and nobody took its place`, causes: end ? [end.id] : [] }
  }
  const here = w.settlements.get(me.capitalId), there = w.settlements.get(other?.capitalId ?? 0)
  const sea = here && there && crossesSea(w.planet, here.cell, there.cell) ? ', and the sea lay between them' : ''
  switch (last.how) {
    case 'border': return { cause: `After year ${year} its land no longer touched that of ${name}${sea}`, causes: [] }
    case 'route': {
      const shut = w.history.recent.findLast((e) => e.type === 'trade_route' && e.civs.includes(me.id) && e.civs.includes(last.civId) && String(e.data['key'] ?? '').startsWith('trade-closed:'))
      return { cause: `The last trade with ${name} had stopped in year ${year}${sea}${shut ? `. ${shut.cause}` : ''}`, causes: shut ? [shut.id] : [] }
    }
    case 'tribute': return { cause: `Its bond with ${name} had ended in year ${year}${sea}`, causes: [] }
    case 'war': {
      const war = w.wars.all().findLast((x) => x.endTick >= 0 && [...x.attackers, ...x.defenders].includes(me.id) && [...x.attackers, ...x.defenders].includes(last.civId))
      return { cause: `${war ? `The ${war.name}` : `The war with ${name}`} had ended in year ${year} and nobody crossed the border afterwards${sea}`, causes: war?.eventId ? [war.eventId] : [] }
    }
    case 'people': return { cause: `After year ${year} nobody born among ${name} lived with them any more, nor any of theirs over there${sea}`, causes: [] }
  }
}
const FOUND: Record<Touch['how'], (me: string, other: string) => string> = {
  border: (me, other) => `the lands of ${me} and ${other} touched again`, route: (me, other) => `goods passed between ${me} and ${other} again`, people: (me, other) => `people born in one of ${me} and ${other} had settled in the other`,
  war: (me, other) => `${me} and ${other} were at war`, tribute: (me, other) => `tribute bound ${me} and ${other}`,
}

/** Yearly: remembers the latest tie of each civ to another, marks those that have had none for a generation, and lifts the mark when they are found again. */
export function watchIsolation(ctx: SimContext, sv: Survey | undefined): void {
  const { w } = ctx
  for (const me of ctx.civs()) {
    if (me.endedTick >= 0) continue
    const now = touchOf(ctx, sv, me)
    const base = { cell: w.settlements.get(me.capitalId)?.cell ?? -1, settlements: [me.capitalId], people: [me.leaderId] }
    if (now) {
      const { isolated } = me
      me.touch = now
      if (!isolated) continue
      delete me.isolated
      const other = w.civs.get(now.civId), how = FOUND[now.how](me.name, other?.name ?? 'a neighbour')
      ctx.emit({
        type: 'contact', importance: 2, title: `${me.name} was in touch with others again`, description: `${me.name}, ${me.population} people, had lived without any dealings with another people for ${yearsSince(ctx, isolated.tick) + ALONE / 4} years.`,
        cause: how.charAt(0).toUpperCase() + how.slice(1), causes: [isolated.eventId], civs: [me.id, now.civId], ...base,
      })
      continue
    }
    // A people that never met another is not cut off from anybody.
    if (!me.touch) continue
    if (!me.isolated && ctx.tick - me.touch.tick >= ALONE) {
      const { cause, causes } = whyAlone(ctx, me, me.touch)
      const eventId = ctx.emit({
        type: 'contact', importance: 2, title: `${me.name} was cut off from the rest of the world`,
        description: `For ${yearsSince(ctx, me.touch.tick)} years ${me.name} has had no common border, no trade and no guests from another people. Its ${me.population} people hear nothing of what happens elsewhere.`,
        cause, causes, civs: [me.id, me.touch.civId], ...base,
      })
      me.isolated = { tick: ctx.tick, cause, eventId }
    }
    if (!me.isolated) continue
    // What peoples who never see each other felt for one another wears off.
    for (const rel of relationsOf(w, me.id)) {
      rel.opinion *= 0.92
      rel.tension *= 0.92
      rel.trust += (20 - rel.trust) * 0.08
      rel.lastReason = 'nobody has travelled between them for a long time'
    }
  }
}
