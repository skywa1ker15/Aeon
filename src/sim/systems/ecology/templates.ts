/** Body plans of wildlife. A world draws 26 to 40 of these and gives each its own name, size and colours. */
import type { Biome } from '../../constants.ts'
import type { Guild, Species } from '../../types.ts'

export interface Template {
  nouns: readonly string[]
  guild: Guild
  /** Adult body mass range in kg. */
  mass: readonly [number, number]
  biomes: readonly Biome[]
  plan: Species['look']['bodyPlan']
  mobility: number
  aggression: number
  /** Guilds it hunts, when they differ from its guild's usual diet. */
  eats?: readonly Guild[]
  /** Lives in the sea or a lake rather than on land. */
  sea?: true
  /** Calm, social and quick-breeding enough to be tamed. */
  tame?: true
  horns?: number
  tail?: number
  mane?: number
}

export const TEMPLATES: readonly Template[] = [
  // Grazers
  { nouns: ['antelope', 'goat-antelope'], guild: 'grazer', mass: [40, 130], biomes: ['grassland', 'savanna', 'shrubland'], plan: 'quadruped', mobility: 0.75, aggression: 0.1, horns: 0.7, tail: 0.2 },
  { nouns: ['wild ox', 'forest ox'], guild: 'grazer', mass: [450, 900], biomes: ['grassland', 'temperate_forest', 'wetland'], plan: 'quadruped', mobility: 0.45, aggression: 0.4, tame: true, horns: 0.9, tail: 0.5 },
  { nouns: ['wild horse', 'pony'], guild: 'grazer', mass: [220, 450], biomes: ['grassland', 'shrubland', 'tundra'], plan: 'quadruped', mobility: 0.8, aggression: 0.15, tame: true, tail: 0.8, mane: 0.9 },
  { nouns: ['wild sheep', 'ram'], guild: 'grazer', mass: [35, 95], biomes: ['alpine', 'shrubland', 'grassland'], plan: 'quadruped', mobility: 0.4, aggression: 0.1, tame: true, horns: 0.85, tail: 0.1, mane: 0.3 },
  { nouns: ['wild goat', 'ibex'], guild: 'grazer', mass: [35, 90], biomes: ['alpine', 'shrubland', 'desert'], plan: 'quadruped', mobility: 0.4, aggression: 0.12, tame: true, horns: 0.95, tail: 0.1 },
  { nouns: ['mammoth'], guild: 'grazer', mass: [3000, 6000], biomes: ['tundra', 'grassland', 'boreal_forest'], plan: 'quadruped', mobility: 0.6, aggression: 0.45, horns: 1, tail: 0.3, mane: 0.5 },
  { nouns: ['musk ox'], guild: 'grazer', mass: [220, 400], biomes: ['tundra', 'alpine'], plan: 'quadruped', mobility: 0.4, aggression: 0.35, horns: 0.7, tail: 0.1, mane: 0.8 },
  { nouns: ['camel', 'dromedary'], guild: 'grazer', mass: [350, 650], biomes: ['desert', 'shrubland'], plan: 'quadruped', mobility: 0.7, aggression: 0.2, tame: true, tail: 0.4, mane: 0.2 },
  { nouns: ['buffalo'], guild: 'grazer', mass: [400, 850], biomes: ['savanna', 'wetland', 'tropical_forest'], plan: 'quadruped', mobility: 0.5, aggression: 0.6, tame: true, horns: 1, tail: 0.5 },
  { nouns: ['gazelle'], guild: 'grazer', mass: [15, 40], biomes: ['desert', 'savanna'], plan: 'quadruped', mobility: 0.8, aggression: 0.05, horns: 0.6, tail: 0.2 },
  { nouns: ['river-horse', 'marsh-hog'], guild: 'grazer', mass: [900, 2500], biomes: ['wetland', 'tropical_forest'], plan: 'quadruped', mobility: 0.15, aggression: 0.8, tail: 0.1 },
  // Browsers
  { nouns: ['deer', 'stag'], guild: 'browser', mass: [45, 160], biomes: ['temperate_forest', 'temperate_rainforest', 'boreal_forest'], plan: 'quadruped', mobility: 0.45, aggression: 0.1, horns: 0.7, tail: 0.2 },
  { nouns: ['reindeer', 'snow-deer'], guild: 'browser', mass: [80, 190], biomes: ['tundra', 'boreal_forest', 'alpine'], plan: 'quadruped', mobility: 0.9, aggression: 0.1, tame: true, horns: 0.8, tail: 0.1, mane: 0.4 },
  { nouns: ['moose', 'elk'], guild: 'browser', mass: [280, 600], biomes: ['boreal_forest', 'temperate_rainforest', 'wetland'], plan: 'quadruped', mobility: 0.35, aggression: 0.4, horns: 1, tail: 0.1, mane: 0.3 },
  { nouns: ['elephant', 'tusker'], guild: 'browser', mass: [2800, 5500], biomes: ['tropical_forest', 'savanna'], plan: 'quadruped', mobility: 0.55, aggression: 0.5, horns: 0.9, tail: 0.4 },
  { nouns: ['longneck'], guild: 'browser', mass: [600, 1200], biomes: ['savanna', 'shrubland'], plan: 'quadruped', mobility: 0.5, aggression: 0.15, horns: 0.2, tail: 0.6, mane: 0.4 },
  { nouns: ['tapir', 'trunk-pig'], guild: 'browser', mass: [140, 300], biomes: ['tropical_forest', 'wetland', 'temperate_rainforest'], plan: 'quadruped', mobility: 0.25, aggression: 0.1, tail: 0.1 },
  { nouns: ['ground sloth', 'sloth-ox'], guild: 'browser', mass: [600, 2600], biomes: ['temperate_forest', 'shrubland', 'tropical_forest'], plan: 'bear', mobility: 0.2, aggression: 0.3, tail: 0.6, mane: 0.6 },
  { nouns: ['llama', 'wool-camel'], guild: 'browser', mass: [80, 160], biomes: ['alpine', 'shrubland', 'grassland'], plan: 'quadruped', mobility: 0.4, aggression: 0.1, tame: true, tail: 0.3, mane: 0.5 },
  { nouns: ['strider', 'forest-ostrich'], guild: 'browser', mass: [50, 160], biomes: ['temperate_forest', 'shrubland', 'savanna'], plan: 'bird', mobility: 0.45, aggression: 0.25, tail: 0.5 },
  // Omnivores
  { nouns: ['boar', 'wild pig'], guild: 'omnivore', mass: [55, 180], biomes: ['temperate_forest', 'tropical_forest', 'shrubland', 'wetland'], plan: 'quadruped', mobility: 0.35, aggression: 0.5, tame: true, horns: 0.3, tail: 0.2, mane: 0.4 },
  { nouns: ['bear', 'otter-bear', 'sloth-bear'], guild: 'omnivore', mass: [110, 380], biomes: ['boreal_forest', 'temperate_forest', 'temperate_rainforest', 'alpine'], plan: 'bear', mobility: 0.45, aggression: 0.7, tail: 0.1 },
  { nouns: ['baboon', 'ground-ape'], guild: 'omnivore', mass: [15, 45], biomes: ['savanna', 'tropical_forest', 'shrubland'], plan: 'quadruped', mobility: 0.35, aggression: 0.45, tail: 0.7, mane: 0.6 },
  { nouns: ['badger', 'badger-fox'], guild: 'omnivore', mass: [5, 15], biomes: ['temperate_forest', 'grassland', 'boreal_forest'], plan: 'bear', mobility: 0.2, aggression: 0.35, tail: 0.3 },
  // Predators
  { nouns: ['wolf'], guild: 'predator', mass: [25, 60], biomes: ['tundra', 'boreal_forest', 'temperate_forest', 'grassland', 'shrubland', 'alpine', 'desert', 'savanna'], plan: 'quadruped', mobility: 0.8, aggression: 0.55, tame: true, tail: 0.7, mane: 0.3 },
  { nouns: ['leopard', 'panther'], guild: 'predator', mass: [30, 75], biomes: ['tropical_forest', 'savanna', 'shrubland', 'temperate_rainforest'], plan: 'cat', mobility: 0.5, aggression: 0.65, tail: 0.95 },
  { nouns: ['lynx', 'bobcat'], guild: 'predator', mass: [9, 28], biomes: ['boreal_forest', 'temperate_forest', 'alpine', 'temperate_rainforest'], plan: 'cat', mobility: 0.45, aggression: 0.3, tail: 0.1 },
  { nouns: ['fox', 'jackal'], guild: 'predator', mass: [3, 12], biomes: ['tundra', 'desert', 'grassland', 'savanna', 'shrubland', 'temperate_forest'], plan: 'quadruped', mobility: 0.55, aggression: 0.2, tail: 0.9 },
  { nouns: ['crocodile', 'gharial'], guild: 'predator', mass: [150, 550], biomes: ['wetland', 'tropical_forest'], plan: 'reptile', mobility: 0.15, aggression: 0.9, eats: ['grazer', 'browser', 'omnivore', 'fish', 'bird'], tail: 1 },
  // Apex predators
  { nouns: ['lion'], guild: 'apex', mass: [120, 240], biomes: ['savanna', 'grassland', 'shrubland', 'desert'], plan: 'cat', mobility: 0.55, aggression: 0.85, tail: 0.8, mane: 0.9 },
  { nouns: ['tiger'], guild: 'apex', mass: [130, 290], biomes: ['tropical_forest', 'temperate_forest', 'temperate_rainforest', 'wetland'], plan: 'cat', mobility: 0.5, aggression: 0.85, tail: 0.9 },
  { nouns: ['sabre-cat'], guild: 'apex', mass: [170, 360], biomes: ['grassland', 'temperate_forest', 'boreal_forest', 'tundra'], plan: 'cat', mobility: 0.45, aggression: 0.8, horns: 0.3, tail: 0.1, mane: 0.2 },
  { nouns: ['great bear', 'ice bear'], guild: 'apex', mass: [300, 650], biomes: ['tundra', 'ice', 'boreal_forest', 'alpine'], plan: 'bear', mobility: 0.6, aggression: 0.8, tail: 0.1 },
  // Scavengers
  { nouns: ['vulture', 'condor'], guild: 'scavenger', mass: [4, 12], biomes: ['savanna', 'desert', 'shrubland', 'grassland', 'alpine'], plan: 'bird', mobility: 0.95, aggression: 0.05, tail: 0.3 },
  { nouns: ['hyena', 'bone-dog'], guild: 'scavenger', mass: [35, 75], biomes: ['savanna', 'shrubland', 'desert', 'grassland'], plan: 'quadruped', mobility: 0.55, aggression: 0.55, tail: 0.5, mane: 0.5 },
  { nouns: ['raven', 'carrion crow'], guild: 'scavenger', mass: [0.5, 1.6], biomes: ['tundra', 'boreal_forest', 'temperate_forest', 'temperate_rainforest', 'tropical_forest', 'wetland', 'alpine'], plan: 'bird', mobility: 0.95, aggression: 0.02, tail: 0.4 },
  // Decomposers
  { nouns: ['dung beetle', 'carrion beetle'], guild: 'decomposer', mass: [0.001, 0.003], biomes: ['grassland', 'savanna', 'shrubland', 'desert', 'temperate_forest', 'tundra', 'alpine'], plan: 'insect', mobility: 0.3, aggression: 0, horns: 0.4 },
  { nouns: ['earthworm', 'leafworm'], guild: 'decomposer', mass: [0.001, 0.004], biomes: ['temperate_forest', 'temperate_rainforest', 'boreal_forest', 'grassland', 'wetland', 'tropical_forest'], plan: 'insect', mobility: 0.1, aggression: 0, tail: 0.9 },
  { nouns: ['termite'], guild: 'decomposer', mass: [0.0005, 0.001], biomes: ['tropical_forest', 'savanna', 'shrubland', 'desert'], plan: 'insect', mobility: 0.2, aggression: 0 },
  // Small mammals
  { nouns: ['hare', 'rabbit'], guild: 'small_mammal', mass: [1.5, 5], biomes: ['tundra', 'grassland', 'shrubland', 'temperate_forest', 'boreal_forest', 'desert', 'savanna'], plan: 'rodent', mobility: 0.35, aggression: 0, tail: 0.1 },
  { nouns: ['vole', 'field mouse'], guild: 'small_mammal', mass: [0.03, 0.2], biomes: ['grassland', 'tundra', 'temperate_forest', 'boreal_forest', 'wetland', 'alpine', 'temperate_rainforest'], plan: 'rodent', mobility: 0.15, aggression: 0, tail: 0.4 },
  { nouns: ['squirrel', 'tree-rat'], guild: 'small_mammal', mass: [0.3, 1.2], biomes: ['temperate_forest', 'boreal_forest', 'tropical_forest', 'temperate_rainforest'], plan: 'rodent', mobility: 0.25, aggression: 0, tail: 0.95 },
  { nouns: ['marmot', 'rock-rat'], guild: 'small_mammal', mass: [1.5, 7], biomes: ['alpine', 'shrubland', 'tundra', 'desert'], plan: 'rodent', mobility: 0.15, aggression: 0, tail: 0.4 },
  { nouns: ['cane rat', 'water-rat'], guild: 'small_mammal', mass: [0.8, 6], biomes: ['wetland', 'tropical_forest', 'savanna'], plan: 'rodent', mobility: 0.2, aggression: 0, tail: 0.6 },
  // Birds
  { nouns: ['heron', 'stork'], guild: 'bird', mass: [1.2, 5], biomes: ['wetland', 'temperate_rainforest', 'temperate_forest', 'savanna'], plan: 'bird', mobility: 0.85, aggression: 0.02, eats: ['fish', 'insect'], tail: 0.2 },
  { nouns: ['grouse', 'pheasant'], guild: 'bird', mass: [0.6, 2], biomes: ['boreal_forest', 'temperate_forest', 'grassland', 'shrubland', 'tundra', 'alpine'], plan: 'bird', mobility: 0.3, aggression: 0, eats: ['insect'], tail: 0.8 },
  { nouns: ['eagle', 'hawk'], guild: 'bird', mass: [1.5, 6], biomes: ['alpine', 'grassland', 'shrubland', 'boreal_forest', 'savanna', 'temperate_forest'], plan: 'bird', mobility: 0.9, aggression: 0.1, eats: ['small_mammal', 'fish'], tail: 0.5 },
  { nouns: ['parrot', 'hornbill'], guild: 'bird', mass: [0.3, 1.5], biomes: ['tropical_forest', 'savanna', 'temperate_rainforest'], plan: 'bird', mobility: 0.6, aggression: 0, eats: ['insect'], tail: 0.9 },
  { nouns: ['goose', 'crane'], guild: 'bird', mass: [2, 6], biomes: ['tundra', 'wetland', 'grassland', 'boreal_forest'], plan: 'bird', mobility: 0.95, aggression: 0.05, eats: [], tail: 0.2 },
  { nouns: ['sand-quail', 'bustard'], guild: 'bird', mass: [0.3, 6], biomes: ['desert', 'shrubland', 'grassland', 'savanna'], plan: 'bird', mobility: 0.5, aggression: 0, eats: ['insect'], tail: 0.3 },
  // Fish of rivers, then of lakes and seas
  { nouns: ['trout', 'salmon'], guild: 'fish', mass: [0.6, 6], biomes: ['tundra', 'boreal_forest', 'temperate_forest', 'temperate_rainforest', 'alpine', 'grassland'], plan: 'fish', mobility: 0.5, aggression: 0, eats: ['insect'], tail: 0.5 },
  { nouns: ['carp', 'catfish'], guild: 'fish', mass: [1, 14], biomes: ['wetland', 'temperate_forest', 'grassland', 'savanna', 'tropical_forest', 'shrubland', 'desert'], plan: 'fish', mobility: 0.35, aggression: 0, eats: [], tail: 0.4 },
  { nouns: ['herring', 'sardine'], guild: 'fish', mass: [0.1, 0.5], biomes: ['shallow_sea', 'ocean', 'ice'], plan: 'fish', mobility: 0.8, aggression: 0, eats: ['plankton'], sea: true, tail: 0.5 },
  { nouns: ['perch', 'char'], guild: 'fish', mass: [0.3, 3], biomes: ['lake', 'shallow_sea'], plan: 'fish', mobility: 0.4, aggression: 0, eats: ['plankton'], sea: true, tail: 0.4 },
  { nouns: ['cod', 'grouper'], guild: 'fish', mass: [3, 20], biomes: ['shallow_sea', 'ice', 'lake'], plan: 'fish', mobility: 0.5, aggression: 0, sea: true, tail: 0.4 },
  { nouns: ['tuna', 'swordfish'], guild: 'fish', mass: [30, 220], biomes: ['ocean', 'shallow_sea'], plan: 'fish', mobility: 0.95, aggression: 0.1, sea: true, tail: 0.8 },
  { nouns: ['shark'], guild: 'fish', mass: [80, 700], biomes: ['ocean', 'shallow_sea'], plan: 'fish', mobility: 0.85, aggression: 0.7, eats: ['fish', 'sea_mammal'], sea: true, tail: 0.9 },
  { nouns: ['reef-fish', 'wrasse'], guild: 'fish', mass: [0.1, 1.5], biomes: ['shallow_sea'], plan: 'fish', mobility: 0.3, aggression: 0, eats: ['plankton'], sea: true, tail: 0.6 },
  // Sea mammals
  { nouns: ['seal', 'sea lion'], guild: 'sea_mammal', mass: [70, 280], biomes: ['shallow_sea', 'ice'], plan: 'whale', mobility: 0.7, aggression: 0.2, sea: true, tail: 0.3 },
  { nouns: ['whale'], guild: 'sea_mammal', mass: [7000, 45000], biomes: ['ocean', 'shallow_sea', 'ice'], plan: 'whale', mobility: 0.95, aggression: 0.1, eats: ['plankton', 'fish'], sea: true, tail: 1 },
  { nouns: ['dolphin', 'porpoise'], guild: 'sea_mammal', mass: [60, 300], biomes: ['ocean', 'shallow_sea'], plan: 'whale', mobility: 0.9, aggression: 0.1, sea: true, tail: 0.7 },
  // Plankton, counted as the grazing swarm that carries the bloom's food up the web
  { nouns: ['krill', 'sea-shrimp'], guild: 'plankton', mass: [0.0005, 0.002], biomes: ['ocean', 'shallow_sea', 'ice', 'lake'], plan: 'insect', mobility: 0.8, aggression: 0, sea: true, tail: 0.6 },
  { nouns: ['water flea', 'glow-shrimp'], guild: 'plankton', mass: [0.0001, 0.0005], biomes: ['lake', 'shallow_sea', 'ocean'], plan: 'insect', mobility: 0.7, aggression: 0, sea: true },
  // Insects
  { nouns: ['locust', 'grasshopper'], guild: 'insect', mass: [0.001, 0.003], biomes: ['grassland', 'savanna', 'shrubland', 'desert'], plan: 'insect', mobility: 0.75, aggression: 0, tail: 0.2 },
  { nouns: ['moth', 'butterfly'], guild: 'insect', mass: [0.0005, 0.002], biomes: ['temperate_forest', 'boreal_forest', 'tropical_forest', 'temperate_rainforest', 'shrubland', 'alpine'], plan: 'insect', mobility: 0.6, aggression: 0 },
  { nouns: ['wild bee', 'bumblebee'], guild: 'insect', mass: [0.0005, 0.001], biomes: ['grassland', 'temperate_forest', 'shrubland', 'savanna', 'tropical_forest', 'alpine', 'tundra'], plan: 'insect', mobility: 0.5, aggression: 0.05 },
  { nouns: ['mosquito', 'midge'], guild: 'insect', mass: [0.0005, 0.0008], biomes: ['wetland', 'tropical_forest', 'tundra', 'boreal_forest', 'temperate_rainforest'], plan: 'insect', mobility: 0.45, aggression: 0.1 },
]

