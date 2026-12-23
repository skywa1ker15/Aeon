/** What sort of polity a civ is, judged from its size, peoples, government and administration. */
import type { Civ, Settlement, SimContext } from '../../types.ts'
import type { CivKind, GovernmentKind } from '../../constants.ts'
import { hasTech } from '../technology.ts'
import { fmt, headcount, isTownlike, kindName, listing, plural, recentCause } from './shared.ts'

const CROWNED: readonly GovernmentKind[] = ['monarchy', 'autocracy', 'theocracy', 'military_rule']
const LOOSE: readonly GovernmentKind[] = ['tribal_council', 'federation', 'anarchy']

export interface Shape { people: number; places: number; peoples: number; biggest: Settlement | undefined; written: boolean; administered: boolean; /** Share of the people in permanent places. */ settled: number }
export function shapeOf(civ: Civ, list: readonly Settlement[]): Shape {
  const people = headcount(list)
  const byCulture = new Map<number, number>()
  for (const s of list) byCulture.set(s.cultureId, (byCulture.get(s.cultureId) ?? 0) + s.population)
  let peoples = 0
  for (const n of byCulture.values()) if (n >= people * 0.05) peoples++
  const written = hasTech(civ, 'writing')
  return {
    people, places: list.length, peoples, written, settled: people ? headcount(list.filter((s) => !s.mobile)) / people : 0,
    administered: written && (hasTech(civ, 'bureaucracy') || hasTech(civ, 'law_codes')),
    biggest: list.reduce<Settlement | undefined>((a, b) => (a && a.population >= b.population ? a : b), undefined),
  }
}

/** Most elaborate form first. `ease` below 1 lets a polity keep a form it already has through a bad spell. */
const FORMS: readonly [CivKind, (x: Shape, gov: GovernmentKind, ease: number) => boolean][] = [
  ['federation', (x, gov) => gov === 'federation' && x.written],
  ['league', (_, gov) => gov === 'federation'],
  ['empire', (x, gov, ease) => x.peoples >= (ease < 1 ? 2 : 3) && x.places >= 7 * ease && x.people >= 800 * ease && x.written && !LOOSE.includes(gov)],
  ['state', (x, gov, ease) => x.administered && x.places >= 2 && x.people >= 450 * ease && !LOOSE.includes(gov)],
  ['kingdom', (x, gov, ease) => CROWNED.includes(gov) && x.settled >= 0.5 * ease && x.places >= 3 * ease && x.people >= 300 * ease],
  ['city_state', (x, _, ease) => x.places === 1 && x.people >= 180 * ease && x.biggest !== undefined && isTownlike(x.biggest)],
  ['chiefdom', (x, gov, ease) => x.people >= (gov === 'tribal_council' ? 220 : 120) * ease],
]
export function kindFor(civ: Civ, x: Shape): CivKind {
  return FORMS.find(([kind, fits]) => fits(x, civ.government.kind, kind === civ.kind ? 0.7 : 1))?.[0] ?? 'tribe'
}

const RANK: Record<CivKind, number> = { tribe: 0, chiefdom: 1, city_state: 1, league: 2, kingdom: 3, state: 4, federation: 4, empire: 5 }

/** Changes the form of a civ and records what brought it about. */
export function setKind(ctx: SimContext, civ: Civ, kind: CivKind, cause: string, causes: number[] = []): number {
  if (civ.kind === kind) return 0
  const old = civ.kind
  civ.kind = kind
  ctx.w.planet.ownerStale = true
  return ctx.emit({
    type: 'civ_transformed', importance: RANK[kind] >= 4 && RANK[kind] > RANK[old] ? 4 : RANK[old] + RANK[kind] <= 2 ? 2 : 3,
    title: `${civ.name} ${RANK[kind] >= RANK[old] ? 'became' : 'shrank to'} ${kind === 'empire' ? 'an' : 'a'} ${kindName(kind)}`,
    description: `The ${civ.demonym} people, a ${kindName(old)} until now, are organised as ${kind === 'empire' ? 'an' : 'a'} ${kindName(kind)} of ${fmt(civ.population)} people.`.replace('a empire until', 'an empire until'),
    cause, causes, civs: [civ.id], people: [civ.leaderId], settlements: [civ.capitalId], cell: ctx.w.settlements.get(civ.capitalId)?.cell, data: { from: old, to: kind },
  })
}

/** Yearly check in both directions. */
export function reviewKind(ctx: SimContext, civ: Civ, list: readonly Settlement[]): void {
  const x = shapeOf(civ, list)
  const kind = kindFor(civ, x)
  if (kind === civ.kind) return
  const facts = [
    `${plural(x.places, 'settlement')} with ${plural(x.people, 'person', 'people')}`,
    ...(x.peoples > 1 ? [`${x.peoples} peoples under one rule`] : []),
    `government by ${civ.government.kind.replaceAll('_', ' ')}`,
    ...(x.administered ? ['written administration'] : []),
  ]
  const why = recentCause(ctx, ['government_change', 'civ_merged', 'civ_split', 'peace', 'invention', 'discovery', 'territory'], 10, [civ.id])
  setKind(ctx, civ, kind, `It now has ${listing(facts)}`, why ? [why.id] : [])
}
