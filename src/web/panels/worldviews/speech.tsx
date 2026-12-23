/** Language pieces: sound charts, written samples and word comparison with related languages. */
import { useDeferredValue, useMemo, useState } from 'react'
import type { Language, World } from '../../../sim/types.ts'
import { Button, Empty, EntityLink, Field, Note } from '../../ui/kit.tsx'
import { Written, createHand, scriptOrigin, spell } from './glyphs.tsx'
import { inYear, plural } from './shared.tsx'

// ───────── sounds
const PLACES = ['Lips', 'Tongue tip', 'Palate', 'Back'] as const
/** Rows of the consonant chart: the engine's sounds at each place of the mouth. */
const MANNERS: [name: string, cols: string[]][] = [
  ['Stopped', ['p b', 't d ts', 'ch j', "k g q '"]], ['Hissing', ['f v', 'th s z', 'sh zh', 'kh gh h']], ['Nasal', ['m', 'n', 'ny', 'ng']], ['Flowing', ['w', 'l r', 'y', '']],
]
const SPOT = new Map(MANNERS.flatMap(([, cols], row) => cols.flatMap((list, col) => list.split(' ').map((u) => [u, [row, col]] as const))))
/** Tongue position: x 0 front .. 1 back, y 0 high .. 1 low. */
const VOWELS: Record<string, [number, number]> = { i: [0, 0], ü: [0.3, 0], u: [1, 0], e: [0, 0.5], ö: [0.3, 0.5], ë: [0.6, 0.5], o: [1, 0.5], a: [0.5, 1], ī: [0, 0], ū: [1, 0], ē: [0, 0.5], ō: [1, 0.5], ā: [0.5, 1] }

export function Sounds({ l }: { l: Language }) {
  const chart = useMemo(() => {
    const cells = MANNERS.map(() => PLACES.map(() => [] as string[])), other: string[] = []
    for (const c of l.consonants) { const at = SPOT.get(c.toLowerCase()); if (at) cells[at[0]]![at[1]]!.push(c); else other.push(c) }
    const spots = new Map<string, string[]>(), glides: string[] = []
    for (const v of l.vowels) {
      const at = VOWELS[v]
      if (at) spots.set(at.join(), [...(spots.get(at.join()) ?? []), v]); else glides.push(v)
    }
    return { cells, other, spots: [...spots], glides }
  }, [l])
  if (l.consonants.length + l.vowels.length === 0) return <Empty>No sounds are recorded for this language.</Empty>
  return (
    <>
      <table className="wv-sounds">
        <caption>{plural(l.consonants.length, 'consonant')}, by where in the mouth they are made</caption>
        <thead><tr><td />{PLACES.map((p) => <th key={p} scope="col">{p}</th>)}</tr></thead>
        <tbody>{MANNERS.map(([name], i) => chart.cells[i]!.some((c) => c.length > 0) && (
          <tr key={name}><th scope="row">{name}</th>{chart.cells[i]!.map((c, k) => <td key={k}>{c.join('  ')}</td>)}</tr>
        ))}</tbody>
      </table>
      {chart.other.length > 0 && <Note>Others: {chart.other.join(', ')}.</Note>}
      <figure className="wv-vowels">
        <svg viewBox="0 0 200 104" role="img" aria-label={`Vowels: ${l.vowels.join(', ')}`}>
          <path d="M14 14H186V92H92Z" />
          {chart.spots.map(([key, vs]) => {
            const [x, y] = key.split(',').map(Number) as [number, number]
            return <text key={key} x={14 + 78 * y + x * (172 - 78 * y)} y={14 + y * 78 + 5}>{vs.join(' ')}</text>
          })}
        </svg>
        <figcaption>{plural(l.vowels.length, 'vowel')}, by tongue position: front to back, high to low.{chart.glides.length > 0 && ` Double vowels: ${chart.glides.join(', ')}.`}</figcaption>
      </figure>
    </>
  )
}
/** "CV, CVC" in words. */
export function syllableWords(shapes: string[]): string {
  if (shapes.length === 0) return ''
  const open = shapes.every((s) => s.toUpperCase().endsWith('V')), heavy = shapes.some((s) => /CC/i.test(s))
  return `Syllables take the shapes ${shapes.join(', ')}, where C is a consonant${/N/.test(shapes.join('')) ? ', N a nasal such as n or m,' : ''} and V a vowel. ${open ? 'Every syllable ends in a vowel.' : heavy ? 'Consonants may stand in clusters.' : 'A syllable may close with one consonant.'}`
}

