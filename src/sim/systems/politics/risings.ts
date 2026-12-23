/** Risings that one day in the capital cannot decide: rival governments, revolutionary armies and angry provinces, fought out as wars. */
import type { GovernmentKind } from '../../constants.ts'
import { clamp, clamp01, rateToChance } from '../../core/dmath.ts'
import { distanceKm } from '../../core/geo.ts'
import type { Rng } from '../../core/rng.ts'
import type { Civ, Faction, Settlement, SimContext, World } from '../../types.ts'
import { createCiv } from '../civilization.ts'
import { refreshMods } from '../technology.ts'
import { declareWar } from '../warfare.ts'
import { claimEvent, isClaim } from './factions.ts'
import { newGovernment } from './forms.ts'
import { scheduleContest } from './leaders.ts'
import { count, grievances, hasLaw, pct, reasonFor, topRows } from './polity.ts'
import type { Polity } from './polity.ts'
import { WAGE } from './rule.ts'

const people = (n: number): string => `${n} ${n === 1 ? 'person' : 'people'}`
const headcount = (list: readonly Settlement[]): number => list.reduce((n, s) => n + s.population, 0)
const homeOf = (w: World, personId: number): number => { const r = w.people.row(personId); return r < 0 ? 0 : w.people.settlement[r]! }

/** A breakaway state keeps the institutions it grew up with, or sets up the ones it fights for. */
function setUp(ctx: SimContext, civ: Civ, kind: GovernmentKind): void {
  if (kind === 'anarchy' || civ.government.kind === kind) return
  civ.government = newGovernment(kind, ctx.tick, 0.55, hasLaw(civ, 'taxation'))
  if (civ.government.term > 0) scheduleContest(ctx, civ)
}

/**
 * A movement whose leader lives outside the capital raises the provinces: the leader's home and the angriest places
 * set up a government of their own and fight for the whole state. A claimant wants the seat, a movement another form of rule.
 */
export function provincialRising(ctx: SimContext, p: Polity, f: Faction, kind: GovernmentKind, rng: Rng): boolean {
  const { w } = ctx
  const { civ } = p
  const claim = isClaim(f), home = homeOf(w, f.leaderId), name = w.people.fullName(w.people.row(f.leaderId))
  const pull = claim ? 0.15 + 0.3 * f.support : 0.6 * f.support
  const side = p.members.filter((s) => s.id !== p.capital.id && !s.occupierId && (s.id === home || rng.chance(clamp01(pull + 0.6 * s.unrest))))
  // One hamlet cannot set up a government against a whole country.
  if (!side.some((s) => s.id === home) || headcount(side) < Math.max(25, 0.06 * p.population)) return false
  const why = reasonFor(grievances(ctx, p).filter((g) => !g.text.startsWith(name)), claim ? `${name} claimed the right to rule` : `${f.name} wanted to ${f.aim}`)
  const oldName = civ.leaders.at(-1)?.name ?? 'the government'
  const event = ctx.emit({
    type: 'rebellion', importance: p.population >= 800 ? 4 : 3, title: claim ? `Civil war began in ${civ.name}` : `The provinces of ${civ.name} rose for a revolution`,
    description: `${side.map((s) => s.name).join(', ')} declared for ${claim ? name : `${f.name} under ${name}, who want to ${f.aim},`} against ${oldName}. ${people(headcount(side))} now live under the rival government.`,
    cause: claim ? `${name} had never accepted the rule of ${oldName}. ${why.cause}` : why.cause, causes: claim ? [claimEvent(ctx, civ, f), ...why.causes] : why.causes, cell: w.settlements.get(home)?.cell ?? p.capital.cell, people: [f.leaderId, civ.leaderId], settlements: side.map((s) => s.id), civs: [civ.id],
    data: { faction: f.name, supporters: Math.round(f.support * p.adults.length) },
  })
  civ.factions = civ.factions.filter((x) => x !== f)
  const rival = createCiv(ctx, side, { parentId: civ.id, leaderId: f.leaderId, cause: `${name} set up a rival government against ${oldName}`, causes: [event] })
  setUp(ctx, rival, claim ? civ.government.kind : kind)
  if (f.ideologyId) rival.ideologyId = f.ideologyId
  declareWar(ctx, rival.id, civ.id, claim ? 'succession' : 'revolution', claim ? 'civil' : 'revolution', claim ? `${name} and ${oldName} both claimed to rule ${civ.name}` : `${f.name} wanted to ${f.aim}, and ${oldName} would not give way`, [event])
  return true
}

