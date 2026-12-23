import type { ReactNode } from 'react'
import type { Selection } from '../../state/store.ts'
import { EntityLink } from '../../ui/kit.tsx'
import type { Reader } from './kin.ts'

/** Name of a person as a link, wherever their record is kept. */
export function PersonLink({ id, kin }: { id: number; kin: Reader }) {
  const s = kin.subject(id)
  if (s) return <EntityLink to={{ kind: 'person', id }}>{s.name}</EntityLink>
  return <>{s === undefined ? 'someone whose record is being read' : 'someone whose record was not found'}</>
}
/** Sentence with one {p}, {t} or {x} replaced by a link or a name. */
export function Sentence({ text, part }: { text: string; part: ReactNode }) {
  const [before, after] = text.split(/\{\w\}/)
  return <>{before}{after !== undefined && part}{after}</>
}
export const Ref = ({ to, children }: { to: Selection | null; children: ReactNode }) => (to ? <EntityLink to={to}>{children}</EntityLink> : <>{children}</>)

/** Amount from nothing to full, read out in words. */
export function Gauge({ label, value, words, low }: { label: ReactNode; value: number; words: string; low?: boolean }) {
  const v = Math.max(0, Math.min(1, value))
  return (
    <div className="pp-gauge" role="meter" aria-label={typeof label === 'string' ? label : undefined} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)} aria-valuetext={words}>
      <span>{label}</span><i><b style={{ width: `${v * 100}%` }} data-low={low || undefined} /></i><span>{words}</span>
    </div>
  )
}
/** A position between two named ends. The end the person leans to is the brighter one. */
export function Poles({ low, high, value, words }: { low: string; high: string; value: number; words: string }) {
  const side = value < 0.45 ? 'low' : value > 0.55 ? 'high' : 'mid'
  return (
    <div className="pp-poles" data-side={side} role="img" aria-label={side === 'mid' ? `Between ${low.toLowerCase()} and ${high.toLowerCase()}` : `${side === 'low' ? low : high}, ${words}`}>
      <span>{low}</span><i><b style={{ left: `${value * 100}%` }} /></i><span>{high}</span>
    </div>
  )
}
