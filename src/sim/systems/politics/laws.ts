import { FLAG } from '../../constants.ts'
import type { IdeologyAxis, Law } from '../../constants.ts'
import { clamp01, rateToChance } from '../../core/dmath.ts'
import type { Civ, SimContext } from '../../types.ts'
import { refreshMods } from '../technology.ts'
import { wantsLaw } from './factions.ts'
import { AX, FORMS } from './forms.ts'
import { characterOf } from './leaders.ts'
import type { Character } from './leaders.ts'
import { count, hasLaw, pct } from './polity.ts'
import type { Polity } from './polity.ts'

interface LawRule {
  law: Law
  /** Laws that end when this one is passed. */
  ends?: Law[]
  /** What the law does, in words. */
  text: string
  importance?: 2 | 3
  /** 0..1 desire of the rulers; passed above 0.55, repealed below 0.3. */
  want(p: Polity, c: Character, civ: Civ): number
  /** The measured condition that makes them want it. */
  why(p: Polity, civ: Civ): string
  /** Why a repeal happens. */
  whyNot(p: Polity, civ: Civ): string
}
const authority = (civ: Civ): number => FORMS[civ.government.kind].authority
const creed = (p: Polity, a: IdeologyAxis): number => p.creed[AX[a]]!
const free = (civ: Civ): boolean => ['republic', 'democracy', 'federation'].includes(civ.government.kind)

