/**
 * Yearly population dynamics of one region.
 *
 * Plants set how many plant eaters a region can feed; the yearly production of prey sets how many
 * hunters it can feed. The herds in turn decide how much of the plants stays standing. Growth is logistic (Beverton-Holt form, so it never overshoots into negative
 * numbers), kills saturate, and rare prey is hard to find. Neighbours exchange animals.
 */
import { BIOMES } from '../../constants.ts'
import { clamp, exp } from '../../core/dmath.ts'
import type { Guild, Region, Species, World } from '../../types.ts'
import {
  AREA, BIOME, BY_CLIMATE, BY_DISEASE, BY_HABITAT, BY_HUNGER, BY_HUNTING, BY_RIVALS, DIRT, FARM, HUNTED, LOSS_SLOTS, STREAM, TEMP, VEG, WOOD, WOOD_REF,
  biomeMask, climateFit, isWaterRegion, survey, type Weather,
} from './regions.ts'

interface GuildTraits {
  /** Species with the same number compete for the same food. */
  rivals: number
  /** The plant or detritus food it lives on, apart from prey. */
  feeds: number
  /** Body mass (kg/km2) that perfect country feeds from plants or detritus, for a species of `ref` kg. */
  basal: number
  ref: number
  /** Share of the diet that is meat, for species that have prey. */
  meat: number
  /** Share of the yearly production of its prey that a hunting guild can live on. */
  share: number
  /** How strongly damaged habitat lowers its numbers. */
  sensitivity: number
  /** Counts toward the stock that hunting pressure is measured against. */
  game?: true
}
/** Kinds of plant or detritus food, see growPlants. NONE stays 0. */
const NONE = 0, GRASS = 1, LEAVES = 2, FRUIT = 3, SEEDS = 4, SAP = 5, LITTER = 6, RIVERBED = 7, BLOOM = 8, PLANT_FOODS = 9
export const GUILDS: Readonly<Record<Guild, GuildTraits>> = {
  grazer: { rivals: 0, feeds: GRASS, basal: 700, ref: 100, meat: 0, share: 0, sensitivity: 1, game: true },
  browser: { rivals: 0, feeds: LEAVES, basal: 480, ref: 100, meat: 0, share: 0, sensitivity: 1, game: true },
  omnivore: { rivals: 1, feeds: FRUIT, basal: 70, ref: 60, meat: 0.35, share: 0.1, sensitivity: 0.9, game: true },
  predator: { rivals: 2, feeds: NONE, basal: 0, ref: 40, meat: 1, share: 0.35, sensitivity: 0.8 },
  apex: { rivals: 2, feeds: NONE, basal: 0, ref: 180, meat: 1, share: 0.3, sensitivity: 1 },
  scavenger: { rivals: 3, feeds: NONE, basal: 0, ref: 10, meat: 1, share: 0.06, sensitivity: 0.6 },
  decomposer: { rivals: 4, feeds: LITTER, basal: 2500, ref: 0.001, meat: 0, share: 0, sensitivity: 0.35 },
  small_mammal: { rivals: 5, feeds: SEEDS, basal: 90, ref: 1, meat: 0, share: 0, sensitivity: 0.45 },
  bird: { rivals: 6, feeds: FRUIT, basal: 14, ref: 1.5, meat: 0.7, share: 0.08, sensitivity: 0.7 },
  fish: { rivals: 7, feeds: RIVERBED, basal: 120, ref: 2, meat: 0.9, share: 0.3, sensitivity: 0.9, game: true },
  sea_mammal: { rivals: 8, feeds: NONE, basal: 0, ref: 150, meat: 1, share: 0.05, sensitivity: 0.9, game: true },
  plankton: { rivals: 9, feeds: BLOOM, basal: 9000, ref: 0.001, meat: 0, share: 0, sensitivity: 0.6 },
  insect: { rivals: 10, feeds: SAP, basal: 1200, ref: 0.001, meat: 0, share: 0, sensitivity: 0.4 },
}
const RIVAL_GROUPS = 11
/** Weight of a rival against a member of the own species. Below 1, so similar species can coexist. */
const RIVALRY = 0.45
/** Share of capacity at which prey is so scarce that hunters find only half of it. */
const REFUGE = 0.12
/** Plant eaters first, then their eaters: a hunter's food is known only after its prey is counted. */
const ORDER: Readonly<Record<Guild, number>> = {
  plankton: 0, insect: 0, decomposer: 0, grazer: 0, browser: 0, small_mammal: 0, fish: 1, bird: 1, omnivore: 1, sea_mammal: 2, predator: 2, apex: 3, scavenger: 4,
}
/** Load of plant eaters (see `grazing`) that ordinary country carries under its hunters and diseases, and the load from which plants cannot keep up. */
const USUAL_LOAD = 0.8, HEAVY_LOAD = 0.85
/** Largest share of the plants in reach that even starving herds take. */
const MOST_GRAZED = 0.4
/** Live kg behind one person-season of food. */
const KG_PER_MEAL = 80
const DEEP = BIOMES.indexOf('ocean'), LAKE = BIOMES.indexOf('lake'), ICE = BIOMES.indexOf('ice')

