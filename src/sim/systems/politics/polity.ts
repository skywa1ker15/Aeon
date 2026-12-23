import { FLAG, OCCUPATIONS } from '../../constants.ts'
import type { CultureAxis, Law, Occupation, Tech } from '../../constants.ts'
import { clamp01 } from '../../core/dmath.ts'
import { MAX_NEIGHBORS } from '../../core/grid.ts'
import type { Civ, HistoricalEvent, Institution, Settlement, SimContext, World } from '../../types.ts'
import { members } from '../civilization.ts'
import { hasTech } from '../technology.ts'
import { isClaim } from './factions.ts'
import { AX, cultureAxis } from './forms.ts'
import type { Society } from './forms.ts'

export const ADULT_TICKS = 16 * 4
const OCC = Object.fromEntries(OCCUPATIONS.map((o, i) => [o, i])) as Record<Occupation, number>

/** One year's picture of a civ, counted from its people and settlements. */
export interface Polity extends Society {
  civ: Civ
  members: Settlement[]
  capital: Settlement
  /** Rows of living adults. */
  adults: number[]
  literate: number
  soldiers: number
  officials: number
  scholars: number
  priests: number
  traders: number
  healers: number
  captives: number
  wealth: number
  meanWealth: number
  stress: number
  /** Share of adults carrying a disease. */
  sick: number
  /** Share of adults who follow the state faith. */
  faithShare: number
  /** Ideology id and share of adults, largest first. */
  ideologies: { id: number; share: number }[]
  /** Population-weighted settlement measures. */
  food: number
  unrest: number
  prosperity: number
  /** Mean forest cover on and around member settlements. */
  forest: number
  hungriest: Settlement
  restless: Settlement
  /** Net war fortune -1 losing .. 1 winning, and the events of current wars. */
  fortune: number
  warNames: string[]
  warEvents: number[]
  /** The latest war against another state that was lost within ten years: how fresh the shame is, 1 .. 0, its name and event. */
  defeat: { fresh: number; name: string; eventId: number } | null
  /** Hazards, famines and wars behind present hardship. */
  hardship: number[]
}
/** Ticks until a lost war is no longer held against the government. */
const SHAME = 40

export const hasLaw = (civ: Civ, law: Law): boolean => civ.laws.some((l) => l.law === law)
/** 0 none .. 1: how well an institution of this kind works in a civ. */
export const strengthOf = (civ: Civ, kind: Institution['kind']): number => civ.institutions.find((i) => i.kind === kind)?.strength ?? 0

