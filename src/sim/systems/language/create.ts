/** Birth of languages: a rolled phonology and grammar, or a daughter that carries regular sound changes. */
import type { Language, World } from '../../types.ts'
import type { Rng } from '../../core/rng.ts'
import { shiftSounds } from './changes.ts'
import { completeCore, compound, languageDistance, replaceWord, word } from './lexicon.ts'
import { buildWord, capitalise, rollInventory } from './phonology.ts'
import { isUnfitName } from './taboo.ts'

/** Below this distance speakers still follow each other without effort. */
export const INTELLIGIBLE = 0.22

const nameTaken = (w: World, name: string, id: number): boolean => w.languages.find((l) => l.id !== id && l.name === name) !== undefined

/** People tend to call their language after their word for "people" or "speech". */
function nameLanguage(w: World, l: Language, rng: Rng): string {
  const own = (['people', 'speech', 'speak', 'name'] as const).map((c) => word(w, l.id, c))
  const described = ['old', 'new', 'north', 'south', 'east', 'west', 'river', 'hill', 'sea', 'forest'].map((c) => compound(l, word(w, l.id, c), own[1]!))
  for (const form of [own[rng.int(0, 1)]!, ...own, ...rng.shuffle(described)]) {
    const name = capitalise(form)
    if (name.length >= 3 && !isUnfitName(name) && !nameTaken(w, name, l.id)) return name
  }
  for (;;) {
    const name = capitalise(buildWord(l, rng, 3))
    if (!isUnfitName(name) && !nameTaken(w, name, l.id)) return name
  }
}

function rollGrammar(l: Pick<Language, 'consonants' | 'vowels' | 'syllables'>, rng: Rng): Language['grammar'] {
  const order = ['SOV', 'SVO', 'VSO', 'VOS', 'OVS'][rng.weighted([45, 40, 10, 3, 2])]!
  return {
    order,
    cases: rng.chance(order === 'SOV' ? 0.75 : 0.35) ? rng.int(2, order === 'SOV' ? 9 : 6) : 0,
    tones: rng.chance(l.syllables.length <= 2 ? 0.35 : 0.12) ? rng.int(2, 5) : 0,
    plural: rollPlural(l, rng),
    adjective: rng.chance(order === 'SOV' || order === 'OVS' ? 0.65 : 0.35) ? 'before' : 'after',
    politeness: rng.chance(0.25),
  }
}
function rollPlural(l: Pick<Language, 'consonants' | 'vowels' | 'syllables'>, rng: Rng): string {
  const x = rng.next()
  if (x < 0.12) return 'the word is doubled'
  if (x < 0.22) return 'unmarked'
  const affix = buildWord({ ...l, syllables: ['CV'] }, rng, 1)
  return x < 0.4 ? `${affix}-` : `-${affix}`
}
/** One grammatical habit at a time gives way. */
export function driftGrammar(l: Language, rng: Rng): void {
  const g = l.grammar
  const kind = rng.int(0, 5)
  if (kind === 0) g.order = g.order === 'SOV' ? 'SVO' : g.order === 'SVO' ? rng.pick(['SOV', 'VSO']) : 'SVO'
  else if (kind === 1) g.cases = Math.max(0, g.cases + (rng.chance(0.65) ? -rng.int(1, 2) : 1))
  else if (kind === 2) g.tones = g.tones > 0 ? g.tones + rng.int(-1, 1) : l.syllables.length <= 2 && rng.chance(0.4) ? 2 : 0
  else if (kind === 3) g.plural = rollPlural(l, rng)
  else if (kind === 4) g.politeness = !g.politeness
  else l.stress = rng.pick(['initial', 'penultimate', 'final'] as const)
}

/** New language: random phonology, or a daughter with regular sound changes. */
export function createLanguage(w: World, rng: Rng, opts: { parentId?: number } = {}): Language {
  const parent = opts.parentId ? w.languages.get(opts.parentId) : undefined
  if (parent) return createDaughter(w, rng, parent)
  const sounds = rollInventory(rng)
  const l = w.languages.create((id) => ({
    id, name: '', familyId: id, parentId: 0, foundedTick: w.tick, endedTick: -1, ...sounds, lexicon: {}, grammar: rollGrammar(sounds, rng), script: null, dialects: [], changes: [], speakers: 0,
    stress: rng.pick(['initial', 'penultimate', 'penultimate', 'final'] as const), revision: 0,
  }))
  l.name = nameLanguage(w, l, rng)
  return l
}

function createDaughter(w: World, rng: Rng, parent: Language): Language {
  completeCore(w, parent)
  const l = w.languages.create((id) => ({
    id, name: '', familyId: parent.familyId, parentId: parent.id, foundedTick: w.tick, endedTick: -1,
    consonants: [...parent.consonants], vowels: [...parent.vowels], syllables: [...parent.syllables], lexicon: { ...parent.lexicon }, grammar: { ...parent.grammar },
    script: parent.script ? { ...parent.script } : null, dialects: [], changes: [], speakers: 0, stress: parent.stress ?? 'penultimate', loans: { ...parent.loans }, revision: (parent.revision ?? 0) + 1,
  }))
  const steps = rng.int(2, 4)
  for (let i = 0; i < 12 && (i < steps || languageDistance(w, parent.id, l.id) < INTELLIGIBLE + 0.08); i++) {
    if (!shiftSounds(l, rng)) replaceWord(l, rng)
    replaceWord(l, rng)
  }
  if (rng.chance(0.6)) driftGrammar(l, rng)
  l.name = nameLanguage(w, l, rng)
  return l
}
