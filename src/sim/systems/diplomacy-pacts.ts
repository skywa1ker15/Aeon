/** Peaceful initiatives: each leader looks for the one agreement worth most, and the other side answers from its own interest. */
import { FLAG, GOODS, N_GOODS, TECHS } from '../constants.ts'
import type { Tech } from '../constants.ts'
import { bitHas } from '../core/bitset.ts'
import { clamp01 } from '../core/dmath.ts'
import type { Civ, Relation, SimContext, Treaty } from '../types.ts'
import { ideologicalAffinity } from './ideology.ts'
import { marry } from './lifecycle.ts'
import { warAppetite } from './politics.ts'
import { grantTech, hasTech, TECH_DEFS } from './technology.ts'
import { eventsBehind } from './diplomacy-climate.ts'
import { otherIn, relationOf, rememberBetween, shift, treatiesBetween, treatyBetween } from './diplomacy-relations.ts'
import { borderKm, dealings, pairFacts, surveyedThreat } from './diplomacy-survey.ts'
import type { Survey } from './diplomacy-survey.ts'
import { breakTreaty, endTreaty, isRoutine, signTreaty, treatyLabel } from './diplomacy-treaties.ts'

type Kind = Exclude<Treaty['kind'], 'peace' | 'embargo'>
const OFFERS: readonly Kind[] = ['trade', 'non_aggression', 'border', 'alliance', 'research']

/** Agreements a people can keep in mind and uphold; writing and offices widen it. */
const capacity = (civ: Civ): number => 3 + (hasTech(civ, 'writing') ? 2 : 0) + (hasTech(civ, 'bureaucracy') ? 3 : 0) + (hasTech(civ, 'telegraph') ? 6 : 0)

/** Goods the other capital has in store and sells for clearly less than ours. */
function bargains(sv: Survey, me: Civ, other: Civ): number[] {
  const mine = sv.towns.get(me.id)!.find((s) => s.id === me.capitalId), theirs = sv.towns.get(other.id)!.find((s) => s.id === other.capitalId)
  if (!mine || !theirs) return []
  const out: number[] = []
  for (let g = 0; g < N_GOODS; g++) if (theirs.stock[g]! > theirs.population * 0.1 && mine.price[g]! > theirs.price[g]! * 1.25) out.push(g)
  return out
}

/** The civ both sides have most to fear from, and how much: the smaller of the two fears. */
export function commonThreat(ctx: SimContext, sv: Survey, a: Civ, b: Civ): { civ: Civ; level: number } | null {
  let best: { civ: Civ; level: number } | null = null
  for (const x of sv.civs) {
    if (x === a || x === b) continue
    // A friend's enemy counts in part even when it cannot reach us.
    const ta = surveyedThreat(sv, ctx.w, a.id, x.id), tb = surveyedThreat(sv, ctx.w, b.id, x.id)
    const level = Math.min(ta, tb) * 0.75 + Math.max(ta, tb) * 0.25
    if (Math.min(ta, tb) > 0.05 && level > (best?.level ?? 0)) best = { civ: x, level }
  }
  return best
}

const known = (civ: Civ, other: Civ): Tech[] => TECHS.filter((_t, i) => bitHas(other.known, i) && !bitHas(civ.known, i))
/** Tribute runs one level deep: a civ with vassals of its own never submits to another by treaty. */
const hasVassals = (sv: Survey, civ: Civ): boolean => sv.civs.some((c) => c.overlordId === civ.id)
const hereditary = (civ: Civ): boolean => civ.government.succession === 'heir'

