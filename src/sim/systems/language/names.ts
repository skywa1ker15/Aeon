/** Names for people and places, built from the words of the language that gives them. */
import type { Language, World } from '../../types.ts'
import { hashInts, type Rng } from '../../core/rng.ts'
import { ancestry, compound, word } from './lexicon.ts'
import { buildWord, canClose, capitalise, clip, isConsonant, isVowel, joinRoots, segments, stub, stutters, syllableCount, tidy } from './phonology.ts'
import { isUnfitName } from './taboo.ts'

/** Remembered meanings per language; beyond this the oldest are forgotten. */
const MAX_MEANINGS = 400
const MAX_LENGTH = 10

/** Joins a describing word and the word it describes in the order of the grammar. The described word is worn to a stub, so names of one language share their endings, or beginnings. */
function worn(l: Language, modifier: string, head: string): string {
  const m = clip(modifier, 2), h = syllableCount(m) < 2 && syllableCount(head) > 1 ? clip(head, 2) : stub(l, head)
  return l.grammar.adjective === 'before' ? joinRoots(l, m, h) : joinRoots(l, h, m)
}

// ───────── people
const VIRTUES = ['sun', 'moon', 'star', 'river', 'stone', 'bird', 'flower', 'strong', 'bright', 'white', 'wind', 'fire', 'good', 'holy', 'sky', 'tree', 'rain', 'spear', 'spring', 'horn', 'snow', 'new', 'sea', 'heart', 'many', 'high', 'friend', 'beast', 'spirit', 'hill', 'red', 'child', 'deep', 'storm', 'seed'] as const
const DEEDS = ['give', 'eye', 'hand', 'know', 'walk', 'name', 'god', 'people', 'heart', 'day', 'speak', 'see', 'chief', 'house', 'path', 'bright'] as const

/** Naming customs belong to the family of languages and never change by themselves. */
const custom = (w: World, l: Language, salt: number): number => hashInts(w.meta.seedHash, 0x5a3e, l.familyId, salt)

/** Women's names end in one vowel; men's in another, in a consonant, or with a suffix. */
function gendered(w: World, l: Language, stem: string, sex: 0 | 1): string {
  const plain = l.vowels.filter((v) => v.length === 1)
  const vowels = plain.length >= 2 ? plain : l.vowels
  const f = custom(w, l, 1) % vowels.length
  const segs = segments(stem)
  if (sex === 0) {
    if (isVowel(segs.at(-1)) && segs.length > 2) segs.pop()
    return tidy([...segs, vowels[f]!]).join('')
  }
  const style = custom(w, l, 2) % 3
  if (style === 0) {
    if (isVowel(segs.at(-1)) && segs.length > 2) segs.pop()
    return tidy([...segs, vowels[(f + 1 + (custom(w, l, 3) % (vowels.length - 1))) % vowels.length]!]).join('')
  }
  if (style === 1 && segs.length > 3 && isVowel(segs.at(-1)) && canClose(segs.at(-2)) && isVowel(segs.at(-3))) return segs.slice(0, -1).join('')
  const closers = l.consonants.filter((c) => 'nrskmtl'.includes(c))
  const closer = closers[custom(w, l, 4) % Math.max(1, closers.length)] ?? 'n'
  if (canClose(segs.at(-1))) return segs.join('')
  return tidy([...(isConsonant(segs.at(-1)) ? segs.slice(0, -1) : segs), closer]).join('')
}

const themed = (w: World, l: Language, rng: Rng, themes: readonly string[]): string => word(w, l.id, themes[Math.floor(rng.next() * rng.next() * themes.length)]!)

/** Given name: one or two auspicious words worn short, with the ending the language gives to women or men. */
export function personName(w: World, languageId: number, rng: Rng, sex: 0 | 1): string {
  const l = w.languages.get(languageId)
  if (!l) return sex === 0 ? 'Unnamed woman' : 'Unnamed man'
  let name = ''
  for (let i = 0; i < 8; i++) {
    const first = themed(w, l, rng, VIRTUES)
    const pair = syllableCount(first) < 2 || rng.chance(0.55)
    const stem = pair ? joinRoots(l, clip(first, rng.chance(0.4) ? 2 : 1), clip(themed(w, l, rng, rng.chance(0.5) ? DEEDS : VIRTUES), 1)) : clip(first, 2)
    name = gendered(w, l, stem, sex)
    if (segments(name).length >= 3 && name.length <= 8 && !stutters(name) && !isUnfitName(name)) break
  }
  return capitalise(name)
}

export type FamilyCustom = 'clan' | 'patronymic' | 'place'
/** How this language family forms second names. */
export const familyCustom = (w: World, l: Language): FamilyCustom => (['clan', 'patronymic', 'place'] as const)[custom(w, l, 5) % 3]!

