import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { HistoryScope } from '../../sim/history/query.ts'
import type { World } from '../../sim/types.ts'
import { findPerson } from '../state/data.ts'
import { Field, humanize } from '../ui/kit.tsx'
import './history.css'

export const yearNumber = (tick: number): string => Math.floor(tick / 4).toLocaleString('en')
/** "years 310 to 1,180", or "year 310 to today" while something lasts. */
export const spanText = (from: number, to: number, now: number): string => (to < 0 || to >= now ? `year ${yearNumber(from)} to today` : `years ${yearNumber(from)} to ${yearNumber(to)}`)

export type ScopeKind = HistoryScope['kind']
export const SCOPES: { id: ScopeKind; label: string }[] = [
  { id: 'planet', label: 'The whole planet' }, { id: 'civ', label: 'Civilization' }, { id: 'settlement', label: 'Settlement' }, { id: 'person', label: 'Person' }, { id: 'family', label: 'Family of' }, { id: 'region', label: 'Region' },
]
export const scopeId = (s: HistoryScope): number => (s.kind === 'planet' ? 0 : s.id)

export interface Choice { id: number; label: string; detail: string }
/** Regions have no names of their own, so a mapped landmark or a town inside stands for them. */
export function regionChoices(w: World): Choice[] {
  const at = w.planet.region
  const landmark = new Map<number, string>(), town = new Map<number, { name: string; population: number }>()
  for (const f of w.planet.features) if (f.name && !landmark.has(at[f.cell]!)) landmark.set(at[f.cell]!, f.name)
  for (const s of w.settlements) {
    const r = at[s.cell]!
    if (s.endedTick < 0 && s.population > (town.get(r)?.population ?? -1)) town.set(r, s)
  }
  return w.planet.regions.filter((r) => !r.marine).map((r) => {
    const near = town.get(r.index)?.name ?? landmark.get(r.index)
    const lat = w.planet.grid.lat[r.cells[0] ?? 0] ?? 0
    return { id: r.index, label: `${humanize(r.biome)}${near ? ` around ${near}` : `, ${lat >= 0 ? 'north' : 'south'} (${r.index})`}`, detail: town.has(r.index) ? 'Inhabited' : 'No settlement', near: town.has(r.index) }
  }).sort((a, b) => Number(b.near) - Number(a.near))
}

const LIMIT = 40
/** Entities of one kind whose name contains the text; the most important first. */
export function choices(w: World, kind: ScopeKind, q: string): Choice[] {
  const has = (name: string): boolean => name.toLowerCase().includes(q)
  const lived = <T extends { id: number; name: string; foundedTick: number; endedTick: number }>(all: readonly T[], size: (x: T) => number): Choice[] => all.filter((x) => has(x.name))
    .sort((a, b) => Number(a.endedTick >= 0) - Number(b.endedTick >= 0) || size(b) - size(a)).slice(0, LIMIT).map((x) => ({ id: x.id, label: x.name, detail: spanText(x.foundedTick, x.endedTick, w.tick) }))
  if (kind === 'civ') return lived(w.civs.all(), (c) => c.population)
  if (kind === 'settlement') return lived(w.settlements.all(), (s) => (s.endedTick < 0 ? s.population : s.peakPopulation))
  if (kind === 'region') return regionChoices(w).filter((r) => has(r.label)).slice(0, LIMIT)
  if (kind === 'planet') return []
  const p = w.people
  const rows: number[] = []
  for (let r = 0; r < p.count; r++) if (!p.dead[r] && has(p.fullName(r))) rows.push(r)
  return rows.sort((a, b) => p.fame[b]! - p.fame[a]!).slice(0, LIMIT)
    .map((r) => ({ id: p.id[r]!, label: p.fullName(r), detail: `${Math.floor(p.ageYears(r, w.tick))}, ${w.settlements.get(p.settlement[r]!)?.name ?? ''}` }))
}

export interface ScopeFacts { name: string; from: number; to: number; ended: boolean }
/** Name and lifetime of a scope. The dead are looked up in the published registry, so their name can arrive a moment later. */
export function useScopeFacts(w: World, scope: HistoryScope, rev: number): ScopeFacts {
  const personal = scope.kind === 'person' || scope.kind === 'family'
  const id = scopeId(scope)
  const [dead, setDead] = useState<{ id: number; name: string; born: number; died: number } | null>(null)
  useEffect(() => {
    if (!personal || w.people.row(id) >= 0) return
    let live = true
    const near = w.history.pendingDead.find((p) => p.id === id)
    void (near ? Promise.resolve(near) : findPerson(id)).then((p) => { if (live && p) setDead({ id, name: `${p.given} ${p.family}`.trim(), born: p.born, died: p.died }) }).catch(() => { /* the name stays unknown */ })
    return () => { live = false }
  }, [personal, id, w])
  return useMemo(() => {
    const whole = { from: 0, to: w.tick, ended: false }
    if (scope.kind === 'planet') return { name: w.meta.name, ...whole }
    if (scope.kind === 'region') return { name: regionChoices(w).find((r) => r.id === id)?.label ?? `Region ${id}`, ...whole }
    if (scope.kind === 'civ' || scope.kind === 'settlement') {
      const x = (scope.kind === 'civ' ? w.civs : w.settlements).get(id)
      return x ? { name: x.name, from: x.foundedTick, to: x.endedTick < 0 ? w.tick : x.endedTick, ended: x.endedTick >= 0 } : { name: 'Unknown', ...whole }
    }
    const row = w.people.row(id)
    const person = row >= 0 ? { name: w.people.fullName(row), born: Math.max(0, w.people.bornTick[row]!), died: -1 } : dead?.id === id ? dead : null
    const name = person?.name ?? `Person ${id}`
    if (scope.kind === 'family') return { name: `The family of ${name}`, ...whole }
    return { name, from: person?.born ?? 0, to: person && person.died >= 0 ? person.died : w.tick, ended: !!person && person.died >= 0 }
  }, [w, scope, id, dead, rev])
}

