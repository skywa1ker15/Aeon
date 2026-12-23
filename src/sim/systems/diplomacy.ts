/**
 * Relations between civs: who knows whom, how they feel, what they sign and when they fight.
 * Once a year every pair drifts with its circumstances and every leader may take one step.
 */
import { TICKS_PER_YEAR } from '../constants.ts'
import type { SimContext, System } from '../types.ts'
import { borderIncident, cleanUp, drift, followWars, meetNeighbours } from './diplomacy-climate.ts'
import { watchIsolation } from './diplomacy-isolation.ts'
import { considerEmbargo, considerIndependence, considerMarriage, considerPacts, demandSubmission, expire, upholdTreaties } from './diplomacy-pacts.ts'
import { survey } from './diplomacy-survey.ts'
import type { Survey } from './diplomacy-survey.ts'
import { considerPeace, considerWar } from './diplomacy-war.ts'
import { warAppetite } from './politics.ts'

export { adjustOpinion, bringWord, contact, relationOf, treatiesBetween, treatyBetween, wordOf } from './diplomacy-relations.ts'
export { strengthOf, threatOf } from './diplomacy-survey.ts'
export { breakTreaty, signTreaty } from './diplomacy-treaties.ts'
export { followWars } from './diplomacy-climate.ts'

/** The council season: relations settle after the harvest. */
const COUNCIL_SEASON = 2

/** One step per civ and year, the gravest matter first. A people without a living leader takes none. */
function decide(ctx: SimContext, sv: Survey): void {
  const { w } = ctx
  for (const me of sv.civs) {
    if (me.endedTick >= 0 || !w.people.isAlive(me.leaderId) || !sv.towns.get(me.id)!.length) continue
    if (considerPeace(ctx, sv, me) || considerWar(ctx, sv, me) || considerIndependence(ctx, sv, me)) continue
    const m = sv.minds.get(me.id)!
    const rng = ctx.rng(`diplomacy:initiative:${me.id}`)
    if (!rng.chance(0.12 + 0.2 * m.ambition + 0.15 * m.sociability)) continue
    if (considerPacts(ctx, sv, me)) continue
    if (rng.chance(0.5) && considerMarriage(ctx, sv, me)) continue
    if (demandSubmission(ctx, sv, me, warAppetite(ctx, me))) continue
    considerEmbargo(ctx, sv, me)
  }
}

export const diplomacySystem: System = {
  name: 'diplomacy',
  run(ctx) {
    const { w } = ctx
    if (w.relations.size > 0 || w.wars.size > 0) followWars(ctx)
    if (ctx.tick % TICKS_PER_YEAR !== COUNCIL_SEASON) return
    cleanUp(ctx)
    if (ctx.civs().length < 2) { watchIsolation(ctx, undefined); return }
    const sv = survey(ctx)
    meetNeighbours(ctx, sv)
    for (const rel of w.relations) {
      drift(ctx, sv, rel)
      borderIncident(ctx, sv, rel)
    }
    watchIsolation(ctx, sv)
    upholdTreaties(ctx, sv)
    decide(ctx, sv)
  },
  handlers: {
    'diplomacy:expire': (ctx, payload) => {
      let sv: Survey | undefined
      expire(ctx, () => (sv ??= survey(ctx)), Number(payload['treatyId']))
    },
  },
}
