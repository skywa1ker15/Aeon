/** Taking and holding places: assaults, sieges, sacking, occupation and resistance to it. */
import { BUILDINGS, FLAG, TECH_WORDS } from '../../constants.ts'
import type { Good } from '../../constants.ts'
import { clamp, clamp01 } from '../../core/dmath.ts'
import type { Rng } from '../../core/rng.ts'
import type { Army, Settlement, War } from '../../types.ts'
import { cultureDistance } from '../culture.ts'
import { addStock, takeStock } from '../economy.ts'
import { endSettlement } from '../settlements.ts'
import {
  aliveCiv, armiesOf, axis, BUILDING, count, foe, fortification, GOOD, hasLaw, isInternal, km, leaderTrait, listNames, markDanger, MOD, nearestPlace, peopleIn, placeAt, placesOf, roundRandom, sideIds, sideOf, slay, The, the, trait01,
} from './common.ts'
import type { Side, Theatre } from './common.ts'
import { CAMPAIGN_RATION, homeOf, localDefence, might, release, roster, seasonsIn, sendHome, setState, touching } from './armies.ts'
import { fight, forceOf, siegecraft } from './battle.ts'

/** Works strong enough that a place must be besieged rather than rushed. */
const SIEGE_WORTHY = 0.2
const PORTABLE: readonly Good[] = ['livestock', 'tools', 'weapons', 'cloth', 'luxuries', 'gold', 'books', 'medicine', 'salt', 'copper', 'iron']

const siegeEvent = (t: Theatre, war: War, s: Settlement): number =>
  t.w.history.recent.findLast((e) => e.type === 'siege' && e.settlements[0] === s.id && e.data['warId'] === war.id)?.id ?? war.eventId

/** Works too strong to rush with the siege craft at hand. */
export const needsSiege = (t: Theatre, army: Army, s: Settlement): boolean => fortification(s) >= SIEGE_WORTHY && siegecraft(t.w.settlements.get(army.homeId)) <= 0.7

/** An army stands before a hostile place: walk in, storm it, or settle down to a siege. */
export function approach(t: Theatre, war: War, army: Army, s: Settlement): void {
  const { ctx, w } = t
  if (!needsSiege(t, army, s)) { storm(t, war, army, s); return }
  setState(t, army, 'besieging')
  if (s.besiegedBy === war.id) return
  s.besiegedBy = war.id
  const civ = w.civs.must(army.civId), holder = w.civs.get(s.occupierId || s.civId)
  const eventId = ctx.emit({
    type: 'siege', importance: 2, title: `${The(civ)} laid siege to ${s.name}`,
    description: `The ${army.name}, ${count(roster(w, army).length, 'soldier')} strong, surrounded ${s.name} and its ${s.population} people. Nothing goes in or out; the stores hold food for about ${Math.max(0, Math.round(s.stock[GOOD.food]! / Math.max(1, s.population)))} seasons.`,
    cause: `The walls of ${s.name} were too strong to rush in the ${war.name}`, causes: [war.eventId], cell: s.cell, settlements: [s.id], civs: [civ.id, holder?.id ?? 0], people: [army.commanderId], data: { warId: war.id },
  })
  markDanger(t, s, 0.6, 0, eventId)
}

/** Assault with every friendly army on the spot. */
export function storm(t: Theatre, war: War, army: Army, s: Settlement, note = ''): void {
  const { w } = t
  const side = sideOf(war, army.civId) as Side
  const near = armiesOf(w, war).filter((a) => a.cell === s.cell && !t.fought.has(a.id))
  const holderCiv = aliveCiv(w, s.occupierId || s.civId)
  const holders = holderCiv && forceOf(t, holderCiv, near.filter((a) => sideIds(war, foe(side)).includes(a.civId)), s)
  const strikers = forceOf(t, w.civs.must(army.civId), near.filter((a) => sideIds(war, side).includes(a.civId) && a.state !== 'returning'))
  // A few villagers without walls or soldiers do not stand up to an army.
  if (!holders || (holders.rows.length === 0 && holders.militia.length < strikers.rows.length * 0.3 && fortification(s) < SIEGE_WORTHY)) { capture(t, war, army, s, 'yielded', war.eventId); return }
  const result = fight(t, war, s.cell, strikers, holders, s, note)
  if (result.won && w.armies.has(army.id)) capture(t, war, army, s, 'stormed', result.eventId)
  else markDanger(t, s, 0.5, 0, result.eventId)
}

