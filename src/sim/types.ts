import type { EntityTable } from './core/table.ts'
import type { EventQueue } from './core/queue.ts'
import type { PeopleStore } from './core/people.ts'
import type { Grid } from './core/grid.ts'
import type { Rng } from './core/rng.ts'
import type {
  Biome, CivKind, DeathCause, DepositKind, EventType, Good, GovernmentKind, HazardKind, Law, SettlementKind, WarGoal,
} from './constants.ts'

/** Everything here is plain data (numbers, strings, arrays, objects, typed arrays) plus the
 * containers EntityTable, EventQueue and PeopleStore. The persistence codec saves any such
 * structure, so adding a field needs no codec work. Never store functions, Dates, Maps or Sets. */
export interface World {
  meta: WorldMeta
  config: SimConfig
  rules: PhysicalRules
  scenario: Scenario
  tick: number
  planet: Planet
  climate: ClimateState
  hazards: EntityTable<Hazard>
  species: EntityTable<Species>
  people: PeopleStore
  settlements: EntityTable<Settlement>
  civs: EntityTable<Civ>
  cultures: EntityTable<Culture>
  languages: EntityTable<Language>
  religions: EntityTable<Religion>
  ideologies: EntityTable<Ideology>
  diseases: EntityTable<Disease>
  maps: EntityTable<KnowledgeMap>
  relations: EntityTable<Relation>
  treaties: EntityTable<Treaty>
  wars: EntityTable<War>
  armies: EntityTable<Army>
  tradeRoutes: EntityTable<TradeRoute>
  caravans: EntityTable<Caravan>
  tech: TechState
  genetics: GeneticsState
  economy: EconomyState
  queue: EventQueue
  history: HistoryState
  stats: StatSeries
  ledger: PopulationLedger
  /** Every owner intervention, forever. */
  interventions: Intervention[]
  /** Parties in the field, event ids of world and people firsts, and what flies above the air. Written by exploration; absent until first used. */
  exploration?: { nextId: number; parties: Expedition[]; firsts: Record<string, number>; space?: SpaceProgramme[] }
}

export interface WorldMeta {
  id: string
  name: string
  /** Text seed; hashed to 32 bits for generation. Permanent. */
  seed: string
  seedHash: number
  schemaVersion: number
  engineVersion: string
  /** Set for duplicates and imports. */
  parentWorldId: string | null
  /**
   * Raised by the runner when the simulation failed at a season it could not get past. It is part of every random draw
   * from then on, so the world takes another course there and still replays exactly. Missing in nearly every world.
   */
  detour?: number
}

export interface SimConfig {
  /** Geodesic subdivision level. 6 in production, 4 in tests. */
  gridLevel: number
  /** Simulated years per scheduled run (every three real hours). */
  yearsPerCycle: number
  /** Safety limits for one run. */
  maxYearsPerRun: number
  maxRunSeconds: number
  /** Workload governor: density stress and fertility limits rise as the living population nears this. */
  maxPopulation: number
  /** Multipliers the owner may tune; all default 1. */
  rates: {
    discovery: number; mutation: number; fertility: number; mortality: number; hazards: number; disease: number
    conflict: number; migration: number; culturalDrift: number; ecology: number
  }
}

/** Physical constants of this world. `overrides` lists the ones the owner changed and when. */
export interface PhysicalRules {
  /** 1 for the rules a world begins with; every command that changes a rule or rate raises it by one. */
  version: number
  /** m/s^2. Affects height selection, building, flight and accident rates. */
  gravity: number
  /** Relative to Earth's sun, 1 = same. */
  solarConstant: number
  /** Degrees. Drives seasons. */
  axialTilt: number
  /** Global offset in degrees C on top of everything else. */
  temperatureOffset: number
  /** Multiplies rainfall. */
  rainfall: number
  /** Multiplies plant growth. */
  photosynthesis: number
  /** Warming per CO2 doubling, degrees C. */
  climateSensitivity: number
  /** Multiplies volcanic and seismic activity. */
  geologicalActivity: number
  /** Changes made by the owner, oldest first. `version` is the version of the rules that each one led to. */
  overrides: { rule: string; from: number; to: number; tick: number; interventionId: number; version?: number }[]
}

export interface Scenario {
  title: string
  /** Plain-language account of the generated starting conditions. */
  summary: string
  groups: { settlementId: number; cell: number; population: number; note: string }[]
  /** The numbers that were rolled. */
  parameters: Record<string, number | string>
}

