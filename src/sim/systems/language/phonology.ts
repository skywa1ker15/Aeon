/** Sounds: segments with rough articulatory features, inventories, syllables and word building.
 * Words are stored romanised; `segments` splits them back into sounds. */
import type { Language } from '../../types.ts'
import type { Rng } from '../../core/rng.ts'

/** place 0 lips .. 5 throat, manner 0 stop, 1 affricate, 2 fricative, 3.5 nasal, 5 liquid, 6 glide, voice */
const CONSONANTS: Readonly<Record<string, readonly [number, number, number]>> = {
  p: [0, 0, 0], b: [0, 0, 1], t: [1, 0, 0], d: [1, 0, 1], k: [3, 0, 0], g: [3, 0, 1], q: [4, 0, 0], "'": [5, 0, 0],
  ts: [1, 1, 0], ch: [2, 1, 0], j: [2, 1, 1], f: [0, 2, 0], v: [0, 2, 1], th: [0.7, 2, 0], s: [1, 2, 0], z: [1, 2, 1], sh: [2, 2, 0], zh: [2, 2, 1],
  kh: [3, 2, 0], gh: [3, 2, 1], h: [5, 2, 0], m: [0, 3.5, 1], n: [1, 3.5, 1], ny: [2, 3.5, 1], ng: [3, 3.5, 1],
  l: [1, 5, 1], r: [1.5, 5.3, 1], w: [0, 6, 1], y: [2, 6, 1],
}
/** openness 0 close .. 2 open, backness 0..2, length */
const VOWELS: Readonly<Record<string, readonly [number, number, number]>> = {
  i: [0, 0, 0], ü: [0, 0.6, 0], u: [0, 2, 0], e: [1, 0, 0], ö: [1, 0.6, 0], ë: [1, 1, 0], o: [1, 2, 0], a: [2, 1, 0],
  ī: [0, 0, 1], ū: [0, 2, 1], ē: [1, 0, 1], ō: [1, 2, 1], ā: [2, 1, 1], ai: [1.5, 0.6, 1], au: [1.5, 1.4, 1], ei: [0.7, 0, 1], oi: [0.8, 1.4, 1],
}
const SEGMENT = /ts|ch|th|sh|zh|kh|gh|ng|ny|ai|au|ei|oi|./gu

export const segments = (word: string): string[] => word.match(SEGMENT) ?? []
export const isVowel = (s: string | undefined): boolean => s !== undefined && Object.hasOwn(VOWELS, s)
export const isConsonant = (s: string | undefined): boolean => s !== undefined && Object.hasOwn(CONSONANTS, s)
export const isFront = (s: string | undefined): boolean => isVowel(s) && VOWELS[s!]![1] < 0.7
export const isNasal = (s: string | undefined): boolean => isConsonant(s) && CONSONANTS[s!]![1] === 3.5
/** l, r, w, y: sounds that can follow another consonant in one syllable. */
export const isLiquid = (s: string | undefined): boolean => isConsonant(s) && CONSONANTS[s!]![1] >= 5
const isObstruent = (s: string | undefined): boolean => isConsonant(s) && CONSONANTS[s!]![1] < 3
const setOf = (xs: string): ReadonlySet<string> => new Set(xs.split(' '))
/** Sounds that end a syllable without effort. Voiced stops, h, w, y and the glottal stop need a vowel after them. */
const CLOSING = setOf('m n ng l r s sh t k p f kh th')
/** The easiest of them, which most languages prefer. */
const MELLOW = setOf('m n ng l r s')
export const canClose = (s: string | undefined): boolean => s !== undefined && CLOSING.has(s)
/** Pairs that open a syllable. */
const OPENING = setOf('pr br tr dr kr gr fr thr khr pl bl kl gl fl sl kw gw sw sp st sk')
/** What may follow a consonant that closes a syllable inside a word, besides the pairs above. Nasals and liquids take any obstruent. */
const AFTER: Readonly<Record<string, ReadonlySet<string>>> = {
  m: setOf('n'), n: setOf('m'), r: setOf('m n'), l: setOf('m n'), s: setOf('m n p t k'), sh: setOf('m n t k'), p: setOf('t s n'), t: setOf('m n'), k: setOf('t s m n'), g: setOf('m n'), f: setOf('t'), kh: setOf('t m n'),
}
/** Two sounds that would be read as one digraph when written together. */
const fuses = (a: string, b: string): boolean => segments(a + b).length < 2
/** Consonants that can stand side by side between vowels. */
const meets = (a: string, b: string): boolean =>
  !fuses(a, b) && (OPENING.has(a + b) || AFTER[a]?.has(b) === true || ((isNasal(a) || a === 'r' || a === 'l') && isObstruent(b) && b !== 'h' && b !== "'"))
