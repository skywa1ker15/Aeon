import { BIOMES, type Biome } from '../../constants.ts'
import { clamp, clamp01, exp, log, pow } from '../../core/dmath.ts'
import { ruggedness } from '../../core/geo.ts'
import type { Planet, World } from '../../types.ts'
import { gameAt, harvestGame } from '../ecology.ts'
import { riverFlow, seasonalRain } from '../environment-weather.ts'
import { G, M, O } from './goods.ts'
import { gain, lose, use } from './stock.ts'
import { handsForHire, isDry, make, type Season, type Turn } from './turn.ts'

/** Wild plant food of a lush cell in a warm season, in person-seasons. */
const PLANT_FOOD = 34
/** What one gatherer, hunter or fisher brings home from untouched country. */
const GATHER_RATE = 3
const HUNT_RATE = 3.2
const FISH_RATE = 3
/** Share of the wild plants that regrows within the season it was picked. Taking more thins the vegetation. */
const RENEWABLE = 0.45
/** Neighbouring cells are a day's walk away. */
const WALK = 0.3
/** Food per season from a whole cell of perfect fields, and the share of a cell one farmer can work. */
const FIELD_YIELD = 710
const FIELD_PER_FARMER = 0.0085
const FARMABLE = 0.85
/** Fertility that long farming without manure or fallow settles at. */
export const POOR_SOIL = 0.3
/** How much better dunged fields stay, and the animals it takes for a whole cell of them. */
const MANURE = 0.18
const HERD_PER_FIELD = 400
/** Animals a cell of open grass can feed, and that one herder can mind. */
const PASTURE = 900
const HERD_PER_HERDER = 30
/** Food in one slaughtered animal. */
export const MEAT = 1.6
/** Wood in a whole cell of dense forest. */
const TIMBER = 30_000
const CUT_RATE = 14

const EDIBLE_SHARE: Record<Biome, number> = {
  ocean: 0, shallow_sea: 0, lake: 0, ice: 0.05, tundra: 0.45, boreal_forest: 0.55, temperate_forest: 1, temperate_rainforest: 0.95,
  grassland: 0.85, shrubland: 0.95, savanna: 1.05, tropical_forest: 0.85, desert: 0.7, wetland: 1.25, alpine: 0.5,
}
const EDIBLE = Float64Array.from(BIOMES, (b) => EDIBLE_SHARE[b])

/** Edible wild plants standing in a cell this season. */
export function wildFood(p: Planet, c: number): number {
  const warmth = clamp(0.35 + p.temp[c] / 2200, 0.2, 1) * (1 - 0.5 * (p.snow[c] / 255))
  return PLANT_FOOD * EDIBLE[p.biome[c]] * p.vegetation[c] * warmth * (1 - p.farmed[c])
}

/** Diminishing returns: the first basket is easy to fill, the last berry is not. */
const effortToTake = (pool: number, reachable: number): number => (pool > 1e-6 ? pool * (1 - exp(-reachable / pool)) : 0)

/**
 * Food that a camp's hunters or fishers can bring home in a season. They work the country within a day or two and have to
 * carry the catch, so more plentiful animals help less and less.
 */
const withinReach = (animals: number): number => Math.min(0.5 * animals, 11 * log(1 + animals / 40))

/** What `hands` hunters or fishers bring home together from `animals` within a season, at `rate` each in untouched country. */
const haul = (animals: number, hands: number, rate: number, room = 1): number => effortToTake(withinReach(animals) * room, hands * rate)
const huntRate = (skill: number): number => HUNT_RATE * Math.sqrt(skill)
const fishRate = (skill: number, gear: boolean): number => FISH_RATE * Math.sqrt(skill) * (gear ? 1 : 0.5)
/**
 * What one more ordinary hunter can count on in a season where `hunters` already work, from the same rule that decides the real
 * catch. `game` is ecology's gameAt, `skill` the settlement's hunt modifier. People choose their work by this.
 */