// ───────────────────────── planet
export interface Planet {
  grid: Grid
  radiusKm: number
  /** Metres relative to the original sea level. */
  elevation: Int16Array
  /** Metres. Ice, warming and god mode move it. */
  seaLevel: number
  /** WATER_* code. Derived from elevation, seaLevel and lakes by worldgen/hydrology.refreshWater. */
  water: Uint8Array
  biome: Uint8Array
  plate: Uint8Array
  rock: Uint8Array
  /** 0..255 tectonic stress; quakes and volcanoes follow it. */
  stress: Uint8Array
  /** Normal river discharge, 0 = no river, about 1 = stream, 100+ = great river. What a river carries now is environment-weather's riverFlow. */
  river: Float32Array
  /** Next cell downstream, -1 = none. */
  downstream: Int32Array
  /** Annual mean temperature (0.01 C) and half the seasonal swing (0.01 C) from climate normals. */
  tempMean: Int16Array
  tempSwing: Int16Array
  /** Normal rainfall, mm per year. */
  precip: Uint16Array
  /** This season: temperature (0.01 C), rain (mm), snow cover 0..255. */
  temp: Int16Array
  rain: Uint16Array
  snow: Uint8Array
  /** 0..1 dynamic layers. */
  moisture: Float32Array
  vegetation: Float32Array
  forest: Float32Array
  soil: Float32Array
  farmed: Float32Array
  pollution: Float32Array
  /** Ecoregion index per cell. */
  region: Uint16Array
  /** Civ id owning the cell, 0 = none. Written only by civilization.recomputeTerritory. */
  owner: Uint32Array
  /** Settlement id on the cell, 0 = none (bands included). */
  settlementAt: Uint32Array
  regions: Region[]
  deposits: EntityTable<Deposit>
  volcanoes: { cell: number; name: string; vigor: number; lastEruptionTick: number }[]
  features: GeoFeature[]
  /** Allegiances changed since `owner` was last computed. */
  ownerStale?: boolean
  /** Springs and lakes made by the owner. They return whenever the land is reshaped. */
  imposed?: { springs: { cell: number; flow: number }[]; lakes: number[] }
}
export interface Region {
  index: number
  cells: number[]
  neighbors: number[]
  biome: Biome
  marine: boolean
  /** 0..1 carrying-capacity health of the habitat. */
  habitat: number
  /** Ecology's survey of the region: climate, plant cover, damage, hunting. Layout in systems/ecology/regions.ts. */
  eco?: Float32Array
  /** Event id of the habitat_loss it has not recovered from, 0 or absent = none. */
  lossEvent?: number
  /** Share of the plants within reach that wild herds take beyond what ordinary herds do; below 0 where few are left to graze. Written by ecology, read by the weather's plant growth. */
  grazed?: number
}
export interface Deposit { id: number; cell: number; kind: DepositKind; initial: number; remaining: number; /** Found by anyone, ever. Who knows of it is on each KnowledgeMap. */ discovered: boolean }
export interface GeoFeature {
  kind: 'continent' | 'island' | 'ocean' | 'sea' | 'lake' | 'river' | 'mountains' | 'desert' | 'forest' | 'peak' | 'volcano'
  /** Name given by the first culture that mapped it; '' until then. */
  name: string
  cell: number
  size: number
  namedByCulture: number
}
export interface ClimateState {
  co2: number
  /** Global mean anomaly vs worldgen baseline, C. */
  anomaly: number
  /** Slow natural cycle phase 0..1 and its amplitude in C. */
  cyclePhase: number
  cycleAmplitude: number
  /** Volcanic dimming in W/m2, decays. */
  aerosol: number
  /** El Nino like oscillation -1..1. */
  oscillation: number
  iceVolume: number
  /** Working memory of the environment system: oscillation speed, sea level at the last coastline update, last announced
   * climate stage, total forest (cell equivalents), and how many ppm of today's CO2 came from each source (`imposed`: set by the owner, may be negative). */
  dynamics?: { oscillationRate: number; coastLevel: number; stage: number; forest: number; volcanoes: number; clearing: number; burning: number; imposed?: number }
  /** Weather record kept by disasters: per region and season (stride 4) the 30-year normal rain and temperature, the last four seasons of rain, and per region the usual size of temperature swings, last season's snow and the run of dry seasons. `flow` is the water rivers carried over the last year against their normal discharge (1 = normal), per region; read it through riverFlow. `sites` are the cells read, three per region, -1 at sea. */
  record?: { flow?: Float32Array; seasons: number; rain: Float32Array; temp: Float32Array; lastRain: Float32Array; lastTemp: Float32Array; tempSpread: Float32Array; snow: Float32Array; dry: Uint8Array; sites: Int32Array }
  /** Regional weather set by the owner, already contained in the normals of its cells. */
  imposed?: ImposedWeather[]
}
/** A weather regime set by the owner. The amounts added to `precip` and `tempMean` are kept so that they can be taken out again. */
export interface ImposedWeather { cells: Uint32Array; rain: number; warmer: number; sinceTick: number; untilTick: number; eventId: number; place: string; rainAdded: Int32Array; tempAdded: Int16Array }
/** An active natural event. Finished ones are removed after their consequences are applied. */
export interface Hazard {
  id: number; kind: HazardKind; cell: number; cells: number[]; startTick: number; endTick: number
  /** 0..1 */
  severity: number
  eventId: number
  name: string
  /** Running account for lasting effects and the closing line. `imposed` hazards last until endTick whatever the weather does. */
  tally?: { imposed: boolean; deaths: number; homes: number; food: number; people: number }
}