/** A nasal takes the place of the obstruent after it: mt > nt, nb > mb. */
function levelled(nasal: string, next: string): string {
  if (!isNasal(nasal) || !isObstruent(next)) return nasal
  const place = CONSONANTS[next]![0]
  return place === 0 ? 'm' : nasal === 'ng' && place >= 3 ? 'ng' : 'n'
}
/** Whether dropping the vowel between two consonants leaves something people can say. */
export const canMeet = (a: string | undefined, b: string | undefined): boolean => isConsonant(a) && isConsonant(b) && meets(levelled(a!, b!), b!)

/** 0 same sound .. 1 nothing in common. */
export function soundDistance(a: string, b: string): number {
  if (a === b) return 0
  const table = isVowel(a) && isVowel(b) ? VOWELS : isConsonant(a) && isConsonant(b) ? CONSONANTS : null
  if (!table) return 1
  const x = table[a]!, y = table[b]!
  return Math.min(1, 0.05 + 0.16 * Math.abs(x[0] - y[0]) + 0.16 * Math.abs(x[1] - y[1]) + 0.14 * Math.abs(x[2] - y[2]))
}
/** Edit distance over sounds, 0 identical .. 1 nothing shared. */
export function wordDistance(a: string, b: string): number {
  if (a === b) return 0
  const x = segments(a), y = segments(b)
  let row = y.map((_, j) => (j + 1) * 0.7)
  row.unshift(0)
  for (let i = 1; i <= x.length; i++) {
    const next = [i * 0.7]
    for (let j = 1; j <= y.length; j++) next.push(Math.min(row[j]! + 0.7, next[j - 1]! + 0.7, row[j - 1]! + soundDistance(x[i - 1]!, y[j - 1]!)))
    row = next
  }
  return row[y.length]! / Math.max(1, x.length, y.length)
}

/** Repairs what sound change or compounding leaves behind: doubled sounds, vowel pile-ups, unpronounceable clusters. */
export function tidy(input: string[]): string[] {
  const out: string[] = []
  for (const s of input) {
    if (s === '') continue
    const a = out[out.length - 1], b = out[out.length - 2]
    if (a === s) continue
    if (isVowel(s) && isVowel(a) && isVowel(b)) out.pop()
    if (isConsonant(s) && isConsonant(a) && isConsonant(b)) {
      if (isLiquid(s) && isObstruent(a)) out.splice(-2, 1)
      else out.pop()
      if (out[out.length - 1] === s) continue
    }
    out.push(s)
  }
  for (let i = 1; i < out.length - 1; i++) {
    if (!isConsonant(out[i]) || !isConsonant(out[i + 1])) continue
    out[i] = levelled(out[i]!, out[i + 1]!)
    // The weaker sound of an awkward pair, the one that closes the syllable, is lost.
    if (i + 2 < out.length && isVowel(out[i - 1]) && !meets(out[i]!, out[i + 1]!)) out.splice(i, 1)
  }
  if (isConsonant(out[0]) && isConsonant(out[1]) && !OPENING.has(out[0]! + out[1]!)) out.shift()
  if (out.at(-1) === "'") out.pop()
  if (isConsonant(out.at(-1)) && isConsonant(out.at(-2)) && !(MELLOW.has(out.at(-2)!) && FINAL.has(out.at(-1)!) && !fuses(out.at(-2)!, out.at(-1)!))) out.pop()
  // kwu and swo collapse into ku and so.
  for (let i = out.length - 2; i > 0; i--) if (out[i] === 'w' && isConsonant(out[i - 1]) && isVowel(out[i + 1]) && VOWELS[out[i + 1]!]![1] > 1) out.splice(i, 1)
  return out
}
/** Sounds that can end a word after another consonant. */
const FINAL = setOf('t k p s d')