/** What an agreement is worth to `me`, around 0 worthless .. 1 vital. */
export function worth(ctx: SimContext, sv: Survey, me: Civ, other: Civ, rel: Relation, kind: Kind): number {
  const { w } = ctx
  const m = sv.minds.get(me.id)!, f = pairFacts(sv, w, rel.a, rel.b)
  const threat = surveyedThreat(sv, w, me.id, other.id)
  const edge = sv.strength.get(me.id)! / Math.max(1, sv.strength.get(other.id)!)
  const greed = Math.max(0, m.aggression + m.expansion - 1) * clamp01(edge - 1)
  switch (kind) {
    case 'trade':
      if (f.reach < 0.2 && f.volume === 0) return 0
      return 0.34 + 0.07 * Math.min(6, bargains(sv, me, other).length) + 0.2 * (rel.trade / 100) + 0.2 * (m.market - 0.5) + 0.2 * (m.sociability - 0.5) + rel.opinion / 220 - rel.tension / 160
        + (me.laws.some((l) => l.law === 'free_trade') ? 0.12 : 0) - (me.laws.some((l) => l.law === 'protectionism') ? 0.2 : 0)
    case 'non_aggression':
      if (f.reach < 0.3) return 0
      return 0.05 + 0.8 * threat + rel.tension / 300 + 0.25 * me.warWeariness + 0.25 * (m.caution - 0.5) + Math.min(0, rel.opinion + 30) / 150 - 0.6 * greed
    case 'border':
      if (f.border < 2 || rel.tension < 18) return 0
      // Hungry people do not swear to stay off the land next door.
      return 0.08 + rel.tension / 190 + 0.35 * (m.cooperation - 0.5) + 0.3 * threat + rel.opinion / 260 - 0.7 * greed - 0.6 * Math.max(0, 1 - sv.food.get(me.id)!)
    case 'alliance': {
      if (rel.opinion < -8 || rel.rivalry || me.overlordId || other.overlordId) return 0
      const danger = commonThreat(ctx, sv, me, other)
      const strained = dealings(sv, w, me.id).some((r) => r.atWar && treatyBetween(w, me.id, otherIn(r, me.id), 'alliance'))
      // Goodwill alone is no reason to fight for somebody: without a shared danger only old friends swear it.
      return 1.9 * (danger?.level ?? 0) + rel.opinion / 280 + (rel.trust - 30) / 320 + 0.15 * (m.cooperation - 0.5) + ideologicalAffinity(w, me.ideologyId, other.ideologyId) * 0.06 - (strained ? 0.3 : 0)
    }
    case 'research':
      if (!hasTech(me, 'writing') || !hasTech(other, 'writing') || rel.opinion < 10 || known(me, other).length + known(other, me).length === 0) return 0
      return 0.1 + rel.opinion / 260 + (rel.trust - 30) / 300 + 0.35 * (m.learning - 0.4) + Math.min(0.25, known(me, other).length * 0.03)
    case 'vassalage': {
      // Submission for protection: worth it when something frightens us more than the loss of our own rule.
      if (edge > 0.45 || me.overlordId || other.overlordId || hasVassals(sv, me)) return 0
      const fear = sv.civs.reduce((most, x) => (x === me ? most : Math.max(most, surveyedThreat(sv, w, me.id, x.id))), 0)
      return 1.3 * fear - 0.4 * m.ambition - 0.2 * m.aggression + 0.3 * m.caution + 0.4 * me.crisis + Math.min(0, rel.opinion) / 300 + clamp01(0.45 - edge) * 0.4
    }
  }
}