// ───────────────────────── life
export type Guild = 'grazer' | 'browser' | 'omnivore' | 'predator' | 'apex' | 'scavenger' | 'decomposer' | 'small_mammal' | 'bird' | 'fish' | 'sea_mammal' | 'plankton' | 'insect'
export interface Species {
  id: number
  name: string
  guild: Guild
  parentId: number
  originTick: number
  /** -1 while alive */
  extinctTick: number
  marine: boolean
  bodyMassKg: number
  /** Species ids eaten; empty = lives on vegetation, plankton or detritus. */
  prey: number[]
  biomes: Biome[]
  tempMin: number
  tempMax: number
  /** Yearly per-capita growth at low density. */
  growth: number
  mobility: number
  /** 0..1 */
  aggression: number
  domesticable: boolean
  domesticatedTick: number
  /** Individuals per region (index = region.index). */
  pop: Float32Array
  /** For the renderer. bodyPlan picks the mesh family; colours are 0xRRGGBB. */
  look: { bodyPlan: 'quadruped' | 'cat' | 'bear' | 'bird' | 'fish' | 'whale' | 'rodent' | 'reptile' | 'insect'; size: number; color: number; accent: number; horns: number; tail: number; mane: number }
  /** What has been killing it lately, by cause. Layout in systems/ecology/regions.ts. */
  losses?: Float32Array
  /** Its largest cut-off population: a region inside it and when the separation was first seen. */
  isolated?: { region: number; sinceTick: number }
}

export interface Disease {
  id: number
  name: string
  parentId: number
  emergedTick: number
  /** -1 while circulating or dormant */
  extinctTick: number
  /** Species it jumped from, or 0. */
  reservoirSpecies: number
  transmission: 'air' | 'water' | 'contact' | 'vector'
  /** Expected infections per case per season in a dense susceptible group. */
  contagion: number
  /** Chance that an untreated average case dies. */
  lethality: number
  /** Seasons infectious. */
  duration: number
  /** Seasons of immunity after recovery; 9999 = lifelong. */
  immunity: number
  /** Techs that reduce it are derived from transmission. */
  symptoms: string
  cases: number
  totalCases: number
  totalDeaths: number
  eventId: number
  /** Settlements where it circulates now, with real counts. Removed when the last case there is over. */
  outbreaks?: {
    settlementId: number; startTick: number; current: number; peak: number; cases: number; deaths: number
    /** Event that announced it as an epidemic, 0 while minor. */
    eventId: number
    /** Settlement it was carried from, 0 = arose here. */
    fromId: number
    how: string; causes: number[]; quarantined: boolean; peaked: boolean
  }[]
  /** The present run of linked outbreaks, from first case to last. `reached` counts outbreaks, so a place struck twice counts twice; `firstId` is the settlement `eventId` is about. */
  wave?: { startTick: number; cases: number; deaths: number; reached: number; eventId: number; pandemicId: number; firstId?: number }
  lastCaseTick?: number
  /** People ever inoculated or vaccinated against it. */
  vaccinated?: number
  /** Settlements it was last seen in, latest last, at most 12, and the civs that ran campaigns against it: where its end belongs in the record. */
  places?: number[]
  fought?: number[]
}

// ───────────────────────── society
export interface Settlement {
  id: number
  name: string
  kind: SettlementKind
  cell: number
  /** Bands move with the food; permanent places do not. */
  mobile: boolean
  destCell: number
  /** Stages a band has already spent on the next cell of its way, where the ground is too hard to cross in one. */
  march?: number
  foundedTick: number
  /** -1 while inhabited */
  endedTick: number
  endCause: string
  founderId: number
  parentId: number
  civId: number
  /** Civ holding it by force, or 0. */
  occupierId: number
  /** War id of an active siege, or 0. */
  besiegedBy: number
  cultureId: number
  languageId: number
  religionId: number
  /** Cached; equals the number of living residents after every tick. */
  population: number
  peakPopulation: number
  /** Techs practised by at least one resident. */
  known: Uint32Array
  /** Techs preserved in writing here. */
  recorded: Uint32Array
  mods: Float32Array
  buildings: Uint16Array
  stock: Float32Array
  price: Float32Array
  produced: Float32Array
  consumed: Float32Array
  /** Effective worker-seasons per occupation this tick, written by behaviour. */
  labor: Float32Array
  treasury: number
  /** 0..1 Gini of resident wealth. */
  inequality: number
  /** 0..1 */
  housing: number
  sanitation: number
  unrest: number
  prosperity: number
  /** Food available / food needed over the coming year; 1 = just enough. */
  foodSecurity: number
  waterSecurity: number
  mapId: number
  /** Consecutive seasons of hunger. */
  hungerSeasons: number
  /** Settlement-level history for charts, one sample per 5 years, thinned to 200. */
  series: { tick: number[]; population: number[]; prosperity: number[] }
  /** Local variant of the culture axes. Cultures are averages of these; isolation lets them drift apart. */
  folkways?: Float32Array
  /** Tick when the community reached its present cell. Missing = since founding. */
  arrivedTick?: number
  /** Construction in progress: BUILDINGS index and worker-seasons already put in. */
  works?: { building: number; labor: number } | null
  /** Economy's running accounts: food gathered in each of the last four seasons as a share of need, smoothed yearly output in units of food now and at the last yearly reckoning, and the event id of a famine still going on (0 = none). */
  accounts?: { yields: number[]; output: number; lastOutput: number; famineId: number; /** What each occupation earned over the last year, smoothed. */ earned?: Float32Array; /** 0..1 how much of the warmth this season called for was missing for want of wood and coal. */ cold?: number; /** Food is dear at the market, and that has been noticed. */ dear?: boolean }
  /** Main second language and the 0..1 share of residents who can use it. Written by language. */
  secondLanguage?: { languageId: number; share: number }
}

