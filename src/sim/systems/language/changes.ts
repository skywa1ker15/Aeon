/** Regular sound change: ordered rules that apply to every word of a language at once. */
import type { Language } from '../../types.ts'
import type { Rng } from '../../core/rng.ts'
import { canMeet, isConsonant, isFront, isLiquid, isNasal, isVowel, refreshInventory, segments, syllableCount, tidy } from './phonology.ts'
import { isUnfit } from './taboo.ts'

type Stress = NonNullable<Language['stress']>
interface Rule {
  /** What happened, in words. */
  text: string
  /** Sound -> replacement; '' deletes. Applied where `where` holds, all positions at once. */
  map?: Readonly<Record<string, string>>
  where?: (segs: readonly string[], i: number) => boolean
  /** Whole-word changes that need more than one sound at a time. */
  rewrite?: (segs: string[], stress: Stress) => string[]
  weight?: number
}

const initial = (_: readonly string[], i: number): boolean => i === 0
const final = (s: readonly string[], i: number): boolean => i === s.length - 1
const medial = (s: readonly string[], i: number): boolean => isVowel(s[i - 1]) && isVowel(s[i + 1])
const beforeFront = (s: readonly string[], i: number): boolean => isFront(s[i + 1])
const beforeI = (s: readonly string[], i: number): boolean => s[i + 1] === 'i' || s[i + 1] === 'ī'
/** Index of the stressed vowel. */
function stressed(segs: readonly string[], stress: Stress): number {
  const v = segs.flatMap((s, i) => (isVowel(s) ? [i] : []))
  return stress === 'initial' ? v[0]! : stress === 'final' ? v.at(-1)! : v.at(-2) ?? v[0]!
}

const RULES: readonly Rule[] = [
  { text: 'p, t and k softened to f, th and kh', map: { p: 'f', t: 'th', k: 'kh' }, where: (s, i) => s[i - 1] !== 's' && !isNasal(s[i - 1]) },
  { text: 'p became f', map: { p: 'f' } },
  { text: 'p, t and k became b, d and g between vowels', map: { p: 'b', t: 'd', k: 'g' }, where: medial, weight: 2 },
  { text: 'b, d and g became v, z and gh between vowels', map: { b: 'v', d: 'z', g: 'gh' }, where: medial },
  { text: 'voiced consonants lost their voice at the end of words', map: { b: 'p', d: 't', g: 'k', z: 's', v: 'f', j: 'ch', gh: 'kh' }, where: final },
  { text: 'k and g became ch and j before front vowels', map: { k: 'ch', g: 'j', kh: 'sh', q: 'k' }, where: beforeFront, weight: 2 },
  { text: 't and d became ts and j before i', map: { t: 'ts', d: 'j' }, where: beforeI },
  { text: 's became sh before i', map: { s: 'sh', z: 'zh' }, where: beforeI },
  { text: 's between vowels became r', map: { s: 'r', z: 'r' }, where: medial },
  { text: 's between vowels became z', map: { s: 'z', f: 'v' }, where: medial },
  { text: 's weakened to h at the start of words', map: { s: 'h' }, where: (s, i) => i === 0 && isVowel(s[1]) },
  { text: 'f weakened to h', map: { f: 'h' } },
  { text: 'kh and gh weakened to h', map: { kh: 'h', gh: 'h' } },
  { text: 'h was no longer pronounced', map: { h: '' }, weight: 1.5 },
  { text: 'the catch in the throat was lost', map: { "'": '' } },
  { text: 'l and r merged as r', map: { l: 'r' }, weight: 0.6 },
  { text: 'l and r merged as l', map: { r: 'l' }, weight: 0.6 },
  { text: 'l became w at the end of syllables', map: { l: 'u' }, where: (s, i) => (s[i - 1] === 'a' || s[i - 1] === 'o') && !isVowel(s[i + 1]) },
  { text: 'w hardened to v', map: { w: 'v' }, weight: 1.4 },
  { text: 'y hardened to j at the start of words', map: { y: 'j' }, where: initial },
  { text: 'ch became sh', map: { ch: 'sh', j: 'zh' } },
  { text: 'ts became s', map: { ts: 's' } },
  { text: 'sh became s', map: { sh: 's', zh: 'z' } },
  { text: 'th became t', map: { th: 't' } },
  { text: 'q became k', map: { q: 'k' } },
  { text: 'ng became n', map: { ng: 'n', ny: 'n' } },
  { text: 'n became ng at the end of words', map: { n: 'ng', m: 'ng' }, where: final },
  { text: 'm became n at the end of words', map: { m: 'n' }, where: final },
  { text: 'stops after nasals became voiced', map: { p: 'b', t: 'd', k: 'g' }, where: (s, i) => isNasal(s[i - 1]) },
  { text: 'consonants at the end of words fell silent', rewrite: (s) => (isConsonant(s.at(-1)) && !isNasal(s.at(-1)) ? s.slice(0, -1) : s) },
  { text: 'e and o closed to i and u', map: { e: 'i', o: 'u', ē: 'ī', ō: 'ū' }, weight: 0.6 },
  { text: 'e and o closed to i and u at the end of words', map: { e: 'i', o: 'u' }, where: final },
  { text: 'i and u opened to e and o at the end of words', map: { i: 'e', u: 'o' }, where: final },
  { text: 'a became o before nasals', map: { a: 'o' }, where: (s, i) => isNasal(s[i + 1]) },
  { text: 'a became e before a syllable with i', map: { a: 'e' }, where: (s, i) => !isVowel(s[i + 1]) && (s[i + 2] === 'i' || (isLiquid(s[i + 2]) && s[i + 3] === 'i')) },
  { text: 'ai and au became e and o', map: { ai: 'e', au: 'o', ei: 'i', oi: 'u' }, weight: 1.4 },
  { text: 'ö and ü became e and i', map: { ö: 'e', ü: 'i' } },
  { text: 'long vowels lost their length', map: { ā: 'a', ē: 'e', ī: 'i', ō: 'o', ū: 'u' } },
  { text: 'stressed i and u broke into ai and au', rewrite: (s, stress) => { const k = stressed(s, stress); return s.map((x, i) => (i === k && !isVowel(s[i + 1]) && !isVowel(s[i - 1]) ? (x === 'i' ? 'ai' : x === 'u' ? 'au' : x) : x)) } },
  { text: 'stressed vowels in open syllables lengthened', rewrite: (s, stress) => { const k = stressed(s, stress); return s.map((x, i) => (i === k && isConsonant(s[i + 1]) && isVowel(s[i + 2]) ? ({ a: 'ā', o: 'ō', e: 'ē' }[x] ?? x) : x)) }, weight: 0.6 },
  { text: 'unstressed final vowels were dropped', rewrite: (s, stress) => (stress !== 'final' && isVowel(s.at(-1)) && isConsonant(s.at(-2)) && isVowel(s.at(-3)) ? s.slice(0, -1) : s), weight: 1.5 },
  { text: 'unstressed vowels between single consonants dropped out', rewrite: (s, stress) => {
    const k = stressed(s, stress)
    const at = s.findIndex((x, i) => i !== k && i > 1 && isVowel(x) && isConsonant(s[i - 1]) && isVowel(s[i - 2]) && isConsonant(s[i + 1]) && isVowel(s[i + 2]) && canMeet(s[i - 1], s[i + 1]))
    return at < 0 ? s : [...s.slice(0, at), ...s.slice(at + 1)]
  } },
  { text: 'a vowel grew before s and another consonant', rewrite: (s) => (s[0] === 's' && isConsonant(s[1]) ? ['e', ...s] : s) },
]

