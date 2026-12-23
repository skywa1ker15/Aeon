/** How technology works out in one place: prerequisite and trade bitmasks, what a site offers, what presses on it, and how fast ideas come. */
import {
  CULTURE_AXES, DEPOSIT_KINDS, FLAG, GOODS, N_OCCUPATIONS, N_PERSONALITY, N_SKILLS, N_TRAITS, OCCUPATIONS, PERSONALITY, SKILLS, TECH_INDEX, TECH_WORDS, TRAITS,
} from '../constants.ts'
import type { Biome, Occupation, Skill, Tech } from '../constants.ts'
import { BIOMES } from '../constants.ts'
import { bitSet } from '../core/bitset.ts'
import { clamp01, exp, pow } from '../core/dmath.ts'
import { eachNeighbor } from '../core/grid.ts'
import { hasFreshWater, isCoastal } from '../core/geo.ts'
import type { Civ, Deposit, Settlement, SimContext, World } from '../types.ts'
import { PRESSURES, RESOURCES, TECH_DEFS } from './techdefs.ts'
import type { Pressure, Resource, TechDef } from './techdefs.ts'

// ───────── compiled definitions
const maskOf = (pick: (d: TechDef) => boolean): Uint32Array => {
  const m = new Uint32Array(TECH_WORDS)
  TECH_DEFS.forEach((d, i) => { if (pick(d)) bitSet(m, i) })
  return m
}
export const COMMON = maskOf((d) => d.spread === 'common')
export const CRAFT = maskOf((d) => d.spread === 'craft')
export const LEARNED = maskOf((d) => d.spread === 'learned')
/** Only people who read can hold these. */
export const BOOKISH = maskOf((d) => d.keep === 'books')
/** A text is enough to bring these back. */
export const WRITABLE = maskOf((d) => d.keep !== 'practice')
export const WRITING = TECH_INDEX.writing
/** Skills that take an apprenticeship or years of study: nobody picks these up in passing. */
export const DEEP = maskOf((d) => d.difficulty >= 36 && d.spread !== 'common')

/** Share of a technology's difficulty that a person's aptitude must reach to learn it. */
export const GRASP = 0.9
const STEP = 5, LEVELS = 21
/** Technologies up to each difficulty step, TECH_WORDS words per level. */
export const WITHIN = new Uint32Array(LEVELS * TECH_WORDS)
for (let l = 0; l < LEVELS; l++) WITHIN.set(maskOf((d) => d.difficulty <= l * STEP), l * TECH_WORDS)
export const levelOf = (aptitude: number): number => Math.max(0, Math.min(LEVELS - 1, Math.floor(aptitude / GRASP / STEP)))

const TRADES: Partial<Record<Occupation, Skill[]>> = {
  forager: ['foraging', 'healing'], hunter: ['hunting', 'fighting'], fisher: ['fishing', 'seafaring'], farmer: ['farming', 'herding'], herder: ['herding', 'farming'],
  crafter: ['crafting', 'engineering'], builder: ['building', 'engineering'], miner: ['mining', 'crafting'], trader: ['trading', 'seafaring'], soldier: ['fighting', 'engineering'],
  healer: ['healing'], scholar: ['scholarship', 'healing', 'engineering', 'leadership', 'seafaring', 'ritual'], ruler: ['leadership'], sailor: ['seafaring', 'fishing'],
  priest: ['ritual', 'scholarship', 'healing'], engineer: ['engineering', 'crafting', 'building', 'scholarship'], explorer: ['seafaring', 'foraging'], official: ['leadership', 'trading', 'scholarship'],
  laborer: ['building', 'mining', 'crafting'], elder: ['leadership', 'ritual', 'healing'], artist: ['crafting', 'ritual'],
}
/** Technologies that belong to each occupation's trade, TECH_WORDS words per occupation. */
export const TRADE = new Uint32Array(N_OCCUPATIONS * TECH_WORDS)
OCCUPATIONS.forEach((o, i) => TRADE.set(maskOf((d) => TRADES[o]?.includes(d.skill) ?? false), i * TECH_WORDS))

