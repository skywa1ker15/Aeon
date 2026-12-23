import { FLAG } from '../../constants.ts'
import type { IdeologyAxis, Law, Tech } from '../../constants.ts'
import { clamp01, rateToChance } from '../../core/dmath.ts'
import type { Civ, SimContext } from '../../types.ts'
import { refreshMods } from '../technology.ts'
import { wantsLaw } from './factions.ts'
import { AX, FORMS } from './forms.ts'
import { characterOf } from './leaders.ts'
import type { Character } from './leaders.ts'
import { count, hasLaw, pct, strengthOf } from './polity.ts'
import type { Polity } from './polity.ts'
import { rulerOf } from './regent.ts'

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
  /** The measured condition that made them stop wanting it. */
  whyNot(p: Polity, civ: Civ, c: Character): string
}
const authority = (civ: Civ): number => FORMS[civ.government.kind].authority
const creed = (p: Polity, a: IdeologyAxis): number => p.creed[AX[a]]!
const free = (civ: Civ): boolean => ['republic', 'democracy', 'federation'].includes(civ.government.kind)

/** The first condition that holds, else the heaviest of the reasons that weigh at all, else the fallback. */
function because(musts: readonly [boolean, string][], pulls: readonly [number, string][], fallback: string): string {
  const must = musts.find(([holds]) => holds)
  if (must) return must[1]
  const top = pulls.reduce<readonly [number, string]>((a, b) => (b[0] > a[0] ? b : a), [0.03, fallback])
  return top[1]
}
const tooFew = (p: Polity, limit: number, use: string): [boolean, string] => [p.population < limit, `Only ${p.population} people were left, too few ${use}`]
const lost = (p: Polity, techs: readonly Tech[], what: string): [boolean, string] => [techs.some((t) => !p.has(t)), `${p.civ.name} no longer knew ${what}`]
const poor = (civ: Civ, limit: number, use: string): [boolean, string] => [civ.treasury < limit, `The treasury held only ${Math.max(0, Math.round(civ.treasury))} units of wealth and could not pay ${use}`]
const unwanted = (p: Polity): string => `The rulers of ${p.civ.name} no longer saw a use for it`

