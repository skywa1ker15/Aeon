import { createContext, useContext, useMemo } from 'react'
import type { ReactNode } from 'react'
import type { Civ, Settlement, World } from '../../../sim/types.ts'
import { actions } from '../../state/store.ts'
import type { Selection } from '../../state/store.ts'
import { EntityLink } from '../../ui/kit.tsx'

/** What the figures count: WORLD, a civilization id, or INDEPENDENT for places in no civilization. */
export type Scope = number
export const WORLD: Scope = -1
export const INDEPENDENT: Scope = 0

/** One slice of the world, computed once per revision and shared by every section so totals agree. */
export interface Lens {
  w: World
  rev: number
  scope: Scope
  /** Null for the whole world and for places in no civilization. */
  civ: Civ | null
  /** Living settlements in scope, largest first. */
  places: Settlement[]
  /** Rows of living people in scope. */
  rows: Int32Array
  /** Living civilizations, largest first (all of them, whatever the scope). */
  civs: Civ[]
  /** People by civilization id, summed from their settlements; key 0 is no civilization. */
  peopleOf: Map<number, number>
  /** Everyone alive, whatever the scope. */
  alive: number
}

export function makeLens(w: World, rev: number, wanted: Scope): Lens {
  const living = w.settlements.filter((s) => s.endedTick < 0)
  const civAt = new Map(living.map((s) => [s.id, s.civId]))
  const peopleOf = new Map<number, number>()
  const p = w.people
  const found = wanted > 0 ? w.civs.get(wanted) : undefined
  const scope = wanted > 0 && (!found || found.endedTick >= 0) ? WORLD : wanted
  const rows = new Int32Array(p.count)
  let n = 0
  for (let r = 0; r < p.count; r++) {
    if (p.dead[r]) continue
    const c = civAt.get(p.settlement[r]) ?? 0
    peopleOf.set(c, (peopleOf.get(c) ?? 0) + 1)
    if (scope === WORLD || c === scope) rows[n++] = r
  }
  return {
    w, rev, scope, civ: scope > 0 ? found! : null, rows: rows.slice(0, n), peopleOf, alive: [...peopleOf.values()].reduce((a, b) => a + b, 0),
    places: living.filter((s) => scope === WORLD || s.civId === scope).sort((a, b) => b.population - a.population || a.id - b.id),
    civs: w.civs.filter((c) => c.endedTick < 0).sort((a, b) => (peopleOf.get(b.id) ?? 0) - (peopleOf.get(a.id) ?? 0) || a.id - b.id),
  }
}

const Context = createContext<Lens | null>(null)
export const LensProvider = Context.Provider
export const useLens = (): Lens => useContext(Context)!
/** Derived figures, recomputed only when the world or the scope changes. */
export function useFigure<T>(compute: (l: Lens) => T): T {
  const l = useLens()
  return useMemo(() => compute(l), [l])
}

// ───────── links to the records behind a figure
export const open = (kind: Selection['kind'], id: number): void => actions.select({ kind, id })
export const CivLink = ({ id }: { id: number }): ReactNode => {
  const c = useLens().w.civs.get(id)
  return c ? <EntityLink to={{ kind: 'civ', id }}>{c.name}</EntityLink> : <span className="ms-faint">No civilization</span>
}
export const PlaceLink = ({ id }: { id: number }): ReactNode => {
  const s = useLens().w.settlements.get(id)
  return s ? <EntityLink to={{ kind: 'settlement', id }}>{s.name}</EntityLink> : <span className="ms-faint">Unrecorded place</span>
}
/** `name` is the recorded name, needed once the person has died and left the living store. */
export const PersonLink = ({ id, name }: { id: number; name?: string }): ReactNode => {
  const p = useLens().w.people
  const row = p.row(id)
  const text = row >= 0 ? p.fullName(row) : name
  return id > 0 && text ? <EntityLink to={{ kind: 'person', id }}>{text}</EntityLink> : <span className="ms-faint">{text || 'Unknown'}</span>
}

// ───────── words
const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']
export const whole = (n: number): string => (Math.round(n) + 0).toLocaleString('en')
/** "three wars", "1,204 people". Pass both forms. */
export const count = (n: number, one: string, many: string): string => `${WORDS[n] ?? whole(n)} ${n === 1 ? one : many}`
export const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)
/** "a, b and c"; items that hold an "and" themselves get a comma before the last one. */
export const list = (xs: string[]): string => (xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')}${xs.some((x) => x.includes(' and ')) ? ',' : ''} and ${xs.at(-1)}`)
export const yearOf = (tick: number): string => Math.floor(tick / 4).toLocaleString('en')
/** Share as a percentage; one decimal below ten percent. */
export const share = (part: number, total: number): string => {
  if (total <= 0) return '0%'
  const v = (part / total) * 100
  return `${v > 0 && v < 10 ? v.toFixed(1) : Math.round(v)}%`
}
/** Index of the last sample at or before `tick`, or -1. */
export function sampleAt(ticks: ArrayLike<number>, tick: number): number {
  let i = ticks.length - 1
  while (i >= 0 && ticks[i]! > tick) i--
  return i
}
