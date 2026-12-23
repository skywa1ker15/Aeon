/** What a people actually has and lives through. Culture text, style and drift are all derived from here. */
import { BIOMES, CULTURE_AXES, GOODS, OCCUPATIONS } from '../../constants.ts'
import type { Biome, CultureAxis, Good, Tech } from '../../constants.ts'
import { clamp01, log10 } from '../../core/dmath.ts'
import { isCoastal, ruggedness } from '../../core/geo.ts'
import { eachNeighbor } from '../../core/grid.ts'
import type { Culture, Settlement, Species, War, World } from '../../types.ts'
import { hasTech } from '../technology.ts'

export const N_AXES = CULTURE_AXES.length
export const AXIS = Object.fromEntries(CULTURE_AXES.map((a, i) => [a, i])) as Record<CultureAxis, number>
const OCC = Object.fromEntries(OCCUPATIONS.map((o, i) => [o, i])) as Record<(typeof OCCUPATIONS)[number], number>
export const stockOf = (s: Settlement, g: Good): number => s.stock[GOODS.indexOf(g)]!

// ───────── land
export interface Land {
  biome: Biome; tempC: number; winterC: number; rainMm: number; forest: number; coastal: boolean; river: boolean; rugged: number; south: boolean
}
export function landAt(w: World, cell: number): Land {
  const p = w.planet
  const mean = p.tempMean[cell]! / 100 + w.climate.anomaly
  return {
    biome: BIOMES[p.biome[cell]!] ?? 'grassland', tempC: mean, winterC: mean - Math.abs(p.tempSwing[cell]!) / 100, rainMm: p.precip[cell]!, forest: p.forest[cell]!,
    coastal: isCoastal(p, cell), river: p.river[cell]! > 0.5, rugged: ruggedness(p, cell), south: p.grid.lat[cell]! < 0,
  }
}

export function kmBetween(w: World, a: number, b: number): number {
  const p = w.planet.grid.pos
  const x = p[a * 3]! - p[b * 3]!, y = p[a * 3 + 1]! - p[b * 3 + 1]!, z = p[a * 3 + 2]! - p[b * 3 + 2]!
  return Math.sqrt(x * x + y * y + z * z) * w.planet.radiusKm
}

// ───────── livelihood
/** Shares of working effort, summing to about 1. */
export interface Livelihood { forage: number; hunt: number; fish: number; farm: number; herd: number; craft: number; trade: number; soldier: number; scholar: number; priest: number }

/** What foragers on this land would live from before anything is known about their work. */
function forageableLife(l: Land): Livelihood {
  const fish = l.coastal ? 0.4 : l.river ? 0.2 : 0.02
  const hunt = l.tempC < 5 ? 0.45 : l.biome === 'grassland' || l.biome === 'savanna' ? 0.35 : 0.2
  return { forage: Math.max(0.1, 0.94 - fish - hunt), hunt, fish, farm: 0, herd: 0, craft: 0.04, trade: 0, soldier: 0, scholar: 0, priest: 0 }
}
export function livelihood(s: Settlement, l: Land): Livelihood {
  const a = s.labor
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += a[i]!
  if (!(sum > 0)) return forageableLife(l)
  const of = (...os: (keyof typeof OCC)[]): number => { let x = 0; for (const o of os) x += a[OCC[o]]!; return x / sum }
  return {
    forage: of('forager'), hunt: of('hunter'), fish: of('fisher', 'sailor'), farm: of('farmer'), herd: of('herder'), craft: of('crafter', 'builder', 'miner', 'engineer', 'artist', 'laborer'),
    trade: of('trader'), soldier: of('soldier'), scholar: of('scholar', 'engineer'), priest: of('priest'),
  }
}

// ───────── lived experience
/** Conditions that shape values, each about 0..1. */
export const FACTORS = [
  'farm', 'herd', 'fish', 'hunt', 'forage', 'craft', 'soldier', 'scholar', 'priest', 'cold', 'dry', 'forest', 'war', 'hunger', 'trade', 'urban', 'letters', 'science', 'inequality', 'prosperity', 'zeal', 'law',
] as const
export type Factor = (typeof FACTORS)[number]
export interface Lived { f: Record<Factor, number>; land: Land; war: War | null; tradeLinks: number }

const WAR_MEMORY_YEARS = 30
export const recentWars = (w: World): War[] => w.wars.filter((x) => x.endTick < 0 || x.endTick > w.tick - WAR_MEMORY_YEARS * 4)

