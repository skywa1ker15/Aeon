import {
  ACTIONS, CULTURE_AXES, GOALS, GOODS, MEMORY_KINDS, MODS, N_PERSONALITY, NEEDS, OCCUPATIONS, PERSONALITY, RELATION_KINDS, SKILLS, TRAITS,
} from '../../constants.ts'
import type { Action, Goal, Good, MemoryKind, Occupation, PersonalityTrait, Skill, Trait } from '../../constants.ts'

/** Name -> numeric code for each vocabulary, so inner loops never search arrays. */
const codes = <T extends string>(names: readonly T[]): Readonly<Record<T, number>> => Object.fromEntries(names.map((n, i) => [n, i])) as Record<T, number>
export const OCC = codes(OCCUPATIONS)
export const ACT = codes(ACTIONS)
export const GOAL = codes(GOALS)
export const NEED = codes(NEEDS)
export const SKILL = codes(SKILLS)
export const TRAIT = codes(TRAITS)
export const PERS = codes(PERSONALITY)
export const REL = codes(RELATION_KINDS)
export const MEM = codes(MEMORY_KINDS)
export const GOOD = codes(GOODS)
export const MOD = codes(MODS)
export const AXIS = codes(CULTURE_AXES)

interface Job {
  skill: Skill
  /** What someone in this occupation normally does all season. */
  action: Action
  /** Two personality traits and one bodily or mental trait that draw people to it, with weights. */
  likes: [PersonalityTrait, number, PersonalityTrait, number]
  gift: [Trait, number]
  /** How much bodily strength decides output, 0..1. */
  heavy: number
}
const JOBS: Partial<Record<Occupation, Job>> = {
  forager: { skill: 'foraging', action: 'forage', likes: ['caution', 0.15, 'cooperation', 0.15], gift: ['endurance', 0.1], heavy: 0.3 },
  hunter: { skill: 'hunting', action: 'hunt', likes: ['risk_tolerance', 0.35, 'aggression', 0.15], gift: ['endurance', 0.3], heavy: 0.7 },
  fisher: { skill: 'fishing', action: 'fish', likes: ['persistence', 0.15, 'caution', 0.1], gift: ['endurance', 0.1], heavy: 0.4 },
  farmer: { skill: 'farming', action: 'farm', likes: ['persistence', 0.3, 'caution', 0.15], gift: ['strength', 0.15], heavy: 0.8 },
  herder: { skill: 'herding', action: 'herd', likes: ['adaptability', 0.15, 'caution', 0.1], gift: ['endurance', 0.2], heavy: 0.4 },
  crafter: { skill: 'crafting', action: 'craft', likes: ['persistence', 0.25, 'curiosity', 0.15], gift: ['creativity', 0.35], heavy: 0.2 },
  builder: { skill: 'building', action: 'build', likes: ['cooperation', 0.25, 'persistence', 0.1], gift: ['strength', 0.3], heavy: 0.9 },
  miner: { skill: 'mining', action: 'mine', likes: ['risk_tolerance', 0.2, 'persistence', 0.15], gift: ['strength', 0.35], heavy: 1 },
  trader: { skill: 'trading', action: 'trade', likes: ['sociability', 0.35, 'ambition', 0.25], gift: ['cognition', 0.15], heavy: 0.1 },
  soldier: { skill: 'fighting', action: 'train', likes: ['aggression', 0.4, 'risk_tolerance', 0.25], gift: ['strength', 0.35], heavy: 0.9 },
  healer: { skill: 'healing', action: 'heal', likes: ['empathy', 0.5, 'curiosity', 0.1], gift: ['cognition', 0.2], heavy: 0 },
  scholar: { skill: 'scholarship', action: 'study', likes: ['curiosity', 0.5, 'persistence', 0.2], gift: ['cognition', 0.5], heavy: 0 },
  ruler: { skill: 'leadership', action: 'govern', likes: ['ambition', 0.5, 'sociability', 0.2], gift: ['cognition', 0.2], heavy: 0 },
  sailor: { skill: 'seafaring', action: 'sail', likes: ['risk_tolerance', 0.35, 'adaptability', 0.2], gift: ['endurance', 0.2], heavy: 0.6 },
  priest: { skill: 'ritual', action: 'worship', likes: ['empathy', 0.2, 'sociability', 0.2], gift: ['cognition', 0.1], heavy: 0 },
  engineer: { skill: 'engineering', action: 'research', likes: ['curiosity', 0.35, 'persistence', 0.25], gift: ['cognition', 0.5], heavy: 0.1 },
  explorer: { skill: 'foraging', action: 'explore', likes: ['curiosity', 0.45, 'risk_tolerance', 0.4], gift: ['endurance', 0.25], heavy: 0.4 },
  official: { skill: 'leadership', action: 'govern', likes: ['ambition', 0.25, 'cooperation', 0.2], gift: ['cognition', 0.3], heavy: 0 },
  laborer: { skill: 'crafting', action: 'craft', likes: ['cooperation', 0.1, 'adaptability', 0.1], gift: ['strength', 0.15], heavy: 0.7 },
  elder: { skill: 'leadership', action: 'teach', likes: ['empathy', 0.2, 'caution', 0.1], gift: ['cognition', 0.1], heavy: 0 },
  artist: { skill: 'crafting', action: 'make_art', likes: ['curiosity', 0.25, 'sociability', 0.1], gift: ['creativity', 0.7], heavy: 0 },
}
const column = (fn: (j: Job) => number): Float64Array => Float64Array.from(OCCUPATIONS, (o) => { const j = JOBS[o]; return j ? fn(j) : 0 })
/** The same for whole numbers used as indices: integers spare the inner loops a conversion each time. */
const indices = (fn: (j: Job) => number): Uint8Array => Uint8Array.from(column(fn))
export const JOB_SKILL = indices((j) => SKILL[j.skill])
export const JOB_ACTION = indices((j) => ACT[j.action])
export const JOB_HEAVY = column((j) => j.heavy)
export const LIKE_A = indices((j) => PERS[j.likes[0]])
export const LIKE_A_W = column((j) => j.likes[1])
export const LIKE_B = indices((j) => PERS[j.likes[2]])
export const LIKE_B_W = column((j) => j.likes[3])
export const GIFT = indices((j) => TRAIT[j.gift[0]])
export const GIFT_W = column((j) => j.gift[1])

