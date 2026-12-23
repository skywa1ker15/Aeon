/** Owner powers over what people know how to do. */
import { TECH_INDEX, TECHS } from '../constants.ts'
import type { Tech } from '../constants.ts'
import { nounOf } from '../systems/techdefs.ts'
import { grantTech, hasTech, refreshMods, removeTech, TECH_DEFS } from '../systems/technology.ts'
import type { Settlement, World } from '../types.ts'
import { CAUSE, membersOf, OWNER, pick, plural, Refusal, select, sentence, settlementOf, toggle, words, type Params, type Power } from './power.ts'

const SCOPES = ['this settlement', 'its whole civilization', 'the whole world'] as const

function reach(w: World, p: Params): Settlement[] {
  const s = settlementOf(w, p)
  if (p['scope'] === SCOPES[2]) return w.settlements.filter((x) => x.endedTick < 0 && x.population > 0)
  return p['scope'] === SCOPES[1] && s.civId ? membersOf(w, s.civId) : [s]
}
const nameOf = (tech: Tech): string => TECH_DEFS[TECH_INDEX[tech]] ? nounOf(TECH_DEFS[TECH_INDEX[tech]]) : words(tech)

/** The technique and whatever it rests on that the settlement lacks, simplest first. Of several possible roots the one with least to learn is chosen. */
function lessons(s: Settlement, tech: Tech, seen: ReadonlySet<Tech> = new Set()): Tech[] {
  if (hasTech(s, tech)) return []
  const path = new Set(seen).add(tech), out: Tech[] = []
  for (const options of TECH_DEFS[TECH_INDEX[tech]]?.requires ?? []) {
    if (options.some((t) => hasTech(s, t) || out.includes(t))) continue
    const ways = options.filter((t) => !path.has(t)).map((t) => lessons(s, t, path)).sort((x, y) => x.length - y.length)
    for (const t of ways[0] ?? []) if (!out.includes(t)) out.push(t)
  }
  return [...out, tech]
}

export const KNOWLEDGE_POWERS: Power[] = [
  {
    spec: {
      kind: 'grant_technology', label: 'Grant a technology', group: 'technology', description: 'Teaches a technique to people who do not have it yet; from there it spreads or is lost like any other knowledge.',
      params: [pick('settlement', 'Settlement'), select('technology', 'Technology', TECHS, 'agriculture'), select('scope', 'Who learns it', SCOPES), toggle('foundations', 'Also teach what it builds on', true)],
    },
    check(w, p) {
      const places = reach(w, p)
      if (places.every((s) => s.population === 0)) return 'nobody lives there'
      return places.some((s) => s.population > 0 && !hasTech(s, p['technology'] as Tech)) ? null : `${nameOf(p['technology'] as Tech)} is already practised there`
    },
    run(a) {
      const tech = a.text('technology') as Tech, home = settlementOf(a.w, a.params)
      const learners = reach(a.w, a.params).filter((s) => s.population > 0 && !hasTech(s, tech))
      const taught = new Set<Tech>()
      for (const s of learners) {
        for (const t of a.flag('foundations') ? lessons(s, tech) : [tech]) {
          grantTech(a.ctx, s, t, `Revealed by ${OWNER}`, 0, a.causes)
          taught.add(t)
        }
        if (!hasTech(s, tech)) throw new Refusal(`the people of ${s.name} could not learn ${nameOf(tech)}`)
        refreshMods(a.ctx, s, a.w.civs.get(s.civId))
      }
      const also = [...taught].filter((t) => t !== tech).map(nameOf)
      return {
        title: `${home.name} was taught ${nameOf(tech)}`, importance: 3, cell: home.cell, settlements: learners.slice(0, 20).map((s) => s.id), civs: learners.map((s) => s.civId), data: { technology: tech, settlements: learners.length },
        result: `${plural(learners.length, 'settlement')} now ${learners.length === 1 ? 'practises' : 'practise'} ${nameOf(tech)}${also.length > 0 ? `, together with what it builds on: ${also.join(', ')}` : ''}.`,
      }
    },
  },
  {
    spec: {
      kind: 'remove_technology', label: 'Remove a technology', group: 'technology', description: 'Makes people forget a technique; they can discover it again later.',
      params: [pick('settlement', 'Settlement'), select('technology', 'Technology', TECHS, 'agriculture'), select('scope', 'Who forgets it', SCOPES)], destructive: true,
    },
    check: (w, p) => (reach(w, p).some((s) => hasTech(s, p['technology'] as Tech)) ? null : `${nameOf(p['technology'] as Tech)} is not practised there`),
    run(a) {
      const tech = a.text('technology') as Tech, home = settlementOf(a.w, a.params)
      const losers = reach(a.w, a.params).filter((s) => hasTech(s, tech))
      for (const s of losers) {
        removeTech(a.ctx, s, tech, CAUSE)
        if (hasTech(s, tech)) throw new Refusal(`${s.name} did not forget ${nameOf(tech)}`)
        refreshMods(a.ctx, s, a.w.civs.get(s.civId))
      }
      return {
        title: `${sentence(nameOf(tech))} was forgotten in ${losers.length === 1 ? losers[0]!.name : `${losers.length} settlements`}`, importance: 3, cell: home.cell, settlements: losers.slice(0, 20).map((s) => s.id), civs: losers.map((s) => s.civId),
        data: { technology: tech, settlements: losers.length }, result: `${plural(losers.length, 'settlement')} lost ${nameOf(tech)}. Anything that depends on it stops working there.`,
      }
    },
  },
]