export function surveyPolity(ctx: SimContext, civ: Civ): Polity | null {
  const { w } = ctx
  const p = w.people
  const list = members(ctx, civ)
  if (list.length === 0) return null
  const capital = list.find((s) => s.id === civ.capitalId) ?? list.reduce((a, b) => (b.population > a.population ? b : a))
  const adults: number[] = []
  const creeds = new Map<number, number>()
  let population = 0, literate = 0, soldiers = 0, officials = 0, scholars = 0, priests = 0, traders = 0, healers = 0, captives = 0, wealth = 0, stress = 0, sick = 0, faithful = 0, foreign = 0
  let food = 0, unrest = 0, inequality = 0, prosperity = 0, forest = 0
  let hungriest = list[0]!, restless = list[0]!
  const hardship: number[] = []
  for (const s of list) {
    const rows = ctx.residents(s.id)
    const n = rows.length
    population += n
    food += Math.min(1.5, s.foodSecurity) * n; unrest += s.unrest * n; inequality += s.inequality * n; prosperity += s.prosperity * n
    let f = w.planet.forest[s.cell]!, cells = 1
    for (let i = s.cell * MAX_NEIGHBORS; i < (s.cell + 1) * MAX_NEIGHBORS; i++) {
      const c = w.planet.grid.neighbors[i]!
      if (c >= 0 && w.planet.water[c] === 0) { f += w.planet.forest[c]!; cells++ }
    }
    forest += f / cells
    if (s.foodSecurity < hungriest.foodSecurity) hungriest = s
    if (s.unrest > restless.unrest) restless = s
    const h = ctx.signals.hardship.get(s.id)
    if (h && hardship.length < 3 && !hardship.includes(h)) hardship.push(h)
    for (const r of rows) {
      if (ctx.tick - p.bornTick[r]! < ADULT_TICKS) continue
      adults.push(r)
      const flags = p.flags[r]!
      if (flags & FLAG.literate) literate++
      if (flags & FLAG.captive) captives++
      const o = p.occupation[r]!
      if (o === OCC.soldier || p.army[r]) soldiers++
      else if (o === OCC.official) officials++
      else if (o === OCC.scholar || o === OCC.engineer) scholars++
      else if (o === OCC.priest || flags & FLAG.clergy) priests++
      else if (o === OCC.trader) traders++
      else if (o === OCC.healer) healers++
      wealth += p.wealth[r]!
      stress += p.stress[r]!
      if (p.infection[r]) sick++
      if (civ.religionId && p.religion[r] === civ.religionId) faithful++
      if (p.culture[r] !== civ.cultureId) foreign++
      const i = p.ideology[r]!
      if (i) creeds.set(i, (creeds.get(i) ?? 0) + 1)
    }
  }
  if (population === 0) return null
  const n = Math.max(1, adults.length)
  const ideologies = [...creeds].map(([id, k]) => ({ id, share: k / n })).sort((a, b) => b.share - a.share || a.id - b.id)
  const creed = new Float64Array(7)
  for (const i of ideologies) {
    const axes = w.ideologies.get(i.id)?.axes
    if (axes) for (let k = 0; k < 7; k++) creed[k]! += axes[k]! * i.share
  }

  let fortune = 0, defeat: Polity['defeat'] = null
  const warNames: string[] = [], warEvents: number[] = []
  for (const war of w.wars) {
    if (war.endTick >= 0 && (ctx.tick - war.endTick >= SHAME || war.kind === 'raid')) continue
    const side = war.attackers.includes(civ.id) ? 1 : war.defenders.includes(civ.id) ? -1 : 0
    if (side === 0) continue
    if (war.endTick >= 0) {
      if (war.victor === (side === 1 ? 'defenders' : 'attackers')) defeat = { fresh: 1 - (ctx.tick - war.endTick) / SHAME, name: war.name, eventId: war.eventId }
      continue
    }
    fortune += (side * war.score) / 100
    warNames.push(war.name)
    if (war.eventId) warEvents.push(war.eventId)
  }
  const faith = w.religions.get(civ.religionId)
  const faithShare = faithful / n
  return {
    civ, members: list, capital, adults, population, settlements: list.length, literate, literacy: literate / n, soldiers, officials, scholars, priests, traders, healers, captives,
    soldierShare: soldiers / n, traderShare: traders / n, wealth, meanWealth: wealth / n, stress: stress / n, sick: sick / n, faithShare, diversity: foreign / n,
    faith: faith ? faithShare * (0.4 + 0.35 * faith.hierarchy + 0.25 * faith.zeal) : 0, ideologies, creed,
    food: food / population, unrest: unrest / population, inequality: inequality / population, prosperity: prosperity / population, forest: forest / list.length,
    hungriest, restless, fortune: Math.max(-1, Math.min(1, fortune)), warNames, warEvents, war: warNames.length ? clamp01(0.4 + civ.warWeariness * 0.4 - Math.min(0, fortune) * 0.4) : 0,
    crisis: civ.crisis, defeat, hardship,
    culture: (a: CultureAxis) => cultureAxis(w, civ.cultureId, a), has: (t: Tech) => hasTech(civ, t),
  }
}

