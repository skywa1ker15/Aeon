import { LOCI, N_BUILDINGS, N_MODS, N_NEEDS, N_OCCUPATIONS, TECH_WORDS, N_PERSONALITY, N_SKILLS, N_TRAITS, N_TECHS, N_GOODS, DEATH_CAUSES, TECH_INDEX, OCCUPATIONS } from '../src/sim/constants.ts'
import { EntityTable } from '../src/sim/core/table.ts'
import { EventQueue } from '../src/sim/core/queue.ts'
import { PeopleStore } from '../src/sim/core/people.ts'
import { getGrid } from '../src/sim/core/grid.ts'
import { bitSet } from '../src/sim/core/bitset.ts'
import { hashString, Rng } from '../src/sim/core/rng.ts'
import { DEFAULT_CONFIG, DEFAULT_RULES } from '../src/sim/defaults.ts'
import type { Planet, Settlement, World } from '../src/sim/types.ts'

/** Hand-made planet for isolated system tests: northern land, southern ocean, one river, mild climate. No worldgen. */
export function barePlanet(level = 4): Planet {
  const grid = getGrid(level)
  const n = grid.count
  const p: Planet = {
    grid, radiusKm: 1200, elevation: new Int16Array(n), seaLevel: 0, water: new Uint8Array(n), biome: new Uint8Array(n), plate: new Uint8Array(n), rock: new Uint8Array(n), stress: new Uint8Array(n),
    river: new Float32Array(n), downstream: new Int32Array(n).fill(-1), tempMean: new Int16Array(n), tempSwing: new Int16Array(n).fill(800), precip: new Uint16Array(n).fill(850),
    temp: new Int16Array(n), rain: new Uint16Array(n).fill(210), snow: new Uint8Array(n), moisture: new Float32Array(n).fill(0.55), vegetation: new Float32Array(n).fill(0.6), forest: new Float32Array(n).fill(0.35),
    soil: new Float32Array(n).fill(0.6), farmed: new Float32Array(n), pollution: new Float32Array(n), region: new Uint16Array(n), owner: new Uint32Array(n), settlementAt: new Uint32Array(n),
    regions: [], deposits: new EntityTable(), volcanoes: [], features: [],
  }
  const land: number[] = [], sea: number[] = []
  for (let c = 0; c < n; c++) {
    const dry = grid.pos[c * 3 + 1]! > -0.15
    p.elevation[c] = dry ? 200 + Math.round(120 * Math.abs(grid.pos[c * 3]!)) : -2500
    p.water[c] = dry ? 0 : 1
    p.biome[c] = dry ? 6 : 0
    const t = Math.round((28 - 40 * Math.abs(grid.pos[c * 3 + 1]!)) * 100)
    p.tempMean[c] = t
    p.temp[c] = t
    p.region[c] = dry ? 0 : 1
    ;(dry ? land : sea).push(c)
  }
  p.regions.push({ index: 0, cells: land, neighbors: [1], biome: 'temperate_forest', marine: false, habitat: 1 }, { index: 1, cells: sea, neighbors: [0], biome: 'ocean', marine: true, habitat: 1 })
  p.deposits.create((id) => ({ id, cell: land[10]!, kind: 'copper', initial: 5000, remaining: 5000, discovered: true }))
  return p
}

/** Same defaults as systems/settlements.newSettlement, kept local so tests load without any system. */
function camp(w: World, o: { name: string; cell: number; cultureId: number; languageId: number; religionId: number; mapId: number }): Settlement {
  const s = w.settlements.create((id) => ({
    id, name: o.name, kind: 'camp', cell: o.cell, mobile: false, destCell: -1, foundedTick: 0, endedTick: -1, endCause: '', founderId: 0, parentId: 0, civId: 0, occupierId: 0, besiegedBy: 0,
    cultureId: o.cultureId, languageId: o.languageId, religionId: o.religionId, population: 0, peakPopulation: 0,
    known: new Uint32Array(TECH_WORDS), recorded: new Uint32Array(TECH_WORDS), mods: new Float32Array(N_MODS).fill(1), buildings: new Uint16Array(N_BUILDINGS),
    stock: new Float32Array(N_GOODS), price: new Float32Array(N_GOODS).fill(1), produced: new Float32Array(N_GOODS), consumed: new Float32Array(N_GOODS), labor: new Float32Array(N_OCCUPATIONS),
    treasury: 0, inequality: 0, housing: 0.5, sanitation: 0.5, unrest: 0, prosperity: 0.4, foodSecurity: 1, waterSecurity: 1, mapId: o.mapId, hungerSeasons: 0, series: { tick: [], population: [], prosperity: [] },
  }))
  w.planet.settlementAt[o.cell] = s.id
  return s
}

