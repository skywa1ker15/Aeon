/** Decisions to go to war and to make peace. The fighting itself belongs to warfare. */
import { TECH_INDEX } from '../constants.ts'
import type { DepositKind, Good, Tech, WarGoal } from '../constants.ts'
import { GOODS } from '../constants.ts'
import { bitHas } from '../core/bitset.ts'
import { clamp01 } from '../core/dmath.ts'
import type { Civ, Relation, SimContext, War, World } from '../types.ts'
import { knowsDeposit } from './exploration.ts'
import { ideologicalAffinity } from './ideology.ts'
import { warAppetite } from './politics.ts'
import { religiousAffinity } from './religion.ts'
import { declareWar, endWar } from './warfare.ts'
import { eventsBehind, followWars } from './diplomacy-climate.ts'
import { otherIn, sentence, treatiesBetween, treatyBetween, vividness, wordOf } from './diplomacy-relations.ts'
import { borderKm, dealings, pairFacts, reckoning } from './diplomacy-survey.ts'
import type { PairFacts, Survey } from './diplomacy-survey.ts'

/** Ore each technique needs. */
const ORE_USE: readonly [Tech, DepositKind & Good][] = [
  ['copper_working', 'copper'], ['bronze', 'tin'], ['iron_smelting', 'iron'], ['currency', 'gold'], ['food_drying', 'salt'],
  ['coal_mining', 'coal'], ['oil_refining', 'oil'], ['nuclear_power', 'uranium'], ['electronics', 'rare_earth'],
]
/** Ore the civ can work, neither owns nor stocks, and has on its own map as lying on the other side's land. */
export function coveted(w: World, sv: Survey, me: Civ, other: Civ): (DepositKind & Good)[] {
  const mine = sv.ores.get(me.id)!, { deposits, owner } = w.planet
  return ORE_USE.filter(([tech, ore]) => {
    if (mine.has(ore) || !bitHas(me.known, TECH_INDEX[tech]) || !deposits.find((d) => d.kind === ore && d.remaining > 0 && owner[d.cell] === other.id && knowsDeposit(w, me.mapId, d.id))) return false
    const held = sv.towns.get(me.id)!.reduce((sum, s) => sum + s.stock[GOODS.indexOf(ore)]!, 0)
    return held < me.population * 0.25
  }).map(([, ore]) => ore)
}

export interface Motive { goal: WarGoal; weight: number; text: string; causes: number[]; /** Ores the war would be fought for. */ prize?: War['prize'] }

