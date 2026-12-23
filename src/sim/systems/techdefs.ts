/** What each technology is, what it takes, what provokes it and what it changes. Data only; the mechanics are in technology.ts. */
import type { DepositKind, Good, Mod, Skill, Tech } from '../constants.ts'
import { TECHS } from '../constants.ts'

export type TechDomain = 'survival' | 'food' | 'materials' | 'construction' | 'transport' | 'knowledge' | 'society' | 'military' | 'medicine' | 'energy' | 'science' | 'industry' | 'information' | 'space'

/** Things a place can offer. Deposits count when they lie nearby or the material is in stock through trade. */
export const RESOURCES = [
  'stone', 'clay', 'flint', 'copper', 'tin', 'iron', 'gold', 'salt', 'coal', 'oil', 'uranium', 'rare_earth',
  'wood', 'coast', 'fresh_water', 'wild_crops', 'herd_animals', 'wild_predators', 'open_country',
] as const satisfies readonly (DepositKind | string)[]
export type Resource = (typeof RESOURCES)[number]

/** Conditions that push people toward a solution. Each is measured from settlement state, 0..1. */
export const PRESSURES = ['cold', 'hunger', 'thirst', 'war', 'trade', 'disease', 'crowding', 'distance', 'faith', 'order', 'labour', 'curiosity'] as const
export type Pressure = (typeof PRESSURES)[number]

export interface TechDef {
  id: Tech
  name: string
  domain: TechDomain
  description: string
  /** Every group needs one member known: [[a, b], [c]] = (a or b) and c. */
  requires: Tech[][]
  /** 1 easy .. 100 very hard */
  difficulty: number
  /** Name inside a sentence when it differs from the lower-case name. */
  noun?: string
  /** Something found out, or something made. */
  kind: 'discovery' | 'invention'
  /** How the first person got there: completes "Ana, a potter of Orun, ...". */
  origin: string
  /** Same grouping as `requires`. */
  resources?: Resource[][]
  needs: Pressure[]
  /** Goods it makes from other things or gets in new ways: people look for it harder where these are dear. */
  relieves?: Good[]
  /** 1 useful locally .. 5 changes the course of the world. */
  impact: 1 | 2 | 3 | 4 | 5
  /** common: everyone picks it up; craft: a trade passes it on; learned: a few specialists study it. */
  spread: 'common' | 'craft' | 'learned'
  /** practice: dies with its practitioners; books: only literate people can hold it; either: practice, and writing can restore it. */
  keep: 'practice' | 'books' | 'either'
  skill: Skill
  /** Extra chance of a lucky find, in units of deliberate effort. */
  accident?: number
  /** Size of the society that can fully support it. Smaller ones get there more slowly. */
  scale?: number
  /** Factors, or amounts for the additive mods sea_travel, industry and pollution. */
  effects?: Partial<Record<Mod, number>>
  /** Factors that apply when a settlement has lost it. Only for skills every people is assumed to have. */
  absent?: Partial<Record<Mod, number>>
}

