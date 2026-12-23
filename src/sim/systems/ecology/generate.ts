/** Creates species: the starting fauna of a world, and single newcomers later on. */
import { BIOMES, type Biome } from '../../constants.ts'
import { clamp, pow } from '../../core/dmath.ts'
import type { Rng } from '../../core/rng.ts'
import type { Guild, Region, Species, World } from '../../types.ts'
import { AREA, BIOME, SWING, TEMP, climateFit, ensureSurveys, isWaterRegion, landmasses, rangeOf } from './regions.ts'
import { GUILDS, buildWeb, stepRegion, viable } from './dynamics.ts'
import { COATS, DIET, HABITAT_COATS, PATTERNS, PLACES, TEMPLATES, type Template } from './templates.ts'

/** How many species of each guild a world starts with. Producers' first eaters come before their hunters. */
const QUOTAS: readonly (readonly [Guild, number, number])[] = [
  ['grazer', 3, 5], ['browser', 3, 4], ['small_mammal', 2, 4], ['insect', 2, 3], ['decomposer', 1, 2], ['plankton', 1, 2], ['bird', 2, 4],
  ['fish', 4, 6], ['omnivore', 2, 3], ['predator', 2, 4], ['apex', 1, 2], ['scavenger', 1, 2], ['sea_mammal', 1, 3],
]
const MIN_SPECIES = 26, MAX_START = 40
/** Years the fauna lives together before history begins, so that the world starts near balance: first in quick motion, then at its own pace. */
const QUICK_YEARS = 40, SETTLING_YEARS = 80
/** Guilds that share a role: every sizeable habitat should have someone in each. */
const ROLES: readonly (readonly Guild[])[] = [['grazer', 'browser'], ['predator', 'apex'], ['small_mammal'], ['bird'], ['insect'], ['decomposer']]
const SEA_ROLES: readonly (readonly Guild[])[] = [['plankton'], ['fish']]
const roleOf = (guild: Guild): readonly Guild[] => ROLES.find((r) => r.includes(guild)) ?? [guild]

/** What a starting species was made from and where it was let loose, by species id. Only needed during genesis. */
interface Starter { template: Template; homes: number[] }
type Made = Map<number, Starter>

/** Creates the starting food web and region populations. */
export function seedWildlife(w: World, rng: Rng): void {
  const regions = w.planet.regions
  if (regions.length === 0) return
  ensureSurveys(w)
  const group = landmasses(w)
  const quota = QUOTAS.map(([guild, lo, hi]) => ({ guild, n: rng.int(lo, hi) }))
  for (let sum = quota.reduce((a, q) => a + q.n, 0); sum > MAX_START; sum--) rng.pick(quota.filter((q) => q.n > 2)).n--
  const made = new Map<number, Starter>()
  for (const q of quota) for (let k = 0; k < q.n; k++) addStarter(w, rng, q.guild, made, group, k === 0)
  coverHabitats(w, rng, made, group)
  linkAll(w, made)
  settle(w, rng, made)
  // A harsh world can lose species while it settles; hardy ones take their place.
  for (let round = 0; round < 4 && w.species.size < MIN_SPECIES; round++) {
    for (let k = w.species.size; k < MIN_SPECIES + 1; k++) addStarter(w, rng, rng.pick(['insect', 'small_mammal', 'bird', 'fish', 'grazer', 'browser', 'decomposer'] as const), made, group, true)
    linkAll(w, made)
    settle(w, rng, made)
  }
}

/** Area of each habitat, km2, on land or in water. */
function habitatAreas(w: World, water: boolean): Float64Array {
  const area = new Float64Array(BIOMES.length)
  for (const r of w.planet.regions) if (isWaterRegion(r) === water) area[r.eco![BIOME]!]! += r.eco![AREA]!
  return area
}

/**
 * Picks a body plan that suits this planet, favouring habitats its role does not cover yet, and
 * spreads it out. With `biome` only plans that live there are considered.
 */