// ───────── writing
const KINDS = { logographic: 'One sign stands for a whole word.', syllabary: 'One sign stands for a syllable.', alphabet: 'One sign stands for one sound.', abjad: 'Only consonants are written, apart from an opening vowel.' }
const SAMPLE = ['sun', 'water', 'fire', 'mother', 'river', 'stone', 'people', 'star', 'bread', 'house', 'sea', 'god', 'tree', 'child', 'moon', 'hand']
export function Script({ w, l }: { w: World; l: Language }) {
  const script = l.script
  const origin = script ? scriptOrigin(w, l) : l
  const hand = useMemo(() => (script ? createHand(script.kind, origin.id) : null), [script?.kind, origin.id])
  const words = useMemo(() => {
    const picked = SAMPLE.filter((c) => l.lexicon[c]), rest = Object.keys(l.lexicon).filter((c) => !picked.includes(c))
    return [...picked, ...rest].slice(0, 6).map((concept) => ({ concept, word: l.lexicon[concept]!, units: spell(l, l.lexicon[concept]!, concept) }))
  }, [l])
  const title = useMemo(() => spell(l, l.name, l.name), [l])
  if (!script || !hand) return <Empty>{l.name} has never been written down.</Empty>
  return (
    <>
      <p className="wv-prose">{script.name && script.name !== l.name ? `Written in the ${script.name} script` : 'Written'} since {inYear(script.sinceTick)}. {KINDS[script.kind]}{origin.id !== l.id && <> The script came down from <EntityLink to={{ kind: 'language', id: origin.id }}>{origin.name}</EntityLink>.</>}</p>
      <figure className="wv-script">
        <Written hand={hand} units={title} height={64} />
        <figcaption>{l.name}</figcaption>
      </figure>
      {words.length > 0 && <ul className="wv-signs">{words.map((x) => <li key={x.concept}><Written hand={hand} units={x.units} height={34} /><span>{x.word}<em>{x.concept.replaceAll('_', ' ')}</em></span></li>)}</ul>}
      <Note>The simulation records who writes and with what kind of script. It keeps no letter shapes, so these are drawn from the language’s number in the record and never change.</Note>
    </>
  )
}

