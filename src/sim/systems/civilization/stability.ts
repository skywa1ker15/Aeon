/** Coming apart: how firmly each settlement is held, secession, contested successions and collapse. */
import type { Civ, HistoricalEvent, Settlement, SimContext, World } from '../../types.ts'
import type { EventType, GovernmentKind } from '../../constants.ts'
import { clamp01, rateToChance } from '../../core/dmath.ts'
import { cellSizeKm, distanceKm } from '../../core/geo.ts'
import type { Rng } from '../../core/rng.ts'
import { culturalSimilarityOfSettlements } from '../culture.ts'
import { speechBarrier } from '../language.ts'
import { religiousAffinity } from '../religion.ts'
import { hasTech } from '../technology.ts'
import { declareWar } from '../warfare.ts'
import { dissolve, foundCiv, moveCapital, moveSettlement } from './registry.ts'
import { axis, because, dominantPerson, eventIds, headcount, heaviest, largest, mod, percent, plural, polity, recentCause } from './shared.ts'
import type { Reason } from './shared.ts'
import { capacityOf } from './union.ts'

/** Three days on foot: how far word of mouth can rule. Riders, roads, letters and officials stretch it, telegraph and rail most. */
const WORD_KM = 88
/** Distance in km at which the capital's word loses its force. */
export function adminReachKm(w: World, civ: Civ, capital: Settlement): number {
  const travel = Math.sqrt(Math.max(1, mod(capital, 'land_travel')) * Math.max(1, mod(capital, 'communication')))
  // On a coarse grid neighbours still count as near.
  return Math.max(2.4 * cellSizeKm(w.planet), WORD_KM * travel * (hasTech(civ, 'bureaucracy') ? 1.25 : 1))
}
/** Distance to the capital as a share of what it can govern. */
export const remoteness = (ctx: SimContext, civ: Civ, capital: Settlement, s: Settlement): number =>
  distanceKm(ctx.w.planet, s.cell, capital.cell) / adminReachKm(ctx.w, civ, capital)

export interface Cohesion { value: number; drags: Reason[] }
/** How firmly a member settlement is held, 0 lost .. 1 loyal, and what pulls it away. The capital always holds. */
export function cohesion(ctx: SimContext, civ: Civ, s: Settlement, memberCount: number): Cohesion {
  const { w } = ctx
  const capital = w.settlements.get(civ.capitalId)
  if (!capital || capital === s) return { value: 1, drags: [] }
  const km = distanceKm(w.planet, s.cell, capital.cell)
  const gov = civ.government
  const faith = s.religionId && civ.religionId ? clamp01(1 - religiousAffinity(w, s.religionId, civ.religionId)) : 0
  const far = km / adminReachKm(w, civ, capital)
  const drags: Reason[] = [
    { weight: 0.38 * Math.min(1.8, far), text: `the ${Math.round(km)} km to ${capital.name}` },
    { weight: 0.36 * clamp01(1 - culturalSimilarityOfSettlements(w, s, capital)), text: s.cultureId === capital.cultureId ? `ways that had drifted from those of ${capital.name}` : `${w.cultures.get(s.cultureId)?.name ?? 'other'} customs of its own` },
    { weight: 0.15 * clamp01(speechBarrier(w, s, capital)), text: 'a different language' },
    { weight: 0.12 * faith, text: 'a different faith' },
    { weight: 0.35 * s.unrest, text: `unrest in ${s.name}`, source: 'local' },
    { weight: 0.3 * clamp01((0.9 - s.foodSecurity) * 1.5), text: `hunger in ${s.name}`, source: 'local' },
    { weight: 0.26 * clamp01(memberCount / capacityOf(civ) - 0.5), text: `the strain of ruling ${memberCount} settlements` },
    { weight: 0.14 * clamp01(s.population / Math.max(1, capital.population) - 0.6), text: `the weight of ${s.name}, which matched ${capital.name} in size` },
    { weight: 0.1 * clamp01((memberCount - 2) / 12) * clamp01((ctx.tick - civ.foundedTick - 240) / 800), text: `local families grown used to power in the ${Math.floor((ctx.tick - civ.foundedTick) / 4)} years of ${civ.name}` },
    ...(s.mobile ? [{ weight: 0.08, text: 'a life on the move that no ruler could follow' }] : []),
    { weight: 0.35 * clamp01(0.5 - gov.legitimacy) * 2, text: `the weak standing of the government in ${capital.name}`, source: 'central' },
    { weight: 0.22 * gov.corruption * (0.4 + 0.6 * Math.min(1.5, far)), text: `corruption in ${capital.name}`, source: 'central' },
    ...(s.occupierId ? [{ weight: 0.15, text: `occupation by ${w.civs.get(s.occupierId)?.name ?? 'a foreign power'}` }] : []),
  ]
  const support = 0.7 + 0.25 * Math.max(0, gov.legitimacy - 0.5) + 0.05 * axis(w, civ.cultureId, 'collectivism')
  return { value: clamp01(support - drags.reduce((n, d) => n + d.weight, 0)), drags }
}

