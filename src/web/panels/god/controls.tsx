import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import type { ParamSpec, World } from '../../../sim/types.ts'
import { useStore } from '../../state/store.ts'
import { Button, formatYear } from '../../ui/kit.tsx'
import type { DraftValue } from './desk.ts'
import { describeCell, findOption, isCell, optionText, searchEntities, searchPlaces, unitText } from './entities.ts'
import type { EntityType, Option } from './entities.ts'

/** Label, control and an optional line below, wired for screen readers. */
export function FieldRow({ id, label, optional, note, children }: { id: string; label: string; optional?: boolean; note?: ReactNode; children: ReactNode }) {
  return (
    <div className="k-field gw-field">
      <label htmlFor={id}>{label}{optional && <span className="gw-optional"> (optional)</span>}</label>
      {children}
      {note && <p className="k-note" id={`${id}-note`}>{note}</p>}
    </div>
  )
}

const plain = (n: number): string => n.toLocaleString('en', { maximumFractionDigits: 4 })
/** Typed number with a slider when the range is short enough to steer by hand. `value` is the raw text. */
export function NumberField({ label, value, onChange, min, max, step, unit, note }: { label: string; value: string; onChange: (v: string) => void; min: number; max: number; step?: number; unit?: string; note?: string }) {
  const id = useId()
  const n = Number(value)
  const valid = value.trim() !== '' && Number.isFinite(n) && n >= min && n <= max
  const slides = step === undefined || (max - min) / step <= 3000
  return (
    <FieldRow id={id} label={label} note={<>{note && `${note} `}{plain(min)} to {plain(max)}{unitText(unit)}</>}>
      <div className="gw-number" data-slides={slides || undefined}>
        {slides && <input type="range" min={min} max={max} step={step ?? (max - min) / 200} value={valid ? n : min} aria-label={`${label}, slider`} onChange={(e) => onChange(e.target.value)} />}
        <span className="gw-figure">
          <input id={id} type="number" inputMode="decimal" min={min} max={max} step={step ?? 'any'} value={value} aria-invalid={!valid} aria-describedby={`${id}-note`} onChange={(e) => onChange(e.target.value)} />
        </span>
      </div>
    </FieldRow>
  )
}

const LIMIT = 40
/** Search box with a list of matches. Shows the chosen name while closed. */
function Combobox({ id, chosen, placeholder, search, onPick, note }: { id: string; chosen: string; placeholder: string; search: (q: string) => { options: Option[]; total: number }; onPick: (o: Option) => void; note?: string }) {
  const [query, setQuery] = useState<string | null>(null)
  const [at, setAt] = useState(0)
  const list = useRef<HTMLUListElement>(null)
  const open = query !== null
  const { options, total } = useMemo(() => (open ? search(query) : { options: [], total: 0 }), [open, query, search])
  const active = Math.min(at, options.length - 1)
  const pick = (o: Option | undefined): void => { if (o) { onPick(o); setQuery(null) } }
  const go = (next: number): void => {
    setAt(next)
    list.current?.children[next]?.scrollIntoView({ block: 'nearest' })
  }
  const onKey = (e: KeyboardEvent): void => {
    if (!open) { if (e.key === 'ArrowDown') { e.preventDefault(); setQuery(''); setAt(0) } return }
    if (e.key === 'ArrowDown') go(Math.min(options.length - 1, active + 1))
    else if (e.key === 'ArrowUp') go(Math.max(0, active - 1))
    else if (e.key === 'Enter') pick(options[active])
    else if (e.key === 'Escape') { e.stopPropagation(); setQuery(null) }
    else return
    e.preventDefault()
  }
  return (
    <div className="gw-combo">
      <input id={id} type="text" role="combobox" autoComplete="off" spellCheck={false} aria-expanded={open} aria-controls={`${id}-list`} aria-autocomplete="list" aria-describedby={note ? `${id}-note` : undefined}
        aria-activedescendant={open && options.length ? `${id}-${active}` : undefined} placeholder={placeholder} value={query ?? chosen}
        onClick={() => { if (!open) { setQuery(''); setAt(0) } }} onChange={(e) => { setQuery(e.target.value); setAt(0) }} onBlur={() => setQuery(null)} onKeyDown={onKey} />
      {open && (
        <div className="gw-options" onPointerDown={(e) => e.preventDefault()}>
          <ul id={`${id}-list`} role="listbox" ref={list}>
            {options.map((o, i) => (
              <li key={`${o.id}-${o.name}`} id={`${id}-${i}`} role="option" aria-selected={i === active} onPointerMove={() => setAt(i)} onClick={() => pick(o)}>
                <span>{o.name}</span><span>{o.detail}</span>
              </li>
            ))}
          </ul>
          {options.length === 0 && <p className="k-note">{query ? `Nothing named "${query}" is here now.` : 'There are none in this world yet.'}</p>}
          {total > options.length && <p className="k-note">{(total - options.length).toLocaleString('en')} more. Type a name to narrow the list.</p>}
        </div>
      )}
    </div>
  )
}

