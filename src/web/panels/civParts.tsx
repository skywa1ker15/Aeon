/** Shared pieces of the civilization and settlement records. */
import { useDeferredValue, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import './civ.css'
import { GOODS } from '../../sim/constants.ts'
import type { HistoricalEvent, TradeRoute, World } from '../../sim/types.ts'
import { bitHas } from '../../sim/core/bitset.ts'
import { eventCoverage, loadEvents } from '../state/data.ts'
import { actions, useStore } from '../state/store.ts'
import { Button, Empty, EntityLink, Field, LineChart, Meter, Note, Section, cx, formatNumber, formatYear, humanize } from '../ui/kit.tsx'
import { BANDS, BAND_YEARS, knownList, roleOf, techDomains, techName } from './civData.ts'
import type { Figure, GoodRow, Mix } from './civData.ts'
import { PersonLink, useRecord } from './worldviews/shared.tsx'

// ───────── words
/** Picks one of evenly spaced words for a 0..1 value. */
export const wordFor = (v: number, words: readonly string[]): string => words[Math.min(words.length - 1, Math.max(0, Math.floor(v * words.length)))]!
export const sentence = (s: string): string => { const t = s.trim(); return t ? `${t.charAt(0).toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? '' : '.'}` : '' }
export const share = (n: number, total: number): string => {
  const v = total > 0 ? (n / total) * 100 : 0
  return v > 0 && v < 1 ? 'under 1%' : `${Math.round(v)}%`
}
export const yearOf = (tick: number): string => Math.floor(tick / 4).toLocaleString('en')
export const plural = (n: number, one: string, many = `${one}s`): string => `${n >= 1e4 ? formatNumber(n) : Math.round(n).toLocaleString('en')} ${n === 1 ? one : many}`
/** "three", "three and four", "three, four and five" with nodes as items. */
export const joined = (items: ReactNode[]): ReactNode[] => items.map((x, i) => <span key={i}>{i === 0 ? '' : i === items.length - 1 ? ' and ' : ', '}{x}</span>)

// ───────── links
type Linked = 'civ' | 'settlement' | 'culture' | 'language' | 'religion' | 'ideology' | 'disease'
const TABLES = { civ: 'civs', settlement: 'settlements', culture: 'cultures', language: 'languages', religion: 'religions', ideology: 'ideologies', disease: 'diseases' } as const
export const nameOf = (w: World, kind: Linked, id: number): string | null => w[TABLES[kind]].get(id)?.name ?? null
/** Link to an entity by id; plain fallback text when it is not in this world. */
export const Ref = ({ w, kind, id, none = 'unknown' }: { w: World; kind: Linked; id: number; none?: string }) => {
  const name = nameOf(w, kind, id)
  return name ? <EntityLink to={{ kind, id }}>{name}</EntityLink> : <>{none}</>
}
/** The dead keep their id, so a recorded name still links to their record. */
export const PersonRef = ({ w, id, name, none = 'nobody' }: { w: World; id: number; name?: string; none?: string }) => {
  const row = w.people.row(id)
  const text = row >= 0 ? w.people.fullName(row) : name
  return id && text ? <EntityLink to={{ kind: 'person', id }}>{text}</EntityLink> : <>{text || none}</>
}
/** "Oru 62%, Teva 31% and 2 others" */
export const MixLine = ({ w, kind, mix, total, none }: { w: World; kind: Linked; mix: Mix; total: number; none: string }) => {
  const shown = mix.slice(0, mix.length > 5 ? 4 : 5)
  const rest = mix.length - shown.length
  const parts: ReactNode[] = shown.map(([id, n]) => <span className="cv-nums" key={id}>{id ? <Ref w={w} kind={kind} id={id} /> : none} {share(n, total)}</span>)
  if (rest) parts.push(`${rest} others`)
  return <>{joined(parts)}</>
}

// ───────── layout
export const Header = ({ name, color, children }: { name: string; color?: string; children: ReactNode }) => (
  <header><h2 className="cv-title">{color && <i style={{ background: color }} title="Colour on the map" />}<span>{name}</span></h2><p className="cv-lead">{children}</p></header>
)
export const Gauges = ({ children }: { children: ReactNode }) => <div className="cv-gauges">{children}</div>
/** A 0..1 measure in words and as a number out of 100. */
export const Gauge = ({ label, value, words, alarm = false }: { label: string; value: number; words: readonly string[]; alarm?: boolean }) => (
  <Meter label={label} value={value} text={`${wordFor(value, words)} ${Math.round(value * 100)}`} color={alarm ? 'var(--bad)' : 'var(--text-2)'} />
)
export const Item = ({ title, value, bar, children }: { title: ReactNode; value?: ReactNode; bar?: number; children?: ReactNode }) => (
  <li className="cv-item">
    <div className="cv-head"><span>{title}</span>{value !== undefined && <span>{value}</span>}</div>
    {bar !== undefined && <span className="cv-bar"><b style={{ width: `${Math.max(0, Math.min(1, bar)) * 100}%` }} /></span>}
    {children && <p>{children}</p>}
  </li>
)
/** Long lists open step by step, so hundreds of entries never render at once. */
export function More<T>({ items, first = 6, step = 30, noun, tight, children }: { items: readonly T[]; first?: number; step?: number; noun: string; tight?: boolean; children: (item: T, index: number) => ReactNode }) {
  const [n, setN] = useState(first)
  return (
    <>
      <ul className={cx('cv-list', tight && 'cv-tight')}>{items.slice(0, n).map(children)}</ul>
      {n < items.length && <Button tone="quiet" className="cv-more" onClick={() => setN(n + step)}>{items.length - n <= step ? `Show all ${items.length} ${noun}` : `Show ${step} more ${noun}`}</Button>}
    </>
  )
}
/** Chart with its highest point spelled out, because the axis carries no scale. */
export function Chart({ title, x, y, label, format = formatNumber }: { title: string; x: number[]; y: number[]; label: string; format?: (v: number) => string }) {
  const lines = useMemo(() => [{ label, values: y }], [label, y])
  let top = 0
  for (let i = 1; i < y.length; i++) if (y[i]! > y[top]!) top = i
  return (
    <Section title={title}>
      <LineChart x={x} lines={lines} label={title} format={format} height={110} />
      {x.length > 1 && <Note>Highest {format(y[top]!)}, in year {yearOf(x[top]!)}.</Note>}
    </Section>
  )
}

// ───────── people
const band = (i: number): string => (i === BANDS - 1 ? `${i * BAND_YEARS}+` : `${i * BAND_YEARS} to ${i * BAND_YEARS + BAND_YEARS - 1}`)
export function AgePyramid({ female, male }: { female: number[]; male: number[] }) {
  const max = Math.max(1, ...female, ...male)
  let top = BANDS - 1
  while (top > 0 && !female[top] && !male[top]) top--
  const sum = (a: number[]): string => a.reduce((s, v) => s + v, 0).toLocaleString('en')
  const bar = (n: number): ReactNode => <div>{n > 0 && <i style={{ width: `${(n / max) * 78}%` }} />}<span>{n}</span></div>
  return (
    <table className="cv-ages">
      <caption className="cv-sr">Residents by age and sex</caption>
      <thead><tr><th scope="col">{sum(female)} women and girls</th><th scope="col">Age</th><th scope="col">{sum(male)} men and boys</th></tr></thead>
      <tbody>{Array.from({ length: top + 1 }, (_, k) => top - k).map((i) => (
        <tr key={i}><td>{bar(female[i]!)}</td><th scope="row">{band(i)}</th><td>{bar(male[i]!)}</td></tr>
      ))}</tbody>
    </table>
  )
}
const fameWords = (f: number): string => (f >= 10 ? 'known across the world' : f >= 3 ? 'known far from home' : f >= 1 ? 'well known here' : 'known to neighbours')
export const Notables = ({ w, rows, where }: { w: World; rows: number[]; where?: boolean }) => (
  <ul className="cv-list cv-tight">{rows.map((r) => (
    <Item key={w.people.id[r]} title={<PersonRef w={w} id={w.people.id[r]!} />} value={`${Math.floor(w.people.ageYears(r, w.tick))}, ${roleOf(w, r)}`}>
      {sentence(fameWords(w.people.fame[r]!))}{where && <> Lives in <Ref w={w} kind="settlement" id={w.people.settlement[r]!} />.</>}
    </Item>
  ))}</ul>
)
/** Age of the living, years of the dead once their record is read. */
function Years({ w, id }: { w: World; id: number }) {
  const row = w.people.row(id), record = useRecord(w, id)
  if (w.people.isAlive(id)) return <>{Math.floor(w.people.ageYears(row, w.tick))} years old</>
  return record ? <>{record.born < 0 ? 'died in year ' : `year ${yearOf(record.born)} to `}{yearOf(record.died)}</> : <>no longer alive</>
}
/** People with what they did, each deed linked to its event where there is one. */
export const Figures = ({ w, figures }: { w: World; figures: readonly Figure[] }) => (
  <More items={figures} first={8} noun="people">{(f) => (
    <Item key={f.id} title={<PersonLink w={w} id={f.id} name={f.name || undefined} />} value={<Years w={w} id={f.id} />}>
      {f.roles.map((r, i) => <span key={i}>{i > 0 && ' '}{r.event ? <EntityLink to={{ kind: 'event', id: r.event }}>{r.text}</EntityLink> : r.text}.</span>)}
    </Item>
  )}</More>
)

const ROW = 40, VIEW = ROW * 8
type Sort = 'name' | 'young' | 'old' | 'standing' | 'work'
/** Every resident, searchable. Only the visible rows are in the page. */
export function ResidentList({ w, rev, rows }: { w: World; rev: number; rows: number[] }) {
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<Sort>('name')
  const [scroll, setScroll] = useState(0)
  const q = useDeferredValue(query.trim().toLowerCase())
  const list = useMemo(() => {
    const p = w.people
    const all = rows.map((r) => ({ r, name: p.fullName(r), role: roleOf(w, r) }))
    const hits = q ? all.filter((x) => x.name.toLowerCase().includes(q) || x.role.includes(q)) : all
    const byName = (a: { name: string }, b: { name: string }): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    const compare: Record<Sort, (a: (typeof all)[number], b: (typeof all)[number]) => number> = {
      name: byName, young: (a, b) => p.bornTick[b.r]! - p.bornTick[a.r]!, old: (a, b) => p.bornTick[a.r]! - p.bornTick[b.r]!,
      standing: (a, b) => p.status[b.r]! - p.status[a.r]!, work: (a, b) => (a.role < b.role ? -1 : a.role > b.role ? 1 : byName(a, b)),
    }
    return hits.sort(compare[sort])
  }, [w, rev, rows, q, sort])
  const total = list.length * ROW
  const top = Math.min(scroll, Math.max(0, total - VIEW))
  const from = Math.max(0, Math.floor(top / ROW) - 5), to = Math.min(list.length, Math.ceil((top + VIEW) / ROW) + 5)
  return (
    <>
      <div className="cv-find">
        <Field label="Find by name or work"><input type="search" value={query} onChange={(e) => setQuery(e.target.value)} /></Field>
        <Field label="Order">
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            <option value="name">Name</option><option value="work">Work</option><option value="old">Oldest first</option><option value="young">Youngest first</option><option value="standing">Standing</option>
          </select>
        </Field>
      </div>
      <p className="cv-sr" role="status">{plural(list.length, 'resident')} listed</p>
      {list.length === 0 ? <Empty>No resident matches “{query.trim()}”.</Empty> : (
        <div className="cv-window" style={{ height: Math.min(VIEW, total) }} onScroll={(e) => setScroll(e.currentTarget.scrollTop)}>
          <ul style={{ height: total }} aria-label="Residents">
            {list.slice(from, to).map((x, i) => (
              <li key={w.people.id[x.r]} aria-setsize={list.length} aria-posinset={from + i + 1} style={{ top: (from + i) * ROW, height: ROW }}>
                <button type="button" onClick={() => actions.select({ kind: 'person', id: w.people.id[x.r]! })}>
                  <span>{x.name}</span><span>{Math.floor(w.people.ageYears(x.r, w.tick))}, {x.role}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}

// ───────── goods
/** Whole numbers from 10 up and one decimal below, so a column reads evenly. */
export const amount = (v: number): string => (v >= 1e4 ? formatNumber(v) : v >= 10 ? Math.round(v).toLocaleString('en') : v >= 0.05 ? v.toFixed(1).replace('.0', '') : v > 0 ? 'under 0.1' : '0')
/** Price of one unit in units of food at its normal worth. */
export const cost = (v: number): string => (v >= 100 ? formatNumber(v) : v >= 10 ? v.toFixed(1) : v.toFixed(2))
export const GoodsTable = ({ goods }: { goods: GoodRow[] }) => (
  <>
    <table className="cv-table">
      <thead><tr><th scope="col">Good</th><th scope="col">Made</th><th scope="col">Used</th><th scope="col">Stored</th><th scope="col">Price</th><th scope="col">Of normal</th></tr></thead>
      <tbody>{goods.map((g) => (
        <tr key={g.good}><th scope="row">{humanize(GOODS[g.good]!)}</th><td>{amount(g.made)}</td><td>{amount(g.used)}</td><td>{amount(g.stock)}</td><td>{cost(g.worth)}</td><td>{share(g.price, 1)}</td></tr>
      ))}</tbody>
    </table>
    <Note>Made and used are for this season. One unit is what one person typically needs for a season. The price of one unit is counted in units of food at its normal worth. Above 100% of normal a good is scarcer than usual.</Note>
  </>
)
export const Routes = ({ w, routes }: { w: World; routes: TradeRoute[] }) => (
  <More items={routes} noun="routes">{(r) => (
    <Item key={r.id} title={<><Ref w={w} kind="settlement" id={r.from} /> to <Ref w={w} kind="settlement" id={r.to} /></>} value={`worth ${formatNumber(r.volume)} a year`}>
      {sentence(`${r.goods.length ? r.goods.map((g) => (GOODS[g] ?? 'unknown goods').replaceAll('_', ' ')).join(', ') : 'nothing recorded yet'}, ${r.bySea ? 'by sea' : 'over land'} since year ${yearOf(r.openedTick)}`)}
      {r.blockedBy > 0 && <> Blocked by <Ref w={w} kind="civ" id={r.blockedBy} none="an enemy" />.</>}
    </Item>
  )}</More>
)

// ───────── knowledge
/** "Fire, stone tools, hafting" */
export const techNames = (techs: number[]): string => techs.map((t, i) => (i ? techName(t).charAt(0).toLowerCase() + techName(t).slice(1) : techName(t))).join(', ')
/** Known technologies per domain; opening a domain lists them. */
export function Knowledge({ known }: { known: Uint32Array }) {
  const domains = useMemo(() => techDomains(), [])
  if (!domains.length) return <p className="cv-prose">{techNames(knownList(known))}.</p>
  return (
    <div className="cv-domains">{domains.map(({ domain, techs }) => {
      const have = techs.filter((t) => bitHas(known, t)), lack = techs.filter((t) => !bitHas(known, t))
      return (
        <details key={domain}>
          <summary><span>{humanize(domain)}</span><span className="cv-bar"><b style={{ width: `${(have.length / techs.length) * 100}%` }} /></span><span>{have.length} of {techs.length}</span></summary>
          {have.length > 0 && <p><b>Practised.</b> {techNames(have)}.</p>}
          {lack.length > 0 && <p><b>Not known.</b> {techNames(lack)}.</p>}
        </details>
      )
    })}</div>
  )
}

// ───────── history
const ROUTINE = new Set(['birth', 'death', 'marriage'])
/** Newest first. Routine events stay out until asked for. */
export function EventHistory({ w, matches, from, to }: { w: World; matches: (e: HistoricalEvent) => boolean; from: number; to: number }) {
  const events = useStore((s) => s.events)
  const [routine, setRoutine] = useState(false)
  const [load, setLoad] = useState<'idle' | 'busy' | string>('idle')
  const all = useMemo(() => events.filter(matches).sort((a, b) => b.tick - a.tick || b.id - a.id), [events, matches])
  const minor = useMemo(() => all.filter((e) => e.importance === 0 || (e.importance < 2 && ROUTINE.has(e.type))), [all])
  const shown = useMemo(() => { if (routine) return all; const skip = new Set(minor); return all.filter((e) => !skip.has(e)) }, [all, minor, routine])
  // Smaller events are kept in parts, published ones and those of a private world alike.
  const missing = useMemo(() => { const c = eventCoverage(from, to); return c.needed - c.loaded }, [w, events, from, to])
  const fetchAll = (): void => {
    setLoad('busy')
    loadEvents(from, to).then(() => setLoad('idle'), (e: unknown) => setLoad(e instanceof Error ? e.message : String(e)))
  }
  return (
    <Section title="Events">
      {minor.length > 0 && <label className="cv-check"><input type="checkbox" checked={routine} onChange={(e) => setRoutine(e.target.checked)} />Include {plural(minor.length, 'birth, death or other routine event', 'births, deaths and other routine events')}</label>}
      {shown.length === 0 ? <Empty>{all.length ? 'Only routine events are on record so far.' : 'No events are loaded for it yet.'}</Empty> : <EventRows events={shown} />}
      {(missing > 0 || load === 'busy') && (
        <>
          <Note>{missing === 1 ? 'One part' : `${missing} parts`} of the stored history of these years {missing === 1 ? 'is' : 'are'} not loaded, so smaller events may be missing here.</Note>
          <div className="cv-actions" style={{ marginTop: 'var(--s3)' }}>
            <Button disabled={load === 'busy'} onClick={fetchAll}>{load === 'busy' ? 'Loading events' : 'Load the complete record'}</Button>
          </div>
        </>
      )}
      {!['idle', 'busy'].includes(load) && <Note>The record could not be loaded: {load}</Note>}
    </Section>
  )
}
function EventRows({ events }: { events: HistoricalEvent[] }) {
  const [n, setN] = useState(20)
  return (
    <>
      <ol className="cv-events">{events.slice(0, n).map((e) => (
        <li key={e.id} data-major={e.importance >= 3 || undefined}><time>{formatYear(e.tick)}</time><span><EntityLink to={{ kind: 'event', id: e.id }}>{e.title}</EntityLink></span></li>
      ))}</ol>
      {n < events.length && <Button tone="quiet" className="cv-more" onClick={() => setN(n + 40)}>{events.length - n <= 40 ? `Show all ${events.length} events` : 'Show 40 earlier events'}</Button>}
    </>
  )
}

/** Moves the main view to a place and brings it to the front. */
export function visit(cell: number, level: 'globe' | 'surface'): void { actions.open('observe'); actions.flyTo(cell, level) }