/** Hold below which a settlement may be drawn into leaving, and below which it starts thinking about it. */
const BREAKING_POINT = 0.3, WAVERING = 0.5
/** The settlement most ready to leave takes its like-minded neighbours along. At most one attempt per civ and year. */
export function considerSecession(ctx: SimContext, civ: Civ, list: readonly Settlement[], rng: Rng): boolean {
  if (list.length < 2) return false
  const { w } = ctx
  const held = list.map((s) => ({ s, c: cohesion(ctx, civ, s, list.length) }))
  const home = rulerHome(ctx, civ)
  const loose = held.filter(({ s }) => s.id !== civ.capitalId && s.id !== home && !s.occupierId && s.population > 0)
  if (loose.length === 0) return false
  const worst = loose.reduce((a, b) => (b.c.value < a.c.value ? b : a))
  if (worst.c.value >= WAVERING) return false
  // Rare while the hold is merely weak, sure within a generation once it is gone.
  const doubt = 1 - worst.c.value / WAVERING
  const rate = 0.12 * doubt * doubt * (1 + civ.crisis) * w.config.rates.conflict
  if (!rng.chance(rateToChance(rate, 1))) return false

  // The province around it goes along: the farther from the capital, the wider the country that looks to its own centre.
  const capital = w.settlements.must(civ.capitalId)
  const near = Math.max(1.5 * cellSizeKm(w.planet), Math.min(0.6 * adminReachKm(w, civ, capital), 0.55 * distanceKm(w.planet, worst.s.cell, capital.cell)))
  const group = loose.filter(({ s, c }) => s === worst.s || (c.value < BREAKING_POINT + 0.12
    && (s.cultureId === worst.s.cultureId || c.value < BREAKING_POINT) && distanceKm(w.planet, s.cell, worst.s.cell) < near)).map(({ s }) => s)
  const reasons = worst.c.drags
  const trouble = troubleBehind(ctx, civ, worst.s, heaviest(reasons))
  const cause = `What pulled ${worst.s.name} away from ${civ.name}: ${because(reasons)}`
  if (!canStandAlone(group)) {
    for (const s of group) moveSettlement(ctx, s, 0, cause, trouble)
    return true
  }
  const { civ: rebels, eventId } = foundCiv(ctx, group, { parentId: civ.id, leaderId: dominantPerson(ctx, group).id, cause, causes: trouble })
  contest(ctx, civ, rebels, 'separatist', eventId, rng)
  return true
}

/** Enough people, or enough places, to form a state rather than a lone village. */
const canStandAlone = (list: readonly Settlement[]): boolean => headcount(list) >= (list.length > 1 ? 50 : 150)

const rulerHome = (ctx: SimContext, civ: Civ): number => {
  const p = ctx.w.people, row = p.row(civ.leaderId)
  return row >= 0 ? p.settlement[row]! : 0
}
const TROUBLES: readonly EventType[] = ['rebellion', 'famine', 'revolution', 'coup', 'government_change', 'corruption', 'epidemic', 'pandemic', 'religion_schism', 'occupation', 'law', 'leader_change']
/** Events behind the reasons that weighed most: local ones for hunger and unrest, those of the state for its failings. */
function troubleBehind(ctx: SimContext, civ: Civ, s: Settlement, reasons: readonly Reason[]): number[] {
  const local = reasons.some((r) => r.source === 'local') ? ctx.signals.hardship.get(s.id) ?? recentCause(ctx, TROUBLES, 10, [], [s.id])?.id : 0
  const central = reasons.some((r) => r.source === 'central') ? recentCause(ctx, TROUBLES, 10, [civ.id])?.id : 0
  return [local, central].filter((id): id is number => !!id)
}

