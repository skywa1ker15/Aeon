/** How wars end: the wish for peace, the terms, and what the victor really gets. */
import { FLAG } from '../../constants.ts'
import { clamp, clamp01 } from '../../core/dmath.ts'
import type { Civ, Settlement, War } from '../../types.ts'
import { endCiv, setOverlord, transferSettlement } from '../civilization.ts'
import { adjustOpinion, relationOf, signTreaty } from '../diplomacy.ts'
import { addStock, takeStock } from '../economy.ts'
import { changeGovernment, installLeader } from '../politics.ts'
import {
  aliveCiv, armiesOf, axis, count, foe, followedByDiplomacy, GOOD, isInternal, km, lastBattleEvent, leaderTrait, listNames, living, placesOf, seatOf, sideIds, sideOf, The, the,
} from './common.ts'
import type { Side, Theatre } from './common.ts'
import { disband, orderTo, homeOf, setState } from './armies.ts'

export type WarResult = 'attackers' | 'defenders' | 'stalemate' | 'collapse'

/** Score at which the attackers have what they came for. */
const ENOUGH: Record<War['goal'], number> = {
  territory: 35, resources: 35, conquest: 70, independence: 30, succession: 55, religion: 45, ideology: 50, revenge: 25, raid: 12, revolution: 55, liberation: 35, trade: 30,
}
/** Years after which exhaustion ends any war, by kind. */
const LONGEST: Record<War['kind'], number> = { interstate: 11, civil: 9, rebellion: 10, revolution: 6, separatist: 13, raid: 2 }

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
    const held = war.goal === 'independence' && war.score > -25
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
  const terms = a && d ? drawTerms(t, war, a, d, result) : []
  const verdict = winner ? `${winner.name} won` : result === 'collapse' ? 'The war lapsed' : 'Neither side won'
  const toll = `It lasted ${count(years, 'year')} and killed ${count(c.attackers + c.defenders, 'fighter')} and ${count(c.civilians, 'townsperson', 'townspeople')}${sick[0] + sick[1] ? `; ${sick[0] + sick[1]} more soldiers died of hunger, cold and sickness` : ''}`
  const causes = [war.eventId, lastBattleEvent(war)]
  let eventId = 0
  if (a && d && a.endedTick < 0 && d.endedTick < 0 && !terms.some((x) => x.final) && war.kind !== 'raid') {
    const treaty = signTreaty(ctx, 'peace', [a.id, d.id], result === 'stalemate' ? 8 : 15, terms.length ? terms.map((x) => x.text) : ['each side keeps what it held before the war'], `${capital(why)}. ${verdict}. ${toll}`, causes)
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
    civ.warWeariness = clamp01(civ.warWeariness + (lost ? 0.12 : won ? -0.12 : 0))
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
  const cede = (s: Settlement, to: Civ): Term => ({ text: `${s.name} goes to ${to.name}`, apply: (id) => { s.occupierId = 0; transferSettlement(ctx, s, to.id, `${reason} gave ${s.name} to ${to.name}`, [id]) } })
  const heldBy = (side: Side): Settlement[] => t.places.filter((s) => living(s) && s.occupierId > 0 && s.civId !== s.occupierId && sideIds(war, side).includes(s.occupierId) && aliveCiv(w, s.occupierId) !== undefined && sideOf(war, s.civId) === foe(side))
  if (result === 'collapse') {
    // The survivors keep what they were holding when the other state fell apart.
    return t.places.filter((s) => living(s) && s.occupierId > 0 && s.civId !== s.occupierId && sideOf(war, s.occupierId) >= 0 && aliveCiv(w, s.occupierId) && (s.civId === 0 || !aliveCiv(w, s.civId) || sideOf(war, s.civId) >= 0)).map((s) => cede(s, w.civs.must(s.occupierId)))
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
  const annex = (list: Settlement[]): void => { for (const s of list) terms.push(cede(s, aliveCiv(w, s.occupierId) ?? winner)) }
  const total = theirs.length > 0 && theirs.every((s) => held.includes(s))
  if (goal === 'conquest' && (total || Math.abs(war.score) >= 85)) {
    annex(seatLast(theirs, loser))
    terms.push(dissolve(t, loser, winner, reason))
    return terms
  }
  if (goal === 'independence') terms.push(freed(t, a, d, reason))
  else if (goal === 'liberation') {
    if (d.overlordId && a.cultureId === d.cultureId) terms.push(freed(t, d, w.civs.must(d.overlordId), reason))
    annex(theirs.filter((s) => s.cultureId === a.cultureId).slice(0, 4))
  } else if (goal === 'ideology' && loser.government.kind !== winner.government.kind) {
    const kind = winner.government.kind
    terms.push({ text: `${loser.name} takes the form of government of ${winner.name}: ${kind.replace('_', ' ')}`, apply: (id) => changeGovernment(ctx, loser, kind, `${reason} was lost and ${the(winner)} imposed their own order`, [id]) })
  } else if (goal === 'territory' || goal === 'resources' || goal === 'trade' || goal === 'conquest') {
    const border = [...theirs].sort((x, y) => nearness(t, x, winner) - nearness(t, y, winner) || x.id - y.id)[0]
    // A people never signs away its last home in a limited war.
    const take = held.length ? held.filter((s) => s.civId !== loser.id || s.id !== loser.capitalId || theirs.length === 1) : attackersWon && Math.abs(war.score) >= 50 && theirs.length > 1 && border && border.id !== loser.capitalId ? [border] : []
    annex(take.slice(0, goal === 'conquest' ? 99 : 3).filter((s) => theirs.length > 1 || s.civId !== loser.id))
  }
  const free = !loser.overlordId && winner.overlordId !== loser.id && goal !== 'independence'
  const weak = attackersWon && loser.population < winner.population * 0.6 && (goal === 'conquest' || goal === 'religion' || goal === 'succession')
  // A people whose every home is held has nothing left to bargain with.
  if (free && (weak || total)) terms.push({ text: `${loser.name} accepts ${winner.name} as overlord`, apply: (id) => setOverlord(ctx, loser, winner.id, `${reason} ended in defeat for ${loser.name}`, [id]) })
  const payment = goal === 'independence' ? null : reparations(t, winner, loser, clamp(Math.abs(war.score) / 250, 0.08, 0.35))
  if (payment) terms.push(payment)
  return terms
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

function reparations(t: Theatre, winner: Civ, loser: Civ, share: number): Term | null {
  const { ctx, w } = t
  const from = placesOf(t, loser.id).filter((s) => s.population > 0), to = w.settlements.get(winner.capitalId)
  if (!to || !living(to) || from.length === 0) return null
  const coin = Math.max(0, loser.treasury) * share
  // Stores beyond one season of food can be spared; people are not starved to pay.
  const dues = from.map((s) => ({ s, food: Math.max(0, s.stock[GOOD.food]! - s.population) * share, gold: s.stock[GOOD.gold]! * share, herd: s.stock[GOOD.livestock]! * share }))
  const food = dues.reduce((n, x) => n + x.food, 0), gold = dues.reduce((n, x) => n + x.gold, 0), herd = dues.reduce((n, x) => n + x.herd, 0)
  const parts = [coin >= 1 ? `${Math.round(coin)} in coin` : '', food >= 1 ? `${Math.round(food)} food` : '', gold >= 1 ? `${Math.round(gold)} gold` : '', herd >= 1 ? `${Math.round(herd)} livestock` : ''].filter(Boolean)
  if (parts.length === 0) return null
  return {
    text: `${loser.name} pays ${listNames(parts)} to ${winner.name}`,
    apply: () => {
      loser.treasury -= coin
      winner.treasury += coin
      for (const x of dues) {
        if (x.food > 0) addStock(ctx, to, 'food', takeStock(ctx, x.s, 'food', x.food))
        if (x.gold > 0) addStock(ctx, to, 'gold', takeStock(ctx, x.s, 'gold', x.gold))
        if (x.herd > 0) addStock(ctx, to, 'livestock', takeStock(ctx, x.s, 'livestock', x.herd))
      }
    },
  }
}

/** All of a state's settlements pass to another, the seat of government last. */
const handOver = (t: Theatre, list: Settlement[], from: Civ, to: Civ, cause: string): Term => ({
  text: `${listNames(list.map((s) => s.name))} ${list.length === 1 ? 'returns' : 'return'} to ${to.name}`,
  apply: (id) => { for (const s of seatLast(list, from)) { s.occupierId = 0; transferSettlement(t.ctx, s, to.id, cause, [id]) } },
})
const seatLast = (list: Settlement[], civ: Civ): Settlement[] => [...list.filter((s) => s.id !== civ.capitalId), ...list.filter((s) => s.id === civ.capitalId)]

/** A breakaway keeps its own state; rivals for the throne take over the old one. */
function rebelsWin(t: Theatre, war: War, a: Civ, d: Civ, cede: (s: Settlement, to: Civ) => Term): Term[] {
  const { ctx } = t, reason = `The ${war.name}`
  if (war.goal !== 'succession' && war.goal !== 'revolution' && war.goal !== 'ideology' && war.goal !== 'conquest') {
    const kin = t.places.filter((s) => living(s) && s.civId === d.id && s.occupierId === a.id && s.id !== d.capitalId).slice(0, 4)
    return [freed(t, a, d, reason), ...kin.map((s) => cede(s, a))]
  }
  const kind = a.government.kind, leader = a.leaderId
  return [
    ...(kind !== d.government.kind ? [{ text: `${d.name} becomes a ${kind.replace('_', ' ')}`, apply: (id: number) => changeGovernment(ctx, d, kind, `The rebels won the ${war.name}`, [id]) }] : []),
    { text: `the rebel leader takes power in ${d.name}`, apply: (id) => { if (t.w.people.isAlive(leader)) installLeader(ctx, d, leader, `victory in the ${war.name}`, [id]) } },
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
    const name = w.people.fullName(leader)
    const death = ctx.rng(`war:justice:${war.id}`).chance(clamp(0.35 + 0.4 * axis(w, d.cultureId, 'hierarchy') - 0.5 * leaderTrait(w, d, 'empathy'), 0.05, 0.85))
    terms.push(death ? { text: `${name} is put to death`, apply: (id) => ctx.kill(leader, 'execution', { causes: [id], detail: `executed after the ${war.name}` }) }
      : { text: `${name} is outlawed`, apply: () => { w.people.flags[leader]! |= FLAG.exile } })
  }
  terms.push(dissolve(t, a, d, `The ${war.name}`))
  return terms
}