/** Every reason `me` has to fight `other` right now, strongest first. Empty when there is nothing to fight over. */
export function motives(ctx: SimContext, sv: Survey, me: Civ, other: Civ, rel: Relation, f: PairFacts): Motive[] {
  const { w } = ctx
  const mind = sv.minds.get(me.id)!
  const out: Motive[] = []
  const add = (goal: WarGoal, weight: number, text: string, causes: number[] = [], prize?: War['prize']): void => { if (weight > 0.05) out.push({ goal, weight: Math.min(0.9, weight), text, causes, ...(prize ? { prize } : {}) }) }
  const food = sv.food.get(me.id)!, hungry = sv.hungriest.get(me.id)
  const plight = sv.plight.get(me.id) ?? 0
  const hungerEvents = [...(plight ? [plight] : []), ...eventsBehind(rel, (m) => m.kind === 'hunger')]
  const rivalry = eventsBehind(rel, (m) => m.kind === 'rivalry')

  if (me.overlordId === other.id) {
    const bond = treatyBetween(w, me.id, other.id, 'vassalage')
    add('independence', 0.3 + 0.4 * mind.ambition, `${me.name} is tired of paying tribute to ${other.name}`, bond ? [bond.eventId] : [])
  }
  if (f.border > 0) {
    add('territory', 0.05 + 0.3 * mind.expansion + Math.min(0.15, f.border / 120) + 0.6 * Math.max(0, 1 - food),
      `a disputed border about ${borderKm(w, f)} km long`, rivalry)
  }
  if (food < 0.85 && hungry && sv.food.get(other.id)! > food + 0.1) {
    add('resources', 0.25 + (1 - food), `hunger in ${hungry.name}, where food covers ${Math.round(hungry.foodSecurity * 100)} percent of need while ${other.name} has more`, hungerEvents)
  }
  const ores = coveted(w, sv, me, other)
  if (ores.length) add('resources', 0.3 + 0.1 * ores.length, `${me.name} has no ${ores.map((o) => o.replace('_', ' ')).join(' or ')} of its own and ${other.name} does`, [], ores)
  if (me.religionId && other.religionId) {
    const faith = religiousAffinity(w, me.religionId, other.religionId)
    const zeal = w.religions.get(me.religionId)?.zeal ?? 0
    if (faith < -0.15) add('religion', -faith * zeal + (me.government.kind === 'theocracy' ? 0.2 : 0), `the followers of ${w.religions.get(me.religionId)!.name} hold ${w.religions.get(other.religionId)?.name ?? 'the other faith'} to be false`)
  }
  if (me.ideologyId && other.ideologyId) {
    const creed = ideologicalAffinity(w, me.ideologyId, other.ideologyId)
    if (creed < -0.35) add('ideology', -creed * 0.5, `${w.ideologies.get(me.ideologyId)!.name} and ${w.ideologies.get(other.ideologyId)!.name} cannot accept each other's rule`)
  }
  const wrongs = (rel.memories ?? []).filter((m) => m.against === other.id && m.opinion < 0 && m.kind !== 'hunger')
  if (wrongs.length) {
    const weight = wrongs.reduce((sum, m) => sum - (m.opinion / 60) * vividness(m, ctx.tick), 0)
    const worst = wrongs.reduce((x, m) => (m.opinion * vividness(m, ctx.tick) < x.opinion * vividness(x, ctx.tick) ? m : x))
    add('revenge', weight, `${me.name} has not forgiven that ${worst.reason}`, eventsBehind(rel, (m) => m.against === other.id))
  }
  const shut = f.blocked[other.id === rel.a ? 0 : 1], embargo = treatyBetween(w, me.id, other.id, 'embargo')
  if (shut > 0) add('trade', 0.4 + 0.1 * shut, `${other.name} blocks ${shut} trade ${shut === 1 ? 'route' : 'routes'} of ${me.name}`)
  if (embargo && embargo.members[0] === other.id) add('trade', 0.35, `the ${embargo.name}`, [embargo.eventId])
  const held = sv.towns.get(me.id)!.find((s) => s.occupierId === other.id)
  const kin = held ?? sv.towns.get(other.id)!.find((s) => s.cultureId === me.cultureId && other.cultureId !== me.cultureId && s.unrest > 0.5)
  if (kin) add('liberation', held ? 0.6 : 0.45, held ? `${other.name} still occupies ${kin.name}` : `the people of ${kin.name} share the customs of ${me.name} and are restless under ${other.name}`)
  const ratio = sv.strength.get(me.id)! / Math.max(1, sv.strength.get(other.id)! * reckoning(ctx, rel, me.id))
  if (ratio > 2 && me.kind !== 'tribe' && f.reach > 0.4) {
    add('conquest', 0.1 + 0.35 * (mind.ambition + mind.expansion - 0.8) + Math.min(0.15, ratio / 40), `${me.name} counts on ${ratio.toFixed(1)} times the strength of ${other.name}`)
  }
  return out.sort((x, y) => y.weight - x.weight)
}

/** Fighters each side could count on: its own and those of allies, vassals and overlords. Partners come to a defence far more readily than to an attack. */
export function backing(w: World, sv: Survey, civ: Civ, against: Civ, attacking = false): number {
  let total = sv.strength.get(civ.id) ?? 0
  for (const ally of sv.civs) {
    if (ally === civ || ally === against) continue
    const bound = treatyBetween(w, civ.id, ally.id, 'alliance') || ally.overlordId === civ.id || civ.overlordId === ally.id
    if (bound && !treatyBetween(w, ally.id, against.id, 'alliance')) total += sv.strength.get(ally.id)! * (attacking ? 0.3 : 0.6)
  }
  return total
}

/** Years after a war until farms, purses and families have recovered enough for the next one to look as easy as the first. */
const RECOVERY_YEARS = 30
/** 0 straight after a war .. 1 once a generation has passed since this civ last fought another state. */
export function recovery(ctx: SimContext, me: Civ): number {
  let last = -Infinity
  for (const x of ctx.w.wars) if (x.kind !== 'raid' && x.endTick > last && (x.attackers.includes(me.id) || x.defenders.includes(me.id))) last = x.endTick
  return clamp01((ctx.tick - last) / (RECOVERY_YEARS * 4))
}