/** Terms and reasons in words, taken from what each side stands to gain. */
function draft(ctx: SimContext, sv: Survey, me: Civ, other: Civ, rel: Relation, kind: Kind): { years: number; terms: string[]; cause: string; causes: number[] } {
  const { w } = ctx
  const f = pairFacts(sv, w, rel.a, rel.b)
  const span = Math.round(10 + rel.trust / 5)
  switch (kind) {
    case 'trade': {
      const wants = bargains(sv, me, other), offers = bargains(sv, other, me)
      const list = (goods: number[]): string => goods.slice(0, 3).map((g) => GOODS[g]!.replace('_', ' ')).join(', ')
      return {
        years: span, terms: ['Traders of both sides may cross and sell freely', ...(wants.length ? [`${other.name} sells ${list(wants)}`] : []), ...(offers.length ? [`${me.name} sells ${list(offers)}`] : [])],
        cause: wants.length ? `${list(wants)} cost less in ${other.name} than in ${me.name}` : f.volume > 0 ? `Goods worth ${Math.round(f.volume)} a year already passed between them` : `${me.name} and ${other.name} live within reach of each other and are on speaking terms`, causes: [],
      }
    }
    case 'non_aggression':
      return { years: span, terms: ['Neither side will attack the other'], cause: `Tension between them stood at ${Math.round(rel.tension)} out of 100 and ${me.name} did not want a war (${rel.lastReason})`, causes: eventsBehind(rel) }
    case 'border':
      return { years: span + 20, terms: [`The border of about ${borderKm(w, f)} km stays where it runs today`, 'Quarrels along it go to elders of both sides'], cause: `Disputes along the shared border had raised tension to ${Math.round(rel.tension)} out of 100`, causes: eventsBehind(rel) }
    case 'alliance': {
      const danger = commonThreat(ctx, sv, me, other)
      const [big, small] = sv.strength.get(me.id)! >= sv.strength.get(other.id)! ? [me, other] : [other, me]
      const guard = sv.strength.get(big.id)! > 2.5 * sv.strength.get(small.id)!
      return {
        years: span + 5, terms: [guard ? `${big.name} guarantees the independence of ${small.name}` : 'An attack on one is an attack on both', 'Each shares its maps with the other'],
        cause: danger ? `Both feared ${danger.civ.name}` : `Long trust between ${me.name} and ${other.name}: ${rel.lastReason}`,
        causes: danger ? [me, other].flatMap((c) => {
          const r = relationOf(w, c.id, danger.civ.id)
          return r ? [w.wars.get(r.atWar)?.eventId ?? 0, ...eventsBehind(r)] : []
        }) : [],
      }
    }
    case 'research':
      return { years: 15, terms: ['Scholars may study and teach in either land'], cause: `Each side had learned things the other had not: ${known(me, other).length} known only in ${other.name}, ${known(other, me).length} only in ${me.name}`, causes: [] }
    case 'vassalage':
      return { years: 0, terms: [`${me.name} pays a yearly tribute to ${other.name}`, `${other.name} protects ${me.name} from attack`, `${me.name} keeps its own customs and leader`], cause: `${other.name} was ${(sv.strength.get(other.id)! / Math.max(1, sv.strength.get(me.id)!)).toFixed(1)} times as strong as ${me.name}, which feared attack`, causes: eventsBehind(rel) }
  }
}

/** Would `other` say yes? Its own interest, the proposer's gift for persuasion, and some chance. */
function accepts(ctx: SimContext, sv: Survey, other: Civ, me: Civ, rel: Relation, kind: Kind): boolean {
  const luck = ctx.rng(`diplomacy:answer:${rel.id}:${kind}:${me.id}`).range(-0.08, 0.08)
  return worth(ctx, sv, other, me, rel, kind) + 0.12 * (sv.minds.get(me.id)!.skill - 0.3) + (rel.trust - 30) / 500 + luck > 0.27
}

