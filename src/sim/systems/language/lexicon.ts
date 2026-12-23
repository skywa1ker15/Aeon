/** Words for concepts: a core vocabulary, compounds for newer things, replacement, loans and lexical distance. */
import type { Language, World } from '../../types.ts'
import { hashInts, hashString, Rng } from '../../core/rng.ts'
import { exp } from '../../core/dmath.ts'
import { adaptLoan, buildWord, clip, joinRoots, segments, syllableCount, wordDistance } from './phonology.ts'
import { isUnfit } from './taboo.ts'

/** Slow to change and rarely borrowed: used to compare languages. */
export const BASIC = [
  'person', 'man', 'woman', 'child', 'mother', 'father', 'son', 'daughter', 'name', 'hand', 'eye', 'head', 'heart', 'blood', 'bone', 'tooth',
  'sun', 'moon', 'star', 'sky', 'earth', 'water', 'fire', 'stone', 'rain', 'wind', 'night', 'day', 'tree', 'bird', 'fish',
  'eat', 'drink', 'walk', 'speak', 'know', 'give', 'die', 'see', 'one', 'two', 'three', 'black', 'white', 'red', 'big', 'small', 'new', 'old', 'good',
] as const
/** The rest of the everyday vocabulary, which travels more easily. */
export const COMMON = [
  'people', 'speech', 'friend', 'chief', 'god', 'spirit', 'house', 'village', 'war', 'spear', 'mark', 'path', 'make',
  'river', 'lake', 'sea', 'shore', 'island', 'hill', 'mountain', 'valley', 'field', 'grass', 'forest', 'seed', 'flower', 'sand', 'salt', 'snow', 'cloud', 'storm', 'spring',
  'beast', 'herd', 'horn', 'north', 'south', 'east', 'west', 'long', 'high', 'deep', 'cold', 'warm', 'bright', 'dark', 'green', 'strong', 'holy', 'far', 'many',
] as const
export const CORE: readonly string[] = [...BASIC, ...COMMON]

