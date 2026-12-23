/** Pieces used by the worldview, nature and event records. They read the world and never write to it. */
import { Fragment, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import '../worldviews.css'
import { altitude, distanceKm, isLand } from '../../../sim/core/geo.ts'
import type { Civ, HistoricalEvent, PersonRecord, Settlement, World } from '../../../sim/types.ts'
import { actions, getState, useStore } from '../../state/store.ts'
import type { Selection } from '../../state/store.ts'
import { findPerson } from '../../state/data.ts'
import { Button, Empty, EntityLink, Tabs, cx, formatDate, formatNumber } from '../../ui/kit.tsx'

// ───────── reading the store
/** Finds an entity in the current world and hands it to `children`, or says that it is missing. */
export function Lookup<T>({ find, missing, children }: { find: (w: World) => T | undefined; missing: string; children: (x: T, w: World, rev: number) => ReactNode }) {
  const w = useStore((s) => s.world)
  const rev = useStore((s) => s.rev)
  const x = w ? find(w) : undefined
  return w && x !== undefined ? <article className="wv">{children(x, w, rev)}</article> : <Empty>{missing}</Empty>
}
/** Loaded events plus the recent ones the world itself still holds, ascending. */
export function useEvents(w: World, rev: number): HistoricalEvent[] {
  const events = useStore((s) => s.events)
  return useMemo(() => {
    // The store keeps events in id order, so a binary search avoids indexing all of them again.
    const loaded = (id: number): boolean => { let a = 0, b = events.length - 1; while (a <= b) { const m = (a + b) >> 1, x = events[m]!.id; if (x === id) return true; if (x < id) a = m + 1; else b = m - 1 } return false }
    const seen = new Set<number>()
    const extra = [...w.history.recent, ...w.history.pending].filter((e) => !seen.has(e.id) && !loaded(e.id) && seen.add(e.id))
    return extra.length === 0 ? events : [...events, ...extra].sort((a, b) => a.id - b.id)
  }, [events, w, rev])
}

// ───────── words
export const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en')} ${n === 1 ? one : many}`
/** "spring of year 212", for use inside a sentence. */
export const inDate = (tick: number): string => formatDate(tick).replace(',', ' of').toLowerCase()
export const inYear = (tick: number): string => `year ${Math.floor(tick / 4).toLocaleString('en')}`
export const lasting = (ticks: number): string => (ticks < 4 ? plural(Math.max(1, ticks), 'season') : plural(Math.floor(ticks / 4), 'year'))
export const lower = (s: string): string => s.replaceAll('_', ' ')
export const sentence = (s: string): string => { const t = s.trim(); return t === '' || /[.!?…]$/.test(t) ? t : `${t}.` }
export const coords = (w: World, cell: number): string => {
  const g = w.planet.grid, deg = (v: number): number => Math.round((Math.abs(v) * 180) / Math.PI)
  return `${deg(g.lat[cell]!)}° ${g.lat[cell]! < 0 ? 'S' : 'N'}, ${deg(g.lon[cell]!)}° ${g.lon[cell]! < 0 ? 'W' : 'E'}`
}
/** A, B and C, for nodes. */
export const Series = ({ items }: { items: ReactNode[] }) => (
  <>{items.map((x, i) => <Fragment key={i}>{i === 0 ? '' : i === items.length - 1 ? ' and ' : ', '}{x}</Fragment>)}</>
)

// ───────── places and people
export function nearestSettlement(w: World, cell: number): { s: Settlement; km: number } | null {
  let best: Settlement | null = null, km = Infinity
  for (const s of w.settlements) if (s.endedTick < 0) { const d = distanceKm(w.planet, s.cell, cell); if (d < km) { km = d; best = s } }
  return best && { s: best, km }
}
/** What to call a cell: its settlement, a named feature, a neighbouring settlement, or coordinates. */
export function placeName(w: World, cell: number): string {
  const here = w.settlements.get(w.planet.settlementAt[cell]!)
  if (here) return here.name
  const feature = w.planet.features.find((f) => f.cell === cell && f.name !== '')
  if (feature) return feature.name
  const near = nearestSettlement(w, cell)
  if (near && near.km < 300) return `${isLand(w.planet, cell) ? 'Land' : 'Water'} ${Math.max(1, Math.round(near.km))} km from ${near.s.name}`
  return coords(w, cell)
}
/** Moves the camera, bringing the planet back on screen when another view is open. */
export function flyTo(cell: number, level: 'globe' | 'surface' = 'surface'): void {
  if (getState().view !== 'observe') actions.open('observe')
  actions.flyTo(cell, level)
}
export const FlyButton = ({ cell, name }: { cell: number; name: string }) => (
  <button type="button" className="wv-fly" aria-label={`Fly to ${name}`} onClick={() => flyTo(cell)}>Fly there</button>
)
/** A place with its own record on the left and the camera move on the right. */
export function PlaceLine({ w, cell, name, children }: { w: World; cell: number; name?: string; children?: ReactNode }) {
  if (cell < 0 || cell >= w.planet.grid.count) return null
  const label = name || placeName(w, cell)
  const settlement = w.planet.settlementAt[cell]!
  return (
    <div className="wv-place">
      <div>
        <EntityLink to={settlement && !name ? { kind: 'settlement', id: settlement } : { kind: 'cell', id: cell }}>{label}</EntityLink>
        {children && <p>{children}</p>}
      </div>
      <FlyButton cell={cell} name={label} />
    </div>
  )
}
export const CivLink = ({ w, id }: { w: World; id: number }) => {
  const c = w.civs.get(id)
  return c ? <EntityLink to={{ kind: 'civ', id }}>{c.name}</EntityLink> : <>an unrecorded polity</>
}
export const SettlementLink = ({ w, id }: { w: World; id: number }) => {
  const s = w.settlements.get(id)
  return s ? <EntityLink to={{ kind: 'settlement', id }}>{s.name}</EntityLink> : <>a settlement no longer on record</>
}

const records = new Map<string, Promise<PersonRecord | null>>()
/** The permanent record of someone who has died, fetched once. Null for the living, while it is being read and when there is none. */
export function useRecord(w: World, id: number): PersonRecord | null {
  const living = id <= 0 || w.people.row(id) >= 0
  const gone = living ? undefined : w.history.pendingDead.find((p) => p.id === id)
  const [found, setFound] = useState<PersonRecord | null>(null)
  // In a private copy the same person can die at another time.
  const key = `${w.meta.id}/${useStore((s) => s.mode)}/${id}`
  const wanted = !living && !gone
  useEffect(() => {
    if (!wanted) return
    let live = true
    if (!records.has(key)) records.set(key, findPerson(id).catch(() => null))
    void records.get(key)!.then((r) => {
      if (!r) records.delete(key)
      else if (live) setFound(r)
    })
    return () => { live = false }
  }, [id, wanted, key])
  return gone ?? (wanted && found?.id === id ? found : null)
}
/** Living people come from the world; the dead from their permanent record. */
export function PersonLink({ w, id, name }: { w: World; id: number; /** What a list already knows. */ name?: string }) {
  const row = w.people.row(id), record = useRecord(w, name ? 0 : id)
  return <EntityLink to={{ kind: 'person', id }}>{row >= 0 ? w.people.fullName(row) : name || (record ? `${record.given} ${record.family}`.trim() : `Person ${id}`)}</EntityLink>
}

// ───────── layout
export const Head = ({ title, children }: { title: string; children?: ReactNode }) => (
  <header className="wv-head"><h2>{title}</h2>{children && <p>{children}</p>}</header>
)
export const Prose = ({ children }: { children: string }) => <p className="wv-prose">{sentence(children)}</p>
/** Paragraph entries under a small heading, skipping the ones that have no text. */
export const Entries = ({ items }: { items: [title: string, text: ReactNode][] }) => (
  <dl className="wv-entries">{items.filter(([, t]) => t !== '' && t !== null).map(([k, t]) => <div key={k}><dt>{k}</dt><dd>{t}</dd></div>)}</dl>
)
/** Shows the first few items and lets the reader ask for the rest, at most 60 more at a time. */
export function More<T>({ items, first = 5, noun, className, render }: { items: readonly T[]; first?: number; noun: string; className?: string; render: (x: T, i: number) => ReactNode }) {
  const [shown, setShown] = useState(first)
  const left = items.length - shown
  return (
    <>
      <ul className={cx('wv-list', className)}>{items.slice(0, shown).map((x, i) => <li key={i}>{render(x, i)}</li>)}</ul>
      {left > 0 && <Button tone="quiet" className="wv-more" onClick={() => setShown(shown + Math.min(60, left))}>{left <= 60 ? `Show all ${items.length.toLocaleString('en')} ${noun}` : `Show 60 more ${noun}`}</Button>}
      {left <= 0 && items.length > first && <Button tone="quiet" className="wv-more" onClick={() => setShown(first)}>Show fewer {noun}</Button>}
    </>
  )
}
/** A position between two named poles. `value` and `mark` are 0..1; `mark` is a comparison tick. */
export function Scale({ name, left, right, value, mark, text }: { name: string; left: string; right: string; value: number; mark?: number; text?: string }) {
  const v = Math.max(0, Math.min(1, value)), pct = Math.round(v * 100)
  const lean = v > 0.56 ? right : v < 0.44 ? left : ''
  return (
    <div className="wv-scale" role="meter" aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}
      aria-valuetext={text ?? (lean ? `${Math.abs(v - 0.5) > 0.25 ? 'strongly' : 'leans'} ${lean.toLowerCase()}, ${pct} of 100` : `balanced between ${left.toLowerCase()} and ${right.toLowerCase()}`)}>
      <span data-on={v < 0.44 || undefined}>{left}</span>
      <i>{mark !== undefined && <s style={{ left: `${Math.max(0, Math.min(1, mark)) * 100}%` }} />}<b style={{ left: `${pct}%` }} /></i>
      <span data-on={v > 0.56 || undefined}>{right}</span>
    </div>
  )
}
/** A stretch lo..hi on a fixed axis with an optional marker, all in one unit. */
export function RangeBar({ lo, hi, min, max, mark, unit, label }: { lo: number; hi: number; min: number; max: number; mark?: number; unit: string; label: string }) {
  const at = (v: number): number => (Math.max(min, Math.min(max, v)) - min) / (max - min) * 100
  const show = (v: number): string => `${v.toFixed(0).replace('-0', '0').replace('-', '−')} ${unit}`
  const a = at(lo), b = at(hi)
  return (
    <div className="wv-range" role="img" aria-label={label}>
      <div><i style={{ left: `${a}%`, width: `${Math.max(1, b - a)}%` }} />{mark !== undefined && <b style={{ left: `${at(mark)}%` }} />}</div>
      <p><span style={{ left: `${Math.max(4, a)}%` }}>{show(lo)}</span>{b - a > 14 && <span style={{ left: `${Math.min(96, b)}%` }}>{show(hi)}</span>}</p>
    </div>
  )
}
export const Swatch = ({ color, label }: { color: string; label: string }) => <span className="wv-swatch"><i style={{ background: color }} />{label}</span>