const FIRM: readonly GovernmentKind[] = ['monarchy', 'autocracy', 'military_rule', 'theocracy']
/** Whether the centre fights to keep what left. Weak, tired or loosely governed ones let go, and so do those with a long march ahead. */
function contest(ctx: SimContext, civ: Civ, rebels: Civ, kind: 'separatist' | 'civil', eventId: number, rng: Rng): void {
  if (civ.endedTick >= 0) return
  const { w } = ctx
  const fighting = w.wars.find((x) => x.endTick < 0 && (x.attackers.includes(civ.id) || x.defenders.includes(civ.id)))
  const seat = w.settlements.get(civ.capitalId), there = w.settlements.get(rebels.capitalId)
  const march = seat && there ? Math.min(2, remoteness(ctx, civ, seat, there)) : 0
  const will = 0.4 - 0.25 * march + 0.4 * (axis(w, civ.cultureId, 'martial') - 0.3) + (FIRM.includes(civ.government.kind) ? 0.25 : 0)
    + 0.4 * (rebels.population / Math.max(1, civ.population + rebels.population)) - 0.4 * civ.crisis - 0.35 * civ.warWeariness - (fighting ? 0.3 : 0)
    - (civ.population < rebels.population ? 0.2 : 0)
  if (!rng.chance(clamp01(will * w.config.rates.conflict))) {
    ctx.consequence(eventId, `${civ.name} let ${rebels.name} go without a fight`)
    return
  }
  declareWar(ctx, rebels.id, civ.id, kind === 'civil' ? 'succession' : 'independence', kind,
    `${rebels.name} had broken away and ${civ.name} would not accept it`, [eventId])
}

/** Legitimacy above which nobody contests who rules next. */
const UNDISPUTED = 0.78
/**
 * After a succession a second centre may back its own claimant and take the nearer half. A trusted government passes the
 * test; a wide realm, a rival city as great as the capital and long roads between them make it harder.
 */
export function considerPartition(ctx: SimContext, civ: Civ, list: readonly Settlement[], rng: Rng): boolean {
  const { w } = ctx
  const reign = civ.leaders[civ.leaders.length - 1], former = civ.leaders[civ.leaders.length - 2]
  if (list.length < 4 || !reign || !former || ctx.tick - reign.fromTick >= 4 || civ.government.legitimacy >= UNDISPUTED) return false
  if (!['heir', 'strength', 'elder'].includes(civ.government.succession)) return false
  const capital = w.settlements.must(civ.capitalId)
  const others = list.filter((s) => s !== capital && s.id !== rulerHome(ctx, civ))
  if (others.length === 0) return false
  const rival = largest(others)
  const match = Math.min(1.5, rival.population / Math.max(1, capital.population))
  if (match < 0.35) return false
  const width = Math.min(1.5, list.length / capacityOf(civ) + 0.5) * (0.3 + Math.min(1.2, remoteness(ctx, civ, capital, rival)))
  if (!rng.chance(rateToChance(0.7 * (UNDISPUTED - civ.government.legitimacy) * match * width * (1 + civ.crisis) * w.config.rates.conflict, 1))) return false
  const side = others.filter((s) => s === rival || distanceKm(w.planet, s.cell, rival.cell) < distanceKm(w.planet, s.cell, capital.cell))
  const claimant = kinOf(ctx, side, former.personId) ?? { ...dominantPerson(ctx, side), claim: '' }
  if (!claimant.id) return false
  const change = recentCause(ctx, ['leader_change', 'coup', 'assassination', 'death'], 2, [civ.id])
  const { civ: rebels, eventId } = foundCiv(ctx, side, {
    parentId: civ.id, leaderId: claimant.id, causes: change ? [change.id] : [],
    cause: `${claimant.name}${claimant.claim ? `, ${claimant.claim} of ${former.name},` : ''} disputed the right of ${reign.name} to follow ${former.name}, and ${rival.name} took ${claimant.claim ? 'that' : 'the challenger\'s'} side`,
  })
  contest(ctx, civ, rebels, 'civil', eventId, rng)
  return true
}
/** Oldest adult child of the former ruler living on one side. */
function kinOf(ctx: SimContext, side: readonly Settlement[], rulerId: number): { id: number; name: string; claim: string } | undefined {
  const p = ctx.w.people
  let best = -1
  for (const s of side) for (const r of ctx.residents(s.id)) {
    if ((p.mother[r] === rulerId || p.father[r] === rulerId) && p.ageYears(r, ctx.tick) >= 16 && (best < 0 || p.bornTick[r]! < p.bornTick[best]!)) best = r
  }
  return best < 0 ? undefined : { id: p.id[best]!, name: p.fullName(best), claim: p.sex[best] ? 'son' : 'daughter' }
}

