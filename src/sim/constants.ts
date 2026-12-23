/** Shared vocabularies. Index in the array = numeric code stored in typed arrays. Append only: never reorder. */
export const SCHEMA_VERSION = 1
export const ENGINE_VERSION = '1.0.0'

/** One tick is one season. Year = floor(tick / 4). Season 0 is northern spring. */
export const TICKS_PER_YEAR = 4
export const DT = 1 / TICKS_PER_YEAR
export const SEASONS = ['spring', 'summer', 'autumn', 'winter'] as const

// ───────── planet
export const BIOMES = [
  'ocean', 'shallow_sea', 'lake', 'ice', 'tundra', 'boreal_forest', 'temperate_forest', 'temperate_rainforest',
  'grassland', 'shrubland', 'savanna', 'tropical_forest', 'desert', 'wetland', 'alpine',
] as const
export type Biome = (typeof BIOMES)[number]
export const WATER_NONE = 0, WATER_OCEAN = 1, WATER_SEA = 2, WATER_LAKE = 3
export const ROCKS = ['sedimentary', 'igneous', 'metamorphic', 'volcanic', 'limestone', 'oceanic'] as const
export const DEPOSIT_KINDS = ['stone', 'clay', 'flint', 'copper', 'tin', 'iron', 'gold', 'salt', 'coal', 'oil', 'uranium', 'rare_earth'] as const
export type DepositKind = (typeof DEPOSIT_KINDS)[number]

// ───────── people
/** Diploid genome: LOCI maternal bytes followed by LOCI paternal bytes. */
export const LOCI = 64
export const GENOME_BYTES = LOCI * 2
/** Founding peoples told apart in a person's ancestry. */
export const N_ANCESTRY = 8
/** Expressed phenotype, 0..255 with 128 = the human average. Founders of hot, cold, sunny or high country start away from it in the traits that climate shapes. */
export const TRAITS = [
  'height', 'build', 'strength', 'endurance', 'skin_tone', 'hair_color', 'hair_form', 'eye_color', 'face_shape', 'nose_shape',
  'cold_adapt', 'heat_adapt', 'altitude_adapt', 'immunity', 'metabolism', 'fertility', 'longevity', 'dairy_digestion', 'cognition', 'creativity',
] as const
export type Trait = (typeof TRAITS)[number]
export const N_TRAITS = TRAITS.length
/** 0..255, 128 = average. Starts from genes, then drifts with experience. */
export const PERSONALITY = [
  'curiosity', 'caution', 'aggression', 'cooperation', 'sociability', 'ambition', 'risk_tolerance', 'empathy', 'persistence', 'adaptability',
] as const
export type PersonalityTrait = (typeof PERSONALITY)[number]
export const N_PERSONALITY = PERSONALITY.length
/** 0 = desperate, 255 = fully met. */
export const NEEDS = ['food', 'water', 'warmth', 'safety', 'belonging', 'purpose'] as const
export type Need = (typeof NEEDS)[number]
export const N_NEEDS = NEEDS.length
/** 0..255 */
export const SKILLS = [
  'foraging', 'hunting', 'fishing', 'farming', 'herding', 'crafting', 'building', 'mining', 'trading', 'fighting', 'healing', 'scholarship', 'leadership', 'seafaring', 'ritual', 'engineering',
] as const
export type Skill = (typeof SKILLS)[number]
export const N_SKILLS = SKILLS.length
export const OCCUPATIONS = [
  'none', 'child', 'forager', 'hunter', 'fisher', 'farmer', 'herder', 'crafter', 'builder', 'miner', 'trader', 'soldier', 'healer', 'scholar', 'ruler', 'sailor', 'priest', 'engineer', 'explorer', 'official', 'laborer', 'elder', 'artist',
] as const
export type Occupation = (typeof OCCUPATIONS)[number]
export const N_OCCUPATIONS = OCCUPATIONS.length
/** What a person is mostly doing this season. Drives production and animation. */
export const ACTIONS = [
  'idle', 'forage', 'hunt', 'fish', 'farm', 'herd', 'craft', 'build', 'mine', 'trade', 'train', 'fight', 'heal', 'study', 'teach', 'govern', 'sail', 'worship', 'explore', 'socialise', 'court', 'care', 'play', 'rest', 'migrate', 'flee', 'fetch_water', 'make_art', 'research',
] as const
export type Action = (typeof ACTIONS)[number]
export const GOALS = [
  'survive', 'find_partner', 'raise_family', 'master_craft', 'gain_status', 'gain_wealth', 'lead', 'discover', 'explore', 'serve_faith', 'protect_kin', 'avenge', 'find_home', 'create_art', 'live_quietly',
] as const
export type Goal = (typeof GOALS)[number]
export const RELATION_KINDS = ['none', 'friend', 'rival', 'mentor', 'student', 'lover', 'enemy', 'ally', 'kin'] as const
export type RelationKind = (typeof RELATION_KINDS)[number]
export const N_RELATIONS = 6
export const MEMORY_KINDS = [
  'none', 'birth_of_child', 'death_of_child', 'death_of_parent', 'death_of_spouse', 'marriage', 'parting', 'friendship', 'betrayal', 'famine', 'disaster', 'war', 'wound', 'illness', 'migration', 'discovery', 'mastery', 'honour', 'lost_home', 'conversion', 'festival', 'exile', 'journey', 'mentor', 'victory', 'defeat', 'rebellion', 'miracle',
] as const
export type MemoryKind = (typeof MEMORY_KINDS)[number]
export const N_MEMORIES = 8
export const N_IMMUNITIES = 6
export const DEATH_CAUSES = [
  'old age', 'starvation', 'thirst', 'exposure', 'heat', 'illness', 'childbirth', 'infancy', 'accident', 'hunting accident', 'battle', 'massacre', 'murder', 'execution', 'drowning', 'earthquake', 'eruption', 'flood', 'wildfire', 'storm', 'divine act', 'hereditary illness',
] as const
export type DeathCause = (typeof DEATH_CAUSES)[number]
/** Bit flags in people.flags */
export const FLAG = {
  leader: 1, soldier: 2, noble: 4, clergy: 8, captive: 16, literate: 32, founder: 64, godMade: 128, sterile: 256, commander: 512, exile: 1024, inventor: 2048,
} as const

