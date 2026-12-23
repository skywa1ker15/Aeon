import { ACTIONS, GOALS, MEMORY_KINDS, NEEDS, OCCUPATIONS, PERSONALITY, RELATION_KINDS, SKILLS, TRAITS } from '../../../sim/constants.ts'
import type { Action, Goal, MemoryKind, Need, Occupation, PersonalityTrait, RelationKind, Skill, Trait } from '../../../sim/constants.ts'
import { ageOf } from './model.ts'
import type { Subject } from './model.ts'

/** Plain wording for every code a person carries. No numbers are made up here: each phrase stands for a range of real values. */

const pick = <T>(steps: [below: number, word: T][], v: number): T => (steps.find(([below]) => v < below) ?? steps[steps.length - 1]!)[1]
export const they = (s: Subject): string => (s.sex ? 'he' : 'she')
export const their = (s: Subject): string => (s.sex ? 'his' : 'her')
export const They = (s: Subject): string => (s.sex ? 'He' : 'She')
export const Their = (s: Subject): string => (s.sex ? 'His' : 'Her')
export const yearOf = (tick: number): number => Math.floor(tick / 4)
export const yearText = (tick: number): string => (tick < 0 ? `${(-yearOf(tick)).toLocaleString('en')} years before the record begins` : `year ${yearOf(tick).toLocaleString('en')}`)
export const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en')} ${n === 1 ? one : many}`
export const list = (xs: string[]): string => (xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)
export const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

export function ageWords(s: Subject, tick: number): string {
  const a = ageOf(s, tick)
  if (a < 1) return 'less than a year old'
  return `${Math.floor(a)} ${Math.floor(a) === 1 ? 'year' : 'years'} old`
}
/** "Woman, 34 years old" or "Man who lived 61 years, from year 20 to year 81". */
export function lifeLine(s: Subject, tick: number): string {
  const a = ageOf(s, tick)
  const noun = a < 13 ? (s.sex ? 'Boy' : 'Girl') : a < 18 ? (s.sex ? 'Young man' : 'Young woman') : s.sex ? 'Man' : 'Woman'
  if (s.died < 0) return `${noun}, ${ageWords(s, tick)}`
  const lived = a < 1 ? 'less than a year' : plural(Math.floor(a), 'year')
  return `${noun} who lived ${lived}, ${s.born < 0 ? `until ${yearText(s.died)}` : yearOf(s.born) === yearOf(s.died) ? `in ${yearText(s.died)}` : `from ${yearText(s.born)} to ${yearText(s.died)}`}`
}
/** Short life dates under a name in the family tree. */
export const dates = (s: Subject, tick: number): string => {
  const a = Math.floor(ageOf(s, tick))
  if (s.died < 0) return a < 1 ? 'newborn' : `age ${a}`
  return a < 3 ? `died in year ${yearOf(s.died)}` : `${s.born < 0 ? 'before 0' : yearOf(s.born)} to ${yearOf(s.died)}`
}

const DOING: Record<Action, string> = {
  idle: 'has no set task', forage: 'is gathering food', hunt: 'is hunting', fish: 'is fishing', farm: 'is working the fields', herd: 'is tending the herds', craft: 'is at the workbench', build: 'is building', mine: 'is digging for ore and stone',
  trade: 'is trading', train: 'is training to fight', fight: 'is fighting', heal: 'is caring for the sick', study: 'is studying', teach: 'is teaching', govern: 'is governing', sail: 'is at sea', worship: 'is at worship', explore: 'is exploring unknown land',
  socialise: 'is spending time with friends', court: 'is courting', care: 'is looking after the family', play: 'is playing', rest: 'is resting', migrate: 'is on the move to a new home', flee: 'is fleeing', fetch_water: 'is fetching water', make_art: 'is making art', research: 'is doing research',
}
export const doing = (action: number): string => DOING[ACTIONS[action] ?? 'idle']
const WORK: Record<Occupation, string> = {
  none: 'No occupation', child: 'Still a child', forager: 'Forager', hunter: 'Hunter', fisher: 'Fisher', farmer: 'Farmer', herder: 'Herder', crafter: 'Craft worker', builder: 'Builder', miner: 'Miner', trader: 'Trader', soldier: 'Soldier', healer: 'Healer',
  scholar: 'Scholar', ruler: 'Ruler', sailor: 'Sailor', priest: 'Priest', engineer: 'Engineer', explorer: 'Explorer', official: 'Official', laborer: 'Labourer', elder: 'Elder', artist: 'Artist',
}
export const occupation = (o: number): string => WORK[OCCUPATIONS[o] ?? 'none']