/**
 * Everything a tick needs about the living species, as flat arrays indexed by position in `species`.
 * Rebuilt every tick, never saved.
 */
export interface Web {
  species: Species[]
  pops: Float32Array[]
  land: Int32Array
  sea: Int32Array
  /** 1 where the region is water. */
  water: Uint8Array
  /** Bit set of habitats per species. */
  mask: Int32Array
  total: Float64Array
  kg: Float64Array
  /** Growth factor per yearly step minus 1, and prey production per kg and year. */
  growth: Float64Array
  turnover: Float64Array
  /** kg eaten per animal and year; meat share; share of prey production; territorial limit per km2; animals per km2 on perfect plant food. */
  need: Float64Array
  meat: Float64Array
  share: Float64Array
  territory: Float64Array
  basal: Float64Array
  sensitivity: Float64Array
  /** Share of a herd that survives any bad year, and the smallest herd that lasts. */
  reserve: Float64Array
  minimum: Float64Array
  rivals: Uint8Array
  /** Index into plantFood's table. */
  feeds: Uint8Array
  flags: Uint8Array
  /** Prey lists: hunter i eats preyOf[from[i]..from[i+1]] with the given ease. */
  from: Int32Array
  preyOf: Int32Array
  ease: Float64Array
  // Scratch for the region being processed.
  present: Int32Array
  n: Float64Array
  load: Float64Array
  food: Float64Array
  risk: Float64Array
  /** How exposed each species is as prey, 0 (too rare to find) .. 1. */
  exposed: Float64Array
  fit: Float64Array
  group: Float64Array
  plants: Float64Array
  counts: Uint16Array
}
/** Bits of Web.flags. */
const GAME = 1, CARRION_EATER = 2

/** Something worth telling, raised by the dynamics and turned into history by the system. */
export type News =
  | { kind: 'arrived'; species: Species; region: number; from: number; animals: number; why: 'crowding' | 'climate' | 'habitat' }
  | { kind: 'gone'; species: Species; region: number }
  /** `share` is its part of all game in the region. */
  | { kind: 'plague'; species: Species; region: number; before: number; after: number; share: number }

/** Smallest herd that lasts: below it, births no longer make up for bad luck. */
export const viable = (massKg: number): number => (massKg >= 100 ? 12 : massKg >= 1 ? 24 : 200)

/** How easily a hunter of mass `m` takes prey of mass `prey`: hard when far larger, hardly worth it when tiny. */
const preyEase = (guild: Guild, m: number, prey: number): number => {
  const ratio = prey / m
  const big = 1 / (1 + (ratio / 5) * (ratio / 5))
  return guild === 'predator' || guild === 'apex' ? big * (ratio / (ratio + 0.05)) : guild === 'scavenger' ? 1 : big
}