// ───────── words
export function Lexicon({ w, l }: { w: World; l: Language }) {
  const relatives = useMemo(() => {
    const has = (x: Language): boolean => x.id !== l.id && Object.keys(x.lexicon).length > 0
    const rank = (x: Language): number => (x.id === l.parentId ? 0 : x.parentId === l.parentId && x.parentId > 0 ? 1 : x.parentId === l.id ? 2 : x.familyId === l.familyId ? 3 : 4)
    return w.languages.filter(has).map((x) => ({ x, r: rank(x) })).sort((a, b) => a.r - b.r || b.x.speakers - a.x.speakers).slice(0, 40)
  }, [w, l])
  const [other, setOther] = useState(relatives[0]?.x.id ?? 0)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(12)
  const q = useDeferredValue(query.trim().toLowerCase())
  const words = Object.entries(l.lexicon)
  const o = w.languages.get(other)
  if (words.length === 0) return <Empty>No words of {l.name} are recorded yet. Words are coined when people first need them.</Empty>
  const shared = o ? words.filter(([c]) => o.lexicon[c]) : []
  const same = o ? shared.filter(([c, v]) => o.lexicon[c] === v).length : 0
  // With a comparison open, words both languages have come first.
  const rows = words.filter(([c, v]) => q === '' || c.replaceAll('_', ' ').includes(q) || v.toLowerCase().includes(q)).sort(([a], [b]) => Number(!!o?.lexicon[b]) - Number(!!o?.lexicon[a]))
  const loans = Object.entries(l.loans ?? {}).filter(([c]) => l.lexicon[c]), lenders = new Map<number, number>()
  for (const [, from] of loans) lenders.set(from, (lenders.get(from) ?? 0) + 1)
  const chief = [...lenders].sort((a, b) => b[1] - a[1])[0], lender = chief && w.languages.get(chief[0])
  const tie = ['its parent', 'a sister language', 'a daughter language', 'the same family', 'unrelated']
  return (
    <>
      {lender && <p className="wv-prose">{plural(loans.length, 'word')} of the {words.length} recorded {loans.length === 1 ? 'was' : 'were'} borrowed{lenders.size === 1 ? ' ' : ', '}{lenders.size === 1 ? '' : 'most often '}from <EntityLink to={{ kind: 'language', id: lender.id }}>{lender.name}</EntityLink>.</p>}
      <div className="wv-lex-tools">
        <Field label="Find a word"><input type="search" value={query} onChange={(e) => setQuery(e.target.value)} /></Field>
        {relatives.length > 0 && <Field label="Compare with"><select value={other} onChange={(e) => setOther(Number(e.target.value))}>
          {relatives.map(({ x, r }) => <option key={x.id} value={x.id}>{x.name}, {tie[r]}</option>)}
        </select></Field>}
      </div>
      {o && shared.length > 0 && <p className="wv-prose">{same === shared.length ? `All ${shared.length} words recorded in both languages are the same.` : `${same} of the ${shared.length} words recorded in both languages are the same.`}</p>}
      {rows.length === 0 ? <Empty>No recorded word matches “{query}”.</Empty> : (
        <table className="wv-lex">
          <thead><tr><th scope="col">Meaning</th><th scope="col">{l.name}</th>{o && <th scope="col">{o.name}</th>}</tr></thead>
          <tbody>{rows.slice(0, limit).map(([c, v]) => <tr key={c}><th scope="row">{c.replaceAll('_', ' ')}</th><td>{v}</td>{o && <td data-same={o.lexicon[c] === v || undefined}>{o.lexicon[c] ?? <span className="wv-none">not recorded</span>}</td>}</tr>)}</tbody>
        </table>
      )}
      {rows.length > limit && <Button tone="quiet" className="wv-more" onClick={() => setLimit(limit + 60)}>{rows.length - limit <= 60 ? `Show all ${rows.length} words` : 'Show 60 more words'}</Button>}
    </>
  )
}
/** The engine stores an affix ("ka-" or "-ka"), "unmarked", or a phrase. */
function pluralWords(p: string): string {
  if (!p) return ''
  if (p === 'unmarked') return 'One and many look the same.'
  if (/^-/.test(p) || /-$/.test(p)) return `More than one is marked with ${p} ${p.startsWith('-') ? 'after' : 'before'} the noun.`
  return p.includes(' ') ? `For more than one, ${p}.` : `More than one is marked with ${p}.`
}
export function grammarWords(l: Language): string[] {
  const g = l.grammar, part: Record<string, string> = { S: 'the subject', O: 'the object', V: 'the verb' }
  const order = /^[SOV]{3}$/.test(g.order) ? [...g.order].map((c) => part[c]!) : null
  return [
    order ? `A sentence puts ${order[0]} first, then ${order[1]}, then ${order[2]}.` : g.order ? `Word order: ${g.order}.` : '',
    `Adjectives come ${g.adjective} the noun.`,
    g.cases > 1 ? `Nouns change their ending for ${g.cases} roles in the sentence.` : 'Nouns keep one form whatever their role in the sentence.',
    pluralWords(g.plural),
    g.tones > 1 ? `Pitch changes meaning: there are ${g.tones} tones.` : 'Pitch does not change the meaning of a word.',
    l.stress ? `The ${{ initial: 'first', penultimate: 'last but one', final: 'last' }[l.stress]} syllable is stressed.` : '',
    g.politeness ? 'There are separate forms for speaking politely.' : 'There are no separate polite forms.',
  ].filter(Boolean)
}
