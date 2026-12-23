/** Raising, feeding, moving and dismissing armies of real residents. */
import { FLAG, N_PERSONALITY, N_SKILLS, N_TRAITS, OCCUPATIONS, PERSONALITY, SKILLS, TRAITS, WATER_NONE, WATER_OCEAN } from '../../constants.ts'
import { clamp, clamp01 } from '../../core/dmath.ts'
import { cellSizeKm } from '../../core/geo.ts'
import { cellAngle, findPath } from '../../core/grid.ts'
import type { Army, Civ, Settlement, War, World } from '../../types.ts'
import { addStock, takeStock } from '../economy.ts'
import { hasTech } from '../technology.ts'
import {
  adjacentKm, aliveCiv, armiesOf, axis, biggest, BUILDING, canFight, FIGHTING, foe, freePlaces, GOOD, hasLaw, isInternal, km, LEADERSHIP, leaderTrait, living, MOD, peopleIn, placesOf, roundRandom, seasonTemp,
  sideIds, sideOf, slay, standingArmy, trait01, wallsOf,
} from './common.ts'
import type { Side, Theatre } from './common.ts'

export const MIN_ARMY = 4
/** Extra food a soldier needs each season on campaign beyond the ration eaten at home: porters, waste, animals. */
export const CAMPAIGN_RATION = 0.5
/** Kilometres an army covers in a season of campaigning over easy ground on foot, halts and foraging included. */
const SEASON_MARCH_KM = 420
const SOLDIER = OCCUPATIONS.indexOf('soldier')
const STRENGTH = TRAITS.indexOf('strength'), COGNITION = TRAITS.indexOf('cognition')
const AGGRESSION = PERSONALITY.indexOf('aggression'), RISK = PERSONALITY.indexOf('risk_tolerance'), PERSISTENCE = PERSONALITY.indexOf('persistence')
const SKILL_FIGHT = SKILLS.indexOf('fighting')

export function setState(t: Theatre, army: Army, state: Army['state']): void {
  if (army.state !== state) army.stateTick = t.ctx.tick
  army.state = state
}
export const seasonsIn = (t: Theatre, army: Army): number => t.ctx.tick - (army.stateTick ?? t.ctx.tick)

/** Living rows of an army. Drops the dead and anyone who no longer belongs. */
export function roster(w: World, army: Army): number[] {
  const p = w.people
  const rows: number[] = []
  let kept = 0
  for (const id of army.soldiers) {
    const r = p.row(id)
    if (r < 0 || p.dead[r] || p.army[r] !== army.id) continue
    army.soldiers[kept++] = id
    rows.push(r)
  }
  army.soldiers.length = kept
  return rows
}
export function release(w: World, row: number): void {
  w.people.army[row] = 0
  w.people.flags[row]! &= ~(FLAG.soldier | FLAG.commander)
}

/** Share of fit adults a civ calls up, from culture, law, weariness and what is at stake. */
export function levyShare(w: World, civ: Civ, defending: boolean, war?: War): number {
  const share = 0.09 + 0.16 * axis(w, civ.cultureId, 'martial') + (hasLaw(civ, 'conscription') ? 0.1 : 0) + (defending ? 0.02 : 0) + (war && (isInternal(war) || war.goal === 'conquest' || war.goal === 'independence') ? 0.04 : 0)
    + 0.06 * (leaderTrait(w, civ, 'aggression') - 0.5)
  return clamp(share * (1 - 0.75 * civ.warWeariness), 0.03, 0.4)
}