/** Two mid-latitude settlements of `size` people each with families, one culture, language, religion each. No civs. */
export function bareWorld(o: { seed?: string; size?: number; level?: number; techs?: (keyof typeof TECH_INDEX)[] } = {}): World {
  const seed = o.seed ?? 'test'
  const seedHash = hashString(seed)
  const rng = new Rng(seedHash)
  const planet = barePlanet(o.level)
  const w: World = {
    meta: { id: 'test', name: 'Test', seed, seedHash, schemaVersion: 1, engineVersion: 'test', parentWorldId: null },
    config: { ...DEFAULT_CONFIG, gridLevel: o.level ?? 4, rates: { ...DEFAULT_CONFIG.rates } }, rules: { ...DEFAULT_RULES, overrides: [] }, scenario: { title: '', summary: '', groups: [], parameters: {} }, tick: 400, planet,
    climate: { co2: 280, anomaly: 0, cyclePhase: 0.2, cycleAmplitude: 1, aerosol: 0, oscillation: 0, iceVolume: 1 },
    hazards: new EntityTable(), species: new EntityTable(), people: new PeopleStore(), settlements: new EntityTable(), civs: new EntityTable(), cultures: new EntityTable(), languages: new EntityTable(), religions: new EntityTable(), ideologies: new EntityTable(),
    diseases: new EntityTable(), maps: new EntityTable(), relations: new EntityTable(), treaties: new EntityTable(), wars: new EntityTable(), armies: new EntityTable(), tradeRoutes: new EntityTable(), caravans: new EntityTable(),
    tech: { first: new Array(N_TECHS).fill(null), log: [], holders: new Uint16Array(N_TECHS) },
    genetics: { diversity: 0, traitMeans: new Float32Array(N_TRAITS), traitVariance: new Float32Array(N_TRAITS), founderTraitMeans: new Float32Array(N_TRAITS), fst: 0, effectivePopulation: 0, mtLines: 0, yLines: 0, nextLine: 100, populations: [], series: { tick: [], diversity: [], fst: [] } },
    economy: { worldOutput: 0, tradeVolume: 0, prices: new Float32Array(N_GOODS).fill(1), extracted: new Float64Array(N_GOODS), consumed: new Float64Array(N_GOODS), spoiled: new Float64Array(N_GOODS), series: { tick: [], output: [], trade: [], inequality: [] } },
    queue: new EventQueue(), history: { nextEventId: 1, pending: [], recent: [], landmarks: [], pendingDead: [], eras: [], keys: {} },
    stats: { step: 1, tick: [], population: [], births: [], deaths: [], settlements: [], civs: [], wars: [], techs: [], co2: [], temperature: [], forest: [], biodiversity: [], output: [], lifeExpectancy: [], literacy: [], urban: [] },
    ledger: { founders: 0, births: 0, deaths: 0, created: 0, removed: 0, deathsByCause: new Array(DEATH_CAUSES.length).fill(0), moves: 0 }, interventions: [],
  }
  w.species.create((id) => ({
    id, name: 'Plains deer', guild: 'grazer', parentId: 0, originTick: 0, extinctTick: -1, marine: false, bodyMassKg: 90, prey: [], biomes: ['temperate_forest', 'grassland'], tempMin: -20, tempMax: 32, growth: 0.35, mobility: 0.5, aggression: 0.1,
    domesticable: true, domesticatedTick: -1, pop: Float32Array.from([40000, 0]), look: { bodyPlan: 'quadruped', size: 1, color: 0x8a6b4a, accent: 0xd8c7a8, horns: 0.6, tail: 0.2, mane: 0 },
  }))
  const g = planet.grid
  const cells = [0, 1].map((k) => {
    let best = 0, bd = Infinity
    for (let c = 0; c < g.count; c++) { const d = Math.abs(g.lat[c]! - 0.6) + Math.abs(g.lon[c]! - (0.2 + k * 0.35)); if (d < bd) { bd = d; best = c } }
    return best
  })
  const size = o.size ?? 60
  cells.forEach((cell, k) => {
    const name = ['Oru', 'Teva'][k]!
    const culture = w.cultures.create((id) => ({ id, name, parentId: 0, foundedTick: 0, endedTick: -1, axes: new Float32Array(10).fill(0.5), color: 0x8899aa, art: '', music: '', architecture: '', cuisine: '', clothing: '', customs: [], celebrations: [], philosophy: '', morals: '', style: { roof: 'thatch', wall: 0xa08060, trim: 0x604020, cloth: 0x7a5a3a, clothAccent: 0xc09050, ornament: 0.3 }, adherents: size }))
    const language = w.languages.create((id) => ({ id, name, familyId: id, parentId: 0, foundedTick: 0, endedTick: -1, consonants: ['t', 'r', 'n', 'k'], vowels: ['a', 'e', 'o'], syllables: ['CV', 'CVC'], lexicon: {}, grammar: { order: 'SOV', cases: 2, tones: 0, plural: 'ka', adjective: 'before', politeness: false }, script: null, dialects: [], changes: [], speakers: size }))
    const religion = w.religions.create((id) => ({ id, name, parentId: 0, foundedTick: 0, endedTick: -1, kind: 'animism', founderId: 0, deities: [], creation: '', myths: [], rituals: [], tenets: [], zeal: 0.4, tolerance: 0.6, hierarchy: 0.2, leaderId: 0, institution: '', sacredCells: [], adherents: size }))
    const map = w.maps.create((id) => ({ id, cells: new Uint32Array(Math.ceil(g.count / 32)), count: 0, ores: [] }))
    const s = camp(w, { name: name + 'n', cell, cultureId: culture.id, languageId: language.id, religionId: religion.id, mapId: map.id })
    s.stock[0] = size * 2
    for (const t of o.techs ?? ['fire', 'stone_tools', 'hafting', 'shelter']) bitSet(s.known, TECH_INDEX[t])
    const p = w.people
    for (let i = 0; i < size; i++) {
      const r = p.add()
      const age = i < size * 0.35 ? rng.int(0, 15) : rng.int(16, 60)
      p.sex[r] = i % 2 === 0 ? 0 : 1
      p.bornTick[r] = w.tick - age * 4 - rng.int(0, 3)
      p.settlement[r] = s.id; p.birthSettlement[r] = s.id; p.culture[r] = culture.id; p.language[r] = language.id; p.religion[r] = religion.id
      p.mtLine[r] = i + 1; p.yLine[r] = p.sex[r] ? i + 1 : 0
      for (let j = 0; j < LOCI * 2; j++) p.genome[r * LOCI * 2 + j] = Math.max(0, Math.min(255, Math.round(rng.normal(128, 40))))
      for (let j = 0; j < N_TRAITS; j++) p.traits[r * N_TRAITS + j] = Math.max(0, Math.min(255, Math.round(rng.normal(128, 28))))
      for (let j = 0; j < N_PERSONALITY; j++) p.personality[r * N_PERSONALITY + j] = Math.max(0, Math.min(255, Math.round(rng.normal(128, 38))))
      for (let j = 0; j < N_NEEDS; j++) p.needs[r * N_NEEDS + j] = 200
      for (let j = 0; j < N_SKILLS; j++) p.skills[r * N_SKILLS + j] = age > 14 ? rng.int(20, 140) : rng.int(0, 20)
      p.occupation[r] = age < 14 ? OCCUPATIONS.indexOf('child') : OCCUPATIONS.indexOf('forager')
      p.health[r] = 0.9; p.status[r] = 0.3; p.wealth[r] = rng.range(0, 3)
      p.knowledge.set(s.known, r * 4)
      p.given[r] = ['Ana', 'Tor', 'Eka', 'Ran', 'Ote', 'Nare'][i % 6]! + i
      p.family[r] = name + 'k'
      w.ledger.founders++
    }
    // Couples and children
    const rows = Array.from({ length: size }, (_, i) => p.count - size + i)
    const women = rows.filter((r) => p.sex[r] === 0 && p.ageYears(r, w.tick) >= 18), men = rows.filter((r) => p.sex[r] === 1 && p.ageYears(r, w.tick) >= 18)
    for (let i = 0; i < Math.min(women.length, men.length); i += 1) { p.spouse[women[i]!] = p.id[men[i]!]!; p.spouse[men[i]!] = p.id[women[i]!]! }
    for (const r of rows) if (p.ageYears(r, w.tick) < 16) {
      const m = women.find((x) => p.ageYears(x, w.tick) - p.ageYears(r, w.tick) > 17 && p.spouse[x]! > 0 && p.children[x]! < 5)
      if (m === undefined) continue
      p.mother[r] = p.id[m]!; p.father[r] = p.spouse[m]!; p.children[m]!++
      const f = p.row(p.spouse[m]!)
      if (f >= 0) p.children[f]!++
    }
  })
  for (const s of w.settlements) s.population = s.peakPopulation = size
  return w
}
