import { GOVERNMENTS } from '../constants.ts'
import { clamp } from '../core/dmath.ts'
import type { Civ, Government, SimContext, System } from '../types.ts'
import { ideologicalAffinity } from './ideology.ts'
import { an, bestForm, cultureAxis, formOf, governmentFit, newGovernment } from './politics/forms.ts'
import { settleIn } from './politics/exile.ts'
import { tendFactions } from './politics/factions.ts'
import { tendInstitutions } from './politics/institutions.ts'
import { characterOf, scheduleContest, tendRegency, TERM_ENDED } from './politics/leaders.ts'
import { legislate } from './politics/laws.ts'
import { count, surveyPolity } from './politics/polity.ts'
import type { Polity } from './politics/polity.ts'
import { rulerOf } from './politics/regent.ts'
import { pressPeople, setTaxRate, spendTreasury, updateStanding } from './politics/rule.ts'
import { replaceDead, succeed, upheave } from './politics/upheaval.ts'
import { relieveHunger, spendSurplus } from './politics/works.ts'
import { hasTech } from './technology.ts'

export { holdElection, installLeader, warAppetite } from './politics/leaders.ts'
export { changeGovernment } from './politics/upheaval.ts'
export { banish } from './politics/exile.ts'
export { grantDemands } from './politics/risings.ts'
export { hasLaw } from './politics/polity.ts'
export { swayLegitimacy } from './politics/rule.ts'

/** Starting government for a new civ: what suits its culture, size and the knowledge of its people. */
export function defaultGovernment(ctx: SimContext, civ: { cultureId: number; population: number }): Government {
  const { w } = ctx
  // The largest place of that culture stands for the whole people.
  const home = ctx.settlements().reduce<ReturnType<SimContext['settlements']>[number] | undefined>((a, s) => (s.cultureId === civ.cultureId && (!a || s.population > a.population) ? s : a), undefined)
  const fit = governmentFit({
    population: civ.population, settlements: 1, culture: (a) => cultureAxis(w, civ.cultureId, a), creed: [0, 0, 0, 0, 0, 0, 0], literacy: 0, inequality: home?.inequality ?? 0, war: 0, crisis: 0,
    soldierShare: 0, traderShare: 0, faith: (w.religions.get(home?.religionId ?? 0)?.hierarchy ?? 0) * 0.6, diversity: 0, has: (t) => home !== undefined && hasTech(home, t),
  })
  return newGovernment(bestForm(fit).kind, ctx.tick, 0.6, false)
}

/** The state follows the creed of its ruler when enough people share it, else whatever idea leads by far. */
function stateCreed(ctx: SimContext, p: Polity): void {
  const { w } = ctx
  const { civ } = p
  if (civ.imposed?.ideologyId && ctx.tick < civ.imposed.untilTick && w.ideologies.get(civ.imposed.ideologyId)?.endedTick === -1) return
  const share = (id: number): number => p.ideologies.find((i) => i.id === id)?.share ?? 0
  const row = w.people.row(rulerOf(w, civ))
  const own = row >= 0 ? w.people.ideology[row]! : 0
  const lead = p.ideologies[0]
  const next = own && share(own) > 0.12 && share(own) > 0.4 * (lead?.share ?? 0) ? own : lead && lead.share > 0.35 ? lead.id : share(civ.ideologyId) > 0.03 ? civ.ideologyId : 0
  if (next === civ.ideologyId) return
  const old = w.ideologies.get(civ.ideologyId)
  const idea = w.ideologies.get(next)
  const clash = old && idea ? 1 - ideologicalAffinity(w, old.id, idea.id) : 0
  civ.ideologyId = next
  if (!idea) return
  civ.government.stability = clamp(civ.government.stability - 0.04 * clash, 0, 1)
  ctx.emit({
    type: 'ideology', importance: p.population > 600 ? 2 : 1, title: `${civ.name} took up ${idea.name}`, description: `The government of ${civ.name} now rules by ${idea.name}${old ? ` instead of ${old.name}` : ''}. ${idea.summary}`,
    cause: next === own ? `${w.people.fullName(row)}, who rules ${civ.name}, holds this belief together with ${Math.round(share(next) * 100)}% of adults` : `${Math.round(share(next) * 100)}% of adults had come to believe in it`,
    cell: p.capital.cell, people: [civ.leaderId], settlements: [p.capital.id], civs: [civ.id], data: { ideologyId: next }, key: `creed:${civ.id}:${next}`, keyYears: 30,
  })
}

/** One civ's political year. */
function governYear(ctx: SimContext, civ: Civ): void {
  const { w } = ctx
  const p = surveyPolity(ctx, civ)
  if (!p) return
  const g = civ.government
  if (g.kind !== 'anarchy') {
    const row = w.people.row(civ.leaderId)
    if (row < 0) succeed(ctx, civ, 'gave up power', `${civ.name} had no leader`, [])
    else if (w.settlements.get(w.people.settlement[row]!)?.civId !== civ.id) {
      const name = w.people.fullName(row)
      succeed(ctx, civ, 'left the country', `${name} no longer lived among the people of ${civ.name}`, [])
    }
    const ruling = w.people.row(civ.leaderId)
    if (ruling >= 0) w.people.fame[ruling] = Math.max(w.people.fame[ruling]!, 3)
    tendRegency(ctx, civ)
  }
  if (g.term > 0 && g.nextContestTick <= ctx.tick) scheduleContest(ctx, civ, 1)
  const ruler = characterOf(w, rulerOf(w, civ))
  setTaxRate(p, ruler)
  const paid = spendTreasury(ctx, p, ruler)
  spendSurplus(ctx, p, ruler)
  const fit = governmentFit(p)
  updateStanding(ctx, p, fit[GOVERNMENTS.indexOf(g.kind)]! - bestForm(fit).fit, paid)
  pressPeople(ctx, p)
  stateCreed(ctx, p)
  tendFactions(ctx, p)
  tendInstitutions(ctx, p, paid)
  legislate(ctx, p)
  upheave(ctx, p, fit, paid)
}

/** Dead rulers are replaced at once; everything else happens once a year per civ, a quarter of them each season. */
export const politicsSystem: System = {
  name: 'politics',
  run(ctx) {
    for (const civ of ctx.civs()) {
      if (civ.leaderId && !ctx.w.people.isAlive(civ.leaderId)) replaceDead(ctx, civ)
      if (civ.id % 4 === ctx.tick % 4) governYear(ctx, civ)
    }
    relieveHunger(ctx)
  },
  handlers: {
    'politics:settled_in': settleIn,
    /** End of a term: the leadership is decided again by the rule in force. */
    'politics:contest': (ctx, payload) => {
      const civ = ctx.w.civs.get(Number(payload['civId']))
      if (!civ || civ.endedTick >= 0 || civ.government.nextContestTick !== payload['due'] || civ.government.kind === 'anarchy') return
      const g = civ.government
      const reign = civ.leaders.at(-1)
      const years = reign ? Math.max(1, Math.round((ctx.tick - reign.fromTick) / 4)) : 0
      if (ctx.tick - g.sinceTick < 4) succeed(ctx, civ, 'gave way under the new government', `${civ.name} had just become ${an(formOf(civ).label)}, and its leader had to be chosen anew`, [])
      else succeed(ctx, civ, TERM_ENDED, reign ? `The term of ${reign.name} ended after ${count(years, 'year')}` : `${civ.name} had no leader`, [])
      if (civ.government.nextContestTick <= ctx.tick) scheduleContest(ctx, civ)
    },
  },
}
