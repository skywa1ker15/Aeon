import { useLayoutEffect, useMemo, useRef } from 'react'
import type { ReactNode } from 'react'
import { FLAG, OCCUPATIONS } from '../../sim/constants.ts'
import type { World } from '../../sim/types.ts'
import { useDead } from '../state/dead.ts'
import type { DeadName } from '../state/dead.ts'
import { actions, useStore } from '../state/store.ts'
import type { Selection } from '../state/store.ts'
import { Button, cssColor, Empty, Field, formatNumber, formatPercent, humanize, Tabs } from '../ui/kit.tsx'
import { byDescent, Index, Lifespan, sorted } from './directoryIndex.tsx'
import type { Column, Descent, Sort } from './directoryIndex.tsx'
import { scrolled, setDirectory, START, useDirectory } from './directoryFilters.ts'
import type { Filters, State, Topic } from './directoryFilters.ts'

export { openDirectory } from './directoryFilters.ts'
const TOPICS: { id: Topic; label: string; kind: Selection['kind'] }[] = [
  { id: 'civs', label: 'Civilizations', kind: 'civ' }, { id: 'settlements', label: 'Settlements', kind: 'settlement' }, { id: 'people', label: 'People', kind: 'person' },
  { id: 'faiths', label: 'Faiths', kind: 'religion' }, { id: 'languages', label: 'Languages', kind: 'language' }, { id: 'cultures', label: 'Cultures', kind: 'culture' }, { id: 'species', label: 'Species', kind: 'species' },
]
/** Ready-made questions about people. Each is a filter, an order, or both. */
const PRESETS: { id: string; label: string; flag?: number; sort?: Sort }[] = [
  { id: 'everyone', label: 'Everyone' }, { id: 'famous', label: 'Best known', sort: { by: 'fame', dir: -1 } }, { id: 'oldest', label: 'Oldest', sort: { by: 'age', dir: -1 } },
  { id: 'leaders', label: 'Leaders', flag: FLAG.leader }, { id: 'inventors', label: 'Inventors', flag: FLAG.inventor }, { id: 'soldiers', label: 'Soldiers', flag: FLAG.soldier },
  { id: 'clergy', label: 'Clergy', flag: FLAG.clergy }, { id: 'nobles', label: 'Nobles', flag: FLAG.noble }, { id: 'captives', label: 'Captives', flag: FLAG.captive }, { id: 'founders', label: 'First people', flag: FLAG.founder },
]

const year = (tick: number): string => Math.floor(tick / 4).toLocaleString('en')
const NONE = <span aria-label="none">–</span>

/** What the lists need from the world, read once per change. */
function survey(w: World) {
  const p = w.people
  const count = (n: number): Uint32Array => new Uint32Array(n + 1)
  const perCiv = count(w.civs.nextId), settlementsOfCiv = count(w.civs.nextId)
  let living = 0
  for (let r = 0; r < p.count; r++) {
    if (p.dead[r]) continue
    living++
    const c = w.settlements.get(p.settlement[r]!)?.civId ?? 0
    if (c) perCiv[c]!++
  }
  for (const s of w.settlements) if (s.endedTick < 0 && s.civId) settlementsOfCiv[s.civId]!++
  const animals = new Map(w.species.all().map((s) => [s.id, s.pop.reduce((a, b) => a + b, 0)]))
  return {
    living, perCiv, settlementsOfCiv, animals,
    settlementName: (id: number) => w.settlements.get(id)?.name ?? '', civName: (id: number) => w.civs.get(id)?.name ?? '',
  }
}
type Survey = ReturnType<typeof survey>

interface Listing<T> { rows: T[]; total: number; columns: Column<T>[]; id: (t: T) => number; name: (t: T) => string; detail: (t: T) => string; swatch?: (t: T) => string; info?: Map<number, Descent> }
interface Lived { id: number; name: string; parentId: number }