function addStarter(w: World, rng: Rng, guild: Guild, made: Made, group: Int32Array, everywhere: boolean, biome?: Biome): void {
  const regions = w.planet.regions, role = roleOf(guild)
  const covered = new Set(w.species.filter((s) => role.includes(s.guild)).flatMap((s) => s.biomes))
  const tamed = w.species.filter((s) => s.domesticable && s.guild !== 'predator').length
  const area = habitatAreas(w, false), waterArea = habitatAreas(w, true)
  // A sea needs fish that live on plankton before it can feed fish that live on fish.
  const seaFed = w.species.find((s) => s.guild === 'fish' && made.get(s.id)?.template.eats?.includes('plankton') === true) !== undefined
  const options = TEMPLATES.filter((t) => t.guild === guild && (!biome || t.biomes.includes(biome)) && (seaFed || !t.sea || guild !== 'fish' || t.eats?.includes('plankton')))
  const weights = options.map((t) => {
    let sum = 0
    for (const b of t.biomes) sum += (t.sea ? waterArea : area)[BIOMES.indexOf(b)]! * (covered.has(b) ? 0.1 : 1)
    const seen = w.species.filter((s) => made.get(s.id)?.template === t).length
    return (sum * (t.tame && (tamed < 3 || guild === 'predator') ? 3 : 1)) / (1 + 30 * seen)
  })
  const at = rng.weighted(weights)
  if (at < 0) return
  const t = options[at]!
  const s = build(w, rng, t, {})
  // The first of a guild lives on every landmass; later ones evolved on some of them.
  const range = rangeOf(w, s)
  const origin = group[rng.pick(range)]!
  const settled = new Map<number, boolean>()
  for (const r of range) if (!settled.has(group[r]!)) settled.set(group[r]!, everywhere || group[r] === origin || rng.chance(0.5))
  const homes = range.filter((r) => settled.get(group[r]!))
  made.set(s.id, { template: t, homes })
  for (const r of homes) populate(w, s, regions[r]!)
}

/** A plausible first number; the settling years do the rest. */
function populate(w: World, s: Species, r: Region): void {
  const g = GUILDS[s.guild], e = r.eco!
  const perKm2 = g.basal > 0 ? (g.basal * 0.2) / s.bodyMassKg : (0.3 * pow(s.bodyMassKg, 0.25)) / s.bodyMassKg
  const suits = climateFit(e, s.tempMin, s.tempMax)
  if (suits < 0.2) return
  const n = perKm2 * e[AREA]! * suits * (s.guild === 'fish' && !s.marine ? 0.3 : 1)
  s.pop[r.index] = Math.max(s.pop[r.index]!, n, 2 * viable(s.bodyMassKg))
}

/** Adds a species for every role that a sizeable habitat still lacks, then lets suitable plant eaters into landmasses without any. */
function coverHabitats(w: World, rng: Rng, made: Made, group: Int32Array): void {
  for (const water of [false, true]) {
    const area = habitatAreas(w, water)
    const all = area.reduce((a, b) => a + b, 0)
    for (let b = 0; b < area.length; b++) {
      const biome = BIOMES[b]!
      if (area[b]! <= 0.02 * all || (biome === 'ice' && !water)) continue
      for (const role of water ? SEA_ROLES : ROLES) {
        if (w.species.size >= MAX_START || w.species.find((s) => s.marine === water && role.includes(s.guild) && s.biomes.includes(biome))) continue
        const fitting = role.filter((g) => TEMPLATES.some((t) => t.guild === g && t.biomes.includes(biome) && (t.sea === true) === water))
        if (fitting.length > 0) addStarter(w, rng, rng.pick(fitting), made, group, true, biome)
      }
    }
  }
  const herbivores = w.species.filter((s) => s.guild === 'grazer' || s.guild === 'browser')
  for (const r of w.planet.regions) {
    if (isWaterRegion(r) || herbivores.some((s) => s.pop[r.index]! > 0)) continue
    const biome = BIOMES[r.eco![BIOME]!]!
    const s = herbivores.find((x) => x.biomes.includes(biome) && climateFit(r.eco!, x.tempMin, x.tempMax) > 0.3)
    if (!s) continue
    const newcomers = rangeOf(w, s).filter((k) => group[k] === group[r.index])
    made.get(s.id)?.homes.push(...newcomers)
    for (const k of newcomers) populate(w, s, w.planet.regions[k]!)
  }
}

