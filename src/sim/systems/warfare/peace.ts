/** How wars end: the wish for peace, the terms, and what the victor really gets. */
import type { Good } from '../../constants.ts'
import { clamp, clamp01 } from '../../core/dmath.ts'
import type { Civ, Settlement, War } from '../../types.ts'
import { endCiv, setOverlord, transferSettlement } from '../civilization.ts'
import { adjustOpinion, relationOf, signTreaty, treatyBetween } from '../diplomacy.ts'
import { endTreaty } from '../diplomacy-treaties.ts'
import { addStock, takeStock } from '../economy.ts'
import { banish, changeGovernment, grantDemands, installLeader } from '../politics.ts'
import {
  aliveCiv, armiesOf, axis, biggest, count, foe, followedByDiplomacy, GOOD, hasPrize, isInternal, km, lastBattleEvent, leaderTrait, listNames, living, peopleIn, placesOf, seatOf, sideIds, sideOf, The, the,
} from './common.ts'
import type { Side, Theatre } from './common.ts'
import { disband, orderTo, homeOf, setState } from './armies.ts'

export type WarResult = 'attackers' | 'defenders' | 'stalemate' | 'collapse'

/** Score at which the attackers have what they came for. */
const ENOUGH: Record<War['goal'], number> = {
  territory: 35, resources: 35, conquest: 70, independence: 30, succession: 55, religion: 45, ideology: 50, revenge: 25, raid: 12, revolution: 55, liberation: 35, trade: 30,
}
/** Years after which exhaustion ends any war, by kind. */
const LONGEST: Record<War['kind'], number> = { interstate: 11, civil: 9, rebellion: 5, revolution: 6, separatist: 13, raid: 2 }
/** Years of truce sworn at the end: longer when somebody won, short after a feud over herds. */
const truceYears = (war: War, result: WarResult): number => (war.kind === 'raid' ? 6 : result === 'stalemate' ? 8 : 15)

/** Checks whether the war is over: a side has vanished or lost everything, or both leaders would rather stop. */
export function negotiate(t: Theatre, war: War): void {
  const { ctx, w } = t
  const a = aliveCiv(w, war.attackers[0]!), d = aliveCiv(w, war.defenders[0]!)
  if (!a || !d) { finish(t, war, `${w.civs.get(a ? war.defenders[0]! : war.attackers[0]!)?.name ?? 'One side'} no longer existed`, 'collapse'); return }
  const age = ctx.tick - war.startTick
  if (age < 2) return
  const free = (side: Side): boolean => sideIds(war, side).some((id) => t.places.some((s) => s.civId === id && living(s) && s.population > 0 && !s.occupierId))
  if (!free(1)) { finish(t, war, `Every ${d.demonym} settlement was in enemy hands`, 'attackers'); return }
  if (!free(0)) { finish(t, war, `Every ${a.demonym} settlement was in enemy hands`, 'defenders'); return }
  const rng = ctx.rng(`war:talks:${war.id}`)
  const years = age / 4
  const wantA = resolve(t, war, a, 0, d), wantD = resolve(t, war, d, 1, a)
  const enough = ENOUGH[war.goal]
  if (war.score >= enough && wantD < 0.55 && rng.chance(0.45)) finish(t, war, `${The(d)} asked for terms`, 'attackers')
  else if (war.score <= -30 && wantA < 0.5 && rng.chance(0.4)) finish(t, war, `${The(a)} gave up the war`, 'defenders')
  else if (years >= 3 && war.battles.length === 0 && Math.abs(war.score) < 5) finish(t, war, `No army had reached the enemy in ${Math.floor(years)} years`, war.goal === 'independence' ? 'attackers' : 'stalemate')
  else if (years >= LONGEST[war.kind] || (years > 1 && wantA < 0.42 && wantD < 0.42 && rng.chance(0.4))) {
    // Rebels who are still in the field after all that time have made their point.
    const held = (war.goal === 'independence' || war.kind === 'rebellion') && war.score > -25
    finish(t, war, `Both sides were worn out after ${count(Math.max(1, Math.round(years)), 'year')}`, held ? 'attackers' : resultByScore(war))
  }
}