const RULES: readonly LawRule[] = [
  {
    law: 'customary_law', text: 'Elders settle disputes by remembered custom',
    want: (_, __, civ) => (hasLaw(civ, 'written_law') ? 0 : 0.7), why: (p) => `${p.population} people in ${p.settlements} settlement${p.settlements > 1 ? 's' : ''} needed shared rules for their disputes`, whyNot: () => 'Written law took its place',
  },
  {
    law: 'written_law', ends: ['customary_law'], text: 'Laws are written down and read in public', importance: 3,
    want: (p) => (p.has('writing') && p.has('law_codes') ? 0.5 + 0.3 * p.literacy + 0.004 * p.officials + 0.1 * p.settlements : 0),
    why: (p) => `${p.settlements} settlements and ${p.population} people had outgrown memory and custom`, whyNot: () => 'Nobody was left who could read the laws',
  },
  {
    law: 'property_rights', text: 'Owners may hold, sell and pass on land and goods under the law',
    want: (p, _, civ) => (hasLaw(civ, 'written_law') ? 0.35 + 0.35 * creed(p, 'market') - 0.35 * creed(p, 'equality') + 3 * p.traderShare + 0.25 * p.prosperity : 0),
    why: (p) => (p.traders > 0 ? `${count(p.traders, 'trader')} and many landholders wanted their goods protected` : `Landholders in ${p.capital.name} wanted their goods protected`), whyNot: () => 'Opinion turned against private wealth',
  },
  {
    law: 'taxation', text: 'Every household owes a share of its income to the government',
    want: (p, _, civ) => (p.population < 150 ? 0 : 0.25 + 0.35 * authority(civ) + 0.2 * p.war + 3 * p.soldierShare + 0.08 * Math.min(4, p.settlements) + (p.has('currency') ? 0.1 : 0) - 0.4 * p.unrest),
    why: (p, civ) => (p.soldiers + p.officials > 0 ? `${count(p.soldiers, 'soldier')} and ${count(p.officials, 'official')} had to be paid` : `The ${FORMS[civ.government.kind].label} needed stores of its own to govern ${p.population} people`), whyNot: (p) => `Unrest over payments had reached ${pct(p.unrest)}`,
  },
  {
    law: 'conscription', text: 'Adults can be called up to fight',
    want: (p, _, civ) => (p.population < 120 ? 0 : 0.1 + 0.4 * p.war + 0.25 * Math.max(0, -p.fortune) + 0.3 * (p.culture('martial') - 0.4) + 0.2 * creed(p, 'expansion') + 0.15 * authority(civ) - 0.35 * civ.warWeariness),
    why: (p, civ) => (p.warNames[0] ? `${civ.name} needed more fighters for the ${p.warNames[0].replace(/^the /i, '')}` : `${civ.name} kept only ${count(p.soldiers, 'soldier')} among armed neighbours`), whyNot: (p, civ) => (p.war === 0 ? 'The wars it was meant for were over' : `War weariness had reached ${pct(civ.warWeariness)}`),
  },
  {
    law: 'serfdom', text: 'Farming families are bound to the land and its lord',
    want: (p, c, civ) => (!p.has('agriculture') || p.population < 300 || hasLaw(civ, 'abolition') ? 0 : -0.1 + 0.4 * p.culture('hierarchy') + 0.35 * authority(civ) + 0.5 * p.inequality - 0.8 * p.literacy - 0.35 * creed(p, 'equality') - 0.15 * c.empathy),
    why: (p) => `Landowners held most of the wealth (inequality ${p.inequality.toFixed(2)}) and wanted hands that could not leave`, whyNot: (p) => `Few still defended it, with ${pct(p.literacy)} of adults able to read`,
  },
  {
    law: 'slavery', text: 'Captives and debtors can be owned',
    want: (p, c, civ) => (hasLaw(civ, 'abolition') || p.population < 150 ? 0 : (p.captives > 0 ? 0.35 : 0.1) + 0.3 * p.culture('hierarchy') + 0.2 * p.culture('martial') + 0.1 * authority(civ) - 0.35 * c.empathy - 0.4 * creed(p, 'equality') - 0.5 * p.literacy),
    why: (p, civ) => (p.captives > 0 ? `${civ.name} held ${count(p.captives, 'captive')} from its wars` : 'Powerful families wanted labour they did not have to pay'), whyNot: (p) => (p.captives === 0 ? 'No captives were left to hold' : 'Most people had turned against it'),
  },
  {
    law: 'abolition', ends: ['serfdom', 'slavery'], text: 'No person may be owned or bound to the land', importance: 3,
    want: (p, c, civ) => (!hasLaw(civ, 'serfdom') && !hasLaw(civ, 'slavery') ? (hasLaw(civ, 'abolition') ? 0.8 : 0) : -0.05 + 0.7 * p.literacy + 0.45 * creed(p, 'equality') + 0.3 * c.empathy + 0.3 * p.unrest + 0.15 * p.culture('openness')),
    why: (p, civ) => `${pct(p.unrest)} unrest and ${pct(p.literacy)} literacy made ${hasLaw(civ, 'slavery') ? 'slavery' : 'serfdom'} hard to defend`, whyNot: () => 'Its enemies gained power',
  },
  {
    law: 'religious_freedom', ends: ['state_religion'], text: 'Everyone may worship as they choose',
    want: (p, _, civ) => (p.adults.length < 80 || civ.government.kind === 'theocracy' ? 0 : -0.05 + 0.9 * (1 - p.faithShare) * p.culture('openness') + 0.35 * p.literacy + 0.3 * p.culture('openness') - 0.4 * creed(p, 'faith')),
    why: (p) => `Only ${pct(p.faithShare)} of adults shared one faith`, whyNot: (p) => `${pct(p.faithShare)} of adults now shared the ruling faith`,
  },
  {
    law: 'state_religion', ends: ['religious_freedom'], text: 'The government keeps one official faith',
    want: (p, _, civ) => (!civ.religionId || p.faithShare < 0.4 ? 0 : civ.government.kind === 'theocracy' ? 1 : -0.25 + 0.5 * p.faithShare + 0.45 * p.culture('spirituality') + 0.2 * authority(civ) + 0.3 * creed(p, 'faith') - 0.5 * p.literacy),
    why: (p) => `${pct(p.faithShare)} of adults followed the same faith${p.priests ? ` and ${count(p.priests, 'priest')} served it` : ''}`, whyNot: (p) => `Only ${pct(p.faithShare)} of adults still followed it`,
  },
  {
    law: 'public_education', text: 'The treasury pays teachers and children may attend school', importance: 3,
    want: (p, _, civ) => (!p.has('schooling') || civ.treasury < 5 ? 0 : 0.2 + 0.4 * p.culture('learning') + 0.6 * p.literacy + 4 * (p.scholars / Math.max(1, p.adults.length)) + (free(civ) ? 0.1 : 0) - 0.3 * p.crisis),
    why: (p) => `${count(p.scholars, 'scholar')} could teach and ${pct(1 - p.literacy)} of adults could not read`, whyNot: () => 'The treasury could no longer pay teachers',
  },
  {
    law: 'public_health', text: 'The treasury pays healers and keeps streets and wells clean',
    want: (p, c, civ) => ((!p.has('sanitation') && !p.has('germ_theory')) || civ.treasury < 5 ? 0 : 0.3 + 0.35 * p.literacy + 0.2 * c.empathy + 0.15 * creed(p, 'equality') + (p.has('germ_theory') ? 0.2 : 0)),
    why: (p) => `Physicians traced sickness in ${p.capital.name} to filth and bad water`, whyNot: () => 'The treasury could no longer pay for it',
  },
  {
    law: 'free_trade', ends: ['protectionism'], text: 'Goods cross the borders without duties',
    want: (p) => (!p.has('currency') ? 0 : 0.25 + 0.45 * creed(p, 'market') + 5 * p.traderShare + 0.3 * (p.culture('openness') - 0.4) - 0.25 * p.war),
    why: (p) => (p.traders > 0 ? `${count(p.traders, 'trader')} pressed for open markets` : `Families in ${p.capital.name} depended on goods from abroad`), whyNot: () => 'Home producers were losing out to foreign goods',
  },
  {
    law: 'protectionism', ends: ['free_trade'], text: 'Foreign goods pay heavy duties',
    want: (p, _, civ) => (!p.has('currency') ? 0 : 0.15 - 0.4 * creed(p, 'market') + 0.3 * (0.5 - p.culture('openness')) + (civ.growth < -0.02 ? 0.35 : 0) + 0.25 * p.war),
    why: (p, civ) => (civ.growth < -0.02 ? `Output had fallen ${pct(-civ.growth)} in a year` : p.war > 0 ? 'War had made foreign supplies unsafe' : 'People distrusted foreign goods and merchants'), whyNot: () => 'Trade had recovered and merchants wanted open markets',
  },
  {
    law: 'universal_suffrage', text: 'Every adult may vote', importance: 3,
    want: (p, _, civ) => (!free(civ) ? 0 : -0.05 + 0.75 * p.literacy + 0.4 * creed(p, 'equality') - 0.3 * creed(p, 'authority') + 0.2 * (1 - p.culture('hierarchy'))),
    why: (p) => `${pct(p.literacy)} of adults could read and those without property demanded a vote`, whyNot: () => 'The government no longer answers to voters',
  },
  {
    law: 'censorship', text: 'Speech and writing against the government are punished',
    want: (p, c, civ) => {
      const radicals = civ.factions.reduce((n, f) => n + (f.leaderId === civ.leaderId ? 0 : f.support * f.radical), 0)
      return p.population < 150 ? 0 : -0.1 + 0.55 * authority(civ) + 1.1 * radicals + 0.25 * (0.6 - civ.government.legitimacy) + (p.has('printing') ? 0.1 : 0) - 0.25 * c.openness - 0.3 * p.culture('openness') - (free(civ) ? 0.35 : 0)
    },
    why: (p, civ) => {
      const f = [...civ.factions].sort((a, b) => b.support * b.radical - a.support * a.radical || a.id - b.id)[0]
      return f ? `${f.name}, backed by ${pct(f.support)} of adults, spoke openly against the government` : `The government had only ${pct(civ.government.legitimacy)} legitimacy and feared criticism in ${p.capital.name}`
    },
    whyNot: () => 'The government no longer feared open criticism',
  },
  {
    law: 'forest_protection', text: 'Felling in the remaining woods is limited',
    want: (p) => (p.population < 150 ? 0 : 1.6 * (0.3 - p.forest) + 0.45 * p.culture('nature_reverence') + 0.45 * creed(p, 'ecology')),
    why: (p) => `Only ${pct(p.forest)} forest cover was left around the settlements`, whyNot: (p) => `Woods had recovered to ${pct(p.forest)} cover and people needed timber`,
  },
  {
    law: 'labour_rights', text: 'Working hours are limited and workers may organise',
    want: (p, c, civ) => (!p.has('factories') ? 0 : 0.05 + 0.4 * creed(p, 'equality') + 0.45 * p.unrest + 0.3 * p.literacy + 0.15 * c.empathy + (free(civ) ? 0.15 : 0)),
    why: (p) => `Factory workers were restless (unrest ${pct(p.unrest)})`, whyNot: () => 'Owners regained the upper hand',
  },
  {
    law: 'land_reform', text: 'Large holdings are broken up and shared out', importance: 3,
    want: (p, c) => (!p.has('agriculture') || p.population < 200 ? 0 : 1.1 * (p.inequality - 0.35) + 0.45 * creed(p, 'equality') + 0.25 * p.unrest + 0.2 * (c.empathy - 0.5)),
    why: (p) => `A few families held most of the land and wealth (inequality ${p.inequality.toFixed(2)})`, whyNot: (p) => `Holdings had evened out (inequality ${p.inequality.toFixed(2)})`,
  },
  {
    law: 'welfare', text: 'The treasury supports the poor, the old and the sick',
    want: (p, c, civ) => (!p.has('bureaucracy') || !p.has('currency') || civ.treasury < 10 ? 0 : 0.05 + 0.4 * creed(p, 'equality') + 0.3 * p.culture('collectivism') + 0.3 * p.literacy + 0.15 * c.empathy + (free(civ) ? 0.1 : 0)),
    why: (p) => `Inequality stood at ${p.inequality.toFixed(2)} and the treasury could afford relief`, whyNot: () => 'The treasury was empty',
  },
]