/** `water` marks the regions that are sea or lake; the thermometer round already knows them. */
export function buildWeb(w: World, years: number, water: Uint8Array = Uint8Array.from(w.planet.regions, (r) => (isWaterRegion(r) ? 1 : 0))): Web {
  const regions = w.planet.regions
  const species = w.species.filter((s) => s.extinctTick < 0)
    .sort((a, b) => ORDER[a.guild] - ORDER[b.guild] || a.bodyMassKg - b.bodyMassKg || a.id - b.id)
  const count = species.length
  const f = (): Float64Array => new Float64Array(count)
  const land: number[] = [], sea: number[] = [], preyOf: number[] = [], ease: number[] = []
  const at = new Map<number, number>()
  species.forEach((s, i) => {
    at.set(s.id, i)
    ;(s.marine ? sea : land).push(i)
    if (s.pop.length === regions.length) return
    const pop = new Float32Array(regions.length)
    pop.set(s.pop.subarray(0, regions.length))
    s.pop = pop
  })
  const web: Web = {
    species, pops: species.map((s) => s.pop), land: Int32Array.from(land), sea: Int32Array.from(sea), water, mask: new Int32Array(count),
    total: f(), kg: f(), growth: f(), turnover: f(), need: f(), meat: f(), share: f(), territory: f(), basal: f(), sensitivity: f(), reserve: f(), minimum: f(),
    rivals: new Uint8Array(count), feeds: new Uint8Array(count), flags: new Uint8Array(count), from: new Int32Array(count + 1), preyOf: new Int32Array(0), ease: f(),
    present: new Int32Array(count), n: f(), load: f(), food: f(), risk: f(), exposed: f(), fit: f(), group: new Float64Array(RIVAL_GROUPS), plants: new Float64Array(PLANT_FOODS), counts: new Uint16Array(BIOMES.length),
  }
  species.forEach((s, i) => {
    const g = GUILDS[s.guild], m = s.bodyMassKg, pop = s.pop
    let sum = 0
    for (let r = 0; r < pop.length; r++) sum += pop[r]!
    const cold = s.guild === 'fish' || s.guild === 'insect' || s.look.bodyPlan === 'reptile'
    const quarter = Math.sqrt(Math.sqrt(m))
    web.total[i] = sum
    web.kg[i] = m
    web.mask[i] = biomeMask(s)
    web.growth[i] = exp(s.growth * years) - 1
    web.turnover[i] = Math.min(4, s.growth)
    web.need[i] = (45 * m * (cold ? 0.2 : 1)) / quarter
    web.meat[i] = s.prey.length > 0 ? g.meat : 0
    web.share[i] = g.share
    web.territory[i] = g.meat === 1 && !s.marine ? (1.2 * quarter) / m : Infinity
    web.basal[i] = (g.basal * clamp(quarter / Math.sqrt(Math.sqrt(g.ref)), 0.5, 1.7)) / m
    web.sensitivity[i] = g.sensitivity
    web.reserve[i] = m >= 100 ? 0.6 : m >= 1 ? 0.35 : 0.05
    web.minimum[i] = viable(m)
    web.rivals[i] = g.rivals
    web.feeds[i] = g.feeds
    web.flags[i] = (g.game ? GAME : 0) | (s.guild === 'scavenger' ? CARRION_EATER : 0)
    web.from[i] = preyOf.length
    for (const id of s.prey) {
      const j = at.get(id)
      if (j === undefined) continue
      preyOf.push(j)
      ease.push(preyEase(s.guild, m, species[j]!.bodyMassKg))
    }
  })
  web.from[count] = preyOf.length
  web.preyOf = Int32Array.from(preyOf)
  web.ease = Float64Array.from(ease)
  return web
}