/** Lets populations find their balance, then drops species this planet could not hold. */
function settle(w: World, rng: Rng, made: Made): void {
  const web = buildWeb(w, 1), pace = web.growth.slice()
  for (let y = 0; y < SETTLING_YEARS; y++) {
    // Slow breeders would need centuries to fill the land from a rough first guess.
    if (y === 0) for (let i = 0; i < pace.length; i++) web.growth[i] = Math.max(0.35, pace[i]!)
    if (y === QUICK_YEARS) web.growth.set(pace)
    // Hunters let loose before their prey had multiplied get a second and third chance.
    if (y === 8 || y === 20) for (const s of w.species) for (const r of made.get(s.id)?.homes ?? []) populate(w, s, w.planet.regions[r]!)
    for (let r = 0; r < w.planet.regions.length; r++) stepRegion(w, web, r, 1, y, rng.next(), null)
  }
  for (const s of [...w.species.all()]) {
    if (s.pop.reduce((a, b) => a + b, 0) >= 10 * viable(s.bodyMassKg)) continue
    w.species.remove(s.id)
    for (const x of w.species) x.prey = x.prey.filter((id) => id !== s.id)
  }
}

const linkAll = (w: World, made: Made): void => {
  for (const s of w.species) if (s.prey.length === 0) s.prey = findPrey(w, s, made.get(s.id)?.template.eats ?? DIET[s.guild]?.eats ?? [])
}

/** Living species of the right guilds, size, medium and habitat for `s` to eat, in id order. */
function findPrey(w: World, s: Species, eats: readonly Guild[]): number[] {
  if (eats.length === 0) return []
  const [lo, hi] = eats.includes('plankton') ? [0, Infinity] : DIET[s.guild]?.ratio ?? [0, 1]
  const near = w.species.filter((x) => x !== s && x.extinctTick < 0 && x.marine === s.marine && eats.includes(x.guild) && x.biomes.some((b) => s.biomes.includes(b)))
  const fits = near.filter((x) => x.bodyMassKg >= lo * s.bodyMassKg && x.bodyMassKg <= hi * s.bodyMassKg)
  if (fits.length > 0 || near.length === 0) return fits.map((x) => x.id)
  // Nothing of the right size: it makes do with the closest there is.
  return [near.reduce((a, b) => (Math.abs(b.bodyMassKg - s.bodyMassKg) < Math.abs(a.bodyMassKg - s.bodyMassKg) ? b : a)).id]
}

/** Yearly growth at low density falls with body mass (about 0.25 at 100 kg, 0.06 at 4 t). */
const growthOf = (guild: Guild, kg: number): number =>
  clamp(1.6 * pow(kg, -0.4) * (guild === 'bird' || guild === 'scavenger' ? 0.6 : guild === 'fish' ? 0.7 : 1), 0.025, 4)
const sizeOf = (kg: number): number => clamp(pow(kg / 90, 1 / 3), 0.04, 8)

interface Overrides { region?: Region; name?: string | undefined }

