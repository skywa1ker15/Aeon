/** People meeting wild animals: what can be caught around a cell, what is really killed, and how dangerous it is there. */
import { MODS, WATER_NONE } from '../../constants.ts'
import { clamp } from '../../core/dmath.ts'
import { MAX_NEIGHBORS } from '../../core/grid.ts'
import type { SimContext, Species, World } from '../../types.ts'
import { riverFlow } from '../environment-weather.ts'
import { AREA, HUNTED, KILLED, LOSS_SLOTS, STREAM, VEG, isWaterRegion } from './regions.ts'

/** kg of meat that feed one adult for a season, and the edible share of a carcass. */
const KG_PER_SEASON = 40, DRESSED = 0.5
const FOOD_PER_KG = DRESSED / KG_PER_SEASON
/** Share of the animals within reach that good stone-age hunters can catch in a season: on land, in rivers and lakes, at sea. */
const CATCH_LAND = 0.03, CATCH_FRESH = 0.1, CATCH_SEA = 0.015
const HUNT = MODS.indexOf('hunt'), FISH = MODS.indexOf('fish'), SEA = MODS.indexOf('sea_travel')

/** Big, slow animals are the best return for the effort; small ones are hardly worth chasing. */
const appeal = (s: Species): number => (s.bodyMassKg >= 1000 ? 2 : s.bodyMassKg >= 10 ? 1 : s.bodyMassKg >= 1 ? 0.5 : 0.25)

/** What hunters or fishers at a cell can work: per region, the share of its animals within reach. */
interface Ground { region: number; share: number; fresh: boolean }

/** The cell and its neighbours, grouped by region. Better weapons, nets and boats raise the reach. */
function grounds(w: World, cell: number, marine: boolean): Ground[] {
  const p = w.planet, out: Ground[] = []
  const s = w.settlements.get(p.settlementAt[cell] ?? 0)
  const skill = !s ? 1 : marine ? clamp(Math.sqrt(s.mods[FISH]!), 0.5, 3) : clamp(Math.sqrt(s.mods[HUNT]!), 0.5, 3)
  const boats = s ? 1 + s.mods[SEA]! : 1
  for (let k = -1; k < MAX_NEIGHBORS; k++) {
    const c = k < 0 ? cell : p.grid.neighbors[cell * MAX_NEIGHBORS + k]!
    if (c < 0) continue
    const r = p.region[c]!
    const region = p.regions[r]
    if (!region || region.cells.length === 0) continue
    const land = p.water[c] === WATER_NONE, atSea = isWaterRegion(region)
    const e = region.eco
    let share = 0, fresh = false
    if (!marine) {
      // Game keeps to green cover and away from fields.
      if (land && !atSea) share = (CATCH_LAND * clamp(p.vegetation[c]! / Math.max(0.05, e?.[VEG] ?? p.vegetation[c]!), 0.2, 2) * (1 - 0.8 * p.farmed[c]!)) / region.cells.length
    } else if (atSea) {
      if (!land) share = (CATCH_SEA * boats) / region.cells.length
    } else if (e && e[STREAM]! > 0 && (!land || p.river[c]! >= 1)) {
      fresh = true
      share = (CATCH_FRESH * (land ? Math.min(1, riverFlow(w, c)) : 1)) / Math.max(1, e[STREAM]! * region.cells.length)
    }
    if (share <= 0) continue
    let i = 0
    while (i < out.length && out[i]!.region !== r) i++
    if (i < out.length) out[i]!.share += share * skill
    else out.push({ region: r, share: share * skill, fresh })
  }
  return out
}

const isGame = (s: Species, marine: boolean, fresh: boolean): boolean => {
  if (s.extinctTick >= 0) return false
  if (marine) return s.guild === 'fish' ? s.marine === !fresh : s.guild === 'sea_mammal' && !fresh
  return s.guild === 'grazer' || s.guild === 'browser' || s.guild === 'omnivore' || s.guild === 'small_mammal' || s.guild === 'bird'
}
/** Share of a species in the region that can be caught this season. */
const reachable = (g: Ground, s: Species): number => Math.min(0.5, g.share * appeal(s))

function stock(w: World, ground: Ground[], marine: boolean): number {
  const species = w.species.all()
  let food = 0
  for (let k = 0; k < ground.length; k++) {
    const g = ground[k]!
    for (let i = 0; i < species.length; i++) {
      const s = species[i]!, here = s.pop[g.region] ?? 0
      if (here > 0 && isGame(s, marine, g.fresh)) food += here * reachable(g, s) * s.bodyMassKg * FOOD_PER_KG
    }
  }
  return food
}

/** Edible wild meat (or, when `marine`, fish and sea mammals) that can be caught around a cell this season, in person-seasons of food. */
export function gameAt(w: World, cell: number, marine: boolean): number {
  return stock(w, grounds(w, cell, marine), marine)
}

/** Kills animals worth up to `amount` person-seasons around the cell and returns the food really taken. */
export function harvestGame(ctx: SimContext, cell: number, marine: boolean, amount: number): number {
  const { w } = ctx
  if (!(amount > 0)) return 0
  const ground = grounds(w, cell, marine)
  const there = stock(w, ground, marine)
  if (there <= 0) return 0
  const effort = Math.min(1, amount / there)
  for (const g of ground) {
    let taken = 0
    for (const s of w.species.all()) {
      const here = s.pop[g.region] ?? 0
      if (here <= 0 || !isGame(s, marine, g.fresh)) continue
      const killed = here * reachable(g, s) * effort
      s.pop[g.region] = here - killed
      s.losses ??= new Float32Array(LOSS_SLOTS)
      s.losses[KILLED]! += killed
      taken += killed * s.bodyMassKg * FOOD_PER_KG
    }
    const e = w.planet.regions[g.region]!.eco
    if (e) e[HUNTED]! += taken
  }
  return there * effort
}

/** 0 (safe) .. 1: relative risk from wild animals to people out in the open around a cell this season. */
export function dangerAt(w: World, cell: number): number {
  const p = w.planet, r = p.region[cell]!
  const e = p.regions[r]?.eco
  if (!e || p.water[cell] !== WATER_NONE || e[AREA]! <= 0) return 0
  let threat = 0
  for (const s of w.species.all()) {
    if (s.extinctTick >= 0 || s.marine || s.aggression < 0.35 || s.bodyMassKg < 15) continue
    threat += (s.pop[r] ?? 0) * s.aggression * (s.guild === 'predator' || s.guild === 'apex' ? 2 : 0.5) * Math.min(2, Math.sqrt(s.bodyMassKg / 60))
  }
  // Animals per km2, weighted by temper and size, and easier to stumble on in forest than between fields.
  const density = (threat / e[AREA]!) * (0.7 + 0.6 * p.forest[cell]!) * (1 - 0.7 * p.farmed[cell]!)
  return density / (density + 0.25)
}
