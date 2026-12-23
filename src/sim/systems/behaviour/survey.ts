import { GOALS, N_NEEDS, N_OCCUPATIONS, TECH_INDEX as T, TICKS_PER_YEAR } from '../../constants.ts'
import { bitHas } from '../../core/bitset.ts'
import { clamp, clamp01, exp, smoothstep } from '../../core/dmath.ts'
import { MAX_NEIGHBORS } from '../../core/grid.ts'
import type { Civ, Hazard, Settlement, SimContext, War } from '../../types.ts'
import { gameAt } from '../ecology.ts'
import { ORE_OF } from '../economy/goods.ts'
import { expectedFish, expectedGame } from '../economy/land.ts'
import { knowsDeposit, mapOf } from '../exploration.ts'
import { ACT, AXIS, CRAFT_GOODS, FACTORY_GOODS, FOOD_JOBS, GOOD, IS_FOOD, JOB_ACTION, MINE_GOODS, MOD, NEED, OCC } from './tables.ts'

const NEUTRAL_AXES = new Float32Array(AXIS.austerity + 1).fill(0.5)

/** Facts about the whole world that every settlement needs this tick, plus shared scratch arrays. */
export interface Outlook {
  ctx: SimContext
  /** Workload governor: 0 well below config.maxPopulation, 1 at the limit. */
  density: number
  wars: Map<number, War>
  tension: Map<number, number>
  hazards: Map<number, Hazard>
  /** Open trade routes per settlement. */
  routes: Map<number, number>
  /** What settlements could dig from unexhausted deposits they know of, on their own ground or next to it: goods per settlement. */
  ore: Map<number, number[]>
  /** People away on an expedition or aboard a station, by id, and how they travel. */
  away: Map<number, 'land' | 'sea' | 'air' | 'orbit'>
  /** Scratch of the settlement being surveyed: see Survey for the first two. */
  count: Float64Array
  target: Float64Array
  weights: Float64Array
  /** Children under 2.5 and under 14 per parent row, filled settlement by settlement. */
  infants: Uint8Array
  kids: Uint8Array
  goalScore: Float64Array
  /** Religious affinity of the pairs of faiths that met this season. */
  creeds: Map<number, number>
}

export function lookAround(ctx: SimContext): Outlook {
  const { w } = ctx
  const g = w.planet.grid
  const wars = new Map<number, War>(), tension = new Map<number, number>(), hazards = new Map<number, Hazard>()
  for (const war of w.wars) if (war.endTick < 0) for (const side of [war.attackers, war.defenders]) for (const id of side) if (!wars.has(id)) wars.set(id, war)
  for (const r of w.relations) for (const id of [r.a, r.b]) if (r.tension > (tension.get(id) ?? 0)) tension.set(id, r.tension)
  for (const h of w.hazards) {
    if (h.endTick >= 0 && h.endTick < ctx.tick) continue
    for (const c of h.cells) {
      const id = w.planet.settlementAt[c]
      if (id && (hazards.get(id)?.severity ?? 0) < h.severity) hazards.set(id, h)
    }
  }
  const routes = new Map<number, number>()
  for (const r of w.tradeRoutes) if (r.closedTick < 0) for (const id of [r.from, r.to]) routes.set(id, (routes.get(id) ?? 0) + 1)
  const ore: Outlook['ore'] = new Map()
  for (const d of w.planet.deposits) {
    if (!d.discovered || d.remaining <= 0) continue
    for (let i = -1; i < MAX_NEIGHBORS; i++) {
      const n = i < 0 ? d.cell : g.neighbors[d.cell * MAX_NEIGHBORS + i], id = n < 0 ? 0 : w.planet.settlementAt[n]
      if (!id || ore.get(id)?.includes(ORE_OF[d.kind].good)) continue
      const s = w.settlements.get(id)
      if (!s || !knowsDeposit(w, mapOf(w, s), d.id)) continue
      const goods = ore.get(id)
      if (goods) goods.push(ORE_OF[d.kind].good); else ore.set(id, [ORE_OF[d.kind].good])
    }
  }
  const away: Outlook['away'] = new Map()
  for (const party of w.exploration?.parties ?? []) for (const id of party.members) away.set(id, party.mode)
  for (const x of w.exploration?.space ?? []) for (const id of x.station?.crew ?? []) away.set(id, 'orbit')
  return {
    ctx, wars, tension, hazards, routes, ore, away, density: smoothstep(0.7, 1.05, w.people.count / Math.max(1, w.config.maxPopulation)),
    count: new Float64Array(N_OCCUPATIONS), target: new Float64Array(N_OCCUPATIONS), weights: new Float64Array(N_OCCUPATIONS),
    infants: new Uint8Array(w.people.count), kids: new Uint8Array(w.people.count), goalScore: new Float64Array(GOALS.length), creeds: new Map(),
  }
}