const NOUN: Record<EntityType, [one: string, many: string]> = { person: ['person', 'people'], settlement: ['settlement', 'settlements'], civ: ['civilization', 'civilizations'], species: ['species', 'species'], disease: ['disease', 'diseases'] }
function EntityField({ world, spec, type, value, onChange }: { world: World; spec: { label: string; optional?: boolean }; type: EntityType; value: number; onChange: (v: number) => void }) {
  const id = useId()
  const rev = useStore((s) => s.rev)
  const selection = useStore((s) => s.selection)
  const search = useMemo(() => (q: string) => searchEntities(world, type, q, LIMIT), [world, rev, type])
  const chosen = value ? findOption(world, type, value) : null
  const offered = selection?.kind === type && selection.id !== value ? findOption(world, type, selection.id) : null
  const note = chosen?.detail ?? (value ? `This ${NOUN[type][0]} is no longer living. Choose another.` : '')
  return (
    <FieldRow id={id} label={spec.label} optional={spec.optional} note={note}>
      <Combobox id={id} chosen={chosen?.name ?? ''} placeholder={`Search ${NOUN[type][1]} by name`} search={search} onPick={(o) => onChange(o.id)} note={note} />
      {(offered || (spec.optional && value !== 0)) && (
        <div className="gw-inline">
          {offered && <Button onClick={() => onChange(offered.id)}>Use {offered.name}, selected now</Button>}
          {spec.optional && value !== 0 && <Button tone="quiet" onClick={() => onChange(0)}>Clear</Button>}
        </div>
      )}
    </FieldRow>
  )
}

