/** The first humans: rolls a random beginning, then creates its peoples, bands, families, beliefs and knowledge. */
import { FLAG, GOODS, N_TRAITS, TECH_INDEX, TECH_WORDS } from '../constants.ts'
import type { Tech } from '../constants.ts'
import { bitHas, bitSet } from '../core/bitset.ts'
import { asin, clamp, clamp01, log2, smoothstep, TAU } from '../core/dmath.ts'
import { cellSizeKm, ruggedness } from '../core/geo.ts'
import type { Rng } from '../core/rng.ts'
import { createContext } from '../engine.ts'
import { emitEvent } from '../history/log.ts'
import { createCulture, refreshCulture } from '../systems/culture.ts'
import { createMap, reveal } from '../systems/exploration.ts'
import { adaptProfile, conceive, founderGenome, founderProfile, homelandOf } from '../systems/genetics.ts'
import { createLanguage, familyName, placeName } from '../systems/language.ts'
import { spawnPerson } from '../systems/lifecycle.ts'
import { createReligion } from '../systems/religion.ts'
import { newSettlement } from '../systems/settlements.ts'
import { refreshMods, TECH_DEFS } from '../systems/technology.ts'
import type { Religion, World } from '../types.ts'
import { groupNote, nearestNeighbours, scenarioSummary, scenarioTitle } from './genesis-account.ts'
import type { FounderGroup } from './genesis-account.ts'
import { assignBands, bandCount, planGroup } from './genesis-families.ts'
import type { GroupPlan } from './genesis-families.ts'
import { hasIslandFor, MAINLAND_FALLBACK, rollScenario } from './genesis-scenarios.ts'
import type { Roll } from './genesis-scenarios.ts'
import { chooseCores, placeBands, surveyPlanet } from './genesis-sites.ts'
import type { Survey } from './genesis-sites.ts'

/** Country a band knows well around its camp. */
const HOME_RANGE_KM = 90
/** People of each sex per distinct ancestral line. */
const PEOPLE_PER_LINE = 14
/** CO2 at which the greenhouse term of the climate is zero, ppm, and the largest natural cycle a world may have, C. */
const CO2_NORMAL = 280, MAX_CYCLE = 2.6
const FOOD = GOODS.indexOf('food'), TOOLS = GOODS.indexOf('tools')

interface Home { /** 0 mild .. 1 bitter winters */ cold: number; coast: boolean; fresh: boolean; rugged: number }
/** What the first people may already know, simplest first, with the chance for a people living in a given place. */
const HERITAGE: readonly (readonly [Tech, (h: Home) => number])[] = [
  ['fire', () => 1],
  ['stone_tools', () => 1],
  ['hafting', () => 0.6],
  ['cordage', () => 0.6],
  ['shelter', (h) => 0.45 + 0.45 * h.cold],
  ['sewn_clothing', (h) => 0.06 + 0.9 * h.cold],
  ['fishing_gear', (h) => (h.coast ? 0.65 : h.fresh ? 0.3 : 0.03)],
  ['herbal_lore', () => 0.45],
  ['music', () => 0.55],
  ['burial_rites', () => 0.5],
  ['cave_art', (h) => 0.2 + 0.35 * h.rugged],
]
const HERITABLE: ReadonlySet<Tech> = new Set(HERITAGE.map(([t]) => t))

/** Learns a technique together with the simpler ones it rests on. False when one of those is beyond the first people. */
function learn(known: Set<Tech>, tech: Tech): boolean {
  if (known.has(tech)) return true
  if (!HERITABLE.has(tech)) return false
  const requires = TECH_DEFS[TECH_INDEX[tech]]?.requires ?? []
  if (!requires.every((any) => any.length === 0 || any.some((t) => known.has(t)) || any.some((t) => learn(known, t)))) return false
  known.add(tech)
  return true
}

