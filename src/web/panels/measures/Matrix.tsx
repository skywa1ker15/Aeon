import { useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { cx } from '../../ui/kit.tsx'

export interface Cell { text: string; /** CSS colour, or undefined for an empty cell. */ fill?: string; /** Full spoken description. */ label: string; strong?: boolean }
/**
 * Table of coloured cells with one tab stop. Arrow keys move between cells; pointing, focusing or
 * pressing a cell makes it the active one, which the caller describes underneath with links.
 * `lower` draws a symmetric table once: each row ends with its own heading, and that heading also names the column below it.
 */
export function Matrix({ caption, rows, cols, cell, active, onActive, lower = false }: {
  caption: string; rows: { key: string | number; head: ReactNode }[]; cols: { key: string | number; head: ReactNode }[]
  cell: (row: number, col: number) => Cell; active: [number, number]; onActive: (at: [number, number]) => void; lower?: boolean
}) {
  const ref = useRef<HTMLTableElement>(null)
  const [focus, setFocus] = useState(active)
  const last = (r: number): number => (lower ? r : cols.length) - 1
  const at: [number, number] = [Math.min(focus[0], rows.length - 1), 0]
  at[1] = Math.max(0, Math.min(focus[1], last(at[0])))
  if (lower && at[0] === 0) at[0] = 1
  const move = (e: KeyboardEvent): void => {
    const step = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key]
    if (!step) return
    const r = at[0] + step[0]!, c = at[1] + step[1]!
    if (r < 0 || r >= rows.length || c < 0 || c > last(r)) return
    e.preventDefault()
    ref.current?.querySelector<HTMLButtonElement>(`[data-at="${r}:${c}"]`)?.focus()
  }
  return (
    <div className="ms-matrix" data-lower={lower || undefined}>
      <table ref={ref} onKeyDown={move}>
        <caption className="ms-hidden">{caption}</caption>
        {!lower && <thead><tr><td />{cols.map((c) => <th key={c.key} scope="col">{c.head}</th>)}</tr></thead>}
        <tbody>
          {rows.map((row, r) => (
            <tr key={row.key}>
              {!lower && <th scope="row">{row.head}</th>}
              {cols.slice(0, last(r) + 1).map((col, c) => {
                const v = cell(r, c)
                return (
                  <td key={col.key}>
                    <button type="button" data-at={`${r}:${c}`} aria-label={v.label} tabIndex={at[0] === r && at[1] === c ? 0 : -1}
                      className={cx(v.strong && 'ms-strong', active[0] === r && active[1] === c && 'ms-active')} style={v.fill ? { background: v.fill } : undefined}
                      onFocus={() => { setFocus([r, c]); onActive([r, c]) }} onPointerEnter={() => onActive([r, c])} onClick={() => onActive([r, c])}>{v.text}</button>
                  </td>
                )
              })}
              {lower && <th scope="row" colSpan={rows.length - r}>{row.head}</th>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Fill for a share 0..1 in one hue. Capped so bone text keeps 4.5:1 on the darkest and lightest step. */
export const shade = (t: number, color = 'var(--sun)', cap = 48): string => `color-mix(in oklab, ${color} ${Math.round(8 + Math.min(1, Math.max(0, t)) * (cap - 8))}%, #171a1b)`
/** Two-sided fill for -1..1 with a neutral middle. */
export const diverge = (t: number): string => (Math.abs(t) < 0.05 ? '#1d2122' : t < 0 ? shade(-t, 'var(--bad)', 60) : shade(t, 'var(--water)', 52))