/** What a guild normally eats and the prey-to-hunter mass ratios it can handle. Missing guilds live on plants or detritus. */
export const DIET: Readonly<Partial<Record<Guild, { eats: readonly Guild[]; ratio: readonly [number, number] }>>> = {
  omnivore: { eats: ['small_mammal', 'insect', 'fish'], ratio: [0, 0.5] },
  predator: { eats: ['grazer', 'browser', 'omnivore', 'small_mammal', 'bird'], ratio: [0.004, 12] },
  apex: { eats: ['grazer', 'browser', 'omnivore'], ratio: [0.05, 25] },
  scavenger: { eats: ['grazer', 'browser', 'omnivore', 'sea_mammal'], ratio: [0.5, 20000] },
  bird: { eats: ['insect'], ratio: [0, 1.5] },
  fish: { eats: ['fish'], ratio: [0, 0.4] },
  sea_mammal: { eats: ['fish'], ratio: [0, 0.3] },
}

/** Names that describe a coat: base and accent colour. */
export const COATS: readonly (readonly [string, number, number])[] = [
  ['Dusk', 0x6b5d6e, 0x3a3240], ['Golden', 0xc8963e, 0x7a5320], ['Russet', 0x9a4f2e, 0xe0c9a4], ['Ash', 0x8f8c86, 0x4a4845], ['Pale', 0xd9ceb5, 0x9c8a6c],
  ['Black', 0x2f2c2b, 0x6e655c], ['Slate', 0x5a6572, 0xb9c1c8], ['Sand', 0xc8aa78, 0xefe0c0], ['Silver', 0xb4babf, 0x5f676e], ['Copper', 0xa9623a, 0x4b2a19],
  ['Umber', 0x5e4431, 0xa98a66], ['Amber', 0xb9782c, 0x3b2a1a], ['Smoke', 0x77787c, 0xd0d1d3], ['Chestnut', 0x7b4128, 0xd9b98c], ['White', 0xe9e6de, 0x8d8a84],
]
/** Names that describe a pattern: how dark the accent is against the coat. */
export const PATTERNS = ['Banded', 'Spotted', 'Striped', 'Barred', 'Masked', 'Ringed', 'Dappled', 'Saddled'] as const
export const PLACES: Readonly<Record<Biome, readonly string[]>> = {
  ocean: ['Blue', 'Deepwater', 'Open-sea'], shallow_sea: ['Coast', 'Bay', 'Tide'], lake: ['Lake', 'Shore'], ice: ['Ice', 'Floe'],
  tundra: ['Tundra', 'Frost', 'Snow'], boreal_forest: ['Pine', 'Taiga', 'Larch'], temperate_forest: ['Wood', 'Oak', 'Glade'], temperate_rainforest: ['Mist', 'Fern', 'Moss'],
  grassland: ['Steppe', 'Plains', 'Meadow'], shrubland: ['Heath', 'Scrub', 'Thorn'], savanna: ['Savanna', 'Drygrass'], tropical_forest: ['Jungle', 'Vine', 'Canopy'],
  desert: ['Dune', 'Desert', 'Salt'], wetland: ['Marsh', 'Reed', 'River'], alpine: ['Cliff', 'Ridge', 'Mountain'],
}
/** Natural coat colours per habitat, used when the name says nothing about colour. */
export const HABITAT_COATS: Readonly<Record<Biome, readonly number[]>> = {
  ocean: [0x35506b, 0x4a6275], shallow_sea: [0x5f7f86, 0x8a8f7a], lake: [0x6d7a5c, 0x7f7f63], ice: [0xdfe3e4, 0x9fa9ae],
  tundra: [0xb9b2a3, 0x8a7f70], boreal_forest: [0x6f5a45, 0x5a4a3d], temperate_forest: [0x8a6b4a, 0x6e4f35], temperate_rainforest: [0x5e5a42, 0x6b4c35],
  grassland: [0xb08d57, 0x9b7a4b], shrubland: [0xa58a62, 0x8d7250], savanna: [0xc09a5b, 0xa97f45], tropical_forest: [0x4f4a33, 0x6a3f2a],
  desert: [0xd0b181, 0xbd9a68], wetland: [0x6a664a, 0x4f5a4a], alpine: [0x8d877d, 0xa39a8b],
}