/** An offshoot keeps most of what its parent people knew; the rest depends on where it lives. */
function heritage(w: World, s: Survey, rng: Rng, core: number, parent: FounderGroup | null): Set<Tech> {
  const p = w.planet
  const winter = p.tempMean[core]! / 100 + w.climate.anomaly - p.tempSwing[core]! / 100
  const home: Home = { cold: 1 - smoothstep(-6, 12, winter), coast: s.coast[core] === 1, fresh: s.fresh[core] === 1, rugged: ruggedness(p, core) }
  const known = new Set<Tech>()
  for (const [tech, chance] of HERITAGE) {
    const base = chance(home)
    if (rng.chance(parent && base < 1 ? (parent.techs.has(tech) ? Math.max(0.85, base) : 0.5 * base) : base)) learn(known, tech)
  }
  return known
}

/**
 * Sets the climate, wildlife and plant cover the first people wake up to. Temperature follows CO2 and a slow natural
 * cycle, so the cycle is put at the phase that explains the rolled start: an ice age then ends over centuries rather
 * than within a generation. Volcanic dust is the exception; it clears in years and the warmth returns.
 */
function applyConditions(w: World, roll: Roll, rng: Rng): void {
  const p = w.planet
  const c = w.climate
  c.anomaly = roll.anomaly
  c.co2 = roll.co2
  c.aerosol = roll.aerosol
  const cycle = roll.aerosol > 0 ? 0 : roll.anomaly - w.rules.climateSensitivity * log2(roll.co2 / CO2_NORMAL)
  c.cycleAmplitude = Math.min(MAX_CYCLE, Math.max(c.cycleAmplitude, 1.05 * Math.abs(cycle)))
  const phase = asin(clamp(cycle / c.cycleAmplitude, -1, 1)) / TAU
  const warming = roll.condition.key === 'ice_age_end' || rng.chance(0.5)
  c.cyclePhase = warming ? (phase + 1) % 1 : 0.5 - phase
  const shift = Math.round(roll.anomaly * 100)
  for (let i = 0; i < p.grid.count; i++) {
    p.temp[i] = p.temp[i]! + shift
    p.vegetation[i] = clamp01(p.vegetation[i]! * roll.plants)
  }
  for (const s of w.species) for (let r = 0; r < s.pop.length; r++) s.pop[r] = s.pop[r]! * roll.game
}

/** Calls `make` until it gives a name nobody else has, within reason. */
function distinct(taken: Set<string>, make: () => string): string {
  let name = make()
  for (let i = 0; i < 24 && taken.has(name); i++) name = make()
  taken.add(name)
  return name
}

const FAITHS: readonly Religion['kind'][] = ['animism', 'ancestor', 'nature', 'polytheism']
const FAITH_WEIGHTS = [5, 3, 2, 0.6]

/** Language, culture, beliefs, gene pool, ancestral lines and knowledge of one people. Offshoots derive all of them from their parent people. */
function createPeople(w: World, s: Survey, rng: Rng, core: number, size: number, kin: number, groups: FounderGroup[], names: Set<string>): FounderGroup {
  const parent = kin >= 0 ? groups[kin]! : null
  const languageId = createLanguage(w, rng.fork('language'), parent ? { parentId: parent.languageId } : {}).id
  const naming = rng.fork('names')
  const name = distinct(names, () => placeName(w, languageId, naming, 'people'))
  const cultureId = createCulture(w, rng.fork('culture'), { name, cell: core, ...(parent && { parentId: parent.cultureId }) }).id
  const kind = parent ? w.religions.must(parent.religionId).kind : FAITHS[rng.weighted(FAITH_WEIGHTS)]!
  const religionId = createReligion(w, rng.fork('religion'), { cultureId, languageId, cell: core, kind, ...(parent && { parentId: parent.religionId }) }).id
  const genes = rng.fork('genes')
  const lines = Math.max(3, Math.round(size / PEOPLE_PER_LINE))
  const ancestry = (from: number[] | undefined): number[] =>
    Array.from({ length: lines }, () => (from && genes.chance(0.75) ? genes.pick(from) : w.genetics.nextLine++))
  return {
    name, cultureId, languageId, religionId, kin, core, bands: [], population: 0,
    // A people has lived under its sky for thousands of years; an offshoot has only begun to change.
    profile: adaptProfile(genes, founderProfile(genes, parent?.profile), homelandOf(w, core), parent ? genes.range(0.25, 0.5) : genes.range(0.75, 0.95)),
    mtLines: ancestry(parent?.mtLines), yLines: ancestry(parent?.yLines),
    techs: heritage(w, s, rng.fork('heritage'), core, parent),
  }
}