/** Lists of things that began, may have ended and may descend from one another. */
function lineage<T extends Lived>(w: World, f: Filters, items: readonly T[], from: (x: T) => number, to: (x: T) => number, columns: Column<T>[], detail: (x: T) => string, extra?: (x: T) => boolean): Listing<T> {
  const q = f.q.trim().toLowerCase()
  const kept = items.filter((x) => (f.state === 'all' || (to(x) < 0) === (f.state === 'living')) && (!q || x.name.toLowerCase().includes(q)) && (!extra || extra(x)))
  const span: Column<T> = {
    id: 'span', label: 'Existed', track: 'minmax(150px, 1.4fr)', from: 700,
    head: <span className="dir-scale" aria-label={`Lifetime, from year 0 to year ${year(w.tick)}`}><span>Year 0</span><span>{year(w.tick)}</span></span>,
    cell: (x) => <Lifespan from={from(x)} to={to(x)} now={w.tick} descent={info?.get(x.id)} />,
  }
  const all = [...columns, { id: 'began', label: 'Since year', track: '84px', from: 520, end: true, value: from, first: 1 as const, cell: (x: T) => year(from(x)) }, span]
  const ordered = sorted(kept, all, f.sort)
  const tree = f.tree ? byDescent(ordered, from) : null
  const info = tree?.info
  return { rows: tree?.rows ?? ordered, total: items.length, columns: all, id: (x) => x.id, name: (x) => x.name, detail: (x) => `${detail(x)}${to(x) >= 0 ? `, ended year ${year(to(x))}` : ''}`, info }
}
const nameColumn = <T,>(name: (x: T) => string, track = 'minmax(150px, 1.5fr)'): Column<T> => ({ id: 'name', label: 'Name', track, value: name, first: 1, cell: name })
const size = <T,>(label: string, value: (x: T) => number): Column<T> => ({ id: 'size', label, track: '96px', end: true, value, cell: (x) => formatNumber(value(x)) })

function civs(w: World, v: Survey, f: Filters) {
  const list = lineage(w, f, w.civs.all(), (c) => c.foundedTick, (c) => c.endedTick, [
    nameColumn((c) => c.name),
    { id: 'kind', label: 'Kind', track: '104px', from: 760, value: (c) => c.kind, first: 1, cell: (c) => humanize(c.kind) },
    { id: 'rule', label: 'Government', track: '132px', from: 1080, value: (c) => c.government.kind, first: 1, cell: (c) => humanize(c.government.kind) },
    { id: 'towns', label: 'Settlements', track: '96px', from: 880, end: true, value: (c) => v.settlementsOfCiv[c.id]!, cell: (c) => v.settlementsOfCiv[c.id]! || NONE },
    { id: 'area', label: 'Land', unit: 'km²', track: '100px', from: 960, end: true, value: (c) => c.area, cell: (c) => (c.area > 0 ? formatNumber(c.area) : NONE) },
    { ...size('People', (c) => v.perCiv[c.id]!), cell: (c) => (c.endedTick >= 0 ? NONE : formatNumber(v.perCiv[c.id]!)) },
  ], (c) => humanize(c.kind))
  return { ...list, swatch: (c: { color: number }) => cssColor(c.color) }
}

const settlements = (w: World, v: Survey, f: Filters) => lineage(w, f, w.settlements.all(), (s) => s.foundedTick, (s) => s.endedTick, [
  nameColumn((s) => s.name),
  { id: 'kind', label: 'Kind', track: '92px', from: 700, value: (s) => s.kind, first: 1, cell: (s) => humanize(s.kind) },
  { id: 'civ', label: 'Civilization', track: 'minmax(110px, 1fr)', from: 820, value: (s) => v.civName(s.civId) || '￿', first: 1, cell: (s) => v.civName(s.civId) || 'Independent' },
  { id: 'food', label: 'Food', unit: '% of need', track: '124px', from: 980, end: true, value: (s) => (s.endedTick < 0 ? s.foodSecurity : -1), first: 1, cell: (s) => (s.endedTick < 0 ? formatPercent(s.foodSecurity) : NONE) },
  { id: 'peak', label: 'Most ever', track: '84px', from: 1180, end: true, value: (s) => s.peakPopulation, cell: (s) => formatNumber(s.peakPopulation) },
  { ...size('People', (s) => (s.endedTick < 0 ? s.population : 0)), cell: (s) => (s.endedTick < 0 ? formatNumber(s.population) : NONE) },
], (s) => `${humanize(s.kind)}${s.civId ? `, ${v.civName(s.civId)}` : ''}`, (s) => !f.civ || (f.civ < 0 ? s.civId === 0 : s.civId === f.civ))