/** Takes wealth above three times the average and shares part of it among the poorest half. Total wealth is unchanged. */
export function redistribute(ctx: SimContext, p: Polity, share: number): number {
  const wealth = ctx.w.people.wealth
  const line = p.meanWealth * 3
  let taken = 0
  for (const r of p.adults) if (wealth[r]! > line) { const x = (wealth[r]! - line) * share; wealth[r]! -= x; taken += x }
  const poor = p.adults.filter((r) => wealth[r]! < p.meanWealth * 0.6)
  if (poor.length === 0 || taken === 0) return 0
  for (const r of poor) wealth[r]! += taken / poor.length
  return taken
}

const LABEL = (law: Law): string => law.replaceAll('_', ' ')

export function passLaw(ctx: SimContext, p: Polity, law: Law, cause: string, causes: number[] = []): number {
  const { civ } = p
  const rule = RULES.find((r) => r.law === law)!
  const ended = civ.laws.filter((l) => rule.ends?.includes(l.law)).map((l) => LABEL(l.law))
  civ.laws = civ.laws.filter((l) => !rule.ends?.includes(l.law))
  civ.laws.push({ law, sinceTick: ctx.tick })
  const consequences = ended.length ? [`Ended ${ended.join(' and ')}`] : []
  if (law === 'land_reform') {
    const moved = redistribute(ctx, p, 0.5)
    if (moved > 0) consequences.push(`Moved ${Math.round(moved)} units of wealth from the richest families to the poorest`)
  }
  if (law === 'abolition') for (const r of p.adults) ctx.w.people.flags[r]! &= ~FLAG.captive
  for (const s of p.members) refreshMods(ctx, s, civ)
  const leader = civ.leaders.at(-1)
  // What many states already have is no longer remarkable when a small one follows; the law stands in its books either way.
  if (p.population < 400 && !rule.importance && ctx.civs().some((c) => c !== civ && hasLaw(c, law))) return 0
  return ctx.emit({
    type: 'law', importance: p.population < 200 ? 1 : (rule.importance ?? 2), title: `${civ.name} adopted ${LABEL(law)}`,
    description: `${rule.text}. ${leader && leader.toTick < 0 ? `The law was passed under ${leader.name}.` : 'The settlements agreed on it without a ruler.'}`,
    cause, causes, cell: p.capital.cell, people: [civ.leaderId], settlements: [p.capital.id], civs: [civ.id], consequences, data: { law },
  })
}
function repealLaw(ctx: SimContext, p: Polity, law: Law, cause: string): void {
  const { civ } = p
  const since = civ.laws.find((l) => l.law === law)!.sinceTick
  civ.laws = civ.laws.filter((l) => l.law !== law)
  for (const s of p.members) refreshMods(ctx, s, civ)
  if (p.population < 400 || ctx.tick - since < 160) return
  ctx.emit({
    type: 'law', importance: 1, title: `${civ.name} ended ${LABEL(law)}`, description: `${civ.name} gave up ${LABEL(law)} after ${Math.round((ctx.tick - since) / 4)} years.`,
    cause, cell: p.capital.cell, people: [civ.leaderId], settlements: [p.capital.id], civs: [civ.id], data: { law },
  })
}