// ───────── collapse
/** What wears a civ down this year, heaviest first when sorted. Each entry is measured state. */
export function strains(ctx: SimContext, civ: Civ, list: readonly Settlement[]): Reason[] {
  const { w } = ctx
  const people = Math.max(1, headcount(list))
  let hunger = 0, fed = 0, unrest = 0, occupied = 0, soil = 0, farmed = 0
  for (const s of list) {
    const share = s.population / people
    hunger += share * (s.hungerSeasons >= 2 ? clamp01((0.9 - s.foodSecurity) / 0.6) : 0)
    fed += share * Math.min(1, s.foodSecurity)
    unrest += share * s.unrest
    if (s.occupierId) occupied += share
    if (w.planet.farmed[s.cell]! > 0.1) { soil += share * w.planet.soil[s.cell]!; farmed += share }
  }
  const { tick, population } = civ.series
  let peak = people
  for (let i = population.length - 1; i >= 0 && ctx.tick - tick[i]! <= 200; i--) peak = Math.max(peak, population[i]!)
  const decline = 1 - people / peak
  const ids = list.map((s) => s.id)
  const event = (types: readonly EventType[], years: number): HistoricalEvent | undefined => recentCause(ctx, types, years, [civ.id], ids)
  const plague = event(['epidemic', 'pandemic'], 8), spent = event(['resource_depleted'], 15), climate = event(['climate_shift', 'drought', 'temperature_extreme'], 8)
  const g = civ.government
  const worn = farmed > 0 ? clamp01((0.3 - soil / farmed) / 0.3) : 0
  const out: Reason[] = [
    { weight: 0.5 * hunger, text: `famine, with food for only ${percent(fed)} of its needs`, eventId: (event(['famine'], 5) ?? climate)?.id },
    { weight: 0.45 * occupied + 0.25 * civ.warWeariness, text: occupied > 0 ? `foreign troops holding ${percent(occupied)} of its people` : 'exhaustion from war', eventId: event(['occupation', 'battle', 'siege', 'war_declared'], 10)?.id },
    { weight: 0.3 * clamp01(1 - 2 * g.legitimacy), text: `a government trusted by few (legitimacy ${percent(g.legitimacy)})`, eventId: event(['coup', 'revolution', 'rebellion', 'government_change', 'leader_change'], 8)?.id },
    { weight: 0.25 * g.corruption * g.corruption, text: `corruption at ${percent(g.corruption)}`, eventId: event(['corruption'], 20)?.id },
    { weight: 0.3 * unrest, text: `unrest at ${percent(unrest)}`, eventId: event(['rebellion', 'revolution'], 5)?.id },
    { weight: 0.6 * clamp01(decline - 0.15), text: `the loss of ${percent(decline)} of its people within fifty years` },
    { weight: 0.2 * worn, text: 'worn-out fields' },
    { weight: 0.7 * clamp01(loosely(ctx, civ, list) - 0.2), text: 'provinces that no longer listened' },
  ]
  if (plague) out.push({ weight: 0.1 + 0.4 * clamp01(decline), text: `plague (${plague.title})`, eventId: plague.id })
  if (spent) out.push({ weight: 0.12, text: `exhausted resources (${spent.title})`, eventId: spent.id })
  if (climate) out.push({ weight: 0.08 + 0.15 * hunger, text: `a harsher climate (${climate.title})`, eventId: climate.id })
  return out
}

/** Share of the people in settlements that are hardly held any more. */
function loosely(ctx: SimContext, civ: Civ, list: readonly Settlement[]): number {
  if (list.length < 4) return 0
  let loose = 0
  for (const s of list) if (cohesion(ctx, civ, s, list.length).value < BREAKING_POINT + 0.08) loose += s.population
  return loose / Math.max(1, headcount(list))
}