export interface Government {
  kind: GovernmentKind
  sinceTick: number
  /** 0..1 */
  legitimacy: number
  corruption: number
  stability: number
  taxRate: number
  /** Seasons between leadership contests; 0 = for life. */
  term: number
  nextContestTick: number
  succession: 'elder' | 'heir' | 'election' | 'council' | 'strength' | 'clergy' | 'merit'
}
export interface Faction { id: number; name: string; ideologyId: number; leaderId: number; support: number; aim: string; radical: number }
export interface Institution { kind: 'council' | 'court' | 'army' | 'school' | 'university' | 'church' | 'bank' | 'hospital' | 'guild' | 'bureaucracy' | 'academy' | 'parliament' | 'space_agency'; name: string; foundedTick: number; settlementId: number; strength: number }
export interface Civ {
  id: number
  name: string
  /** Adjective: "Tarvi" in "the Tarvi people". */
  demonym: string
  kind: CivKind
  /** 0xRRGGBB, distinct from neighbours at creation. */
  color: number
  foundedTick: number
  endedTick: number
  endCause: string
  parentId: number
  /** Civ this one pays tribute to, or 0. */
  overlordId: number
  capitalId: number
  cultureId: number
  languageId: number
  religionId: number
  ideologyId: number
  government: Government
  leaderId: number
  /** Everyone who has led it, oldest first. After 100 reigns the founder and the latest rulers stay and `leadersForgotten` counts the rest. */
  leadersForgotten?: number
  leaders: { personId: number; name: string; fromTick: number; toTick: number; how: string; end: string; /** Mother and father ids, so that brothers and sisters can inherit. */ parents?: [number, number]; /** Adult who rules while the leader is under 16. */ regentId?: number }[]
  laws: { law: Law; sinceTick: number }[]
  /** Last year it had anything to do with another civ, how, and with whom. */
  touch?: { tick: number; how: 'border' | 'route' | 'people' | 'war' | 'tribute'; civId: number }
  /** Set while it has been without border, trade, guests, bond or war for a generation, with the reason. */
  isolated?: { tick: number; cause: string; eventId: number }
  /** Faith and creed forced on the state by a lost war, which it may not give up before `untilTick`. */
  imposed?: { religionId: number; ideologyId: number; untilTick: number; eventId: number }
  institutions: Institution[]
  factions: Faction[]
  treasury: number
  currency: { name: string; sinceTick: number; inflation: number; /** What goods that cost 1 when the present coinage began cost now. */ level?: number } | null
  /** Cached yearly from member settlements. */
  population: number
  area: number
  known: Uint32Array
  mapId: number
  militaryStrength: number
  soldiers: number
  warWeariness: number
  /** Annual output in food-equivalents and its yearly change. */
  output: number
  growth: number
  /** 0 none .. 1 full crisis. Written by politics only. */
  crisis: number
  /** 0..1 economic part of a crisis: falling output, hunger, inflation, unpaid soldiers. Written by economy. */
  strain?: number
  series: { tick: number[]; population: number[]; area: number[]; output: number[]; tech: number[]; stability: number[] }
}