/** 0..1+: how much of each kind of plant or detritus food a region grows, from its survey. */
function growPlants(e: Float32Array, out: Float64Array): void {
  const veg = e[VEG]!, wood = e[WOOD]!, warmth = clamp((e[TEMP]! + 12) / 30, 0.1, 1.2)
  out[GRASS] = veg * (1 - 0.7 * wood)
  // In closed forest most leaves hang out of reach.
  out[LEAVES] = 0.3 * veg + 0.7 * wood * (1 - 0.55 * wood)
  out[FRUIT] = 0.5 * veg + 0.5 * wood
  // Fields feed mice and hares too.
  out[SEEDS] = veg * (1 + 0.3 * e[FARM]!)
  out[SAP] = veg * warmth
  out[LITTER] = (0.2 + 0.8 * veg) * warmth
  out[RIVERBED] = e[STREAM]!
  out[BLOOM] = e[BIOME] === DEEP ? 0.35 : e[BIOME] === LAKE ? 0.8 : e[BIOME] === ICE ? 0.3 : 1
}

/** Share of the region that still works as habitat, given farming, pollution, felling and hunting. */
export function habitatTarget(e: Float32Array, huntRate: number): number {
  const felled = clamp((e[WOOD_REF]! - e[WOOD]!) / Math.max(0.15, e[WOOD_REF]!), 0, 1)
  return (1 - 0.75 * e[FARM]!) * (1 - 0.8 * e[DIRT]!) * (1 - 0.55 * felled) * (1 - 0.35 * Math.min(1, huntRate / 0.2))
}

const fitness = (web: Web, i: number, e: Float32Array): number =>
  (web.mask[i]! >> e[BIOME]!) & 1 ? climateFit(e, web.species[i]!.tempMin, web.species[i]!.tempMax) : 0

/**
 * Advances region `r` by `years`. `turn` rotates which neighbour receives migrants and `luck` (0..1)
 * decides on outbreaks among crowded herds. With `news` null nothing is reported or tallied (genesis).
 */