// ───────── economy
export const GOODS = [
  'food', 'wood', 'stone', 'clay', 'fiber', 'hides', 'salt', 'copper', 'tin', 'iron', 'gold', 'coal', 'oil', 'uranium', 'rare_earth',
  'tools', 'pottery', 'cloth', 'weapons', 'luxuries', 'books', 'medicine', 'machines', 'electronics', 'livestock', 'energy',
] as const
export type Good = (typeof GOODS)[number]
export const N_GOODS = GOODS.length
export const BUILDINGS = [
  'hearth', 'hut', 'house', 'apartment', 'well', 'granary', 'farm', 'pasture', 'workshop', 'forge', 'mine', 'mill', 'market', 'port', 'shrine', 'temple', 'hall', 'palace', 'barracks', 'wall', 'school', 'library', 'hospital', 'aqueduct', 'monument', 'road', 'factory', 'power_plant', 'railway', 'laboratory', 'airfield', 'spaceport',
] as const
export type Building = (typeof BUILDINGS)[number]
export const N_BUILDINGS = BUILDINGS.length

// ───────── technology
/** Possible technologies. Their prerequisites, conditions and effects live in systems/technology. Max 128. */
export const TECHS = [
  'fire', 'stone_tools', 'hafting', 'cordage', 'sewn_clothing', 'shelter', 'spear_thrower', 'bow', 'fishing_gear', 'food_drying', 'herbal_lore', 'rafts',
  'cave_art', 'music', 'burial_rites', 'basketry', 'dog_taming', 'animal_husbandry', 'agriculture', 'irrigation', 'plough', 'crop_rotation', 'granaries', 'fermentation',
  'pottery', 'kiln', 'weaving', 'dyeing', 'mining', 'copper_working', 'bronze', 'iron_smelting', 'steel', 'glassmaking', 'brickmaking', 'masonry',
  'concrete', 'arch', 'wheel', 'roads', 'horse_riding', 'sail', 'shipbuilding', 'celestial_navigation', 'compass', 'cartography', 'tally_marks', 'mathematics',
  'geometry', 'writing', 'alphabet', 'calendar', 'astronomy', 'paper', 'printing', 'libraries', 'schooling', 'philosophy', 'law_codes', 'currency',
  'banking', 'bureaucracy', 'fortification', 'siege_engines', 'composite_bow', 'stirrup', 'gunpowder', 'firearms', 'artillery', 'surgery', 'anatomy', 'sanitation',
  'aqueducts', 'inoculation', 'germ_theory', 'vaccines', 'antibiotics', 'watermill', 'windmill', 'optics', 'mechanics', 'calculus', 'scientific_method', 'chemistry',
  'steam_engine', 'thermodynamics', 'machine_tools', 'factories', 'railways', 'coal_mining', 'electromagnetism', 'electricity', 'telegraph', 'telephone', 'radio', 'combustion_engine',
  'oil_refining', 'automobile', 'flight', 'fertilizer', 'refrigeration', 'plastics', 'evolutionary_biology', 'genetics', 'atomic_physics', 'nuclear_power', 'solar_power', 'fusion_power',
  'electronics', 'computing', 'digital_networks', 'robotics', 'automation', 'artificial_intelligence', 'rocketry', 'satellites', 'space_flight', 'offworld_habitat', 'climate_science', 'gene_editing',
] as const
export type Tech = (typeof TECHS)[number]
export const N_TECHS = TECHS.length
export const TECH_WORDS = 4
export const TECH_INDEX: Readonly<Record<Tech, number>> = Object.fromEntries(TECHS.map((t, i) => [t, i])) as Record<Tech, number>
/** Multipliers derived from technology, buildings and laws. 1 = no effect (additive ones start at 0, marked +). */
export const MODS = [
  'forage', 'hunt', 'fish', 'farm', 'herd', 'mine', 'craft', 'build', 'storage', 'land_travel', 'sea_travel' /* + 0 none..1 coastal..3 oceanic */,
  'medicine', 'sanitation', 'attack', 'defense', 'research', 'literacy' /* + 0..1 */, 'communication', 'industry' /* + 0..1 */, 'pollution' /* + */, 'warmth', 'housing', 'leisure', 'trade',
] as const
export type Mod = (typeof MODS)[number]
export const N_MODS = MODS.length