/** One season before the walls: fields stripped, hunger inside, then surrender, assault or withdrawal. */
export function siegeSeason(t: Theatre, war: War, army: Army): void {
  const { ctx, w } = t
  const s = placeAt(w, army.cell)
  const side = sideOf(war, army.civId) as Side
  if (!s || !sideIds(war, foe(side)).includes(s.occupierId || s.civId)) { setState(t, army, 'marching'); return }
  s.besiegedBy = war.id
  const cause = siegeEvent(t, war, s)
  const reaped = takeStock(ctx, s, 'food', Math.min(s.stock[GOOD.food]!, s.population * 0.4))
  army.supplies += reaped * 0.5
  markDanger(t, s, 0.6, 0, cause)
  const rng = ctx.rng(`war:siege:${army.id}`)
  const seasons = seasonsIn(t, army)
  const stores = s.stock[GOOD.food]! / Math.max(1, s.population)
  const hunger = clamp01((1 - Math.min(1, stores)) * 0.7 + Math.min(3, s.hungerSeasons) * 0.2)
  const craft = siegecraft(w.settlements.get(army.homeId))
  const garrison = armiesOf(w, war).reduce((m, a) => m + (a.cell === s.cell && sideIds(war, foe(side)).includes(a.civId) && a.state !== 'returning' ? might(w, a) : 0), 0)
  const odds = might(w, army) / ((localDefence(s) + garrison) * (1 + 1.2 * fortification(s) * (1 - craft)) + 1)
  const captain = w.people.row(army.commanderId)
  const bold = captain >= 0 ? trait01(w, captain, 'risk_tolerance') : 0.4
  if (rng.chance(clamp((0.02 + 0.45 * hunger * (seasons > 0 ? 1 : 0.3)) * clamp(odds, 0.3, 1.2), 0, 0.85))) capture(t, war, army, s, 'starved', cause)
  else if (rng.chance(clamp((odds - 0.9) * 0.4 + 0.3 * craft + 0.15 * (bold - 0.5), 0, 0.7))) storm(t, war, army, s, `After ${count(Math.max(1, seasons), 'season')} of siege the ${army.name} stormed ${s.name}`)
  else if (army.morale < 0.3 || (army.supplies <= 0 && seasons > 1) || seasons > 9) {
    ctx.emit({
      type: 'siege', importance: 1, title: `The siege of ${s.name} was lifted`, description: `The ${army.name} withdrew from ${s.name} after ${count(Math.max(1, seasons), 'season')} with ${count(roster(w, army).length, 'soldier')} left.`,
      cause: army.supplies <= 0 ? 'The besiegers ran out of food' : army.morale < 0.3 ? 'The besiegers had lost heart' : 'The walls held for too long', causes: [cause], cell: s.cell, settlements: [s.id], civs: [army.civId, s.civId], people: [army.commanderId],
    })
    war.score = clamp(war.score + (side === 0 ? -8 : 8), -100, 100)
    sendHome(t, army)
  }
}