// ───────── who and where
type PersonColumn = 'religion' | 'language' | 'culture' | 'ideology' | 'infection'
export interface Spread { total: number; places: [Settlement, number][]; polities: [Civ | null, count: number, population: number][] }
/** Counts living people by a column of the people store, grouped by home and by polity. */
export function spreadOf(w: World, column: PersonColumn, id: number): Spread {
  const p = w.people, col = p[column]
  const by = new Map<number, number>(), pop = new Map<number, number>()
  let total = 0
  for (let r = 0; r < p.count; r++) {
    if (p.dead[r]) continue
    const s = p.settlement[r]!
    pop.set(s, (pop.get(s) ?? 0) + 1)
    if (col[r] === id) { total++; by.set(s, (by.get(s) ?? 0) + 1) }
  }
  const civs = new Map<number, [number, number]>()
  for (const [sid, n] of pop) {
    const c = w.settlements.get(sid)?.civId ?? 0, at = civs.get(c) ?? [0, 0]
    civs.set(c, [at[0] + (by.get(sid) ?? 0), at[1] + n])
  }
  const places = [...by].flatMap(([sid, n]) => { const s = w.settlements.get(sid); return s ? [[s, n] as [Settlement, number]] : [] })
  return {
    total,
    places: places.sort((a, b) => b[1] - a[1]),
    polities: [...civs].filter(([, [n]]) => n > 0).map(([c, [n, all]]): Spread['polities'][number] => [w.civs.get(c) ?? null, n, all]).sort((a, b) => b[1] - a[1]),
  }
}
export const useSpread = (w: World, rev: number, column: PersonColumn, id: number): Spread => useMemo(() => spreadOf(w, column, id), [w, rev, column, id])