/** Brings a planned group to life. Returns the rows in plan order, -1 for forebears who are already dead. */
function spawnFamilies(w: World, rng: Rng, g: FounderGroup, plan: GroupPlan, band: number[]): number[] {
  const p = w.people
  const surnames = Array.from({ length: plan.families }, () => familyName(w, g.languageId, rng))
  const genomes: Uint8Array[] = []
  const mt: number[] = [], y: number[] = [], rows: number[] = []
  const lives = (i: number): boolean => i >= 0 && rows[i]! >= 0
  const idOf = (i: number): number => (lives(i) ? p.id[rows[i]!]! : 0)
  plan.people.forEach((x, i) => {
    const known = x.mother >= 0 && x.father >= 0
    genomes.push(known ? conceive(rng, genomes[x.mother]!, genomes[x.father]!, 0) : founderGenome(rng, g.profile))
    mt.push(known ? mt[x.mother]! : rng.pick(g.mtLines))
    y.push(x.sex === 0 ? 0 : known ? y[x.father]! : rng.pick(g.yLines))
    if (!x.alive) { rows.push(-1); return }
    const row = spawnPerson(w, rng, {
      settlementId: g.bands[band[i]!]!.id, sex: x.sex, ageYears: x.age / 4, mother: idOf(x.mother), father: idOf(x.father), genome: genomes[i]!,
      // Children of living parents are named by their culture's rule of descent.
      ...(!lives(x.mother) && !lives(x.father) && { family: surnames[x.family]! }), culture: g.cultureId, language: g.languageId, religion: g.religionId, as: 'founder',
    })
    rows.push(row)
    p.mtLine[row] = mt[i]!
    p.yLine[row] = y[i]!
    p.flags[row] = p.flags[row]! | FLAG.founder
  })

  // Family ties, once everyone exists: couples, parents' memories, and siblings whose parents have died.
  const children: number[] = new Array<number>(rows.length).fill(0)
  const lastSibling = new Map<number, number>()
  plan.people.forEach((x, i) => {
    const row = rows[i]!
    if (row < 0) return
    const spouse = idOf(x.spouse)
    p.spouse[row] = spouse
    if (spouse > 0) p.relate(row, spouse, 'lover', rng.int(35, 80))
    if (x.mother < 0) return
    for (const parent of [x.mother, x.father]) {
      children[parent]!++
      if (lives(parent)) p.remember(rows[parent]!, 'birth_of_child', 60, p.bornTick[row]!, p.id[row]!)
    }
    if (lives(x.mother) || lives(x.father)) return
    const sibling = lastSibling.get(x.mother)
    if (sibling !== undefined) {
      const fondness = rng.int(25, 60)
      p.relate(row, p.id[sibling]!, 'kin', fondness)
      p.relate(sibling, p.id[row]!, 'kin', fondness)
    }
    lastSibling.set(x.mother, row)
  })
  rows.forEach((row, i) => { if (row >= 0) p.children[row] = children[i]! })
  return rows
}

/** Everyone old enough makes fire and stone tools; other techniques have at least a few keepers in every band. */
function teach(w: World, rng: Rng, g: FounderGroup, members: number[][]): void {
  const p = w.people
  g.bands.forEach((s, b) => {
    const adults = members[b]!.filter((r) => p.ageYears(r, w.tick) >= 15)
    for (const r of members[b]!) p.knowledge.fill(0, r * TECH_WORDS, (r + 1) * TECH_WORDS)
    for (const tech of g.techs) {
      const bit = TECH_INDEX[tech]
      const basic = tech === 'fire' || tech === 'stone_tools'
      for (const r of members[b]!) {
        const age = p.ageYears(r, w.tick)
        if (age >= 8 && (basic || rng.chance(age >= 15 ? 0.75 : 0.35))) bitSet(p.knowledge, bit, r * TECH_WORDS)
      }
      let keepers = adults.filter((r) => bitHas(p.knowledge, bit, r * TECH_WORDS)).length
      for (const r of adults) {
        if (keepers >= 3) break
        if (bitHas(p.knowledge, bit, r * TECH_WORDS)) continue
        bitSet(p.knowledge, bit, r * TECH_WORDS)
        keepers++
      }
      bitSet(s.known, bit)
      w.tech.holders[bit]!++
    }
  })
}