type How = 'stormed' | 'starved' | 'yielded'
/** A place changes hands: freed, plundered or occupied. */
export function capture(t: Theatre, war: War, army: Army, s: Settlement, how: How, causeId: number): void {
  const { ctx, w } = t
  const civ = w.civs.must(army.civId)
  const side = sideOf(war, civ.id) as Side
  const sign = side === 0 ? 1 : -1
  s.besiegedBy = 0
  setState(t, army, 'occupying')
  if (sideIds(war, side).includes(s.civId)) {
    const held = w.civs.get(s.occupierId)
    s.occupierId = 0
    war.score = clamp(war.score + sign * 10, -100, 100)
    ctx.emit({
      type: 'resistance', importance: 2, title: `${The(civ)} freed ${s.name}`, description: `The ${army.name} drove ${held ? the(held) : 'the occupiers'} out of ${s.name}, home to ${s.population} people.`,
      cause: `The ${army.name} fought its way back to ${s.name} in the ${war.name}`, causes: [causeId, war.eventId], cell: s.cell, settlements: [s.id], civs: [civ.id, held?.id ?? 0], people: [army.commanderId],
    })
    return
  }
  const loser = w.civs.get(s.civId)
  const share = s.population / Math.max(1, peopleIn(placesOf(t, s.civId)))
  const plunderOnly = war.goal === 'raid' || war.goal === 'revenge'
  const rng = ctx.rng(`war:sack:${war.id}:${s.id}`)
  const severity = clamp01((how === 'stormed' ? 0.35 : how === 'starved' ? 0.2 : 0.05) + (plunderOnly ? 0.25 : 0) + 0.3 * (axis(w, civ.cultureId, 'martial') - 0.5) + 0.25 * cultureDistance(w, civ.cultureId, s.cultureId)
    - 0.4 * (leaderTrait(w, civ, 'empathy') - 0.4) - (isInternal(war) ? 0.2 : 0) + rng.range(-0.15, 0.25))
  const sack = severity > 0.3 ? plunder(t, army, s, severity, rng) : null
  const was = capitalNote(s, loser?.capitalId ?? 0)
  if (!plunderOnly) s.occupierId = civ.id
  war.score = clamp(war.score + sign * (10 + 35 * share + (loser?.capitalId === s.id ? 12 : 0)), -100, 100)
  s.unrest = Math.min(1, s.unrest + 0.15 + 0.3 * severity)
  const seasons = seasonsIn(t, army)
  const eventId = ctx.emit({
    type: 'occupation', importance: s.population >= 200 || loser?.capitalId === s.id ? 3 : 2,
    title: plunderOnly ? `${The(civ)} sacked ${s.name}` : `${The(civ)} took ${s.name}`,
    description: `${s.name}${was}, home to ${s.population} people, ${how === 'stormed' ? `was stormed by the ${army.name}` : how === 'starved' ? `opened its gates to the ${army.name}` : `gave in without a fight to the ${army.name}`}.`
      + (sack ? ` The soldiers plundered it${sack.goods.length ? ` and carried off ${listNames(sack.goods)}` : ''}.${sack.burnt.length ? ` They burned ${listNames(sack.burnt)}.` : ''}` : ' The people were left unharmed.')
      + (sack?.dead.length ? ` ${count(sack.dead.length, 'townsperson was', 'townspeople were')} killed.` : '') + (sack?.taken.length ? ` ${count(sack.taken.length, 'person was', 'people were')} taken away as captives.` : ''),
    cause: how === 'starved' ? `Hunger inside ${s.name} after ${count(Math.max(1, seasons), 'season')} of siege` : how === 'stormed' ? `The defenders of ${s.name} were beaten in the ${war.name}` : `${s.name} had too few fighters to resist ${count(army.soldiers.length, 'soldier')} in the ${war.name}`,
    causes: [causeId, war.eventId], cell: s.cell, settlements: [s.id], civs: [civ.id, s.civId], people: [army.commanderId],
    consequences: plunderOnly ? [] : [`${s.name} is held by ${the(civ)}`], data: { warId: war.id, severity: Math.round(severity * 100) / 100 },
  })
  if (sack) endure(t, war, army, s, sack, severity, eventId)
  markDanger(t, s, 0.5 + severity, 0.4, eventId)
  if (plunderOnly) sendHome(t, army)
}
const capitalNote = (s: Settlement, capitalId: number): string => (s.id === capitalId ? ', the capital' : '')