export function stepRegion(w: World, web: Web, r: number, years: number, turn: number, luck: number, news: News[] | null): void {
  const region = w.planet.regions[r]!
  if (region.cells.length === 0 || years <= 0) return
  const e = region.eco!
  survey(w, region, years, turn & 1, web.counts)
  const { pops, present, n, load, food, risk, exposed, fit, group, plants, from, preyOf, ease, kg, growth, turnover, need, meat, rivals } = web
  const list = web.water[r] ? web.sea : web.land
  const area = Math.max(1, e[AREA]!), habitat = region.habitat
  growPlants(e, plants)
  group.fill(0)

  // 1. What the region can feed, and how full it is.
  let kinds = 0, game = 0, grazers = 0, squares = 0
  for (let k = 0; k < list.length; k++) {
    const i = list[k]!, here = pops[i]![r]!
    n[i] = here
    risk[i] = 0
    if (here <= 0) continue
    present[kinds++] = i
    const suits = (fit[i] = fitness(web, i, e))
    const base = web.basal[i]! * plants[web.feeds[i]!]! * area
    if (rivals[i] === GUILDS.grazer.rivals) { const part = here / Math.max(base, 0.5); grazers += part; squares += part * part }
    let fed = base, reach = 0
    if (meat[i]! > 0) {
      let production = 0
      for (let a = from[i]!; a < from[i + 1]!; a++) {
        const j = preyOf[a]!, there = n[j]!
        if (there <= 0) continue
        const mass = ease[a]! * exposed[j]! * there * kg[j]!
        reach += mass
        production += mass * turnover[j]!
      }
      const hunted = (web.share[i]! * production) / need[i]!
      fed = base > 0 ? base * (1 - meat[i]!) + Math.min(hunted, base * 2) : Math.min(hunted, web.territory[i]! * area)
    }
    food[i] = reach
    const room = fed * suits * (1 - (1 - habitat) * web.sensitivity[i]!)
    const x = (load[i] = Math.min(40, here / Math.max(room, 0.5)))
    exposed[i] = x / (x + REFUGE)
    group[rivals[i]!]! += Math.min(2, x)
    if (web.flags[i]! & GAME) game += here * kg[i]!
  }

  // 2. Births, crowding, starvation, and what the hunters eat.
  let sick = -1, crowded = 0
  for (let k = 0; k < kinds; k++) {
    const i = present[k]!, here = n[i]!, x = load[i]!
    const crowd = x + RIVALRY * (group[rivals[i]!]! - Math.min(2, x))
    // Fat reserves carry part of any herd through a bad year.
    n[i] = Math.max((here * (1 + growth[i]!)) / (1 + growth[i]! * crowd), here * web.reserve[i]!)
    // Any crowded herd can be the one that disease finds; the rotation decides which.
    if (x > 0.85 && kg[i]! >= 1 && (turn * 7 + r) % ++crowded === 0) sick = i
    if (meat[i]! <= 0 || food[i]! <= 0 || web.flags[i]! & CARRION_EATER) continue
    const want = here * need[i]! * meat[i]! * years
    const each = want / (food[i]! + want + area)
    for (let a = from[i]!; a < from[i + 1]!; a++) { const j = preyOf[a]!; risk[j]! += each * ease[a]! * exposed[j]! }
  }
  // About one region in thirty sees disease run through a crowded herd each year.
  const outbreak = 0.033 * years * w.config.rates.disease
  if (sick >= 0 && luck < outbreak) {
    const s = web.species[sick]!, before = n[sick]!
    n[sick] = before * (0.3 + (0.5 * luck) / outbreak)
    if (news) {
      tally(s, BY_DISEASE, (before - n[sick]!) / Math.max(1, web.total[sick]!))
      if (web.flags[sick]! & GAME) news.push({ kind: 'plague', species: s, region: r, before, after: n[sick]!, share: (before * kg[sick]!) / Math.max(1, game) })
    }
  }

  // 3. Kills, small-herd bad luck, departures.
  for (let k = 0; k < kinds; k++) {
    const i = present[k]!, before = pops[i]![r]!
    let left = n[i]! / (1 + risk[i]!)
    if (news && left < before) {
      const why = fit[i]! < 0.6 ? BY_CLIMATE : habitat < 0.6 ? BY_HABITAT : meat[i]! > 0.6 && load[i]! > 1 ? BY_HUNGER : BY_RIVALS
      tally(web.species[i]!, why, (before - left) / Math.max(1, web.total[i]!))
    }
    if (left < web.minimum[i]!) {
      left *= 1 - 0.4 * Math.min(1, years)
      if (left < 2) {
        left = 0
        const s = web.species[i]!
        if (news && e[HUNTED]! > 0 && s.losses && s.losses[BY_HUNTING]! > 0.02) news.push({ kind: 'gone', species: s, region: r })
      }
    }
    pops[i]![r] = left
    // Each species moves every other year, twice as far.
    if (left > 0 && ((turn + i) & 1) === 0) disperse(w, web, i, region, left, years * 2, turn >> 1, news)
  }

  // 4. Plants, habitat and soil.
  if (!web.water[r]) region.grazed = grazing(grazers > 0 ? RIVALRY * grazers + ((1 - RIVALRY) * squares) / grazers : 0)
  const target = habitatTarget(e, (e[HUNTED]! * KG_PER_MEAL) / (game + KG_PER_MEAL) / years)
  e[HUNTED] = 0
  region.habitat = clamp(habitat + (target - habitat) * Math.min(1, (target < habitat ? 0.25 : 0.04) * years), 0, 1)
  if (!web.water[r] && ((turn + r) & 3) === 0) feedSoil(w, region, Math.min(1, group[GUILDS.decomposer.rivals]!) * years * 4)
}

/**
 * What herds take from the plants beyond the ordinary. `load` is their number against what the plants can feed: 1 when they are
 * held back by hunger alone, about 0.8 where hunters and disease thin them, several times that after the plants fail.
 */
export const grazing = (load: number): number => Math.min(MOST_GRAZED, 0.03 * (load - USUAL_LOAD) + 0.25 * Math.max(0, load - HEAVY_LOAD))

const tally = (s: Species, why: number, share: number): void => {
  s.losses ??= new Float32Array(LOSS_SLOTS)
  s.losses[why]! += share
}

/** Beetles and worms return litter to the ground: a full community adds about 0.001 of soil a year to green, poor land. */
function feedSoil(w: World, r: Region, work: number): void {
  if (work <= 0) return
  const p = w.planet
  for (const c of r.cells) if (p.water[c] === 0) p.soil[c]! += 0.001 * work * p.vegetation[c]! * (1 - p.soil[c]!)
}

