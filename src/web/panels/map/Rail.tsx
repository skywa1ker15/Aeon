/** Controls beside the map: whose map it is, the layer with its legend, and the marks drawn on top. */
import { useId, useState } from 'react'
import type { ReactNode } from 'react'
import { cx, Empty, Field, formatPercent, Note, Tabs } from '../../ui/kit.tsx'
import type { Comparison, Knowledge, Viewer } from './areas.ts'
import { LAYER_GROUPS, layerInfo } from './layers.ts'
import type { LayerId, LayerView, LegendItem, RampLegend } from './layers.ts'
import type { Shown } from './marks.ts'
import { HAZARD_COLORS } from './palette.ts'

const pct = (v: number): string => (v > 0 && v < 0.01 ? 'under 1%' : formatPercent(v))

export function Viewpoint({ list, viewer, other, known, onViewer, onOther }: {
  list: { everyone: Viewer | null; civs: Viewer[]; places: Viewer[]; placesTotal: number }; viewer: Viewer | null; other: Viewer | null; known: Knowledge | null
  onViewer: (key: string) => void; onOther: (key: string) => void
}) {
  const options = (skip?: string): ReactNode => (
    <>
      {list.civs.length > 0 && <optgroup label="Civilizations">{list.civs.filter((v) => v.key !== skip).map((v) => <option key={v.key} value={v.key}>{v.name}</option>)}</optgroup>}
      {list.places.length > 0 && <optgroup label={list.placesTotal > list.places.length ? `Independent places, largest ${list.places.length} of ${list.placesTotal}` : 'Independent places'}>{list.places.filter((v) => v.key !== skip).map((v) => <option key={v.key} value={v.key}>{v.name}</option>)}</optgroup>}
    </>
  )
  const none = !list.everyone
  return (
    <section className="mv-block" aria-label="Whose map">
      <Field label="Whose map">
        <select value={viewer?.key ?? ''} disabled={none} onChange={(e) => onViewer(e.target.value)}>
          <option value="">Observer, sees everything</option>
          {list.everyone && <option value={list.everyone.key}>All living peoples together</option>}
          {options()}
        </select>
      </Field>
      {none && <Note>Nobody in this world keeps a map yet.</Note>}
      {!viewer && known && <Note>All living peoples together know {pct(known.planet)} of the planet and {pct(known.land)} of its land. <button type="button" className="k-link" onClick={() => onViewer(list.everyone!.key)}>Show only that</button></Note>}
      {viewer && known && !other && <Note>{viewer.name} {viewer === list.everyone ? 'together know' : 'knows'} {pct(known.planet)} of the planet and {pct(known.land)} of its land. Known country is drawn as it is now, the rest is blank.</Note>}
      {viewer && viewer !== list.everyone && (
        <Field label="Compare with">
          <select value={other?.key ?? ''} onChange={(e) => onOther(e.target.value)}>
            <option value="">No one</option>
            {options(viewer.key)}
          </select>
        </Field>
      )}
    </section>
  )
}

export function LayerPicker({ value, onChange }: { value: LayerId | null; onChange: (id: LayerId) => void }) {
  return (
    <section className="mv-block mv-layers" aria-label="Layers">
      {LAYER_GROUPS.map((g) => (
        <div key={g.name} role="group" aria-label={g.name}>
          <h3>{g.name}</h3>
          <div className="mv-choices">
            {g.layers.map((l) => <button key={l.id} type="button" aria-pressed={l.id === value} onClick={() => onChange(l.id)}>{l.name}</button>)}
          </div>
        </div>
      ))}
    </section>
  )
}

function Ramp({ ramp }: { ramp: RampLegend }) {
  const lo = ramp.stops[0]![0], hi = ramp.stops.at(-1)![0], at = (v: number): number => ((v - lo) / (hi - lo)) * 100
  return (
    <div className="mv-ramp">
      {ramp.name && <span>{ramp.name}</span>}
      <i style={{ background: `linear-gradient(90deg, ${ramp.stops.map(([v, c]) => `${c} ${at(v).toFixed(1)}%`).join(', ')})` }} />
      <div>{ramp.ticks.map((t) => { const x = at(t.at); return <span key={t.at} style={x < 4 ? { left: 0 } : x > 94 ? { right: 0 } : { left: `${x}%`, transform: 'translateX(-50%)' }}>{t.text}</span> })}</div>
    </div>
  )
}