/** Bars of part within whole: bright is the counted group, faint is everyone who lives there. */
export function SpreadBars({ spread, noun, none }: { spread: Spread; noun: string; none: string }) {
  const hasCivs = spread.polities.some(([c]) => c)
  const [by, setBy] = useState<'polity' | 'settlement'>('polity')
  if (spread.total === 0) return <Empty>{none}</Empty>
  const polity = hasCivs && by === 'polity'
  const rows: { key: number; to: Selection | null; name: string; n: number; all: number }[] = polity
    ? spread.polities.map(([c, n, all]) => ({ key: c?.id ?? 0, to: c && { kind: 'civ', id: c.id }, name: c?.name ?? 'No polity', n, all }))
    : spread.places.map(([s, n]) => ({ key: s.id, to: { kind: 'settlement', id: s.id }, name: s.name, n, all: Math.max(n, s.population) }))
  const max = Math.max(...rows.map((r) => r.all))
  return (
    <>
      {hasCivs && <Tabs label={`Group ${noun} by`} value={by} onChange={setBy} tabs={[{ id: 'polity', label: 'By polity' }, { id: 'settlement', label: 'By settlement' }]} />}
      <More key={by} items={rows} first={6} noun={polity ? 'polities' : 'settlements'} className="wv-spread" render={(r) => (
        <>
          <span>{r.to ? <EntityLink to={r.to}>{r.name}</EntityLink> : r.name}</span>
          <span>{r.n.toLocaleString('en')} of {r.all.toLocaleString('en')}</span>
          <i aria-hidden="true"><s style={{ width: `${(r.all / max) * 100}%` }} /><b style={{ width: `${(r.n / max) * 100}%` }} /></i>
        </>
      )} />
      <p className="k-note">Bright: {noun}. Faint: everyone who lives there.</p>
    </>
  )
}