/** What one settlement looks like to the people deciding in it this season. */
export interface Survey {
  s: Settlement
  civ: Civ | undefined
  rows: number[]
  /** The same people parted by `adultAge`, in the same order. */
  adults: number[]
  children: number[]
  axes: Float32Array
  war: War | undefined
  hazard: Hazard | undefined
  /** People per occupation now (kept current while they decide) and the number the settlement can use. */
  count: Float64Array
  target: Float64Array
  /** The same two numbers summed over food work and over everything else. */
  foodCount: number
  foodTarget: number
  otherCount: number
  otherTarget: number
  adultAge: number
  /** Occupation that brings in most food in this very season. */
  foodJob: number
  /** Action farmers and builders turn to when their own work is out of season. */
  offSeason: number
  /** 0..1 plant growth this season. */
  growth: number
  /** Degrees by which this season is colder than an average person here can bear, and hotter. */
  cold: number
  hot: number
  waterNeed: number
  /** 0..1 */
  shortage: number
  danger: number
  crowding: number
  oppression: number
  calm: number
  meanWealth: number
  hasArt: boolean
  hasSchool: boolean
  travelling: boolean
}

/** Degrees by which a hard winter feels colder in homes without any fuel. */
const NO_FIRE = 12

const growthAt = (tempC: number): number => clamp01((tempC - 2) / 14) * clamp01((46 - tempC) / 12)

/** Consumption-weighted price of the goods an occupation makes, 1 when nobody uses them. Goods that ran out cannot be used, so where they are dear each counts as if `missing` units were wanted. */
function demandPrice(s: Settlement, goods: readonly number[], missing = 0): number {
  let used = 0, paid = 0
  for (const g of goods) {
    const weight = s.consumed[g] + (s.price[g] > 1.5 ? missing : 0)
    used += weight
    paid += weight * clamp(s.price[g], 0.25, 4)
  }
  return used > 0 ? paid / used : 1
}