const FIRST = 9
function Items({ items, column, only, onPick }: { items: LegendItem[]; column: string; only: string; onPick: (item: LegendItem) => void }) {
  const [all, setAll] = useState(false)
  const shown = all ? items : items.slice(0, FIRST)
  return (
    <>
      <p className="mv-column">{column}</p>
      <ul className={cx('mv-items', all && 'mv-long')}>
        {shown.map((i) => {
          const body = <><i style={{ background: i.color }} /><span>{i.name}</span><b>{i.value}</b></>
          return <li key={i.key}>{i.only !== undefined ? <button type="button" aria-pressed={i.only === only} data-off={(only !== '' && i.only !== only) || undefined} onClick={() => onPick(i)}>{body}</button> : i.cell === undefined ? <div>{body}</div> : <button type="button" onClick={() => onPick(i)} title={`Find ${i.name} on the map`}>{body}</button>}</li>
        })}
      </ul>
      {items.length > FIRST && <button type="button" className="k-link mv-more" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${items.length}`}</button>}
    </>
  )
}

export function LayerLegend({ layer, variant, only, onVariant, onPick }: { layer: LayerView; variant: string; only: string; onVariant: (v: string) => void; onPick: (item: LegendItem) => void }) {
  const info = layerInfo(layer.id)
  return (
    <section className="mv-block" aria-label="Legend">
      <h3 className="mv-title">{info.name}</h3>
      {info.variants && <Tabs label={`${info.name} shown as`} tabs={info.variants.map((v) => ({ id: v.id, label: v.name }))} value={variant} onChange={onVariant} />}
      {layer.empty ? <Empty>{layer.empty}</Empty> : (
        <>
          <Note>{layer.about}</Note>
          {layer.ramps.map((r, i) => <Ramp key={i} ramp={r} />)}
          {layer.items.length > 0 && <Items key={layer.id} items={layer.items} column={layer.column} only={only} onPick={onPick} />}
        </>
      )}
    </section>
  )
}

export function CompareLegend({ a, b, result, colors }: { a: Viewer; b: Viewer; result: Comparison; colors: [string, string] }) {
  const rows: [string, number, string][] = [
    ['Both', result.both, 'rgb(150 148 142)'], [`Only ${a.name}`, result.onlyA, colors[0]], [`Only ${b.name}`, result.onlyB, colors[1]], ['Neither', result.neither, '#1a1f20'],
  ]
  return (
    <section className="mv-block" aria-label="Legend">
      <h3 className="mv-title">Two maps compared</h3>
      <Note>Which country is known to {a.name} and to {b.name}. Choose a layer to return to {a.name}’s own map.</Note>
      <p className="mv-column">Share of the planet</p>
      <ul className="mv-items">{rows.map(([name, v, color]) => <li key={name}><div><i style={{ background: color }} /><span>{name}</span><b>{pct(v)}</b></div></li>)}</ul>
    </section>
  )
}

/** Drawn samples, so the switches double as the key to the symbols. */
const SAMPLES: Record<keyof Shown, ReactNode> = {
  settlements: <><circle cx="8" cy="7" r="3.4" fill="var(--text)" /><circle cx="19" cy="7" r="2.6" fill="none" stroke="var(--text)" strokeWidth="1.4" /></>,
  routes: <path d="M1 10C8 10 12 4 25 4" fill="none" stroke="var(--sun)" strokeWidth="1.8" />,
  wars: <><path d="M4 3l8 8M12 3l-8 8" stroke="var(--bad)" strokeWidth="2" /><rect x="16" y="4" width="9" height="6" fill="var(--text-2)" stroke="var(--bad)" strokeWidth="1.4" /></>,
  hazards: <path d="M2 12L12 2M8 12L18 2M14 12L24 2" stroke={HAZARD_COLORS[0]} strokeWidth="1.6" />,
  names: <text x="3" y="11.5" fill="var(--text)" fontSize="12.5" fontWeight="600">Ab</text>,
  rivers: <path d="M1 4C8 3 10 11 17 9S23 6 25 7" fill="none" stroke="var(--water)" strokeWidth="1.8" />,
  grid: <path d="M1 7H25M8 1V13M18 1V13" stroke="var(--text-3)" />,
}
const MARK_NAMES: [keyof Shown, string][] = [['settlements', 'Settlements'], ['routes', 'Trade routes'], ['wars', 'Wars and armies'], ['hazards', 'Natural hazards'], ['names', 'Names'], ['rivers', 'Rivers'], ['grid', 'Degree lines']]

export function MarkSwitches({ shown, counts, onChange }: { shown: Shown; counts: Partial<Record<keyof Shown, number>>; onChange: (key: keyof Shown, on: boolean) => void }) {
  return (
    <section className="mv-block mv-marks" aria-label="Drawn on the map">
      <h3>Drawn on the map</h3>
      {MARK_NAMES.map(([key, name]) => (
        <label key={key}>
          <input type="checkbox" checked={shown[key]} onChange={(e) => onChange(key, e.target.checked)} />
          <svg width="26" height="14" aria-hidden="true">{SAMPLES[key]}</svg>
          <span>{name}</span>
          {counts[key] !== undefined && <b>{counts[key] === 0 ? 'none now' : counts[key]!.toLocaleString('en')}</b>}
        </label>
      ))}
    </section>
  )
}

export function MapBar({ centre, home, zoom, onCentre, onZoom, onHome, onPeople }: { centre: number; home: number; zoom: number; onCentre: (rad: number) => void; onZoom: (factor: number) => void; onHome: () => void; /** Absent when nobody lives on the map in view. */ onPeople: (() => void) | undefined }) {
  const id = useId(), deg = Math.round((centre * 180) / Math.PI)
  const text = deg === 0 || Math.abs(deg) === 180 ? `${Math.abs(deg)}°` : `${Math.abs(deg)}° ${deg > 0 ? 'E' : 'W'}`
  return (
    <div className="mv-bar">
      <div role="group" aria-label="Zoom">
        <button type="button" onClick={() => onZoom(1 / 1.6)} disabled={zoom <= 1.001} aria-label="Zoom out">−</button>
        <button type="button" onClick={() => onZoom(1.6)} aria-label="Zoom in">+</button>
        <button type="button" onClick={onHome} disabled={zoom <= 1.001}>Whole planet</button>
        <button type="button" onClick={onPeople} disabled={!onPeople}>Settled land</button>
      </div>
      <div className="mv-meridian">
        <span aria-hidden="true">Centre longitude</span>
        <input id={id} type="range" min={-180} max={180} step={1} value={deg} aria-label="Centre longitude" aria-valuetext={text} onChange={(e) => onCentre((Number(e.target.value) * Math.PI) / 180)} />
        <output htmlFor={id}>{text}</output>
        <button type="button" onClick={() => onCentre(home)} disabled={Math.abs(home - centre) < 0.009} title="Centre the map so its edge cuts the least land">Keep land whole</button>
      </div>
    </div>
  )
}
