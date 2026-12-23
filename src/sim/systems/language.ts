/**
 * Languages. Phonology, words and names live in ./language/*; this file runs them.
 * Every settlement and every language is visited once a year, a quarter of them each season:
 * dialects drift with distance and isolation, split into daughters, borrow, converge, gain writing and die out.
 */
import type { Settlement, System, World } from '../types.ts'
import { settlementYear, type YearScope } from './language/contact.ts'
import { countSpeakers, languageYear } from './language/life.ts'
import { languageDistance } from './language/lexicon.ts'

export { createLanguage, INTELLIGIBLE } from './language/create.ts'
export { ancestry, BASIC, borrowWord, CORE, languageDistance, word } from './language/lexicon.ts'
export { describeName, familyCustom, familyName, personName, placeName } from './language/names.ts'
export { secondSpeakers, signCount } from './language/life.ts'
export { isUnfitName } from './language/taboo.ts'

/** 0 they understand each other .. 1 no common word, after counting people who speak the other side's language or a shared second one. */
export function speechBarrier(w: World, a: Settlement, b: Settlement): number {
  const d = languageDistance(w, a.languageId, b.languageId)
  if (d === 0) return 0
  const x = a.secondLanguage, y = b.secondLanguage
  const bridge = Math.max(x?.languageId === b.languageId ? x.share : 0, y?.languageId === a.languageId ? y.share : 0, x && y && x.languageId === y.languageId ? Math.min(x.share, y.share) : 0)
  return d * (1 - bridge)
}

export const languageSystem: System = {
  name: 'language',
  run(ctx) {
    const { w } = ctx
    const season = ctx.tick % 4
    const scope: YearScope = { settlements: ctx.settlements(), routes: w.tradeRoutes.filter((r) => r.closedTick < 0), divergence: new Float32Array(w.settlements.nextId), shifts: new Map() }
    for (const l of w.languages) for (const d of l.dialects) scope.divergence[d.settlementId] = d.divergence
    for (const s of scope.settlements) if (s.id % 4 === season) settlementYear(ctx, s, scope)
    // Splits add languages while this runs; those wait for next year.
    for (const l of w.languages.filter((x) => x.endedTick < 0 && x.id % 4 === season)) languageYear(ctx, l, scope)
    countSpeakers(ctx, scope)
  },
}
