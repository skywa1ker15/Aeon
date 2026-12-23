import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { cx, Empty, formatNumber, LineChart } from '../../ui/kit.tsx'
import type { Line } from '../../ui/kit.tsx'
import { useLens, WORLD, yearOf } from './lens.tsx'

/** One figure with its heading. `span` counts columns out of twelve on wide screens. */
export function Block({ title, say, span = 6, worldOnly = false, children }: { title: string; say?: ReactNode; span?: 4 | 5 | 6 | 7 | 8 | 12; worldOnly?: boolean; children?: ReactNode }) {
  const scoped = useLens().scope !== WORLD
  return (
    <section className="ms-block" data-span={span}>
      <h3>{title}</h3>
      {say && <p className="ms-say">{say}</p>}
      {worldOnly && scoped && <p className="ms-scope-note">This record is kept for the whole world only.</p>}
      {children}
    </section>
  )
}

/** Large figures that need no chart. */
export const Facts = ({ facts }: { facts: [value: string, label: string][] }) => (
  <dl className="ms-facts">{facts.map(([v, l]) => <div key={l}><dt>{l}</dt><dd>{v}</dd></div>)}</dl>
)

export interface Column<T> { head: string; cell: (row: T) => ReactNode; /** Right-aligned figures. */ num?: boolean; /** Dropped on narrow screens. */ wide?: boolean }
/** Table that shows `page` rows at a time, so long lists never render whole. */
export function Table<T>({ caption, cols, rows, keyOf, page = 10, unit }: { caption: string; cols: Column<T>[]; rows: readonly T[]; keyOf: (row: T, i: number) => string | number; page?: number; /** Plural noun for the "show more" button. */ unit: string }) {
  const [shown, setShown] = useState(page)
  const rest = rows.length - shown
  return (
    <div className="ms-table">
      <table>
        <caption className="ms-hidden">{caption}</caption>
        <thead><tr>{cols.map((c) => <th key={c.head} scope="col" className={cx(c.num && 'ms-num', c.wide && 'ms-wide')}>{c.head}</th>)}</tr></thead>
        <tbody>{rows.slice(0, shown).map((r, i) => <tr key={keyOf(r, i)}>{cols.map((c) => <td key={c.head} className={cx(c.num && 'ms-num', c.wide && 'ms-wide')}>{c.cell(r)}</td>)}</tr>)}</tbody>
      </table>
      {rest > 0 && <button type="button" className="ms-more" onClick={() => setShown(shown + Math.max(20, page))}>Show {Math.min(rest, Math.max(20, page))} more of {rows.length.toLocaleString('en')} {unit}</button>}
    </div>
  )
}

/** Colour key for two series. Text stays in text colours; the short stroke carries identity. */
export const Key = ({ items }: { items: [label: string, color: string][] }) => (
  <p className="ms-key">{items.map(([label, color]) => <span key={label}><i style={{ background: color }} />{label}</span>)}</p>
)

/**
 * Time chart from the kit plus what it leaves out: a colour key, the years at both ends,
 * the drawn range when the scale does not start at zero, and the same numbers as a table.
 */
export function Trend({ x, lines, label, format = formatNumber, zero = true, height = 132 }: { x: ArrayLike<number>; lines: Line[]; label: string; format?: (v: number) => string; zero?: boolean; height?: number }) {
  const { rev } = useLens()
  const [table, setTable] = useState(false)
  const n = x.length
  // The engine appends to the same arrays, so identity alone does not show a change.
  const drawn = useMemo(() => lines.map((l, i) => ({ ...l, color: l.color ?? `var(--c${i + 1})` })), [rev, x, n, ...lines.map((l) => l.values)])
  const range = useMemo(() => {
    let lo = Infinity, hi = -Infinity
    for (const l of drawn) for (let i = 0; i < l.values.length; i++) { lo = Math.min(lo, l.values[i]!); hi = Math.max(hi, l.values[i]!) }
    return [lo, hi] as const
  }, [drawn])
  if (n < 2) return <Empty>There is not enough recorded history yet to draw this.</Empty>
  if (range[0] === 0 && range[1] === 0) return <Empty>This has been zero in every year on record.</Empty>
  const picks = Array.from({ length: Math.min(n, 12) }, (_, k, m = Math.min(n, 12)) => Math.round((k / (m - 1)) * (n - 1)))
  return (
    <div className="ms-trend">
      {drawn.length > 1 && <Key items={drawn.map((l) => [l.label, l.color])} />}
      <LineChart x={x} lines={drawn} label={label} format={format} zero={zero} height={height} />
      <p className="ms-ends">
        <span>Year {yearOf(x[0]!)}</span>
        <span className="ms-ends-mid">{zero && `Highest ${format(range[1])}`} <button type="button" className="ms-more" aria-expanded={table} onClick={() => setTable(!table)}>{table ? 'Hide numbers' : 'Show numbers'}</button></span>
        <span>Year {yearOf(x[n - 1]!)}</span>
      </p>
      {!zero && <p className="ms-scope-note">The scale runs from {format(range[0])} to {format(range[1])}, not from zero.</p>}
      {table && <Table caption={label} unit="samples" page={12} rows={picks} keyOf={(i) => i} cols={[
        { head: 'Year', cell: (i) => yearOf(x[i]!) },
        ...drawn.map((l) => ({ head: l.label, num: true, cell: (i: number) => format(l.values[i] ?? 0) })),
      ]} />}
    </div>
  )
}