/** At most one change a year: the law most wanted and missing, or the least wanted one in force. */
export function legislate(ctx: SimContext, p: Polity): void {
  const { civ } = p
  if (civ.government.kind === 'anarchy') return
  const c = characterOf(ctx.w, civ.leaderId)
  const rng = ctx.rng(`politics:law:${civ.id}`)
  // Rulers who welcome change, and free assemblies, legislate faster.
  const pace = 0.25 * (0.4 + c.openness + 0.5 * c.skill) * (free(civ) ? 1.4 : 1)
  if (!rng.chance(rateToChance(pace, 1))) return
  let pass: LawRule | undefined, passBy = 0.55, repeal: LawRule | undefined, repealBy = 0.3
  for (const r of RULES) {
    const held = civ.laws.find((l) => l.law === r.law)
    const base = r.want(p, c, civ)
    const want = base <= 0 ? base : clamp01(base + wantsLaw(civ, r.law))
    if (!held && want > passBy) { pass = r; passBy = want }
    else if (held && want < repealBy && ctx.tick - held.sinceTick > 60) { repeal = r; repealBy = want }
  }
  if (pass) {
    const backer = civ.factions.find((f) => f.support > 0.1 && wantsLaw({ factions: [f] }, pass.law) > 0)
    const cause = pass.why(p, civ)
    passLaw(ctx, p, pass.law, backer ? `${cause}, and ${backer.name} pressed for it` : cause, p.warNames.length && pass.law === 'conscription' ? p.warEvents : p.hardship)
  } else if (repeal) repealLaw(ctx, p, repeal.law, repeal.whyNot(p, civ))
}
