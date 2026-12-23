/** Field battles and assaults: who wins, who dies, and what it does to both sides. */
import { clamp, clamp01, exp, log } from '../../core/dmath.ts'
import { ruggedness } from '../../core/geo.ts'
import type { Rng } from '../../core/rng.ts'
import type { Army, Civ, Settlement, War } from '../../types.ts'
import { relationOf, wordOf } from '../diplomacy.ts'
import { hasTech } from '../technology.ts'
import {
  axis, canFight, count, defenders, fighterWorth, fortification, groundOf, lastBattleEvent, MOD, nameOf, nearestPlace, numbered, placesOf, peopleIn, roundRandom, sideOf, slay, the, trait01,
} from './common.ts'
import type { Side, Theatre } from './common.ts'
import { appointCommander, commandSkill, disband, MIN_ARMY, orderTo, homeOf, roster, sendHome, setState } from './armies.ts'

/** One side of a fight: an army, the townspeople who take up arms, or both. */
export interface Force {
  civ: Civ
  armies: Army[]
  rows: number[]
  militia: number[]
  /** Settlement whose techniques and arms the force uses. */
  base: Settlement | undefined
  commanderId: number
}
export interface FightResult { won: boolean; eventId: number; dead: [number, number] }

export function forceOf(t: Theatre, civ: Civ, armies: Army[], place?: Settlement): Force {
  const { w } = t
  const rows: number[] = []
  for (const a of armies) rows.push(...roster(w, a))
  // Townspeople fight for their own homes, not for an occupier.
  let militia: number[] = []
  if (place && place.occupierId === 0 && place.civId === civ.id) {
    const people = t.ctx.residents(place.id), able = people.reduce((n, r) => n + (canFight(w, r, 58) ? 1 : 0), 0)
    militia = defenders(w, people, Math.ceil(able * (0.2 + 0.3 * axis(w, place.cultureId, 'martial'))))
  }
  const lead = armies.reduce<Army | undefined>((a, b) => (!a || b.soldiers.length > a.soldiers.length ? b : a), undefined)
  let commanderId = lead?.commanderId ?? 0
  if (!commanderId && militia.length) commanderId = w.people.id[militia.reduce((a, b) => (fighterWorth(w, b) > fighterWorth(w, a) ? b : a))]!
  return { civ, armies, rows, militia, base: (lead && w.settlements.get(lead.homeId)) ?? place, commanderId }
}

function powerOf(t: Theatre, f: Force, holding: boolean, place: Settlement | undefined): number {
  const { w } = t
  let trained = 0, raw = 0
  for (const r of f.rows) trained += fighterWorth(w, r)
  for (const r of f.militia) raw += fighterWorth(w, r)
  const n = f.rows.length
  let morale = 0, arms = 0, drill = 0
  for (const a of f.armies) { const k = a.soldiers.length; morale += a.morale * k; arms += (a.equipment ?? 0) * k; drill += a.training * k }
  const mean = (x: number): number => (n > 0 ? x / n : 0)
  const attack = Math.max(0.5, f.base?.mods[MOD.attack] ?? 1), defence = Math.max(0.5, (holding ? place : f.base)?.mods[MOD.defense] ?? 1)
  const tech = holding ? 0.45 * attack + 0.55 * defence : 0.75 * attack + 0.25 * defence
  const soldiers = trained * (0.5 + mean(morale)) * (0.8 + 0.5 * mean(arms)) * (0.75 + 0.6 * mean(drill))
  return Math.max(0.1, (soldiers + raw * 0.6) * tech * (0.8 + 0.45 * commandSkill(w, f.commanderId)))
}
/** How much an attacker's siege craft takes away from walls, 0..1. */
export const siegecraft = (s: Settlement | undefined): number =>
  s ? Math.max(hasTech(s, 'siege_engines') ? 0.45 : 0, hasTech(s, 'gunpowder') ? 0.55 : 0, hasTech(s, 'artillery') ? 0.8 : 0, hasTech(s, 'flight') ? 0.9 : 0, 0.05) : 0.05
const deadliness = (s: Settlement | undefined): number =>
  s ? 1 + (hasTech(s, 'iron_smelting') ? 0.1 : 0) + (hasTech(s, 'firearms') ? 0.2 : 0) + (hasTech(s, 'artillery') ? 0.25 : 0) + (hasTech(s, 'flight') ? 0.2 : 0) : 1