/** Who a war ending today would count as won by. */
export const resultByScore = (war: War): WarResult => (war.score > 20 ? 'attackers' : war.score < -20 ? 'defenders' : 'stalemate')

/** 0 desperate for peace .. 1 set on fighting. */
function resolve(t: Theatre, war: War, civ: Civ, side: Side, enemy: Civ): number {
  const { w } = t
  const fortune = (side === 0 ? war.score : -war.score) / 100
  const stake = side === 1 ? 0.08 : war.goal === 'independence' || war.goal === 'revolution' ? 0.18 : war.goal === 'conquest' ? 0.08 : war.goal === 'raid' ? -0.25 : 0
  const seat = seatOf(civ, placesOf(t, civ.id))
  const others = w.wars.all().reduce((n, x) => n + (x.endTick < 0 && x.id !== war.id && sideOf(x, civ.id) >= 0 ? 1 : 0), 0)
  return clamp01(0.85 + stake + 0.35 * Math.min(0.3, fortune) - 1.1 * civ.warWeariness + 0.2 * (leaderTrait(w, civ, 'persistence') - 0.5) + 0.2 * (leaderTrait(w, civ, 'aggression') - 0.5)
    - 0.2 * (leaderTrait(w, civ, 'empathy') - 0.5) - 0.12 * others - 0.25 * Math.max(0, 1 - (seat?.foodSecurity ?? 1)) - 0.03 * ((t.ctx.tick - war.startTick) / 4) - (enemy.population > civ.population * 4 ? 0.1 : 0))
}

/** One clause of a settlement: its wording and the change it makes. */
interface Term { text: string; apply(eventId: number): void; /** The loser is gone, so there is nobody to sign a treaty with. */ final?: boolean }