/** Prerequisite groups as masks, TECH_WORDS words each; tech t owns groups GROUP_AT[t] to GROUP_AT[t + 1]. */
const GROUPS = Uint32Array.from(TECH_DEFS.flatMap((d) => d.requires.flatMap((group) => {
  const m = new Uint32Array(TECH_WORDS)
  for (const t of group) bitSet(m, TECH_INDEX[t])
  return [...m]
})))
const GROUP_AT = new Uint16Array(TECH_DEFS.length + 1)
TECH_DEFS.forEach((d, i) => { GROUP_AT[i + 1] = GROUP_AT[i] + d.requires.length })
const resourceBit = (r: Resource): number => 1 << RESOURCES.indexOf(r)
const OFFERS: number[][] = TECH_DEFS.map((d) => (d.resources ?? []).map((group) => group.reduce((m, r) => m | resourceBit(r), 0)))
const NEEDS: number[][] = TECH_DEFS.map((d) => d.needs.map((n) => PRESSURES.indexOf(n)))
const RELIEVES: number[][] = TECH_DEFS.map((d) => (d.relieves ?? []).map((g) => GOODS.indexOf(g)))
export const SKILL_OF = Uint8Array.from(TECH_DEFS, (d) => SKILLS.indexOf(d.skill))
export const DIFFICULTY = Float64Array.from(TECH_DEFS, (d) => d.difficulty)

/** Every prerequisite group has a member in `known`. */
export function prepared(tech: number, known: Uint32Array): boolean {
  const G = GROUPS, end = GROUP_AT[tech + 1] * TECH_WORDS
  for (let g = GROUP_AT[tech] * TECH_WORDS; g < end; g += TECH_WORDS) {
    if (((G[g] & known[0]) | (G[g + 1] & known[1]) | (G[g + 2] & known[2]) | (G[g + 3] & known[3])) === 0) return false
  }
  return true
}
export const supplied = (tech: number, offers: number): boolean => OFFERS[tech].every((m) => (m & offers) !== 0)

// ───────── people
const I = <T extends string>(names: readonly T[], x: T): number => names.indexOf(x)
const CURIOSITY = I(PERSONALITY, 'curiosity'), COGNITION = I(TRAITS, 'cognition'), CREATIVITY = I(TRAITS, 'creativity')
const SCHOLARSHIP = I(SKILLS, 'scholarship'), ENGINEERING = I(SKILLS, 'engineering'), CRAFTING = I(SKILLS, 'crafting')
const SCHOLAR = I(OCCUPATIONS, 'scholar'), ENGINEER = I(OCCUPATIONS, 'engineer')
/** People whose days go into getting food. */
const TIED: ReadonlySet<number> = new Set((['forager', 'hunter', 'fisher', 'farmer', 'herder'] as Occupation[]).map((o) => OCCUPATIONS.indexOf(o)))
/** Share of a reader's talent left for books when they also have to get food. */
const SPARE_HOURS = 0.25
/** People count as adults for technology from this age. */
export const ADULT = 15

/** Hardest technology a person can follow, on the same 1..100 scale as difficulty. An average adult of a band reaches about 48, a trained scholar 80 to 100. */
export function aptitude(w: World, r: number): number {
  const p = w.people, sk = r * N_SKILLS
  const literate = (p.flags[r] & FLAG.literate) !== 0
  const hands = Math.max(p.skills[sk + ENGINEERING] * 1.4, p.skills[sk + CRAFTING] * 0.6)
  return 14 + (22 * p.traits[r * N_TRAITS + COGNITION]) / 128 + (28 * p.skills[sk + SCHOLARSHIP]) / 255 + (16 * Math.min(255, hands)) / 255 + (literate ? 16 : 0)
}
/** How much one person adds to the search for new ideas; 1 = an average adult. Rare gifts weigh heavily. */
export function talent(w: World, r: number): number {
  const p = w.people
  const x = (p.personality[r * N_PERSONALITY + CURIOSITY] + p.traits[r * N_TRAITS + COGNITION] + p.traits[r * N_TRAITS + CREATIVITY]) / 384
  const job = p.occupation[r]
  return x * x * x * x * (job === SCHOLAR || job === ENGINEER ? 1.2 + (1.8 * p.skills[r * N_SKILLS + (job === SCHOLAR ? SCHOLARSHIP : ENGINEERING)]) / 255 : 1)
}
/** Curiosity, inventiveness and quickness of mind, 0..255 each. */
export const gifts = (w: World, r: number): [number, number, number] =>
  [w.people.personality[r * N_PERSONALITY + CURIOSITY], w.people.traits[r * N_TRAITS + CREATIVITY], w.people.traits[r * N_TRAITS + COGNITION]]

