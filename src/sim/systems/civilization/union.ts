/** Coming together: new polities, settlements that join them, mergers and vassals. */
import type { Civ, Settlement, SimContext, Treaty } from '../../types.ts'
import { GOODS, TECH_INDEX } from '../../constants.ts'
import { bitHas } from '../../core/bitset.ts'
import { clamp01, log2, rateToChance } from '../../core/dmath.ts'
import { distanceKm } from '../../core/geo.ts'
import type { Rng } from '../../core/rng.ts'
import { cultureDistance } from '../culture.ts'
import { treatyBetween } from '../diplomacy.ts'
import { addStock, takeStock } from '../economy.ts'
import { speechBarrier } from '../language.ts'
import { changeGovernment } from '../politics.ts'
import { dissolve, foundCiv, moveSettlement } from './registry.ts'
import { axis, because, dominantPerson, eventIds, headcount, heaviest, isTownlike, livingCiv, plural } from './shared.ts'
import type { Reason } from './shared.ts'
import { remoteness } from './stability.ts'
import { closeTo, contactKm, longestContactKm, threatTo, tiesBetween, tradeIndex } from './ties.ts'
import type { Ties } from './ties.ts'

const FOOD = GOODS.indexOf('food')
/** Living settlements by civ id. */
export type Groups = Map<number, Settlement[]>
function groupsNow(ctx: SimContext): Groups {
  const m: Groups = new Map()
  for (const s of ctx.settlements()) if (s.civId) { const l = m.get(s.civId); if (l) l.push(s); else m.set(s.civId, [s]) }
  return m
}

/** Yearly chance that a close-knit group of 120 people in permanent places founds a polity. Those who can walk away from any ruler rarely do. */
const FOUNDING_RATE = 0.0075, ROAMING = 0.2
/** Ties that make common rule thinkable: same speech and customs, or one of them with kin, trade and a shared danger. */
const COMMON_GROUND = 0.55

/** Each free settlement weighs its ties once in this many years, a third of them every year. */
const ROTATION = 3
const isDue = (ctx: SimContext, s: Settlement): boolean => (s.id + ctx.year) % ROTATION === 0

const independent = (ctx: SimContext): Settlement[] => ctx.settlements().filter((s) => s.civId === 0 && s.occupierId === 0 && s.population >= 8)

/** Independent neighbours with enough in common unite; a large town may organise on its own. */
export function formPolities(ctx: SimContext): void {
  const { w } = ctx
  const free = independent(ctx)
  if (free.length === 0) return
  const trade = tradeIndex(w)
  const rng = ctx.rng('civ:formation')
  const ruled = ctx.settlements().filter((s) => s.civId > 0)
  const range = longestContactKm(ctx)
  const taken = new Set<number>()
  for (const seed of free) {
    if (taken.has(seed.id) || !isDue(ctx, seed)) continue
    if (isTownlike(seed) && seed.population >= 220 && foundAlone(ctx, seed, 'city_state', 0.02 * (seed.population / 300), rng)) { taken.add(seed.id); continue }
    const links = closeTo(w, seed, free, range)
      .flatMap((s) => {
        if (taken.has(s.id)) return []
        const t = tiesBetween(ctx, seed, s, trade)
        return t && t.score >= COMMON_GROUND ? [{ s, t }] : []
      })
      .sort((x, y) => y.t.score - x.t.score || x.s.id - y.s.id).slice(0, 5)
    // The largest place takes the initiative, so each cluster is weighed once per rotation.
    if (links.length === 0) {
      // A village far from everyone, whose own daughters may follow it.
      if (!seed.mobile && seed.population >= LONE_VILLAGE && ctx.tick - seed.foundedTick >= 160 && foundAlone(ctx, seed, undefined, 0.006 * (seed.population / 100), rng)) taken.add(seed.id)
      continue
    }
    if (links.some(({ s }) => s.population > seed.population || (s.population === seed.population && s.id < seed.id))) continue
    const group = [seed, ...links.map((l) => l.s)]
    const people = headcount(group)
    if (people < 80) continue
    const leader = dominantPerson(ctx, group)
    const threat = threatTo(ctx, seed) ?? threatTo(ctx, links[0]!.s)
    const settled = headcount(group.filter((s) => !s.mobile)) / people
    const order = 0.5 + 0.5 * axis(w, seed.cultureId, 'hierarchy') + 0.5 * axis(w, seed.cultureId, 'collectivism')
    const example = ruled.some((s) => distanceKm(w.planet, s.cell, seed.cell) < contactKm(w, s, seed) * 2) ? 1.6 : 1
    const rate = FOUNDING_RATE * (people / 120) * (ROAMING + (1 - ROAMING) * settled) * (threat ? 2.5 : 1) * (0.6 + 1.2 * leader.standing) * order * example
    if (!rng.chance(rateToChance(rate, ROTATION))) continue
    const reasons: Reason[] = [
      ...links[0]!.t.reasons, ...(threat ? [threat] : []),
      ...(leader.standing > 0.45 ? [{ weight: 0.3 * leader.standing, text: `the standing of ${leader.name}` }] : []),
    ]
    foundCiv(ctx, group, { leaderId: leader.id, cause: `What drew them together: ${because(reasons, 4)}`, causes: eventIds(heaviest(reasons, 4)) })
    for (const s of group) taken.add(s.id)
  }
}