/** Closes a war with its terms, treaty, returning armies and lasting effect on both peoples. Safe to call twice. */
export function finish(t: Theatre, war: War, why: string, result: WarResult): void {
  if (war.endTick >= 0) return
  const { ctx, w } = t
  war.endTick = ctx.tick
  const a = w.civs.get(war.attackers[0]!), d = w.civs.get(war.defenders[0]!)
  for (const s of t.places) if (s.besiegedBy === war.id) s.besiegedBy = 0
  for (const r of w.tradeRoutes) if (r.blockedBy && sideOf(war, r.blockedBy) >= 0) r.blockedBy = 0

  const years = Math.max(1, Math.round((ctx.tick - war.startTick) / 4))
  const c = war.casualties, sick = war.campaignDeaths ?? [0, 0]
  // When a state falls apart in the middle of a war it was losing, its enemy has won.
  const outlasted = result === 'collapse' ? resultByScore(war) : result
  const winner = outlasted === 'attackers' ? a : outlasted === 'defenders' ? d : undefined
  if (outlasted === 'attackers' || outlasted === 'defenders') war.victor = outlasted
  const terms = a && d ? drawTerms(t, war, a, d, result) : []
  const verdict = winner ? `${winner.name} won` : result === 'collapse' ? 'The war lapsed' : 'Neither side won'
  const toll = `It lasted ${count(years, 'year')} and killed ${count(c.attackers + c.defenders, 'fighter')} and ${count(c.civilians, 'townsperson', 'townspeople')}${sick[0] + sick[1] ? `; ${sick[0] + sick[1]} more soldiers died of hunger, cold and sickness` : ''}`
  const causes = [war.eventId, lastBattleEvent(war)]
  let eventId = 0
  if (a && d && a.endedTick < 0 && d.endedTick < 0 && !terms.some((x) => x.final)) {
    const treaty = signTreaty(ctx, 'peace', [a.id, d.id], truceYears(war, result), terms.length ? terms.map((x) => x.text) : [war.kind === 'raid' ? 'neither side raids the other' : 'each side keeps what it held before the war'], `${capital(why)}. ${verdict}. ${toll}`, causes)
    eventId = treaty.eventId
  }
  eventId ||= ctx.emit({
    type: 'peace', importance: 3, title: `The ${war.name} ended`, description: `${capital(why)}. ${verdict}. ${toll}.${terms.length ? ` ${capital(listNames(terms.map((x) => x.text)))}.` : ''}`,
    cause: why, causes, cell: w.settlements.get((winner ?? d ?? a)?.capitalId ?? 0)?.cell ?? -1, civs: [...war.attackers, ...war.defenders], people: [a?.leaderId ?? 0, d?.leaderId ?? 0], data: { warId: war.id },
  })
  for (const x of terms) x.apply(eventId)
  for (const s of t.places) if (s.occupierId && sideOf(war, s.occupierId) >= 0 && (sideOf(war, s.civId) >= 0 || s.civId === s.occupierId)) s.occupierId = 0
  war.outcome = `${verdict}. ${capital(why)}${terms.length ? `; ${terms.map((x) => x.text).join('; ')}` : ''}`
  ctx.consequence(war.eventId, `${verdict} after ${count(years, 'year')}; ${c.attackers + c.defenders + c.civilians + sick[0] + sick[1]} people died`)

  for (const army of armiesOf(w, war)) {
    army.morale = clamp01(army.morale + 0.1)
    const home = homeOf(t, army)
    if (home && aliveCiv(w, army.civId) && army.cell !== home.cell && orderTo(t, army, home.cell)) setState(t, army, 'returning')
    else disband(t, army, feelingOf(war, army.civId))
  }
  // Diplomacy follows the wars between states itself; raids and risings are settled here.
  if (!followedByDiplomacy(war)) for (const x of war.attackers) for (const y of war.defenders) {
    const rel = relationOf(w, x, y)
    if (rel?.atWar === war.id) rel.atWar = 0
    if (aliveCiv(w, x) && aliveCiv(w, y)) adjustOpinion(ctx, x, y, -12, -20, `the ${war.name}`, war.eventId, x)
  }
  for (const side of [0, 1] as const) for (const id of sideIds(war, side)) {
    const civ = aliveCiv(w, id)
    if (!civ) continue
    const won = outlasted === (side === 0 ? 'attackers' : 'defenders'), lost = outlasted === (side === 0 ? 'defenders' : 'attackers')
    civ.warWeariness = clamp01(civ.warWeariness + (lost ? 0.12 : won ? -0.05 : 0))
    const r = w.people.row(civ.leaderId)
    if (r >= 0 && !w.people.dead[r] && (won || lost)) {
      w.people.remember(r, won ? 'victory' : 'defeat', won ? 75 : -75, ctx.tick, eventId)
      if (won) w.people.fame[r]! += 2
    }
  }
}
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)
/** How a soldier of a civ looks back on a war. */
export function feelingOf(war: War, civId: number): 'victory' | 'defeat' | 'war' {
  const side = sideOf(war, civId)
  if (side < 0 || Math.abs(war.score) < 20) return 'war'
  return (side === 0) === war.score > 0 ? 'victory' : 'defeat'
}