/** Later ideas are named with what people already had: modifier, then head. */
const COMPOUNDS: Readonly<Record<string, string>> = {
  // survival, food, materials
  stone_tools: 'stone hand', hafting: 'spear bone', cordage: 'long grass', sewn_clothing: 'beast house', shelter: 'small house', spear_thrower: 'far hand', bow: 'far spear', fishing_gear: 'fish hand', food_drying: 'sun fish',
  herbal_lore: 'grass know', rafts: 'tree path', cave_art: 'stone mark', music: 'spirit speech', burial_rites: 'earth spirit', basketry: 'grass hand', dog_taming: 'beast friend', animal_husbandry: 'herd know', agriculture: 'seed earth',
  irrigation: 'field water', plough: 'field tooth', crop_rotation: 'field path', granaries: 'seed house', fermentation: 'old drink', pottery: 'fire earth', kiln: 'earth fire', weaving: 'grass make', dyeing: 'red water', mining: 'deep stone',
  copper_working: 'red stone', bronze: 'bright stone', iron_smelting: 'black stone', steel: 'strong stone', glassmaking: 'sand fire', brickmaking: 'fire stone', masonry: 'stone make', concrete: 'sand stone', arch: 'stone sky',
  wheel: 'sun path', roads: 'big path', horse_riding: 'beast walk', sail: 'wind hand', shipbuilding: 'sea house', celestial_navigation: 'star path', compass: 'north eye', cartography: 'earth mark', tally_marks: 'bone mark',
  // knowledge and society
  mathematics: 'many know', geometry: 'field know', writing: 'speech mark', alphabet: 'small mark', calendar: 'moon mark', astronomy: 'star know', paper: 'grass mark', printing: 'many mark', libraries: 'mark house', schooling: 'child house',
  philosophy: 'deep know', law_codes: 'chief mark', currency: 'bright mark', banking: 'bright house', bureaucracy: 'mark hand', fortification: 'war house', siege_engines: 'war beast', composite_bow: 'horn spear', stirrup: 'beast path',
  gunpowder: 'black fire', firearms: 'fire spear', artillery: 'storm spear', surgery: 'blood hand', anatomy: 'bone know', sanitation: 'good water', aqueducts: 'water path', inoculation: 'small blood', germ_theory: 'small beast',
  vaccines: 'good blood', antibiotics: 'blood friend', watermill: 'river hand', windmill: 'wind house', optics: 'far eye', mechanics: 'hand know', calculus: 'small many', scientific_method: 'see know', chemistry: 'water know',
  // industry and after
  steam_engine: 'water fire', thermodynamics: 'fire know', machine_tools: 'strong hand', factories: 'hand house', railways: 'strong path', coal_mining: 'deep fire', electromagnetism: 'storm know', electricity: 'storm fire',
  telegraph: 'storm speech', telephone: 'far speech', radio: 'wind speech', combustion_engine: 'fire heart', oil_refining: 'black water', automobile: 'fire beast', flight: 'sky walk', fertilizer: 'seed drink', refrigeration: 'cold house',
  plastics: 'new bone', evolutionary_biology: 'old blood', genetics: 'blood mark', atomic_physics: 'seed star', nuclear_power: 'small sun', solar_power: 'sun fire', fusion_power: 'star fire', electronics: 'storm hand', computing: 'storm head',
  digital_networks: 'many head', robotics: 'new hand', automation: 'hand spirit', artificial_intelligence: 'new spirit', rocketry: 'sky spear', satellites: 'new moon', space_flight: 'star walk', offworld_habitat: 'star house',
  climate_science: 'sky know', gene_editing: 'blood make',
  // culture, goods, institutions
  king: 'big chief', queen: 'big mother', priest: 'god hand', temple: 'god house', shrine: 'holy stone', law: 'good speech', council: 'old people', city: 'big village', town: 'new village', market: 'give field', army: 'spear people', peace: 'war die',
  trade: 'far give', festival: 'fire day', dance: 'fire walk', song: 'bird speech', story: 'old speech', wisdom: 'old know', freedom: 'far walk', equality: 'one people', tradition: 'old path', nation: 'one name', faith: 'god heart', honour: 'good name',
  justice: 'two hand', order: 'chief speech', wealth: 'big hand', progress: 'new path', knowledge: 'head bright', art: 'heart mark', science: 'eye know', school: 'child village', book: 'speech house', ship: 'sea beast', harbour: 'sea hand',
  gold: 'sun stone', silver: 'moon stone', copper: 'red bone', tin: 'white stone', iron: 'black bone', coal: 'fire bone', oil: 'black blood', wood: 'tree bone', clay: 'red earth', cloth: 'warm grass', wool: 'herd grass', food: 'eat hand', medicine: 'good drink',
  weapon: 'war hand', tools: 'make hand', luxuries: 'bright hand', livestock: 'house herd', winter: 'snow night', summer: 'sun day', autumn: 'red tree', morning: 'new sun', evening: 'red sun', world: 'earth sky', dream: 'night eye', death: 'long night',
  love: 'red heart', hero: 'strong name', ancestor: 'old father', enemy: 'far spear people', stranger: 'far people', widow: 'cold house woman',
}

export const conceptKey = (concept: string): string => concept.trim().toLowerCase().replace(/[\s-]+/g, '_')
export const hasWord = (l: Language, concept: string): boolean => Object.hasOwn(l.lexicon, concept)
const conceptRng = (w: World, l: Language, concept: string, salt = 0): Rng => new Rng(hashInts(w.meta.seedHash, 0x1e61c0, l.id, hashString(concept), salt))

function store(l: Language, concept: string, form: string): string {
  l.lexicon[concept] = form
  l.revision = (l.revision ?? 0) + 1
  return form
}
/** An unused, pronounceable, decent root. Rich sound systems allow shorter words. */
function coinRoot(l: Language, rng: Rng): string {
  const taken = new Set(Object.values(l.lexicon))
  const roomy = l.consonants.length * l.vowels.length * (l.syllables.length > 2 ? 1.6 : 1)
  let form = ''
  for (let i = 0; i < 40; i++) {
    const n = 1 + (rng.chance(Math.min(0.97, 0.45 + 40 / roomy)) ? 1 : 0) + (rng.chance(Math.min(0.5, 12 / roomy) + i * 0.02) ? 1 : 0)
    form = buildWord(l, rng, n)
    if (segments(form).length >= 2 && !taken.has(form) && !isUnfit(form)) return form
  }
  return form
}
/** Joins two known words in the order the grammar asks for. */
export function compound(l: Language, modifier: string, head: string, syllables = 2): string {
  const [a, b] = l.grammar.adjective === 'before' ? [modifier, head] : [head, modifier]
  return joinRoots(l, clip(a, syllables), clip(b, syllables))
}