const faiths = (w: World, v: Survey, f: Filters) => lineage(w, f, w.religions.all(), (r) => r.foundedTick, (r) => r.endedTick, [
  nameColumn((r) => r.name),
  { id: 'kind', label: 'Belief', track: '116px', from: 700, value: (r) => r.kind, first: 1, cell: (r) => (r.kind === 'ancestor' ? 'Ancestors' : humanize(r.kind)) },
  { id: 'share', label: 'Share', unit: '% of people', track: '136px', from: 900, end: true, value: (r) => r.adherents, cell: (r) => (r.endedTick < 0 ? formatPercent(r.adherents / Math.max(1, v.living)) : NONE) },
  { ...size('Followers', (r) => r.adherents), cell: (r) => (r.endedTick < 0 ? formatNumber(r.adherents) : NONE) },
], (r) => humanize(r.kind))

const languages = (w: World, _v: Survey, f: Filters) => lineage(w, f, w.languages.all(), (l) => l.foundedTick, (l) => l.endedTick, [
  nameColumn((l) => l.name),
  { id: 'script', label: 'Writing', track: '116px', from: 700, value: (l) => l.script?.kind ?? '￿', first: 1, cell: (l) => (l.script ? humanize(l.script.kind) : 'Not written') },
  { id: 'dialects', label: 'Dialects', track: '80px', from: 900, end: true, value: (l) => l.dialects.length, cell: (l) => l.dialects.length || NONE },
  { ...size('Speakers', (l) => l.speakers), cell: (l) => (l.endedTick < 0 ? formatNumber(l.speakers) : NONE) },
], (l) => (l.script ? `Written, ${l.script.kind}` : 'Not written'))

function cultures(w: World, _v: Survey, f: Filters) {
  const homes = new Map<number, number>()
  for (const s of w.settlements) if (s.endedTick < 0) homes.set(s.cultureId, (homes.get(s.cultureId) ?? 0) + 1)
  const list = lineage(w, f, w.cultures.all(), (c) => c.foundedTick, (c) => c.endedTick, [
    nameColumn((c) => c.name),
    { id: 'homes', label: 'Settlements', track: '96px', from: 700, end: true, value: (c) => homes.get(c.id) ?? 0, cell: (c) => homes.get(c.id) ?? NONE },
    { id: 'customs', label: 'Customs', track: '80px', from: 900, end: true, value: (c) => c.customs.length, cell: (c) => c.customs.length || NONE },
    { ...size('People', (c) => c.adherents), cell: (c) => (c.endedTick < 0 ? formatNumber(c.adherents) : NONE) },
  ], (c) => `${homes.get(c.id) ?? 0} settlements`)
  return { ...list, swatch: (c: { color: number }) => cssColor(c.color) }
}

const species = (w: World, v: Survey, f: Filters) => lineage(w, f, w.species.all(), (s) => s.originTick, (s) => s.extinctTick, [
  nameColumn((s) => s.name),
  { id: 'guild', label: 'Way of life', track: '120px', from: 700, value: (s) => s.guild, first: 1, cell: (s) => humanize(s.guild) },
  { id: 'home', label: 'Home', track: '64px', from: 940, value: (s) => (s.marine ? 1 : 0), cell: (s) => (s.marine ? 'Sea' : 'Land') },
  { id: 'mass', label: 'Weight', unit: 'kg', track: '104px', from: 840, end: true, value: (s) => s.bodyMassKg, cell: (s) => formatNumber(s.bodyMassKg) },
  { id: 'tamed', label: 'Tamed in year', track: '112px', from: 1080, end: true, value: (s) => (s.domesticatedTick < 0 ? Infinity : s.domesticatedTick), first: 1, cell: (s) => (s.domesticatedTick < 0 ? NONE : year(s.domesticatedTick)) },
  size('Animals', (s) => v.animals.get(s.id) ?? 0),
], (s) => `${humanize(s.guild)}, ${s.marine ? 'sea' : 'land'}`)