function drawTerms(t: Theatre, war: War, a: Civ, d: Civ, result: WarResult): Term[] {
  const { ctx, w } = t
  const reason = `The ${war.name}`
  const cede = (list: Settlement[], to: Civ): Term => ({ text: `${listNames(list.map((s) => s.name))} ${list.length === 1 ? 'goes' : 'go'} to ${to.name}`, apply: (id) => passOver(t, list, to, `${reason} gave ${list.length === 1 ? list[0]!.name : 'them'} to ${to.name}`, id) })
  const heldBy = (side: Side): Settlement[] => t.places.filter((s) => living(s) && s.occupierId > 0 && s.civId !== s.occupierId && sideIds(war, side).includes(s.occupierId) && aliveCiv(w, s.occupierId) !== undefined && sideOf(war, s.civId) === foe(side))
  if (result === 'collapse') {
    // The survivors keep what they were holding when the other state fell apart.
    return byHolder(t.places.filter((s) => living(s) && s.occupierId > 0 && s.civId !== s.occupierId && sideOf(war, s.occupierId) >= 0 && aliveCiv(w, s.occupierId) && (s.civId === 0 || !aliveCiv(w, s.civId) || sideOf(war, s.civId) >= 0)), 0).map(([to, list]) => cede(list, w.civs.must(to)))
  }
  if (a.endedTick >= 0 || d.endedTick >= 0) return []
  if (result === 'stalemate') return []
  const attackersWon = result === 'attackers'
  if (isInternal(war)) return attackersWon ? rebelsWin(t, war, a, d, cede) : rebelsLose(t, war, a, d)

  const winner = attackersWon ? a : d, loser = attackersWon ? d : a
  const held = heldBy(attackersWon ? 0 : 1)
  const theirs = placesOf(t, loser.id)
  const terms: Term[] = []
  const goal = attackersWon ? war.goal : 'territory'
  const annex = (list: Settlement[]): void => { for (const [to, places] of byHolder(list, winner.id)) terms.push(cede(places, aliveCiv(w, to) ?? winner)) }
  const total = theirs.length > 0 && theirs.every((s) => held.includes(s))
  if (goal === 'conquest' && total) {
    annex(seatLast(theirs, loser))
    terms.push(dissolve(t, loser, winner, reason))
    return terms
  }
  if (goal === 'independence') terms.push(freed(t, a, d, reason))
  else if (goal === 'liberation') {
    if (d.overlordId && a.cultureId === d.cultureId) terms.push(freed(t, d, w.civs.must(d.overlordId), reason))
    annex(theirs.filter((s) => s.cultureId === a.cultureId).slice(0, 4))
  } else if (goal === 'religion') {
    // Towns that already pray as the victor does go over to it; the rest of the country takes its faith as law.
    annex(held.filter((s) => s.religionId === winner.religionId && winner.religionId > 0 && s.id !== loser.capitalId).slice(0, 4))
    const faith = imposeFaith(t, loser, winner, reason)
    if (faith) terms.push(faith)
  } else if (goal === 'ideology') {
    const kind = winner.government.kind
    if (loser.government.kind !== kind) terms.push({ text: `${loser.name} takes the form of government of ${winner.name}: ${kind.replace('_', ' ')}`, apply: (id) => changeGovernment(ctx, loser, kind, `${reason} was lost and ${the(winner)} imposed their own order`, [id]) })
    const creed = imposeCreed(t, loser, winner, reason)
    if (creed) terms.push(creed)
  } else if (goal === 'territory' || goal === 'resources' || goal === 'trade' || goal === 'conquest') {
    // Victors who came for ore ask first for places that have it.
    const sought = (s: Settlement): boolean => attackersWon && hasPrize(w, war, s)
    const nearest = [...theirs].sort((x, y) => nearness(t, x, winner) - nearness(t, y, winner) || x.id - y.id)
    const lode = nearest.find((s) => sought(s) && s.id !== loser.capitalId), border = lode ?? nearest[0]
    // A people never signs away its last home in a limited war.
    const take = held.filter((s) => s.civId !== loser.id || s.id !== loser.capitalId || theirs.length === 1).sort((x, y) => Number(sought(y)) - Number(sought(x)))
    if (attackersWon && Math.abs(war.score) >= 50 && theirs.length > 1 && border && border.id !== loser.capitalId && (!held.length || (lode && !take.some(sought)))) take.unshift(border)
    annex(take.slice(0, goal === 'conquest' ? 99 : 3).filter((s) => theirs.length > 1 || s.civId !== loser.id))
  }
  if (goal === 'trade' && !total) terms.push(openMarkets(t, loser, winner, reason))
  const free = !loser.overlordId && winner.overlordId !== loser.id && goal !== 'independence'
  // What the armies could not hold keeps its own rulers and pays tribute instead.
  const weak = attackersWon && loser.population < winner.population * 0.6 && (goal === 'conquest' || goal === 'religion' || goal === 'succession')
  // A people whose every home is held has nothing left to bargain with.
  if (free && (weak || total)) terms.push({ text: `${loser.name} accepts ${winner.name} as overlord`, apply: (id) => setOverlord(ctx, loser, winner.id, `${reason} ended in defeat for ${loser.name}`, [id]) })
  const payment = goal === 'independence' ? null : reparations(t, winner, loser, clamp(Math.abs(war.score) / 250, 0.08, 0.35), attackersWon ? war.prize : undefined)
  if (payment) terms.push(payment)
  return terms
}
/** Years a state must keep a faith or creed forced on it: as long as the truce of a decided war. */
const IMPOSED_YEARS = 15
/** The loser takes the victor's faith as that of the state. Its people follow or resist it over the years: see religion. */
function imposeFaith(t: Theatre, loser: Civ, winner: Civ, reason: string): Term | null {
  const { ctx, w } = t, faith = w.religions.get(winner.religionId)
  if (!faith || faith.endedTick >= 0 || loser.religionId === faith.id) return null
  return {
    text: `${loser.name} takes ${faith.name} as the faith of the state`,
    apply: (id) => {
      const old = w.religions.get(loser.religionId)
      loser.religionId = faith.id
      loser.laws = [...loser.laws.filter((l) => l.law !== 'religious_freedom' && l.law !== 'state_religion'), { law: 'state_religion', sinceTick: ctx.tick }]
      const eventId = ctx.emit({
        type: 'conversion', importance: 3, title: `${loser.name} was made to adopt ${faith.name}`, description: `By the terms of the peace ${faith.name} is the official faith of ${loser.name}${old && old.id !== faith.id ? ` in place of ${old.name}` : ''} for at least ${IMPOSED_YEARS} years. What its ${loser.population} people believe is another matter.`,
        cause: `${reason} was lost to ${winner.name}, which had fought for its faith`, causes: [id], cell: w.settlements.get(loser.capitalId)?.cell ?? -1, settlements: [loser.capitalId], civs: [loser.id, winner.id], people: [loser.leaderId], data: { religionId: faith.id },
      })
      loser.imposed = { religionId: faith.id, ideologyId: loser.imposed?.ideologyId ?? 0, untilTick: ctx.tick + IMPOSED_YEARS * 4, eventId }
    },
  }
}
/** The loser is ruled by the victor's idea of how people should live together, whatever its own people think. */
function imposeCreed(t: Theatre, loser: Civ, winner: Civ, reason: string): Term | null {
  const { ctx, w } = t, idea = w.ideologies.get(winner.ideologyId)
  if (!idea || idea.endedTick >= 0 || loser.ideologyId === idea.id) return null
  return {
    text: `${loser.name} is to be ruled by ${idea.name}`,
    apply: (id) => {
      const old = w.ideologies.get(loser.ideologyId)
      loser.ideologyId = idea.id
      const eventId = ctx.emit({
        type: 'ideology', importance: 3, title: `${loser.name} was made to take up ${idea.name}`, description: `By the terms of the peace the government of ${loser.name} rules by ${idea.name}${old ? ` instead of ${old.name}` : ''} for at least ${IMPOSED_YEARS} years. ${idea.summary}`,
        cause: `${reason} was lost to ${winner.name}, which would not live beside another order`, causes: [id], cell: w.settlements.get(loser.capitalId)?.cell ?? -1, settlements: [loser.capitalId], civs: [loser.id, winner.id], people: [loser.leaderId], data: { ideologyId: idea.id },
      })
      loser.imposed = { religionId: loser.imposed?.religionId ?? 0, ideologyId: idea.id, untilTick: ctx.tick + IMPOSED_YEARS * 4, eventId }
    },
  }
}
/** Markets closed by an embargo open again, and traders of both sides may cross for as long as the truce holds. */
function openMarkets(t: Theatre, loser: Civ, winner: Civ, reason: string): Term {
  const { ctx, w } = t, ban = treatyBetween(w, loser.id, winner.id, 'embargo')
  return {
    text: `${ban ? `the ${ban.name} ends and ` : ''}traders of ${winner.name} may cross and sell freely in ${loser.name}`,
    apply: (id) => {
      if (ban) endTreaty(ctx, ban)
      signTreaty(ctx, 'trade', [winner.id, loser.id], IMPOSED_YEARS, ['Traders of both sides may cross and sell freely'], `${reason} was fought over closed markets, and ${loser.name} lost it`, [id])
    },
  }
}
/** Places grouped by the civ whose troops hold them, or by `other` when nobody's do. */
function byHolder(list: Settlement[], other: number): [number, Settlement[]][] {
  const groups = new Map<number, Settlement[]>()
  for (const s of list) { const to = s.occupierId || other, g = groups.get(to); if (g) g.push(s); else groups.set(to, [s]) }
  return [...groups]
}
/** Places that change hands under one treaty do so together and are recorded once. */
function passOver(t: Theatre, list: Settlement[], to: Civ, cause: string, eventId: number): void {
  const { ctx, w } = t
  const moving = list.filter((s) => living(s) && s.civId !== to.id)
  if (moving.length === 0) return
  let causes = [eventId]
  if (moving.length > 1) {
    const from = [...new Set(moving.map((s) => s.civId))].filter((id) => id > 0), old = listNames(from.map((id) => w.civs.must(id).name))
    causes = [ctx.emit({
      type: 'territory', importance: 2, title: `${moving.length} settlements passed ${old ? `from ${old} ` : ''}to ${to.name}`,
      description: `${listNames(moving.map((s) => s.name))}, ${count(peopleIn(moving), 'person', 'people')} in all, are now governed by ${to.name}.`,
      cause, causes, cell: biggest(moving).cell, settlements: moving.map((s) => s.id), civs: [to.id, ...from],
    })]
  }
  for (const s of moving) { s.occupierId = 0; transferSettlement(ctx, s, to.id, cause, causes, moving.length > 1) }
}
const nearness = (t: Theatre, s: Settlement, to: Civ): number => { const seat = t.w.settlements.get(to.capitalId); return seat ? km(t.w, seat.cell, s.cell) : 0 }