// ───────── descent
export interface Branch { id: number; parentId: number; name: string; from: number; /** -1 while alive */ to: number; size: number }
const ROW = 28
/** Family tree on a time axis: a line starts where its parent split and stops where it died out. */
export function Lineage({ items, id, kind, now, alone, sizeOf }: { items: readonly Branch[]; id: number; kind: Selection['kind']; now: number; alone: string; sizeOf: string }) {
  const [all, setAll] = useState(false)
  const tree = useMemo(() => {
    const byId = new Map(items.map((x) => [x.id, x]))
    const kids = new Map<number, Branch[]>()
    for (const x of items) if (byId.has(x.parentId)) { const xs = kids.get(x.parentId); if (xs) xs.push(x); else kids.set(x.parentId, [x]) }
    const line = new Set<number>()
    let root = byId.get(id)!
    for (let x: Branch | undefined = root; x && !line.has(x.id); x = byId.get(x.parentId)) { line.add(x.id); root = x }
    const order: { x: Branch; depth: number }[] = []
    const seen = new Set<number>()
    const walk = (x: Branch, depth: number): void => {
      if (seen.has(x.id)) return
      seen.add(x.id)
      order.push({ x, depth })
      for (const k of (kids.get(x.id) ?? []).sort((a, b) => a.from - b.from)) walk(k, depth + 1)
    }
    walk(root, 0)
    // The own line of descent first, then children, siblings, and the rest by age.
    const parent = byId.get(id)!.parentId
    const rank = ({ x }: { x: Branch }): number => (line.has(x.id) ? 0 : x.parentId === id ? 1 : x.parentId === parent ? 2 : 3)
    const near = new Set([...order].sort((a, b) => rank(a) - rank(b) || a.depth - b.depth).slice(0, 14).map((o) => o.x.id))
    return { order, near }
  }, [items, id])
  if (tree.order.length < 2) return <Empty>{alone}</Empty>
  const rows = all ? tree.order.slice(0, 200) : tree.order.filter((o) => tree.near.has(o.x.id))
  const at = new Map(rows.map((o, i) => [o.x.id, i]))
  const t0 = rows[0]!.x.from, span = Math.max(1, now - t0)
  const px = (t: number): number => ((t - t0) / span) * 100
  return (
    <>
      <ol className="wv-line" style={{ ['--row' as string]: `${ROW}px` }}>
        {rows.map(({ x }, i) => {
          const up = at.get(x.parentId), end = x.to < 0 ? now : x.to
          return (
            <li key={x.id} data-now={x.id === id || undefined} data-gone={x.to >= 0 || undefined}>
              {x.id === id ? <strong aria-current="true">{x.name}</strong> : <EntityLink to={{ kind, id: x.id } as Selection}>{x.name}</EntityLink>}
              <span className="wv-line-track" role="img" aria-label={`${inYear(x.from)} to ${x.to < 0 ? 'today' : inYear(x.to)}`}>
                {up !== undefined && <s style={{ left: `${px(x.from)}%`, height: (i - up) * ROW, bottom: '50%' }} />}
                <i style={{ left: `${px(x.from)}%`, width: `${Math.max(0.6, px(end) - px(x.from))}%` }} />
              </span>
              <span>{x.to < 0 ? formatNumber(x.size) : 'ended'}</span>
            </li>
          )
        })}
      </ol>
      <p className="wv-axis" aria-hidden="true"><span>Year {Math.floor(t0 / 4).toLocaleString('en')}</span><span>Year {Math.floor(now / 4).toLocaleString('en')}</span></p>
      <p className="k-note">Numbers count {sizeOf}.</p>
      {rows.length < tree.order.length && !all && <Button tone="quiet" className="wv-more" onClick={() => setAll(true)}>Show all {tree.order.length} branches</Button>}
      {all && tree.order.length > 200 && <p className="k-note">The first 200 of {tree.order.length} branches are shown.</p>}
    </>
  )
}
/** Cached branch list for a table of things that descend from one another. */
export const useBranches = <T extends { id: number; parentId: number; name: string }>(items: Iterable<T>, rev: number, map: (x: T) => { from: number; to: number; size: number }): Branch[] =>
  useMemo(() => Array.from(items, (x) => ({ id: x.id, parentId: x.parentId, name: x.name, ...map(x) })), [items, rev])

export const depthOrHeight = (w: World, cell: number): string => {
  const m = Math.round(altitude(w.planet, cell))
  return m < 0 ? `${(-m).toLocaleString('en')} m below the sea surface` : `${m.toLocaleString('en')} m above the sea`
}
