import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import './directory.css'
import { cx } from '../ui/kit.tsx'

export const ROW_HEIGHT = 44
const OVERSCAN = 8

export type Sort = { by: string; dir: 1 | -1 }
export interface Column<T> {
  id: string
  label: string
  /** Shown after the label when the label alone does not say it. */
  unit?: string
  /** CSS grid track. */
  track: string
  /** The column appears when the list is at least this wide (px). */
  from?: number
  end?: boolean
  /** Sort key. Columns without one cannot be sorted. */
  value?: (row: T) => number | string
  /** Direction of the first click. */
  first?: 1 | -1
  cell: (row: T) => ReactNode
  /** Replaces the sort button, for example with a time scale. */
  head?: ReactNode
}

/** Width of an element, followed while it changes. */
export function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setWidth(el.clientWidth)
    const seen = new ResizeObserver(() => setWidth(el.clientWidth))
    seen.observe(el)
    return () => seen.disconnect()
  }, [ref])
  return width
}

export const compareValues = (a: number | string, b: number | string): number => (a < b ? -1 : a > b ? 1 : 0)

/** Rows in the order of one column. Sort keys are read once per row, so 9,000 people stay cheap. */
export function sorted<T>(rows: readonly T[], columns: readonly Column<T>[], sort: Sort): T[] {
  const value = columns.find((c) => c.id === sort.by)?.value
  if (!value) return [...rows]
  return rows.map((row, i) => ({ row, i, key: value(row) })).sort((a, b) => compareValues(a.key, b.key) * sort.dir || a.i - b.i).map((x) => x.row)
}

export interface IndexProps<T> {
  label: string
  rows: readonly T[]
  columns: readonly Column<T>[]
  rowKey: (row: T) => number
  name: (row: T) => string
  /** Second line under the name when columns are hidden. */
  detail: (row: T) => string
  /** Indentation steps for lists grouped by descent. */
  depth?: (row: T) => number
  swatch?: (row: T) => string
  selected: number | null
  onSelect: (row: T) => void
  sort: Sort
  onSort: (sort: Sort) => void
  scroller: RefObject<HTMLElement | null>
}

/**
 * Sortable table that renders only the rows on screen. It scrolls with `scroller`,
 * so the heading and filters above it scroll away and the column heads stay.
 */
export function Index<T>({ label, rows, columns, rowKey, name, detail, depth, swatch, selected, onSelect, sort, onSort, scroller }: IndexProps<T>) {
  const body = useRef<HTMLDivElement>(null)
  const head = useRef<HTMLDivElement>(null)
  const width = useWidth(body)
  const [first, setFirst] = useState(0)
  const [visible, setVisible] = useState(24)
  const focusNext = useRef(-1)

  const measure = useCallback(() => {
    const s = scroller.current, b = body.current
    if (!s || !b) return
    const top = s.getBoundingClientRect().top - b.getBoundingClientRect().top
    setFirst(Math.max(0, Math.floor(top / ROW_HEIGHT) - OVERSCAN))
    setVisible(Math.ceil(s.clientHeight / ROW_HEIGHT) + OVERSCAN * 2)
  }, [scroller])
  useLayoutEffect(measure, [measure, rows, width])
  useEffect(() => {
    const s = scroller.current
    s?.addEventListener('scroll', measure, { passive: true })
    return () => s?.removeEventListener('scroll', measure)
  }, [measure, scroller])
  useEffect(() => {
    if (focusNext.current < 0) return
    body.current?.querySelector<HTMLElement>(`[data-i="${focusNext.current}"]`)?.focus({ preventScroll: true })
    focusNext.current = -1
  })

  /** Moves the keyboard focus to a row that may not be rendered yet. */
  const goTo = (i: number): void => {
    const s = scroller.current, b = body.current
    if (!s || !b || !rows.length) return
    const at = Math.max(0, Math.min(rows.length - 1, i))
    const frame = s.getBoundingClientRect()
    const y = b.getBoundingClientRect().top - frame.top + at * ROW_HEIGHT
    const above = y - (head.current?.offsetHeight ?? 0), below = y + ROW_HEIGHT - s.clientHeight
    if (above < 0) s.scrollTop += above
    else if (below > 0) s.scrollTop += below
    const mounted = b.querySelector<HTMLElement>(`[data-i="${at}"]`)
    if (mounted) mounted.focus({ preventScroll: true })
    else { focusNext.current = at; measure() }
  }

  // On phones: the name, and whichever measure the list is ordered by.
  const narrow = width < 520
  const always = columns.filter((c) => !c.from)
  const measureShown = columns.find((c, i) => i > 0 && c.id === sort.by) ?? always.at(-1)!
  const shown = narrow ? [columns[0]!, measureShown] : columns.filter((c) => width >= (c.from ?? 0))
  const template = narrow ? 'minmax(0, 1fr) max-content' : shown.map((c) => c.track).join(' ')
  const end = Math.min(rows.length, first + visible)
  const rendered: ReactNode[] = []
  for (let i = Math.min(first, end); i < end; i++) {
    const row = rows[i]!
    const key = rowKey(row)
    rendered.push(
      <div key={key} role="row" aria-rowindex={i + 2} className="dir-row" data-on={key === selected || undefined} style={{ top: i * ROW_HEIGHT, gridTemplateColumns: template }}>
        {shown.map((c, k) => k === 0
          ? (
            <span key={c.id} role="cell" className="dir-first" style={depth ? { paddingLeft: Math.min(6, depth(row)) * 14 } : undefined}>
              {swatch && <i className="dir-swatch" style={{ background: swatch(row) }} />}
              <button type="button" className="dir-name" data-i={i} aria-current={key === selected || undefined} onClick={() => onSelect(row)}>
                <span>{name(row)}</span>{narrow && <small>{detail(row)}</small>}
              </button>
            </span>
          )
          : <span key={c.id} role="cell" className={cx('dir-cell', c.end && 'dir-end')}>{c.cell(row)}</span>)}
      </div>,
    )
  }

  return (
    <div role="table" aria-label={label} aria-rowcount={rows.length + 1} className="dir-table">
      <div role="row" aria-rowindex={1} className="dir-head" ref={head} style={{ gridTemplateColumns: template }}>
        {shown.map((c) => (
          <span key={c.id} role="columnheader" className={cx(c.end && 'dir-end')} aria-sort={sort.by === c.id ? (sort.dir > 0 ? 'ascending' : 'descending') : c.value ? 'none' : undefined}>
            {c.head ?? (c.value
              ? (
                <button type="button" data-on={sort.by === c.id || undefined} onClick={() => onSort({ by: c.id, dir: sort.by === c.id ? (sort.dir > 0 ? -1 : 1) : (c.first ?? -1) })}>
                  {c.label}{c.unit && `, ${c.unit}`}
                  {sort.by === c.id && <svg viewBox="0 0 8 5" width="8" height="5" aria-hidden="true"><path d={sort.dir > 0 ? 'M0 5 4 0 8 5z' : 'M0 0 4 5 8 0z'} fill="currentColor" /></svg>}
                </button>
              )
              : c.label)}
          </span>
        ))}
      </div>
      <div ref={body} role="rowgroup" className="dir-body" style={{ height: rows.length * ROW_HEIGHT }} onKeyDown={(e) => {
        const i = Number((e.target as HTMLElement).dataset['i'] ?? NaN)
        if (Number.isNaN(i)) return
        const page = Math.max(1, Math.floor((scroller.current?.clientHeight ?? 400) / ROW_HEIGHT) - 2)
        const to = { ArrowDown: i + 1, ArrowUp: i - 1, PageDown: i + page, PageUp: i - page, Home: 0, End: rows.length - 1 }[e.key]
        if (to === undefined) return
        e.preventDefault()
        goTo(to)
      }}>
        {rendered}
      </div>
    </div>
  )
}