export const expectedGame = (game: number, hunters: number, skill: number): number => haul(game, 0.85 * (hunters + 1), huntRate(skill)) / (hunters + 1)
/** The same for fishers; `gear` is knowledge of nets and hooks. */
export const expectedFish = (fish: number, fishers: number, skill: number, gear: boolean): number => haul(fish, 0.85 * (fishers + 1), fishRate(skill, gear), Math.max(1, skill)) / (fishers + 1)

/** Game and fish belong to real animal populations, so ecology decides what can be taken. Returns the effort that found nothing to catch. */
export function huntAndFish(t: Turn): number {
  const { s, w, ctx } = t
  let idle = 0
  const go = (hands: number, rate: number, marine: boolean, occupation: number, pool: number): number => {
    const useful = Math.min(hands, (1.1 * pool) / rate)
    idle += hands - useful
    const caught = harvestGame(ctx, s.cell, marine, effortToTake(pool, useful * rate))
    make(t, occupation, G.food, caught)
    return caught
  }
  const hunters = s.labor[O.hunter] * t.tool * t.zeal
  if (hunters > 0) make(t, O.hunter, G.hides, 0.25 * go(hunters, huntRate(s.mods[M.hunt]), false, O.hunter, withinReach(gameAt(w, s.cell, false))))
  const fishers = (s.labor[O.fisher] + 0.3 * s.labor[O.sailor]) * t.tool * t.zeal
  if (fishers > 0) {
    const water = riverFlow(w, s.cell) > 0.5 || t.near.some((c) => !isDry(w, c))
    // Boats and nets open up more water; hooks and spears are slow work.
    if (water) go(fishers, fishRate(s.mods[M.fish], t.know.fishing_gear), true, O.fisher, withinReach(gameAt(w, s.cell, true)) * Math.max(1, s.mods[M.fish]))
    else idle += fishers
  }
  return idle
}

/** Picks wild plants around the settlement. `variety` widens what counts as food. Taking more than regrows thins the land. */
function pick(t: Turn, effort: number, variety: number): number {
  const { w, near, season } = t, p = w.planet, share = season.share
  let pool = 0
  for (let i = 0; i < near.length; i++) {
    const c = near[i]
    share[i] = isDry(w, c) ? Math.max(0, wildFood(p, c) * variety - (season.gathered.get(c) ?? 0)) * (i ? WALK : 1) : 0
    pool += share[i]
  }
  const taken = effortToTake(pool, effort * GATHER_RATE)
  if (taken <= 0) return 0
  for (let i = 0; i < near.length; i++) {
    if (share[i] <= 0) continue
    const c = near[i], cut = (taken * share[i]) / pool, all = wildFood(p, c) * variety, before = season.gathered.get(c) ?? 0
    season.gathered.set(c, before + cut)
    const excess = Math.min(cut, before + cut - RENEWABLE * all) / all
    if (excess > 0) p.vegetation[c] *= 1 - 0.45 * excess
  }
  return make(t, O.forager, G.food, taken)
}
/** Better methods (cooking, leaching, grinding) make more of what grows edible. */
const methods = (t: Turn): number => Math.sqrt(Math.max(1, t.s.mods[M.forage]))

/** Gathers wild plants with the foragers and with hunters who had no more game to follow. */
export function gatherPlants(t: Turn, spare: number): void {
  const effort = t.s.labor[O.forager] * t.tool * t.zeal * t.s.mods[M.forage] + 0.8 * spare
  if (effort > 0) pick(t, effort, methods(t))
}

/** Ration below which people stop being choosy. */
const DESPERATE = 0.65
/** Bark, bitter roots, seaweed, snails and rodents: how much more there is to eat for people who cannot be choosy. */
const FAMINE_FOOD = 1.5
/** Worker-seasons that every person, weak, old or very young, puts into the search when there is nothing else. */
const SEARCH = 0.2
/**
 * When the stores will not see people through the season, everybody goes out to look for something to eat. This does not depend
 * on the strength of the workers, so hunger cannot starve the very labour that would end it.
 */