/** Splits into syllables: one consonant opens the next syllable, two are shared unless the second is a liquid. */
export function syllabify(segs: string[]): string[][] {
  const nuclei = segs.flatMap((s, i) => (isVowel(s) ? [i] : []))
  if (nuclei.length < 2) return [segs]
  const out: string[][] = []
  let start = 0
  for (let k = 1; k < nuclei.length; k++) {
    const between = nuclei[k]! - nuclei[k - 1]! - 1
    const cut = nuclei[k]! - (between === 0 ? 0 : between >= 2 && isLiquid(segs[nuclei[k]! - 1]) && isObstruent(segs[nuclei[k]! - 2]) ? 2 : 1)
    out.push(segs.slice(start, cut))
    start = cut
  }
  out.push(segs.slice(start))
  return out
}
/** Shape code: C consonant, L liquid after a consonant, V vowel, N closing nasal. */
function shapeOf(syllable: string[]): string {
  const v = syllable.findIndex(isVowel)
  if (v < 0) return ''
  const tail = syllable.slice(v + 1).filter(isConsonant)
  return (v === 0 ? '' : v === 1 ? 'C' : 'CL') + 'V' + (tail.length === 0 ? '' : tail.every(isNasal) ? 'N' : 'C')
}

const byCount = (n: Map<string, number>): string[] => [...n.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([s]) => s)
/** Rebuilds sounds and syllable shapes from the words actually in use, most frequent first. */
export function refreshInventory(l: Language): void {
  const cons = new Map<string, number>(), vows = new Map<string, number>(), shapes = new Map<string, number>()
  let total = 0
  for (const word of Object.values(l.lexicon)) {
    const segs = segments(word)
    for (const s of segs) {
      if (isVowel(s)) vows.set(s, (vows.get(s) ?? 0) + 1)
      else if (isConsonant(s)) cons.set(s, (cons.get(s) ?? 0) + 1)
    }
    for (const syl of syllabify(segs)) {
      const shape = shapeOf(syl)
      if (shape) { shapes.set(shape, (shapes.get(shape) ?? 0) + 1); total++ }
    }
  }
  if (cons.size < 3 || vows.size < 2) return
  l.consonants = byCount(cons)
  l.vowels = byCount(vows)
  const common = byCount(shapes).filter((s) => shapes.get(s)! >= total * 0.04)
  l.syllables = common.includes('CV') ? common : [...common, 'CV']
}