/** The leader picks the agreement worth most this year and proposes it. Returns the treaty signed, if any. */
export function considerPacts(ctx: SimContext, sv: Survey, me: Civ): Treaty | null {
  const { w } = ctx
  const rels = dealings(sv, w, me.id)
  if (w.treaties.filter((t) => t.endedTick < 0 && t.members.includes(me.id)).length >= capacity(me)) return null
  let best: { value: number; other: Civ; rel: Relation; kind: Kind } | null = null
  for (const rel of rels) {
    if (rel.atWar) continue
    const other = w.civs.must(otherIn(rel, me.id))
    const pacts = treatiesBetween(w, me.id, other.id)
    if (pacts.some((t) => t.kind === 'embargo' || t.kind === 'vassalage')) continue
    // A refusal is respected for five years.
    if (rel.memories?.some((m) => m.kind === 'refusal' && ctx.tick - m.tick < 20)) continue
    for (const kind of me.overlordId ? OFFERS : [...OFFERS, 'vassalage' as const]) {
      if (pacts.some((t) => t.kind === kind || (kind === 'non_aggression' && (t.kind === 'alliance' || t.kind === 'peace')))) continue
      const value = worth(ctx, sv, me, other, rel, kind)
      if (value > Math.max(0.3, best?.value ?? 0)) best = { value, other, rel, kind }
    }
  }
  if (!best) return null
  const { other, rel, kind } = best
  // A stronger civ asked for protection says yes unless it wants no part of the danger.
  const yes = kind === 'vassalage' ? sv.minds.get(other.id)!.ambition + sv.minds.get(other.id)!.expansion > 0.7 : accepts(ctx, sv, other, me, rel, kind)
  if (!yes) {
    shift(rel, -1, 0, -1)
    rememberBetween(ctx, rel, { kind: 'refusal', opinion: -1, reason: `${other.name} declined a ${treatyLabel(kind)} offered by ${me.name}`, eventId: 0, against: other.id })
    return null
  }
  const d = draft(ctx, sv, me, other, rel, kind)
  if (kind === 'vassalage') me.overlordId = other.id
  return signTreaty(ctx, kind, [other.id, me.id], d.years, d.terms, d.cause, d.causes)
}

/** A strong civ may demand submission from a weak neighbour. Refusal leaves bad blood. */
export function demandSubmission(ctx: SimContext, sv: Survey, me: Civ, will: number): Treaty | null {
  if (me.overlordId || will < 0.35) return null
  const { w } = ctx
  for (const rel of dealings(sv, w, me.id)) {
    const other = w.civs.must(otherIn(rel, me.id))
    if (rel.atWar || rel.tension < 35 || other.overlordId || hasVassals(sv, other) || pairFacts(sv, w, rel.a, rel.b).reach < 0.4 || treatyBetween(w, me.id, other.id, 'alliance')) continue
    const ratio = sv.strength.get(me.id)! / Math.max(1, sv.strength.get(other.id)!)
    if (ratio < 2.5 || rel.memories?.some((m) => m.kind === 'refusal' && ctx.tick - m.tick < 60)) continue
    const m = sv.minds.get(other.id)!
    const friends = sv.civs.some((x) => x !== me && x !== other && treatyBetween(w, other.id, x.id, 'alliance'))
    const yield_ = clamp01((ratio - 2) / 6) + 0.5 * m.caution - 0.5 * m.ambition - 0.3 * m.aggression - (friends ? 0.35 : 0) + ctx.rng(`diplomacy:demand:${rel.id}`).range(-0.15, 0.15)
    const cause = `${me.name} had ${ratio.toFixed(1)} times the strength of ${other.name} and demanded its submission`
    if (yield_ > 0.35) {
      other.overlordId = me.id
      return signTreaty(ctx, 'vassalage', [me.id, other.id], 0, [`${other.name} pays a yearly tribute to ${me.name}`, `${me.name} protects ${other.name} from attack`, `${other.name} keeps its own customs and leader`], cause, eventsBehind(rel))
    }
    const eventId = ctx.emit({
      type: 'treaty', importance: 2, title: `${other.name} refused to submit to ${me.name}`,
      description: `${me.name} demanded tribute from ${other.name}. ${friends ? `${other.name} counted on its allies and refused.` : `${other.name} refused.`}`,
      cause, causes: eventsBehind(rel), civs: [me.id, other.id], people: [me.leaderId, other.leaderId], cell: w.settlements.get(other.capitalId)?.cell ?? -1,
    })
    shift(rel, -10, 14, -5)
    rel.lastReason = `${other.name} refused to submit to ${me.name}`
    rememberBetween(ctx, rel, { kind: 'refusal', opinion: -10, reason: rel.lastReason, eventId, against: 0 })
    return null
  }
  return null
}