/** Smallest village that raises rulers of its own when it has nobody to unite with. */
const LONE_VILLAGE = 80
/** One place organises itself. */
function foundAlone(ctx: SimContext, s: Settlement, kind: Civ['kind'] | undefined, rate: number, rng: Rng): boolean {
  const written = bitHas(s.known, TECH_INDEX.writing) || bitHas(s.known, TECH_INDEX.law_codes)
  if (!rng.chance(rateToChance(rate * (written ? 1.5 : 1), ROTATION))) return false
  const threat = threatTo(ctx, s)
  foundCiv(ctx, [s], {
    ...(kind && { kind }), leaderId: dominantPerson(ctx, [s]).id,
    cause: `${s.name} had grown to ${s.population} people and needed common rules for land, stores and defence${threat ? `, all the more after ${threat.text}` : ''}`,
    causes: threat ? eventIds([threat]) : [],
  })
  return true
}

// ───────── growth
/** Settlements a polity can govern before new ones stop joining. */
const CAPACITY: Record<Civ['kind'], number> = { tribe: 6, chiefdom: 10, city_state: 6, kingdom: 16, state: 24, empire: 44, federation: 32, league: 16 }
/** A working chancery lets the same form of rule hold up to half as many places again. */
export const capacityOf = (civ: Civ): number => CAPACITY[civ.kind] * (1 + 0.5 * (civ.institutions.find((i) => i.kind === 'bureaucracy')?.strength ?? 0))

/** Independent settlements near a polity join it through shared ways, protection, a better life, family ties of rulers, or pressure. */
export function attractNeighbours(ctx: SimContext, groups: Groups): void {
  const { w } = ctx
  const free = independent(ctx)
  if (free.length === 0 || groups.size === 0) return
  const trade = tradeIndex(w)
  const rng = ctx.rng('civ:growth')
  const range = longestContactKm(ctx)
  for (const s of free) {
    if (!isDue(ctx, s)) continue
    let best: { civ: Civ; rate: number; reasons: Reason[] } | null = null
    for (const [civId, list] of groups) {
      const civ = w.civs.must(civId)
      const room = 1 - list.length / capacityOf(civ)
      if (civ.endedTick >= 0 || room <= 0) continue
      let near: Settlement | undefined, km = Infinity
      for (const m of closeTo(w, s, list, range)) { const d = distanceKm(w.planet, m.cell, s.cell); if (d < km) { km = d; near = m } }
      if (!near) continue
      const ties = tiesBetween(ctx, s, near, trade)
      if (!ties) continue
      const { rate, reasons } = pull(ctx, civ, list, s, ties)
      if (rate * room > (best?.rate ?? 0)) best = { civ, rate: rate * room, reasons }
    }
    if (!best || !rng.chance(rateToChance(best.rate, ROTATION))) continue
    moveSettlement(ctx, s, best.civ.id, `${s.name} was won over by ${because(best.reasons)}`, eventIds(heaviest(best.reasons)))
    groups.get(best.civ.id)!.push(s)
  }
}