/** Chance that a force comes on the enemy unawares: a cunning commander, cover, knowledge of the ground, and word from spies. */
function surpriseChance(t: Theatre, f: Force, enemy: Force, cell: number): number {
  const p = t.w.people
  const wit = (id: number): number => { const r = p.row(id); return r < 0 || p.dead[r] ? 0.3 : 0.5 * trait01(t.w, r, 'caution') + 0.5 * trait01(t.w, r, 'curiosity') }
  const m = t.w.maps.get(f.civ.mapId)
  const known = m ? (m.cells[cell >>> 5]! >>> (cell & 31)) & 1 : 0
  const word = wordOf(relationOf(t.w, f.civ.id, enemy.civ.id), f.civ.id, t.w.tick)
  return clamp(0.08 + 0.1 * word + 0.25 * (wit(f.commanderId) - wit(enemy.commanderId)) + 0.1 * t.w.planet.forest[cell]! + 0.05 * known, 0.02, 0.35)
}

/**
 * Fights one battle. `strikers` attack `holders`, who may stand behind the walls of `place`.
 * All losses are residents who die, with this battle as the recorded cause.
 */
export function fight(t: Theatre, war: War, cell: number, strikers: Force, holders: Force, place?: Settlement, note = ''): FightResult {
  const { ctx, w } = t
  const p = w.people
  const rng = ctx.rng(`war:battle:${war.id}:${cell}:${war.battles.length}`)
  const walls = place ? fortification(place) * (1 - siegecraft(strikers.base)) : 0
  const ground = 1 + 0.25 * ruggedness(w.planet, cell) + 0.1 * w.planet.forest[cell]! + (w.planet.river[cell]! > 20 ? 0.08 : 0) + 1.2 * walls
  const surprise = rng.chance(surpriseChance(t, strikers, holders, cell) * (place ? 0.5 : 1)) ? 0 : rng.chance(surpriseChance(t, holders, strikers, cell) * 0.6) ? 1 : -1
  const a = powerOf(t, strikers, false, undefined) * (surprise === 0 ? 1.3 : 1)
  const b = powerOf(t, holders, true, place) * ground * (surprise === 1 ? 1.3 : 1)
  const edge = 1.3 * log(a / b) + rng.normal(0, 0.45)
  const won = edge > 0
  const loser = won ? holders : strikers, winner = won ? strikers : holders
  const sharp = Math.min(1.5, Math.abs(edge))
  const lossesOf = (f: Force, enemy: Force, beaten: boolean): number[] => {
    const rate = (beaten ? 0.08 + 0.09 * sharp : 0.02 + 0.05 * exp(-sharp)) * deadliness(enemy.base) * rng.range(0.7, 1.3)
    // A handful of defenders can only kill so many.
    const limit = Math.ceil((enemy.rows.length + enemy.militia.length) * 0.35)
    const soldiers = Math.min(f.rows.length, limit, roundRandom(rng, f.rows.length * clamp(rate, 0, 0.45)))
    const others = Math.min(f.militia.length, limit, roundRandom(rng, f.militia.length * clamp(rate * 0.6, 0, 0.35)))
    return [...rng.shuffle([...f.rows]).slice(0, soldiers), ...rng.shuffle([...f.militia]).slice(0, others)]
  }
  const deadA = lossesOf(strikers, holders, !won), deadB = lossesOf(holders, strikers, won)

  const near = place ?? nearestPlace(t, cell)
  const base = `Battle of ${near?.name ?? 'the Border'}`
  let before = 1
  for (const x of w.wars) for (const k of x.battles) if (k.name.endsWith(base)) before++
  const name = numbered(base, before)
  const losers = won ? deadB.length : deadA.length, winners = won ? deadA.length : deadB.length
  const side = sideOf(war, winner.civ.id) as Side
  const describe = (f: Force): string => {
    const r = p.row(f.commanderId)
    const who = [f.rows.length ? count(f.rows.length, `${f.civ.demonym} soldier`) : '', f.militia.length ? count(f.militia.length, `${f.rows.length ? '' : `${f.civ.demonym} `}townsperson`, `${f.rows.length ? '' : `${f.civ.demonym} `}townspeople`) : ''].filter(Boolean).join(' and ')
    return `${who}${r >= 0 && !p.dead[r] ? ` under ${nameOf(w, r)}` : ''}`
  }
  const where = place ? (fortification(place) > 0.15 ? `at the walls of ${place.name}` : `at ${place.name}`) : `${groundOf(w, cell)}${near ? ` near ${near.name}` : ''}`
  const causes = [war.eventId, lastBattleEvent(war)]
  const commanders = [strikers.commanderId, holders.commanderId].filter((id) => id > 0)
  const total = deadA.length + deadB.length
  const eventId = ctx.emit({
    type: 'battle', importance: total >= 40 ? 3 : total >= 6 ? 2 : 1,
    title: `${name}: ${the(winner.civ)} beat ${the(loser.civ)}`,
    description: `${describe(strikers)} attacked ${describe(holders)} ${where}. ${surprise === 0 ? 'The attack came as a surprise. ' : surprise === 1 ? 'The attackers walked into an ambush. ' : ''}`
      + `${won ? 'The defenders gave way' : 'The attack was driven off'}. The dead: ${deadA.length} on the attacking side, ${deadB.length} on the defending side.`,
    cause: note || `${strikers.armies[0]?.name ?? the(strikers.civ)} met the enemy in the ${war.name}`,
    causes, cell, civs: [strikers.civ.id, holders.civ.id], settlements: near ? [near.id] : [], people: commanders,
    data: { warId: war.id, attackers: strikers.rows.length + strikers.militia.length, defenders: holders.rows.length + holders.militia.length, attackersDead: deadA.length, defendersDead: deadB.length, walls: Math.round(walls * 100) / 100 },
  })
  for (const [f, dead] of [[strikers, deadA], [holders, deadB]] as const) {
    const toll = sideOf(war, f.civ.id) === 0 ? 'attackers' : 'defenders'
    for (const r of dead) slay(t, war, r, 'battle', toll, f.civ.id, `killed in the ${name}`, [eventId])
    wound(t, f, rng, dead.length * 1.3, f === loser, eventId)
    for (const x of f.armies) t.fought.add(x.id)
  }
  const dead: [number, number] = strikers.civ.id === winner.civ.id ? [winners, losers] : [losers, winners]
  war.battles.push({ tick: ctx.tick, cell, name, winner: winner.civ.id, losses: sideOf(war, strikers.civ.id) === 0 ? [deadA.length, deadB.length] : [deadB.length, deadA.length], eventId })

  // The larger the hole in the loser's people, the more the battle decides.
  const home = Math.max(1, peopleIn(placesOf(t, loser.civ.id)))
  const weight = 5 + 25 * Math.min(1, losers / (home * 0.03 + 1))
  war.score = clamp(war.score + (side === 0 ? weight : -weight), -100, 100)

  const captain = p.row(winner.commanderId)
  if (captain >= 0 && !p.dead[captain]) {
    p.fame[captain]! += 0.4 + total * 0.06
    p.status[captain] = Math.min(1, p.status[captain]! + 0.05)
    p.remember(captain, 'victory', 70, ctx.tick, eventId)
  }
  for (const x of winner.armies) {
    roster(w, x)
    x.morale = clamp01(x.morale + 0.1)
    x.training = clamp01(x.training + 0.03)
    x.equipment = clamp01((x.equipment ?? 0) + (0.5 * losers) / Math.max(1, x.soldiers.length))
  }
  for (const x of loser.armies) afterDefeat(t, war, x)
  for (const x of winner.armies) {
    const left = roster(w, x)
    if (left.length && !left.some((r) => p.id[r] === x.commanderId)) appointCommander(w, x, left)
  }
  return { won, eventId, dead }
}