function applyTo(word: string, rule: Rule, stress: Stress): string {
  const segs = segments(word)
  const next = rule.rewrite ? rule.rewrite(segs, stress) : segs.map((s, i) => (Object.hasOwn(rule.map!, s) && (!rule.where || rule.where(segs, i)) ? rule.map![s]! : s))
  const out = tidy(next).join('')
  // A word never wears away to nothing, nor into something nobody would say aloud.
  return segments(out).length < 2 || syllableCount(out) === 0 || isUnfit(out) ? word : out
}

/** Applies one rule to the whole lexicon if it would matter and leaves a workable sound system. Returns the note recorded. */
function tryRule(l: Language, rule: Rule): string | null {
  const stress = l.stress ?? 'penultimate'
  const before = Object.entries(l.lexicon)
  const after = before.map(([c, word]) => [c, applyTo(word, rule, stress)] as const)
  const changed = after.flatMap(([, word], i) => (word === before[i]![1] ? [] : [i]))
  if (changed.length < Math.max(3, before.length * 0.04)) return null
  const words = after.map(([, word]) => word)
  if (new Set(before.map(([, word]) => word)).size - new Set(words).size > before.length * 0.06) return null
  const sounds = new Set(words.flatMap(segments))
  const cons = [...sounds].filter(isConsonant).length
  if (cons < Math.min(7, l.consonants.length) || sounds.size - cons < Math.min(3, l.vowels.length)) return null
  l.lexicon = Object.fromEntries(after)
  l.revision = (l.revision ?? 0) + 1
  refreshInventory(l)
  const [concept, old] = before[changed[0]!]!
  const note = `${rule.text} (${concept.replaceAll('_', ' ')}: ${old} > ${l.lexicon[concept]})`
  l.changes.push(note)
  return note
}
/** One regular sound change, chosen among those that would affect this language. Returns the note, or null if none fits. */
export function shiftSounds(l: Language, rng: Rng): string | null {
  const left = RULES.filter((r) => !l.changes.some((c) => c.startsWith(r.text)))
  while (left.length) {
    const at = rng.weighted(left.map((r) => r.weight ?? 1))
    const note = tryRule(l, left[at]!)
    if (note) return note
    left.splice(at, 1)
  }
  return null
}