/** Rows are row numbers of the people store: valid until the next world change, which rebuilds the list. */
function people(w: World, v: Survey, f: Filters): Listing<number> {
  const p = w.people
  const q = f.q.trim().toLowerCase()
  const flag = PRESETS.find((x) => x.id === f.preset)?.flag ?? 0
  const kept: number[] = []
  for (let r = 0; r < p.count; r++) {
    if (p.dead[r] || (flag && !(p.flags[r]! & flag)) || (f.settlement && p.settlement[r] !== f.settlement) || (f.work >= 0 && p.occupation[r] !== f.work)) continue
    if (f.civ && w.settlements.get(p.settlement[r]!)?.civId !== f.civ) continue
    if (q && !p.fullName(r).toLowerCase().includes(q)) continue
    kept.push(r)
  }
  const work = (r: number): string => { const o = OCCUPATIONS[p.occupation[r]!]!; return o === 'none' ? 'None' : humanize(o) }
  const home = (r: number): string => v.settlementName(p.settlement[r]!)
  const civ = (r: number): string => v.civName(w.settlements.get(p.settlement[r]!)?.civId ?? 0)
  const age = (r: number): number => p.ageYears(r, w.tick)
  const columns: Column<number>[] = [
    nameColumn((r) => p.fullName(r)),
    { id: 'age', label: 'Age', unit: 'years', track: '92px', from: 420, end: true, value: age, cell: (r) => Math.floor(age(r)) },
    { id: 'work', label: 'Work', track: '104px', from: 560, value: work, first: 1, cell: work },
    { id: 'home', label: 'Lives in', track: 'minmax(110px, 1fr)', from: 700, value: home, first: 1, cell: home },
    { id: 'civ', label: 'Civilization', track: 'minmax(110px, 1fr)', from: 1080, value: (r) => civ(r) || '￿', first: 1, cell: (r) => civ(r) || 'Independent' },
    { id: 'children', label: 'Children', track: '76px', from: 860, end: true, value: (r) => p.children[r]!, cell: (r) => p.children[r] || NONE },
    { id: 'status', label: 'Standing', unit: 'of 100', track: '124px', from: 980, end: true, value: (r) => p.status[r]!, cell: (r) => Math.round(p.status[r]! * 100) },
    { id: 'fame', label: 'Fame', track: '64px', end: true, value: (r) => p.fame[r]!, cell: (r) => p.fame[r]!.toFixed(1) },
  ]
  return { rows: sorted(kept, columns, f.sort), total: v.living, columns, id: (r) => p.id[r]!, name: (r) => p.fullName(r), detail: (r) => `${Math.floor(age(r))}, ${work(r).toLowerCase()}, ${home(r)}` }
}