/** Below this many people nobody can keep up a common authority, and one village of fewer than this has little use for it. */
const TOO_FEW = 12, HAMLET = 50
const COLLAPSE_AT = 0.5
/** Ends a civ whose strains together exceed what it can bear. Large ones leave successor states. */
export function considerCollapse(ctx: SimContext, civ: Civ, list: readonly Settlement[], rng: Rng): boolean {
  const people = headcount(list)
  const load = strains(ctx, civ, list)
  const total = load.reduce((n, r) => n + r.weight, 0)
  const few = people < TOO_FEW
  // The will that founded a state carries it through its first ten years.
  const youth = ctx.tick - civ.foundedTick < 40 ? 0.25 : 1
  const alone = list.length === 1 && people < HAMLET && rng.chance(rateToChance(0.06, 1))
  if (!few && !alone && !rng.chance(rateToChance(0.35 * youth * Math.max(0, total - COLLAPSE_AT) * (0.7 + 0.6 * (1 - civ.government.stability)), 1))) return false
  const top = heaviest(load)
  const cause = few ? `Only ${plural(people, 'person', 'people')} were left${top.length ? ` after ${because(load)}` : ''}` 
    : alone ? `${list[0]!.name}, with ${plural(people, 'person', 'people')}, was all that was left of it, and its neighbours no longer took notice of its rulers`
      : `It could no longer bear ${because(load)}`
  const event = dissolve(ctx, civ, cause, eventIds(top))
  if (!few && list.length >= 4 && people >= 250) raiseSuccessors(ctx, civ, list, event)
  return true
}

/** Up to six regional centres carry on, each with the settlements closest to it. The rest stay independent. */
function raiseSuccessors(ctx: SimContext, fallen: Civ, list: readonly Settlement[], event: number): void {
  const { w } = ctx
  const alive = list.filter((s) => s.endedTick < 0 && s.civId === 0)
  const centres: Settlement[] = []
  for (const s of [...alive].sort((a, b) => b.population - a.population || a.id - b.id)) {
    if (centres.length < 6 && centres.every((c) => distanceKm(w.planet, c.cell, s.cell) > (c.cultureId === s.cultureId ? 110 : 60))) centres.push(s)
  }
  const parts = new Map<Settlement, Settlement[]>(centres.map((c) => [c, []]))
  for (const s of alive) {
    const kin = (c: Settlement): number => distanceKm(w.planet, c.cell, s.cell) * (c.cultureId === s.cultureId ? 1 : 1.6)
    parts.get(centres.reduce((a, b) => (kin(b) < kin(a) ? b : a)))!.push(s)
  }
  const states = [...parts.values()].filter(canStandAlone)
  for (const part of states) {
    foundCiv(ctx, part, {
      parentId: fallen.id, leaderId: dominantPerson(ctx, part).id, causes: [event],
      cause: `The ${polity(fallen)} had fallen and ${largest(part).name} took over its neighbourhood`,
    })
  }
  if (states.length) ctx.consequence(event, `${plural(states.length, 'successor state')} rose in its place`)
}

/** A seat of government that has dwindled beside another city loses its court to it, within a generation. */
export function considerSeat(ctx: SimContext, civ: Civ, list: readonly Settlement[], rng: Rng): void {
  const seat = list.find((s) => s.id === civ.capitalId), top = largest(list)
  if (!seat || seat === top || top.occupierId || top.mobile || seat.population > 0.4 * top.population || !rng.chance(rateToChance(0.06, 1))) return
  moveCapital(ctx, civ, list, `${top.name} had grown to ${plural(top.population, 'person', 'people')} while ${seat.name} was down to ${seat.population}`, [])
}

/** Yearly review of one civ. Returns true when it changed shape and its member list is out of date. */
export function reviewStability(ctx: SimContext, civ: Civ, list: readonly Settlement[]): boolean {
  const rng = ctx.rng(`civ:stability:${civ.id}`)
  considerSeat(ctx, civ, list, rng)
  return considerCollapse(ctx, civ, list, rng) || considerPartition(ctx, civ, list, rng) || considerSecession(ctx, civ, list, rng)
}