/** The loser's name leaves the map after its last settlement has gone over. */
const dissolve = (t: Theatre, gone: Civ, into: Civ, reason: string): Term => ({
  text: `${gone.name} ceased to exist as a state`, final: true,
  apply: (id) => { if (gone.endedTick < 0 && placesOf(t, gone.id).length === 0) endCiv(t.ctx, gone, `${reason} ended with every settlement in the hands of ${into.name}`, [id], into.id) },
})
const freed = (t: Theatre, vassal: Civ, lord: Civ, reason: string): Term => ({
  text: `${vassal.name} is independent of ${lord.name}`,
  apply: (id) => { if (vassal.overlordId === lord.id) setOverlord(t.ctx, vassal, 0, `${reason} was won`, [id]) },
})

/** What the loser hands over: a share of its coin, spare food, gold and herds, and twice that share of the ores the war was about. */
function reparations(t: Theatre, winner: Civ, loser: Civ, share: number, prize: NonNullable<War['prize']> = []): Term | null {
  const { ctx, w } = t
  const from = placesOf(t, loser.id).filter((s) => s.population > 0), to = w.settlements.get(winner.capitalId)
  if (!to || !living(to) || from.length === 0) return null
  const coin = Math.max(0, loser.treasury) * share
  // Stores beyond one season of food can be spared; people are not starved to pay.
  const due = (s: Settlement, g: Good): number => (g === 'food' ? Math.max(0, s.stock[GOOD.food]! - s.population) * share : s.stock[GOOD[g]]! * (prize.some((x) => x === g) ? 2 * share : share))
  const goods: Good[] = [...prize, ...(['food', 'gold', 'livestock'] as const).filter((g) => !prize.some((x) => x === g))]
  const dues = from.flatMap((s) => goods.map((g) => ({ s, g, amount: due(s, g) })))
  const parts = [coin >= 1 ? `${Math.round(coin)} in coin` : '', ...goods.map((g) => {
    const sum = dues.reduce((n, x) => n + (x.g === g ? x.amount : 0), 0)
    return sum >= 1 ? `${Math.round(sum)} ${g.replace('_', ' ')}` : ''
  })].filter(Boolean)
  if (parts.length === 0) return null
  return {
    text: `${loser.name} pays ${listNames(parts)} to ${winner.name}`,
    apply: () => {
      loser.treasury -= coin
      winner.treasury += coin
      for (const x of dues) if (x.amount > 0) addStock(ctx, to, x.g, takeStock(ctx, x.s, x.g, x.amount))
    },
  }
}