function wound(t: Theatre, f: Force, rng: Rng, expected: number, beaten: boolean, eventId: number): void {
  const p = t.w.people
  const alive = [...f.rows, ...f.militia].filter((r) => !p.dead[r])
  const hurt = Math.min(alive.length, roundRandom(rng, expected))
  rng.shuffle(alive)
  for (let i = 0; i < alive.length; i++) {
    const r = alive[i]!
    p.stress[r] = Math.min(1, p.stress[r]! + 0.08)
    if (i < hurt) {
      p.health[r] = Math.max(0.1, p.health[r]! - rng.range(0.12, 0.45))
      p.remember(r, 'wound', -55, t.ctx.tick, eventId)
    } else p.remember(r, beaten ? 'defeat' : 'war', beaten ? -45 : -25, t.ctx.tick, eventId)
  }
}

/** A beaten army breaks up, falls back, or takes to the hills when its country is being overrun. */
function afterDefeat(t: Theatre, war: War, x: Army): void {
  const { w } = t
  const rows = roster(w, x)
  x.morale = clamp01(x.morale - 0.22)
  x.path = []
  if (rows.length < MIN_ARMY || rows.length < (x.raised ?? 0) * 0.2) { disband(t, x, 'defeat'); return }
  if (!rows.some((r) => w.people.id[r] === x.commanderId)) appointCommander(w, x, rows)
  const side = sideOf(war, x.civId)
  const losing = side === 0 ? -war.score : war.score
  const own = placesOf(t, x.civId)
  const overrun = own.some((s) => s.occupierId > 0) || homeOf(t, x) === undefined
  if (side >= 0 && losing > 25 && overrun && axis(w, own[0]?.cultureId ?? 0, 'martial') + w.planet.forest[x.cell]! * 0.4 > 0.5) {
    const refuge = own.find((s) => s.occupierId === 0) ?? own[0]
    if (refuge && orderTo(t, x, refuge.cell)) { setState(t, x, 'guerrilla'); return }
  }
  sendHome(t, x)
}