function landFactors(land: Land, l: Livelihood): Record<Factor, number> {
  return {
    farm: l.farm, herd: l.herd, fish: l.fish, hunt: l.hunt, forage: l.forage, craft: l.craft, soldier: l.soldier, scholar: l.scholar, priest: l.priest,
    cold: clamp01((8 - land.tempC) / 16), dry: clamp01((500 - land.rainMm) / 400), forest: land.forest,
    war: 0, hunger: 0, trade: l.trade * 4, urban: 0, letters: 0, science: 0, inequality: 0.05, prosperity: 0.4, zeal: 0.4, law: 0,
  }
}
export function livedBy(w: World, s: Settlement, wars: readonly War[], tradeLinks: number): Lived {
  const land = landAt(w, s.cell)
  const f = landFactors(land, livelihood(s, land))
  const has = (t: Tech): number => (hasTech(s, t) ? 1 : 0)
  let war: War | null = null
  for (const x of wars) {
    if (s.besiegedBy !== x.id && (s.civId === 0 || !(x.attackers.includes(s.civId) || x.defenders.includes(s.civId)))) continue
    const heat = s.besiegedBy === x.id ? 1 : x.endTick < 0 ? 0.75 : 0.35 * (1 - (w.tick - x.endTick) / (WAR_MEMORY_YEARS * 4))
    if (heat > f.war) { war = x; f.war = heat }
  }
  if (s.occupierId > 0) f.war = Math.max(f.war, 0.6)
  f.hunger = clamp01(Math.max((1 - s.foodSecurity) * 1.5, s.hungerSeasons / 6))
  f.trade = clamp01(f.trade + tradeLinks * 0.18)
  f.urban = clamp01(log10(Math.max(1, s.population) / 60) / 1.5)
  f.letters = 0.45 * has('writing') + 0.15 * has('paper') + 0.2 * has('printing') + 0.2 * has('schooling')
  f.science = 0.6 * has('scientific_method') + 0.4 * has('evolutionary_biology')
  f.inequality = clamp01(s.inequality)
  f.prosperity = clamp01(s.prosperity)
  f.zeal = w.religions.get(s.religionId)?.zeal ?? 0.4
  f.law = has('law_codes')
  return { f, land, war, tradeLinks }
}
/** Experience of foragers arriving on a cell, for cultures created before their settlements. */
export function livedOn(w: World, cell: number): Lived {
  const land = landAt(w, cell)
  return { f: landFactors(land, forageableLife(land)), land, war: null, tradeLinks: 0 }
}

/** Starting level of each axis and how strongly each condition pushes it. */
const VALUES_FROM: Record<CultureAxis, [number, Partial<Record<Factor, number>>]> = {
  collectivism: [0.42, { farm: 0.24, fish: 0.12, cold: 0.14, hunger: 0.12, forage: 0.12, hunt: 0.12, herd: -0.2, trade: -0.16, science: -0.12 }],
  hierarchy: [0.18, { farm: 0.28, herd: 0.12, inequality: 0.5, urban: 0.22, war: 0.12, letters: -0.1 }],
  martial: [0.26, { herd: 0.3, hunt: 0.14, war: 0.55, soldier: 0.8, trade: -0.12, fish: -0.08 }],
  openness: [0.36, { trade: 0.42, fish: 0.16, herd: 0.1, letters: 0.1, forest: -0.2, war: -0.2 }],
  spirituality: [0.4, { zeal: 0.3, hunger: 0.15, priest: 0.6, science: -0.3, urban: -0.08 }],
  nature_reverence: [0.26, { forage: 0.4, hunt: 0.4, forest: 0.18, fish: 0.15, urban: -0.24, science: -0.1 }],
  craft_pride: [0.28, { craft: 0.7, prosperity: 0.2, urban: 0.12 }],
  learning: [0.14, { letters: 0.45, scholar: 0.9, science: 0.2, trade: 0.08 }],
  kinship: [0.72, { herd: 0.12, farm: 0.08, urban: -0.3, law: -0.12, science: -0.12 }],
  austerity: [0.42, { cold: 0.26, dry: 0.18, hunger: 0.5, war: 0.1, prosperity: -0.34 }],
}
/** Values that this way of life rewards, in CULTURE_AXES order. */
export function livedAxes(e: Lived): Float32Array {
  const t = new Float32Array(N_AXES)
  for (let i = 0; i < N_AXES; i++) {
    const [base, push] = VALUES_FROM[CULTURE_AXES[i]!]
    let v = base
    for (const k in push) v += push[k as Factor]! * e.f[k as Factor]
    t[i] = Math.min(0.97, Math.max(0.03, v))
  }
  return t
}
/** The condition pushing an axis hardest in a direction, or null when nothing in particular does. */
export function strongestFactor(axis: number, up: boolean, e: Lived): Factor | null {
  const push = VALUES_FROM[CULTURE_AXES[axis]!][1]
  let best: Factor | null = null, top = 0.02
  for (const k of FACTORS) { const d = (push[k] ?? 0) * e.f[k] * (up ? 1 : -1); if (d > top) { top = d; best = k } }
  return best
}