export function scrounge(t: Turn): void {
  const missing = 1 - t.s.stock[G.food] / (DESPERATE * t.foodNeed)
  if (missing > 0) pick(t, SEARCH * t.people * missing * (t.s.besiegedBy ? 0.2 : 1), FAMINE_FOOD * methods(t))
}

/** Soil water that ditches add beside a river, fading once it carries less than the smallest stream on the map. */
const irrigation = (w: World, c: number): number => (w.planet.river[c] > 0.5 ? 0.35 * Math.min(1, 2 * riverFlow(w, c)) : 0)

/** Rain of the season against its normal from which a crop does well, and at which it withers in the field whatever the deeper soil still holds. */
const RAIN_ENOUGH = 0.85, RAIN_TOO_LITTLE = 0.2
/** 0..1 share of a rain-fed crop lost to a dry growing season. */
const rainMissed = (w: World, c: number): number => clamp01((RAIN_ENOUGH - (w.planet.rain[c] + 20) / (seasonalRain(w, c, w.tick) + 20)) / (RAIN_ENOUGH - RAIN_TOO_LITTLE))

/** 0..1 how well crops do in a cell this season. A river waters irrigated fields through a dry spell. */
function cropGrowth(season: Season, c: number, irrigated: boolean): number {
  const w = season.ctx.w, p = w.planet, temp = p.temp[c] / 100
  const warmth = clamp01((temp - 2) / 14) * clamp01((44 - temp) / 11)
  if (warmth <= 0) return 0
  const wet = p.moisture[c] + (irrigated ? irrigation(w, c) : 0)
  // A running ditch replaces most of the rain that failed.
  const withered = Math.max(1 - (season.parched.get(c) ?? 1), rainMissed(w, c)) * (irrigated ? 1 - 2 * irrigation(w, c) : 1)
  return p.soil[c] * warmth * clamp01((wet - 0.1) / 0.45) * w.rules.photosynthesis * (1 - 0.5 * p.pollution[c]) * (season.spoilt.get(c) ?? 1) * (1 - withered)
}

/** Land one unit of farm labour can work. Only tools and machines stretch it; better methods raise the yield of the land. */
const fieldPerFarmer = (t: Turn): number => {
  const machines = t.industry * Math.min(1, t.s.stock[G.machines] / Math.max(1, 0.4 * t.s.labor[O.farmer]))
  return FIELD_PER_FARMER * t.tool * (1 + 6 * machines)
}

/** `spare` is labour that found no game or fish. */
export function farm(t: Turn, spare: number): void {
  const { s, w, near, season } = t, p = w.planet
  if (!t.know.agriculture) return
  const farmers = t.zeal * (s.labor[O.farmer] + (s.foodSecurity < 1.3 ? 0.4 * handsForHire(t) : 0) + 0.8 * spare)
  if (farmers <= 0) return
  const irrigated = t.know.irrigation
  const wanted = farmers * fieldPerFarmer(t)
  // Each harvest wears the soil toward a poor but stable state.
  const wear = 0.0018 * (t.know.fertilizer ? 0.15 : t.know.crop_rotation ? 0.35 : 1)
  // Dung from the herds keeps old fields in better heart.
  const worn = POOR_SOIL + MANURE * clamp01(s.stock[G.livestock] / (HERD_PER_FIELD * (wanted + 0.02)))
  let hands = wanted, food = 0
  for (let i = 0; i < near.length && hands > 0; i++) {
    const c = near[i], used = season.worked.get(c) ?? 0, free = p.farmed[c] - used
    if (free <= 0) continue
    // Fields a day away cost part of the work in walking.
    const worked = Math.min(free, hands * (i ? 0.75 : 1))
    hands -= worked / (i ? 0.75 : 1)
    season.worked.set(c, used + worked)
    food += worked * FIELD_YIELD * cropGrowth(season, c, irrigated)
    // River silt brings nutrients back.
    if (p.soil[c] > worn) p.soil[c] -= (wear * (p.soil[c] - worn) * worked * (p.river[c] > 20 ? 0.3 : 1)) / p.farmed[c]
  }
  food *= pow(Math.max(0.2, s.mods[M.farm]), 0.62)
  make(t, O.farmer, G.food, food)
  if (t.know.weaving) make(t, O.farmer, G.fiber, Math.min(food * 0.06, Math.max(0, 1.5 * t.goal[G.fiber] - s.stock[G.fiber])))
  if (hands > 0.15 * wanted && ((t.ctx.tick + s.id) & 1) === 0) clearLand(t, hands, farmers, irrigated)
}