function CellField({ world, spec, value, onChange }: { world: World; spec: { label: string; optional?: boolean }; value: number; onChange: (v: number) => void }) {
  const id = useId()
  const rev = useStore((s) => s.rev)
  const selection = useStore((s) => s.selection)
  const camera = useStore((s) => s.camera.cell)
  const search = useMemo(() => (q: string) => searchPlaces(world, q, LIMIT), [world, rev])
  const here = isCell(world, value) ? describeCell(world, value) : null
  const selected = selection?.kind === 'cell' ? selection.id : selection?.kind === 'settlement' ? world.settlements.get(selection.id)?.cell ?? -1 : -1
  const note = here?.detail ?? 'Search a named place, or point the planet view at the spot, come back and use that view.'
  return (
    <FieldRow id={id} label={spec.label} optional={spec.optional} note={note}>
      <Combobox id={id} chosen={here?.name ?? ''} placeholder="Search settlements and named places" search={search} onPick={(o) => onChange(o.id)} note={note} />
      <div className="gw-inline">
        {isCell(world, selected) && <Button disabled={selected === value} onClick={() => onChange(selected)}>Use the selected place</Button>}
        {isCell(world, camera) && <Button disabled={camera === value} onClick={() => onChange(camera)}>Use the planet view's center</Button>}
        {spec.optional && value !== -1 && <Button tone="quiet" onClick={() => onChange(-1)}>Clear</Button>}
      </div>
    </FieldRow>
  )
}

/** Free text, or a choice where the text must name a published world or snapshot. */
function TextField({ spec, value, onChange }: { spec: Extract<ParamSpec, { type: 'text' }>; value: string; onChange: (v: string) => void }) {
  const id = useId()
  const worlds = useStore((s) => (spec.name === 'world' ? s.index?.worlds : undefined))
  const snapshots = useStore((s) => (spec.name === 'snapshot' ? s.manifest?.snapshots : undefined))
  const choices = worlds?.map((w) => [w.id, w.name]) ?? snapshots?.map((s) => [s.file.replace(/^.*\//, '').replace(/\.aeon\.gz$/, ''), [s.label, formatYear(s.tick)].filter(Boolean).join(', ')]) ?? []
  if (choices.length > 0) return (
    <FieldRow id={id} label={spec.name === 'world' ? 'World' : 'Snapshot'}>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}><option value="" disabled>Choose one</option>{choices.map(([v, name]) => <option key={v} value={v}>{name}</option>)}</select>
    </FieldRow>
  )
  return (
    <FieldRow id={id} label={spec.label} optional={spec.optional} note={`Up to ${spec.maxLength} characters.`}>
      {spec.maxLength > 160
        ? <textarea id={id} rows={3} maxLength={spec.maxLength} value={value} aria-describedby={`${id}-note`} onChange={(e) => onChange(e.target.value)} />
        : <input id={id} type="text" maxLength={spec.maxLength} value={value} aria-describedby={`${id}-note`} onChange={(e) => onChange(e.target.value)} />}
    </FieldRow>
  )
}

/** The right control for one command parameter. */
export function ParamField({ world, spec, value, onChange }: { world: World; spec: ParamSpec; value: DraftValue; onChange: (v: DraftValue) => void }) {
  const id = useId()
  switch (spec.type) {
    case 'number': return <NumberField label={spec.label} value={String(value)} onChange={onChange} min={spec.min} max={spec.max} step={spec.step} unit={spec.unit} />
    case 'select': return (
      <FieldRow id={id} label={spec.label}>
        <select id={id} value={String(value)} onChange={(e) => onChange(e.target.value)}>{spec.options.map((o) => <option key={o} value={o}>{optionText(o)}</option>)}</select>
      </FieldRow>
    )
    case 'text': return <TextField spec={spec} value={String(value)} onChange={onChange} />
    case 'boolean': return <label className="gw-check"><input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />{spec.label}</label>
    case 'cell': return <CellField world={world} spec={spec} value={Number(value)} onChange={onChange} />
    default: return <EntityField world={world} spec={spec} type={spec.type} value={Number(value)} onChange={onChange} />
  }
}

/** Asks in place before something that cannot be taken back. The safe answer has the focus. */
export function Confirm({ question, action, keep, onConfirm, onCancel }: { question: string; action: string; keep: string; onConfirm: () => void; onCancel: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  // Afterwards the keyboard returns to the control that took this question's place.
  useEffect(() => {
    const home = box.current?.parentElement
    return () => { requestAnimationFrame(() => { if (document.activeElement === document.body && home) [...home.querySelectorAll('button')].at(-1)?.focus() }) }
  }, [])
  return (
    <div ref={box} className="gw-confirm" role="alertdialog" aria-label={question} onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel() } }}>
      <p>{question}</p>
      <div className="gw-inline"><Button tone="danger" onClick={onConfirm}>{action}</Button><Button tone="quiet" onClick={onCancel} autoFocus>{keep}</Button></div>
    </div>
  )
}