/** All of a state's settlements pass to another, the seat of government last. */
const handOver = (t: Theatre, list: Settlement[], from: Civ, to: Civ, cause: string): Term => ({
  text: `${listNames(list.map((s) => s.name))} ${list.length === 1 ? 'returns' : 'return'} to ${to.name}`,
  apply: (id) => passOver(t, seatLast(list, from), to, cause, id),
})
const seatLast = (list: Settlement[], civ: Civ): Settlement[] => [...list.filter((s) => s.id !== civ.capitalId), ...list.filter((s) => s.id === civ.capitalId)]

/** A breakaway keeps its own state; rivals for the throne take over the old one. */
function rebelsWin(t: Theatre, war: War, a: Civ, d: Civ, cede: (list: Settlement[], to: Civ) => Term): Term[] {
  const { ctx } = t, reason = `The ${war.name}`
  if (war.kind === 'rebellion' && war.goal !== 'independence') {
    const risen = placesOf(t, a.id)
    return [
      { text: `${d.name} grants what the rebels asked for and pardons them`, apply: (id) => { for (const x of grantDemands(ctx, d, risen)) ctx.consequence(id, `In ${d.name}, ${x}`) } },
      handOver(t, risen, a, d, `${reason} ended with their demands granted`),
      dissolve(t, a, d, reason),
    ]
  }
  if (war.goal !== 'succession' && war.goal !== 'revolution' && war.goal !== 'ideology' && war.goal !== 'conquest') {
    const kin = t.places.filter((s) => living(s) && s.civId === d.id && s.occupierId === a.id && s.id !== d.capitalId).slice(0, 4)
    return [freed(t, a, d, reason), ...(kin.length ? [cede(kin, a)] : [])]
  }
  const kind = a.government.kind, leader = a.leaderId, fallen = d.leaderId
  return [
    ...(kind !== d.government.kind ? [{ text: `${d.name} becomes a ${kind.replace('_', ' ')}`, apply: (id: number) => changeGovernment(ctx, d, kind, `The rebels won the ${war.name}`, [id]) }] : []),
    { text: `the rebel leader takes power in ${d.name}`, apply: (id) => { if (t.w.people.isAlive(leader)) installLeader(ctx, d, leader, `victory in the ${war.name}`, [id]) } },
    ...(t.w.people.isAlive(fallen) ? [{ text: `${t.w.people.fullName(t.w.people.row(fallen))} is banished`, apply: (id: number) => { if (d.leaderId !== fallen) ctx.consequence(id, `${t.w.people.fullName(t.w.people.row(fallen))} ${banish(ctx, fallen, id)}`) } }] : []),
    handOver(t, placesOf(t, a.id), a, d, reason),
    dissolve(t, a, d, reason),
  ]
}
/** Defeated rebels return to the state they left; a vassal that rose stays a vassal and pays. */
function rebelsLose(t: Theatre, war: War, a: Civ, d: Civ): Term[] {
  const { ctx, w } = t
  if (a.parentId !== d.id && war.goal === 'independence') return [reparations(t, d, a, 0.25)].filter((x) => x !== null)
  const leader = w.people.row(a.leaderId)
  const terms: Term[] = [handOver(t, placesOf(t, a.id), a, d, `The ${war.name} was lost`)]
  if (leader >= 0 && !w.people.dead[leader]) {
    const name = w.people.fullName(leader), outlaw = w.people.id[leader]!
    const death = ctx.rng(`war:justice:${war.id}`).chance(clamp(0.35 + 0.4 * axis(w, d.cultureId, 'hierarchy') - 0.5 * leaderTrait(w, d, 'empathy'), 0.05, 0.85))
    terms.push(death ? { text: `${name} is put to death`, apply: (id) => ctx.kill(leader, 'execution', { causes: [id], detail: `executed after the ${war.name}` }) }
      : { text: `${name} is banished`, apply: (id) => ctx.consequence(id, `${name} ${banish(ctx, outlaw, id)}`) })
  }
  terms.push(dissolve(t, a, d, `The ${war.name}`))
  return terms
}
