/** Running a war season by season: raising armies, choosing where to go, moving, fighting. */
import { GOODS } from '../../constants.ts'
import { clamp, clamp01 } from '../../core/dmath.ts'
import type { Army, Settlement, War } from '../../types.ts'
import {
  aliveCiv, armiesOf, foe, groundOf, hasPrize, isInternal, km, living, markDanger, MOD, peopleIn, placeAt, placesOf, seasonTemp, sideIds, sideOf, trait01, wallsOf,
} from './common.ts'
import type { Side, Theatre } from './common.ts'
import {
  callUp, disband, guerrillaSafe, homeOf, localDefence, march, might, MIN_ARMY, muster, orderTo, seasonsIn, sendHome, setState, sustain, touching,
} from './armies.ts'
import { fight, forceOf } from './battle.ts'
import { approach, capture, guerrillaSeason, needsSiege, occupationSeason, siegeSeason } from './siege.ts'

/** An army this close to a people's homes draws a response. */
const ALARM_KM = 260

export function wageWar(t: Theatre, war: War): void {
  const { w } = t
  raiseArmies(t, war)
  const armies = armiesOf(w, war)
  for (const a of armies) {
    if (a.state === 'returning') continue
    const rows = sustain(t, war, a)
    if (rows.length < MIN_ARMY || rows.length < (a.raised ?? 0) * 0.15) { disband(t, a, 'defeat'); continue }
    if (a.state === 'guerrilla') { guerrillaTurn(t, war, a, rows); continue }
    if (a.state === 'besieging') continue
    decide(t, war, a)
    if (a.state === 'marching' && w.armies.has(a.id)) march(t, war, a)
  }
  meetings(t, war)
  for (const a of armies) {
    if (!w.armies.has(a.id) || t.fought.has(a.id)) continue
    if (a.state === 'besieging') { siegeSeason(t, war, a); continue }
    if (a.state !== 'marching' || a.path.length > 0) continue
    const s = placeAt(w, a.cell)
    const side = sideOf(war, a.civId) as Side
    if (s && s.population > 0 && sideIds(war, foe(side)).includes(s.occupierId || s.civId)) approach(t, war, a, s)
    else if (s && s.occupierId > 0 && sideIds(war, side).includes(s.civId) && sideIds(war, foe(side)).includes(s.occupierId)) capture(t, war, a, s, 'yielded', war.eventId)
    else setState(t, a, 'mustering')
  }
  for (const s of t.places) if (living(s) && s.occupierId && (sideOf(war, s.occupierId) >= 0 && sideOf(war, s.civId) >= 0)) occupationSeason(t, war, s)
}

/** Attackers call up at once, defenders as soon as word reaches them; beaten peoples try again the next year, and armies at home fill their gaps. */
function raiseArmies(t: Theatre, war: War): void {
  const { ctx, w } = t
  const age = ctx.tick - war.startTick
  for (const side of [0, 1] as const) for (const id of sideIds(war, side)) {
    const civ = aliveCiv(w, id)
    if (!civ) continue
    if (age <= 1 || (age % 4 === war.id % 4 && civ.warWeariness < 0.8)) callUp(t, war, civ, side === 1 || placesOf(t, id).some((s) => s.occupierId > 0))
    if (age % 4 !== (war.id + 1) % 4 || civ.warWeariness >= 0.8) continue
    for (const a of w.armies.filter((x) => x.warId === war.id && x.civId === id && x.state === 'mustering' && x.soldiers.length < (x.raised ?? 0) * 0.75)) {
      const home = homeOf(t, a)
      if (home) muster(t, war, civ, side === 1, home, a)
    }
  }
}

function guerrillaTurn(t: Theatre, war: War, a: Army, rows: number[]): void {
  if (a.path.length) march(t, undefined, a)
  if (a.morale < 0.22 || seasonsIn(t, a) > 24) { disband(t, a, 'defeat'); return }
  // Once the country is free again the fighters rejoin the war as an army.
  if (guerrillaSafe(t, a)) { sendHome(t, a); return }
  guerrillaSeason(t, war, a, rows)
}