/** Rolls one species from a template. Its temperature limits come from the regions it is made for. */
function build(w: World, rng: Rng, t: Template, o: Overrides): Species {
  const regions = w.planet.regions
  const biomes: Biome[] = [...t.biomes]
  if (o.region) { const b = BIOMES[o.region.eco![BIOME]!]!; if (!biomes.includes(b)) biomes.unshift(b) }
  const range = o.region ? [o.region.index] : rangeOf(w, { marine: t.sea === true, biomes })
  const winters = range.map((r) => regions[r]!.eco![TEMP]! - regions[r]!.eco![SWING]!).sort((a, b) => a - b)
  const summers = range.map((r) => regions[r]!.eco![TEMP]! + regions[r]!.eco![SWING]!).sort((a, b) => a - b)
  const spare = o.region ? 8 : 0
  const roll = rng.next()
  const kg = round(t.mass[0] * pow(t.mass[1] / t.mass[0], roll))
  const horns = clamp((t.horns ?? 0) * rng.range(0.7, 1.15), 0, 1), tail = clamp((t.tail ?? 0) * rng.range(0.7, 1.2), 0, 1), mane = clamp((t.mane ?? 0) * rng.range(0.6, 1.2), 0, 1)
  const coat = nameAndCoat(w, rng, rng.pick(t.nouns), biomes, { great: roll > 0.8, dwarf: roll < 0.15, horns: horns > 0.6, tail, mane: mane > 0.55 })
  return w.species.create((id) => ({
    id, name: o.name ?? coat.name, guild: t.guild, parentId: 0, originTick: w.tick, extinctTick: -1, marine: t.sea === true, bodyMassKg: kg, prey: [], biomes,
    tempMin: tenth(winters[Math.floor(winters.length * 0.08)] ?? -10) - spare - tenth(rng.range(1, 4)),
    tempMax: tenth(summers[Math.floor(summers.length * 0.92)] ?? 30) + spare + tenth(rng.range(1, 4)),
    growth: growthOf(t.guild, kg) * rng.range(0.85, 1.15), mobility: clamp(t.mobility + rng.range(-0.08, 0.08), 0.05, 1), aggression: clamp(t.aggression * rng.range(0.8, 1.2), 0, 1),
    domesticable: t.tame === true, domesticatedTick: -1, pop: new Float32Array(regions.length),
    look: { bodyPlan: t.plan, size: sizeOf(kg), color: coat.color, accent: coat.accent, horns, tail, mane },
  }))
}
const tenth = (x: number): number => Math.round(x * 10) / 10
const round = (x: number): number => { let unit = 1e-6; while (x / unit >= 1000) unit *= 10; return Number((Math.round(x / unit) * unit).toPrecision(6)) }

/** A coat colour and a two-word name that is true of the animal: its colour, pattern, build or country. */
function nameAndCoat(w: World, rng: Rng, noun: string, biomes: readonly Biome[], build: { great: boolean; dwarf: boolean; horns: boolean; tail: number; mane: boolean }): { name: string; color: number; accent: number } {
  const taken = new Set(w.species.all().map((s) => s.name))
  const plain = rng.pick(HABITAT_COATS[biomes[0]!])
  for (let tries = 0; ; tries++) {
    const roll = rng.next()
    let word: string, color = plain, accent = shade(plain, 1.35)
    if (roll < 0.38) { const c = rng.pick(COATS); word = c[0]; color = c[1]; accent = c[2] }
    else if (roll < 0.56) { word = rng.pick(PATTERNS); accent = shade(plain, rng.chance(0.6) ? 0.4 : 1.8) }
    else if (roll < 0.72) {
      const traits = [build.great && 'Great', build.dwarf && 'Dwarf', build.horns && 'Long-horned', build.mane && 'Maned', build.tail > 0.75 && 'Long-tailed'].filter((x) => x !== false)
      if (traits.length === 0) continue
      word = rng.pick(traits)
    } else word = rng.pick(PLACES[rng.pick(biomes)])
    // After many clashes a second word settles it.
    const name = tries < 30 ? `${word} ${noun}` : `${word} ${rng.pick(COATS)[0].toLowerCase()} ${noun}`
    if (!noun.toLowerCase().startsWith(word.toLowerCase()) && !taken.has(name)) return { name, color, accent }
  }
}
/** Lightens (k > 1) or darkens a colour. */
const shade = (rgb: number, k: number): number =>
  (Math.min(255, Math.round((rgb >> 16) * k)) << 16) | (Math.min(255, Math.round(((rgb >> 8) & 255) * k)) << 8) | Math.min(255, Math.round((rgb & 255) * k))

export interface NewSpecies {
  guild?: Species['guild']
  regionIndex: number
  count: number
  parentId?: number
  name?: string
  /** Body mass relative to the parent. */
  massScale?: number
}

/**
 * Adds a species in or next to a region (land animals need land, sea animals water), with links to
 * what it eats and to those who eat its like. The caller records the event.
 */
