/** How a new person comes to be: genome, names, upbringing, starting skills and knowledge. */
import {
  CULTURE_AXES, FLAG, LOCI, N_ANCESTRY, N_NEEDS, N_PERSONALITY, N_SKILLS, N_TRAITS, OCCUPATIONS, PERSONALITY, SKILLS, TECH_INDEX, TECH_WORDS, TRAITS,
} from '../constants.ts'
import type { PersonalityTrait, Skill, Tech } from '../constants.ts'
import { bitHas } from '../core/bitset.ts'
import { clamp01 } from '../core/dmath.ts'
import type { PeopleStore } from '../core/people.ts'
import { hashInts, hashString, Rng } from '../core/rng.ts'
import type { Settlement, World } from '../types.ts'
import { conceive, express, founderGenome, founderProfile, nextLineage, recordDescent } from './genetics.ts'
import { familyName, personName } from './language.ts'

export interface SpawnOptions {
  settlementId: number
  sex?: 0 | 1
  ageYears: number
  /** Person ids. Living parents gain a child; dead ones are only recorded. */
  mother?: number
  father?: number
  /** Genome bytes; omitted = conceived by the parents, or drawn from residents of the settlement or founders. */
  genome?: Uint8Array
  given?: string
  family?: string
  culture?: number
  language?: number
  religion?: number
  /** Ledger bucket. */
  as: 'founder' | 'birth' | 'created'
}

/** Boys per birth. */
const SEX_RATIO = 0.512
/** Below this age (years) people are children; they start with no craft knowledge. */
const CHILD = 14, ELDER = 64
/** A newborn's needs when nothing is known about the mother. */
const CONTENT = 200

const COGNITION = TRAITS.indexOf('cognition'), STRENGTH = TRAITS.indexOf('strength')
const KINSHIP = CULTURE_AXES.indexOf('kinship'), MARTIAL = CULTURE_AXES.indexOf('martial')
/** Skills that need a technology before anyone can be good at them. */
const SKILL_TECH: Partial<Record<Skill, Tech>> = {
  fishing: 'fishing_gear', farming: 'agriculture', herding: 'animal_husbandry', mining: 'mining', scholarship: 'writing', seafaring: 'rafts', engineering: 'mechanics',
}
/** Usual division of early work: effect of being male on starting skill. */
const MALE_BIAS: Partial<Record<Skill, number>> = { hunting: 0.3, fighting: 0.3, foraging: -0.2, healing: -0.15 }

export type Descent = 'patrilineal' | 'matrilineal' | 'parallel'
/**
 * How a culture reckons descent. Peoples with weak kin groups name girls after mothers and boys after fathers;
 * strong kin groups trace the mother's line where warfare counts for little, otherwise the father's.
 */
export function descentRule(w: World, cultureId: number): Descent {
  const axes = w.cultures.get(cultureId)?.axes
  return axes ? descentOf(axes) : 'patrilineal'
}
export function descentOf(axes: Float32Array): Descent {
  if (axes[KINSHIP]! < 0.3) return 'parallel'
  return axes[MARTIAL]! < 0.4 ? 'matrilineal' : 'patrilineal'
}

/** Rebuilds a dead man's genome from the halves his living children carry; null when he left none. */
function genomeFromChildren(p: PeopleStore, father: number): Uint8Array | null {
  let found: Uint8Array | null = null
  for (let r = 0; r < p.count; r++) {
    if (p.father[r] !== father || p.dead[r]) continue
    const at = r * LOCI * 2
    const paternal = p.genome.subarray(at + LOCI, at + LOCI * 2)
    if (found) { found.set(paternal, LOCI); return found }
    found = new Uint8Array(LOCI * 2)
    found.set(paternal, 0)
    found.set(paternal, LOCI)
  }
  return found
}
const genomeOf = (p: PeopleStore, row: number): Uint8Array => p.genome.subarray(row * LOCI * 2, (row + 1) * LOCI * 2)