export interface Survey {
  rows: number[]
  adults: number
  literate: number
  sick: number
  /** Adults whose days go into getting food. */
  tied: number
  /** Sum of adult talent. */
  effort: number
  /** Talent of those who can read, counted in full only where others grow their food: the people who can work on theory. */
  readers: number
  /** Highest aptitude present. */
  best: number
  /** Technologies held by at least one, two and three adults. */
  once: Uint32Array
  twice: Uint32Array
  thrice: Uint32Array
}
/** One pass over the residents. */
export function survey(ctx: SimContext, s: Settlement): Survey {
  const { w } = ctx, p = w.people
  const v: Survey = { rows: ctx.residents(s.id), adults: 0, literate: 0, sick: 0, tied: 0, effort: 0, readers: 0, best: 0, once: new Uint32Array(TECH_WORDS), twice: new Uint32Array(TECH_WORDS), thrice: new Uint32Array(TECH_WORDS) }
  const { once, twice, thrice } = v
  const grown = ctx.tick - ADULT * 4
  for (const r of v.rows) {
    if (p.infection[r]) v.sick++
    if (p.bornTick[r] > grown) continue
    v.adults++
    const gift = talent(w, r), tied = TIED.has(p.occupation[r])
    v.effort += gift
    if (tied) v.tied++
    if (p.flags[r] & FLAG.literate) { v.literate++; v.readers += tied ? gift * SPARE_HOURS : gift }
    const a = aptitude(w, r)
    if (a > v.best) v.best = a
    for (let i = 0; i < TECH_WORDS; i++) {
      const k = p.knowledge[r * TECH_WORDS + i]
      thrice[i] |= twice[i] & k
      twice[i] |= once[i] & k
      once[i] |= k
    }
  }
  return v
}

// ───────── the place
const FERTILE: ReadonlySet<number> = new Set((['temperate_forest', 'temperate_rainforest', 'grassland', 'shrubland', 'savanna', 'tropical_forest', 'wetland'] as Biome[]).map((b) => BIOMES.indexOf(b)))
const OPEN: ReadonlySet<number> = new Set((['grassland', 'shrubland', 'savanna', 'desert', 'tundra'] as Biome[]).map((b) => BIOMES.indexOf(b)))
const SURVEY_KM = 130
const KINDS: Readonly<Record<string, number>> = Object.fromEntries(DEPOSIT_KINDS.map((k, i) => [k, i]))
const DEPOSIT_GOODS = DEPOSIT_KINDS.map((k) => (GOODS as readonly string[]).indexOf(k))
const WOOD = GOODS.indexOf('wood'), LIVESTOCK = GOODS.indexOf('livestock')
/** Squared straight-line distance on the unit sphere; times radius squared it is km squared for anything nearby. */
export function chord2(w: World, a: number, b: number): number {
  const p = w.planet.grid.pos
  const dx = p[a * 3] - p[b * 3], dy = p[a * 3 + 1] - p[b * 3 + 1], dz = p[a * 3 + 2] - p[b * 3 + 2]
  return dx * dx + dy * dy + dz * dz
}

interface DepositIndex { size: number; nextId: number; width: number; bins: Map<number, Deposit[]> }
/** Deposits by position. A deposit never moves, so the index only changes when one is added or removed. */
const indexes = new WeakMap<World['planet']['deposits'], DepositIndex>()
const binOf = (x: number, y: number, z: number): number => ((x + 64) * 128 + y + 64) * 128 + z + 64
function depositIndex(w: World): DepositIndex {
  const { deposits, grid, radiusKm } = w.planet, hit = indexes.get(deposits)
  if (hit && hit.size === deposits.size && hit.nextId === deposits.nextId) return hit
  const index: DepositIndex = { size: deposits.size, nextId: deposits.nextId, width: SURVEY_KM / radiusKm, bins: new Map() }
  for (const d of deposits) {
    const key = binOf(...([0, 1, 2].map((k) => Math.floor(grid.pos[d.cell * 3 + k] / index.width)) as [number, number, number]))
    const list = index.bins.get(key)
    if (list) list.push(d)
    else index.bins.set(key, [d])
  }
  indexes.set(deposits, index)
  return index
}
/** Kinds of deposit with something left within SURVEY_KM, as a bitmask in DEPOSIT_KINDS order. */
function oresNear(w: World, cell: number): number {
  const { bins, width } = depositIndex(w), { pos } = w.planet.grid, near = width * width
  const x = Math.floor(pos[cell * 3] / width), y = Math.floor(pos[cell * 3 + 1] / width), z = Math.floor(pos[cell * 3 + 2] / width)
  let m = 0
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
    const list = bins.get(binOf(x + i, y + j, z + k))
    if (list) for (const d of list) if (d.remaining > 0 && chord2(w, d.cell, cell) < near) m |= 1 << KINDS[d.kind]
  }
  return m
}