/** Sounds that many languages do without, and use sparingly when they have them. */
const MARKED = setOf("q ' ts th z zh kh gh ny ng v j ë ö ü")
/** Fixed implications seen in real sound systems: t, k, n, m nearly always; voiced series only beside voiceless ones. */
export function rollInventory(rng: Rng): Pick<Language, 'consonants' | 'vowels' | 'syllables'> {
  const c = ['t', 'k', 'n', 'm']
  const add = (p: number, ...xs: string[]): boolean => { const yes = rng.chance(p); if (yes) c.push(...xs); return yes }
  const lean = rng.chance(0.2)
  add(0.92, 'p')
  const voiced = !lean && add(0.62, 'b', 'd')
  if (voiced) add(0.8, 'g')
  add(0.93, 's')
  add(0.62, 'h')
  add(lean ? 0.35 : 0.13, "'")
  add(lean ? 0.2 : 0.42, 'f')
  add(0.28, 'v')
  if (!lean) {
    if (voiced && c.includes('s')) add(0.4, 'z')
    const sh = c.includes('s') && add(0.42, 'sh')
    if (add(0.45, 'ch') && voiced) add(0.5, 'j')
    add(sh ? 0.1 : 0.2, 'ts')
    if (add(0.24, 'kh') && voiced) add(0.3, 'gh')
    if (c.includes('s')) add(0.12, 'th')
    add(0.1, 'q')
    add(0.2, 'ny')
  }
  add(0.26, 'ng')
  c.push(...rng.pick([['l', 'r'], ['l', 'r'], ['r', 'l'], ['r'], ['l']]))
  add(0.58, 'w')
  add(0.74, 'y')

  const v = [...rng.pick([['a', 'i', 'u'], ['a', 'i', 'e', 'o'], ['a', 'e', 'i', 'o', 'u'], ['a', 'e', 'i', 'o', 'u'], ['a', 'e', 'i', 'o', 'u'], ['a', 'e', 'i', 'u', 'o', 'ë'], ['a', 'e', 'i', 'o', 'u', 'ö', 'ü']])]
  const x = rng.next()
  const extra = x < 0.2 ? ['ai', 'au'] : x < 0.3 ? ['ei', 'oi'] : x < 0.45 ? ['ā', v.includes('o') ? 'ō' : 'ū'] : []

  // The four anchors stay common; everything else finds its own rank, sounds that are rare in the world behind the others.
  const anchors = rng.shuffle(c.splice(0, 4)), shuffled = rng.shuffle(c)
  const rest = [...shuffled.filter((s) => !MARKED.has(s)), ...shuffled.filter((s) => MARKED.has(s))]
  const consonants = [...anchors.slice(0, 2), ...rest.slice(0, 3), ...anchors.slice(2), ...rest.slice(3)]
  const syllables = [...rng.pick([['CV'], ['CV', 'V'], ['CV', 'CVN'], ['CV', 'CVN', 'V'], ['CV', 'CVC'], ['CV', 'CVC', 'V'], ['CV', 'CVC', 'CLV'], ['CVC', 'CV', 'CLV', 'VC']])]
  const others = rng.shuffle(v.slice(1))
  return { consonants, vowels: [v[0]!, ...others.filter((s) => !MARKED.has(s)), ...others.filter((s) => MARKED.has(s)), ...extra], syllables }
}

/** Earlier sounds in the list are more frequent. */
function pickRanked(rng: Rng, xs: readonly string[], fits: (s: string) => boolean = () => true): string {
  let sum = 0
  for (let i = 0; i < xs.length; i++) if (fits(xs[i]!)) sum += 1 / (i + 2.5)
  if (sum === 0) return ''
  let r = rng.next() * sum
  for (let i = 0; i < xs.length; i++) if (fits(xs[i]!) && (r -= 1 / (i + 2.5)) < 0) return xs[i]!
  return xs.findLast(fits) ?? ''
}
/** Chance that a syllable avoids the opening consonant and the vowel of the one before: words rarely stutter. */
const NEW_ONSET = 0.88, NEW_VOWEL = 0.35
/** A new word shape obeying the language's syllables. */
export function buildWord(l: Pick<Language, 'consonants' | 'vowels' | 'syllables'>, rng: Rng, syllables: number): string {
  const out: string[] = []
  let onset = '', vowel = ''
  for (let k = 0; k < syllables; k++) {
    const before = out[out.length - 1]
    const closed = isConsonant(before)
    const shape = pickRanked(rng, l.syllables, (s) => (k === 0 || s[0] === 'C') && !(closed && s[1] === 'L')) || 'CV'
    for (let i = 0; i < shape.length; i++) {
      const prev = out[out.length - 1]
      const free = (s: string): boolean => s !== prev && (prev === undefined || isVowel(prev) || meets(levelled(prev, s), s))
      if (shape[i] === 'V') {
        const other = rng.chance(NEW_VOWEL) ? vowel : ''
        vowel = pickRanked(rng, l.vowels, (s) => (i > 0 || k === 0 || s !== prev) && s !== other)
        out.push(vowel)
      } else if (shape[i] === 'L') {
        const glide = pickRanked(rng, l.consonants, (s) => prev !== undefined && isLiquid(s) && OPENING.has(prev + s))
        if (glide) out.push(glide)
      } else if (shape[i] === 'N') out.push(pickRanked(rng, l.consonants, isNasal))
      else if (i === 0) {
        const other = rng.chance(NEW_ONSET) ? onset : ''
        onset = pickRanked(rng, l.consonants, (s) => free(s) && s !== other) || pickRanked(rng, l.consonants, free) || l.consonants[0]!
        out.push(onset)
      } else {
        const mellow = rng.chance(0.6)
        out.push(pickRanked(rng, l.consonants, (s) => canClose(s) && (!mellow || MELLOW.has(s)) && free(s)))
      }
    }
  }
  return tidy(out).join('')
}