const GOAL: Record<Goal, string> = {
  survive: 'get through the season alive', find_partner: 'find a partner', raise_family: 'raise a family', master_craft: 'master a craft', gain_status: 'win the respect of others', gain_wealth: 'become wealthy', lead: 'lead the people', discover: 'discover something new',
  explore: 'see unknown land', serve_faith: 'serve the faith', protect_kin: 'keep the family safe', avenge: 'take revenge', find_home: 'find a new home', create_art: 'make lasting art', live_quietly: 'live quietly',
}
export const goal = (g: number): string => GOAL[GOALS[g] ?? 'survive']
export const progress = (v: number): string => pick([[0.05, 'Not begun'], [0.3, 'Early steps'], [0.6, 'Well under way'], [0.9, 'Close'], [2, 'Nearly there']], v)

/** Personality poles, low end first. */
export const POLES: Record<PersonalityTrait, [low: string, high: string]> = {
  curiosity: ['Keeps to the familiar', 'Curious'], caution: ['Hasty', 'Careful'], aggression: ['Gentle', 'Aggressive'], cooperation: ['Goes own way', 'Cooperative'], sociability: ['Prefers solitude', 'Sociable'],
  ambition: ['Content', 'Ambitious'], risk_tolerance: ['Avoids risk', 'Takes risks'], empathy: ['Detached', 'Compassionate'], persistence: ['Gives up early', 'Persistent'], adaptability: ['Set in habits', 'Adaptable'],
}
/** Said where the archive kept only the outline of a life. `what` is a list of things that are missing. */
export const unkept = (s: Subject, what: string): string => `Of ${s.given}’s life only the outline was kept: dates, places, work and family. Nothing is on record about ${their(s)} ${what}.`

/** The two or three strongest leanings as one sentence. */
export function character(s: Subject): string {
  const ranked = PERSONALITY.map((k, i) => ({ k, d: s.personality[i]! - 128 })).filter((x) => Math.abs(x.d) >= 32).sort((a, b) => Math.abs(b.d) - Math.abs(a.d)).slice(0, 3)
  const clause: Record<PersonalityTrait, [string, string]> = {
    curiosity: ['keeps to the familiar', 'is curious'], caution: ['acts in haste', 'is careful'], aggression: ['is gentle', 'is quick to fight'], cooperation: ['goes ' + their(s) + ' own way', 'works well with others'], sociability: ['prefers solitude', 'enjoys company'],
    ambition: ['is content with little', 'is ambitious'], risk_tolerance: ['avoids risk', 'takes risks'], empathy: ['is detached from others', 'feels for others'], persistence: ['gives up early', 'does not give up'], adaptability: ['is set in ' + their(s) + ' habits', 'adapts easily'],
  }
  if (ranked.length === 0) return `${s.given} is close to the average in every part of ${their(s)} character.`
  return `More than most, ${s.given} ${list(ranked.map((x) => clause[x.k][x.d > 0 ? 1 : 0]))}.`
}
export const lean = (v: number): string => { const d = Math.abs(v - 128); return pick([[12, 'balanced'], [40, 'slightly'], [75, 'clearly'], [999, 'strongly']], d) }

export const NEED: Record<Need, string> = { food: 'Food', water: 'Water', warmth: 'Warmth', safety: 'Safety', belonging: 'Belonging', purpose: 'Purpose' }
export const needNames = NEEDS.map((n) => NEED[n])
/** 0..255 */
export const met = (v: number): string => pick([[26, 'Desperate'], [77, 'Badly short'], [140, 'Short'], [204, 'Mostly met'], [256, 'Met']], v)
export const healthWords = (v: number): string => pick([[0.15, 'Close to death'], [0.35, 'Very weak'], [0.6, 'Poor'], [0.82, 'Fair'], [2, 'Good']], v)
export const stressWords = (v: number): string => pick([[0.2, 'Calm'], [0.4, 'Some worry'], [0.6, 'Strained'], [0.8, 'Heavy strain'], [2, 'Breaking point']], v)
export const standing = (v: number): string => pick([[0.15, 'Looked down on'], [0.35, 'An ordinary member of the community'], [0.6, 'Well respected'], [0.8, 'Among the most respected'], [2, 'At the very top']], v)