export const pct = (x: number): string => `${Math.round(x * 100)}%`
export const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`

/** Ticks until people have got used to paying. */
const NEW_TAX = 24
/** Everything held against the rulers at once, 0 none .. 1.6: what turns a weak government into one in danger. */
export const heatOf = (gs: readonly Grievance[]): number => Math.min(1.6, gs.reduce((n, g) => n + g.weight, 0))
/** What people hold against their rulers, worst first, each with the measured value and its earlier events. */
export interface Grievance { weight: number; text: string; causes: number[] }
export function grievances(ctx: SimContext, p: Polity): Grievance[] {
  const { civ } = p, { people } = ctx.w
  const g = civ.government
  const rival = civ.factions.find((f) => isClaim(f) && f.leaderId !== civ.leaderId), ruler = people.row(civ.leaderId)
  const levy = civ.laws.find((l) => l.law === 'taxation'), newness = levy ? clamp01(1 - (ctx.tick - levy.sinceTick) / NEW_TAX) : 0
  const list: Grievance[] = [
    { weight: 0.7 * (p.defeat?.fresh ?? 0), text: `${civ.name} had lost the ${p.defeat?.name ?? 'war'}`, causes: p.defeat ? [p.defeat.eventId] : [] },
    { weight: rival ? 0.15 + rival.support : 0, text: rival ? `${people.fullName(people.row(rival.leaderId))}, with ${pct(rival.support)} of adults behind the claim, still wanted the seat of power` : '', causes: [] },
    { weight: 0.35 * newness, text: `households had been made to pay taxes for only ${count(Math.round((ctx.tick - (levy?.sinceTick ?? 0)) / 4), 'year')}`, causes: [] },
    { weight: ruler >= 0 && ctx.tick - people.bornTick[ruler]! < ADULT_TICKS ? 0.25 : 0, text: ruler >= 0 ? `the ruler was ${Math.floor(people.ageYears(ruler, ctx.tick))} years old and others decided in the ruler's name` : '', causes: [] },
    { weight: 0.6 * (civ.strain ?? 0), text: `output, food, money or pay were failing (economic strain ${pct(civ.strain ?? 0)})`, causes: [] },
    { weight: 1.5 * (p.sick - 0.12), text: `${pct(p.sick)} of adults were ill`, causes: [] },
    { weight: 2 * (0.95 - p.hungriest.foodSecurity), text: `food in ${p.hungriest.name} covered only ${pct(p.hungriest.foodSecurity)} of need`, causes: p.hardship },
    { weight: p.warNames.length ? 0.5 * civ.warWeariness + 0.6 * Math.max(0, -p.fortune) : 0, text: `${civ.name} was losing ground and people in the ${(p.warNames[0] ?? 'war').replace(/^the /i, '')}`, causes: p.warEvents },
    { weight: p.inequality - 0.45, text: `a few families held most of the wealth (inequality ${p.inequality.toFixed(2)})`, causes: [] },
    { weight: 0.9 * (g.corruption - 0.3), text: `officials took bribes and stole from the treasury (corruption ${pct(g.corruption)})`, causes: [] },
    { weight: 2 * (g.taxRate - 0.14), text: `taxes had reached ${pct(g.taxRate)}`, causes: [] },
    { weight: civ.religionId ? 0.5 * (0.5 - p.faithShare) * p.culture('spirituality') + (hasLaw(civ, 'state_religion') ? 0.3 * (1 - p.faithShare) : 0) : 0, text: `only ${pct(p.faithShare)} of adults shared the faith of the state`, causes: [] },
    { weight: 0.5 * (-p.creed[AX.authority]!) * (g.kind === 'autocracy' || g.kind === 'monarchy' || g.kind === 'military_rule' ? 1 : 0), text: 'many people no longer accepted rule by one person', causes: [] },
    { weight: 0.8 * (p.restless.unrest - 0.45), text: `unrest in ${p.restless.name} had reached ${pct(p.restless.unrest)}`, causes: ctx.signals.hardship.has(p.restless.id) ? [ctx.signals.hardship.get(p.restless.id)!] : [] },
    { weight: 0.45 * (0.5 - g.legitimacy), text: `only ${pct(g.legitimacy)} legitimacy was left to the government`, causes: [] },
  ]
  return list.filter((x) => x.weight > 0.04).sort((a, b) => b.weight - a.weight)
}
/** A sentence naming the two worst grievances, or the fallback when people have none. */
export function reasonFor(gs: Grievance[], fallback: string): { cause: string; causes: number[] } {
  if (gs.length === 0) return { cause: fallback, causes: [] }
  const top = gs.slice(0, 2)
  const text = top.map((g) => g.text).join(', and ')
  return { cause: text.charAt(0).toUpperCase() + text.slice(1), causes: [...new Set(top.flatMap((g) => g.causes))] }
}

/** The event that records a ruler's death. Rulers keep enough fame for it to stay in recent history. */
export function deathOf(w: World, personId: number): HistoricalEvent | undefined {
  return w.history.recent.findLast((e) => e.type === 'death' && e.people[0] === personId)
}

/** The `n` rows with the highest positive score, best first. Ties keep the earlier row. */
export function topRows(rows: readonly number[], n: number, score: (row: number) => number): { row: number; score: number }[] {
  const best: { row: number; score: number }[] = []
  for (const row of rows) {
    const x = score(row)
    if (x <= 0 || (best.length === n && x <= best[n - 1]!.score)) continue
    let at = best.length
    while (at > 0 && best[at - 1]!.score < x) at--
    best.splice(at, 0, { row, score: x })
    if (best.length > n) best.pop()
  }
  return best
}