/** Yearly rate at which a free settlement joins a civ, with what speaks for it. */
function pull(ctx: SimContext, civ: Civ, list: readonly Settlement[], s: Settlement, ties: Ties): { rate: number; reasons: Reason[] } {
  const { w } = ctx
  const p = w.people
  // Nobody joins a ruler whose word would hardly reach them.
  const seat = w.settlements.get(civ.capitalId), near = seat ? clamp01(1.2 - remoteness(ctx, civ, seat, s)) : 0
  if (near === 0) return { rate: 0, reasons: [] }
  const plenty = list.reduce((n, m) => n + m.prosperity * m.population, 0) / Math.max(1, headcount(list))
  const threat = threatTo(ctx, s)
  const ruler = p.row(civ.leaderId), consort = ruler >= 0 ? p.row(p.spouse[ruler]!) : -1
  const wed = [ruler, consort].some((r) => r >= 0 && p.birthSettlement[r] === s.id)
  const size = headcount(list) / Math.max(1, s.population)
  const pressure = clamp01(log2(size) / 5) * (0.3 + axis(w, civ.cultureId, 'martial')) * (w.planet.owner[s.cell] === civ.id ? 1.5 : 1) * w.config.rates.conflict
  const reasons: Reason[] = [
    ...ties.reasons,
    ...(threat && size > 2 ? [{ ...threat, text: `protection from ${threat.text}` }] : []),
    { weight: 0.4 * Math.max(0, plenty - s.prosperity), text: `the better living in ${civ.name}` },
    ...(wed ? [{ weight: 0.2, text: `the marriage and family ties of ${p.fullName(ruler)}` }] : []),
  ]
  const attraction = reasons.reduce((n, r) => n + r.weight, 0)
  reasons.push({ weight: 0.35 * pressure, text: `the pressure of ${civ.name}, ${Math.round(size)} times its size` })
  return { rate: near * (0.08 * Math.max(0, attraction - 0.5) * (0.5 + civ.government.legitimacy) + 0.012 * pressure), reasons }
}

// ───────── mergers
/** One civ takes in another whole. Used for federations, dynastic unions and annexed vassals. */
export function mergeCivs(ctx: SimContext, keep: Civ, gone: Civ, cause: string, causes: number[] = [], federal = false): number {
  const event = dissolve(ctx, gone, cause, causes, keep.id)
  if (event && federal && keep.government.kind !== 'federation') changeGovernment(ctx, keep, 'federation', `Union with ${gone.name} on equal terms`, [event])
  return event
}

/** 0..1 how well one capital could govern both realms: near enough, and not too many places for one rule. */
function governable(ctx: SimContext, keep: Civ, gone: Civ, places: Groups): number {
  const a = ctx.w.settlements.get(keep.capitalId), b = ctx.w.settlements.get(gone.capitalId)
  if (!a || !b) return 0
  const n = (places.get(keep.id)?.length ?? 0) + (places.get(gone.id)?.length ?? 0)
  return clamp01(1.3 - remoteness(ctx, keep, a, b)) * clamp01(2 - n / capacityOf(keep))
}

/** Yearly chance that a small people of the same speech and customs gives itself up to a greater neighbour close by. */
const ACCESSION = 0.0045