/** The same list for those who have died, from what the registry of the dead keeps about them. */
export function pastPeople(w: World, v: Survey, f: Filters, dead: readonly DeadName[]): Listing<DeadName> {
  const q = f.q.trim().toLowerCase()
  const flag = PRESETS.find((x) => x.id === f.preset)?.flag ?? 0
  const kept = dead.filter((d) => (!flag || d.flags & flag) && (!f.settlement || d.settlement === f.settlement) && (!f.civ || d.civ === f.civ) && (f.work < 0 || d.occupation === f.work) && (!q || d.name.toLowerCase().includes(q)))
  const work = (d: DeadName): string => { const o = OCCUPATIONS[d.occupation] ?? 'none'; return o === 'none' ? 'None' : humanize(o) }
  const home = (d: DeadName): string => v.settlementName(d.settlement), civ = (d: DeadName): string => v.civName(d.civ)
  const age = (d: DeadName): number => (d.died - d.born) / 4
  const columns: Column<DeadName>[] = [
    nameColumn((d) => d.name),
    { id: 'age', label: 'Lived', unit: 'years', track: '96px', from: 420, end: true, value: age, cell: (d) => Math.floor(age(d)) },
    { id: 'died', label: 'Died in year', track: '96px', from: 480, end: true, value: (d) => d.died, cell: (d) => year(d.died) },
    { id: 'work', label: 'Last work', track: '104px', from: 620, value: work, first: 1, cell: work },
    { id: 'home', label: 'Lived in', track: 'minmax(110px, 1fr)', from: 760, value: home, first: 1, cell: home },
    { id: 'civ', label: 'Civilization', track: 'minmax(110px, 1fr)', from: 1080, value: (d) => civ(d) || '￿', first: 1, cell: (d) => civ(d) || 'Independent' },
    { id: 'children', label: 'Children', track: '76px', from: 900, end: true, value: (d) => d.children, cell: (d) => d.children || NONE },
    { id: 'fame', label: 'Fame', track: '64px', end: true, value: (d) => d.fame, cell: (d) => d.fame.toFixed(1) },
  ]
  return { rows: sorted(kept, columns, f.sort), total: dead.length, columns, id: (d) => d.id, name: (d) => d.name, detail: (d) => `Died in year ${year(d.died)}, ${home(d)}` }
}

const BUILD: Record<Topic, (w: World, v: Survey, f: Filters) => unknown> = { civs, settlements, people, faiths, languages, cultures, species }
const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en')} ${n === 1 ? one : many}`

/** The one-line account under the heading. */
function account(w: World, v: Survey, topic: Topic): string {
  const split = <T,>(all: readonly T[], end: (x: T) => number): [number, number] => { const l = all.filter((x) => end(x) < 0).length; return [l, all.length - l] }
  if (topic === 'civs') {
    const [now, past] = split(w.civs.all(), (c) => c.endedTick)
    const free = w.settlements.filter((s) => s.endedTick < 0 && !s.civId).length
    return `${now} exist today and ${past} have ended. ${free ? `${plural(free, 'settlement')} ${free === 1 ? 'belongs' : 'belong'} to no civilization.` : ''}`
  }
  if (topic === 'settlements') { const [now, past] = split(w.settlements.all(), (s) => s.endedTick); return `People live in ${plural(now, 'place')}. ${past ? `${past.toLocaleString('en')} more ${past === 1 ? 'was' : 'were'} abandoned or destroyed.` : ''}` }
  if (topic === 'people') return `${plural(v.living, 'person is', 'people are')} alive in year ${year(w.tick)}, and ${plural(w.ledger.deaths, 'person has', 'people have')} died since the beginning. Fame of 1 means known at home, 10 or more known across the world.`
  if (topic === 'faiths') { const [now, past] = split(w.religions.all(), (s) => s.endedTick); return `${now} ${now === 1 ? 'faith has' : 'faiths have'} followers today. ${past} ${past === 1 ? 'has' : 'have'} died out.` }
  if (topic === 'languages') { const [now, past] = split(w.languages.all(), (s) => s.endedTick); return `${now} ${now === 1 ? 'language is' : 'languages are'} spoken today. ${past} ${past === 1 ? 'has' : 'have'} fallen silent.` }
  if (topic === 'cultures') { const [now, past] = split(w.cultures.all(), (s) => s.endedTick); return `${plural(now, 'living culture')}, ${past} in the past.` }
  const [now, past] = split(w.species.all(), (s) => s.extinctTick)
  return `${plural(now, 'species', 'species')} of animal ${now === 1 ? 'lives' : 'live'} here. ${past} ${past === 1 ? 'has' : 'have'} gone extinct.`
}
const NOTHING: Record<Topic, string> = {
  civs: 'No civilization has formed yet.', settlements: 'Nobody has settled anywhere yet.', people: 'Nobody is alive on this world.', faiths: 'No faith is on record.',
  languages: 'No language is on record.', cultures: 'No culture is on record.', species: 'No animal species is on record.',
}