export function survey(q: Outlook, s: Settlement, rows: number[]): Survey {
  const { ctx } = q
  const { w, tick } = ctx
  const p = w.people, pl = w.planet, g = pl.grid
  const civ = s.civId ? w.civs.get(s.civId) : undefined
  const axes = s.folkways ?? w.cultures.get(s.cultureId)?.axes ?? NEUTRAL_AXES
  const count = q.count.fill(0), target = q.target.fill(0)
  const hasSchool = bitHas(s.known, T.schooling)
  const adultAge = hasSchool && s.mods[MOD.literacy] > 0.5 ? 16 : 14

  // People: who works at what, who is ill or hungry, who has small children.
  const { bornTick, occupation, infection, health, needs, army } = p, { kids, infants } = q
  const grownBy = tick - adultAge * TICKS_PER_YEAR, childSince = tick - 14 * TICKS_PER_YEAR, infantSince = tick - 2.5 * TICKS_PER_YEAR
  const adults: number[] = [], children: number[] = []
  let workers = 0, sick = 0, hunger = 0, wealth = 0
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i], born = bornTick[r], job = occupation[r], food = needs[r * N_NEEDS + NEED.food]
    count[job]++
    wealth += p.wealth[r]
    if (infection[r] || health[r] < 0.5) sick++
    if (food < 150) hunger += (150 - food) / 150
    if (born > childSince) {
      const m = p.row(p.mother[r]), f = p.row(p.father[r])
      if (m >= 0) { kids[m]++; if (born > infantSince) infants[m]++ }
      if (f >= 0) kids[f]++
    }
    if (born > grownBy) { children.push(r); continue }
    adults.push(r)
    if (job !== OCC.elder && job !== OCC.ruler && !army[r]) workers++
  }
  const pop = Math.max(1, rows.length)
  hunger /= pop

  // Land within reach: the home cell and its neighbours.
  let veg = 0, soil = 0, wet = 0, land = 0, shore = pl.river[s.cell] > 0.5 ? 1 : 0, coast = false
  for (let i = -1; i < MAX_NEIGHBORS; i++) {
    const c = i < 0 ? s.cell : g.neighbors[s.cell * MAX_NEIGHBORS + i]
    if (c < 0) continue
    if (pl.water[c]) { shore = 1; coast ||= pl.water[c] !== 3; continue }
    land++; veg += pl.vegetation[c]; soil += pl.soil[c]; wet += pl.moisture[c]
  }
  if (land) { veg /= land; soil /= land; wet /= land }
  const tempC = pl.temp[s.cell] / 100, mean = pl.tempMean[s.cell] / 100, swing = pl.tempSwing[s.cell] / 100
  const growth = growthAt(tempC)
  const yearly = (growthAt(mean - swing) + 2 * growthAt(mean) + growthAt(mean + swing)) / 4

  // Food an average worker could bring home per season in each food occupation, falling as more share the same land.
  const yields = target // borrowed until the real targets are written below
  const game = gameAt(w, s.cell, false), fish = shore ? gameAt(w, s.cell, true) : 0
  const forageCap = 40 * veg * s.mods[MOD.forage] + 1
  yields[OCC.forager] = 2 * veg * (0.35 + 0.65 * yearly) * s.mods[MOD.forage] / (1 + count[OCC.forager] / forageCap)
  // The same rule the economy really pays out, so nobody takes up hunting for a catch that is not there.
  yields[OCC.hunter] = bitHas(s.known, T.stone_tools) ? expectedGame(game, count[OCC.hunter]!, s.mods[MOD.hunt]!) : 0
  yields[OCC.fisher] = shore ? expectedFish(fish, count[OCC.fisher]!, s.mods[MOD.fish]!, bitHas(s.known, T.fishing_gear)) : 0
  yields[OCC.farmer] = bitHas(s.known, T.agriculture) ? 2.8 * s.mods[MOD.farm] * soil * clamp01(wet * 1.8) * yearly / (1 + count[OCC.farmer] / (600 * s.mods[MOD.farm])) : 0
  const herd = s.stock[GOOD.livestock]
  yields[OCC.herder] = bitHas(s.known, T.animal_husbandry) ? 1.9 * s.mods[MOD.herd] * (0.3 + 0.7 * veg) * (0.25 + herd / (herd + 5 * count[OCC.herder] + 1)) : 0
  let foodJob: number = OCC.forager, best = -1, squares = 0
  for (const k of FOOD_JOBS) {
    const now = yields[k] * (k === OCC.forager ? 0.25 + 0.75 * growth : k === OCC.farmer ? growth : k === OCC.fisher ? (tempC < -5 ? 0.5 : 1) : 1)
    if (now > best) { best = now; foodJob = k }
    squares += yields[k] * yields[k]
  }

  // Share of workers needed in food work follows the stores: no plan, only correction toward a safety margin.
  const margin = s.foodSecurity
  const foodNow = count[OCC.forager] + count[OCC.hunter] + count[OCC.fisher] + count[OCC.farmer] + count[OCC.herder]
  let otherNow = 0
  for (let k = OCC.forager; k < N_OCCUPATIONS; k++) if (!IS_FOOD[k] && k !== OCC.elder && k !== OCC.ruler) otherNow += count[k]
  const correction = margin < 1.3 ? 1 + 0.4 * (1.3 - margin) + 0.4 * hunger : 1 - 0.1 * Math.min(1, (margin - 1.3) / 1.5)
  // Few people means little division of labour: in a band nearly everyone helps to find food.
  const least = 0.04 + 0.5 * exp(-pop / 150)
  const share = clamp((foodNow / Math.max(1, workers)) * correction + (margin < 1.3 ? 0.02 : 0), least, 0.94)
  const foodTarget = share * workers, otherTarget = workers - foodTarget
  for (const k of FOOD_JOBS) target[k] = squares > 0 ? (foodTarget * yields[k] * yields[k]) / squares : k === OCC.forager ? foodTarget : 0

  const war = civ ? q.wars.get(civ.id) : undefined
  const hazard = q.hazards.get(s.id)
  const danger = clamp01((s.besiegedBy ? 0.6 : 0) + (war ? 0.2 : 0) + (s.occupierId ? 0.2 : 0) + (hazard ? 0.5 * hazard.severity : 0) + 0.25 * s.unrest
    + (civ ? 0.0015 * (q.tension.get(civ.id) ?? 0) : 0) - 0.08 * (clamp(s.mods[MOD.defense], 1, 3) - 1))
  const weights = otherWeights(q, s, civ, axes, { pop, sick: sick / pop, coast, danger, war: !!war })
  let total = 0
  for (let k = 0; k < N_OCCUPATIONS; k++) total += weights[k]
  for (let k = 0; k < N_OCCUPATIONS; k++) if (weights[k] > 0) target[k] = (otherTarget * weights[k]) / total

  let slavery = 0, serfdom = 0, censorship = 0
  if (civ) for (const { law } of civ.laws) { if (law === 'slavery') slavery = 1; else if (law === 'serfdom') serfdom = 1; else if (law === 'censorship') censorship = 1 }
  const oppression = clamp01((s.occupierId ? 0.45 : 0) + (civ ? 0.3 * slavery + 0.2 * serfdom + 0.1 * censorship + 0.8 * Math.max(0, civ.government.taxRate - 0.15)
    + 0.25 * civ.government.corruption + 0.3 * Math.max(0, 0.5 - civ.government.legitimacy) : 0) + 0.25 * Math.max(0, s.inequality - 0.35))
  const comfort = 14 - 22 * (s.mods[MOD.warmth] - 1) - 8 * s.housing
  const building = target[OCC.builder] > count[OCC.builder] || s.housing < 0.7
  return {
    s, civ, rows, adults, children, axes, war, hazard, count, target, foodTarget, foodCount: foodNow, otherTarget, otherCount: otherNow, adultAge, foodJob, growth, danger, oppression,
    offSeason: building ? ACT.build : margin < 1.3 && best > 1 ? JOB_ACTION[foodJob] : ACT.craft,
    cold: Math.max(comfort, -50) - tempC + NO_FIRE * (s.accounts?.cold ?? 0), hot: tempC - 32, waterNeed: 255 * clamp01(s.waterSecurity), shortage: clamp01((1 - margin) / 0.6 + hunger * 0.5),
    crowding: clamp01((0.8 - s.housing) / 0.8) * smoothstep(60, 400, pop), calm: clamp01(s.prosperity), meanWealth: wealth / pop,
    hasArt: bitHas(s.known, T.cave_art) || bitHas(s.known, T.music), hasSchool, travelling: s.mobile && s.destCell >= 0 && s.destCell !== s.cell,
  }
}