/** Sends a share of a herd to one neighbouring region where its kind is thinner on the ground. */
function disperse(w: World, web: Web, i: number, region: Region, here: number, years: number, turn: number, news: News[] | null): void {
  const s = web.species[i]!, regions = w.planet.regions
  if (region.neighbors.length === 0) return
  const water = web.water[region.index]!
  const suits = (t: number): boolean => web.water[t] === water && regions[t]!.cells.length > 0 && fitness(web, i, regions[t]!.eco!) > 0.1
  let to = region.neighbors[(turn + s.id) % region.neighbors.length]!
  if (!suits(to)) {
    // Strong travellers cross one unsuitable region: a strait, a desert, a mountain range.
    const beyond = regions[to]!.neighbors
    if (s.mobility < 0.7 || beyond.length === 0) return
    to = beyond[(turn * 3 + s.id) % beyond.length]!
    if (to === region.index || !suits(to)) return
  }
  const there = s.pop[to]!
  const density = here / Math.max(1, region.eco![AREA]!), other = there / Math.max(1, regions[to]!.eco![AREA]!)
  const pushed = web.fit[i]! < 0.3
  if (other >= density && !pushed) return
  let leaving = here * s.mobility * years * (pushed ? 0.3 : 0.05 * clamp(web.load[i]!, 0.3, 3) * (1 - other / density))
  if (there <= 0) {
    // Nobody lives there yet, so a founding herd must be large enough to last.
    leaving = Math.max(leaving, Math.min(viable(s.bodyMassKg) * 1.5, here * 0.1))
    if (leaving < viable(s.bodyMassKg)) return
    if (news && s.bodyMassKg >= 3) {
      news.push({ kind: 'arrived', species: s, region: to, from: region.index, animals: leaving, why: web.fit[i]! < 0.6 ? 'climate' : region.habitat < 0.6 ? 'habitat' : 'crowding' })
    }
  }
  leaving = Math.min(leaving, here * 0.5)
  s.pop[region.index] = here - leaving
  s.pop[to] = there + leaving
}

/**
 * Herds and flocks that travel leave regions whose winter is too hard and return when it ends. Each
 * such region is paired with its mildest suitable neighbour; numbers move toward a seasonal balance.
 */
export function seasonalMoves(w: World, web: Web, { now, winter }: Weather): void {
  const regions = w.planet.regions
  for (let k = 0; k < web.land.length; k++) {
    const i = web.land[k]!, s = web.species[i]!, pop = s.pop
    if (s.mobility < 0.7 || (s.guild !== 'grazer' && s.guild !== 'browser' && s.guild !== 'bird') || web.total[i]! <= 0) continue
    const comfort = s.tempMin + 9
    for (let r = 0; r < regions.length; r++) {
      if (web.water[r] || winter[r]! >= comfort) continue
      let to = -1, best = winter[r]! + 1
      for (const t of regions[r]!.neighbors) {
        if (web.water[t] || winter[t]! <= best || !((web.mask[i]! >> regions[t]!.eco![BIOME]!) & 1)) continue
        best = winter[t]!
        to = t
      }
      if (to < 0) continue
      const here = pop[r]!, together = here + pop[to]!, e = regions[r]!.eco!, f = regions[to]!.eco!
      if (together < 2 || fitness(web, i, e) <= 0) continue
      const chill = clamp((comfort - now[r]!) / 9, 0, 1)
      const room = e[AREA]! * (0.05 + e[VEG]!) * regions[r]!.habitat * (1 - 0.8 * s.mobility * chill)
      const otherRoom = f[AREA]! * (0.05 + f[VEG]!) * regions[to]!.habitat
      if (room + otherRoom <= 0) continue
      const move = (together * (room / (room + otherRoom)) - here) * 0.6
      if (move > -1 && move < 1) continue
      pop[r] = here + move
      pop[to] = together - (here + move)
    }
  }
}