/** Second name by custom: a clan totem, "child of" a forefather (pass `father` to use a real one), or the family's home ground. */
export function familyName(w: World, languageId: number, rng: Rng, father?: string): string {
  const l = w.languages.get(languageId)
  if (!l) return ''
  const kind = familyCustom(w, l)
  let name = ''
  for (let i = 0; i < 8; i++) {
    if (kind === 'patronymic') name = worn(l, clip((father && i === 0 ? father : personName(w, languageId, rng, 1)).toLowerCase(), 2 - (i % 2)), word(w, l.id, 'son'))
    else {
      const [mods, heads] = kind === 'clan' ? [QUALITIES, TOTEMS] : [QUALITIES, GROUND]
      name = worn(l, clip(word(w, l.id, rng.pick(mods)), 1 + (i % 2)), word(w, l.id, rng.pick(heads)))
    }
    if (segments(name).length >= 4 && name.length <= MAX_LENGTH && !stutters(name) && !isUnfitName(name)) break
  }
  return capitalise(name)
}
const QUALITIES = ['white', 'black', 'red', 'big', 'old', 'strong', 'bright', 'long', 'high', 'deep', 'green', 'cold', 'good', 'dark', 'many', 'new', 'far', 'holy', 'warm', 'small'] as const
const TOTEMS = ['beast', 'bird', 'fish', 'horn', 'tooth', 'eye', 'hand', 'spear', 'fire', 'star', 'stone', 'storm', 'heart', 'bone', 'sun', 'moon', 'herd', 'tree', 'seed', 'snow'] as const
const GROUND = ['hill', 'river', 'field', 'forest', 'house', 'shore', 'valley', 'spring', 'path', 'stone', 'lake', 'tree', 'grass', 'sand', 'village'] as const

// ───────── places, peoples, stars and gods
interface Pattern { heads: readonly string[]; mods: readonly string[]; /** Chance of a single plain word. */ bare: number }
const COLOURS = ['white', 'black', 'red', 'green', 'bright', 'dark'] as const
const LAND = ['big', 'long', 'high', 'old', 'cold', 'warm', 'holy', 'far', 'north', 'south', 'east', 'west', 'storm', 'snow', 'wind', 'sun', 'moon', 'spirit', 'stone', 'bird', 'beast'] as const
const WATER = ['big', 'long', 'deep', 'cold', 'bright', 'old', 'salt', 'storm', 'fish', 'bird', 'stone', 'holy', 'far', 'moon', 'strong', 'spirit'] as const
const PATTERNS: Readonly<Record<string, Pattern>> = {
  settlement: { heads: ['village', 'house', 'hill', 'river', 'field', 'shore', 'spring', 'stone', 'valley', 'fire', 'lake', 'tree', 'path', 'grass', 'water'], mods: [...COLOURS, 'new', 'big', 'old', 'high', 'deep', 'long', 'cold', 'warm', 'good', 'two', 'three', 'many', 'fish', 'bird', 'beast', 'horn', 'salt', 'sun', 'moon', 'star', 'chief', 'friend', 'seed', 'snow', 'wind', 'strong', 'holy', 'flower', 'east', 'west'], bare: 0.06 },
  river: { heads: ['river', 'water'], mods: [...COLOURS, ...WATER], bare: 0.1 },
  lake: { heads: ['lake', 'water', 'eye'], mods: [...COLOURS, ...WATER], bare: 0.05 },
  sea: { heads: ['sea', 'water'], mods: [...COLOURS, ...WATER, 'north', 'south', 'east', 'west'], bare: 0.06 },
  ocean: { heads: ['sea', 'sky'], mods: ['big', 'far', 'deep', 'dark', 'storm', 'sun', 'many', 'long', 'north', 'south', 'east', 'west', 'cold', 'spirit'], bare: 0 },
  mountains: { heads: ['mountain', 'stone', 'tooth', 'bone', 'horn'], mods: [...COLOURS, ...LAND], bare: 0.05 },
  peak: { heads: ['mountain', 'horn', 'head', 'spear'], mods: [...COLOURS, ...LAND, 'god'], bare: 0 },
  volcano: { heads: ['mountain', 'fire', 'god', 'heart'], mods: ['fire', 'red', 'black', 'dark', 'spirit', 'storm', 'old', 'deep', 'blood'], bare: 0 },
  desert: { heads: ['sand', 'earth', 'field'], mods: ['big', 'red', 'white', 'bone', 'sun', 'long', 'far', 'fire', 'old', 'wind', 'salt', 'die'], bare: 0.04 },
  forest: { heads: ['forest', 'tree'], mods: [...COLOURS, ...LAND, 'many', 'deep'], bare: 0.05 },
  island: { heads: ['island', 'shore', 'stone'], mods: [...COLOURS, ...LAND, 'fish', 'salt', 'small'], bare: 0.05 },
  continent: { heads: ['earth', 'stone', 'shore'], mods: ['big', 'mother', 'old', 'long', 'sun', 'far', 'many', 'beast', 'people', 'north', 'south', 'east', 'west'], bare: 0.05 },
  people: { heads: ['people', 'child', 'earth', 'spear', 'house', 'man', 'fire', 'speech'], mods: ['river', 'hill', 'sea', 'sun', 'moon', 'star', 'stone', 'forest', 'grass', 'horn', 'beast', 'bird', 'strong', 'good', 'old', 'many', 'red', 'white', 'black', 'bright', 'high', 'wind', 'storm', 'snow', 'north', 'south', 'east', 'west'], bare: 0.12 },
  star: { heads: ['star', 'eye', 'fire', 'seed'], mods: [...COLOURS, 'north', 'south', 'east', 'west', 'far', 'old', 'cold', 'two', 'chief', 'spear', 'horn', 'holy'], bare: 0.1 },
  god: { heads: ['god', 'father', 'mother', 'spirit', 'chief', 'eye', 'hand', 'heart'], mods: ['sun', 'moon', 'sky', 'earth', 'storm', 'sea', 'river', 'fire', 'war', 'seed', 'beast', 'night', 'rain', 'wind', 'forest', 'mountain', 'old', 'big', 'bright', 'dark', 'star', 'blood', 'path', 'spring'], bare: 0.3 },
  storm: { heads: ['storm', 'wind', 'beast'], mods: ['big', 'black', 'cold', 'sea', 'north', 'south', 'east', 'west', 'night', 'old', 'spirit', 'long'], bare: 0 },
  money: { heads: ['mark', 'stone', 'sun', 'hand', 'eye'], mods: ['bright', 'chief', 'good', 'small', 'white', 'red', 'horn', 'two'], bare: 0.5 },
  script: { heads: ['mark', 'hand', 'speech', 'eye'], mods: ['stone', 'bone', 'earth', 'bird', 'god', 'river', 'grass', 'old', 'holy', 'house'], bare: 0 },
}
const ALIASES: Readonly<Record<string, string>> = { town: 'settlement', city: 'settlement', village: 'settlement', mountain: 'mountains', civ: 'people', tribe: 'people', nation: 'people', deity: 'god', spirit: 'god', hurricane: 'storm', currency: 'money', language: 'people', region: 'continent', land: 'continent' }