/** Chooses what an idle or marching army does next. */
function decide(t: Theatre, war: War, a: Army): void {
  const { w } = t
  const side = sideOf(war, a.civId) as Side
  const friends = sideIds(war, side), enemies = sideIds(war, foe(side))
  const home = homeOf(t, a)
  const away = !home || !touching(w, a.cell, home.cell)
  if (away && (a.morale < 0.3 || (a.supplies <= 0 && a.morale < 0.42))) { sendHome(t, a); return }
  const hostile = armiesOf(w, war).filter((x) => enemies.includes(x.civId) && x.state !== 'returning' && x.state !== 'guerrilla')
  const mine = might(w, a)
  // An enemy that the other army of the same state is nearer to, and can beat, is left to it.
  const comrades = armiesOf(w, war).filter((x) => x !== a && x.civId === a.civId && x.state !== 'returning' && x.state !== 'guerrilla' && x.state !== 'besieging')
  const covered = (x: Army): boolean => comrades.some((c) => {
    const there = km(w, c.cell, x.cell), here = km(w, a.cell, x.cell)
    return (there < here || (there === here && c.id < a.id)) && might(w, c) > 0.95 * might(w, x)
  })

  // Defend home ground first: an enemy army among our settlements, then places already lost.
  const ours = t.places.filter((s) => living(s) && friends.includes(s.civId))
  let threat: Army | undefined, near = ALARM_KM
  for (const x of hostile) if (!covered(x)) for (const s of ours) {
    const d = km(w, x.cell, s.cell)
    if (d < near || (d <= near && !threat)) { near = d; threat = x }
  }
  if (threat) {
    // Strong enough: march out. Otherwise stand with the townspeople at the place most in danger.
    if (mine > (threat.state === 'besieging' ? 0.65 : 0.95) * might(w, threat) && go(t, a, threat.cell)) return
    const x = threat
    const post = ours.filter((s) => !s.occupierId && !s.besiegedBy).reduce<Settlement | undefined>((p, q) => (!p || km(w, x.cell, q.cell) < km(w, x.cell, p.cell) ? q : p), undefined)
    if (post && a.cell === post.cell) { setState(t, a, 'mustering'); a.path = []; return }
    if (post && go(t, a, post.cell)) return
  }
  const lost = ours.filter((s) => s.occupierId > 0 && enemies.includes(s.occupierId) && !hostile.some((x) => x.cell === s.cell && might(w, x) > mine * 1.4))
  if (lost.length && go(t, a, lost.reduce((p, q) => (km(w, a.cell, q.cell) < km(w, a.cell, p.cell) ? q : p)).cell)) return

  if (a.state === 'marching' && a.path.length > 0) {
    const s = placeAt(w, a.targetCell)
    if (s && enemies.includes(s.civId) && !friends.includes(s.occupierId)) return
  }
  // Offensives start in the open season, by the side that wants something or has the upper hand. Those who
  // only want to be left alone wait at home for the state they left to come and fetch them.
  const advantage = side === 0 ? war.score : -war.score
  const bold = side === (war.goal === 'independence' ? 1 : 0) ? advantage > -45 : advantage > 12 || (t.ctx.tick - war.startTick > 5 && !hostile.length)
  // Whoever came for ore does not stop short of the place that has it.
  const wanting = side === 0 && !!war.prize && t.places.some((s) => living(s) && enemies.includes(s.civId) && !friends.includes(s.occupierId) && hasPrize(w, war, s))
  const limited = (war.goal === 'territory' || war.goal === 'resources' || war.goal === 'trade' || isInternal(war)) && side === 0 && advantage > 55 && !wanting
  const rested = a.morale > 0.4 && (a.state !== 'occupying' || seasonsIn(t, a) >= 1)
  if (!bold || limited || !rested || seasonTemp(w, a.cell) < -4) {
    if (threat && !away) setState(t, a, 'mustering')
    else if (a.state !== 'occupying') wait(t, a, away)
    return
  }
  // Peoples who cannot reach each other look for a way across once a year, not every season.
  if (war.battles.length === 0 && t.ctx.tick - war.startTick > 4 && t.ctx.tick % 4 !== a.id % 4) { wait(t, a, away); return }
  // A bold commander accepts worse odds, and an idle army grows impatient.
  const dare = 1 + riskOf(t, a) + 0.12 * (away ? 2 : seasonsIn(t, a))
  for (const s of objectives(t, war, a, side)) {
    if (localDefence(s) + hostile.reduce((m, x) => m + (x.cell === s.cell ? might(w, x) : 0), 0) > mine * dare) continue
    if (go(t, a, s.cell)) return
  }
  wait(t, a, away)
}
function wait(t: Theatre, a: Army, away: boolean): void {
  if (away) sendHome(t, a)
  else { setState(t, a, 'mustering'); a.path = [] }
}
function go(t: Theatre, a: Army, cell: number): boolean {
  if (a.targetCell !== cell || a.path.length === 0) if (!orderTo(t, a, cell)) return false
  setState(t, a, 'marching')
  return true
}