/** The most willing and able fighters of a settlement. */
function volunteers(t: Theatre, s: Settlement, share: number, atLeast: number): number[] {
  const p = t.w.people
  const fit = t.ctx.residents(s.id).filter((r) => canFight(t.w, r))
  const want = Math.min(fit.length, Math.max(Math.round(fit.length * share), Math.min(atLeast, Math.floor(fit.length * 0.4))))
  if (want <= 0) return []
  const keen = (r: number): number => p.skills[r * N_SKILLS + SKILL_FIGHT]! + 0.35 * p.traits[r * N_TRAITS + STRENGTH]! + 0.2 * p.personality[r * N_PERSONALITY + AGGRESSION]!
    + 0.2 * p.personality[r * N_PERSONALITY + RISK]! + (p.sex[r] === 1 ? 45 : 0) + (p.occupation[r] === SOLDIER ? 90 : 0) - Math.max(0, p.ageYears(r, t.w.tick) - 38) * 3
  return fit.map((r) => ({ r, k: keen(r) })).sort((a, b) => b.k - a.k || a.r - b.r).slice(0, want).map((x) => x.r)
}

/** Best leader among the soldiers by skill, status and temperament; a warlike ruler who marches along commands in person. */
export function appointCommander(w: World, army: Army, rows: number[]): void {
  const p = w.people
  const old = p.row(army.commanderId)
  if (old >= 0) p.flags[old]! &= ~FLAG.commander
  const ruler = aliveCiv(w, army.civId)?.leaderId ?? 0
  let best = -1, bs = -1
  for (const r of rows) {
    const score = p.skills[r * N_SKILLS + LEADERSHIP]! * 0.45 + p.skills[r * N_SKILLS + FIGHTING]! * 0.3 + p.status[r]! * 90 + p.traits[r * N_TRAITS + COGNITION]! * 0.12
      + p.personality[r * N_PERSONALITY + PERSISTENCE]! * 0.08 + Math.min(20, p.fame[r]! * 2) + (p.id[r] === ruler ? 200 : 0)
    if (score > bs) { bs = score; best = r }
  }
  army.commanderId = best >= 0 ? p.id[best]! : 0
  if (best >= 0) p.flags[best]! |= FLAG.commander
}
/** 0..1 quality of command. */
export function commandSkill(w: World, commanderId: number): number {
  const p = w.people
  const r = p.row(commanderId)
  if (r < 0 || p.dead[r]) return 0.1
  return clamp01((p.skills[r * N_SKILLS + LEADERSHIP]! * 0.5 + p.skills[r * N_SKILLS + FIGHTING]! * 0.2 + p.traits[r * N_TRAITS + COGNITION]! * 0.3) / 255 + Math.min(0.1, p.fame[r]! * 0.01))
}

/** A standing army at least this well kept can lead two armies in one war. */
const TWO_COMMANDS = 0.5
/** Free places a state needs, and how far apart the two gathering points must lie, before a second army is worth its split. */
const SECOND_ARMY_PLACES = 4, SECOND_ARMY_KM = 250
/** Where a civ gathers its fighters: at the seat of government and, under a well-kept standing army, also at the farthest of its larger places. */
function gatheringPoints(t: Theatre, civ: Civ, bases: Settlement[]): Settlement[] {
  const { w } = t
  const seat = bases.find((s) => s.id === civ.capitalId) ?? biggest(bases)
  if (bases.length < SECOND_ARMY_PLACES || standingArmy(civ) <= TWO_COMMANDS) return [seat]
  const middling = peopleIn(bases) / bases.length / 2
  const far = bases.filter((s) => s.population >= middling).reduce((a, b) => (km(w, seat.cell, b.cell) > km(w, seat.cell, a.cell) ? b : a))
  return km(w, seat.cell, far.cell) >= SECOND_ARMY_KM ? [seat, far] : [seat]
}
/** Raises every army a civ can lead in a war and does not have in the field yet. */
export function callUp(t: Theatre, war: War, civ: Civ, defending: boolean): void {
  const bases = freePlaces(t, civ.id)
  if (bases.length === 0) return
  const homes = t.w.armies.filter((a) => a.warId === war.id && a.civId === civ.id).map((a) => a.homeId)
  const points = gatheringPoints(t, civ, bases)
  for (const s of points) if (homes.length < points.length && !homes.includes(s.id) && muster(t, war, civ, defending, s)) homes.push(s.id)
}