/** Creates the bands of a people with their families, stores and knowledge of the land. */
function settle(w: World, s: Survey, rng: Rng, g: FounderGroup, size: number, stores: number, taken: Set<number>, names: Set<string>): void {
  const p = w.people
  const plan = planGroup(rng.fork('families'), size)
  const cells = placeBands(w, s, rng.fork('camps'), g.core, bandCount(rng, size), taken)
  const band = assignBands(rng, plan.people, cells.length)
  const naming = rng.fork('places')
  const rings = Math.max(2, Math.round(HOME_RANGE_KM / cellSizeKm(w.planet)))
  for (const cell of cells) {
    const mapId = createMap(w).id
    g.bands.push(newSettlement(w, {
      name: distinct(names, () => placeName(w, g.languageId, naming, 'settlement')), cell, mobile: true,
      cultureId: g.cultureId, languageId: g.languageId, religionId: g.religionId, mapId,
    }))
    // Its own country and the way to its sister bands.
    for (const c of cells) reveal(w, mapId, c, c === cell ? rings + rng.int(0, 1) : rings - 1)
  }
  const rows = spawnFamilies(w, rng.fork('people'), g, plan, band)
  const members: number[][] = g.bands.map(() => [])
  rows.forEach((row, i) => { if (row >= 0) members[band[i]!]!.push(row) })

  teach(w, rng.fork('teaching'), g, members)
  g.bands.forEach((b, i) => {
    let mouths = 0, adults = 0, elder = -1
    for (const r of members[i]!) {
      const age = p.ageYears(r, w.tick)
      mouths += age < 6 ? 0.5 : age < 14 ? 0.75 : 1
      if (age >= 15) adults++
      if (elder < 0 || p.bornTick[r]! < p.bornTick[elder]!) elder = r
    }
    b.founderId = p.id[elder]!
    b.population = b.peakPopulation = members[i]!.length
    b.stock[FOOD] = mouths * stores * rng.range(0.85, 1.15)
    b.stock[TOOLS] = adults * rng.range(0.4, 0.9)
  })
  g.population = size
  w.cultures.must(g.cultureId).adherents = size
  w.languages.must(g.languageId).speakers = size
  w.religions.must(g.religionId).adherents = size
}

/** Two peoples who know of each other: they are on each other's maps and need no first contact. */
function acquaint(w: World, a: FounderGroup, b: FounderGroup): void {
  for (const [from, to] of [[a, b], [b, a]] as const) for (const band of from.bands) {
    const map = w.maps.must(band.mapId)
    if (!map.met?.includes(to.cultureId)) (map.met ??= []).push(to.cultureId)
    reveal(w, map.id, to.core, 1)
  }
}

/** Old enmity between two peoples lives in the people themselves: who they hate and what they remember. Returns how many carry it. */
function sowGrudges(w: World, rng: Rng, groups: FounderGroup[]): number {
  const p = w.people
  const adults = groups.map((g) => {
    const rows: number[] = []
    for (let r = 0; r < p.count; r++) if (p.culture[r] === g.cultureId && p.ageYears(r, w.tick) >= 16) rows.push(r)
    return rows
  })
  let grudges = 0
  adults.forEach((mine, i) => {
    const theirs = adults[(i + 1) % adults.length]!
    for (const r of mine) {
      if (!rng.chance(0.3)) continue
      const foe = p.id[rng.pick(theirs)]!
      const bitterness = rng.int(35, 75)
      p.relate(r, foe, 'enemy', -bitterness)
      p.remember(r, 'betrayal', -bitterness, w.tick - rng.int(4, 16), foe)
      grudges++
    }
  })
  return grudges
}

function recordFounderTraits(w: World): void {
  const p = w.people
  const sums = new Float64Array(N_TRAITS)
  for (let r = 0; r < p.count; r++) for (let t = 0; t < N_TRAITS; t++) sums[t]! += p.trait(r, t)
  for (let t = 0; t < N_TRAITS; t++) w.genetics.founderTraitMeans[t] = sums[t]! / Math.max(1, p.count)
}