/** Text field that searches one kind of entity and offers the matches. */
export function EntityPicker({ world, kind, value, name, label, onPick }: { world: World; kind: ScopeKind; value: number; name: string; label: string; onPick: (id: number) => void }) {
  const [text, setText] = useState<string | null>(null)
  const [at, setAt] = useState(0)
  const id = useId()
  const list = useRef<HTMLUListElement>(null)
  const open = text !== null
  const found = useMemo(() => (open ? choices(world, kind, text.trim().toLowerCase()) : []), [world, kind, text, open])
  const pick = (c: Choice | undefined): void => { if (c) { onPick(c.id); setText(null) } }
  useEffect(() => { list.current?.children[at]?.scrollIntoView({ block: 'nearest' }) }, [at, found])
  return (
    <div className="hist-picker">
      <Field label={label}>
        <input type="text" role="combobox" aria-expanded={open} aria-controls={id} aria-autocomplete="list" aria-activedescendant={open && found[at] ? `${id}-${at}` : undefined} autoComplete="off" spellCheck={false}
          value={text ?? name} placeholder="Type a name" onFocus={(e) => { setText(''); setAt(0); e.currentTarget.select() }} onBlur={() => setText(null)}
          onChange={(e) => { setText(e.target.value); setAt(0) }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!open) setText(''); else setAt(Math.max(0, Math.min(found.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))) }
            else if (e.key === 'Enter' && open) { e.preventDefault(); pick(found[at]) }
            else if (e.key === 'Escape' && open) { e.stopPropagation(); setText(null) }
          }} />
      </Field>
      {open && (
        <ul id={id} role="listbox" aria-label={label} ref={list}>
          {found.map((c, i) => (
            <li key={c.id} id={`${id}-${i}`} role="option" aria-selected={c.id === value} data-at={i === at || undefined} onPointerDown={(e) => { e.preventDefault(); pick(c) }}>
              <span>{c.label}</span><small>{c.detail}</small>
            </li>
          ))}
          {found.length === 0 && <li className="hist-none">Nothing here has that name.</li>}
        </ul>
      )}
    </div>
  )
}

export interface Curve { label: string; tick: readonly number[]; value: readonly number[] }
/** Two handles over a population curve: choose the years to read about. */
export function PeriodSlider({ start, end, from, to, curve, marks, onChange }: { start: number; end: number; from: number; to: number; curve: Curve | null; marks: number[]; onChange: (from: number, to: number) => void }) {
  const width = Math.max(4, end - start)
  const x = (t: number): number => ((t - start) / width) * 1000
  const shape = useMemo(() => {
    if (!curve || curve.tick.length < 2) return null
    let top = 1
    for (const v of curve.value) if (v > top) top = v
    let d = ''
    // About two points per pixel are enough for a strip this small.
    const step = Math.max(1, Math.floor(curve.tick.length / 600))
    for (let i = 0; i < curve.tick.length; i += step) d += `${d ? 'L' : 'M'}${x(curve.tick[i]!).toFixed(1)} ${(62 - (curve.value[i]! / top) * 54).toFixed(1)}`
    const first = x(curve.tick[0]!).toFixed(1), last = x(curve.tick[Math.floor((curve.tick.length - 1) / step) * step]!).toFixed(1)
    return { line: d, area: `${d}L${last} 62L${first} 62Z`, top }
  }, [curve, start, width])
  const clip = useId()
  const step = 4
  return (
    <div className="hist-period">
      <div className="hist-strip">
        <svg viewBox="0 0 1000 64" preserveAspectRatio="none" aria-hidden="true">
          <defs><clipPath id={clip}><rect x={x(from)} width={Math.max(0, x(to) - x(from))} height="64" /></clipPath></defs>
          <rect x={x(from)} width={Math.max(0, x(to) - x(from))} height="64" className="hist-chosen" />
          {shape && <><path d={shape.area} className="hist-area" /><path d={shape.area} className="hist-area" data-on clipPath={`url(#${clip})`} /><path d={shape.line} className="hist-line" /></>}
          {marks.map((t) => <path key={t} d={`M${x(t)} 0V64`} className="hist-mark" />)}
          <path d="M0 62H1000" className="hist-base" />
        </svg>
        <input type="range" aria-label="First year to read" aria-valuetext={`Year ${yearNumber(from)}`} min={start} max={end} step={step} value={from} onChange={(e) => onChange(Math.min(+e.target.value, to - step), to)} />
        <input type="range" aria-label="Last year to read" aria-valuetext={`Year ${yearNumber(to)}`} min={start} max={end} step={step} value={to} onChange={(e) => onChange(from, Math.max(+e.target.value, from + step))} />
      </div>
      <p><span>Year {yearNumber(start)}</span>{curve && shape && <span>{curve.label}, at most {Math.round(shape.top).toLocaleString('en')}</span>}<span>{yearNumber(end)}</span></p>
    </div>
  )
}