export interface Culture {
  id: number; name: string; parentId: number; foundedTick: number; endedTick: number
  /** CULTURE_AXES order, 0..1 */
  axes: Float32Array
  color: number
  /** Generated descriptions, each grounded in axes, environment and technology. */
  art: string; music: string; architecture: string; cuisine: string; clothing: string
  /** eventId is set when the celebration remembers a recorded event. */
  customs: string[]; celebrations: { name: string; season: number; about: string; eventId?: number }[]
  philosophy: string; morals: string
  /** For the renderer. */
  style: { roof: 'thatch' | 'flat' | 'gable' | 'dome' | 'tiered' | 'conical'; wall: number; trim: number; cloth: number; clothAccent: number; ornament: number }
  adherents: number
  /** Best-known works by real people, at most 24. */
  works?: { title: string; form: string; personId: number; by: string; tick: number; settlementId: number; eventId: number; merit: number }[]
  /** Latest golden age; endTick is -1 while it lasts. */
  goldenAge?: { sinceTick: number; endTick: number; eventId: number; settlementId: number }
  /** Axes as they stood when the last shift was recorded. */
  recordedAxes?: Float32Array
}
export interface Language {
  id: number; name: string; familyId: number; parentId: number; foundedTick: number; endedTick: number
  consonants: string[]; vowels: string[]
  /** Syllable shapes such as "CV", "CVC". */
  syllables: string[]
  /** Concept -> word. */
  lexicon: Record<string, string>
  grammar: { order: string; cases: number; tones: number; plural: string; adjective: 'before' | 'after'; politeness: boolean }
  /** Writing system or null. */
  script: { kind: 'logographic' | 'syllabary' | 'alphabet' | 'abjad'; name: string; sinceTick: number } | null
  dialects: { name: string; settlementId: number; divergence: number }[]
  /** Ordered sound changes since the parent language, human-readable. */
  changes: string[]
  speakers: number
  /** Which syllable carries the stress. */
  stress?: 'initial' | 'penultimate' | 'final'
  /** Settlement whose speech is the standard that dialects are measured against. */
  standardId?: number
  /** Concept -> id of the language the word was borrowed from. */
  loans?: Record<string, number>
  /** Composed names -> literal meaning, such as "Taruvel" -> "white river". */
  nameMeanings?: Record<string, string>
  /** Goes up whenever the lexicon changes. */
  revision?: number
}
export interface Religion {
  id: number; name: string; parentId: number; foundedTick: number; endedTick: number
  kind: 'animism' | 'ancestor' | 'polytheism' | 'monotheism' | 'dualism' | 'philosophy' | 'nature'
  founderId: number
  deities: { name: string; domain: string }[]
  creation: string; myths: string[]; rituals: string[]; tenets: string[]
  /** 0..1 */
  zeal: number; tolerance: number; hierarchy: number
  leaderId: number
  institution: string
  /** `visitors` went there in the last full year; `arriving` is the count of the year still running. */
  sacredCells: { cell: number; name: string; why: string; visitors?: number; arriving?: number }[]
  adherents: number
  /** Founding event, settlement of its leader or largest following, and the most followers it ever had. */
  eventId?: number; seatId?: number; peakAdherents?: number
}
export interface Ideology { id: number; name: string; foundedTick: number; endedTick: number; parentId: number; axes: Float32Array; founderId: number; summary: string; adherents: number; /** Settlement where most followers live, or last lived. */ homeId?: number }

/** A shared geographic understanding: one per civ, or per independent settlement. */
export interface KnowledgeMap {
  id: number
  /** Bitset over cells. */
  cells: Uint32Array
  count: number
  /** Culture ids of other peoples met so far. */
  met?: number[]
  /** Ids of the deposits these people know of, ascending. A deposit found by strangers is not among them until somebody tells or finds it again. */
  ores?: number[]
}
/** A party in the field. The scheduled "exploration:return" event decides who comes back and what they learned. */
export interface Expedition {
  id: number
  leaderId: number
  /** Person ids, leader included. */
  members: number[]
  settlementId: number
  purpose: 'land' | 'riches' | 'peoples' | 'wonder' | 'circumnavigation'
  mode: 'land' | 'sea' | 'air'
  departTick: number
  returnTick: number
  /** Cells in travel order from home to the farthest point; a circumnavigation ends at home. */
  path: number[]
  /** Food carried / food needed, 0..1 */
  supplies: number
  /** Seaworthiness of the craft: 0.35 raft (all a land party has) .. 1 ship .. 8 aircraft. */
  quality: number
  leaderName: string
  /** Why they went, and the departure event or the hardship that drove them out. */
  cause: string
  causes: number[]
}

/** What one spaceport has sent above the air. One entry per town that has built one, for as long as the town lives. */
export interface SpaceProgramme {
  /** Settlement of the spaceport. */
  homeId: number
  /** Event of its completion, of the latest satellite launch and of the latest accident with a crew; 0 = none known. */
  portEventId: number
  satelliteEventId: number
  accidentEventId: number
  /** Rockets that left the ground, flights with people that came back, and the people who did not. */
  launches: number
  flights: number
  lost: number
  /** Ticks at which each satellite now working will fall silent. */
  satellites: number[]
  /** No crew flies before this tick. */
  groundedUntil: number
  station: Station | null
}
/** A crewed station in orbit. It lives on what its home sends up. */
export interface Station {
  name: string
  eventId: number
  builtTick: number
  /** Ids of the people aboard, commander first. They stay residents of their home but take no part in its life. */
  crew: number[]
  crewSince: number
  /** Seasons that the air, food and spare parts aboard will last. */
  supplies: number
  /** Why the last supply rocket did not arrive, '' while all is well, and the events behind that. */
  trouble: string
  troubleCauses: number[]
  /** Techs whose workings are kept aboard. */
  archive: Uint32Array
}