/** Closing the markets to a civ we resent, when we can do without its trade. */
export function considerEmbargo(ctx: SimContext, sv: Survey, me: Civ): Treaty | null {
  const { w } = ctx
  for (const rel of dealings(sv, w, me.id)) {
    if (rel.atWar || rel.opinion > -25 || rel.tension < 45) continue
    const other = w.civs.must(otherIn(rel, me.id))
    const pacts = treatiesBetween(w, me.id, other.id), volume = pairFacts(sv, w, rel.a, rel.b).volume
    const accord = pacts.find((t) => t.kind === 'trade')
    if (pacts.some((t) => t.kind === 'embargo' || t.kind === 'alliance' || t.kind === 'vassalage') || (volume <= 0 && !accord)) continue
    // Markets opened by the terms of a peace stay open as long as it is kept.
    if (accord && pacts.some((t) => t.kind === 'peace' && t.signedTick === accord.signedTick)) continue
    const m = sv.minds.get(me.id)!
    const anger = -rel.opinion / 100 + rel.tension / 200 + 0.3 * (m.aggression - 0.5) - rel.trade / 140 - 0.25 * m.market
    if (anger < 0.45) continue
    const causes = eventsBehind(rel)
    if (accord) breakTreaty(ctx, accord, me.id, `${me.name} no longer wanted to trade with ${other.name}: ${rel.lastReason}`, causes)
    return signTreaty(ctx, 'embargo', [me.id, other.id], 8, [volume >= 1 ? `Goods worth ${Math.round(volume)} a year may no longer pass` : 'No goods may pass between the two'], `${me.name} resents ${other.name}: ${rel.lastReason}`, accord ? [accord.eventId, ...causes] : causes)
  }
  return null
}

/** Unmarried adult of the leader's close family (or the leader), of the given sex, best standing first. */
function suitor(ctx: SimContext, civ: Civ, sex: 0 | 1): number {
  const p = ctx.w.people, leader = p.row(civ.leaderId)
  if (leader < 0 || p.dead[leader]) return -1
  let best = -1
  const places = new Set([p.settlement[leader]!, civ.capitalId])
  for (const sid of places) for (const r of ctx.residents(sid)) {
    if (p.sex[r] !== sex || p.spouse[r] || p.army[r] || p.flags[r]! & (FLAG.captive | FLAG.exile)) continue
    const age = p.ageYears(r, ctx.tick)
    if (age < 17 || age > 42) continue
    const kin = r === leader || p.mother[r] === civ.leaderId || p.father[r] === civ.leaderId
      || (p.mother[r]! > 0 && p.mother[r] === p.mother[leader]) || (p.father[r]! > 0 && p.father[r] === p.father[leader])
    if (kin && (best < 0 || p.status[r]! > p.status[best]!)) best = r
  }
  return best
}
const sharesParent = (p: SimContext['w']['people'], a: number, b: number): boolean =>
  (p.mother[a]! > 0 && p.mother[a] === p.mother[b]) || (p.father[a]! > 0 && p.father[a] === p.father[b])