/** Allies of long standing federate, ruling houses joined by marriage or inheritance unite, and small peoples join greater kin. */
export function mergePolities(ctx: SimContext, places: Groups = groupsNow(ctx)): void {
  const { w } = ctx
  const rng = ctx.rng('civ:mergers')
  for (const r of [...w.relations.all()]) {
    const a = livingCiv(w, r.a), b = livingCiv(w, r.b)
    if (!a || !b || r.atWar || r.opinion < 10 || a.overlordId || b.overlordId) continue
    const [keep, gone] = a.population >= b.population ? [a, b] : [b, a]
    const seatA = w.settlements.get(a.capitalId), seatB = w.settlements.get(b.capitalId)
    if (!seatA || !seatB) continue
    const custom = 1 - clamp01(cultureDistance(w, a.cultureId, b.cultureId)), speech = 1 - clamp01(speechBarrier(w, seatA, seatB))
    const room = governable(ctx, keep, gone, places)
    if (room === 0) continue
    const dynasty = r.opinion >= 30 ? dynasticLink(ctx, keep, gone) : ''
    if (dynasty) {
      if (rng.chance(rateToChance(0.03 * room * (0.3 + 0.7 * custom), 1))) mergeCivs(ctx, keep, gone, dynasty)
      continue
    }
    const pact: Treaty | undefined = treatyBetween(w, a.id, b.id, 'alliance')
    const years = pact ? Math.floor((ctx.tick - pact.signedTick) / 4) : 0
    const equals = gone.population > keep.population * 0.4
    if (!equals && custom + speech > 1.5) {
      const seat = w.settlements.get(gone.capitalId), threat = seat && threatTo(ctx, seat)
      if (rng.chance(rateToChance(ACCESSION * room * (threat ? 2 : 1) * (0.5 + keep.government.legitimacy), 1))) {
        mergeCivs(ctx, keep, gone, `${gone.name} counted only ${plural(gone.population, 'person', 'people')} beside the ${plural(keep.population, 'person', 'people')} of ${keep.name}, who spoke and lived as they did${threat ? `, and sought shelter from ${threat.text}` : ''}`, threat ? eventIds([threat]) : [])
        continue
      }
    }
    if (!pact || years < 20 || custom + speech < 1.3 || r.opinion < 50) continue
    if (!rng.chance(rateToChance(0.007 * room * Math.min(1.5, years / 40) * (r.opinion / 60) * (custom + speech - 1), 1))) continue
    mergeCivs(ctx, keep, gone, `${plural(years, 'year')} of alliance under the ${pact.name} and ${custom > 0.95 ? 'the same customs' : 'similar customs'} on both sides`, [pact.eventId], equals)
  }
}

/** Words for a union of ruling houses, or '' when there is none. */
function dynasticLink(ctx: SimContext, keep: Civ, gone: Civ): string {
  if (keep.government.succession !== 'heir' || gone.government.succession !== 'heir') return ''
  const p = ctx.w.people
  const x = p.row(keep.leaderId), y = p.row(gone.leaderId)
  if (x < 0 || y < 0) return ''
  if (x === y) return `${p.fullName(x)} had come to rule both ${keep.name} and ${gone.name}`
  if (p.spouse[x] === p.id[y]) return `${p.fullName(x)} of ${keep.name} and ${p.fullName(y)} of ${gone.name} are married`
  for (const parent of [p.mother[y]!, p.father[y]!]) {
    if (parent > 0 && parent === p.id[x]) return `${p.fullName(y)} of ${gone.name} is a child of ${p.fullName(x)}, who rules ${keep.name}`
    if (parent > 0 && (parent === p.mother[x] || parent === p.father[x])) return `${p.fullName(x)} of ${keep.name} and ${p.fullName(y)} of ${gone.name} are children of the same parent`
  }
  return ''
}

// ───────── vassals
/** Share of the capital's food store that a vassal sends each year. Diplomacy moves the tribute in coin. */
const FOOD_TRIBUTE = 0.05

/** Vassals deliver tribute in kind, and after a generation or more of it similar peoples are annexed. */
export function runVassals(ctx: SimContext, places: Groups = groupsNow(ctx)): void {
  const { w } = ctx
  const rng = ctx.rng('civ:vassals')
  for (const v of ctx.civs()) {
    const lord = livingCiv(w, v.overlordId)
    if (!lord) { v.overlordId = 0; continue }
    const from = w.settlements.get(v.capitalId), to = w.settlements.get(lord.capitalId)
    if (from && to && from.foodSecurity >= 1) {
      const food = takeStock(ctx, from, 'food', from.stock[FOOD]! * FOOD_TRIBUTE)
      if (food > 0) addStock(ctx, to, 'food', food)
    }
    const bond = treatyBetween(w, v.id, lord.id, 'vassalage')
    const years = bond ? Math.floor((ctx.tick - bond.signedTick) / 4) : 0
    if (!bond || years < 30 || lord.crisis > 0.4 || lord.population < v.population * 2 || cultureDistance(w, v.cultureId, lord.cultureId) > 0.35) continue
    if (rng.chance(rateToChance(0.015 * governable(ctx, lord, v, places), 1))) mergeCivs(ctx, lord, v, `${plural(years, 'year')} of tribute and shared customs had left ${v.name} little rule of its own`, [bond.eventId])
  }
}