/** The leader weighs every neighbour and may attack one. Returns the war, if any. */
export function considerWar(ctx: SimContext, sv: Survey, me: Civ): War | null {
  const { w } = ctx
  const will = warAppetite(ctx, me)
  if (will < 0.14 || me.warWeariness > 0.5 || (sv.strength.get(me.id) ?? 0) < 3) return null
  const rels = dealings(sv, w, me.id)
  if (rels.some((r) => r.atWar)) return null
  const rested = recovery(ctx, me)
  let best: { score: number; other: Civ; rel: Relation; why: Motive[]; guess: number } | null = null
  for (const rel of rels) {
    if (rel.tension < 45) continue
    const other = w.civs.must(otherIn(rel, me.id)), f = pairFacts(sv, w, rel.a, rel.b)
    if (f.reach < 0.25 || other.overlordId === me.id || treatyBetween(w, me.id, other.id, 'alliance')) continue
    const why = motives(ctx, sv, me, other, rel, f)
    if (!why.length) continue
    const drive = 1 - why.reduce((calm, m) => calm * (1 - m.weight), 1)
    // The odds are weighed with the strength the other side is believed to have.
    const guess = reckoning(ctx, rel, me.id)
    const ratio = backing(w, sv, me, other, true) / Math.max(1, backing(w, sv, other, me) * guess)
    const odds = clamp01((ratio - 1 + 0.5 * sv.minds.get(me.id)!.risk) / 0.9)
    const pacts = treatiesBetween(w, me.id, other.id)
    const oath = pacts.some((t) => t.kind === 'peace') ? 0.12 : pacts.some((t) => t.kind === 'non_aggression') ? 0.25 : pacts.some((t) => t.kind === 'border') ? 0.6 : 1
    const score = clamp01((rel.tension - 40) / 38) * drive * odds * oath
    if (score > (best?.score ?? 0)) best = { score, other, rel, why, guess }
  }
  if (!best) return null
  const yearly =  best.score * clamp01((will - 0.12) / 0.45) * rested * rested * w.config.rates.conflict
  if (!ctx.rng(`diplomacy:war:${me.id}`).chance(yearly)) return null
  const top = best.why.slice(0, 3)
  const grudges = eventsBehind(best.rel)
  // The incident felt most strongly is named along with the aims.
  const sore = (best.rel.memories ?? []).filter((m) => m.eventId === grudges[0] || m.opinion <= -8).sort((x, y) => x.opinion * vividness(x, ctx.tick) - y.opinion * vividness(y, ctx.tick))[0]
  const reasons = top.map((m) => m.text)
  if (sore && !reasons.some((x) => x.includes(sore.reason))) reasons.push(sore.reason)
  const goal = top[0]!.goal, report = wordOf(best.rel, me.id, ctx.tick) > 0.25 ? best.rel.intel!.find((x) => x.by === me.id)!.eventId : 0
  if (best.guess < 0.8) reasons.push(`${me.name} took ${best.other.name} to be weaker than it was`)
  else if (report) reasons.push(`a spy had reported on the forces of ${best.other.name}`)
  const war = declareWar(ctx, me.id, best.other.id, goal, 'interstate', sentence(reasons.join('; ')), [...new Set([...top.flatMap((m) => m.causes), ...grudges, report])].filter((id) => id > 0),
    top.filter((m) => m.goal === goal).flatMap((m) => m.prize ?? []))
  if (war) followWars(ctx)
  return war
}

/** 0 fight on .. 1 end it at any price, for one principal of a war. */
export function wishForPeace(ctx: SimContext, sv: Survey, civ: Civ, war: War): number {
  const side = war.attackers.includes(civ.id) ? 1 : -1
  const years = (ctx.tick - war.startTick) / 4
  const lost = side > 0 ? war.casualties.attackers : war.casualties.defenders + war.casualties.civilians
  const m = sv.minds.get(civ.id)!
  return clamp01(0.1 + 0.6 * civ.warWeariness + Math.min(0.35, years * 0.035) - (side * war.score) / 250 + 0.4 * Math.max(0, 1 - sv.food.get(civ.id)!)
    + Math.min(0.3, (lost / Math.max(1, civ.population)) * 2) + 0.2 * (m.empathy - m.aggression) + 0.25 * civ.crisis)
}

/** The leading civ of each side may offer terms; the war ends when the other accepts. */
export function considerPeace(ctx: SimContext, sv: Survey, me: Civ): boolean {
  const { w } = ctx
  for (const war of w.wars) {
    if (war.endTick >= 0 || war.kind !== 'interstate' || ctx.tick - war.startTick < 8) continue
    const attacker = war.attackers[0] === me.id
    if (!attacker && war.defenders[0] !== me.id) continue
    const other = w.civs.get(attacker ? war.defenders[0]! : war.attackers[0]!)
    if (!other || !sv.minds.has(other.id)) continue
    const mine = wishForPeace(ctx, sv, me, war)
    if (mine < 0.5) continue
    const theirs = wishForPeace(ctx, sv, other, war) + 0.15 * sv.minds.get(me.id)!.skill + ctx.rng(`diplomacy:peace:${war.id}:${me.id}`).range(-0.1, 0.1)
    if (theirs >= 0.42) {
      endWar(ctx, war, `${me.name} asked for peace and ${other.name} agreed`)
      followWars(ctx)
      return true
    }
    ctx.emit({
      type: 'peace', importance: 1, title: `${other.name} refused peace with ${me.name}`,
      description: `${me.name} asked for an end to the ${war.name} after ${Math.floor((ctx.tick - war.startTick) / 4)} years. ${other.name} chose to fight on.`,
      cause: `${me.name} was worn down by the war, while ${other.name} still expected to gain from it`, causes: [war.eventId], civs: [me.id, other.id], people: [me.leaderId, other.leaderId],
      cell: w.settlements.get(me.capitalId)?.cell ?? -1, key: `diplomacy:refused:${war.id}`, keyYears: 10,
    })
  }
  return false
}