/** Rolls starting human groups, places them, creates cultures, languages, beliefs, people; records w.scenario and a 'genesis' event. */
export function seedHumanity(w: World, rng: Rng): void {
  let roll = rollScenario(rng.fork('scenario'), w.config.maxPopulation)
  applyConditions(w, roll, rng.fork('climate'))
  const survey = surveyPlanet(w)
  if (roll.archetype.island && !hasIslandFor(survey.masses, survey.landCells, roll.people)) roll = { ...roll, archetype: MAINLAND_FALLBACK, layout: MAINLAND_FALLBACK.layout }

  const cores = chooseCores(w, survey, rng.fork('places'), roll.layout, roll.archetype.bias, roll.groups)
  const taken = new Set<number>(), names = new Set<string>()
  const groups: FounderGroup[] = []
  roll.groups.forEach((r, i) => {
    const gr = rng.fork(`group:${i}`)
    const g = createPeople(w, survey, gr, cores[i]!, r.people, r.kin, groups, names)
    settle(w, survey, gr.fork('settle'), g, r.people, roll.stores, taken, names)
    // Offshoots still know the people they left, unless they ended up out of reach.
    if (r.kin >= 0 && !r.stray) acquaint(w, g, groups[r.kin]!)
    groups.push(g)
  })
  let grudges = 0
  if (roll.archetype.feud && groups.length > 1) {
    acquaint(w, groups[0]!, groups[1]!)
    grudges = sowGrudges(w, rng.fork('grudges'), groups)
  }
  recordFounderTraits(w)

  const near = nearestNeighbours(w, survey, groups)
  const bands = groups.flatMap((g) => g.bands)
  const tenth = (x: number): number => Math.round(x * 10) / 10
  const hundredth = (x: number): number => Math.round(x * 100) / 100
  w.scenario = {
    title: scenarioTitle(w, survey, roll, groups, near, grudges),
    summary: scenarioSummary(w, survey, roll, groups, near, grudges),
    groups: groups.map((g, i) => ({ settlementId: g.bands[0]!.id, cell: g.bands[0]!.cell, population: g.population, note: groupNote(w, survey, groups, near, i) })),
    parameters: {
      archetype: roll.archetype.key, conditions: roll.condition.key, layout: roll.layout, peoples: groups.length, bands: bands.length, population: w.people.count,
      relatedPeoples: groups.filter((g) => g.kin >= 0).length, isolatedPeoples: near.filter((x) => x?.isolated).length, grudges,
      climateAnomalyC: tenth(roll.anomaly), co2ppm: Math.round(roll.co2), volcanicDimmingWm2: tenth(roll.aerosol),
      wildlifeMultiplier: hundredth(roll.game), plantMultiplier: hundredth(roll.plants), foodStoresSeasons: tenth(roll.stores),
    },
  }

  const eventId = emitEvent(w, {
    type: 'genesis', importance: 5, title: `${w.people.count} people in ${bands.length} ${bands.length === 1 ? 'band' : 'bands'} begin the history of ${w.meta.name}`,
    description: w.scenario.summary,
    cause: `Random roll from the world seed "${w.meta.seed}": scenario "${roll.archetype.key.replaceAll('_', ' ')}", conditions "${roll.condition.key.replaceAll('_', ' ')}"`,
    cell: bands[0]!.cell, people: bands.map((b) => b.founderId), settlements: bands.map((b) => b.id),
    consequences: groups.map((g) => `The ${g.name} live in ${g.bands.length === 1 ? 'one band' : `${g.bands.length} bands`}: ${g.bands.map((b) => b.name).join(', ')}`),
    data: w.scenario.parameters,
  })
  for (const g of groups) for (const tech of g.techs) {
    w.tech.first[TECH_INDEX[tech]] ??= { tick: w.tick, inventorId: 0, inventorName: 'unknown', settlementId: g.bands[0]!.id, civId: 0, how: 'known since before the first year', eventId }
  }
  const ctx = createContext(w)
  for (const b of bands) refreshMods(ctx, b)
  // Customs are described once people, places and crafts are there to be described.
  for (const g of groups) refreshCulture(w, w.cultures.must(g.cultureId))
}