export interface Relation {
  id: number; a: number; b: number
  /** -100..100 */
  opinion: number
  /** 0..100 */
  tension: number; trust: number; trade: number
  contactTick: number
  atWar: number
  rivalry: boolean
  lastReason: string
  /** What the two peoples hold for or against each other; fades over 60 years. `against` = civ blamed, 0 = nobody. */
  memories?: { tick: number; kind: 'incident' | 'war' | 'breach' | 'marriage' | 'refusal' | 'hunger' | 'rivalry'; opinion: number; reason: string; eventId: number; against: number }[]
  /** The last word each side had from a spy about the other's forces: `by` = civ that knows, and the event of it (0 when none is recorded). */
  intel?: { by: number; tick: number; eventId: number }[]
}
export interface Treaty { id: number; kind: 'peace' | 'alliance' | 'trade' | 'non_aggression' | 'border' | 'vassalage' | 'research' | 'embargo'; members: number[]; name: string; signedTick: number; expiresTick: number; endedTick: number; terms: string[]; eventId: number }
export interface War {
  id: number; name: string; goal: WarGoal
  kind: 'interstate' | 'civil' | 'rebellion' | 'revolution' | 'separatist' | 'raid'
  attackers: number[]; defenders: number[]
  startTick: number; endTick: number
  /** -100 (defender winning) .. 100 */
  score: number
  casualties: { attackers: number; defenders: number; civilians: number }
  battles: { tick: number; cell: number; name: string; winner: number; losses: [number, number]; eventId: number }[]
  outcome: string
  /** Who had the better of it, once it is over; missing while it is fought and when neither had. */
  victor?: 'attackers' | 'defenders'
  causeEventId: number
  eventId: number
  /** 0 conventional .. 1 fully guerrilla */
  guerrilla: number
  /** Soldiers lost to hunger, cold, disease and shipwreck on campaign: attackers, defenders. Not part of `casualties`. */
  campaignDeaths?: [number, number]
  /** Ores the attackers went to war for because they have none of their own. */
  prize?: (DepositKind & Good)[]
}
export interface Army { id: number; civId: number; warId: number; name: string; commanderId: number; soldiers: number[]; cell: number; targetCell: number; path: number[]; homeId: number; supplies: number; morale: number; training: number; state: 'mustering' | 'marching' | 'besieging' | 'occupying' | 'returning' | 'guerrilla'; /** Share of soldiers with made weapons 0..1, size when last raised, and tick of the last change of state. */ equipment?: number; raised?: number; stateTick?: number }

export interface TradeRoute { id: number; from: number; to: number; path: number[]; /** Rolling yearly value. */ volume: number; goods: number[]; openedTick: number; closedTick: number; bySea: boolean; blockedBy: number }
export interface Caravan { id: number; routeId: number; good: number; amount: number; departTick: number; arriveTick: number; from: number; to: number; traderId: number }

