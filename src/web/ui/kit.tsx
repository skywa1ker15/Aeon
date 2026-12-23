import { useId, useMemo, useRef, useState } from 'react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import './kit.css'
import { actions } from '../state/store.ts'
import type { Selection } from '../state/store.ts'

export const cx = (...xs: (string | false | null | undefined)[]): string => xs.filter(Boolean).join(' ')
export const Panel = ({ children, className, label }: { children: ReactNode; className?: string; label?: string }) => (
  <section className={cx('k-panel', className)} aria-label={label}>{children}</section>
)
export const Section = ({ title, children }: { title?: string; children: ReactNode }) => (
  <div className="k-section">{title && <h3>{title}</h3>}{children}</div>
)
/** Aligned label/value facts. Rows with null values are omitted. */
export const Rows = ({ rows }: { rows: [label: string, value: ReactNode][] }) => (
  <dl className="k-rows">{rows.filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => [<dt key={k}>{k}</dt>, <dd key={`${k}-v`}>{v}</dd>])}</dl>
)
export const Button = ({ tone, className, type = 'button', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: 'main' | 'danger' | 'quiet' }) => (
  <button type={type} data-tone={tone} className={cx('k-button', className)} {...rest} />
)
/** Text link that selects an entity and opens its record. */
export const EntityLink = ({ to, children }: { to: Selection; children: ReactNode }) => (
  <button type="button" className="k-link" onClick={() => actions.select(to)}>{children}</button>
)
export function Tabs<T extends string>({ tabs, value, onChange, label }: { tabs: { id: T; label: string }[]; value: T; onChange: (id: T) => void; label: string }) {
  const ref = useRef<HTMLDivElement>(null)
  return (
    <div className="k-tabs" role="tablist" aria-label={label} ref={ref} onKeyDown={(e) => {
      const i = tabs.findIndex((t) => t.id === value)
      const n = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : -1
      if (n < 0 || n >= tabs.length) return
      onChange(tabs[n]!.id)
      ref.current?.querySelectorAll('button')[n]?.focus()
    }}>
      {tabs.map((t) => <button key={t.id} type="button" role="tab" aria-selected={t.id === value} tabIndex={t.id === value ? 0 : -1} onClick={() => onChange(t.id)}>{t.label}</button>)}
    </div>
  )
}
/** value 0..1 */
export const Meter = ({ label, value, text, color }: { label: string; value: number; text?: string; color?: string }) => {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100)
  return (
    <div className="k-meter" role="meter" aria-label={label} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
      <span>{label}</span><i><b style={{ width: `${pct}%`, background: color }} /></i><span>{text ?? pct}</span>
    </div>
  )
}
export const Field = ({ label, children, note }: { label: string; children: ReactNode; note?: string }) => (
  <label className="k-field"><span>{label}</span>{children}{note && <em className="k-note">{note}</em>}</label>
)
export const Empty = ({ children }: { children: ReactNode }) => <p className="k-empty">{children}</p>
export const Note = ({ children }: { children: ReactNode }) => <p className="k-note">{children}</p>

export interface Line { label: string; color?: string; values: ArrayLike<number> }
/** Multi-line time chart with a crosshair readout. x are ticks. Lines share one y scale, so only combine like units. */
export function LineChart({ x, lines, height = 120, format = formatNumber, zero = true, label }: { x: ArrayLike<number>; lines: Line[]; height?: number; format?: (v: number) => string; zero?: boolean; label: string }) {
  const [at, setAt] = useState<number | null>(null)
  const id = useId()
  const W = 640
  const n = x.length
  const geo = useMemo(() => {
    let lo = zero ? 0 : Infinity, hi = -Infinity
    for (const l of lines) for (let i = 0; i < l.values.length; i++) { const v = l.values[i]!; if (v < lo) lo = v; if (v > hi) hi = v }
    if (!Number.isFinite(hi)) return null
    if (hi === lo) hi = lo + 1
    const x0 = x[0] ?? 0, x1 = x[n - 1] ?? 1
    const px = (i: number): number => ((x[i]! - x0) / Math.max(1, x1 - x0)) * W
    const py = (v: number): number => height - 4 - ((v - lo) / (hi - lo)) * (height - 10)
    return { lo, hi, px, py, paths: lines.map((l) => Array.from({ length: Math.min(n, l.values.length) }, (_, i) => `${i ? 'L' : 'M'}${px(i).toFixed(1)} ${py(l.values[i]!).toFixed(1)}`).join('')) }
  }, [x, lines, height, zero, n])
  if (!geo || n < 2) return <Empty>Not enough history yet to draw {label.toLowerCase()}.</Empty>
  const i = at ?? n - 1
  return (
    <figure style={{ margin: 0 }} aria-labelledby={id}>
      <figcaption id={id} className="k-chart-tip">
        Year {Math.floor(x[i]! / 4).toLocaleString('en')} · {lines.map((l) => `${l.label} ${format(l.values[i] ?? 0)}`).join(' · ')}
      </figcaption>
      <svg className="k-chart" viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" height={height} role="img" aria-label={label}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          const t = (x[0]!) + ((e.clientX - r.left) / r.width) * (x[n - 1]! - x[0]!)
          let a = 0, b = n - 1
          while (b - a > 1) { const m = (a + b) >> 1; if (x[m]! < t) a = m; else b = m }
          setAt(t - x[a]! < x[b]! - t ? a : b)
        }} onPointerLeave={() => setAt(null)}>
        <line x1="0" x2={W} y1={height - 4} y2={height - 4} stroke="var(--line-strong)" vectorEffect="non-scaling-stroke" />
        {geo.paths.map((d, k) => <path key={k} d={d} fill="none" stroke={lines[k]!.color ?? `var(--c${(k % 8) + 1})`} strokeWidth="1.75" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />)}
        {at !== null && <line x1={geo.px(at)} x2={geo.px(at)} y1="0" y2={height} stroke="var(--text-3)" vectorEffect="non-scaling-stroke" />}
      </svg>
    </figure>
  )
}
/** Ranked horizontal bars. */
export const Bars = ({ items, format = formatNumber }: { items: { label: ReactNode; value: number; color?: string; key: string | number }[]; format?: (v: number) => string }) => {
  const max = Math.max(1e-9, ...items.map((i) => i.value))
  return <div>{items.map((i) => (
    <div className="k-meter" key={i.key}><span>{i.label}</span><i><b style={{ width: `${(i.value / max) * 100}%`, background: i.color }} /></i><span>{format(i.value)}</span></div>
  ))}</div>
}

export function formatNumber(v: number): string {
  const a = Math.abs(v)
  if (a >= 1e6) return `${(v / 1e6).toFixed(1)}M`
  if (a >= 1e4) return `${Math.round(v / 1e3)}k`
  if (a >= 100 || Number.isInteger(v)) return Math.round(v).toLocaleString('en')
  return v.toFixed(a >= 10 ? 1 : 2)
}
export const formatPercent = (v: number): string => `${Math.round(v * 100)}%`
export const formatYear = (tick: number): string => `Year ${Math.floor(tick / 4).toLocaleString('en')}`
export const formatDate = (tick: number): string => `${['Spring', 'Summer', 'Autumn', 'Winter'][tick % 4]}, year ${Math.floor(tick / 4).toLocaleString('en')}`
/** snake_case code to sentence case. */
export const humanize = (s: string): string => { const t = s.replaceAll('_', ' '); return t.charAt(0).toUpperCase() + t.slice(1) }
export const cssColor = (n: number): string => `#${n.toString(16).padStart(6, '0')}`