/** Where the law protects the woods, fields may only take open ground and households burn less, unless people are hungry. */
const woodsProtected = (t: Turn): boolean => t.s.foodSecurity >= 0.9 && !!t.s.civId && !!t.w.civs.get(t.s.civId)?.laws.some((l) => l.law === 'forest_protection')

/** Holy ground of the faith most people here follow. They leave its woods standing, except in hunger. */
const holyGround = (t: Turn): readonly { cell: number }[] => (t.s.foodSecurity < 0.6 ? [] : t.w.religions.get(t.s.religionId)?.sacredCells ?? [])
const isHoly = (ground: readonly { cell: number }[], c: number): boolean => ground.some((x) => x.cell === c)

/** Twice a year idle farmers break new ground, best and nearest first; forest is felled for it. */
function clearLand(t: Turn, missing: number, farmers: number, irrigated: boolean): void {
  const { w, s, near, season } = t, p = w.planet
  let best = -1, most = 0.04, room = 0
  const spared = woodsProtected(t), holy = holyGround(t)
  for (let i = 0; i < near.length; i++) {
    const c = near[i]
    if (!isDry(w, c) || p.farmed[c] >= FARMABLE) continue
    const space = Math.min(FARMABLE * (1 - ruggedness(p, c) * 0.8), spared || isHoly(holy, c) ? 1 - p.forest[c] : 1) - p.farmed[c]
    if (space <= 0.002) continue
    const wet = p.moisture[c] + (irrigated ? irrigation(w, c) : 0)
    // Judged by the normal warm season, not by today's weather.
    const warmest = (p.tempMean[c] + Math.abs(p.tempSwing[c])) / 100
    const score = p.soil[c] * clamp01((wet - 0.1) / 0.45) * clamp01((warmest - 4) / 12) * (1 - 0.4 * p.forest[c]) * (i ? 0.7 : 1) * (season.spoilt.get(c) ?? 1)
    if (score > most) { most = score; best = c; room = space }
  }
  if (best < 0) return
  const cleared = Math.min(missing, room, farmers * 0.003 * (1 + 4 * t.industry))
  p.farmed[best] += cleared
  const forest = Math.min(p.forest[best], Math.max(0, 1 - p.farmed[best]))
  // Most felled timber is burnt where it falls.
  gain(w, s, G.wood, Math.min((p.forest[best] - forest) * TIMBER * 0.15, 0.5 * t.people))
  p.forest[best] = forest
}

/** Fields nobody tends go back to grass. One sixteenth of the planet each season. */
export function revertFields(w: World): void {
  const { farmed } = w.planet
  for (let c = w.tick & 15; c < farmed.length; c += 16) if (farmed[c] > 0) farmed[c] = farmed[c] < 0.0005 ? 0 : farmed[c] * 0.84
}

