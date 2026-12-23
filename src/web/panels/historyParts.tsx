import { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { HistoryScope } from '../../sim/history/query.ts'
import type { HistoricalEvent, World } from '../../sim/types.ts'
import { eventCoverage, findPerson, loadEvents } from '../state/data.ts'
import { useDead } from '../state/dead.ts'
import type { DeadName } from '../state/dead.ts'
import { useStore } from '../state/store.ts'
import { Button, Field, humanize } from '../ui/kit.tsx'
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
/** Events per region, placed as the chronicle places them: by their own cell, else by the settlements they name. */
function regionEvents(w: World, events: readonly HistoricalEvent[]): Map<number, number> {
  const at = w.planet.region, n = new Map<number, number>()
  for (const e of events) {
    const where = e.cell >= 0 ? [at[e.cell]!] : new Set(e.settlements.flatMap((id) => { const s = w.settlements.get(id); return s ? [at[s.cell]!] : [] }))
    for (const r of where) n.set(r, (n.get(r) ?? 0) + 1)
  }
  return n
}
/** Every region, the ones with most loaded events first. Regions have no names of their own, so a mapped landmark or a town inside stands for them. */
export function regionChoices(w: World, events: readonly HistoricalEvent[] = []): (Choice & { marine: boolean })[] {
  const told = regionEvents(w, events)
  const at = w.planet.region
  const landmark = new Map<number, string>(), town = new Map<number, { name: string; population: number }>()
  for (const f of w.planet.features) if (f.name && !landmark.has(at[f.cell]!)) landmark.set(at[f.cell]!, f.name)
  for (const s of w.settlements) {
    const r = at[s.cell]!
    if (s.endedTick < 0 && s.population > (town.get(r)?.population ?? -1)) town.set(r, s)
  }
  return w.planet.regions.map((r) => {
    const near = town.get(r.index)?.name ?? landmark.get(r.index)
    const lat = w.planet.grid.lat[r.cells[0] ?? 0] ?? 0
    const n = told.get(r.index) ?? 0, lived = town.has(r.index)
    return { id: r.index, marine: r.marine, label: `${humanize(r.biome)}${near ? ` around ${near}` : `, ${lat >= 0 ? 'north' : 'south'} (${r.index})`}`, detail: [lived ? 'Inhabited' : '', n ? `${n.toLocaleString('en')} ${n === 1 ? 'event' : 'events'} loaded` : 'no events loaded'].filter(Boolean).join(', '), n, lived }
  }).sort((a, b) => b.n - a.n || Number(b.lived) - Number(a.lived) || a.id - b.id)
}

const LIMIT = 40
/** Entities of one kind whose name contains the text; the most important first. `dead` adds people of the past, `events` tells which regions have a history. */
export function choices(w: World, kind: ScopeKind, q: string, { dead = [], events = [] }: { dead?: readonly DeadName[]; events?: readonly HistoricalEvent[] } = {}): Choice[] {
  const has = (name: string): boolean => name.toLowerCase().includes(q)
  const lived = <T extends { id: number; name: string; foundedTick: number; endedTick: number }>(all: readonly T[], size: (x: T) => number): Choice[] => all.filter((x) => has(x.name))
    .sort((a, b) => Number(a.endedTick >= 0) - Number(b.endedTick >= 0) || size(b) - size(a)).slice(0, LIMIT).map((x) => ({ id: x.id, label: x.name, detail: spanText(x.foundedTick, x.endedTick, w.tick) }))
  if (kind === 'civ') return lived(w.civs.all(), (c) => c.population)
  if (kind === 'settlement') return lived(w.settlements.all(), (s) => (s.endedTick < 0 ? s.population : s.peakPopulation))
  if (kind === 'region') return regionChoices(w, events).filter((r) => !r.marine && has(r.label)).slice(0, LIMIT)
  if (kind === 'planet') return []
  const p = w.people
  const found: { fame: number; choice: () => Choice }[] = []
  const home = (id: number): string => w.settlements.get(id)?.name ?? ''
  for (let r = 0; r < p.count; r++) if (!p.dead[r] && has(p.fullName(r))) found.push({ fame: p.fame[r]!, choice: () => ({ id: p.id[r]!, label: p.fullName(r), detail: `${Math.floor(p.ageYears(r, w.tick))}, ${home(p.settlement[r]!)}` }) })
  for (const d of dead) if (has(d.name)) found.push({ fame: d.fame, choice: () => ({ id: d.id, label: d.name, detail: `died ${yearNumber(d.died)}, ${home(d.settlement)}` }) })
  return found.sort((a, b) => b.fame - a.fame).slice(0, LIMIT).map((x) => x.choice())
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

const NONE: readonly HistoricalEvent[] = []
/** Text field that searches one kind of entity and offers the matches. */
export function EntityPicker({ world, kind, value, name, label, onPick }: { world: World; kind: ScopeKind; value: number; name: string; label: string; onPick: (id: number) => void }) {
  const [text, setText] = useState<string | null>(null)
  const [at, setAt] = useState(0)
  const id = useId()
  const list = useRef<HTMLUListElement>(null)
  const open = text !== null
  const past = useDead(open && (kind === 'person' || kind === 'family'))
  const events = useStore((s) => (open && kind === 'region' ? s.events : NONE))
  const found = useMemo(() => (open ? choices(world, kind, text.trim().toLowerCase(), { dead: past.list, events }) : []), [world, kind, text, open, past.list, events])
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
          {found.length === 0 && !past.busy && <li className="hist-none">Nothing here has that name.</li>}
          {past.busy && <li className="hist-none">Reading the names of the dead.</li>}
          {past.error && <li className="hist-none">The names of the dead could not be read. {past.error}</li>}
          {!past.busy && past.unread > 0 && <li className="hist-none" onPointerDown={(e) => e.preventDefault()}>Names of the dead are in {past.unread} more files. <Button onClick={past.read}>Read them</Button></li>}
        </ul>
      )}
    </div>
  )
}

/** More stored files than this are read only when asked for. */
const AUTO_LOAD_FILES = 6
export interface Stored { /** Files of smaller events that are not in memory yet. */ missing: number; busy: boolean; error: string; load: () => void }
/** Reads the stored events of the chosen years. Major events are already loaded with the world. */
export function useStoredEvents(from: number, to: number, wanted = true): Stored {
  const loaded = useDeferredValue(useStore((s) => s.events))
  const missing = useMemo(() => { if (!wanted) return 0; const c = eventCoverage(from, to); return c.needed - c.loaded }, [from, to, wanted, loaded])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const load = useCallback((): void => {
    setBusy(true)
    setError('')
    loadEvents(from, to).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e))).finally(() => setBusy(false))
  }, [from, to])
  useEffect(() => setError(''), [from, to, wanted])
  useEffect(() => {
    if (!missing || missing > AUTO_LOAD_FILES || busy || error) return
    // Waits until the slider rests.
    const t = setTimeout(load, 300)
    return () => clearTimeout(t)
  }, [missing, busy, error, load])
  return { missing, busy, error, load }
}
export function StoredStatus({ stored }: { stored: Stored }) {
  if (stored.busy) return <p>Reading the stored events of these years.</p>
  if (stored.error) return <p>{stored.error} <Button onClick={stored.load}>Try again</Button></p>
  return stored.missing > AUTO_LOAD_FILES ? <p>Smaller events of these years are in {stored.missing} more files. <Button onClick={stored.load}>Read them</Button></p> : null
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