interface Sack { goods: string[]; burnt: string[]; dead: number[]; taken: number[] }
/** Moves goods to the victors and wrecks buildings; picks who will die or be led away. */
function plunder(t: Theatre, army: Army, s: Settlement, severity: number, rng: Rng): Sack {
  const { ctx, w } = t
  const p = w.people
  const home = homeOf(t, army)
  const civ = w.civs.must(army.civId)
  const part = 0.15 + 0.45 * severity
  // What the victors leave is what their backs, animals and carts cannot carry.
  const carry = army.soldiers.length * 3 * clamp(home?.mods[MOD.land_travel] ?? 1, 1, 4)
  const goods: string[] = [], burnt: string[] = []
  const food = takeStock(ctx, s, 'food', Math.min(carry, s.stock[GOOD.food]! * part))
  const kept = Math.min(food, Math.max(0, army.soldiers.length * 3 - army.supplies))
  army.supplies += kept
  if (home && food > kept) addStock(ctx, home, 'food', food - kept)
  if (food >= 1) goods.push(`${Math.round(food)} rations of food`)
  if (home) for (const g of PORTABLE) {
    const got = takeStock(ctx, s, g, Math.min(carry * 0.5, s.stock[GOOD[g]]! * part))
    if (got <= 0) continue
    addStock(ctx, home, g, got)
    if (got >= 1 && goods.length < 4) goods.push(`${Math.round(got)} ${g}`)
  }
  const coin = Math.max(0, s.treasury * part)
  s.treasury -= coin
  civ.treasury += coin
  for (let b = 0; b < s.buildings.length; b++) {
    if (s.buildings[b] === 0 || b === BUILDING.road) continue
    const lost = Math.min(s.buildings[b]!, roundRandom(rng, s.buildings[b]! * severity * 0.3))
    if (lost === 0) continue
    s.buildings[b]! -= lost
    if (burnt.length < 4) burnt.push(count(lost, BUILDINGS[b]!.replace('_', ' '), b === BUILDING.library ? 'libraries' : undefined))
    // What was written only there burns with the shelves.
    if (b === BUILDING.library) for (let k = 0; k < TECH_WORDS; k++) s.recorded[k]! &= rng.u32()
  }
  const folk = ctx.residents(s.id).filter((r) => p.army[r] === 0)
  rng.shuffle(folk)
  const internal = civ.cultureId === s.cultureId ? 0.5 : 1
  const deaths = Math.min(Math.floor(folk.length * 0.12), rng.poisson(folk.length * severity * 0.05 * internal))
  const dead = folk.slice(0, deaths)
  const takes = home && !hasLaw(civ, 'abolition') && (hasLaw(civ, 'slavery') || (axis(w, civ.cultureId, 'hierarchy') > 0.55 && axis(w, civ.cultureId, 'martial') > 0.5))
  const taken: number[] = []
  if (takes) for (const r of folk.slice(deaths)) {
    if (taken.length >= folk.length * severity * 0.08) break
    const age = p.ageYears(r, ctx.tick)
    if (age >= 8 && age <= 35 && p.id[r] !== w.civs.get(s.civId)?.leaderId) taken.push(r)
  }
  return { goods, burnt, dead, taken }
}