/** Any adult of the settlement, or of the world when it is empty. */
function someAdult(w: World, rng: Rng, settlementId: number, sex: 0 | 1): number {
  const p = w.people
  let chosen = -1, seen = 0
  for (const local of [true, false]) {
    for (let r = 0; r < p.count; r++) {
      if (p.dead[r] || p.sex[r] !== sex || (local && p.settlement[r] !== settlementId) || p.ageYears(r, w.tick) < CHILD) continue
      if (rng.int(0, seen++) === 0) chosen = r
    }
    if (chosen >= 0) return chosen
  }
  return -1
}

function drawGenome(w: World, rng: Rng, o: SpawnOptions, mr: number, fr: number, father: number, culture: number): Uint8Array {
  const p = w.people
  if (o.as !== 'founder' || mr >= 0 || fr >= 0) {
    const m = mr >= 0 ? mr : someAdult(w, rng, o.settlementId, 0)
    const lost = fr < 0 && father > 0 ? genomeFromChildren(p, father) : null
    const f = fr >= 0 ? fr : lost ? -1 : someAdult(w, rng, o.settlementId, 1)
    if (m >= 0 && (lost || f >= 0)) return conceive(rng, genomeOf(p, m), lost ?? genomeOf(p, f), w.config.rates.mutation)
  }
  // Founders of one people share an ancestral gene pool.
  return founderGenome(rng, founderProfile(new Rng(hashInts(w.meta.seedHash, hashString('gene pool'), culture))))
}

/** Descent is the mean of both parents'; an unknown parent counts like the known one. Odd halves go the mother's way, which favours no founding people. */
function inheritAncestry(p: PeopleStore, row: number, mr: number, fr: number): void {
  const to = row * N_ANCESTRY, m = (mr < 0 ? fr : mr) * N_ANCESTRY, f = (fr < 0 ? mr : fr) * N_ANCESTRY
  if (m < 0) return
  for (let g = 0; g < N_ANCESTRY; g++) {
    const a = p.ancestry[m + g]!, b = p.ancestry[f + g]!
    p.ancestry[to + g] = (a + b + (a > b ? 1 : 0)) >> 1
  }
}

/** What a child grows up as: the parents' shared way, or the locally common one when they differ. */
function upbringing(rng: Rng, a: number, b: number, local: number): number {
  if (a === b) return a
  if ((a === local || b === local) && rng.chance(0.75)) return local
  return rng.chance(0.5) ? a : b
}

function startingSkills(w: World, rng: Rng, row: number, s: Settlement, age: number): void {
  const p = w.people
  const practice = clamp01((age - 5) / 25)
  const male = p.sex[row] === 1 ? 1 : -1
  const mind = p.trait(row, COGNITION) / 255, body = p.trait(row, STRENGTH) / 255
  SKILLS.forEach((skill, k) => {
    const tech = SKILL_TECH[skill]
    const reach = tech && !bitHas(s.known, TECH_INDEX[tech]) ? 0.06 : 1
    const gift = 0.75 + 0.5 * (k < 5 || skill === 'fighting' ? body : mind)
    p.skills[row * N_SKILLS + k] = Math.min(255, rng.range(35, 150) * practice * reach * gift * (1 + (MALE_BIAS[skill] ?? 0) * male))
  })
}