const SKILL: Record<Skill, string> = {
  foraging: 'Foraging', hunting: 'Hunting', fishing: 'Fishing', farming: 'Farming', herding: 'Herding', crafting: 'Crafting', building: 'Building', mining: 'Mining', trading: 'Trading', fighting: 'Fighting', healing: 'Healing', scholarship: 'Scholarship', leadership: 'Leadership', seafaring: 'Seafaring', ritual: 'Ritual', engineering: 'Engineering',
}
export const skillName = (i: number): string => SKILL[SKILLS[i]!]
export const skillWords = (v: number): string => pick([[26, 'None'], [64, 'Beginner'], [110, 'Capable'], [160, 'Skilled'], [210, 'Expert'], [256, 'Master']], v)

const RELATION: Record<RelationKind, string> = { none: 'acquaintance', friend: 'friend', rival: 'rival', mentor: 'teacher', student: 'student', lover: 'lover', enemy: 'enemy', ally: 'ally', kin: 'relative' }
export const relation = (k: number): string => cap(RELATION[RELATION_KINDS[k] ?? 'none'])
/** -100..100, from the person toward the other. */
export function affinity(s: Subject, v: number): string {
  const [now, then] = pick([[-74, ['hates', 'hated']], [-44, ['strongly dislikes', 'strongly disliked']], [-14, ['distrusts', 'distrusted']], [15, ['has no strong feelings about', 'had no strong feelings about']], [45, ['likes', 'liked']], [75, ['is close to', 'was close to']], [101, ['is devoted to', 'was devoted to']]], v)
  return `${They(s)} ${s.died < 0 ? now : then} {p}.`
}

// ───────── memories
/** What `ref` usually points to, by kind. */
const PERSON_REF = new Set<MemoryKind>(['birth_of_child', 'death_of_child', 'death_of_parent', 'death_of_spouse', 'marriage', 'parting', 'friendship', 'betrayal', 'mentor'])
const TECH_REF = new Set<MemoryKind>(['discovery'])
export const refersTo = (kind: number): 'person' | 'tech' | 'event' => {
  const k = MEMORY_KINDS[kind] ?? 'none'
  return PERSON_REF.has(k) ? 'person' : TECH_REF.has(k) ? 'tech' : 'event'
}
/** Sentence with {p} for a person and {t} for a craft; the shorter second form is used when the reference is unknown. */
export function memory(s: Subject, kind: number): [withRef: string, without: string] {
  const h = their(s), mate = s.sex ? 'wife' : 'husband'
  const M: Record<MemoryKind, [string, string]> = {
    none: ['', ''], birth_of_child: [`${cap(h)} child {p} was born.`, `Became a ${s.sex ? 'father' : 'mother'}.`], death_of_child: [`${cap(h)} child {p} died.`, 'Lost a child.'], death_of_parent: [`${cap(h)} parent {p} died.`, 'Lost a parent.'], death_of_spouse: [`${cap(h)} ${mate} {p} died.`, `Lost ${h} ${mate}.`],
    marriage: ['Married {p}.', 'Married.'], parting: ['Parted from {p}.', `Parted from ${h} partner.`], friendship: ['Became friends with {p}.', 'Made a close friend.'], betrayal: ['Was betrayed by {p}.', 'Was betrayed.'], famine: ['Went hungry.', 'Went hungry in a famine.'],
    disaster: ['Lived through a disaster.', 'Lived through a disaster.'], war: ['Lived through war.', 'Lived through war.'], wound: ['Was wounded.', 'Was wounded.'], illness: ['Fell seriously ill.', 'Fell seriously ill.'], migration: ['Moved to a new home.', 'Moved to a new home.'],
    discovery: ['Discovered {t}.', 'Made a discovery.'], mastery: ['Mastered a skill.', 'Mastered a skill.'], honour: ['Was honoured by the community.', 'Was honoured by the community.'], lost_home: [`Lost ${h} home.`, `Lost ${h} home.`], conversion: ['Took up a new faith.', 'Took up a new faith.'],
    festival: ['Celebrated at a festival.', 'Celebrated at a festival.'], exile: ['Was driven into exile.', 'Was driven into exile.'], journey: ['Made a long journey.', 'Made a long journey.'], mentor: ['Learned from {p}.', 'Found a teacher.'], victory: ['Shared in a victory.', 'Shared in a victory.'], defeat: ['Suffered a defeat.', 'Suffered a defeat.'],
    rebellion: ['Took part in a rebellion.', 'Took part in a rebellion.'], miracle: [`Saw what ${they(s)} believes was a miracle.`, `Saw what ${they(s)} believes was a miracle.`],
  }
  return M[MEMORY_KINDS[kind] ?? 'none']
}
export const weight = (valence: number): string => pick([[-59, 'deeply painful'], [-19, 'painful'], [20, 'faint'], [60, 'happy'], [101, 'treasured']], valence)