/** What the sack did to the people, with the fall of the place as its cause. A ruined hamlet is abandoned. */
function endure(t: Theatre, war: War, army: Army, s: Settlement, sack: Sack, severity: number, eventId: number): void {
  const { ctx, w } = t
  const p = w.people
  const home = homeOf(t, army)
  for (const r of sack.dead) slay(t, war, r, 'massacre', 'civilians', s.civId, `killed when ${s.name} was sacked`, [eventId])
  if (home) for (const r of sack.taken) {
    ctx.move(r, home.id)
    p.flags[r]! |= FLAG.captive
    p.remember(r, 'exile', -85, ctx.tick, eventId)
    p.stress[r] = Math.min(1, p.stress[r]! + 0.4)
  }
  const left = ctx.residents(s.id)
  for (const r of left) {
    p.remember(r, 'war', -35 - 45 * severity, ctx.tick, eventId)
    p.stress[r] = Math.min(1, p.stress[r]! + 0.25 * severity)
  }
  if (left.length >= 10) return
  const refuge = placesOf(t, s.civId).filter((x) => x.id !== s.id && !x.occupierId).sort((a, b) => km(w, a.cell, s.cell) - km(w, b.cell, s.cell) || a.id - b.id)[0]
  if (!refuge) return
  for (const r of left) {
    if (p.army[r]) release(w, r)
    ctx.move(r, refuge.id)
    p.remember(r, 'lost_home', -80, ctx.tick, eventId)
  }
  ctx.consequence(eventId, `The last ${left.length} people fled to ${refuge.name}`)
  s.occupierId = 0
  endSettlement(ctx, s, `Sacked in the ${war.name}; the last ${left.length} people fled to ${refuge.name}`, [eventId], true)
}

/** One season under foreign rule: resentment, ambushes, reprisals and sometimes liberation from within. */
export function occupationSeason(t: Theatre, war: War, s: Settlement): void {
  const { ctx, w } = t
  const holder = w.civs.must(s.occupierId), own = w.civs.get(s.civId)
  markDanger(t, s, 0.12, 0.45, siegeEvent(t, war, s))
  s.unrest = Math.min(1, s.unrest + 0.03)
  const garrison = armiesOf(w, war).find((a) => a.civId === holder.id && touching(w, a.cell, s.cell) && a.state !== 'returning')
  // The garrison eats from the town's stores.
  if (garrison) garrison.supplies += takeStock(ctx, s, 'food', clamp(1.5 * CAMPAIGN_RATION * garrison.soldiers.length - garrison.supplies, 0, 0.15 * s.stock[GOOD.food]!))
  const rng = ctx.rng(`war:hold:${s.id}`)
  const spirit = 0.015 + 0.06 * s.unrest + 0.05 * cultureDistance(w, holder.cultureId, s.cultureId) + 0.05 * axis(w, s.cultureId, 'martial')
  if (!own || !rng.chance(spirit * w.config.rates.conflict)) return
  const p = w.people
  if (garrison && t.fought.has(garrison.id)) return
  const side = sideOf(war, own.id) as Side
  war.guerrilla = clamp01(war.guerrilla + 0.08)
  const rebels = ctx.residents(s.id).filter((r) => !p.army[r] && p.ageYears(r, ctx.tick) >= 16 && trait01(w, r, 'risk_tolerance') + trait01(w, r, 'aggression') > 1)
  if (rebels.length === 0) return
  const leader = rebels.reduce((a, b) => (p.status[b]! > p.status[a]! ? b : a))
  if (!garrison) {
    // Nobody left behind to hold the place.
    if (!rng.chance(clamp(0.2 + 0.4 * s.unrest + rebels.length / 60, 0, 0.8))) return
    s.occupierId = 0
    war.score = clamp(war.score + (side === 0 ? 8 : -8), -100, 100)
    p.fame[leader]! += 1
    ctx.emit({
      type: 'resistance', importance: 2, title: `${s.name} rose against ${the(holder)}`, description: `${count(rebels.length, 'resident')} of ${s.name} led by ${p.fullName(leader)} threw out the officials of ${the(holder)}, whose army had moved on.`,
      cause: `Unrest under occupation in ${s.name} had reached ${Math.round(s.unrest * 100)}% and no garrison was near`, causes: [siegeEvent(t, war, s), war.eventId], cell: s.cell, settlements: [s.id], civs: [own.id, holder.id], people: [p.id[leader]!],
    })
    return
  }
  const troops = roster(w, garrison)
  const hit = rng.shuffle([...troops]).slice(0, Math.min(troops.length, rng.int(1, 3)))
  const reprisals = rng.shuffle(rebels.filter((r) => r !== leader)).slice(0, roundRandom(rng, 1.5 * (1 - leaderTrait(w, holder, 'empathy'))))
  const eventId = ctx.emit({
    type: 'resistance', importance: 1, title: `Ambush at ${s.name}`, description: `Residents of ${s.name} led by ${p.fullName(leader)} killed ${count(hit.length, `${holder.demonym} soldier`)} of the ${garrison.name}.${reprisals.length ? ` The army executed ${count(reprisals.length, 'resident')} in return.` : ''}`,
    cause: `Unrest under occupation in ${s.name} had reached ${Math.round(s.unrest * 100)}%`, causes: [siegeEvent(t, war, s), war.eventId], cell: s.cell, settlements: [s.id], civs: [own.id, holder.id], people: [p.id[leader]!],
  })
  for (const r of hit) slay(t, war, r, 'battle', side === 0 ? 'defenders' : 'attackers', holder.id, `killed in an ambush at ${s.name}`, [eventId])
  for (const r of reprisals) slay(t, war, r, 'execution', 'civilians', own.id, `executed in reprisal at ${s.name}`, [eventId])
  garrison.morale = clamp01(garrison.morale - 0.05)
}