/** Living settlements and civs, volcanoes and mapped features already use these. */
function inUse(w: World, name: string): boolean {
  for (const s of w.settlements) if (s.endedTick < 0 && s.name === name) return true
  for (const c of w.civs) if (c.endedTick < 0 && c.name === name) return true
  for (const f of w.planet.features) if (f.name === name) return true
  for (const v of w.planet.volcanoes) if (v.name === name) return true
  return false
}

/** A new name for a place, people, star or god: a descriptive compound such as white + river, worn short and unique among living names. */
export function placeName(w: World, languageId: number, rng: Rng, kind: string): string {
  const l = w.languages.get(languageId)
  if (!l) return ''
  const p = PATTERNS[Object.hasOwn(ALIASES, kind) ? ALIASES[kind]! : kind] ?? PATTERNS['settlement']!
  const good = (name: string): boolean => segments(name).length >= 3 && name.length <= MAX_LENGTH && !stutters(name) && !isUnfitName(name) && !inUse(w, name)
  let name = ''
  for (let i = 0; i < 48; i++) {
    const head = rng.pick(p.heads)
    // After many clashes a third word tells the places apart.
    const parts = i > 0 || !rng.chance(p.bare) ? [rng.pick(p.mods), head] : [head]
    if (i > 24) parts.unshift(rng.pick(COLOURS))
    if (new Set(parts).size < parts.length) continue
    const words = parts.map((c) => word(w, l.id, c))
    name = capitalise(words.length === 2 ? worn(l, words[0]!, words[1]!) : words.length === 1 ? words[0]! : worn(l, compound(l, words[0]!, words[1]!, 1), words[2]!))
    if (good(name)) { recordMeaning(l, name, parts.join(' ')); return name }
  }
  // Every description is taken: coin a name that means nothing but itself.
  for (let i = 0; i < 40; i++) {
    name = capitalise(buildWord(l, rng, 3 + (i >> 4)))
    if (good(name)) break
  }
  return name
}
function recordMeaning(l: Language, name: string, meaning: string): void {
  const known = (l.nameMeanings ??= {})
  known[name] = meaning
  const names = Object.keys(known)
  if (names.length > MAX_MEANINGS) for (const old of names.slice(0, names.length - MAX_MEANINGS)) delete known[old]
}

/** Literal meaning of a composed name ("white river"), looked up in the language, its ancestors, then anywhere. Null when nobody knows. */
export function describeName(w: World, languageId: number, name: string): string | null {
  for (const id of ancestry(w, languageId)) {
    const m = w.languages.get(id)?.nameMeanings
    if (m && Object.hasOwn(m, name)) return m[name]!
  }
  for (const l of w.languages) if (l.nameMeanings && Object.hasOwn(l.nameMeanings, name)) return l.nameMeanings[name]!
  return null
}