export const FOOD_JOBS = [OCC.forager, OCC.hunter, OCC.fisher, OCC.farmer, OCC.herder] as const
export const IS_FOOD = Uint8Array.from(OCCUPATIONS, (_, k) => (FOOD_JOBS.includes(k) ? 1 : 0))
/** Work that takes a mother of an infant too far away or into danger. */
export const AWAY = Uint8Array.from(OCCUPATIONS, (o) => (['hunter', 'soldier', 'sailor', 'miner', 'explorer'].includes(o) ? 1 : 0))
/** Callings that people with good health keep in old age. */
export const LIFELONG = Uint8Array.from(OCCUPATIONS, (o) => (['healer', 'scholar', 'priest', 'trader', 'artist', 'official'].includes(o) ? 1 : 0))

/** Occupation whose labour an action supplies; 0 = none. */
const SUPPLIES: Partial<Record<Action, Occupation>> = {
  forage: 'forager', hunt: 'hunter', fish: 'fisher', farm: 'farmer', herd: 'herder', craft: 'crafter', build: 'builder', mine: 'miner', trade: 'trader', train: 'soldier', fight: 'soldier',
  heal: 'healer', study: 'scholar', research: 'scholar', teach: 'elder', govern: 'official', sail: 'sailor', worship: 'priest', explore: 'explorer', make_art: 'artist',
}
export const ACTION_JOB = Uint8Array.from(ACTIONS, (a) => OCC[SUPPLIES[a] ?? 'none'])
/** Share of a season's work still done in one's own occupation while mainly doing something else. */
const KEEP: Partial<Record<Action, number>> = { socialise: 0.6, court: 0.65, care: 0.5, rest: 0.3, migrate: 0.5, flee: 0.1, fetch_water: 0.55, idle: 0.35, play: 0.1 }
export const ACTION_KEEP = Float64Array.from(ACTIONS, (a) => KEEP[a] ?? 0.3)

/** Goods whose price pulls people into crafts, mines and factories. */
const goods = (...names: Good[]): readonly number[] => names.map((g) => GOOD[g])
export const CRAFT_GOODS = goods('tools', 'pottery', 'cloth', 'weapons', 'luxuries', 'medicine', 'books')
export const MINE_GOODS = goods('stone', 'clay', 'salt', 'copper', 'tin', 'iron', 'gold', 'coal', 'oil', 'uranium', 'rare_earth')
export const FACTORY_GOODS = goods('machines', 'electronics', 'energy')

/** The occupation that suits a goal best; 0 = no pull. */
const CALLING: Partial<Record<Goal, Occupation>> = {
  gain_wealth: 'trader', lead: 'official', discover: 'scholar', explore: 'explorer', serve_faith: 'priest', protect_kin: 'soldier', create_art: 'artist',
}
export const GOAL_JOB = Uint8Array.from(GOALS, (g) => OCC[CALLING[g] ?? 'none'])

/** Lasting personality change from one memory of full emotional weight, in points of 255. */
const LESSONS: Partial<Record<MemoryKind, Partial<Record<PersonalityTrait, number>>>> = {
  birth_of_child: { empathy: 4, caution: 2 }, death_of_child: { caution: 6, sociability: -3, risk_tolerance: -4 }, death_of_parent: { persistence: 2, caution: 2 }, death_of_spouse: { sociability: -4, caution: 3 },
  marriage: { cooperation: 3, sociability: 2 }, parting: { sociability: -3, adaptability: 2 }, friendship: { sociability: 4, cooperation: 3 }, betrayal: { cooperation: -7, caution: 5, aggression: 3 },
  famine: { caution: 7, risk_tolerance: -4, empathy: 1 }, disaster: { caution: 6, risk_tolerance: -4 }, war: { caution: 5, aggression: 4, empathy: -3 }, wound: { caution: 6, risk_tolerance: -5 }, illness: { caution: 3 },
  migration: { adaptability: 5, curiosity: 1 }, discovery: { curiosity: 6, ambition: 4 }, mastery: { ambition: 4, persistence: 4 }, honour: { ambition: 4, cooperation: 2 }, lost_home: { caution: 5, adaptability: 4 },
  conversion: { adaptability: 2 }, festival: { sociability: 3 }, exile: { cooperation: -4, adaptability: 3 }, journey: { curiosity: 5, adaptability: 4, risk_tolerance: 3 }, mentor: { cooperation: 3, persistence: 3 },
  victory: { ambition: 7, risk_tolerance: 5, aggression: 2 }, defeat: { ambition: -4, caution: 5 }, rebellion: { aggression: 3, ambition: 3 }, miracle: { curiosity: 1, empathy: 2 },
}
export const LESSON = new Int8Array(MEMORY_KINDS.length * N_PERSONALITY)
for (const [kind, change] of Object.entries(LESSONS)) {
  for (const [trait, points] of Object.entries(change)) LESSON[MEM[kind as MemoryKind] * N_PERSONALITY + PERS[trait as PersonalityTrait]] = points
}

export const clampByte = (x: number): number => (x < 0 ? 0 : x > 255 ? 255 : x)