const DEFS: Record<Tech, Omit<TechDef, 'id'>> = {
  // ───────── first skills
  fire: {
    name: 'Fire making', domain: 'survival', kind: 'discovery', difficulty: 2, impact: 4, spread: 'common', keep: 'practice', skill: 'foraging', needs: ['cold', 'hunger'], accident: 1, requires: [],
    description: 'Striking or drilling a flame at will gives heat, light, cooked food and safety at night.',
    origin: 'spun a dry stick against soft wood until the dust smoked and caught', absent: { warmth: 0.55, forage: 0.8, hunt: 0.85, storage: 0.8 },
  },
  stone_tools: {
    name: 'Stone tools', domain: 'materials', kind: 'invention', difficulty: 2, impact: 3, spread: 'common', keep: 'practice', skill: 'crafting', needs: ['hunger', 'labour'], requires: [],
    description: 'Struck flakes and cores give people edges sharper than teeth or nails.',
    origin: 'struck one cobble against another at a slant and used the flake that came off to cut hide', absent: { hunt: 0.65, craft: 0.6, build: 0.7, forage: 0.85 },
  },
  hafting: {
    name: 'Hafting', domain: 'materials', kind: 'invention', difficulty: 5, impact: 2, spread: 'common', keep: 'practice', skill: 'crafting', needs: ['hunger', 'war'], requires: [['stone_tools'], ['cordage', 'fire']],
    description: 'Binding or gluing a stone edge to a handle multiplies the force of a blow.',
    origin: 'wedged a sharp stone into a split branch and bound it tight', effects: { hunt: 1.1, craft: 1.08, build: 1.05, attack: 1.1 },
  },
  cordage: {
    name: 'Cordage', domain: 'materials', kind: 'invention', difficulty: 4, impact: 2, spread: 'common', keep: 'practice', skill: 'crafting', needs: ['labour', 'hunger'], requires: [],
    description: 'Twisted plant fibre and sinew make string and rope for traps, bags, nets and bindings.',
    origin: 'rolled wet bark fibres along one thigh and saw that the twisted strand held a heavy stone', effects: { forage: 1.05, build: 1.05, craft: 1.05 },
  },
  sewn_clothing: {
    name: 'Sewn clothing', domain: 'survival', kind: 'invention', difficulty: 8, impact: 2, spread: 'common', keep: 'practice', skill: 'crafting', needs: ['cold'], requires: [['stone_tools'], ['cordage']],
    description: 'Fitted hides stitched with sinew let people work through winters that would otherwise kill.',
    origin: 'pierced two hides with a bone point and drew sinew through the holes', effects: { warmth: 1.25 },
  },
  shelter: {
    name: 'Built shelter', domain: 'construction', kind: 'invention', difficulty: 4, impact: 2, spread: 'common', keep: 'practice', skill: 'building', needs: ['cold', 'crowding'], requires: [['stone_tools', 'cordage']],
    description: 'Frames of poles covered with hide, bark or turf replace caves and thickets.',
    origin: 'leaned poles together, tied the tops and laid hides over them before a storm', absent: { warmth: 0.8, housing: 0.7 },
  },
  spear_thrower: {
    name: 'Spear thrower', noun: 'the spear thrower', domain: 'military', kind: 'invention', difficulty: 10, impact: 1, spread: 'craft', keep: 'practice', skill: 'hunting', needs: ['hunger', 'war'], requires: [['hafting']],
    description: 'A hooked stick lengthens the arm and sends a dart much farther than a hand throw.',
    origin: 'hooked the butt of a dart on a notched stick and threw it across the whole camp', effects: { hunt: 1.2, attack: 1.1 },
  },
  bow: {
    name: 'Bow and arrow', noun: 'the bow and arrow', domain: 'military', kind: 'invention', difficulty: 16, impact: 3, spread: 'craft', keep: 'practice', skill: 'hunting', needs: ['hunger', 'war'], requires: [['cordage'], ['hafting']], resources: [['wood']],
    description: 'Energy stored in bent wood kills quietly from a distance.',
    origin: 'strung a bent sapling and found that it threw a light shaft farther than any arm', effects: { hunt: 1.35, attack: 1.2, defense: 1.12 },
  },
  fishing_gear: {
    name: 'Nets and hooks', domain: 'food', kind: 'invention', difficulty: 9, impact: 2, spread: 'craft', keep: 'practice', skill: 'fishing', needs: ['hunger'], requires: [['cordage', 'stone_tools']], resources: [['coast', 'fresh_water']],
    description: 'Hooks, weirs and knotted nets take far more fish than a spear.',
    origin: 'knotted a mesh of cord across a narrow channel and lifted it full of fish', effects: { fish: 1.5 },
  },
  food_drying: {
    name: 'Drying and smoking food', domain: 'food', kind: 'discovery', difficulty: 10, impact: 2, spread: 'common', keep: 'practice', skill: 'foraging', needs: ['hunger', 'cold'], accident: 0.6, requires: [['fire', 'cordage']],
    description: 'Dried and smoked meat, fish and fruit last through lean seasons.',
    origin: 'left strips of meat hanging above a hearth and found them still good long after fresh meat would have spoiled', effects: { storage: 1.25 },
  },
  herbal_lore: {
    name: 'Herbal lore', domain: 'medicine', kind: 'discovery', difficulty: 8, impact: 2, spread: 'craft', keep: 'either', skill: 'healing', needs: ['disease', 'curiosity'], accident: 0.4, requires: [],
    description: 'Knowing which leaves, barks and roots ease pain, close wounds or stop a fever.',
    origin: 'watched which leaves sick people kept asking for and learned to steep them', effects: { medicine: 1.15, forage: 1.05 },
  },
  rafts: {
    name: 'Rafts and dugouts', domain: 'transport', kind: 'invention', difficulty: 10, impact: 2, spread: 'craft', keep: 'practice', skill: 'seafaring', needs: ['distance', 'hunger'], requires: [['cordage'], ['stone_tools', 'hafting']], resources: [['coast', 'fresh_water'], ['wood']],
    description: 'Lashed logs and hollowed trunks carry people across rivers and along sheltered shores.',
    origin: 'lashed drift logs together and crossed the water without swimming', effects: { sea_travel: 0.4, fish: 1.2, trade: 1.05 },
  },
  cave_art: {
    name: 'Painting and carving', domain: 'society', kind: 'invention', difficulty: 8, impact: 1, spread: 'common', keep: 'practice', skill: 'ritual', needs: ['faith', 'curiosity'], requires: [['fire', 'stone_tools']],
    description: 'Pigment and carving fix an animal, a hand or a story where others can see it later.',
    origin: 'mixed ochre with fat and drew the herd on a rock wall', effects: { leisure: 1.05 },
  },
  music: {
    name: 'Music', domain: 'society', kind: 'invention', difficulty: 7, impact: 1, spread: 'common', keep: 'practice', skill: 'ritual', needs: ['faith', 'curiosity'], requires: [['stone_tools', 'cordage']],
    description: 'Drums, flutes and shared song hold a group together and carry its memory.',
    origin: 'bored holes along a hollow bone and found that each one changed the note', effects: { leisure: 1.1 },
  },
  burial_rites: {
    name: 'Burial rites', domain: 'society', kind: 'invention', difficulty: 6, impact: 1, spread: 'common', keep: 'practice', skill: 'ritual', needs: ['faith', 'disease'], requires: [],
    description: 'Laying the dead to rest with care marks a place and binds the living to it.',
    origin: 'dug a grave for a relative, laid tools beside the body and asked everyone to stand by', effects: { sanitation: 1.05 },
  },
  basketry: {
    name: 'Basketry', domain: 'materials', kind: 'invention', difficulty: 9, impact: 1, spread: 'common', keep: 'practice', skill: 'crafting', needs: ['hunger', 'labour'], requires: [['cordage']],
    description: 'Woven reeds and splints carry and store far more than two hands can.',
    origin: 'wove split reeds round a ring of stakes and carried home more roots than two arms could hold', effects: { forage: 1.15, storage: 1.1 },
  },
  dog_taming: {
    name: 'Tame dogs', domain: 'food', kind: 'discovery', difficulty: 18, impact: 2, spread: 'common', keep: 'practice', skill: 'hunting', needs: ['hunger', 'war'], accident: 0.8, requires: [['fire', 'hafting', 'food_drying']], resources: [['wild_predators']],
    description: 'Wolves that tolerate people become hunters, guards and herders beside them.',
    origin: 'raised orphaned pups on scraps until they hunted at heel', effects: { hunt: 1.2, herd: 1.15, defense: 1.05 },
  },
  // ───────── food production
  animal_husbandry: {
    name: 'Animal husbandry', domain: 'food', kind: 'discovery', difficulty: 28, impact: 4, spread: 'craft', keep: 'practice', skill: 'herding', needs: ['hunger', 'crowding'], requires: [['cordage', 'dog_taming', 'basketry'], ['food_drying', 'dog_taming', 'agriculture']], resources: [['herd_animals']],
    description: 'Herds that are penned, bred and moved give meat, milk, hides and muscle every year.',
    origin: 'drove a few young animals into a brush pen and kept them alive until they bred', effects: { farm: 1.05, trade: 1.05 },
  },
  agriculture: {
    name: 'Agriculture', domain: 'food', kind: 'discovery', difficulty: 31, impact: 5, spread: 'craft', keep: 'practice', skill: 'farming', needs: ['hunger', 'crowding'], accident: 0.3, requires: [['stone_tools'], ['basketry', 'pottery'], ['herbal_lore', 'food_drying']], resources: [['wild_crops']],
    description: 'Saving seed and planting it on purpose feeds many people from one piece of ground.',
    origin: 'noticed grain sprouting where last year\'s baskets had spilled, then cleared the ground and sowed more', effects: { storage: 1.05 },
  },
  irrigation: {
    name: 'Irrigation', domain: 'food', kind: 'invention', difficulty: 30, impact: 3, spread: 'craft', keep: 'practice', skill: 'farming', scale: 80, needs: ['thirst', 'hunger'], requires: [['agriculture'], ['basketry', 'pottery', 'masonry']], resources: [['fresh_water']],
    description: 'Ditches and basins carry river water to fields that rain alone would not keep alive.',
    origin: 'cut a channel through the river bank and led the water between the rows', effects: { farm: 1.3 },
  },
  plough: {
    name: 'Plough', noun: 'the plough', domain: 'food', kind: 'invention', difficulty: 33, impact: 3, spread: 'craft', keep: 'practice', skill: 'farming', scale: 80, needs: ['hunger', 'labour'], requires: [['agriculture'], ['animal_husbandry', 'copper_working', 'hafting']], resources: [['wood']],
    description: 'A pulled blade opens heavy soil that digging sticks cannot.',
    origin: 'dragged a forked branch behind a harnessed animal and opened a clean furrow', effects: { farm: 1.35 },
  },
  crop_rotation: {
    name: 'Crop rotation', domain: 'food', kind: 'discovery', difficulty: 40, impact: 3, spread: 'craft', keep: 'either', skill: 'farming', needs: ['hunger', 'crowding'], requires: [['agriculture'], ['calendar', 'animal_husbandry', 'plough']],
    description: 'Changing what a field grows each year, and resting it, keeps the soil fertile.',
    origin: 'planted beans on a tired field and harvested more grain there the year after', effects: { farm: 1.25, herd: 1.15 },
  },
  granaries: {
    name: 'Granaries', domain: 'food', kind: 'invention', difficulty: 24, impact: 2, spread: 'craft', keep: 'practice', skill: 'building', scale: 60, needs: ['hunger', 'order'], requires: [['agriculture', 'food_drying'], ['pottery', 'basketry', 'shelter', 'brickmaking']],
    description: 'Raised, sealed stores keep a harvest dry and out of reach of mice.',
    origin: 'raised the grain store on flat-topped posts and lost almost none of it to mice', effects: { storage: 1.5 },
  },
  fermentation: {
    name: 'Fermentation', domain: 'food', kind: 'discovery', difficulty: 17, impact: 2, spread: 'craft', keep: 'practice', skill: 'foraging', needs: ['curiosity', 'faith'], accident: 2, requires: [['pottery', 'basketry'], ['agriculture', 'food_drying', 'herbal_lore']],
    description: 'Controlled souring gives beer, bread, cheese and food that keeps.',
    origin: 'forgot a vessel of mashed fruit for several days, then tasted what it had turned into', effects: { storage: 1.1, leisure: 1.1 },
  },
  // ───────── materials
  pottery: {
    name: 'Pottery', domain: 'materials', kind: 'discovery', difficulty: 20, impact: 3, spread: 'craft', keep: 'practice', skill: 'crafting', needs: ['hunger', 'labour'], accident: 1, requires: [['fire'], ['basketry', 'shelter', 'food_drying']], resources: [['clay']],
    description: 'Fired clay makes vessels that hold water, cook stew and keep out vermin.',
    origin: 'found that a clay-lined basket left in the embers had turned hard as stone', effects: { storage: 1.3, trade: 1.05 },
  },
  kiln: {
    name: 'Kiln', noun: 'the kiln', domain: 'materials', kind: 'invention', difficulty: 26, impact: 2, spread: 'craft', keep: 'practice', skill: 'crafting', scale: 60, needs: ['labour', 'trade'], requires: [['pottery'], ['fire']], resources: [['clay', 'stone']],
    description: 'A closed firing chamber reaches heat an open hearth never will.',
    origin: 'walled in the firing pit, left a draught hole and saw the flames turn from red to yellow', effects: { craft: 1.12 },
  },
  weaving: {
    name: 'Weaving', domain: 'materials', kind: 'invention', difficulty: 22, impact: 2, spread: 'craft', keep: 'practice', skill: 'crafting', needs: ['cold', 'trade'], relieves: ['hides', 'cloth'], requires: [['cordage', 'basketry'], ['animal_husbandry', 'agriculture', 'basketry']],
    description: 'Thread crossed on a loom makes cloth lighter and quicker to produce than hides.',
    origin: 'hung weighted threads from a beam and passed another thread between them', effects: { warmth: 1.12, craft: 1.1, fish: 1.05, trade: 1.05 },
  },
  dyeing: {
    name: 'Dyeing', domain: 'materials', kind: 'discovery', difficulty: 17, impact: 1, spread: 'craft', keep: 'practice', skill: 'crafting', needs: ['faith', 'trade'], accident: 1, requires: [['herbal_lore', 'cave_art'], ['weaving', 'sewn_clothing']],
    description: 'Fixed plant and mineral colours turn cloth into a sign of rank and origin.',
    origin: 'boiled a stained hide with crushed roots and could not wash the colour out', effects: { leisure: 1.04, trade: 1.05 },
  },
  mining: {
    name: 'Mining', domain: 'materials', kind: 'invention', difficulty: 22, impact: 2, spread: 'craft', keep: 'practice', skill: 'mining', scale: 60, needs: ['labour', 'trade'], relieves: ['stone', 'salt', 'copper'], requires: [['stone_tools'], ['hafting', 'cordage'], ['fire', 'cave_art', 'shelter']], resources: [['flint', 'stone', 'copper', 'salt', 'gold', 'iron', 'coal']],
    description: 'Shafts and galleries follow good stone, salt and ore below the surface.',
    origin: 'followed a seam of good stone underground and propped the roof with timber', effects: { mine: 1.4, pollution: 0.01 },
  },
  copper_working: {
    name: 'Copper working', domain: 'materials', kind: 'discovery', difficulty: 31, impact: 3, spread: 'craft', keep: 'practice', skill: 'crafting', scale: 90, needs: ['trade', 'labour', 'curiosity'], accident: 0.8, requires: [['fire'], ['kiln', 'mining', 'stone_tools']], resources: [['copper']],
    description: 'Melted copper can be cast into any shape and recast when it breaks.',
    origin: 'saw bright metal run out of a green stone at the edge of a very hot fire', effects: { craft: 1.15, attack: 1.1, farm: 1.03 },
  },
  bronze: {
    name: 'Bronze', domain: 'materials', kind: 'discovery', difficulty: 38, impact: 4, spread: 'craft', keep: 'practice', skill: 'crafting', scale: 150, needs: ['war', 'trade', 'labour'], relieves: ['tools'], accident: 0.5, requires: [['copper_working'], ['kiln']], resources: [['tin'], ['copper']],
    description: 'Copper alloyed with tin is harder than either and takes a lasting edge.',
    origin: 'melted a little tin ore in with the copper and cast a blade that no longer bent', effects: { craft: 1.2, attack: 1.25, mine: 1.12, build: 1.05 },
  },
  iron_smelting: {
    name: 'Iron smelting', domain: 'materials', kind: 'discovery', difficulty: 44, impact: 4, spread: 'craft', keep: 'practice', skill: 'crafting', scale: 300, needs: ['war', 'labour', 'trade'], relieves: ['copper', 'tin', 'tools'], requires: [['kiln'], ['copper_working', 'bronze', 'mining']], resources: [['iron']],
    description: 'Iron ore is common, so iron puts metal tools into ordinary hands.',
    origin: 'packed red ore and charcoal into a tall furnace, blew air for a day and hammered iron from the slag', effects: { craft: 1.25, farm: 1.12, mine: 1.25, attack: 1.25, defense: 1.1, build: 1.08, pollution: 0.02 },
  },
  steel: {
    name: 'Steel', domain: 'materials', kind: 'discovery', difficulty: 52, impact: 3, spread: 'craft', keep: 'practice', skill: 'crafting', scale: 400, needs: ['war', 'labour'], relieves: ['iron', 'tools'], accident: 0.3, requires: [['iron_smelting'], ['kiln'], ['watermill', 'windmill', 'masonry', 'coal_mining']], resources: [['iron']],
    description: 'Iron with a measured trace of carbon is tough enough for swords, springs and rails.',
    origin: 'kept iron sealed in charcoal at white heat for days, then quenched a bar that rang and held its edge', effects: { craft: 1.2, attack: 1.2, build: 1.2, mine: 1.1, farm: 1.05, housing: 1.08 },
  },
  glassmaking: {
    name: 'Glassmaking', domain: 'materials', kind: 'discovery', difficulty: 40, impact: 2, spread: 'craft', keep: 'practice', skill: 'crafting', scale: 150, needs: ['trade', 'curiosity'], accident: 1, requires: [['kiln'], ['pottery', 'copper_working', 'dyeing']],
    description: 'Sand melted with ash becomes beads, vessels, windows and, later, lenses.',
    origin: 'raked a clear, smooth lump out of the kiln ash and set out to make another', effects: { warmth: 1.05, housing: 1.05, trade: 1.05 },
  },
  brickmaking: {
    name: 'Brickmaking', domain: 'construction', kind: 'invention', difficulty: 26, impact: 2, spread: 'craft', keep: 'practice', skill: 'building', scale: 100, needs: ['crowding', 'cold'], relieves: ['wood', 'stone'], requires: [['shelter'], ['pottery', 'agriculture']], resources: [['clay']],
    description: 'Moulded blocks of clay build walls and towns where timber and stone are scarce.',
    origin: 'pressed wet clay and straw into a wooden frame and stacked the dried blocks into a wall', effects: { build: 1.2, housing: 1.2, warmth: 1.08 },
  },
  masonry: {
    name: 'Masonry', domain: 'construction', kind: 'invention', difficulty: 30, impact: 2, spread: 'craft', keep: 'practice', skill: 'building', scale: 100, needs: ['war', 'faith', 'crowding'], relieves: ['wood'], requires: [['stone_tools'], ['shelter', 'burial_rites'], ['hafting', 'copper_working']], resources: [['stone', 'flint']],
    description: 'Dressed stone fitted without gaps stands for centuries.',
    origin: 'dressed the faces of two stones until they met without a gap', effects: { build: 1.25, housing: 1.12, defense: 1.12 },
  },
  concrete: {
    name: 'Concrete', domain: 'construction', kind: 'discovery', difficulty: 46, impact: 2, spread: 'craft', keep: 'practice', skill: 'building', scale: 300, needs: ['crowding', 'order'], relieves: ['stone', 'wood'], accident: 0.3, requires: [['kiln'], ['masonry', 'brickmaking']], resources: [['stone', 'clay']],
    description: 'Burnt lime, sand and rubble pour into any form and set like rock.',
    origin: 'mixed burnt lime with ash and gravel and could not break it once it had dried', effects: { build: 1.3, housing: 1.2, sanitation: 1.05 },
  },
  arch: {
    name: 'Arch', noun: 'the arch', domain: 'construction', kind: 'invention', difficulty: 42, impact: 2, spread: 'craft', keep: 'either', skill: 'building', scale: 250, needs: ['faith', 'order', 'curiosity'], requires: [['masonry', 'brickmaking'], ['geometry', 'tally_marks', 'kiln']],
    description: 'Wedge-shaped blocks leaning on each other span gaps no single beam can.',
    origin: 'set wedge-shaped blocks over a timber form, knocked the timber away and watched the curve stand', effects: { build: 1.15, housing: 1.06 },
  },
  // ───────── transport and the sea
  wheel: {
    name: 'Wheel', noun: 'the wheel', domain: 'transport', kind: 'invention', difficulty: 32, impact: 4, spread: 'craft', keep: 'practice', skill: 'crafting', scale: 120, needs: ['trade', 'labour', 'distance'], requires: [['hafting'], ['pottery', 'animal_husbandry', 'copper_working']], resources: [['wood']],
    description: 'A disc turning on an axle moves loads, clay and, in time, machinery.',
    origin: 'pinned wooden discs to an axle under a sledge and moved a load that no single person had shifted before', effects: { land_travel: 1.25, trade: 1.15, build: 1.12, craft: 1.05 },
  },
  roads: {
    name: 'Built roads', domain: 'transport', kind: 'invention', difficulty: 30, impact: 2, spread: 'craft', keep: 'practice', skill: 'building', needs: ['trade', 'order', 'distance'], requires: [['wheel', 'animal_husbandry', 'masonry'], ['stone_tools']], scale: 200,
    description: 'Drained and surfaced tracks stay open in wet seasons.',
    origin: 'dug drains along both sides of a muddy track and packed it with stone', effects: { land_travel: 1.3, communication: 1.1, trade: 1.1 },
  },
  horse_riding: {
    name: 'Riding', domain: 'transport', kind: 'invention', difficulty: 32, impact: 3, spread: 'craft', keep: 'practice', skill: 'herding', needs: ['distance', 'war', 'trade'], requires: [['animal_husbandry'], ['cordage']], resources: [['herd_animals'], ['open_country']],
    description: 'A rider covers in a day what a walker covers in a week.',
    origin: 'stayed on the back of a half-tame animal, guided it with a rope and rode to the next camp by noon', effects: { land_travel: 1.4, attack: 1.2, herd: 1.25, communication: 1.2, hunt: 1.08 },
  },
  sail: {
    name: 'Sail', noun: 'the sail', domain: 'transport', kind: 'invention', difficulty: 28, impact: 3, spread: 'craft', keep: 'practice', skill: 'seafaring', scale: 80, needs: ['distance', 'trade', 'hunger'], requires: [['rafts'], ['weaving', 'basketry', 'sewn_clothing']], resources: [['coast', 'fresh_water']],
    description: 'Cloth, hide or matting on a mast lets wind do the work of many paddles.',
    origin: 'held a mat up on a pole in a following wind and stopped paddling', effects: { sea_travel: 0.5, fish: 1.2, trade: 1.12 },
  },
  shipbuilding: {
    name: 'Shipbuilding', domain: 'transport', kind: 'invention', difficulty: 40, impact: 3, spread: 'craft', keep: 'practice', skill: 'seafaring', needs: ['trade', 'distance', 'war'], requires: [['sail'], ['copper_working', 'bronze', 'iron_smelting', 'hafting']], resources: [['coast'], ['wood']], scale: 200,
    description: 'Planked hulls on ribs and keel carry cargo through open water.',
    origin: 'pegged planks edge to edge over ribs and launched a hull that rode the swell', effects: { sea_travel: 0.6, fish: 1.3, trade: 1.15 },
  },
  celestial_navigation: {
    name: 'Star navigation', domain: 'transport', kind: 'discovery', difficulty: 40, impact: 3, spread: 'learned', keep: 'either', skill: 'seafaring', needs: ['distance', 'trade', 'curiosity'], requires: [['sail'], ['astronomy', 'calendar', 'tally_marks']], resources: [['coast']],
    description: 'Reading the height of known stars holds a course out of sight of land.',
    origin: 'learned which stars stood over which headland and sailed home without having seen land by day', effects: { sea_travel: 0.4 },
  },
  compass: {
    name: 'Compass', noun: 'the compass', domain: 'transport', kind: 'discovery', difficulty: 49, impact: 3, spread: 'learned', keep: 'either', skill: 'seafaring', needs: ['distance', 'curiosity', 'trade'], accident: 0.8, requires: [['iron_smelting'], ['astronomy', 'shipbuilding', 'philosophy']],
    description: 'A magnetised needle points the way under any sky.',
    origin: 'floated a splinter of lodestone on a chip of wood and saw it turn the same way every time', effects: { sea_travel: 0.5, land_travel: 1.03 },
  },
  cartography: {
    name: 'Map making', domain: 'knowledge', kind: 'invention', difficulty: 42, impact: 2, spread: 'learned', keep: 'books', skill: 'scholarship', needs: ['distance', 'trade', 'war'], requires: [['geometry', 'writing', 'tally_marks'], ['sail', 'roads', 'horse_riding', 'celestial_navigation'], ['writing', 'dyeing']],
    description: 'Coasts, roads and distances drawn to scale let people plan journeys they have not made.',
    origin: 'paced out the coast, set the distances down to one scale and handed the sheet to travellers', effects: { sea_travel: 0.2, land_travel: 1.05, trade: 1.06, research: 1.02 },
  },
  // ───────── number, writing, institutions
  tally_marks: {
    name: 'Tally marks', domain: 'knowledge', kind: 'invention', difficulty: 14, impact: 2, spread: 'craft', keep: 'practice', skill: 'trading', scale: 50, needs: ['trade', 'order', 'curiosity'], requires: [['cave_art', 'stone_tools', 'cordage']],
    description: 'Notches, knots and strokes remember numbers longer than people do.',
    origin: 'cut a notch in a bone for every night until the moon came round again', effects: { trade: 1.08, research: 1.03 },
  },
  mathematics: {
    name: 'Mathematics', domain: 'science', kind: 'discovery', difficulty: 41, impact: 4, spread: 'learned', keep: 'either', skill: 'scholarship', needs: ['order', 'trade', 'curiosity'], requires: [['tally_marks'], ['writing', 'calendar', 'currency', 'astronomy', 'irrigation']], scale: 500,
    description: 'Rules for number that hold whatever is being counted.',
    origin: 'worked out rules for sharing and multiplying that gave the right answer for grain, land and days alike', effects: { research: 1.1, trade: 1.05, build: 1.05 },
  },
  geometry: {
    name: 'Geometry', domain: 'science', kind: 'discovery', difficulty: 44, impact: 3, spread: 'learned', keep: 'either', skill: 'scholarship', needs: ['order', 'curiosity', 'faith'], requires: [['mathematics', 'tally_marks'], ['masonry', 'irrigation', 'astronomy', 'weaving']], scale: 500,
    description: 'Proven relations of line, angle and area measure fields, buildings and the sky.',
    origin: 'stretched a knotted cord into a triangle and showed why one corner always came out square', effects: { research: 1.05, build: 1.1 },
  },
  writing: {
    name: 'Writing', domain: 'knowledge', kind: 'invention', difficulty: 42, impact: 5, spread: 'learned', keep: 'practice', skill: 'scholarship', needs: ['order', 'trade', 'faith'], requires: [['tally_marks'], ['cave_art', 'pottery', 'dyeing'], ['agriculture', 'animal_husbandry', 'granaries', 'sail']], scale: 500,
    description: 'Signs that stand for speech let words outlive the person who said them.',
    origin: 'began to use one fixed sign for each spoken word, and another person read the message back', effects: { research: 1.15, communication: 1.3, trade: 1.08 },
  },
  alphabet: {
    name: 'Alphabet', noun: 'the alphabet', domain: 'knowledge', kind: 'invention', difficulty: 46, impact: 3, spread: 'learned', keep: 'books', skill: 'scholarship', needs: ['trade', 'order'], requires: [['writing'], ['sail', 'roads', 'wheel', 'horse_riding', 'currency']],
    description: 'A few dozen signs for single sounds can be learned in weeks instead of years.',
    origin: 'threw out the word signs and kept only enough marks to spell each sound', effects: { research: 1.04, communication: 1.1, trade: 1.04 },
  },
  calendar: {
    name: 'Calendar', noun: 'the calendar', domain: 'knowledge', kind: 'invention', difficulty: 26, impact: 2, spread: 'learned', keep: 'either', skill: 'ritual', scale: 80, needs: ['faith', 'hunger', 'order'], requires: [['tally_marks'], ['agriculture', 'herbal_lore', 'burial_rites', 'animal_husbandry', 'fishing_gear']],
    description: 'A counted year tells people when to plant, move, fish and feast.',
    origin: 'counted the days between two midsummer sunrises behind the same hill', effects: { farm: 1.06, research: 1.02 },
  },
  astronomy: {
    name: 'Astronomy', domain: 'science', kind: 'discovery', difficulty: 38, impact: 3, spread: 'learned', keep: 'either', skill: 'scholarship', scale: 250, needs: ['curiosity', 'faith', 'distance'], requires: [['calendar'], ['writing', 'masonry', 'burial_rites', 'sail']],
    description: 'Long records of sun, moon and planets make their movements predictable.',
    origin: 'kept a record of where the wandering stars stood each month and predicted where the brightest would rise', effects: { research: 1.05 },
  },
  paper: {
    name: 'Paper', domain: 'materials', kind: 'invention', difficulty: 46, impact: 3, spread: 'craft', keep: 'either', skill: 'crafting', needs: ['order', 'trade', 'curiosity'], accident: 0.4, requires: [['writing'], ['weaving', 'basketry', 'dyeing']], resources: [['wood']],
    description: 'Pulped fibre dried in sheets is cheaper than hide and lighter than clay.',
    origin: 'spread beaten rags and bark on a screen, dried the film and wrote on it', effects: { research: 1.05, communication: 1.12 },
  },
  printing: {
    name: 'Printing', domain: 'information', kind: 'invention', difficulty: 56, impact: 4, spread: 'craft', keep: 'either', skill: 'crafting', needs: ['order', 'faith', 'trade'], requires: [['paper'], ['writing'], ['dyeing', 'bronze', 'iron_smelting']], scale: 700,
    description: 'Inked type copies in an hour what a scribe copies in a month.',
    origin: 'set carved letters in a frame, inked them and pulled one identical page after another', effects: { research: 1.25, communication: 1.4, leisure: 1.06 },
  },
  libraries: {
    name: 'Libraries', domain: 'knowledge', kind: 'invention', difficulty: 43, impact: 2, spread: 'learned', keep: 'books', skill: 'scholarship', needs: ['order', 'curiosity', 'faith'], requires: [['writing'], ['paper', 'brickmaking', 'masonry', 'law_codes']], scale: 700,
    description: 'Ordered collections of texts keep knowledge safe from the death of any one teacher.',
    origin: 'gathered the scattered records under one roof, sorted them and made a list of where each one lay', effects: { research: 1.08 },
  },
  schooling: {
    name: 'Schooling', domain: 'knowledge', kind: 'invention', difficulty: 44, impact: 3, spread: 'learned', keep: 'either', skill: 'scholarship', needs: ['order', 'faith', 'curiosity'], requires: [['writing', 'philosophy'], ['mathematics', 'alphabet', 'law_codes', 'calendar']], scale: 700,
    description: 'Teaching many children together makes skill depend less on who their parents are.',
    origin: 'gathered children who were not kin and taught them the same lessons each morning', effects: { research: 1.06 },
  },
  philosophy: {
    name: 'Philosophy', domain: 'society', kind: 'invention', difficulty: 41, impact: 2, spread: 'learned', keep: 'either', skill: 'scholarship', needs: ['curiosity', 'faith', 'order'], requires: [['writing', 'burial_rites'], ['astronomy', 'law_codes', 'mathematics', 'alphabet', 'music']], scale: 500,
    description: 'Arguing from reasons instead of custom opens every question to anyone.',
    origin: 'asked listeners to give reasons for what everyone took for granted and answered them point by point', effects: { research: 1.06, leisure: 1.03 },
  },
  law_codes: {
    name: 'Law codes', domain: 'society', kind: 'invention', difficulty: 40, impact: 3, spread: 'learned', keep: 'either', skill: 'leadership', needs: ['order', 'crowding', 'trade'], requires: [['writing', 'tally_marks'], ['agriculture', 'animal_husbandry', 'masonry', 'currency']], scale: 500,
    description: 'Fixed penalties and rights make judgement less a matter of who is asking.',
    origin: 'listed the penalties for common offences and had them read out so that every case was judged alike', effects: { trade: 1.08 },
  },
  currency: {
    name: 'Currency', domain: 'society', kind: 'invention', difficulty: 38, impact: 3, spread: 'common', keep: 'practice', skill: 'trading', needs: ['trade', 'order'], requires: [['tally_marks'], ['copper_working', 'bronze', 'writing', 'dyeing']], resources: [['gold', 'copper', 'salt']], scale: 500,
    description: 'An agreed token of value saves traders from having to want each other\'s goods.',
    origin: 'paid debts with stamped pieces of equal weight until others began to accept them without weighing', effects: { trade: 1.25 },
  },
  banking: {
    name: 'Banking', domain: 'society', kind: 'invention', difficulty: 51, impact: 2, spread: 'learned', keep: 'either', skill: 'trading', needs: ['trade', 'war', 'order'], requires: [['currency'], ['writing', 'mathematics']], scale: 900,
    description: 'Deposits, loans and bills put idle savings to work far from where they were made.',
    origin: 'lent out other people\'s deposits at interest and honoured a letter of credit from another town', effects: { trade: 1.2, industry: 0.02 },
  },
  bureaucracy: {
    name: 'Bureaucracy', domain: 'society', kind: 'invention', difficulty: 44, impact: 2, spread: 'learned', keep: 'either', skill: 'leadership', needs: ['order', 'war'], requires: [['writing', 'tally_marks'], ['law_codes', 'granaries', 'currency']], scale: 700,
    description: 'Permanent offices with records outlast any single ruler.',
    origin: 'gave each official one duty, one ledger and a rule for handing both to a successor', effects: { communication: 1.08, trade: 1.04, storage: 1.08 },
  },
  // ───────── war
  fortification: {
    name: 'Fortification', domain: 'military', kind: 'invention', difficulty: 26, impact: 2, spread: 'craft', keep: 'practice', skill: 'building', scale: 100, needs: ['war', 'crowding'], requires: [['shelter'], ['masonry', 'brickmaking', 'hafting']],
    description: 'Ditches, banks and walls let a few people hold a place against many.',
    origin: 'dug a ditch round the houses, piled the earth inside it and set a fence on top', effects: { defense: 1.4 },
  },
  siege_engines: {
    name: 'Siege engines', domain: 'military', kind: 'invention', difficulty: 43, impact: 2, spread: 'craft', keep: 'either', skill: 'engineering', needs: ['war'], requires: [['cordage'], ['wheel', 'hafting'], ['fortification', 'geometry']], resources: [['wood']], scale: 400,
    description: 'Rams, towers and stone throwers turn walls from an answer into a delay.',
    origin: 'loaded one end of a pivoted beam and threw a boulder over a wall', effects: { attack: 1.15 },
  },
  composite_bow: {
    name: 'Composite bow', noun: 'the composite bow', domain: 'military', kind: 'invention', difficulty: 34, impact: 2, spread: 'craft', keep: 'practice', skill: 'crafting', needs: ['war', 'hunger'], requires: [['bow'], ['animal_husbandry', 'horse_riding']],
    description: 'Layers of horn, wood and sinew give a short bow the power of a long one.',
    origin: 'glued horn to the belly of a short bow and sinew to its back and outshot every longbow in camp', effects: { attack: 1.15, hunt: 1.1, defense: 1.05 },
  },
  stirrup: {
    name: 'Stirrup', noun: 'the stirrup', domain: 'military', kind: 'invention', difficulty: 35, impact: 2, spread: 'craft', keep: 'practice', skill: 'fighting', needs: ['war', 'distance'], requires: [['horse_riding'], ['copper_working', 'iron_smelting', 'weaving', 'cordage']],
    description: 'A foothold steadies the rider, who can now strike with the weight of the horse.',
    origin: 'hung two loops from a saddle cloth, stood up in them and struck without falling', effects: { attack: 1.15, land_travel: 1.05 },
  },
  gunpowder: {
    name: 'Gunpowder', domain: 'military', kind: 'discovery', difficulty: 53, impact: 4, spread: 'learned', keep: 'either', skill: 'crafting', needs: ['curiosity', 'war', 'faith'], accident: 1.2, requires: [['mining', 'herbal_lore'], ['kiln', 'dyeing', 'glassmaking', 'fermentation'], ['writing', 'mathematics']], scale: 500,
    description: 'Saltpetre, sulphur and charcoal burn fast enough to break rock and throw shot.',
    origin: 'ground saltpetre, sulphur and charcoal together for a remedy and lost a door when it caught fire', effects: { attack: 1.15, mine: 1.25, defense: 1.08 },
  },
  firearms: {
    name: 'Firearms', domain: 'military', kind: 'invention', difficulty: 58, impact: 3, spread: 'craft', keep: 'either', skill: 'crafting', needs: ['war', 'hunger'], requires: [['gunpowder'], ['iron_smelting', 'bronze', 'steel'], ['mechanics', 'siege_engines', 'artillery']], scale: 700,
    description: 'A hand-held barrel lets a recruit defeat a trained and armoured fighter.',
    origin: 'shortened a barrel, fixed it to a stock and lit the charge with a trigger', effects: { attack: 1.6, defense: 1.3, hunt: 1.35 },
  },
  artillery: {
    name: 'Artillery', domain: 'military', kind: 'invention', difficulty: 57, impact: 3, spread: 'craft', keep: 'either', skill: 'engineering', needs: ['war'], requires: [['gunpowder'], ['bronze', 'iron_smelting', 'steel'], ['siege_engines', 'geometry']], scale: 700,
    description: 'Cast guns break walls that starved out older armies.',
    origin: 'cast a thick tube closed at one end and put a stone ball through a wall with it', effects: { attack: 1.45, defense: 1.15 },
  },
  // ───────── medicine and public works
  surgery: {
    name: 'Surgery', domain: 'medicine', kind: 'invention', difficulty: 36, impact: 2, spread: 'learned', keep: 'either', skill: 'healing', scale: 100, needs: ['war', 'disease'], requires: [['herbal_lore'], ['copper_working', 'iron_smelting', 'hafting']],
    description: 'Cutting, cleaning and stitching saves people whom herbs cannot.',
    origin: 'opened a festering wound, cleaned it, stitched it shut and saw the patient walk again', effects: { medicine: 1.15 },
  },
  anatomy: {
    name: 'Anatomy', domain: 'medicine', kind: 'discovery', difficulty: 50, impact: 2, spread: 'learned', keep: 'books', skill: 'healing', needs: ['disease', 'curiosity', 'war'], requires: [['surgery'], ['writing', 'philosophy']], scale: 400,
    description: 'Careful dissection shows how the parts of a body are arranged and what each one does.',
    origin: 'dissected the dead, drew what was there and corrected what the old texts had guessed', effects: { medicine: 1.12, research: 1.02 },
  },
  sanitation: {
    name: 'Sanitation', domain: 'medicine', kind: 'invention', difficulty: 40, impact: 3, spread: 'craft', keep: 'either', skill: 'building', needs: ['disease', 'crowding'], requires: [['brickmaking', 'masonry', 'pottery'], ['irrigation', 'herbal_lore', 'law_codes']], scale: 300,
    description: 'Drains, latrines and clean wells break the path from one person\'s waste to another\'s mouth.',
    origin: 'moved the latrines downhill of the well, laid covered drains and counted fewer sick children', effects: { sanitation: 1.5 },
  },
  aqueducts: {
    name: 'Aqueducts', domain: 'construction', kind: 'invention', difficulty: 45, impact: 2, spread: 'craft', keep: 'either', skill: 'engineering', needs: ['thirst', 'crowding', 'order'], requires: [['irrigation', 'sanitation'], ['arch', 'masonry', 'concrete'], ['geometry', 'mathematics', 'tally_marks']], scale: 500,
    description: 'A channel with a steady slope brings clean water from distant hills.',
    origin: 'levelled a channel from the hills so evenly that spring water reached the houses by itself', effects: { sanitation: 1.35, farm: 1.05 },
  },
  inoculation: {
    name: 'Inoculation', domain: 'medicine', kind: 'discovery', difficulty: 48, impact: 3, spread: 'learned', keep: 'either', skill: 'healing', needs: ['disease'], requires: [['herbal_lore'], ['animal_husbandry', 'surgery', 'writing']],
    description: 'A small, deliberate infection protects against the full disease.',
    origin: 'scratched matter from a mild case into the arms of healthy children and saw them spared in the next outbreak', effects: { medicine: 1.2 },
  },
  germ_theory: {
    name: 'Germ theory', domain: 'medicine', kind: 'discovery', difficulty: 66, impact: 4, spread: 'learned', keep: 'books', skill: 'healing', needs: ['disease', 'curiosity'], requires: [['optics'], ['scientific_method', 'chemistry'], ['anatomy', 'fermentation', 'inoculation']], scale: 900,
    description: 'Many diseases are caused by living things too small to see.',
    origin: 'boiled one flask of broth and left another alone, and showed under the lens what had grown in the second', effects: { medicine: 1.4, sanitation: 1.4 },
  },
  vaccines: {
    name: 'Vaccines', domain: 'medicine', kind: 'invention', difficulty: 69, impact: 4, spread: 'learned', keep: 'books', skill: 'healing', needs: ['disease'], requires: [['inoculation', 'germ_theory'], ['scientific_method'], ['germ_theory', 'chemistry']], scale: 1000,
    description: 'Weakened or harmless germs train the body without making it ill.',
    origin: 'weakened a culture in the laboratory, injected it and showed that the disease no longer took hold', effects: { medicine: 1.5, herd: 1.08 },
  },
  antibiotics: {
    name: 'Antibiotics', domain: 'medicine', kind: 'discovery', difficulty: 74, impact: 4, spread: 'learned', keep: 'books', skill: 'healing', needs: ['disease', 'war'], accident: 1, requires: [['germ_theory'], ['chemistry']], scale: 1200,
    description: 'Substances made by moulds kill bacteria inside a living patient.',
    origin: 'found a spoiled culture plate where nothing grew around a patch of mould', effects: { medicine: 1.7, herd: 1.1 },
  },
  // ───────── machines and science
  watermill: {
    name: 'Watermill', noun: 'the watermill', domain: 'energy', kind: 'invention', difficulty: 43, impact: 3, spread: 'craft', keep: 'either', skill: 'engineering', needs: ['labour', 'hunger'], requires: [['wheel'], ['irrigation', 'geometry', 'rafts']], resources: [['fresh_water'], ['wood']], scale: 250,
    description: 'A river turns the millstones and later the hammers, saws and bellows.',
    origin: 'fixed paddles to a wheel in the stream and geared it to a millstone', effects: { craft: 1.25, storage: 1.05 },
  },
  windmill: {
    name: 'Windmill', noun: 'the windmill', domain: 'energy', kind: 'invention', difficulty: 46, impact: 2, spread: 'craft', keep: 'either', skill: 'engineering', needs: ['labour', 'thirst', 'hunger'], requires: [['wheel'], ['sail', 'watermill']], resources: [['wood']], scale: 250,
    description: 'Sails on a tower grind grain and lift water where no river runs.',
    origin: 'put cloth sails on a tower wheel and ground grain on a windy afternoon', effects: { craft: 1.15, farm: 1.05 },
  },
  optics: {
    name: 'Optics', domain: 'science', kind: 'discovery', difficulty: 55, impact: 3, spread: 'learned', keep: 'books', skill: 'scholarship', needs: ['curiosity', 'war', 'distance'], requires: [['glassmaking'], ['geometry', 'astronomy']], scale: 500,
    description: 'Ground lenses show the very small and the very distant.',
    origin: 'held two ground lenses in line and read a sign across the valley', effects: { research: 1.06, sea_travel: 0.05 },
  },
  mechanics: {
    name: 'Mechanics', domain: 'science', kind: 'discovery', difficulty: 53, impact: 3, spread: 'learned', keep: 'books', skill: 'engineering', needs: ['labour', 'curiosity', 'war'], requires: [['wheel'], ['geometry', 'mathematics'], ['watermill', 'windmill', 'siege_engines', 'arch', 'shipbuilding']], scale: 500,
    description: 'Laws of force, lever and motion replace trial and error in machines.',
    origin: 'measured levers, weights and ramps until one rule predicted them all', effects: { craft: 1.15, build: 1.15, mine: 1.1, farm: 1.03, research: 1.04 },
  },
  calculus: {
    name: 'Calculus', domain: 'science', kind: 'discovery', difficulty: 62, impact: 3, spread: 'learned', keep: 'books', skill: 'scholarship', needs: ['curiosity'], requires: [['geometry'], ['mathematics'], ['astronomy', 'mechanics', 'optics']], scale: 900,
    description: 'A mathematics of change describes orbits, flows and anything that varies.',
    origin: 'summed ever thinner slices under a curve and found the exact area and the slope by one method', effects: { research: 1.08 },
  },
  scientific_method: {
    name: 'Scientific method', noun: 'the scientific method', domain: 'science', kind: 'invention', difficulty: 60, impact: 5, spread: 'learned', keep: 'books', skill: 'scholarship', needs: ['curiosity'], requires: [['philosophy', 'mathematics'], ['printing', 'libraries', 'schooling'], ['optics', 'mechanics', 'astronomy', 'anatomy']], scale: 1000,
    description: 'Claims are tested by experiments that others can repeat.',
    origin: 'published an experiment with every step written down and invited rivals to repeat it', effects: { research: 2.2 },
  },
  chemistry: {
    name: 'Chemistry', domain: 'science', kind: 'discovery', difficulty: 64, impact: 4, spread: 'learned', keep: 'books', skill: 'scholarship', needs: ['curiosity', 'labour', 'disease'], requires: [['scientific_method'], ['glassmaking', 'gunpowder', 'dyeing', 'steel']], scale: 900,
    description: 'Elements combine in fixed proportions, so substances can be designed.',
    origin: 'weighed everything before and after burning and showed that nothing had been lost', effects: { research: 1.08, medicine: 1.1, craft: 1.1, farm: 1.05 },
  },
  steam_engine: {
    name: 'Steam engine', noun: 'the steam engine', domain: 'energy', kind: 'invention', difficulty: 66, impact: 5, spread: 'learned', keep: 'either', skill: 'engineering', needs: ['labour', 'trade'], relieves: ['energy'], requires: [['mechanics'], ['steel', 'iron_smelting'], ['coal_mining', 'scientific_method', 'chemistry']], resources: [['coal', 'wood']], scale: 1200,
    description: 'Boiling water does the work of hundreds of arms wherever there is fuel.',
    origin: 'let steam push a piston, cooled it to pull the piston back and pumped a flooded shaft dry', effects: { industry: 0.15, craft: 1.4, mine: 1.5, sea_travel: 0.2, pollution: 0.12, fish: 1.15 },
  },
  thermodynamics: {
    name: 'Thermodynamics', domain: 'science', kind: 'discovery', difficulty: 69, impact: 2, spread: 'learned', keep: 'books', skill: 'scholarship', needs: ['curiosity', 'labour'], requires: [['calculus'], ['steam_engine', 'chemistry'], ['scientific_method']], scale: 1000,
    description: 'Heat and work are one quantity, and no engine escapes its limits.',
    origin: 'measured the heat going into an engine and the work coming out and proved a limit no design could pass', effects: { research: 1.05, craft: 1.05 },
  },
  machine_tools: {
    name: 'Machine tools', domain: 'industry', kind: 'invention', difficulty: 66, impact: 3, spread: 'craft', keep: 'either', skill: 'engineering', needs: ['labour', 'war'], relieves: ['machines'], requires: [['mechanics'], ['steel', 'iron_smelting'], ['steam_engine', 'watermill', 'windmill']], scale: 1000,
    description: 'Lathes and mills that cut metal precisely make parts that fit any copy of a machine.',
    origin: 'built a lathe with a guided cutter and turned two screws that fitted the same nut', effects: { industry: 0.1, craft: 1.45, mine: 1.15, build: 1.1 },
  },
  factories: {
    name: 'Factories', domain: 'industry', kind: 'invention', difficulty: 66, impact: 5, spread: 'craft', keep: 'either', skill: 'engineering', needs: ['trade', 'labour', 'crowding'], relieves: ['tools', 'cloth'], requires: [['machine_tools'], ['steam_engine', 'watermill', 'electricity'], ['banking', 'bureaucracy', 'currency']], scale: 1500,
    description: 'Powered machines under one roof with divided labour multiply what each worker makes.',
    origin: 'put a hall full of machines on one drive shaft, gave each worker one task and undersold the workshops nearby', effects: { industry: 0.25, craft: 1.9, pollution: 0.2, trade: 1.1 },
  },
  railways: {
    name: 'Railways', domain: 'transport', kind: 'invention', difficulty: 66, impact: 4, spread: 'craft', keep: 'either', skill: 'engineering', needs: ['trade', 'distance', 'war'], requires: [['steam_engine', 'electricity', 'combustion_engine'], ['roads', 'mining'], ['steel', 'iron_smelting'], ['machine_tools']], scale: 1500,
    description: 'Trains on iron rails move goods and people faster than any animal, in any season.',
    origin: 'set an engine on rails and hauled a train of loaded wagons to the next town', effects: { land_travel: 2, trade: 1.35, industry: 0.05, communication: 1.2 },
  },
  coal_mining: {
    name: 'Coal mining', domain: 'energy', kind: 'invention', difficulty: 48, impact: 2, spread: 'craft', keep: 'practice', skill: 'mining', needs: ['cold', 'labour'], relieves: ['wood'], requires: [['mining'], ['iron_smelting', 'brickmaking', 'kiln']], resources: [['coal']],
    description: 'Coal dug at depth gives more heat than the forests can.',
    origin: 'burned the black stone from a cliff, then sank a shaft to follow the seam', effects: { mine: 1.2, warmth: 1.1, industry: 0.04, pollution: 0.05 },
  },
  electromagnetism: {
    name: 'Electromagnetism', domain: 'science', kind: 'discovery', difficulty: 68, impact: 4, spread: 'learned', keep: 'books', skill: 'scholarship', needs: ['curiosity'], accident: 0.3, requires: [['scientific_method'], ['compass', 'copper_working'], ['calculus', 'chemistry', 'glassmaking']], scale: 1000,
    description: 'Electricity and magnetism are one force, and each can produce the other.',
    origin: 'closed a circuit beside a compass and saw the needle swing', effects: { research: 1.05 },
  },
  electricity: {
    name: 'Electric power', domain: 'energy', kind: 'invention', difficulty: 71, impact: 5, spread: 'craft', keep: 'either', skill: 'engineering', needs: ['labour', 'crowding'], requires: [['electromagnetism'], ['steam_engine', 'watermill', 'windmill'], ['machine_tools', 'copper_working']], resources: [['copper']], scale: 1500,
    description: 'Generators and wires deliver power, light and heat to every room.',
    origin: 'spun a coil between magnets, ran the wire across the street and lit a lamp at the other end', effects: { industry: 0.12, craft: 1.35, leisure: 1.12, housing: 1.15, warmth: 1.1, mine: 1.15 },
  },
  telegraph: {
    name: 'Telegraph', noun: 'the telegraph', domain: 'information', kind: 'invention', difficulty: 69, impact: 4, spread: 'craft', keep: 'either', skill: 'engineering', needs: ['distance', 'war', 'trade'], requires: [['electromagnetism'], ['alphabet', 'writing'], ['railways', 'chemistry', 'copper_working']], resources: [['copper']], scale: 1200,
    description: 'Pulses on a wire outrun every messenger.',
    origin: 'sent long and short pulses down a wire and had them read back as words from the far end', effects: { communication: 2, trade: 1.1, research: 1.04 },
  },
  telephone: {
    name: 'Telephone', noun: 'the telephone', domain: 'information', kind: 'invention', difficulty: 72, impact: 3, spread: 'craft', keep: 'either', skill: 'engineering', needs: ['distance', 'trade'], requires: [['telegraph'], ['electricity', 'music']], resources: [['copper']], scale: 1500,
    description: 'A voice carried on a wire needs no operator who knows the code.',
    origin: 'made a thin plate tremble at one end of a wire and heard the same words at the other', effects: { communication: 1.4, trade: 1.05 },
  },
  radio: {
    name: 'Radio', domain: 'information', kind: 'invention', difficulty: 74, impact: 4, spread: 'learned', keep: 'either', skill: 'engineering', needs: ['distance', 'war', 'curiosity'], requires: [['electromagnetism'], ['telegraph', 'telephone', 'electricity'], ['calculus']], scale: 1500,
    description: 'Waves without wires reach ships, soldiers and whole nations at once.',
    origin: 'drew a spark in one room and saw a loop of wire answer in another with nothing between them', effects: { communication: 1.5, leisure: 1.12, sea_travel: 0.05, defense: 1.08 },
  },
  combustion_engine: {
    name: 'Combustion engine', noun: 'the combustion engine', domain: 'energy', kind: 'invention', difficulty: 71, impact: 4, spread: 'craft', keep: 'either', skill: 'engineering', needs: ['labour', 'distance', 'war'], relieves: ['energy', 'coal'], requires: [['mechanics'], ['thermodynamics', 'steam_engine'], ['machine_tools'], ['oil_refining', 'coal_mining']], resources: [['oil', 'coal']], scale: 1500,
    description: 'Fuel burned inside the cylinder packs great power into a small machine.',
    origin: 'fired a mist of fuel inside the cylinder itself and ran an engine without a boiler', effects: { industry: 0.08, craft: 1.1, farm: 1.35, mine: 1.2, build: 1.2, sea_travel: 0.1, pollution: 0.14 },
  },
  oil_refining: {
    name: 'Oil refining', domain: 'industry', kind: 'invention', difficulty: 70, impact: 3, spread: 'learned', keep: 'either', skill: 'engineering', needs: ['labour', 'trade'], relieves: ['energy', 'coal'], requires: [['chemistry'], ['steam_engine', 'coal_mining', 'glassmaking']], resources: [['oil']], scale: 1200,
    description: 'Distilling crude oil gives lamp fuel, motor fuel and raw material for chemistry.',
    origin: 'heated rock oil in a still and drew off fuels one after another as the temperature rose', effects: { industry: 0.05, pollution: 0.1, trade: 1.05 },
  },
  automobile: {
    name: 'Automobile', noun: 'the automobile', domain: 'transport', kind: 'invention', difficulty: 72, impact: 4, spread: 'craft', keep: 'either', skill: 'engineering', needs: ['distance', 'trade'], requires: [['combustion_engine', 'electricity'], ['roads', 'wheel'], ['machine_tools', 'factories']], scale: 1500,
    description: 'Self-driven vehicles make distance a matter of hours and remake towns around roads.',
    origin: 'mounted an engine on a light carriage and drove it to the next town and back', effects: { land_travel: 1.8, trade: 1.12, farm: 1.12, pollution: 0.12, leisure: 1.05 },
  },
  flight: {
    name: 'Powered flight', domain: 'transport', kind: 'invention', difficulty: 75, impact: 4, spread: 'learned', keep: 'either', skill: 'engineering', needs: ['curiosity', 'war', 'distance'], requires: [['combustion_engine'], ['mechanics', 'calculus'], ['weaving', 'plastics', 'steel']], scale: 1500,
    description: 'Lift from a moving wing carries people over mountains, seas and front lines.',
    origin: 'kept a powered glider in the air for the length of a field and landed it whole', effects: { land_travel: 1.6, attack: 1.4, sea_travel: 0.1, trade: 1.08, pollution: 0.03 },
  },
  fertilizer: {
    name: 'Synthetic fertilizer', domain: 'food', kind: 'invention', difficulty: 73, impact: 4, spread: 'craft', keep: 'either', skill: 'farming', needs: ['hunger', 'crowding'], requires: [['chemistry'], ['agriculture'], ['electricity', 'thermodynamics', 'mining']], scale: 1500,
    description: 'Nitrogen fixed from air under pressure removes the oldest limit on harvests.',
    origin: 'forced nitrogen and hydrogen together under pressure and spread the product on a test strip that outgrew the rest', effects: { farm: 1.9, pollution: 0.05 },
  },
  refrigeration: {
    name: 'Refrigeration', domain: 'food', kind: 'invention', difficulty: 71, impact: 3, spread: 'craft', keep: 'either', skill: 'engineering', needs: ['hunger', 'trade'], requires: [['thermodynamics'], ['electricity', 'steam_engine'], ['chemistry']], scale: 1500,
    description: 'Pumped cold keeps food and medicine good for months and across oceans.',
    origin: 'compressed a gas, let it expand through a coil and made ice in midsummer', effects: { storage: 1.7, medicine: 1.05, fish: 1.15, leisure: 1.05 },
  },
  plastics: {
    name: 'Plastics', domain: 'materials', kind: 'invention', difficulty: 74, impact: 3, spread: 'craft', keep: 'either', skill: 'engineering', needs: ['trade', 'labour'], relieves: ['copper', 'iron'], accident: 0.5, requires: [['chemistry'], ['oil_refining', 'coal_mining'], ['factories', 'electricity']], resources: [['oil', 'coal']], scale: 1500,
    description: 'Long-chain molecules mould into cheap, light, lasting goods.',
    origin: 'could not scrape a hardened resin out of the flask and realised that it could be moulded', effects: { industry: 0.03, craft: 1.2, storage: 1.1, pollution: 0.08 },
  },
  // ───────── modern science
  evolutionary_biology: {
    name: 'Evolution', noun: 'the principle of evolution', domain: 'science', kind: 'discovery', difficulty: 65, impact: 3, spread: 'learned', keep: 'books', skill: 'scholarship', needs: ['curiosity'], requires: [['scientific_method'], ['animal_husbandry', 'agriculture', 'cartography'], ['anatomy', 'shipbuilding', 'optics']], scale: 900,
    description: 'Species change over time because some individuals leave more offspring than others.',
    origin: 'compared specimens from many places and showed that each kind had grown out of an older one', effects: { research: 1.03, farm: 1.03, herd: 1.05 },
  },
  genetics: {
    name: 'Genetics', domain: 'science', kind: 'discovery', difficulty: 74, impact: 3, spread: 'learned', keep: 'books', skill: 'scholarship', needs: ['curiosity', 'hunger', 'disease'], requires: [['evolutionary_biology', 'scientific_method'], ['crop_rotation', 'animal_husbandry', 'optics'], ['chemistry', 'mathematics']], scale: 1200,
    description: 'Inherited traits follow countable units passed from parent to child.',
    origin: 'crossed plants generation after generation, counted every offspring and found the same ratios each time', effects: { farm: 1.3, herd: 1.2, medicine: 1.1, research: 1.03 },
  },
  atomic_physics: {
    name: 'Atomic physics', domain: 'science', kind: 'discovery', difficulty: 78, impact: 4, spread: 'learned', keep: 'books', skill: 'scholarship', needs: ['curiosity', 'war'], accident: 0.2, requires: [['chemistry'], ['electromagnetism'], ['calculus']], scale: 1800,
    description: 'Atoms have parts, and the forces between them hold enormous energy.',
    origin: 'fired particles at a thin metal foil and found that a few came straight back', effects: { research: 1.06 },
  },
  nuclear_power: {
    name: 'Nuclear power', domain: 'energy', kind: 'invention', difficulty: 84, impact: 5, spread: 'learned', keep: 'books', skill: 'engineering', needs: ['war', 'labour', 'crowding'], relieves: ['energy', 'coal', 'oil'], requires: [['atomic_physics'], ['electricity'], ['machine_tools', 'factories']], resources: [['uranium']], scale: 2200,
    description: 'A controlled chain reaction gives steady power, and an uncontrolled one a terrible weapon.',
    origin: 'stacked uranium and graphite until the counters showed a reaction that kept itself going', effects: { industry: 0.05, craft: 1.1, attack: 1.4, pollution: -0.12 },
  },
  solar_power: {
    name: 'Solar power', domain: 'energy', kind: 'invention', difficulty: 82, impact: 3, spread: 'craft', keep: 'either', skill: 'engineering', needs: ['labour', 'crowding', 'curiosity'], relieves: ['energy', 'coal', 'oil'], requires: [['electronics', 'atomic_physics'], ['electricity']], scale: 1800,
    description: 'Treated crystals turn sunlight straight into current with nothing to burn.',
    origin: 'shone a lamp on a treated crystal and saw the meter move with no battery attached', effects: { craft: 1.05, pollution: -0.2, industry: 0.02 },
  },
  fusion_power: {
    name: 'Fusion power', domain: 'energy', kind: 'invention', difficulty: 95, impact: 5, spread: 'learned', keep: 'books', skill: 'engineering', needs: ['labour', 'crowding', 'curiosity'], relieves: ['energy', 'uranium'], requires: [['atomic_physics'], ['computing'], ['nuclear_power', 'refrigeration'], ['artificial_intelligence', 'robotics', 'automation']], scale: 3500,
    description: 'Fused hydrogen releases the energy of a star without its waste lasting for ages.',
    origin: 'held a hydrogen plasma long enough for it to give back more energy than the magnets used', effects: { craft: 1.3, industry: 0.05, pollution: -0.3, housing: 1.1, mine: 1.15 },
  },
  // ───────── information age
  electronics: {
    name: 'Electronics', domain: 'information', kind: 'invention', difficulty: 78, impact: 4, spread: 'learned', keep: 'books', skill: 'engineering', needs: ['war', 'curiosity', 'distance'], requires: [['electricity'], ['radio', 'telephone', 'atomic_physics'], ['chemistry']], resources: [['rare_earth', 'copper']], scale: 1800,
    description: 'Small devices steer currents to amplify, switch and remember signals.',
    origin: 'used a faint current to switch a strong one inside a sliver of crystal', effects: { communication: 1.15, craft: 1.1, research: 1.08, medicine: 1.05, leisure: 1.05 },
  },
  computing: {
    name: 'Computing', domain: 'information', kind: 'invention', difficulty: 82, impact: 5, spread: 'learned', keep: 'books', skill: 'engineering', needs: ['war', 'curiosity', 'order'], requires: [['electronics'], ['mathematics'], ['telegraph', 'radio', 'bureaucracy', 'calculus']], scale: 2200,
    description: 'A machine that follows stored instructions can do any calculation that can be written down.',
    origin: 'stored the instructions in the same memory as the numbers and let one machine solve unrelated problems', effects: { research: 1.6, craft: 1.15, communication: 1.1, trade: 1.08 },
  },
  digital_networks: {
    name: 'Digital networks', domain: 'information', kind: 'invention', difficulty: 84, impact: 5, spread: 'craft', keep: 'either', skill: 'engineering', needs: ['distance', 'trade', 'war'], requires: [['computing'], ['telephone', 'radio', 'satellites']], scale: 2200,
    description: 'Computers that pass messages for each other join the world into one conversation.',
    origin: 'broke a message into packets, sent them by different lines and rebuilt it on another machine', effects: { communication: 2, trade: 1.2, research: 1.2, leisure: 1.12 },
  },
  robotics: {
    name: 'Robotics', domain: 'industry', kind: 'invention', difficulty: 85, impact: 4, spread: 'learned', keep: 'books', skill: 'engineering', needs: ['labour', 'war'], requires: [['computing', 'electronics'], ['machine_tools'], ['factories', 'electricity']], scale: 2200,
    description: 'Machines that sense and correct their own movement take over dangerous and dull work.',
    origin: 'gave a mechanical arm sensors and a program and let it weld all night without a hand on it', effects: { industry: 0.05, craft: 1.35, mine: 1.3, farm: 1.12, build: 1.12 },
  },
  automation: {
    name: 'Automation', domain: 'industry', kind: 'invention', difficulty: 85, impact: 4, spread: 'learned', keep: 'books', skill: 'engineering', needs: ['labour', 'trade'], requires: [['factories'], ['computing', 'robotics']], scale: 2200,
    description: 'Whole production lines run, measure and correct themselves.',
    origin: 'linked every machine on the line to one controller and ran a full shift with almost nobody on the floor', effects: { industry: 0.06, craft: 1.45, leisure: 1.12, trade: 1.05 },
  },
  artificial_intelligence: {
    name: 'Artificial intelligence', domain: 'information', kind: 'invention', difficulty: 92, impact: 5, spread: 'learned', keep: 'books', skill: 'engineering', needs: ['curiosity', 'labour', 'war'], requires: [['computing'], ['digital_networks', 'robotics', 'automation'], ['calculus']], scale: 3000,
    description: 'Programs that learn from examples take on tasks nobody knew how to spell out.',
    origin: 'trained a network on examples alone and watched it solve a problem nobody had programmed', effects: { research: 1.6, craft: 1.25, medicine: 1.15, communication: 1.1 },
  },
  // ───────── space, climate and the genome
  rocketry: {
    name: 'Rocketry', domain: 'space', kind: 'invention', difficulty: 78, impact: 3, spread: 'learned', keep: 'books', skill: 'engineering', needs: ['war', 'curiosity'], requires: [['chemistry'], ['calculus'], ['gunpowder', 'oil_refining', 'flight'], ['steel', 'machine_tools']], scale: 1800,
    description: 'Liquid-fuelled engines carry their own oxygen and leave the air behind.',
    origin: 'burned liquid fuel with liquid oxygen in a cooled chamber and lost sight of the rocket overhead', effects: { attack: 1.3 },
  },
  satellites: {
    name: 'Satellites', domain: 'space', kind: 'invention', difficulty: 85, impact: 5, spread: 'learned', keep: 'books', skill: 'engineering', needs: ['war', 'curiosity', 'distance'], requires: [['rocketry'], ['radio'], ['electronics', 'computing']], scale: 2500,
    description: 'Instruments in orbit relay messages, watch the weather and fix positions.',
    origin: 'put a small transmitter into orbit and picked up its signal on every pass', effects: { communication: 1.4, sea_travel: 0.1, farm: 1.05, research: 1.03 },
  },
  space_flight: {
    name: 'Space flight', domain: 'space', kind: 'invention', difficulty: 88, impact: 5, spread: 'learned', keep: 'books', skill: 'engineering', needs: ['curiosity', 'war'], requires: [['rocketry'], ['computing', 'electronics'], ['flight', 'satellites'], ['radio']], scale: 3000,
    description: 'People leave the planet and come back alive.',
    origin: 'solved re-entry with a shield that burned away slowly and brought a crew capsule down intact', effects: { research: 1.04, leisure: 1.03 },
  },
  offworld_habitat: {
    name: 'Offworld habitat', noun: 'the offworld habitat', domain: 'space', kind: 'invention', difficulty: 97, impact: 5, spread: 'learned', keep: 'books', skill: 'engineering', needs: ['curiosity', 'crowding'], requires: [['space_flight'], ['nuclear_power', 'solar_power', 'fusion_power'], ['robotics', 'artificial_intelligence', 'gene_editing']], scale: 4000,
    description: 'Closed cycles of air, water and food let people live away from their home world.',
    origin: 'sealed a crew inside a closed habitat and kept air, water and crops in balance', effects: { research: 1.05 },
  },
  climate_science: {
    name: 'Climate science', domain: 'science', kind: 'discovery', difficulty: 80, impact: 3, spread: 'learned', keep: 'books', skill: 'scholarship', needs: ['curiosity', 'hunger', 'thirst'], requires: [['thermodynamics'], ['chemistry'], ['computing', 'satellites', 'cartography']], scale: 1800,
    description: 'Models of air, ocean and ice explain past climates and warn of coming ones.',
    origin: 'compared old air trapped in ice with past temperatures and showed that they moved together', effects: { farm: 1.05, pollution: -0.12, research: 1.02 },
  },
  gene_editing: {
    name: 'Gene editing', domain: 'medicine', kind: 'invention', difficulty: 90, impact: 5, spread: 'learned', keep: 'books', skill: 'healing', needs: ['disease', 'hunger', 'curiosity'], requires: [['genetics'], ['computing', 'antibiotics'], ['chemistry']], scale: 2800,
    description: 'Precise cuts in the genome correct inherited disease and redesign crops.',
    origin: 'aimed an enzyme at one chosen sequence, cut it and read the corrected gene back', effects: { medicine: 1.3, farm: 1.25, herd: 1.1 },
  },
}

/** Same order as TECHS. */
export const TECH_DEFS: TechDef[] = TECHS.map((id) => ({ id, ...DEFS[id] }))
/** Name as it reads inside a sentence. */
export const nounOf = (d: TechDef): string => d.noun ?? d.name.toLowerCase()