/** A small army living off the hills strikes at the nearest invaders. */
export function guerrillaSeason(t: Theatre, war: War, band: Army, rows: number[]): void {
  const { ctx, w } = t
  const side = sideOf(war, band.civId) as Side
  war.guerrilla = clamp01(war.guerrilla + 0.05)
  const target = armiesOf(w, war).filter((a) => sideIds(war, foe(side)).includes(a.civId) && a.state !== 'returning' && km(w, a.cell, band.cell) < 300)
    .sort((a, b) => km(w, a.cell, band.cell) - km(w, b.cell, band.cell) || a.id - b.id)[0]
  const rng = ctx.rng(`war:guerrilla:${band.id}`)
  if (!target || !rng.chance(0.35 + 0.3 * w.planet.forest[band.cell]!)) return
  const troops = roster(w, target)
  const hit = rng.shuffle([...troops]).slice(0, Math.min(troops.length, 1 + rng.poisson(rows.length * 0.06)))
  const lost = rng.shuffle([...rows]).slice(0, Math.min(rows.length, rng.poisson(rows.length * 0.04)))
  if (hit.length === 0) return
  const near = nearestPlace(t, target.cell)
  const own = w.civs.must(band.civId), enemy = w.civs.must(target.civId)
  const eventId = ctx.emit({
    type: 'resistance', importance: 1, title: `${own.demonym} fighters ambushed the ${target.name}`,
    description: `${count(rows.length, 'fighter')} of the scattered ${band.name} struck the ${target.name}${near ? ` near ${near.name}` : ''} and killed ${hit.length}; ${lost.length || 'none'} of them died.`,
    cause: `The ${band.name} could no longer face the enemy in the open and took to ambushes in the ${war.name}`, causes: [war.battles.at(-1)?.eventId ?? 0, war.eventId], cell: target.cell, settlements: near ? [near.id] : [], civs: [own.id, enemy.id], people: [band.commanderId],
  })
  for (const r of hit) slay(t, war, r, 'battle', side === 0 ? 'defenders' : 'attackers', enemy.id, `killed in an ambush${near ? ` near ${near.name}` : ''}`, [eventId])
  for (const r of lost) slay(t, war, r, 'battle', side === 0 ? 'attackers' : 'defenders', own.id, `killed raiding the ${target.name}`, [eventId])
  war.score = clamp(war.score + (side === 0 ? 3 : -3), -100, 100)
  target.morale = clamp01(target.morale - 0.05)
  target.supplies *= 0.8
}