export interface Descent { depth: number; /** Vertical lines crossing this row, as ticks. */ through: number[]; /** Children that branch off below. */ branches: number[]; /** Joins its parent above. */ joined: boolean }

/** Parents before children, siblings in the order given, with the connector lines each row must draw. */
export function byDescent<T extends { id: number; parentId: number }>(items: readonly T[], from: (x: T) => number): { rows: T[]; info: Map<number, Descent> } {
  const ids = new Set(items.map((x) => x.id))
  const children = new Map<number, T[]>()
  const roots: T[] = []
  for (const x of items) {
    if (!ids.has(x.parentId) || x.parentId === x.id) { roots.push(x); continue }
    const list = children.get(x.parentId)
    if (list) list.push(x)
    else children.set(x.parentId, [x])
  }
  const rows: T[] = []
  const info = new Map<number, Descent>()
  const visit = (x: T, depth: number): void => {
    if (info.has(x.id)) return
    const kids = children.get(x.id) ?? []
    info.set(x.id, { depth, through: [], branches: kids.map(from), joined: depth > 0 })
    const at = rows.push(x) - 1
    for (const kid of kids) {
      // The connector to this child passes every row placed since the parent.
      for (let i = at + 1; i < rows.length; i++) info.get(rows[i]!.id)!.through.push(from(kid))
      visit(kid, depth + 1)
    }
  }
  for (const r of roots) visit(r, 0)
  return { rows, info }
}

/** When something existed, on a scale from genesis to now, with branches when the list is grouped by descent. */
export function Lifespan({ from, to, now, descent }: { from: number; to: number; now: number; descent?: Descent }) {
  const x = (tick: number): number => (Math.max(0, tick) / Math.max(1, now)) * 100
  const mid = ROW_HEIGHT / 2
  const ended = to >= 0
  return (
    <svg className="dir-span" viewBox={`0 0 100 ${ROW_HEIGHT}`} preserveAspectRatio="none" height={ROW_HEIGHT} role="img" aria-label={`Year ${Math.floor(from / 4)} to ${ended ? `year ${Math.floor(to / 4)}` : 'now'}`}>
      {descent?.through.map((t, i) => <path key={`t${i}`} className="dir-link" d={`M${x(t)} 0V${ROW_HEIGHT}`} />)}
      {descent?.branches.map((t, i) => <path key={`b${i}`} className="dir-link" d={`M${x(t)} ${mid}V${ROW_HEIGHT}`} />)}
      {descent?.joined && <path className="dir-link" d={`M${x(from)} 0V${mid}`} />}
      <path className="dir-life" data-ended={ended || undefined} d={`M${x(from)} ${mid}H${Math.max(x(ended ? to : now), x(from) + 0.4)}${ended ? `M${x(to)} ${mid - 4}v8` : ''}`} />
    </svg>
  )
}