export function createSpecies(w: World, rng: Rng, opts: NewSpecies): Species {
  ensureSurveys(w)
  const start = w.planet.regions[opts.regionIndex]
  if (!start) throw new Error(`createSpecies: no region ${opts.regionIndex}`)
  const parent = opts.parentId ? w.species.get(opts.parentId) : undefined
  const guild = opts.guild ?? parent?.guild
  const biome = BIOMES[start.eco![BIOME]!]!
  const water = isWaterRegion(start)
  let s: Species
  let home = start
  let eats: readonly Guild[]
  if (parent) {
    eats = parent.guild === guild ? eatenGuilds(w, parent) : DIET[guild!]?.eats ?? []
    const kg = round(parent.bodyMassKg * (opts.massScale ?? rng.range(0.8, 1.25)))
    const noun = parent.name.slice(parent.name.indexOf(' ') + 1)
    const coat = nameAndCoat(w, rng, noun, [biome], { great: false, dwarf: false, horns: parent.look.horns > 0.6, tail: parent.look.tail, mane: parent.look.mane > 0.55 })
    const e = start.eco!
    s = w.species.create((id) => ({
      ...parent, id, name: opts.name ?? coat.name, guild: guild!, parentId: parent.id, originTick: w.tick, extinctTick: -1, domesticatedTick: -1, bodyMassKg: kg,
      prey: [], biomes: parent.biomes.includes(biome) ? [...parent.biomes] : [biome, ...parent.biomes], growth: growthOf(guild!, kg) * rng.range(0.9, 1.1),
      // Limits move part of the way toward the climate of the new home.
      tempMin: tenth(Math.min(parent.tempMin + 2, e[TEMP]! - e[SWING]! - 3)), tempMax: tenth(Math.max(parent.tempMax - 2, e[TEMP]! + e[SWING]! + 3)),
      mobility: clamp(parent.mobility + rng.range(-0.1, 0.1), 0.05, 1), aggression: clamp(parent.aggression * rng.range(0.8, 1.2), 0, 1), pop: new Float32Array(w.planet.regions.length),
      look: { ...parent.look, size: sizeOf(kg), color: coat.color, accent: coat.accent, horns: clamp(parent.look.horns * rng.range(0.8, 1.2), 0, 1), tail: clamp(parent.look.tail * rng.range(0.8, 1.2), 0, 1) },
    }))
    delete s.losses
    delete s.isolated
  } else {
    const wanted = TEMPLATES.filter((t) => (guild ? t.guild === guild : true))
    const here = wanted.filter((t) => (t.sea === true) === water)
    const best = here.filter((t) => t.biomes.includes(biome))
    const t = rng.pick(best.length > 0 ? best : here.length > 0 ? here : wanted)
    if ((t.sea === true) !== water) home = nearestOf(w, start, t.sea === true)
    s = build(w, rng, t, { region: home, name: opts.name })
    eats = t.eats ?? DIET[t.guild]?.eats ?? []
  }
  s.pop[home.index] = Math.max(0, opts.count)
  s.prey = findPrey(w, s, eats)
  for (const x of w.species) {
    if (x === s || x.extinctTick >= 0 || x.prey.length === 0) continue
    const [lo, hi] = DIET[x.guild]?.ratio ?? [0, 1]
    const ratio = s.bodyMassKg / x.bodyMassKg
    if (x.prey.includes(s.parentId) || (x.marine === s.marine && eatenGuilds(w, x).includes(s.guild) && ratio >= lo && ratio <= hi && x.biomes.some((b) => s.biomes.includes(b)))) x.prey.push(s.id)
  }
  return s
}

const eatenGuilds = (w: World, s: Species): Guild[] => [...new Set(s.prey.map((id) => w.species.get(id)?.guild).filter((g) => g !== undefined))]

/** Closest region of the wanted medium, by steps between neighbours. */
function nearestOf(w: World, start: Region, water: boolean): Region {
  const seen = new Set([start.index]), queue = [start.index]
  for (const r of queue) {
    const region = w.planet.regions[r]!
    if (isWaterRegion(region) === water && region.cells.length > 0) return region
    for (const n of region.neighbors) if (!seen.has(n)) { seen.add(n); queue.push(n) }
  }
  throw new Error(`createSpecies: no ${water ? 'sea' : 'land'} within reach of region ${start.index}`)
}