/** Calls up residents into a new army that gathers at `home`, or into a depleted one waiting there. Null when nobody will come. */
export function muster(t: Theatre, war: War, civ: Civ, defending: boolean, home: Settlement, army?: Army): Army | null {
  const { ctx, w } = t
  const p = w.people
  const bases = freePlaces(t, civ.id)
  if (bases.length === 0) return null
  // Officers who serve between wars reach places that messengers from the capital do not, and drill whoever comes.
  const order = standingArmy(civ)
  const reach = 500 * clamp(home.mods[MOD.land_travel]!, 1, 4) * (1 + 0.5 * order)
  // With two armies every place sends its people to the nearer one.
  const points = gatheringPoints(t, civ, bases)
  const other = points.length > 1 ? points.reduce((a, b) => (km(w, home.cell, b.cell) > km(w, home.cell, a.cell) ? b : a)) : home
  const goesElsewhere = (s: Settlement): boolean => km(w, other.cell, s.cell) < km(w, home.cell, s.cell)
  // A small rising does not empty the villages of a large kingdom.
  const own = Math.max(1, peopleIn(bases)), enemies = sideIds(war, foe(sideOf(war, civ.id) as Side)).reduce((n, id) => n + peopleIn(placesOf(t, id)), 0)
  // Nor does paying back raiders call for more than the young and willing.
  const share = levyShare(w, civ, defending, war) * clamp(0.3 + enemies / own, 0.3, 1) * (war.kind === 'raid' ? 0.5 : 1)
  const have = army?.soldiers.length ?? 0
  const calls: { s: Settlement; rows: number[] }[] = []
  let total = 0
  for (const s of bases) {
    if (km(w, home.cell, s.cell) > reach || goesElsewhere(s)) continue
    // Hungry places keep their people for the harvest; a reinforced army asks only for what it lost.
    const want = share * clamp(0.4 + 0.6 * s.foodSecurity, 0.4, 1) * (army ? clamp01(1 - have / Math.max(1, army.raised ?? have)) : 1)
    const rows = volunteers(t, s, want, s === home && !army ? 10 : 0)
    if (s === home && !army && marchesInPerson(w, civ)) {
      const ruler = p.row(civ.leaderId)
      if (p.settlement[ruler] === s.id && canFight(w, ruler, 58) && !rows.includes(ruler)) rows.push(ruler)
    }
    if (rows.length) { calls.push({ s, rows }); total += rows.length }
  }
  if (have + total < MIN_ARMY) return null
  army ??= w.armies.create((id) => ({
    id, civId: civ.id, warId: war.id, name: `Army of ${home.name}`, commanderId: 0, soldiers: [], cell: home.cell, targetCell: home.cell, path: [], homeId: home.id,
    supplies: 0, morale: clamp01(0.5 + 0.2 * axis(w, civ.cultureId, 'martial') + 0.15 * (civ.government.legitimacy - 0.5) + (defending ? 0.08 : 0) + 0.1 * order - 0.3 * civ.warWeariness),
    training: 0, state: 'mustering', equipment: 0, raised: 0, stateTick: ctx.tick,
  }))
  let arms = (army.equipment ?? 0) * have, skill = army.training * have
  for (const { s, rows } of calls) {
    arms += takeStock(ctx, s, 'weapons', Math.min(rows.length, s.stock[GOOD.weapons]!))
    army.supplies += takeStock(ctx, s, 'food', Math.min(rows.length * CAMPAIGN_RATION * 3, s.stock[GOOD.food]! * 0.2))
    // Barracks turn a levy into drilled troops.
    const drill = (s.buildings[BUILDING.barracks]! > 0 ? 0.2 : 0) + 0.2 * order
    for (const r of rows) {
      army.soldiers.push(p.id[r]!)
      p.army[r] = army.id
      p.flags[r]! |= FLAG.soldier
      skill += Math.min(1, p.skills[r * N_SKILLS + FIGHTING]! / 255 + drill)
    }
  }
  const n = army.soldiers.length
  army.equipment = clamp01(arms / n)
  army.training = clamp01(skill / n)
  army.raised = Math.max(n, army.raised ?? 0)
  appointCommander(w, army, roster(w, army))
  underArms(civ, total)
  return army
}
const marchesInPerson = (w: World, civ: Civ): boolean => {
  const k = civ.government.kind
  if (k === 'democracy' || k === 'republic' || k === 'technocracy' || k === 'federation') return false
  return w.people.row(civ.leaderId) >= 0 && leaderTrait(w, civ, 'aggression') + leaderTrait(w, civ, 'ambition') > 1.15
}
const underArms = (civ: Civ, change: number): void => { civ.soldiers = Math.max(0, civ.soldiers + change) }