/** Relative demand for every occupation outside food work. 0 closes the occupation. */
function otherWeights(q: Outlook, s: Settlement, civ: Civ | undefined, axes: Float32Array, c: { pop: number; sick: number; coast: boolean; danger: number; war: boolean }): Float64Array {
  const t = q.weights.fill(0)
  const ores = q.ore.get(s.id)
  const industry = bitHas(s.known, T.steam_engine) || bitHas(s.known, T.factories) ? clamp01(s.mods[MOD.industry]) : 0
  t[OCC.crafter] = bitHas(s.known, T.stone_tools) ? (0.6 + 0.8 * axes[AXIS.craft_pride]) * demandPrice(s, CRAFT_GOODS) * (1 - 0.6 * industry) : 0
  t[OCC.builder] = 0.3 + (bitHas(s.known, T.shelter) ? 1.6 : 0.4) * (1 - clamp01(s.housing))
  t[OCC.miner] = (bitHas(s.known, T.mining) ? 0.5 : bitHas(s.known, T.stone_tools) ? 0.12 : 0) * (ores ? demandPrice(s, ores, 0.05 * c.pop) : 0.2 * demandPrice(s, MINE_GOODS))
  t[OCC.trader] = (0.04 + 0.07 * Math.min(6, q.routes.get(s.id) ?? 0) + (bitHas(s.known, T.currency) ? 0.25 : 0)) * clamp(s.mods[MOD.trade], 0.5, 3)
  t[OCC.soldier] = (civ ? 0.1 : 0.03) + 0.2 * axes[AXIS.martial] * (civ ? 1 : 0.3) + (c.war ? 0.9 : 0) + 0.5 * c.danger
  t[OCC.healer] = (bitHas(s.known, T.herbal_lore) ? 0.2 : 0.08) + (bitHas(s.known, T.surgery) ? 0.2 : 0) + 1.5 * c.sick
  t[OCC.scholar] = bitHas(s.known, T.writing) ? 0.3 * (0.5 + axes[AXIS.learning]) * clamp(s.mods[MOD.research], 0.5, 3) : bitHas(s.known, T.philosophy) || bitHas(s.known, T.tally_marks) ? 0.06 : 0
  t[OCC.priest] = s.religionId ? 0.03 + 0.16 * axes[AXIS.spirituality] : 0
  t[OCC.engineer] = (bitHas(s.known, T.mechanics) ? 0.15 : 0) + (bitHas(s.known, T.arch) ? 0.08 : 0) + 0.8 * industry
  t[OCC.explorer] = 0.05 + 0.12 * axes[AXIS.openness]
  t[OCC.official] = civ && civ.kind !== 'tribe' ? 0.08 + (bitHas(s.known, T.bureaucracy) ? 0.25 : 0) + (civ.capitalId === s.id ? 0.15 : 0) : 0
  t[OCC.laborer] = (c.pop > 400 ? 0.3 : 0) + 2.5 * industry * demandPrice(s, FACTORY_GOODS)
  t[OCC.artist] = bitHas(s.known, T.cave_art) || bitHas(s.known, T.music) ? 0.04 + 0.2 * s.prosperity * clamp(s.mods[MOD.leisure], 0.5, 3) : 0
  t[OCC.sailor] = c.coast && (bitHas(s.known, T.rafts) || bitHas(s.known, T.sail)) ? 0.12 + (bitHas(s.known, T.shipbuilding) ? 0.3 : 0) : 0
  return t
}
