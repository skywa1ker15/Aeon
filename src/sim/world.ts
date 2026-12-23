import { DEATH_CAUSES, ENGINE_VERSION, N_GOODS, N_TECHS, N_TRAITS, SCHEMA_VERSION } from './constants.ts'
import { EntityTable } from './core/table.ts'
import { EventQueue } from './core/queue.ts'
import { PeopleStore } from './core/people.ts'
import { hashString, Rng } from './core/rng.ts'
import type { PhysicalRules, Planet, SimConfig, World } from './types.ts'
import { generateTerrain } from './worldgen/terrain.ts'
import { assignBiomes, buildRegions, computeClimateNormals, refreshWater, routeRivers } from './worldgen/hydrology.ts'
import { seedHumanity } from './worldgen/genesis.ts'
import { seedWildlife } from './systems/ecology.ts'
import { recount } from './engine.ts'
import { DEFAULT_CONFIG, DEFAULT_RULES } from './defaults.ts'

export { DEFAULT_CONFIG, DEFAULT_RULES }

export interface CreateWorldOptions {
  id: string
  name: string
  seed: string
  config?: Partial<SimConfig>
  rules?: Partial<PhysicalRules>
  onProgress?: (stage: string, done: number) => void
}

/** Deterministic: the same seed, config and rules always give the same world. */
export function createWorld(o: CreateWorldOptions): World {
  const seedHash = hashString(o.seed)
  const root = new Rng(seedHash)
  const config: SimConfig = { ...DEFAULT_CONFIG, ...o.config, rates: { ...DEFAULT_CONFIG.rates, ...o.config?.rates } }
  const rules: PhysicalRules = { ...DEFAULT_RULES, ...o.rules, overrides: [...(o.rules?.overrides ?? [])] }
  const report = o.onProgress ?? (() => {})

  report('Raising continents', 0.05)
  const planet: Planet = generateTerrain(config.gridLevel, root.fork('terrain'), rules)
  refreshWater(planet)
  report('Settling the climate', 0.35)
  computeClimateNormals(planet, rules, root.fork('climate'))
  routeRivers(planet)
  assignBiomes(planet)
  buildRegions(planet, root.fork('regions'))

  const cr = root.fork('climate-state')
  const w: World = {
    meta: { id: o.id, name: o.name, seed: o.seed, seedHash, schemaVersion: SCHEMA_VERSION, engineVersion: ENGINE_VERSION, parentWorldId: null },
    config, rules, tick: 0, planet,
    scenario: { title: '', summary: '', groups: [], parameters: {} },
    climate: { co2: cr.range(240, 300), anomaly: 0, cyclePhase: cr.next(), cycleAmplitude: cr.range(0.6, 2.2), aerosol: 0, oscillation: cr.range(-0.5, 0.5), iceVolume: 1 },
    hazards: new EntityTable(), species: new EntityTable(), people: new PeopleStore(), settlements: new EntityTable(), civs: new EntityTable(), cultures: new EntityTable(),
    languages: new EntityTable(), religions: new EntityTable(), ideologies: new EntityTable(), diseases: new EntityTable(), maps: new EntityTable(), relations: new EntityTable(),
    treaties: new EntityTable(), wars: new EntityTable(), armies: new EntityTable(), tradeRoutes: new EntityTable(), caravans: new EntityTable(),
    tech: { first: new Array(N_TECHS).fill(null), log: [], holders: new Uint16Array(N_TECHS) },
    genetics: {
      diversity: 0, traitMeans: new Float32Array(N_TRAITS), traitVariance: new Float32Array(N_TRAITS), founderTraitMeans: new Float32Array(N_TRAITS), fst: 0, effectivePopulation: 0,
      mtLines: 0, yLines: 0, nextLine: 1, populations: [], series: { tick: [], diversity: [], fst: [] },
    },
    economy: { worldOutput: 0, tradeVolume: 0, prices: new Float32Array(N_GOODS).fill(1), extracted: new Float64Array(N_GOODS), consumed: new Float64Array(N_GOODS), spoiled: new Float64Array(N_GOODS), series: { tick: [], output: [], trade: [], inequality: [] } },
    queue: new EventQueue(),
    history: { nextEventId: 1, pending: [], recent: [], landmarks: [], pendingDead: [], eras: [], keys: {} },
    stats: { step: 1, tick: [], population: [], births: [], deaths: [], settlements: [], civs: [], wars: [], techs: [], co2: [], temperature: [], forest: [], biodiversity: [], output: [], lifeExpectancy: [], literacy: [], urban: [] },
    ledger: { founders: 0, births: 0, deaths: 0, created: 0, removed: 0, deathsByCause: new Array(DEATH_CAUSES.length).fill(0), moves: 0 },
    interventions: [],
  }
  report('Releasing wildlife', 0.7)
  seedWildlife(w, root.fork('wildlife'))
  report('Placing the first people', 0.85)
  seedHumanity(w, root.fork('humanity'))
  recount(w)
  report('Done', 1)
  return w
}