/** Sends everyone home and removes the army. Weapons and food left over go back into store. */
export function disband(t: Theatre, army: Army, feeling: 'victory' | 'defeat' | 'war'): void {
  const { ctx, w } = t
  const p = w.people
  const rows = roster(w, army)
  const home = w.settlements.get(army.homeId)
  if (home && living(home) && home.civId === army.civId) {
    const arms = Math.floor((army.equipment ?? 0) * rows.length * 0.8)
    if (arms > 0) addStock(ctx, home, 'weapons', arms)
    if (army.supplies > 1 && km(w, army.cell, home.cell) < adjacentKm(w)) addStock(ctx, home, 'food', army.supplies * 0.8)
  }
  for (const r of rows) {
    release(w, r)
    p.remember(r, feeling, feeling === 'victory' ? 45 : feeling === 'defeat' ? -50 : -30, ctx.tick, w.wars.get(army.warId)?.eventId ?? 0)
    p.fame[r]! += 0.1
    if (feeling === 'victory') p.status[r] = Math.min(1, p.status[r]! + 0.03)
  }
  const civ = aliveCiv(w, army.civId)
  if (civ) underArms(civ, -rows.length)
  army.soldiers.length = 0
  w.armies.remove(army.id)
  liftSiege(t, army)
}
/** Ends a siege at the army's cell unless another army of the same side keeps it up. */
export function liftSiege(t: Theatre, army: Army): void {
  const s = t.places.find((x) => x.besiegedBy === army.warId && x.cell === army.cell)
  if (s && !t.w.armies.find((a) => a.warId === army.warId && a.id !== army.id && a.cell === s.cell && a.state === 'besieging')) s.besiegedBy = 0
}

// ───────── movement
const BIOME_COST = [2, 2, 2, 4, 1.5, 1.6, 1.4, 1.7, 1, 1.1, 1, 2, 1.8, 2.2, 3]
/** Cost of entering a cell in units of one easy cell. `ships`: 0 none, 1 coastal, 2 and more open sea. */
export function marchCost(w: World, ships: number): (from: number, to: number) => number {
  const pl = w.planet
  return (from, to) => {
    const water = pl.water[to]!
    if (water !== WATER_NONE) {
      if (ships < 1 || (water === WATER_OCEAN && ships < 2)) return Infinity
      return pl.water[from] === WATER_NONE ? 3 : 0.8
    }
    const climb = Math.abs(pl.elevation[to]! - pl.elevation[from]!) / 500
    return BIOME_COST[pl.biome[to]!]! + Math.min(3, climb) + (pl.river[to]! > 40 ? 0.4 : 0) + (pl.snow[to]! / 255) * 1.2
  }
}
const shipsOf = (home: Settlement): number => {
  const sea = home.mods[MOD.sea_travel]!
  return sea >= 1 && home.population > 0 ? (hasTech(home, 'sail') || hasTech(home, 'shipbuilding') || hasTech(home, 'steam_engine') ? sea : Math.min(sea, 1)) : 0
}
export const homeOf = (t: Theatre, army: Army): Settlement | undefined => {
  const s = t.w.settlements.get(army.homeId)
  if (s && living(s) && s.civId === army.civId && !s.occupierId) return s
  const other = freePlaces(t, army.civId)
  if (other.length === 0) return undefined
  const next = other.reduce((a, b) => (km(t.w, army.cell, b.cell) < km(t.w, army.cell, a.cell) ? b : a))
  army.homeId = next.id
  return next
}
/** Plots a route. False when there is no way there by land or with the ships at hand. */
export function orderTo(t: Theatre, army: Army, cell: number): boolean {
  if (army.cell === cell) { army.path = []; army.targetCell = cell; return true }
  const home = t.w.settlements.get(army.homeId)
  const route = findPath(t.w.planet.grid, army.cell, cell, marchCost(t.w, home ? shipsOf(home) : 0), 5000)
  if (!route) return false
  army.path = route.path
  army.targetCell = cell
  return true
}