/** Two ruling families tie themselves together through a real couple. The one from the weaker side moves. */
export function considerMarriage(ctx: SimContext, sv: Survey, me: Civ): boolean {
  if (!hereditary(me)) return false
  const { w } = ctx, p = w.people
  for (const rel of dealings(sv, w, me.id)) {
    if (rel.atWar || rel.opinion < 5 || rel.trust < 22 || rel.memories?.some((m) => m.kind === 'marriage' && ctx.tick - m.tick < 80)) continue
    const other = w.civs.must(otherIn(rel, me.id))
    if (!hereditary(other) || pairFacts(sv, w, rel.a, rel.b).reach < 0.2) continue
    for (const sex of [0, 1] as const) {
      const x = suitor(ctx, me, sex), y = x < 0 ? -1 : suitor(ctx, other, sex === 0 ? 1 : 0)
      if (y < 0 || Math.abs(p.bornTick[x]! - p.bornTick[y]!) > 80 || sharesParent(p, x, y)) continue
      const xi = p.id[x]!, yi = p.id[y]!
      const cause = `${me.name} and ${other.name} wanted a lasting tie between their rulers`, before = w.history.nextEventId
      marry(ctx, x, y, cause)
      if (p.spouse[x] !== yi) return false
      const wedding = w.history.nextEventId > before ? w.history.nextEventId - 1 : 0
      const meStays = xi === me.leaderId || (yi !== other.leaderId && sv.strength.get(me.id)! >= sv.strength.get(other.id)!)
      // Two reigning leaders each keep their own seat.
      if (!(xi === me.leaderId && yi === other.leaderId)) ctx.move(meStays ? y : x, p.settlement[meStays ? x : y]!)
      const home = w.settlements.get(p.settlement[meStays ? x : y]!)
      const eventId = ctx.emit({
        type: 'treaty', importance: 2, title: `A marriage joined the ruling families of ${me.name} and ${other.name}`,
        description: `${p.fullName(x)} of ${me.name}, aged ${Math.floor(p.ageYears(x, ctx.tick))}, married ${p.fullName(y)} of ${other.name}, aged ${Math.floor(p.ageYears(y, ctx.tick))}${home ? `. The couple lives in ${home.name}` : ''}.`,
        cause: `${cause}: ${rel.lastReason}`, causes: [wedding], people: [xi, yi, me.leaderId, other.leaderId], civs: [me.id, other.id],
        cell: home?.cell ?? -1, settlements: home ? [home.id] : [], consequences: [`${me.name} and ${other.name} think better of each other`],
      })
      shift(rel, 10, -10, 8)
      rel.lastReason = `${p.given[x]} of ${me.name} and ${p.given[y]} of ${other.name} married`
      rememberBetween(ctx, rel, { kind: 'marriage', opinion: 18, reason: rel.lastReason, eventId, against: 0 })
      return true
    }
  }
  return false
}

/** A vassal that has grown, or whose overlord has weakened, may stop paying. */
export function considerIndependence(ctx: SimContext, sv: Survey, me: Civ): boolean {
  const bond = me.overlordId ? treatyBetween(ctx.w, me.id, me.overlordId, 'vassalage') : undefined
  const over = ctx.w.civs.get(me.overlordId)
  if (!bond || !over || !sv.strength.has(over.id)) return false
  const m = sv.minds.get(me.id)!
  const ratio = sv.strength.get(over.id)! / Math.max(1, sv.strength.get(me.id)!)
  const urge = 0.5 * m.ambition + 0.2 * m.risk + 0.4 * over.crisis + 0.3 * over.warWeariness - 0.15 * ratio + 0.15
  if (urge < 0.35 || !ctx.rng(`diplomacy:independence:${me.id}`).chance(urge * 0.4)) return false
  breakTreaty(ctx, bond, me.id, ratio < 1.5 ? `${me.name} had grown to ${Math.round(100 / Math.max(0.01, ratio))} percent of the strength of ${over.name}` : `${over.name} was weakened by trouble at home and could not enforce its rule`)
  return true
}

/** Yearly effects of standing treaties: tribute paid and knowledge exchanged. */
export function upholdTreaties(ctx: SimContext, sv: Survey): void {
  const { w } = ctx
  for (const t of w.treaties) {
    if (t.endedTick >= 0) continue
    const a = w.civs.must(t.members[0]!), b = w.civs.must(t.members[1]!)
    if (t.kind === 'vassalage') {
      if (relationOf(w, a.id, b.id)?.atWar) continue
      const tribute = Math.max(0, b.treasury) * 0.08
      b.treasury -= tribute
      a.treasury += tribute
    } else if (t.kind === 'research') { teach(ctx, sv, t, a, b); teach(ctx, sv, t, b, a) }
  }
}
/** Scholars bring home one technique the capital lacks, when the groundwork for it is known there. */
function teach(ctx: SimContext, sv: Survey, t: Treaty, from: Civ, to: Civ): void {
  const rng = ctx.rng(`diplomacy:teach:${t.id}:${to.id}`)
  if (!rng.chance(0.1 * ctx.w.config.rates.discovery)) return
  const school = sv.towns.get(to.id)?.find((s) => s.id === to.capitalId), source = sv.towns.get(from.id)?.find((s) => s.id === from.capitalId)
  if (!school || !source) return
  const ready = TECH_DEFS.filter((d) => hasTech(source, d.id) && !hasTech(school, d.id) && d.requires.every((group) => group.some((x) => hasTech(school, x))))
  if (ready.length) grantTech(ctx, school, rng.pick(ready).id, `Taught by scholars of ${from.name} under the ${t.name}`, 0, [t.eventId])
}