// ───────── society
export const SETTLEMENT_KINDS = ['band', 'camp', 'village', 'town', 'city', 'metropolis'] as const
export type SettlementKind = (typeof SETTLEMENT_KINDS)[number]
export const CIV_KINDS = ['tribe', 'chiefdom', 'city_state', 'kingdom', 'state', 'empire', 'federation', 'league'] as const
export type CivKind = (typeof CIV_KINDS)[number]
export const GOVERNMENTS = [
  'tribal_council', 'chiefdom', 'monarchy', 'republic', 'democracy', 'oligarchy', 'theocracy', 'autocracy', 'military_rule', 'federation', 'technocracy', 'anarchy',
] as const
export type GovernmentKind = (typeof GOVERNMENTS)[number]
export const LAWS = [
  'customary_law', 'written_law', 'property_rights', 'taxation', 'conscription', 'serfdom', 'slavery', 'abolition', 'religious_freedom', 'state_religion', 'public_education', 'public_health', 'free_trade', 'protectionism', 'universal_suffrage', 'censorship', 'forest_protection', 'labour_rights', 'land_reform', 'welfare',
] as const
export type Law = (typeof LAWS)[number]
/** Culture axes, 0..1 */
export const CULTURE_AXES = ['collectivism', 'hierarchy', 'martial', 'openness', 'spirituality', 'nature_reverence', 'craft_pride', 'learning', 'kinship', 'austerity'] as const
export type CultureAxis = (typeof CULTURE_AXES)[number]
/** Ideology axes, -1..1 */
export const IDEOLOGY_AXES = ['authority', 'equality', 'tradition', 'expansion', 'faith', 'market', 'ecology'] as const
export type IdeologyAxis = (typeof IDEOLOGY_AXES)[number]
export const WAR_GOALS = ['territory', 'resources', 'conquest', 'independence', 'succession', 'religion', 'ideology', 'revenge', 'raid', 'revolution', 'liberation', 'trade'] as const
export type WarGoal = (typeof WAR_GOALS)[number]
export const HAZARD_KINDS = ['drought', 'flood', 'wildfire', 'storm', 'hurricane', 'eruption', 'earthquake', 'heatwave', 'coldwave', 'tsunami', 'locusts', 'blight'] as const
export type HazardKind = (typeof HAZARD_KINDS)[number]

export const EVENT_TYPES = [
  'genesis', 'birth', 'death', 'marriage', 'discovery', 'invention', 'knowledge_lost', 'knowledge_spread', 'migration', 'exploration', 'contact',
  'settlement_founded', 'settlement_grew', 'settlement_abandoned', 'settlement_destroyed', 'building', 'monument',
  'civ_founded', 'civ_split', 'civ_merged', 'civ_collapsed', 'civ_transformed', 'territory',
  'leader_change', 'government_change', 'law', 'reform', 'revolution', 'rebellion', 'coup', 'faction', 'corruption', 'assassination',
  'war_declared', 'battle', 'siege', 'raid', 'occupation', 'resistance', 'espionage', 'peace', 'treaty', 'alliance', 'embargo', 'blockade',
  'epidemic', 'pandemic', 'disease_emerged', 'disease_ended', 'medicine',
  'famine', 'resource_depleted', 'economic_boom', 'economic_crisis', 'trade_route', 'currency', 'market',
  'drought', 'flood', 'wildfire', 'storm', 'hurricane', 'eruption', 'earthquake', 'temperature_extreme', 'tsunami', 'blight', 'climate_shift',
  'species_extinct', 'species_emerged', 'species_migrated', 'domestication', 'habitat_loss', 'ecosystem_recovery',
  'religion_founded', 'religion_spread', 'religion_schism', 'religion_ended', 'religious_movement', 'conversion', 'sacred_site',
  'language_split', 'language_merged', 'language_ended', 'writing', 'culture_split', 'culture_merged', 'culture_shift', 'art', 'festival', 'philosophy', 'ideology',
  'evolution', 'bottleneck', 'era', 'intervention', 'space',
] as const
export type EventType = (typeof EVENT_TYPES)[number]