export interface TechState {
  /** Index = tech. First discovery ever; null when never discovered. */
  first: ({ tick: number; inventorId: number; inventorName: string; settlementId: number; civId: number; how: string; eventId: number } | null)[]
  /** Every independent discovery, rediscovery and total loss. */
  log: { tech: number; tick: number; settlementId: number; civId: number; personId: number; how: string; eventId: number }[]
  /** Settlements currently practising each tech. */
  holders: Uint16Array
}
export interface GeneticsState {
  /** Mean expected heterozygosity 0..1, mean trait values, Fst between major settlement clusters. */
  diversity: number
  traitMeans: Float32Array
  traitVariance: Float32Array
  founderTraitMeans: Float32Array
  fst: number
  effectivePopulation: number
  mtLines: number
  yLines: number
  nextLine: number
  /** `inflow` = share of the people's genes that came from other peoples within a generation, `isolation` = share of its own variety that so much exchange leaves separate, `divergence` = mean Fst from the others. */
  populations: { cultureId: number; size: number; diversity: number; divergence: number; isolation: number; inflow: number }[]
  series: { tick: number[]; diversity: number[]; fst: number[] }
  /** The wider record, a row every five years or more. `traits[t]` = mean inherited value of trait t, `roots[t]` = what the same people would have inherited had nothing changed since their founding peoples. */
  record?: { tick: number[]; effective: number[]; mtLines: number[]; inflow: number[]; isolation: number[]; traits: number[][]; roots: number[][] }
  /** Halves of a genome handed to children, by the people of the child and of the parent. Fades over a generation. */
  descent?: { child: number; parent: number; halves: number }[]
  /** Tick of the last human death. */
  extinctTick?: number
  /** Peoples whose last member is gone: `heirs` living people carried a mother or father line of theirs then. */
  gone?: { cultureId: number; name: string; tick: number; peak: number; peakTick: number; heirs: number }[]
  /** Working memory of the genetics system, filled on its first run. */
  memory?: {
    startTick: number
    /** Change of each trait along lines of descent when an event last told of it. */
    reported: Float32Array
    /** Standard deviation of the inherited values among the founders. */
    spread: Float32Array
    /** Breeding population every 5 years, newest last. */
    breeders: number[]
    /** Recent largest size per culture (0 = all people) and the settlements it lived in then. */
    peaks: { cultureId: number; size: number; tick: number; homes: number[] }[]
    /** Founding peoples that `people.ancestry` refers to by position: share of all descent at first and when last reported, and mean inherited value per trait. */
    stocks?: { cultureId: number; name: string; tick: number; share: number; told: number; base: Float32Array }[]
    /** When the shares of descent were last reported. */
    stocksTold?: number
    /** Every living people that has been read. */
    peoples?: GenePool[]
    /** People who died before 30, with most of their children still to come, fading over a century: how many, against how many births, and the sum of their inherited values above or below those of their living people. */
    lost?: { young: number; births: number; excess: Float32Array }
  }
}
/** What genetics remembers of one people from its first reading on. */
export interface GenePool {
  cultureId: number
  /** People it parted from, 0 for a founding people. */
  parentId: number
  /** First reading: tick, head count, adults of breeding age, mother lines, variety within it and within its parent (0 = unknown). */
  tick: number; founders: number; breeders: number; mtLines: number; diversity: number; parentDiversity: number
  /** Trait in which it stood furthest from its parent then, and by how many points. */
  trait: number; gap: number
  peak: number; peakTick: number
  /** Mean distance from other peoples when first read, last in contact or last reported, and how often it was reported. */
  apart: number; apartTick: number; reports: number
  /** Last reading: change of each trait since the founding peoples, and the mother and father lines its members carried. */
  moved: Float32Array; lines: Uint32Array
}
export interface EconomyState {
  /** Money or barter value of world output last year. */
  worldOutput: number
  tradeVolume: number
  /** World average price per good. */
  prices: Float32Array
  /** Extracted / regenerated / consumed totals since genesis per good, for reconciliation. */
  extracted: Float64Array
  consumed: Float64Array
  spoiled: Float64Array
  series: { tick: number[]; output: number[]; trade: number[]; inequality: number[] }
  /** Goods held when the books were opened: opening + extracted - consumed - spoiled = everything in store and on the road. */
  opening?: Float64Array
}

// ───────────────────────── history
export interface HistoricalEvent {
  id: number
  tick: number
  type: EventType
  /** 0 routine (births, deaths) · 1 local · 2 notable · 3 major · 4 civilizational · 5 world-changing */
  importance: 0 | 1 | 2 | 3 | 4 | 5
  title: string
  description: string
  cell: number
  people: number[]
  settlements: number[]
  civs: number[]
  /** Why it happened, in words. Required. */
  cause: string
  /** Earlier events that led here. */
  causes: number[]
  /** What it changed, in words. */
  consequences: string[]
  data: Record<string, number | string>
}
export interface HistoryState {
  nextEventId: number
  /** Not yet written to event blocks. The runner (or browser) drains it. */
  pending: HistoricalEvent[]
  /** Last ~400 events with importance >= 1 for causal linking and the live feed. */
  recent: HistoricalEvent[]
  /** importance >= 4, compact, kept forever (bounded by thinning the 4s above 3000). */
  landmarks: { id: number; tick: number; type: EventType; importance: number; title: string; cell: number; civs: number[] }[]
  /** Dead people not yet written to registry blocks. */
  pendingDead: PersonRecord[]
  eras: { name: string; fromTick: number; toTick: number; why: string }[]
  /** Dedup keys -> tick of the event, forgotten once their span is over (checked yearly). */
  keys: Record<string, number>
  /** Tick until which a key must be kept, for keys whose `keyYears` is longer than the 50 years every key gets. */
  keysUntil?: Record<string, number>
  /** Chronicle's notes: deaths and person-years by age band over roughly the last twelve years (for life expectancy), world readings every five years for sixty years and the subject of the open era (for era detection). */
  watch?: {
    ageDeaths: number[]; ageYears: number[]
    marks: { tick: number; population: number; civs: number; byCause: number[]; diseases: [number, number][]; milestones: number[] }[]
    era: { kind: string; key: string }
  }
}
/** Permanent record of a person after death. */
export interface PersonRecord {
  id: number; given: string; family: string; sex: 0 | 1
  born: number; died: number; cause: DeathCause | string
  mother: number; father: number; spouse: number; children: number
  birthSettlement: number; settlement: number; civ: number; culture: number; language: number; religion: number
  occupation: number; fame: number; flags: number
  traits: number[]; personality: number[]; skills: number[]
  /** [kind index, valence, tick, ref] */
  memories: [number, number, number, number][]
  deathEvent: number
  /** Kept only for people with a name beyond their village or a role in history: up to three strongest bonds [person, kind index, affinity], ideology, standing 0..1 and the words of the knowledge bitset. */
  ties?: [number, number, number][]; ideology?: number; status?: number; known?: number[]
}
export interface PopulationLedger {
  founders: number; births: number; deaths: number; created: number; removed: number
  /** Index = DEATH_CAUSES. */
  deathsByCause: number[]
  /** Moves between settlements. */
  moves: number
}
export interface StatSeries {
  /** One sample per `step` years; when longer than 1500 the engine thins by half and doubles step. */
  step: number
  tick: number[]; population: number[]; births: number[]; deaths: number[]; settlements: number[]; civs: number[]; wars: number[]
  techs: number[]; co2: number[]; temperature: number[]; forest: number[]; biodiversity: number[]; output: number[]; lifeExpectancy: number[]; literacy: number[]; urban: number[]
}