/** Moves an army along its path as far as the season allows. Stops short of an enemy army. */
export function march(t: Theatre, war: War | undefined, army: Army): void {
  const { w } = t
  if (army.path.length === 0) return
  const home = w.settlements.get(army.homeId)
  const travel = clamp(home?.mods[MOD.land_travel] ?? 1, 0.7, 5)
  const cost = marchCost(w, 9)
  let budget = (SEASON_MARCH_KM * travel * (seasonTemp(w, army.cell) < -4 ? 0.5 : 1) * (0.7 + 0.5 * army.morale)) / cellSizeKm(w.planet)
  const side = war ? sideOf(war, army.civId) : -1
  const enemies = war && side >= 0 && army.state !== 'returning' ? armiesOf(w, war).filter((a) => sideIds(war, foe(side as Side)).includes(a.civId)) : []
  let sea = 0, i = 0
  // Always at least one step, so a slow army in hard country still gets there.
  while (i < army.path.length) {
    const next = army.path[i]!
    budget -= cost(army.cell, next)
    if (budget < 0 && i > 0 && w.planet.water[army.cell] === WATER_NONE) break
    army.cell = next
    i++
    if (w.planet.water[next] !== WATER_NONE) sea++
    else if (enemies.some((e) => touching(w, e.cell, next))) break
  }
  army.path.splice(0, i)
  if (sea > 0) crossSea(t, war ?? null, army, sea)
}
export const touching = (w: World, a: number, b: number): boolean => a === b || cellAngle(w.planet.grid, a, b) * w.planet.radiusKm < adjacentKm(w)

function crossSea(t: Theatre, war: War | null, army: Army, cells: number): void {
  const rng = t.ctx.rng(`war:sea:${army.id}`)
  const home = t.w.settlements.get(army.homeId)
  if (!rng.chance(Math.min(0.25, cells * 0.008) / Math.max(1, home?.mods[MOD.sea_travel] ?? 1))) return
  const rows = rng.shuffle(roster(t.w, army))
  const lost = Math.min(rows.length, roundRandom(rng, rows.length * rng.range(0.04, 0.2)))
  for (const r of rows.slice(0, lost)) slay(t, war, r, 'drowning', 'campaign', army.civId, `drowned when a ship of the ${army.name} went down`, war ? [war.eventId] : [])
  army.morale = clamp01(army.morale - 0.1)
}

