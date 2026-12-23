import { OCCUPATIONS } from '../../sim/constants.ts'
import type { World } from '../../sim/types.ts'
import { formatNumber, humanize } from '../ui/kit.tsx'
import type { DeadName } from '../state/dead.ts'
import type { Selection } from '../state/store.ts'

export interface Hit { to: Selection; name: string; about: string; group: string }
interface Entry { key: string; name: string; group: number; weight: number; to: Selection; about: () => string }
const GROUPS = ['Civilizations', 'Settlements', 'People', 'People of the past', 'Land and sea', 'Species', 'Faiths, languages and ideas', 'Diseases and wars'] as const
const PER_GROUP = 7

const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const people = (n: number): string => `${formatNumber(n)} ${n === 1 ? 'person' : 'people'}`

/** Everything with a name in the shown world. Descriptions are written only for the results on screen. */
export function buildIndex(w: World): Entry[] {
  const out: Entry[] = []
  const add = (group: number, to: Selection, name: string, weight: number, about: () => string): void => { if (name) out.push({ key: fold(name), name, group, weight, to, about }) }
  for (const c of w.civs) add(0, { kind: 'civ', id: c.id }, c.name, c.endedTick < 0 ? 1 + c.population : 0, () => (c.endedTick < 0 ? `${humanize(c.kind)}, ${people(c.population)}` : `${humanize(c.kind)}, ended in year ${Math.floor(c.endedTick / 4).toLocaleString('en')}`))
  for (const s of w.settlements) add(1, { kind: 'settlement', id: s.id }, s.name, s.endedTick < 0 ? 1 + s.population : 0, () => (s.endedTick < 0 ? `${humanize(s.kind)}, ${people(s.population)}` : `Former ${s.kind}, left in year ${Math.floor(s.endedTick / 4).toLocaleString('en')}`))
  const p = w.people
  for (let r = 0; r < p.count; r++) {
    if (p.dead[r]) continue
    const row = r
    add(2, { kind: 'person', id: p.id[r]! }, p.fullName(r), p.fame[r]!, () => {
      const job = OCCUPATIONS[p.occupation[row]!] ?? 'none'
      const home = w.settlements.get(p.settlement[row]!)?.name
      return `${job === 'none' ? 'Person' : humanize(job)}, ${Math.floor(p.ageYears(row, w.tick))}${home ? `, ${home}` : ''}`
    })
  }
  for (const f of w.planet.features) add(4, { kind: 'cell', id: f.cell }, f.name, f.size, () => humanize(f.kind))
  for (const v of w.planet.volcanoes) add(4, { kind: 'cell', id: v.cell }, v.name, v.vigor, () => 'Volcano')
  for (const s of w.species) add(5, { kind: 'species', id: s.id }, s.name, s.extinctTick < 0 ? 1 : 0, () => `${humanize(s.guild)}${s.extinctTick < 0 ? '' : ', extinct'}`)
  for (const x of w.religions) add(6, { kind: 'religion', id: x.id }, x.name, x.adherents, () => `Faith, ${people(x.adherents)}`)
  for (const x of w.languages) add(6, { kind: 'language', id: x.id }, x.name, x.speakers, () => `Language, ${people(x.speakers)}`)
  for (const x of w.cultures) add(6, { kind: 'culture', id: x.id }, x.name, x.adherents, () => `Culture, ${people(x.adherents)}`)
  for (const x of w.ideologies) add(6, { kind: 'ideology', id: x.id }, x.name, x.adherents, () => `Ideology, ${people(x.adherents)}`)
  for (const x of w.diseases) add(7, { kind: 'disease', id: x.id }, x.name, x.totalCases, () => (x.extinctTick < 0 ? `Disease, ${formatNumber(x.cases)} ill now` : 'Disease, gone'))
  for (const x of w.wars) add(7, { kind: 'war', id: x.id }, x.name, x.endTick < 0 ? 1 : 0, () => (x.endTick < 0 ? 'War, still fought' : 'War, over'))
  return out
}

/** Everyone who has died, as far as their names have been read. */
export const pastPeople = (w: World, dead: readonly DeadName[]): Entry[] => dead.map((d) => ({
  key: fold(d.name), name: d.name, group: 3, weight: d.fame, to: { kind: 'person', id: d.id },
  about: () => { const home = w.settlements.get(d.settlement)?.name; return `Died in year ${Math.floor(d.died / 4).toLocaleString('en')}, aged ${Math.floor((d.died - d.born) / 4)}${home ? `, ${home}` : ''}` },
}))

/** 0 = no match, 1 = inside a word, 2 = start of a later word, 3 = start of the name, 4 = whole name. */
function score(key: string, q: string): number {
  if (key === q) return 4
  const at = key.indexOf(q)
  if (at < 0) return 0
  if (at === 0) return 3
  return key.includes(` ${q}`) ? 2 : 1
}

/** Best matches, grouped. Without a query: the largest places and the best known people. */
export function search(index: Entry[], query: string): { hits: Hit[]; total: number } {
  const q = fold(query.trim())
  const found: { e: Entry; s: number }[] = []
  for (const e of index) {
    const s = q ? score(e.key, q) : e.group < 3 && e.weight > 0 ? 1 : 0
    if (s) found.push({ e, s })
  }
  found.sort((a, b) => b.s - a.s || b.e.weight - a.e.weight)
  const taken = GROUPS.map(() => [] as Hit[])
  const limit = q ? PER_GROUP : 4
  for (const { e } of found) if (taken[e.group]!.length < limit) taken[e.group]!.push({ to: e.to, name: e.name, about: e.about(), group: GROUPS[e.group]! })
  // The group holding the best match comes first; the rest keep their order. Weights only compare within a group.
  const best = found[0]?.s ?? 0
  const first = q ? found.reduce((g, f) => (f.s === best ? Math.min(g, f.e.group) : g), GROUPS.length - 1) : 0
  const order = GROUPS.map((_, i) => i).sort((a, b) => Number(b === first) - Number(a === first) || a - b)
  return { hits: order.flatMap((g) => taken[g]!), total: q ? found.length : 0 }
}