/** Bitmask over RESOURCES: what lies around a settlement or reaches it in stock. */
export function offersOf(w: World, s: Settlement): number {
  const pl = w.planet
  let m = oresNear(w, s.cell)
  const enough = 0.02 * s.population
  for (let k = 0; k < DEPOSIT_GOODS.length; k++) { const g = DEPOSIT_GOODS[k]; if (g >= 0 && s.stock[g] > enough) m |= 1 << k }
  let wood = s.stock[WOOD] > enough || pl.forest[s.cell] > 0.05, fresh = hasFreshWater(pl, s.cell), crops = false, open = pl.forest[s.cell] < 0.3
  const look = (c: number): void => {
    if (pl.water[c] !== 0) return
    if (pl.forest[c] > 0.05) wood = true
    if (pl.river[c] > 0.5) fresh = true
    if (OPEN.has(pl.biome[c])) open = true
    if (pl.tempMean[c] > 400 && pl.soil[c] > 0.2 && (FERTILE.has(pl.biome[c]) || pl.river[c] > 2)) crops = true
  }
  look(s.cell)
  eachNeighbor(pl.grid, s.cell, look)
  if (wood) m |= resourceBit('wood')
  if (fresh) m |= resourceBit('fresh_water')
  if (crops) m |= resourceBit('wild_crops')
  if (open) m |= resourceBit('open_country')
  if (isCoastal(pl, s.cell)) m |= resourceBit('coast')
  if (s.stock[LIVESTOCK] > enough) m |= resourceBit('herd_animals')
  const region = pl.region[s.cell]
  for (const sp of w.species) {
    if (sp.extinctTick >= 0 || sp.marine || !(sp.pop[region] > 10)) continue
    if (sp.domesticable && sp.guild !== 'predator') m |= resourceBit('herd_animals')
    if (sp.domesticable && sp.guild === 'predator') m |= resourceBit('wild_predators')
  }
  return m
}

const AXIS = (name: (typeof CULTURE_AXES)[number]): number => CULTURE_AXES.indexOf(name)
const SPIRIT = AXIS('spirituality'), LEARNING = AXIS('learning'), OPENNESS = AXIS('openness')
export const axisOf = (w: World, s: Settlement, axis: number): number => w.cultures.get(s.cultureId)?.axes[axis] ?? 0.5
export const openness = (w: World, s: Settlement): number => axisOf(w, s, OPENNESS)
/** Usual winter temperature, C. */
export const winterOf = (w: World, s: Settlement): number => (w.planet.tempMean[s.cell] - Math.abs(w.planet.tempSwing[s.cell])) / 100 + w.climate.anomaly
const TRADER = OCCUPATIONS.indexOf('trader')

/** Everything the pressures depend on beyond the settlement itself. */
export interface Setting { atWar: boolean; routes: number; nearestKm: number; coastal: boolean; civ: Civ | undefined }
/** Strength of each pressure, 0..1, in PRESSURES order. */
export function pressures(w: World, s: Settlement, v: Survey, at: Setting): Float64Array {
  const pop = Math.max(1, s.population), pl = w.planet
  const set: Record<Pressure, number> = {
    cold: (8 - winterOf(w, s)) / 26,
    hunger: s.hungerSeasons / 6 + (1 - s.foodSecurity) * 0.8,
    thirst: Math.max(1 - s.waterSecurity, (450 - pl.precip[s.cell]) / 450),
    war: s.besiegedBy ? 1 : at.atWar ? 0.8 : s.occupierId ? 0.6 : 0.05,
    trade: 0.05 + 0.2 * at.routes + (4 * s.labor[TRADER]) / pop,
    disease: 0.08 + (5 * v.sick) / pop,
    crowding: (pop - 60) / 700 + 0.4 * (0.5 - s.housing),
    distance: (at.coastal ? 0.25 : 0.1) + 0.1 * at.routes + Math.min(0.3, at.nearestKm / 1000),
    faith: 0.7 * axisOf(w, s, SPIRIT),
    order: at.civ ? 0.2 + at.civ.population / 2500 : (pop - 100) / 800,
    labour: 0.1 + pop / 1500 + 0.2 * s.prosperity,
    curiosity: 0.15 + 0.6 * axisOf(w, s, LEARNING),
  }
  const out = new Float64Array(PRESSURES.length)
  for (let i = 0; i < out.length; i++) out[i] = clamp01(set[PRESSURES[i]])
  return out
}
/** Index in PRESSURES of the strongest pressure behind a technology. */
export function strongest(tech: number, level: Float64Array): number {
  let best = NEEDS[tech][0]
  for (const n of NEEDS[tech]) if (level[n] > level[best]) best = n
  return best
}
/** Price, against the usual worth, from which a good counts as scarce. Prices end at 8. */
const SCARCE = 1.5
/** The dearest good here that a technology would supply or replace (-1 = none is scarce), and how hard its scarcity presses, 0..0.8. */
export function scarcity(s: Settlement, tech: number): { good: number; level: number } {
  let good = -1, price = SCARCE
  for (const g of RELIEVES[tech]) if (s.price[g] > price) { price = s.price[g]; good = g }
  return { good, level: (price - SCARCE) / 8 }
}