/** One season of eating, foraging, sickness, cold and straggling. Returns the living rows. */
export function sustain(t: Theatre, war: War | null, army: Army): number[] {
  const { ctx, w } = t
  const p = w.people
  const rows = roster(w, army)
  if (rows.length === 0) return rows
  const home = homeOf(t, army)
  const n = rows.length
  const atHome = !!home && km(w, home.cell, army.cell) < adjacentKm(w) * 0.7
  const temp = seasonTemp(w, army.cell)
  const need = n * (atHome ? 0.1 : CAMPAIGN_RATION)
  if (home) {
    const reach = 350 * clamp(home.mods[MOD.land_travel]!, 1, 5)
    const line = clamp01(1 - km(w, home.cell, army.cell) / reach)
    const short = Math.max(0, need * (atHome ? 3 : 1.5) - army.supplies)
    if (line > 0 && short > 0) army.supplies += takeStock(ctx, home, 'food', Math.min(short * (atHome ? 1 : 0.8 * line), home.stock[GOOD.food]! * 0.12))
  }
  const forage = atHome ? 0 : n * 0.35 * w.planet.vegetation[army.cell]! * (temp < 0 ? 0.3 : 1) * (army.state === 'besieging' ? 0.5 : 1)
  army.supplies += forage - need
  const hungry = army.supplies < 0 ? clamp01(-army.supplies / need) : 0
  army.supplies = clamp(army.supplies, 0, n * 3)
  const cold = atHome ? 0 : clamp01((-temp - 2) / 15) / Math.max(0.6, home?.mods[MOD.warmth] ?? 1)
  army.morale = clamp01(army.morale + (atHome ? 0.05 : -0.02) - 0.13 * hungry - 0.08 * cold)
  army.training = clamp01(army.training + 0.012)
  if (atHome) return rows

  const rng = ctx.rng(`war:camp:${army.id}`)
  if (hungry > 0.05 || cold > 0.05) for (const r of rows) p.health[r] = Math.max(0.12, p.health[r]! - 0.07 * hungry - 0.05 * cold)
  const camp = army.state === 'besieging' ? 0.009 : 0.0025
  const medicine = Math.max(1, home?.mods[MOD.medicine] ?? 1)
  const risk = [0.025 * hungry, 0.02 * cold, camp / medicine]
  const deaths = Math.min(n, rng.poisson(n * (risk[0]! + risk[1]! + risk[2]!) * w.config.rates.mortality))
  for (let i = 0; i < deaths; i++) {
    const r = rng.pick(rows)
    const k = rng.weighted(risk)
    slay(t, war, r, (['starvation', 'exposure', 'illness'] as const)[k]!, 'campaign', army.civId, `${['starved', 'froze', 'died of camp sickness'][k]} on campaign with the ${army.name}`, war ? [war.eventId] : [])
  }
  // Men who see no point in it go home.
  if (army.morale < 0.32) for (const r of rows) if (!p.dead[r] && p.id[r] !== army.commanderId && rng.chance(0.12 * (1 - trait01(w, r, 'persistence')))) {
    release(w, r)
    const civ = aliveCiv(w, army.civId)
    if (civ) underArms(civ, -1)
  }
  const left = roster(w, army)
  if (left.length && !left.some((r) => p.id[r] === army.commanderId)) appointCommander(w, army, left)
  return left
}

/** Rough fighting value of an army as its enemies would judge it. */
export const might = (w: World, army: Army): number =>
  army.soldiers.length * (0.5 + army.morale) * (0.8 + 0.5 * (army.equipment ?? 0)) * (0.7 + army.training) * Math.max(1, w.settlements.get(army.homeId)?.mods[MOD.attack] ?? 1)
/** Rough value of the people and walls that would meet an attack on a place. */
export const localDefence = (s: Settlement): number => s.population * 0.1 * Math.max(1, s.mods[MOD.defense]!) * (1 + 0.6 * Math.min(2, wallsOf(s)))

/** Turns an army homeward. With nowhere left to go it breaks up where it stands. */
export function sendHome(t: Theatre, army: Army): void {
  liftSiege(t, army)
  const home = homeOf(t, army)
  if (!home || !orderTo(t, army, home.cell)) { disband(t, army, 'war'); return }
  setState(t, army, 'returning')
}
/** True when no enemy holds or besieges the fighters' own country any more. */
export const guerrillaSafe = (t: Theatre, army: Army): boolean =>
  t.places.every((s) => !living(s) || s.civId !== army.civId || (s.occupierId === 0 && s.besiegedBy === 0))