/** The only way a person enters the world: fills every column, updates the ledger, returns the row. */
export function spawnPerson(w: World, rng: Rng, o: SpawnOptions): number {
  const p = w.people
  const s = w.settlements.must(o.settlementId)
  const mother = o.mother ?? 0, father = o.father ?? 0
  const mr = p.row(mother), fr = p.row(father)
  /** A column of one parent, or of the other when that one is unknown, or the settlement's value. */
  const inherited = (column: Uint32Array, local: number): number =>
    mr < 0 && fr < 0 ? local : upbringing(rng, column[mr < 0 ? fr : mr]!, column[fr < 0 ? mr : fr]!, local)
  const culture = o.culture ?? inherited(p.culture, s.cultureId)
  const language = o.language ?? inherited(p.language, s.languageId)
  const religion = o.religion ?? inherited(p.religion, s.religionId)
  const sex = o.sex ?? (rng.chance(SEX_RATIO) ? 1 : 0)
  const genome = o.genome ?? drawGenome(w, rng, o, mr, fr, father, culture)

  const row = p.add()
  p.sex[row] = sex
  p.bornTick[row] = w.tick - Math.round(o.ageYears * 4)
  p.mother[row] = mother
  p.father[row] = father
  p.settlement[row] = p.birthSettlement[row] = s.id
  p.culture[row] = culture
  p.language[row] = language
  p.religion[row] = religion
  p.genome.set(genome, row * LOCI * 2)
  inheritAncestry(p, row, mr, fr)
  p.personality.fill(128, row * N_PERSONALITY, (row + 1) * N_PERSONALITY)
  p.traits.fill(128, row * N_TRAITS, (row + 1) * N_TRAITS)
  express(w, row, rng)

  p.mtLine[row] = nextLineage(w, mr >= 0 ? p.mtLine[mr]! : 0, rng)
  p.yLine[row] = sex === 1 ? nextLineage(w, fr >= 0 ? p.yLine[fr]! : 0, rng) : 0

  const descent = descentRule(w, culture)
  const viaMother = descent === 'matrilineal' || (descent === 'parallel' && sex === 0)
  const namesake = viaMother ? (mr >= 0 ? mr : fr) : (fr >= 0 ? fr : mr)
  p.given[row] = o.given ?? personName(w, language, rng, sex)
  p.family[row] = o.family ?? (namesake >= 0 ? p.family[namesake]! : familyName(w, language, rng))

  const age = o.ageYears
  const newborn = age < 1
  for (let k = 0; k < N_NEEDS; k++) p.needs[row * N_NEEDS + k] = mr >= 0 && newborn ? Math.max(90, p.needs[mr * N_NEEDS + k]!) : CONTENT
  p.occupation[row] = OCCUPATIONS.indexOf(age < CHILD ? 'child' : age >= ELDER ? 'elder' : 'forager')
  // Frail or hungry mothers bear frail children.
  p.health[row] = mr >= 0 && newborn ? 0.5 + 0.35 * p.health[mr]! + 0.1 * (p.needs[mr * N_NEEDS]! / 255) : rng.range(0.82, 0.98)
  p.stress[row] = newborn ? 0 : rng.range(0.05, 0.2)
  const standing = mr >= 0 || fr >= 0 ? (p.status[mr < 0 ? fr : mr]! + p.status[fr < 0 ? mr : fr]!) / 2 : 0.25
  p.status[row] = clamp01(standing * 0.7 + rng.range(0, 0.1) + 0.1 * clamp01((age - 16) / 30))
  p.flags[row] = o.as === 'created' ? FLAG.godMade : o.as === 'founder' ? FLAG.founder : 0
  if (!newborn) startingSkills(w, rng, row, s, age)
  if (age >= CHILD) p.knowledge.set(s.known, row * TECH_WORDS)

  for (const parent of [mr, fr]) {
    if (parent < 0 || p.dead[parent]) continue
    p.children[parent] = Math.min(255, p.children[parent]! + 1)
    p.relate(row, p.id[parent]!, 'kin', 70)
  }
  // Grandmothers are the usual stand-in when parents die, so children know theirs.
  for (const parent of [mr, fr]) {
    const grandmother = parent < 0 ? 0 : p.mother[parent]!
    if (p.isAlive(grandmother)) p.relate(row, grandmother, 'kin', 45)
  }

  if (o.as === 'birth') recordDescent(w, culture, mr >= 0 ? p.culture[mr]! : 0, fr >= 0 ? p.culture[fr]! : 0)
  if (o.as === 'founder') w.ledger.founders++
  else if (o.as === 'birth') w.ledger.births++
  else w.ledger.created++
  return row
}

/** Named personality value 0..1, for readable formulas in the lifecycle files. */
export const temper = (p: PeopleStore, row: number, name: PersonalityTrait): number => p.person(row, PERSONALITY.indexOf(name)) / 255