// ───────── animals and plants
const lower = (name: string): string => name.charAt(0).toLowerCase() + name.slice(1)
/** Names of living species matching `want` in a region, greatest biomass first. */
function animalsIn(w: World, regions: readonly number[], want: (x: Species) => boolean, limit = 3): string[] {
  const found: { name: string; id: number; mass: number }[] = []
  for (const x of w.species) {
    if (x.extinctTick >= 0 || !want(x)) continue
    let n = 0
    for (const r of regions) n += x.pop[r] ?? 0
    if (n >= 1) found.push({ name: lower(x.name), id: x.id, mass: n * x.bodyMassKg })
  }
  return found.sort((a, b) => b.mass - a.mass || a.id - b.id).slice(0, limit).map((x) => x.name)
}
/** Staple plants for a climate. */
export function cropsFor(l: Land): string[] {
  if (l.tempC < 7) return ['barley', 'turnips']
  if (l.tempC < 16) return l.rainMm < 450 ? ['barley', 'lentils'] : ['wheat', 'beans']
  if (l.tempC < 22) return l.rainMm < 550 ? ['wheat', 'chickpeas'] : ['maize', 'squash']
  return l.rainMm > 1100 ? ['rice', 'yams'] : l.rainMm > 500 ? ['sorghum', 'groundnuts'] : ['millet', 'dates']
}
const GATHERED: Partial<Record<Biome, string>> = {
  tundra: 'berries and lichen', boreal_forest: 'berries and mushrooms', temperate_forest: 'nuts, berries and roots', temperate_rainforest: 'berries, ferns and roots', grassland: 'grass seeds and roots',
  shrubland: 'seeds, herbs and roots', savanna: 'tubers and wild melons', tropical_forest: 'fruit and tubers', desert: 'seeds and cactus fruit', wetland: 'reed roots and waterfowl eggs', alpine: 'herbs and berries',
}

// ───────── the whole
export interface Means {
  w: World
  /** Settlements where the culture is the main one, largest first. */
  homes: Settlement[]
  heart: Settlement | null
  population: number
  land: Land
  life: Livelihood
  mobile: boolean
  prosperity: number
  game: string[]; fish: string[]; herds: string[]; crops: string[]
  gathered: string
  wood: boolean; stone: boolean; hides: boolean
  deity: string
  /** Practised where at least a third of the culture's people live. */
  has(t: Tech): boolean
  owns(g: Good): boolean
  built(b: number): Settlement | undefined
}
export const homesOf = (settlements: readonly Settlement[], cultureId: number): Settlement[] =>
  settlements.filter((s) => s.cultureId === cultureId).sort((a, b) => b.population - a.population || a.id - b.id)

export function meansOf(w: World, homes: Settlement[], cell: number): Means {
  const heart = homes[0] ?? null
  const at = heart?.cell ?? cell
  const land = landAt(w, at)
  let population = 0, prosperity = 0
  for (const s of homes) { population += s.population; prosperity += s.prosperity * s.population }
  const has = (t: Tech): boolean => {
    let n = 0
    for (const s of homes) if (hasTech(s, t)) n += s.population
    return n > 0 && n * 3 >= population
  }
  const owns = (g: Good): boolean => homes.some((s) => stockOf(s, g) > 0.5)
  const life = heart ? livelihood(heart, land) : forageableLife(land)
  const region = w.planet.region[at]!
  const waters = [region]
  eachNeighbor(w.planet.grid, at, (n) => { const r = w.planet.region[n]!; if (w.planet.water[n] !== 0 && !waters.includes(r)) waters.push(r) })
  const hunts = heart !== null && (has('hafting') || has('spear_thrower') || has('bow')) && life.hunt > 0.01
  const herding = heart !== null && has('animal_husbandry') && (life.herd > 0.01 || owns('livestock'))
  const game = hunts ? animalsIn(w, [region], (x) => !x.marine && x.domesticatedTick < 0 && (x.guild === 'grazer' || x.guild === 'browser' || x.guild === 'omnivore' || x.guild === 'small_mammal')) : []
  const herds = herding ? animalsIn(w, [region], (x) => x.domesticatedTick >= 0 && !x.marine && x.guild !== 'predator' && x.guild !== 'apex', 2) : []
  return {
    w, homes, heart, population, land, life, mobile: heart?.mobile ?? true, prosperity: population ? prosperity / population : 0.4,
    game, herds, fish: life.fish > 0.01 && (land.coastal || land.river || waters.length > 1) ? animalsIn(w, waters, (x) => x.guild === 'fish', 2) : [],
    crops: has('agriculture') && life.farm > 0.01 ? cropsFor(land) : [], gathered: GATHERED[land.biome] ?? 'wild plants',
    wood: land.forest > 0.12 || owns('wood'), stone: owns('stone') || land.rugged > 0.15, hides: game.length + herds.length > 0 || owns('hides'),
    deity: (heart && w.religions.get(heart.religionId)?.deities[0]?.name) ?? '',
    has, owns, built: (b) => homes.find((s) => s.buildings[b]! > 0),
  }
}

/** Stable choice between phrasings: the same culture keeps the same wording until its circumstances change. */
export const variant = (c: Culture, salt: number, n: number): number => (Math.imul(c.id + 7, 2654435761) + Math.imul(salt + 1, 40503) >>> 8) % n
export const listOf = (xs: readonly string[]): string => (xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)
export const yearOf = (tick: number): number => Math.floor(tick / 4)