/** Unrest that people still bear, the yearly rate of risings where it is far above that, and the distance over which angry places join hands. */
const BORNE = 0.16, RISING = 1, JOIN_KM = 220
/** What a province rises for. Places that want to leave altogether are the business of civilization/stability. */
function demand(p: Polity, s: Settlement): { goal: 'resources' | 'liberation'; weight: number; text: string } | null {
  const { civ } = p, g = civ.government
  const bondage = hasLaw(civ, 'slavery') ? 'slavery' : hasLaw(civ, 'serfdom') ? 'serfdom' : ''
  const list = [
    { goal: 'resources' as const, weight: 1.6 * Math.max(0, 0.85 - s.foodSecurity), text: `food in ${s.name} covered only ${pct(s.foodSecurity)} of need while the government still took its share` },
    { goal: 'resources' as const, weight: 3 * Math.max(0, g.taxRate - 0.06), text: `${pct(g.taxRate)} of every income in ${s.name} went to ${p.capital.name}` },
    { goal: 'resources' as const, weight: 0.8 * Math.max(0, s.inequality - 0.4), text: `a few families in ${s.name} held most of the wealth (inequality ${s.inequality.toFixed(2)})` },
    { goal: 'liberation' as const, weight: bondage ? 0.25 + 0.5 * Math.max(0, s.inequality - 0.4) : 0, text: `${bondage} bound families in ${s.name} to their masters` },
  ]
  const worst = list.reduce((a, b) => (b.weight > a.weight ? b : a))
  return worst.weight > 0.08 ? worst : null
}

/** The angriest province takes up arms over bread, dues or bondage. It wants to be heard, not to leave. */
export function rebellion(ctx: SimContext, p: Polity, rng: Rng): boolean {
  const { w } = ctx
  const { civ } = p
  const seat = homeOf(w, civ.leaderId)
  const able = p.members.filter((s) => s.id !== p.capital.id && s.id !== seat && !s.occupierId && !s.besiegedBy && s.population > 0 && s.unrest > BORNE)
  if (able.length === 0) return false
  const worst = able.reduce((a, b) => (b.unrest > a.unrest ? b : a))
  const want = demand(p, worst)
  if (!want) return false
  const side = able.filter((s) => s === worst || (s.unrest > 0.7 * worst.unrest && distanceKm(w.planet, s.cell, worst.cell) < JOIN_KM))
  if (headcount(side) < 50) return false
  // Grumbling is common and harmless; the danger rises steeply as more people have had enough at once.
  const anger = (worst.unrest - BORNE) / 0.4
  const rate = RISING * anger * Math.sqrt(anger) * (0.5 + p.culture('martial')) * (1.4 - civ.government.legitimacy) * Math.min(1.5, 0.3 + 2.5 * want.weight) * w.config.rates.conflict
  if (!rng.chance(rateToChance(rate, 1))) return false

  const store = w.people
  const leader = topRows(side.flatMap((s) => ctx.residents(s.id)).filter((r) => ctx.tick - store.bornTick[r]! >= 72), 1, (r) => 0.1 + store.status[r]! + 0.4 * store.stress[r]!)[0]
  if (!leader) return false
  const leaderId = store.id[leader.row]!, name = store.fullName(leader.row)
  const hunger = ctx.signals.hardship.get(worst.id)
  const cause = `${want.text.charAt(0).toUpperCase()}${want.text.slice(1)}, and unrest there had reached ${pct(worst.unrest)}`
  const event = ctx.emit({
    type: 'rebellion', importance: p.population >= 800 ? 3 : 2, title: `${worst.name} rose against ${civ.name}`,
    description: `${side.map((s) => s.name).join(', ')}, ${people(headcount(side))} in all, drove out the officials of ${civ.name} under ${name}. They demand ${want.goal === 'liberation' ? 'an end to bondage' : 'lower dues and a share of the common stores'}.`,
    cause, causes: hunger ? [hunger] : [], cell: worst.cell, people: [leaderId, civ.leaderId], settlements: side.map((s) => s.id), civs: [civ.id], data: { unrest: Math.round(worst.unrest * 100) },
  })
  const rebels = createCiv(ctx, side, { parentId: civ.id, leaderId, cause: `The rebels of ${worst.name} chose ${name} to speak for them`, causes: [event] })
  declareWar(ctx, rebels.id, civ.id, want.goal, 'rebellion', cause, [event])
  return true
}

/**
 * A government that could not put a rebellion down gives in: it halves its dues, frees the bound, and pays part of its
 * treasury to the places that rose. Returns what was granted, in words.
 */
export function grantDemands(ctx: SimContext, civ: Civ, rebels: readonly Settlement[]): string[] {
  const { w } = ctx
  const granted: string[] = []
  if (civ.government.taxRate > 0.01) { granted.push(`dues fell from ${pct(civ.government.taxRate)} to ${pct(civ.government.taxRate / 2)}`); civ.government.taxRate /= 2 }
  const freed = civ.laws.filter((l) => l.law === 'serfdom' || l.law === 'slavery')
  if (freed.length) {
    civ.laws = civ.laws.filter((l) => !freed.includes(l))
    for (const s of w.settlements) if (s.endedTick < 0 && s.civId === civ.id) refreshMods(ctx, s, civ)
    granted.push(`${freed.map((l) => l.law).join(' and ')} ended`)
  }
  const all = Math.max(1, headcount(rebels)), fund = Math.min(0.3 * Math.max(0, civ.treasury), all * WAGE)
  if (fund >= 1) {
    for (const s of rebels) s.treasury += (fund * s.population) / all
    civ.treasury -= fund
    granted.push(`${Math.round(fund)} units of wealth went from the treasury to ${count(rebels.length, 'town')}`)
  }
  for (const s of rebels) s.unrest = clamp(s.unrest - 0.25, 0, 1)
  return granted
}