const RULES: readonly LawRule[] = [
  {
    law: 'customary_law', text: 'Elders settle disputes by remembered custom',
    want: (_, __, civ) => (hasLaw(civ, 'written_law') ? 0 : 0.7), why: (p) => `${p.population} people in ${p.settlements} settlement${p.settlements > 1 ? 's' : ''} needed shared rules for their disputes`, whyNot: () => 'Written law took its place',
  },
  {
    law: 'written_law', ends: ['customary_law'], text: 'Laws are written down and read in public', importance: 3,
    want: (p) => (p.has('writing') && p.has('law_codes') ? 0.5 + 0.3 * p.literacy + 0.004 * p.officials + 0.1 * p.settlements : 0),
    why: (p) => `${p.settlements} settlements and ${p.population} people had outgrown memory and custom`, whyNot: (p) => because([lost(p, ['writing', 'law_codes'], 'how to write and draw up laws')], [], unwanted(p)),
  },
  {
    law: 'property_rights', text: 'Owners may hold, sell and pass on land and goods under the law',
    want: (p, _, civ) => (hasLaw(civ, 'written_law') ? 0.35 + 0.35 * creed(p, 'market') - 0.35 * creed(p, 'equality') + 3 * p.traderShare + 0.25 * p.prosperity : 0),
    why: (p) => (p.traders > 0 ? `${count(p.traders, 'trader')} and many landholders wanted their goods protected` : `Landholders in ${p.capital.name} wanted their goods protected`), whyNot: (p, civ) => because([[!hasLaw(civ, 'written_law'), 'The written law it rested on was gone']],
      [[0.35 * creed(p, 'equality'), 'More people now put equal shares before private wealth'], [-0.35 * creed(p, 'market'), 'Few people still trusted owners and markets'], [0.25 * (0.4 - p.prosperity), `Times were poor (prosperity ${pct(p.prosperity)}) and few had much to protect`]], unwanted(p)),
  },
  {
    law: 'taxation', text: 'Every household owes a share of its income to the government',
    want: (p, _, civ) => (p.population < 150 ? 0 : 0.25 + 0.35 * authority(civ) + 0.2 * p.war + 3 * p.soldierShare + 0.08 * Math.min(4, p.settlements) + (p.has('currency') ? 0.1 : 0) - 0.4 * p.unrest),
    why: (p, civ) => (p.soldiers + p.officials > 0 ? `${count(p.soldiers, 'soldier')} and ${count(p.officials, 'official')} had to be paid` : `The ${FORMS[civ.government.kind].label} needed stores of its own to govern ${p.population} people`), whyNot: (p, civ) => because([tooFew(p, 150, 'to need a paid government')], [[0.4 * p.unrest, `Unrest had reached ${pct(p.unrest)} and payments made it worse`]],
      `With ${count(p.soldiers, 'soldier')} and ${count(p.officials, 'official')} to pay, the ${FORMS[civ.government.kind].label} could do without it`),
  },
  {
    law: 'conscription', text: 'Adults can be called up to fight',
    want: (p, _, civ) => (p.population < 120 ? 0 : 0.1 + 0.4 * p.war + 0.25 * Math.max(0, -p.fortune) + 0.3 * (p.culture('martial') - 0.4) + 0.2 * creed(p, 'expansion') + 0.15 * authority(civ) - 0.35 * civ.warWeariness),
    why: (p, civ) => (p.warNames[0] ? `${civ.name} needed more fighters for the ${p.warNames[0].replace(/^the /i, '')}` : `${civ.name} kept only ${count(p.soldiers, 'soldier')} among armed neighbours`), whyNot: (p, civ) => because([tooFew(p, 120, 'to call anybody away from the fields')], [[0.35 * civ.warWeariness, `War weariness had reached ${pct(civ.warWeariness)}`], [p.war === 0 ? 0.1 : 0, `${civ.name} was at peace and nobody saw the need any more`]], unwanted(p)),
  },
  {
    law: 'serfdom', text: 'Farming families are bound to the land and its lord',
    want: (p, c, civ) => (!p.has('agriculture') || p.population < 300 || hasLaw(civ, 'abolition') ? 0 : -0.1 + 0.4 * p.culture('hierarchy') + 0.35 * authority(civ) + 0.5 * p.inequality - 0.8 * p.literacy - 0.35 * creed(p, 'equality') - 0.15 * c.empathy),
    why: (p) => `Landowners held most of the wealth (inequality ${p.inequality.toFixed(2)}) and wanted hands that could not leave`, whyNot: (p, civ, c) => because([lost(p, ['agriculture'], 'how to farm'), tooFew(p, 300, 'for lords and bound families')],
      [[0.8 * p.literacy, `${pct(p.literacy)} of adults could read and few still defended it`], [0.35 * creed(p, 'equality'), 'More people now held that all are equal'], [0.5 * (0.35 - p.inequality), `Land had come into many hands (inequality ${p.inequality.toFixed(2)})`], [0.15 * (c.empathy - 0.5), `The rulers of ${civ.name} pitied the bound families`]], unwanted(p)),
  },
  {
    law: 'slavery', text: 'Captives and debtors can be owned',
    want: (p, c, civ) => (hasLaw(civ, 'abolition') || p.population < 150 ? 0 : (p.captives > 0 ? 0.35 : 0.1) + 0.3 * p.culture('hierarchy') + 0.2 * p.culture('martial') + 0.1 * authority(civ) - 0.35 * c.empathy - 0.4 * creed(p, 'equality') - 0.5 * p.literacy),
    why: (p, civ) => (p.captives > 0 ? `${civ.name} held ${count(p.captives, 'captive')} from its wars` : 'Powerful families wanted labour they did not have to pay'), whyNot: (p, civ, c) => because([tooFew(p, 150, 'to keep others in bondage')],
      [[p.captives === 0 ? 0.25 : 0, 'No captives were left to hold'], [0.5 * p.literacy, `${pct(p.literacy)} of adults could read and few still defended it`], [0.4 * creed(p, 'equality'), 'More people now held that all are equal'], [0.35 * (c.empathy - 0.5), `The rulers of ${civ.name} pitied those in bondage`]], unwanted(p)),
  },
  {
    law: 'abolition', ends: ['serfdom', 'slavery'], text: 'No person may be owned or bound to the land', importance: 3,
    want: (p, c, civ) => (!hasLaw(civ, 'serfdom') && !hasLaw(civ, 'slavery') ? (hasLaw(civ, 'abolition') ? 0.8 : 0) : -0.05 + 0.7 * p.literacy + 0.45 * creed(p, 'equality') + 0.3 * c.empathy + 0.3 * p.unrest + 0.15 * p.culture('openness')),
    why: (p, civ) => `${pct(p.unrest)} unrest and ${pct(p.literacy)} literacy made ${hasLaw(civ, 'slavery') ? 'slavery' : 'serfdom'} hard to defend`, whyNot: (p) => unwanted(p),
  },
  {
    law: 'religious_freedom', ends: ['state_religion'], text: 'Everyone may worship as they choose',
    want: (p, _, civ) => (p.adults.length < 80 || civ.government.kind === 'theocracy' ? 0 : -0.05 + 0.9 * (1 - p.faithShare) * p.culture('openness') + 0.35 * p.literacy + 0.3 * p.culture('openness') - 0.4 * creed(p, 'faith')),
    why: (p) => `Only ${pct(p.faithShare)} of adults shared one faith`, whyNot: (p, civ) => because([[civ.government.kind === 'theocracy', `${civ.name} was now ruled by its clergy`], [p.adults.length < 80, `Only ${p.adults.length} adults were left, and they settled such matters among themselves`]],
      [[p.faithShare - 0.5, `${pct(p.faithShare)} of adults now shared one faith`], [0.4 * creed(p, 'faith'), 'More people now wanted faith to guide the law']], unwanted(p)),
  },
  {
    law: 'state_religion', ends: ['religious_freedom'], text: 'The government keeps one official faith',
    want: (p, _, civ) => (!civ.religionId || p.faithShare < 0.4 ? 0 : civ.government.kind === 'theocracy' ? 1 : -0.25 + 0.5 * p.faithShare + 0.45 * p.culture('spirituality') + 0.2 * authority(civ) + 0.3 * creed(p, 'faith') - 0.5 * p.literacy),
    why: (p) => `${pct(p.faithShare)} of adults followed the same faith${p.priests ? ` and ${count(p.priests, 'priest')} served it` : ''}`, whyNot: (p, civ) => because([[!civ.religionId, `${civ.name} no longer followed any one faith`], [p.faithShare < 0.4, `Only ${pct(p.faithShare)} of adults still followed it`]],
      [[0.5 * (0.75 - p.faithShare), `Only ${pct(p.faithShare)} of adults still followed it`], [0.45 * (0.4 - p.culture('spirituality')), `Rites and temples meant little to most people of ${civ.name}`], [0.5 * p.literacy, `${pct(p.literacy)} of adults could read and judged matters of faith for themselves`], [-0.3 * creed(p, 'faith'), 'Fewer people wanted faith to guide the law']], unwanted(p)),
  },
  {
    law: 'public_education', text: 'The treasury pays teachers and children may attend school', importance: 3,
    want: (p, _, civ) => (!p.has('schooling') || civ.treasury < 5 ? 0 : 0.2 + 0.4 * p.culture('learning') + 0.6 * p.literacy + 4 * (p.scholars / Math.max(1, p.adults.length)) + (free(civ) ? 0.1 : 0) - 0.3 * p.crisis),
    why: (p) => `${count(p.scholars, 'scholar')} could teach and ${pct(1 - p.literacy)} of adults could not read`, whyNot: (p, civ) => because([lost(p, ['schooling'], 'how to run a school'), poor(civ, 5, 'teachers')],
      [[0.3 * p.crisis, `A crisis in ${civ.name} took all the attention and money there was`], [p.scholars === 0 ? 0.1 : 0, 'No scholar was left to teach']], unwanted(p)),
  },
  {
    law: 'public_health', text: 'The treasury pays healers and keeps streets and wells clean',
    want: (p, c, civ) => ((!p.has('sanitation') && !p.has('germ_theory')) || civ.treasury < 5 ? 0 : 0.3 + 0.35 * p.literacy + 0.2 * c.empathy + 0.15 * creed(p, 'equality') + (p.has('germ_theory') ? 0.2 : 0)),
    why: (p) => `Physicians traced sickness in ${p.capital.name} to filth and bad water`, whyNot: (p, civ) => because([[!p.has('sanitation') && !p.has('germ_theory'), `${civ.name} no longer knew how filth and sickness are linked`], poor(civ, 5, 'healers')], [[-0.15 * creed(p, 'equality'), 'More people now saw health as the business of each family']], unwanted(p)),
  },
  {
    law: 'free_trade', ends: ['protectionism'], text: 'Goods cross the borders without duties',
    want: (p) => (!p.has('currency') ? 0 : 0.25 + 0.45 * creed(p, 'market') + 5 * p.traderShare + 0.3 * (p.culture('openness') - 0.4) - 0.25 * p.war),
    why: (p) => (p.traders > 0 ? `${count(p.traders, 'trader')} pressed for open markets` : `Families in ${p.capital.name} depended on goods from abroad`), whyNot: (p) => because([lost(p, ['currency'], 'the use of money')],
      [[0.25 * p.war, 'War had made open borders dangerous'], [-0.45 * creed(p, 'market'), 'Few people still trusted merchants and markets'], [p.traders < 3 ? 0.08 : 0, `Only ${count(p.traders, 'trader')} still gained from it`]], unwanted(p)),
  },
  {
    law: 'protectionism', ends: ['free_trade'], text: 'Foreign goods pay heavy duties',
    want: (p, _, civ) => (!p.has('currency') ? 0 : 0.15 - 0.4 * creed(p, 'market') + 0.3 * (0.5 - p.culture('openness')) + (civ.growth < -0.02 ? 0.35 : 0) + 0.25 * p.war),
    why: (p, civ) => (civ.growth < -0.02 ? `Output had fallen ${pct(-civ.growth)} in a year` : p.war > 0 ? 'War had made foreign supplies unsafe' : 'People distrusted foreign goods and merchants'), whyNot: (p, civ) => because([lost(p, ['currency'], 'the use of money')],
      [[0.4 * creed(p, 'market'), 'More people now wanted open markets'], [0.3 * (p.culture('openness') - 0.5), 'People had grown used to foreign goods and merchants'], [civ.growth >= 0 ? 0.08 : 0, 'Output was no longer falling']], unwanted(p)),
  },
  {
    law: 'universal_suffrage', text: 'Every adult may vote', importance: 3,
    want: (p, _, civ) => (!free(civ) ? 0 : -0.05 + 0.75 * p.literacy + 0.4 * creed(p, 'equality') - 0.3 * creed(p, 'authority') + 0.2 * (1 - p.culture('hierarchy'))),
    why: (p) => `${pct(p.literacy)} of adults could read and those without property demanded a vote`, whyNot: (p, civ) => because([[!free(civ), `The ${FORMS[civ.government.kind].label} did not answer to voters`]],
      [[0.3 * creed(p, 'authority'), 'More people now wanted one firm hand'], [-0.4 * creed(p, 'equality'), 'Fewer people held that all are equal'], [0.75 * (0.4 - p.literacy), `Only ${pct(p.literacy)} of adults could read`]], unwanted(p)),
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
    whyNot: (p, civ) => because([tooFew(p, 150, 'to police what neighbours say'), [free(civ), `The ${FORMS[civ.government.kind].label} lived by open debate`]], [], `The government had ${pct(civ.government.legitimacy)} legitimacy and no longer feared open criticism`),
  },
  {
    law: 'forest_protection', text: 'Felling in the remaining woods is limited',
    want: (p) => (p.population < 150 ? 0 : 1.6 * (0.3 - p.forest) + 0.45 * p.culture('nature_reverence') + 0.45 * creed(p, 'ecology')),
    why: (p) => `Only ${pct(p.forest)} forest cover was left around the settlements`, whyNot: (p) => because([tooFew(p, 150, 'to harm the woods')], [[p.forest - 0.25, `Forest covered ${pct(p.forest)} of the land around the settlements again`], [-0.45 * creed(p, 'ecology'), 'People put timber and fields before the woods']], unwanted(p)),
  },
  {
    law: 'labour_rights', text: 'Working hours are limited and workers may organise',
    want: (p, c, civ) => (!p.has('factories') ? 0 : 0.05 + 0.4 * creed(p, 'equality') + 0.45 * p.unrest + 0.3 * p.literacy + 0.15 * c.empathy + (free(civ) ? 0.15 : 0)),
    why: (p) => `Factory workers were restless (unrest ${pct(p.unrest)})`, whyNot: (p) => because([lost(p, ['factories'], 'how to run factories')], [[-0.4 * creed(p, 'equality'), 'Fewer people held that all are equal'], [0.45 * (0.2 - p.unrest), `Workers were quiet (unrest ${pct(p.unrest)}) and owners pressed for longer hours`]], unwanted(p)),
  },
  {
    law: 'land_reform', text: 'Large holdings are broken up and shared out', importance: 3,
    want: (p, c) => (!p.has('agriculture') || p.population < 200 ? 0 : 1.1 * (p.inequality - 0.35) + 0.45 * creed(p, 'equality') + 0.25 * p.unrest + 0.2 * (c.empathy - 0.5)),
    why: (p) => `A few families held most of the land and wealth (inequality ${p.inequality.toFixed(2)})`, whyNot: (p) => because([lost(p, ['agriculture'], 'how to farm'), tooFew(p, 200, 'to quarrel over land')], [[0.45 - p.inequality, `Holdings had evened out (inequality ${p.inequality.toFixed(2)})`], [-0.45 * creed(p, 'equality'), 'Fewer people held that all are equal']], unwanted(p)),
  },
  {
    law: 'welfare', text: 'The treasury supports the poor, the old and the sick',
    want: (p, c, civ) => (!p.has('bureaucracy') || !p.has('currency') || civ.treasury < 10 ? 0 : 0.05 + 0.4 * creed(p, 'equality') + 0.3 * p.culture('collectivism') + 0.3 * p.literacy + 0.15 * c.empathy + (free(civ) ? 0.1 : 0)),
    why: (p) => `Inequality stood at ${p.inequality.toFixed(2)} and the treasury could afford relief`, whyNot: (p, civ) => because([lost(p, ['bureaucracy', 'currency'], 'how to run a treasury and its offices'), poor(civ, 10, 'relief')],
      [[-0.4 * creed(p, 'equality'), 'Fewer people held that all are equal'], [0.3 * (0.5 - p.culture('collectivism')), 'More people now expected each family to look after itself']], unwanted(p)),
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
  if (p.population < 400 || ctx.tick - since < 160) {
    // Too small a matter for a line of its own: it is noted where the law began.
    const passed = ctx.w.history.recent.findLast((e) => e.type === 'law' && e.tick === since && e.civs[0] === civ.id && e.data?.['law'] === law)
    if (passed) ctx.consequence(passed.id, `Given up in year ${ctx.year}. ${cause}`)
    return
  }
  ctx.emit({
    type: 'law', importance: 1, title: `${civ.name} ended ${LABEL(law)}`, description: `${civ.name} gave up ${LABEL(law)} after ${Math.round((ctx.tick - since) / 4)} years.`,
    cause, cell: p.capital.cell, people: [civ.leaderId], settlements: [p.capital.id], civs: [civ.id], data: { law },
  })
}

/** At most one change a year: the law most wanted and missing, or the least wanted one in force. */
export function legislate(ctx: SimContext, p: Polity): void {
  const { civ } = p
  if (civ.government.kind === 'anarchy') return
  const c = characterOf(ctx.w, rulerOf(ctx.w, civ))
  const rng = ctx.rng(`politics:law:${civ.id}`)
  // Rulers who welcome change, and free assemblies, legislate faster. A council or a parliament that meets has the bills ready.
  const pace = 0.25 * (0.4 + c.openness + 0.5 * c.skill) * (free(civ) ? 1.4 : 1) * (1 + 0.2 * strengthOf(civ, 'council') + 0.4 * strengthOf(civ, 'parliament'))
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
  } else if (repeal) repealLaw(ctx, p, repeal.law, repeal.whyNot(p, civ, c))
}
