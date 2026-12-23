import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { EVENT_BLOCK } from '../../sim/persist/layout.ts'
import type { World } from '../../sim/types.ts'
import { actions, useStore } from '../state/store.ts'
import { loadEvents } from '../state/data.ts'
import { Button, Empty, Field } from '../ui/kit.tsx'
import { nameOf } from '../shell/entity.ts'
import { FAMILIES, FamilyMark, IMPORTANCE, familyLabel, familyOf } from './timeline/kinds.tsx'
import type { EventFamily } from './timeline/kinds.tsx'
import { cellOf, coverageStart, eventsShown, feedRows, placeOf, rowAt, rowOffsets } from './timeline/feedModel.ts'
import type { FeedRow } from './timeline/feedModel.ts'
import './feed.css'

const SEASON = ['Spring', 'Summer', 'Autumn', 'Winter']
const yearText = (tick: number): string => Math.floor(tick / 4).toLocaleString('en')

/** Everything that has happened, newest first. Fills its container; scrolls inside itself. */
export function EventFeed() {
  const world = useStore((s) => s.world)
  return world ? <Feed key={world.meta.id} world={world} /> : <Empty>Events appear here once a world has loaded.</Empty>
}

function Feed({ world }: { world: World }) {
  const rev = useStore((s) => s.rev)
  const loaded = useStore((s) => s.events)
  const manifest = useStore((s) => s.manifest)
  const selection = useStore((s) => s.selection)
  const follow = useStore((s) => s.follow)
  const [show, setShow] = useState<EventFamily | 'all' | 'followed'>('all')
  const about = show === 'followed' ? follow : null, family = show === 'followed' ? 'all' : show
  const [chosen, setChosen] = useState<number | null>(null)
  // Births and deaths are mostly routine, so that filter starts one level lower. So does the life of one person.
  const least = chosen ?? (family === 'life' || about?.kind === 'person' ? 0 : 1)
  const open = selection?.kind === 'event' ? selection.id : 0

  const events = useDeferredValue(useMemo(() => eventsShown(world, loaded), [world, rev, loaded]))
  const rows = useMemo(() => feedRows(events, family, least, about), [events, family, least, about?.kind, about?.id])
  const tops = useMemo(() => rowOffsets(rows, open), [rows, open])
  const newest = events.at(-1)?.id ?? 0

  // ── window
  const list = useRef<HTMLDivElement>(null)
  const [port, setPort] = useState({ top: 0, height: 480 })
  const reading = useRef(false)
  const [seen, setSeen] = useState(newest)
  const anchor = useRef<{ key: string; offset: number } | null>(null)
  const measure = (): void => {
    const el = list.current
    if (!el) return
    setPort((p) => (p.top === el.scrollTop && p.height === el.clientHeight ? p : { top: el.scrollTop, height: el.clientHeight }))
    const i = rowAt(tops, el.scrollTop)
    anchor.current = rows[i] ? { key: rows[i].key, offset: el.scrollTop - tops[i]! } : null
    if (el.scrollTop < 4 && !reading.current) setSeen(newest)
  }
  const latest = useRef(measure)
  latest.current = measure
  useEffect(() => {
    const size = new ResizeObserver(() => latest.current())
    size.observe(list.current!)
    return () => size.disconnect()
  }, [])
  // Rows arriving above the reader must not move what is being read.
  useLayoutEffect(() => {
    const el = list.current!, a = anchor.current
    if (a && (el.scrollTop > 3 || reading.current)) {
      const i = rows.findIndex((r) => r.key === a.key)
      if (i >= 0) el.scrollTop = tops[i]! + a.offset
    }
    measure()
  }, [rows, tops])
  const toTop = (): void => { reading.current = false; anchor.current = null; list.current!.scrollTop = 0; setSeen(newest); measure() }
  const filter = (next: () => void): void => { next(); anchor.current = null; list.current!.scrollTop = 0; setSeen(newest) }
  const unseen = useMemo(() => {
    let n = 0
    for (const r of rows) { if (r.kind === 'event') { if (r.event.id <= seen) break; n++ } }
    return n
  }, [rows, seen])

  // ── older events
  const [loading, setLoading] = useState(false)
  /** Result of the last attempt, valid while coverage still ends at the same event. */
  const [note, setNote] = useState<{ at: number; text: string; final: boolean } | null>(null)
  const own = manifest?.worldId === world.meta.id
  const start = useMemo(() => coverageStart(events), [events])
  const oldest = events[start]?.id ?? 0
  const told = note?.at === oldest ? note : null
  /** Older blocks were dropped to save space, so nothing below this id can be complete. */
  const pruned = own && start >= 0 && oldest <= manifest!.events.oldestFullBlock * EVENT_BLOCK
  const older = async (beforeTick: number): Promise<void> => {
    setLoading(true)
    setNote(null)
    const had = new Set(events.map((e) => e.id))
    try {
      // Widen the window until something turns up or history begins.
      for (let years = 25, to = beforeTick; to > 0; years *= 2) {
        const from = Math.max(0, to - years * 4)
        if ((await loadEvents(from, to)).some((e) => e.id < oldest && !had.has(e.id))) return
        to = from
      }
      setNote({ at: oldest, text: 'No smaller events are stored for the years before this.', final: true })
    } catch (e) {
      setNote({ at: oldest, text: `Older events could not be loaded: ${e instanceof Error ? e.message : String(e)}`, final: false })
    } finally { setLoading(false) }
  }

  // ── keyboard: arrows move between events, also beyond the rendered window
  const [active, setActive] = useState('')
  const wantFocus = useRef(false)
  const first = rowAt(tops, port.top - 200), final = Math.min(rows.length - 1, rowAt(tops, port.top + port.height + 200))
  const shown = rows.slice(first, final + 1)
  const stop = shown.some((r) => r.key === active) ? active : shown.find((r) => r.kind === 'event')?.key
  const onKeyDown = (e: KeyboardEvent): void => {
    const dir = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (!dir) return
    e.preventDefault()
    let i = rows.findIndex((r) => r.key === stop) + dir
    while (rows[i] && rows[i]!.kind !== 'event') i += dir
    if (!rows[i]) return
    const el = list.current!
    if (tops[i]! < el.scrollTop + 40) el.scrollTop = tops[i]! - 40
    else if (tops[i + 1]! > el.scrollTop + el.clientHeight) el.scrollTop = tops[i + 1]! - el.clientHeight
    wantFocus.current = true
    setActive(rows[i]!.key)
  }
  useEffect(() => {
    if (!wantFocus.current) return
    const b = list.current!.querySelector<HTMLButtonElement>(`[data-key="${active}"]`)
    if (b) { wantFocus.current = false; b.focus({ preventScroll: true }) }
  })

  const renderRow = (r: FeedRow, i: number) => {
    const style = { top: tops[i]!, height: tops[i + 1]! - tops[i]! }
    if (r.kind === 'year') return <h3 key={r.key} className="feed-year" style={style}>Year {r.year.toLocaleString('en')}</h3>
    if (r.kind === 'gap') return (
      <div key={r.key} className="feed-gap" style={style}>
        <p>{told?.text ?? (pruned ? 'Smaller events before this were cleared to save space. Major ones are kept.' : `Before year ${yearText(r.beforeTick)}, smaller events may be missing here.`)}</p>
        {!told?.final && !pruned && <Button className="feed-small" disabled={loading} onClick={() => void older(r.beforeTick)}>{loading ? 'Loading older events' : told ? 'Try again' : 'Load older events'}</Button>}
      </div>
    )
    const e = r.event, f = familyOf(e.type), place = placeOf(world, e), on = e.id === open, cell = cellOf(world, e)
    return (
      <div key={r.key} className="feed-event" data-open={on || undefined} style={style}>
        <button type="button" data-key={r.key} tabIndex={r.key === stop ? 0 : -1} aria-pressed={on} data-major={e.importance >= 4 || undefined} title={e.title} onFocus={() => setActive(r.key)} onClick={() => actions.select({ kind: 'event', id: e.id })}>
          <FamilyMark family={f} /><span className="feed-title">{e.title}</span>{place && <span className="feed-place">{place}</span>}
        </button>
        {on && (
          <p>
            <span>{familyLabel(f)}, {IMPORTANCE[e.importance]!.toLowerCase()}. {SEASON[e.tick % 4]}.</span>
            {cell >= 0 && <Button className="feed-small" onClick={() => actions.flyTo(cell)}>Fly to {place || 'this place'}</Button>}
          </p>
        )}
      </div>
    )
  }

  // The year being read stays visible while its heading has scrolled away.
  let heading: number | null = null
  for (let i = rowAt(tops, port.top); i >= 0 && rows.length > 0; i--) { const r = rows[i]!; if (r.kind === 'gap') break; if (r.kind === 'year') { heading = tops[i]! < port.top ? r.year : null; break } }

  return (
    <section className="feed" aria-label="Events">
      <div className="feed-filters">
        <Field label="Show">
          <select value={about ? 'followed' : family} onChange={(e) => filter(() => setShow(e.target.value as typeof show))}>
            <option value="all">All events</option>
            {follow && <option value="followed">Only {nameOf(world, loaded, follow) ?? 'whom you follow'}</option>}
            {FAMILIES.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
          </select>
        </Field>
        <Field label="Importance">
          <select value={least} onChange={(e) => filter(() => setChosen(Number(e.target.value)))}>
            {IMPORTANCE.map((label, i) => <option key={label} value={i}>{i === 0 ? 'Everything' : i === 5 ? label : `${label} and up`}</option>)}
          </select>
        </Field>
      </div>
      <div className="feed-body">
        {(heading !== null || unseen > 0) && (
          <div className="feed-year feed-stuck">
            <span aria-hidden="true">{heading !== null && `Year ${heading.toLocaleString('en')}`}</span>
            {unseen > 0 && <button type="button" className="feed-new" onClick={toTop}>Show {unseen.toLocaleString('en')} new {unseen === 1 ? 'event' : 'events'}</button>}
          </div>
        )}
        <div className="feed-list" ref={list} onScroll={measure} onKeyDown={onKeyDown} tabIndex={-1}
          onPointerEnter={() => { reading.current = true }} onPointerLeave={() => { reading.current = false; measure() }} onFocus={() => { reading.current = true }} onBlur={() => { reading.current = false }}>
          {rows.length === 0
            ? <Empty>{events.length === 0 ? 'Nothing has been recorded in this world yet.' : about ? `None of the loaded events names ${nameOf(world, loaded, about) ?? 'whom you follow'}.` : 'None of the loaded events match these filters.'}</Empty>
            : <div style={{ height: tops[rows.length]! }}>{shown.map((r, k) => renderRow(r, first + k))}</div>}
        </div>
      </div>
    </section>
  )
}