/** Hostile places worth marching on, best first, at most two: route finding is the costly part. */
function objectives(t: Theatre, war: War, a: Army, side: Side): Settlement[] {
  const { w } = t
  const enemies = sideIds(war, foe(side)), friends = sideIds(war, side)
  const home = w.settlements.get(a.homeId)
  const range = 1600 * clamp(home?.mods[MOD.land_travel] ?? 1, 1, 5)
  const people = new Map(enemies.map((id) => [id, Math.max(1, peopleIn(placesOf(t, id)))]))
  const own = w.civs.must(a.civId)
  const list: { s: Settlement; v: number }[] = []
  for (const s of t.places) {
    if (!living(s) || !enemies.includes(s.civId) || friends.includes(s.occupierId) || s.population === 0) continue
    const d = km(w, a.cell, s.cell)
    if (d > range) continue
    const enemy = w.civs.get(s.civId)
    let v = 0.5 + (1.2 * s.population) / people.get(s.civId)!
    if (enemy?.capitalId === s.id) v *= war.goal === 'conquest' || war.goal === 'succession' || war.goal === 'revolution' || war.goal === 'ideology' ? 1.7 : 1
    if (war.goal === 'liberation' && s.cultureId === own.cultureId) v *= 2
    // Whoever fights for ore looks for the diggings, not for full stores.
    if (side === 0 && war.prize) v *= hasPrize(w, war, s) ? 4 : 1
    else if (war.goal === 'resources' || war.goal === 'raid') v *= 1 + Math.min(1, wealthOf(s) / Math.max(20, s.population * 4))
    list.push({ s, v: v / (1 + d / 300) / (1 + 0.35 * Math.min(3, wallsOf(s))) })
  }
  return list.sort((x, y) => y.v - x.v || x.s.id - y.s.id).slice(0, 2).map((x) => x.s)
}
const FOOD = GOODS.indexOf('food')
const wealthOf = (s: Settlement): number => { let sum = 0; for (let g = 0; g < s.stock.length; g++) sum += g === FOOD ? s.stock[g]! * 0.5 : s.stock[g]! * s.price[g]!; return sum }

