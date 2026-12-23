/** What a government does with money it does not need for wages: food for hungry places, hands for public building, better pay, grants to its towns, gifts to its favourites. */
import { FLAG, GOODS, MODS, OCCUPATIONS } from '../../constants.ts'
import { clamp } from '../../core/dmath.ts'
import { distanceKm } from '../../core/geo.ts'
import type { Settlement, SimContext } from '../../types.ts'
import { addStock, takeStock, worthOf } from '../economy.ts'
import { workLeft } from '../settlements-buildings.ts'
import { FORMS } from './forms.ts'
import type { Character } from './leaders.ts'
import { hasLaw } from './polity.ts'
import type { Polity } from './polity.ts'
import { reserveOf, WAGE } from './rule.ts'

const FOOD = GOODS.indexOf('food'), BUILD = MODS.indexOf('build'), LAND_TRAVEL = MODS.indexOf('land_travel')
const LABORER = OCCUPATIONS.indexOf('laborer'), SOLDIER = OCCUPATIONS.indexOf('soldier'), OFFICIAL = OCCUPATIONS.indexOf('official')
/** Food one resident eats in a season on average, children included. */
const RATION = 0.86
/** Seasons of food a place keeps for itself before the government may buy there. */
const KEPT = 1.5
/** Kilometres over which porters bring grain in a season on foot. */
const HAUL_KM = 260

/** Every season: hungry places are sent food bought in the best stocked places of the same state, as far as treasury and porters reach. */
export function relieveHunger(ctx: SimContext): void {
  const { w } = ctx
  const places = ctx.settlements()
  const hungry = places.filter((s) => s.civId > 0 && !s.occupierId && !s.besiegedBy && s.population > 0 && (s.hungerSeasons > 0 || s.foodSecurity < 0.8))
  if (hungry.length === 0) return
  hungry.sort((a, b) => a.foodSecurity - b.foodSecurity || a.id - b.id)
  for (const s of hungry) {
    const civ = w.civs.get(s.civId)
    if (!civ || civ.endedTick >= 0 || civ.government.kind === 'anarchy' || civ.treasury < 5) continue
    let budget = 0.3 * civ.treasury, short = RATION * s.population - s.stock[FOOD]!
    const spare = (x: Settlement): number => x.stock[FOOD]! - KEPT * RATION * x.population
    const range = (x: Settlement): number => HAUL_KM * clamp(x.mods[LAND_TRAVEL]!, 1, 5)
    const sellers = places.filter((x) => x.civId === civ.id && x !== s && !x.occupierId && !x.besiegedBy && spare(x) > 1)
      .map((x) => ({ x, km: distanceKm(w.planet, x.cell, s.cell) })).filter((o) => o.km < range(o.x)).sort((a, b) => a.km - b.km || a.x.id - b.x.id)
    const from: string[] = []
    let sent = 0
    for (const { x, km } of sellers) {
      if (short < 1 || budget < 1) break
      const far = km / range(x), price = clamp(worthOf(x, 'food'), 0.5, 3) * (1 + 0.5 * far)
      // Porters and animals eat on the way, so more is bought than arrives.
      const bought = takeStock(ctx, x, 'food', Math.min(short / (1 - 0.25 * far), 0.5 * spare(x), budget / price))
      const arrived = bought * (1 - 0.25 * far), cost = bought * price
      addStock(ctx, s, 'food', arrived)
      // Growers and carriers are paid through the chest of the place that sold.
      x.treasury += cost
      civ.treasury -= cost
      budget -= cost
      short -= arrived
      sent += arrived
      from.push(x.name)
    }
    if (sent >= 1 && s.accounts?.famineId) ctx.consequence(s.accounts.famineId, `${civ.name} paid for food from ${from.slice(0, 2).join(' and ')} to be brought to ${s.name}`)
  }
}

/** Yearly: part of what lies idle goes out again as wages for public building, better pay, gifts at court and grants. Returns the amount spent. */
export function spendSurplus(ctx: SimContext, p: Polity, ruler: Character): number {
  const { civ } = p
  const idle = civ.treasury - reserveOf(p)
  if (idle < 1 || civ.government.kind === 'anarchy') return 0
  const people = ctx.w.people
  const fund = 0.3 * idle
  let left = fund

  // Labourers without steady work, and soldiers in peacetime, are hired for the walls, wells and halls already begun.
  const sites = new Map<number, number[]>()
  for (const s of p.members) if (workLeft(s) > 0 && !s.occupierId && !s.besiegedBy) sites.set(s.id, [])
  const staff: number[] = [], court: number[] = []
  for (const r of p.adults) {
    const o = people.occupation[r]!
    if (o === SOLDIER || o === OFFICIAL) staff.push(r)
    if (people.id[r] === civ.leaderId || people.flags[r]! & FLAG.noble || people.status[r]! > 0.8) court.push(r)
    if (o === LABORER || (o === SOLDIER && p.war === 0 && !people.army[r])) sites.get(people.settlement[r]!)?.push(r)
  }
  const perSeason = WAGE / 2
  for (const s of p.members) {
    const hands = sites.get(s.id)
    if (!hands?.length || !s.works || left < perSeason) continue
    const skill = clamp(s.mods[BUILD]!, 0.5, 8)
    // Half of their time for three seasons; the harvest comes first.
    const work = Math.min(hands.length * 1.5, workLeft(s) / skill, (0.6 * fund) / perSeason, left / perSeason)
    s.works.labor += work * skill
    for (const r of hands) people.wealth[r]! += (work * perSeason) / hands.length
    left -= work * perSeason
  }
  if (staff.length > 0) {
    const raise = Math.min(WAGE, (0.4 * left) / staff.length)
    for (const r of staff) people.wealth[r]! += raise
    left -= raise * staff.length
  }
  // Where one person decides, most of the rest stays at court. Elsewhere it goes to the towns, whose chests pay for their buying, their upkeep and their feasts.
  const kept = court.length ? left * clamp(FORMS[civ.government.kind].authority + 0.4 * (0.5 - ruler.empathy) - (hasLaw(civ, 'welfare') ? 0.2 : 0), 0, 0.95) : 0
  for (const r of court) people.wealth[r]! += kept / court.length
  left -= kept
  for (const s of p.members) if (!s.occupierId) { const share = (left * s.population) / p.population; s.treasury += share; civ.treasury -= share }
  civ.treasury -= fund - left
  return fund
}