export function herd(t: Turn): void {
  const { s, w, near, season, ctx } = t, p = w.planet
  const herders = s.labor[O.herder]
  let animals = s.stock[G.livestock]
  if (animals <= 0 && (herders <= 0 || !t.know.animal_husbandry)) return
  let grass = 0
  for (let i = 0; i < near.length; i++) {
    const c = near[i]
    if (isDry(w, c)) grass += (i ? 0.6 : 1) * p.vegetation[c] * (1 - 0.8 * p.forest[c]) * (1 - p.farmed[c]) * (season.spoilt.get(c) ?? 1) * (season.parched.get(c) ?? 1)
  }
  // Farmers also keep animals on stubble and fodder.
  const pasture = grass * PASTURE + 0.6 * s.labor[O.farmer] * s.mods[M.herd] + 1
  const minded = herders * HERD_PER_HERDER * s.mods[M.herd] * t.tool + 0.15 * t.people
  if (herders > 0 && animals < 0.3 * minded) {
    // Young wild animals are caught and raised: they come out of the herds that roam nearby.
    animals += gain(w, s, G.livestock, harvestGame(ctx, s.cell, false, Math.min(1.5 * herders * MEAT, 0.2 * gameAt(w, s.cell, false))) / MEAT)
  }
  if (animals <= 0) return
  const pressure = animals / pasture
  if (pressure > 1) animals -= lose(w, s, G.livestock, animals * Math.min(0.3, 0.25 * (pressure - 1)))
  if (animals > minded * 1.2) animals -= lose(w, s, G.livestock, (animals - minded * 1.2) * 0.3)
  const kept = Math.min(animals, minded)
  const born = gain(w, s, G.livestock, 0.06 * kept * clamp01(1.15 - pressure))
  // Herds are kept at the size people can mind and feed; the rest is slaughtered.
  const culled = use(w, s, G.livestock, Math.max(0, Math.min(born * 1.5, animals + born - Math.min(minded, 0.75 * pasture))))
  make(t, O.herder, G.food, 0.03 * kept * s.mods[M.herd] * clamp01(1.4 - 0.6 * pressure) + culled * MEAT)
  make(t, O.herder, G.hides, culled * 0.6)
  if (t.know.weaving) make(t, O.herder, G.fiber, 0.012 * kept)
  if (pressure > 0.8) for (const c of near) if (isDry(w, c)) p.vegetation[c] *= 1 - 0.05 * Math.min(1, pressure - 0.8)
}

/**
 * Firewood, plant fibre and field stones are household chores on top of everyone's main work; labourers do it full time.
 * Returns the hands left over for digging.
 */
export function chores(t: Turn): number {
  const { s, w, near } = t, p = w.planet, share = t.season.share
  let hands = 0.12 * t.effort + 0.5 * handsForHire(t)
  let trees = 0, scrub = 0
  const holy = holyGround(t)
  for (let i = 0; i < near.length; i++) {
    const c = near[i], ease = i ? 0.5 : 1
    share[i] = isDry(w, c) && !isHoly(holy, c) ? p.forest[c] * ease : 0
    trees += share[i]
    if (isDry(w, c)) scrub += p.vegetation[c] * ease
  }
  const standing = trees + 0.08 * scrub
  const rate = CUT_RATE * t.tool * (standing / (standing + 0.2))
  const cut = (woodsProtected(t) ? 0.6 : 1) * Math.min(Math.max(0, t.goal[G.wood] - s.stock[G.wood]), 0.7 * hands * rate, standing * TIMBER * 0.04)
  if (cut > 0) {
    make(t, O.none, G.wood, cut)
    hands -= cut / rate
    const felled = (cut * trees) / standing / TIMBER
    if (trees > 0) for (let i = 0; i < near.length; i++) if (share[i] > 0) p.forest[near[i]] = Math.max(0, p.forest[near[i]] - (felled * share[i]) / trees)
  }
  const fiber = Math.min(Math.max(0, t.goal[G.fiber] - s.stock[G.fiber]), 0.4 * hands * 6 * clamp01(scrub / 2))
  if (fiber > 0) { make(t, O.none, G.fiber, fiber); hands -= fiber / 6 }
  return Math.max(0, hands)
}