/** Directory of civilizations, settlements, people, faiths, languages, cultures and species. */
export function PeoplesView() {
  const world = useStore((s) => s.world)
  if (!world) return <div className="dir-root"><div className="dir-main"><div className="dir-top"><h1>Directory</h1><Empty>No world is open.</Empty></div></div></div>
  return <Directory world={world} />
}

function Directory({ world: w }: { world: World }) {
  const rev = useStore((s) => s.rev)
  const selection = useStore((s) => s.selection)
  const { topic, filters: all } = useDirectory()
  const scroller = useRef<HTMLElement>(null)
  const f = all[topic]
  const v = useMemo(() => survey(w), [w, rev])
  const gone = topic === 'people' && f.state === 'past'
  const dead = useDead(gone)
  const list = useMemo(() => (gone ? pastPeople(w, v, f, dead.list) : BUILD[topic](w, v, f)) as Listing<unknown>, [w, v, topic, f, gone, dead.list])
  const counts: Record<Topic, number> = useMemo(() => {
    const living = <T,>(xs: readonly T[], end: (x: T) => number): number => xs.reduce((n, x) => n + (end(x) < 0 ? 1 : 0), 0)
    return {
      civs: living(w.civs.all(), (x) => x.endedTick), settlements: living(w.settlements.all(), (x) => x.endedTick), people: v.living, faiths: living(w.religions.all(), (x) => x.endedTick),
      languages: living(w.languages.all(), (x) => x.endedTick), cultures: living(w.cultures.all(), (x) => x.endedTick), species: living(w.species.all(), (x) => x.extinctTick),
    }
  }, [w, v])

  useLayoutEffect(() => { if (scroller.current) scroller.current.scrollTop = scrolled[topic] ?? 0 }, [topic])
  const set = (patch: Partial<Filters>): void => {
    setDirectory({ topic, filters: { ...all, [topic]: { ...f, ...patch } } })
    // A new list starts at its beginning; the filters stay in view.
    const s = scroller.current
    const top = s?.querySelector<HTMLElement>('.dir-table')
    if (s && top && s.scrollTop > top.offsetTop) s.scrollTop = top.offsetTop
  }
  const meta = TOPICS.find((t) => t.id === topic)!
  const past = { settlements: 'Abandoned', species: 'Extinct' }[topic as string] ?? 'Past'
  const filtered = f.q || f.settlement || f.civ || f.work >= 0 || f.preset !== 'everyone' || f.state !== START[topic].state
  // The dead may have lived in places and under rulers that are gone as well.
  const homes = useMemo(() => w.settlements.filter((s) => gone || s.endedTick < 0 || s.id === f.settlement).sort((a, b) => (a.name < b.name ? -1 : 1)), [w, rev, gone, f.settlement])
  const nations = useMemo(() => w.civs.filter((c) => gone || c.endedTick < 0 || c.id === f.civ).sort((a, b) => (a.name < b.name ? -1 : 1)), [w, rev, gone, f.civ])
  const kinds = list.columns.filter((c) => c.value)

  return (
    <div className="dir-root"><div className="dir-frame">
      <nav className="dir-rail" aria-label="Directory">
        <ul>{TOPICS.map((t) => (
          <li key={t.id}><button type="button" aria-current={t.id === topic ? 'page' : undefined} onClick={() => setDirectory({ topic: t.id, filters: all })}>{t.label}<small>{counts[t.id].toLocaleString('en')}</small></button></li>
        ))}</ul>
      </nav>
      <section aria-label={meta.label} className="dir-main" ref={scroller} onScroll={(e) => { scrolled[topic] = e.currentTarget.scrollTop }}>
        <header className="dir-top">
          <h1>{meta.label}</h1>
          <p>{account(w, v, topic)}</p>
          <div className="dir-filters">
            <Field label="Find by name"><input type="search" value={f.q} onChange={(e) => set({ q: e.target.value })} /></Field>
            {topic === 'people' && <>
              <Field label={gone ? 'Lived in' : 'Lives in'}><select value={f.settlement} onChange={(e) => set({ settlement: +e.target.value })}><option value={0}>Anywhere</option>{homes.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
              <Field label="Work"><select value={f.work} onChange={(e) => set({ work: +e.target.value })}><option value={-1}>Any</option>{OCCUPATIONS.map((o, i) => <option key={o} value={i}>{humanize(o)}</option>)}</select></Field>
            </>}
            {(topic === 'settlements' || topic === 'people') && nations.length > 0 && (
              <Field label="Civilization"><select value={f.civ} onChange={(e) => set({ civ: +e.target.value })}><option value={0}>Any</option>{topic === 'settlements' && <option value={-1}>Independent</option>}{nations.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
            )}
            <OrderField columns={kinds} sort={f.sort} onSort={(sort) => set({ sort })} />
            {topic === 'people' && <Tabs<State> label="Time" value={gone ? 'past' : 'living'} tabs={[{ id: 'living', label: 'Living' }, { id: 'past', label: 'Past' }]} onChange={(state) => set({ state, sort: f.sort.by === 'status' || f.sort.by === 'died' ? START.people.sort : f.sort })} />}
            {topic === 'people'
              ? <Tabs label="People to show" value={f.preset} tabs={PRESETS} onChange={(id) => set({ preset: id, sort: PRESETS.find((x) => x.id === id)?.sort ?? f.sort })} />
              : <Tabs<State> label="Time" value={f.state} tabs={[{ id: 'living', label: topic === 'settlements' ? 'Inhabited' : 'Today' }, { id: 'past', label: past }, { id: 'all', label: 'All' }]} onChange={(state) => set({ state })} />}
            {topic !== 'people' && topic !== 'settlements' && <label className="dir-check"><input type="checkbox" checked={f.tree} onChange={(e) => set({ tree: e.target.checked })} />Group by descent</label>}
          </div>
          <p className="dir-count" aria-live="polite">
            <span>{list.rows.length === list.total ? plural(list.total, 'record') : `${list.rows.length.toLocaleString('en')} of ${plural(list.total, 'record')}`}</span>
            {dead.busy && <span>Reading the names of the dead.</span>}
            {dead.error && <span>The names of the dead could not all be read. {dead.error} <Button onClick={dead.read}>Try again</Button></span>}
            {!dead.busy && !dead.error && dead.unread > 0 && <span>More of the dead are in {dead.unread} files. <Button onClick={dead.read}>Read them</Button></span>}
          </p>
        </header>
        {list.rows.length > 0
          ? (
            <Index label={meta.label} rows={list.rows} columns={list.columns} rowKey={list.id} name={list.name} detail={list.detail} swatch={list.swatch}
              depth={list.info ? (x) => list.info!.get(list.id(x))?.depth ?? 0 : undefined}
              selected={selection?.kind === meta.kind ? selection.id : null} onSelect={(x) => actions.select({ kind: meta.kind, id: list.id(x) })}
              sort={f.sort} onSort={(sort) => set({ sort })} scroller={scroller} />
          )
          : list.total === 0
            ? !dead.busy && <Empty>{gone ? 'Nobody on record has died yet.' : NOTHING[topic]}</Empty>
            : <><Empty>Nothing matches these filters.</Empty>{filtered && <Button onClick={() => set({ ...START[topic], sort: f.sort, tree: f.tree, ...(gone && { state: 'past' }) })}>Clear filters</Button>}</>}
      </section>
    </div></div>
  )
}

/** Sorting for screens too narrow to show every column head. */
function OrderField({ columns, sort, onSort }: { columns: Column<never>[] | Column<unknown>[]; sort: Sort; onSort: (s: Sort) => void }): ReactNode {
  return (
    <div className="dir-order">
      <Field label="Order by">
        <select value={sort.by} onChange={(e) => onSort({ by: e.target.value, dir: columns.find((c) => c.id === e.target.value)?.first ?? -1 })}>
          {columns.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
      </Field>
    </div>
  )
}