// ───────── body
export const TRAIT: Record<Trait, string> = {
  height: 'Height', build: 'Build', strength: 'Strength', endurance: 'Endurance', skin_tone: 'Skin', hair_color: 'Hair colour', hair_form: 'Hair form', eye_color: 'Eyes', face_shape: 'Face', nose_shape: 'Nose', cold_adapt: 'Tolerates cold', heat_adapt: 'Tolerates heat', altitude_adapt: 'Tolerates altitude',
  immunity: 'Immunity', metabolism: 'Metabolism', fertility: 'Fertility', longevity: 'Longevity', dairy_digestion: 'Digests milk', cognition: 'Reasoning', creativity: 'Creativity',
}
/** Words for the visible traits, in the same order and direction as the portrait uses them. */
export const LOOKS: { index: number; words: [number, string][] }[] = [
  { index: 0, words: [[70, 'very short'], [105, 'short'], [152, 'of average height'], [188, 'tall'], [999, 'very tall']] },
  { index: 1, words: [[80, 'slight'], [152, 'of medium build'], [256, 'heavily built']] },
  { index: 4, words: [[36, 'pale'], [78, 'fair'], [118, 'light brown'], [162, 'brown'], [210, 'dark brown'], [256, 'very dark']] },
  { index: 5, words: [[34, 'blond'], [76, 'light brown'], [122, 'brown'], [172, 'dark brown'], [256, 'black']] },
  { index: 6, words: [[102, 'straight'], [156, 'wavy'], [194, 'curly'], [256, 'tightly coiled']] },
  { index: 7, words: [[24, 'pale blue'], [58, 'blue'], [92, 'grey-green'], [126, 'hazel'], [166, 'brown'], [256, 'dark brown']] },
  { index: 8, words: [[84, 'narrow'], [172, 'oval'], [256, 'broad']] },
  { index: 9, words: [[84, 'narrow'], [172, 'medium'], [256, 'broad']] },
]
/** Men are taller by twice this on the trait scale (systems/genetics), so height is judged within each sex. */
const HEIGHT_BY_SEX = 23
export const lookWord = (s: Subject, trait: Trait): string => { const l = LOOKS.find((x) => TRAITS[x.index] === trait)!; return pick(l.words, s.traits[l.index]! - (trait === 'height' ? (s.sex ? HEIGHT_BY_SEX : -HEIGHT_BY_SEX) : 0)) }
export function appearance(s: Subject, grey: number): string {
  const hair = `${lookWord(s, 'hair_form')} ${lookWord(s, 'hair_color')}`
  const now = grey > 0.85 ? `${lookWord(s, 'hair_form')} hair that has turned grey` : grey > 0.25 ? `${hair} hair going grey` : `${hair} hair`
  return `${They(s)} ${s.died < 0 ? 'is' : 'was'} ${lookWord(s, 'height')} and ${lookWord(s, 'build')}, with ${lookWord(s, 'skin_tone')} skin, ${now} and ${lookWord(s, 'eye_color')} eyes. ${Their(s)} face ${s.died < 0 ? 'is' : 'was'} ${lookWord(s, 'face_shape')} and ${their(s)} nose ${lookWord(s, 'nose_shape')}.`
}

/** `fame` is about 1 for someone known locally and 10 or more for a world figure. */
export function significance(s: Subject): string {
  const past = s.died >= 0, is = past ? 'was' : 'is', stays = past ? 'is remembered as' : 'is'
  const reach = pick([
    [0.3, `${is} known only to family and neighbours`], [1, `${is} a familiar name at home`], [3, `${is} known in the places around ${their(s)} home`], [8, `${is} known across the region`],
    [20, `${stays} a notable figure of ${past ? 'the' : 'this'} age`], [Infinity, `${stays} one of the great figures of this world`],
  ], s.fame)
  return `${s.given} ${reach}.`
}
/** Death causes read on from "died of" or "died in". */
export function deathWords(cause: string): string {
  if (/^(battle|massacre|execution|earthquake|eruption|flood|wildfire|storm|accident|hunting accident|childbirth|infancy)$/.test(cause)) return `died in ${/^(battle|childbirth|infancy)$/.test(cause) ? '' : /^(earthquake|eruption|accident|execution)$/.test(cause) ? 'an ' : 'a '}${cause}`.replace('died in an execution', 'was executed')
  if (cause === 'murder') return 'was murdered'
  if (cause === 'drowning') return 'drowned'
  if (cause === 'divine act') return 'died by a divine act'
  return cause ? `died of ${cause}` : 'died'
}