// ───────── pace
/**
 * How fast ideas come. The pool of searchers sets the pace, but with four brakes that keep numbers alone from settling it:
 * harder ideas are exponentially rarer (ease; less steeply once there is a body of theory to work from), theory needs people who read and are free from field work (THEORY, learned),
 * people who share what they know also repeat each other's attempts (overlap), and better methods help less than in proportion (method).
 */
export const PACE = { base: 0.000069, ease: 0.085, beyond: 2, theory: 0.22, learned: 4, overlap: 300, method: 0.8 }
const GRAVITY_BOUND: ReadonlySet<number> = new Set((['flight', 'rocketry', 'satellites', 'space_flight'] as Tech[]).map((t) => TECH_INDEX[t]))
/** Share of the work on an idea that is done with books rather than by hand: none up to what daily work can teach (38), all of it once a body of theory is needed (60). */
const THEORY = Float64Array.from(TECH_DEFS, (d) => clamp01((d.difficulty - 38) / 22))
const EASE = Float64Array.from(TECH_DEFS, (d, t) => exp(-PACE.ease * (Math.min(60, d.difficulty) + PACE.theory * Math.max(0, d.difficulty - 60)) - PACE.beyond * THEORY[t]))

const ON_THE_MOVE: ReadonlySet<Skill> = new Set<Skill>(['foraging', 'hunting', 'fishing', 'herding', 'seafaring', 'healing', 'fighting'])
/** What a band that moves with the seasons can still do towards an idea: everything for simple gear and the skills of the road, ever less for what needs a hearth, a field or an archive that stays put. */
const ROVING = Float64Array.from(TECH_DEFS, (d) => (ON_THE_MOVE.has(d.skill) ? 1 : 1 - 0.9 * clamp01((d.difficulty - 24) / 14)))

export interface Search {
  /** Lives in one place all year. */
  settled: boolean
  effort: number
  /** Survey.readers */
  readers: number
  /** settlement.mods.research */
  research: number
  /** People who share knowledge with each other here. */
  society: number
  /** Number of places in contact. */
  contacts: number
  gravity: number
  rate: number
}
/** Attempts a year at one technology: those someone means to make, and lucky accidents that someone notices. */
export function attempts(tech: number, need: number, q: Search): { meant: number; luck: number } {
  const pool = (q.effort * (1 - THEORY[tech]) + PACE.learned * q.readers * THEORY[tech]) * (q.settled ? 1 : ROVING[tech])
  return { meant: pool * pow(q.research, PACE.method) * (0.35 + 1.9 * need), luck: (TECH_DEFS[tech].accident ?? 0) * 0.5 * pool }
}
/** Expected discoveries of one technology per year. */
export function discoveryRate(tech: number, need: number, q: Search): number {
  const d = TECH_DEFS[tech], { meant, luck } = attempts(tech, need, q)
  const share = d.scale ? Math.min(1, q.society / d.scale) : 1
  const lift = GRAVITY_BOUND.has(tech) ? Math.min(2, (9.81 / Math.max(1, q.gravity)) ** 2) : 1
  return (PACE.base * EASE[tech] * (meant + luck) * share * Math.sqrt(share) * lift * (1 + 0.08 * Math.min(8, q.contacts)) * q.rate) / Math.sqrt(1 + q.society / PACE.overlap)
}