/** Reshapes a foreign word with the nearest native sounds. */
export function adaptLoan(l: Language, word: string): string {
  const open = !l.syllables.some((s) => s.endsWith('C'))
  const nearest = (s: string, xs: readonly string[]): string => xs.reduce((best, x) => (soundDistance(s, x) < soundDistance(s, best) ? x : best), xs[0]!)
  const segs = segments(word).map((s) => (isVowel(s) ? nearest(s, l.vowels) : nearest(s, l.consonants)))
  // Languages with open syllables break up clusters and add a final vowel.
  const out: string[] = []
  segs.forEach((s, i) => {
    out.push(s)
    if (open && isConsonant(s) && !isVowel(segs[i + 1]) && !(isNasal(s) && l.syllables.includes('CVN'))) out.push(segs.slice(0, i).findLast(isVowel) ?? l.vowels[0]!)
  })
  return tidy(out).join('')
}
/** The first `max` syllables, dropping the tail as worn-down names do. */
export function clip(word: string, max: number): string {
  const syl = syllabify(segments(word))
  if (syl.length <= max) return word
  const kept = syl.slice(0, max).flat()
  return tidy(kept).join('')
}
/** The stub a word becomes at the edge of a name, as in "-ton" or "Inver-": one syllable, closed by the next sound where the language allows it. */
export function stub(l: Pick<Language, 'syllables'>, word: string): string {
  const segs = segments(word), first = syllabify(segs)[0]!
  const next = segs[first.length]
  return tidy(isVowel(first.at(-1)) && canClose(next) && l.syllables.some((s) => s.endsWith('C') || (s.endsWith('N') && isNasal(next))) ? [...first, next!] : first).join('')
}
/** True when a syllable is said twice in a row. */
export function stutters(word: string): boolean {
  const syl = syllabify(segments(word.toLowerCase())).map((s) => s.slice(0, s.findIndex(isVowel) + 1).join(''))
  return syl.some((s, i) => i > 0 && s === syl[i - 1])
}
/** Joins two roots; a vowel is dropped at the seam when two meet, or added when consonants would pile up. */
export function joinRoots(l: Pick<Language, 'vowels' | 'syllables'>, a: string, b: string): string {
  const x = segments(a), y = segments(b)
  const end = x[x.length - 1], start = y[0]
  if (end === undefined || start === undefined) return a + b
  if (isVowel(end) && isVowel(start)) { if (x.length > 2) x.pop(); else y.shift() }
  else if (isConsonant(end) && isConsonant(start) && end !== start && (fuses(end, start) || isConsonant(y[1]) || !l.syllables.some((s) => s.endsWith('C') || (s.endsWith('N') && isNasal(end))))) x.push(l.vowels[0]!)
  return tidy([...x, ...y]).join('')
}
export const syllableCount = (word: string): number => segments(word).filter(isVowel).length
export const capitalise = (word: string): string => {
  const at = word.startsWith("'") ? 1 : 0
  return word.slice(at, at + 1).toUpperCase() + word.slice(at + 1)
}