/** Word for a concept, coined and stored on first use. */
export function word(w: World, languageId: number, concept: string): string {
  const l = w.languages.get(languageId)
  const key = conceptKey(concept)
  if (!l || !key) return concept
  if (hasWord(l, key)) return l.lexicon[key]!
  const parts = CORE.includes(key) ? [] : (Object.hasOwn(COMPOUNDS, key) ? COMPOUNDS[key]!.split(' ') : key.split('_'))
  if (parts.length > 1) {
    const form = parts.map((p) => word(w, languageId, p)).reduce((a, b) => compound(l, a, b))
    if (!isUnfit(form) && !Object.values(l.lexicon).includes(form)) return store(l, key, form)
  }
  return store(l, key, coinRoot(l, conceptRng(w, l, key)))
}
/** Makes sure every everyday word exists, so that sound changes and daughters have something to work on. */
export function completeCore(w: World, l: Language): void {
  for (const c of CORE) if (!hasWord(l, c)) word(w, l.id, c)
}

/** A word falls out of fashion and another takes its place. */
export function replaceWord(l: Language, rng: Rng, concept = rng.pick(CORE)): void {
  const [a, b] = [rng.pick(CORE), rng.pick(COMMON)]
  const useOld = rng.chance(0.4) && a !== b && a !== concept && b !== concept && hasWord(l, a) && hasWord(l, b)
  const form = useOld ? compound(l, l.lexicon[a]!, l.lexicon[b]!, 1) : coinRoot(l, rng)
  if (isUnfit(form) || Object.values(l.lexicon).includes(form)) return
  store(l, concept, form)
  if (l.loans) delete l.loans[concept]
}
/** Takes over a foreign word, reshaped to native sounds. Returns the new form, or '' when nothing changed. */
export function borrowWord(w: World, to: Language, from: Language, concept: string): string {
  const source = word(w, from.id, concept)
  const form = adaptLoan(to, source)
  if (segments(form).length < 2 || syllableCount(form) === 0 || isUnfit(form) || to.lexicon[concept] === form) return ''
  store(to, concept, form)
  ;(to.loans ??= {})[concept] = from.id
  return form
}

/** Ids from a language up to the root of its family. */
export function ancestry(w: World, id: number): number[] {
  const out: number[] = []
  for (let l = w.languages.get(id); l && !out.includes(l.id); l = w.languages.get(l.parentId)) out.push(l.id)
  return out
}

/** Pure cache: entries hold only while both languages keep the revision they were measured at. */
const measured = new WeakMap<Language, Map<number, { mine: number; theirs: number; other: Language; d: number }>>()

function compareLexicons(w: World, a: Language, b: Language): number {
  const kin = a.familyId === b.familyId
  let sum = 0, shared = 0, n = 0
  for (const c of CORE) {
    if (!hasWord(a, c) || !hasWord(b, c)) continue
    n++
    if (kin) sum += wordDistance(a.lexicon[c]!, b.lexicon[c]!)
    else if ((a.loans?.[c] || b.loans?.[c]) && wordDistance(a.lexicon[c]!, b.lexicon[c]!) < 0.3) shared++
  }
  // Unrelated languages only resemble each other through loans.
  if (!kin) return n === 0 ? 1 : 1 - (0.8 * shared) / n
  const pa = ancestry(w, a.id), pb = ancestry(w, b.id)
  const up = pa.findIndex((id) => pb.includes(id))
  const steps = up < 0 ? 4 : up + pb.indexOf(pa[up]!)
  const order = a.grammar.order === b.grammar.order ? 0 : 0.03
  return Math.min(0.95, 0.02 * steps + order + (n === 0 ? 0.1 * steps : 1 - exp((-4.5 * sum) / n)))
}
/** 0 same .. 1 unrelated, from the family tree and the likeness of everyday words. */
export function languageDistance(w: World, a: number, b: number): number {
  if (a === b) return 0
  const x = w.languages.get(Math.min(a, b)), y = w.languages.get(Math.max(a, b))
  if (!x || !y) return 1
  const mine = x.revision ?? 0, theirs = y.revision ?? 0
  let row = measured.get(x)
  if (!row) measured.set(x, (row = new Map()))
  const hit = row.get(y.id)
  if (hit && hit.other === y && hit.mine === mine && hit.theirs === theirs) return hit.d
  const d = compareLexicons(w, x, y)
  row.set(y.id, { mine, theirs, other: y, d })
  return d
}