// ───────────────────────── god mode
export type ParamSpec =
  | { name: string; label: string; type: 'number'; min: number; max: number; step?: number; default: number; unit?: string }
  | { name: string; label: string; type: 'select'; options: readonly string[]; default: string }
  | { name: string; label: string; type: 'text'; maxLength: number; default: string; optional?: boolean }
  | { name: string; label: string; type: 'boolean'; default: boolean }
  /** Entity ids are picked from the world; 0 is allowed only when optional. */
  | { name: string; label: string; type: 'person' | 'settlement' | 'civ' | 'species' | 'disease' | 'cell'; optional?: boolean }
export interface CommandSpec {
  kind: string
  label: string
  group: 'life' | 'people' | 'civilizations' | 'terrain' | 'climate' | 'disasters' | 'resources' | 'disease' | 'technology' | 'time' | 'worlds' | 'rules'
  description: string
  params: ParamSpec[]
  /** Handled by the runner (time travel, new worlds, snapshots) instead of the engine. */
  runner?: boolean
  destructive?: boolean
}
/** `names` holds, by parameter, what the people and places meant are called. Ids repeat between copies of a world, so a name that does not fit refuses the command. */
export interface GodCommand { kind: string; params: Record<string, number | string | boolean>; names?: Record<string, string> }
export interface CommandEnvelope { v: 1; worldId: string; commands: GodCommand[]; note: string }
export interface Intervention { id: number; tick: number; command: GodCommand; by: string; result: string; ok: boolean; eventId: number }

// ───────────────────────── engine
export interface EmitInput {
  type: EventType
  importance: HistoricalEvent['importance']
  title: string
  description: string
  /** Required, never empty: the underlying condition. */
  cause: string
  causes?: number[]
  cell?: number
  people?: number[]
  settlements?: number[]
  civs?: number[]
  consequences?: string[]
  data?: Record<string, number | string>
  /** Same key within `keyYears` (default 1) returns the earlier event instead of duplicating it. */
  key?: string
  keyYears?: number
}
export interface KillOptions { causes?: number[]; killerId?: number; detail?: string }
export interface SimContext {
  w: World
  tick: number
  /** Whole years since genesis. */
  year: number
  /** 0..3 */
  season: number
  /** Tick length in years (0.25). */
  dt: number
  /** Fresh stream derived from (seed, key, tick). Call once per use site with a unique key. */
  rng(key: string): Rng
  /** Records history and returns the event id. */
  emit(e: EmitInput): number
  /** Adds a consequence line to a recent event. An event holds 12 lines; `minor` ones are taken only while it has fewer than 6. */
  consequence(eventId: number, text: string, minor?: boolean): void
  schedule(tick: number, kind: string, payload?: Record<string, unknown>, priority?: number): void
  /** Rows of living residents right now: children born and people who arrived this tick are included, those who died or left are not. */
  residents(settlementId: number): number[]
  /** Marks a person dead, updates the ledger and archives them. Safe to call twice. */
  kill(row: number, cause: DeathCause, opts?: KillOptions): void
  /** Moves a person to another settlement and updates the ledger. */
  move(row: number, settlementId: number): void
  /** Living settlements, in id order. */
  settlements(): Settlement[]
  /** Living civs, in id order. */
  civs(): Civ[]
  /** Scratch shared between systems within one tick; cleared every tick. */
  signals: TickSignals
}
export interface TickSignals {
  /** settlementId -> event id of the hazard, famine or war that explains current hardship. */
  hardship: Map<number, number>
  /** settlementId -> reasons people want to leave, accumulated 0..n */
  pushFactors: Map<number, { hunger: number; danger: number; crowding: number; oppression: number; eventId: number }>
}
export interface System {
  name: string
  /** Runs when tick % every === offset (default every 1, offset 0). */
  every?: number
  offset?: number
  run?(ctx: SimContext): void
  /** Handlers for scheduled events, keyed by kind. Kinds are namespaced: "disaster:eruption". */
  handlers?: Record<string, (ctx: SimContext, payload: Record<string, unknown>) => void>
}