/** Hostile armies on the same or neighbouring ground fight, each at most once a season. */
function meetings(t: Theatre, war: War): void {
  const { w } = t
  const list = armiesOf(w, war)
  for (const a of list) for (const b of list) {
    if (sideOf(war, a.civId) !== 0 || sideOf(war, b.civId) !== 1) continue
    if (!w.armies.has(a.id) || !w.armies.has(b.id) || t.fought.has(a.id) || t.fought.has(b.id)) continue
    if (a.state === 'returning' || b.state === 'returning' || a.state === 'guerrilla' || b.state === 'guerrilla' || !touching(w, a.cell, b.cell)) continue
    // Whoever is on the move attacks; between a siege camp and a garrison it is the garrison that sallies out.
    const [striker, holder] = b.state === 'marching' && a.state !== 'marching' ? [b, a] : a.state === 'marching' ? [a, b] : a.state === 'besieging' ? [b, a] : b.state === 'besieging' ? [a, b] : might(w, b) > might(w, a) ? [b, a] : [a, b]
    if (striker.state !== 'marching' && !willing(t, striker, holder)) continue
    // Face to face with a far stronger enemy, all but the reckless turn back.
    if (hopeless(t, striker, holder)) { sendHome(t, striker); continue }
    const cell = holder.cell
    const place = placeAt(w, cell)
    const holderCiv = w.civs.must(holder.civId)
    const shelter = place && (place.occupierId || place.civId) === holder.civId && holder.state !== 'besieging' ? place : undefined
    if (shelter && needsSiege(t, striker, shelter)) { striker.cell = cell; striker.path = []; t.fought.add(striker.id); approach(t, war, striker, shelter); continue }
    const side = sideOf(war, striker.civId) as Side
    const with_ = (one: Army, s: Side): Army[] => list.filter((x) => x === one || (w.armies.has(x.id) && !t.fought.has(x.id) && sideOf(war, x.civId) === s && x.cell === one.cell && x.state !== 'returning' && x.state !== 'guerrilla'))
    const strikers = forceOf(t, w.civs.must(striker.civId), with_(striker, side))
    const holders = forceOf(t, holderCiv, with_(holder, foe(side)), shelter)
    const result = fight(t, war, cell, strikers, holders, shelter, `The ${striker.name} caught up with the ${holder.name} ${place ? `at ${place.name}` : groundOf(w, cell)} in the ${war.name}`)
    if (place) markDanger(t, place, 0.4, 0, result.eventId)
    if (result.won && shelter && w.armies.has(striker.id)) { striker.cell = cell; striker.path = []; capture(t, war, striker, shelter, 'stormed', result.eventId) }
    else if (result.won && w.armies.has(striker.id)) striker.cell = cell
  }
}
const riskOf = (t: Theatre, a: Army): number => { const r = t.w.people.row(a.commanderId); return r >= 0 ? trait01(t.w, r, 'risk_tolerance') : 0.5 }
const willing = (t: Theatre, a: Army, b: Army): boolean => might(t.w, a) > might(t.w, b) * (1.5 - 0.6 * riskOf(t, a))
const hopeless = (t: Theatre, a: Army, b: Army): boolean => might(t.w, a) < might(t.w, b) * (0.75 - 0.5 * riskOf(t, a))

/** Season-end accounts: how tired each people is of the war, and what the ground held says about the score. */
export function weigh(t: Theatre, war: War): void {
  const { w } = t
  const held: [number, number] = [0, 0]
  for (const side of [0, 1] as const) {
    let people = 0, lost = 0
    for (const id of sideIds(war, side)) {
      const civ = aliveCiv(w, id)
      if (!civ) continue
      const places = placesOf(t, id)
      const all = Math.max(1, peopleIn(places)), under = peopleIn(places.filter((s) => s.occupierId > 0))
      people += all; lost += under
      const winning = (side === 0 ? war.score : -war.score) / 100
      civ.warWeariness = clamp01(civ.warWeariness + 0.012 + 0.03 * (under / all) - 0.006 * winning + (2.5 * (t.fallen.get(id) ?? 0)) / all)
    }
    held[side] = lost / Math.max(1, people)
  }
  for (const id of [...war.attackers, ...war.defenders]) t.fallen.delete(id)
  war.score = clamp(war.score * 0.985 + 2.5 * (held[1] - held[0]), -100, 100)
}