/** A term has run out: both sides renew what still serves them, otherwise it lapses honourably. */
export function expire(ctx: SimContext, sv: () => Survey, treatyId: number): void {
  const { w } = ctx
  const t = w.treaties.get(treatyId)
  if (!t || t.endedTick >= 0 || t.expiresTick < 0 || t.expiresTick > ctx.tick) return
  const [a, b] = t.members.map((id) => w.civs.must(id)) as [Civ, Civ]
  const rel = relationOf(w, a.id, b.id)
  const years = Math.round((ctx.tick - t.signedTick) / 4)
  let renew = false
  if (rel && !rel.atWar && a.endedTick < 0 && b.endedTick < 0) {
    if (t.kind === 'embargo') renew = rel.opinion < -30 && rel.tension > 40 && ctx.rng(`diplomacy:renew:${t.id}`).chance(0.5)
    else if (t.kind === 'vassalage') renew = sv().strength.get(a.id)! > 1.4 * sv().strength.get(b.id)!
    // A border or pact that has kept the peace is worth keeping even when nobody is afraid any more, except to a warlike leader.
    else if ((t.kind === 'border' || t.kind === 'non_aggression') && rel.tension < 55 && rel.trust > 20) renew = Math.max(warAppetite(ctx, a), warAppetite(ctx, b)) < 0.45
    else if (t.kind !== 'peace') renew = worth(ctx, sv(), a, b, rel, t.kind) > 0.15 && worth(ctx, sv(), b, a, rel, t.kind) > 0.15
  }
  if (renew) {
    // An agreement that has lasted is renewed for half as long again as it has stood, up to 40 years.
    const span = t.kind === 'embargo' ? 8 : Math.min(40, Math.round((t.expiresTick - t.signedTick) / 4 * 1.5))
    t.expiresTick = ctx.tick + span * 4
    ctx.schedule(t.expiresTick, 'diplomacy:expire', { treatyId })
    ctx.consequence(t.eventId, `Renewed in year ${ctx.year} for ${span} years`)
    if (rel) shift(rel, 2, 0, t.kind === 'embargo' ? 0 : 4)
    return
  }
  endTreaty(ctx, t)
  // The end of a truce after a war is not news; it only frees both sides.
  if (rel && t.kind !== 'embargo') shift(rel, 0, 0, 4)
  if (t.kind === 'peace') return
  if (isRoutine(t.kind)) {
    ctx.consequence(t.eventId, `The ${t.name} ran out in year ${ctx.year} after ${years} years and was not renewed`)
    return
  }
  ctx.emit({
    type: t.kind === 'embargo' ? 'embargo' : 'treaty', importance: 1, title: t.kind === 'embargo' ? `The ${t.name} was lifted` : `The ${t.name} ran out`,
    description: t.kind === 'embargo' ? `${a.name} let trade with ${b.name} resume after ${years} years.` : `The ${treatyLabel(t.kind)} between ${a.name} and ${b.name} ended after ${years} years and was not renewed.`,
    cause: t.kind === 'embargo' ? `The anger behind it had cooled: ${rel?.lastReason ?? 'the two no longer deal with each other'}` : `Its term was over and at least one side gained too little from it${rel ? ` (tension ${Math.round(rel.tension)} out of 100, opinion ${Math.round(rel.opinion)})` : ''}`,
    causes: [t.eventId], civs: t.members, cell: w.settlements.get(a.capitalId)?.cell ?? -1,
  })
}
