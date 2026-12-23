import { useMemo, useState } from 'react'
import { compare } from '../../sim/history/query.ts'
import type { HistoryScope } from '../../sim/history/query.ts'
import type { HistoricalEvent, World } from '../../sim/types.ts'
import { useStore } from '../state/store.ts'
import { Empty, Field, formatNumber, formatPercent, humanize, Note, Tabs } from '../ui/kit.tsx'
import { EntityPicker, StoredStatus, useScopeFacts, useStoredEvents, yearNumber } from './historyParts.tsx'
import type { ScopeFacts } from './historyParts.tsx'

type Pair = 'civ' | 'settlement' | 'period'
interface Period { from: number; to: number }
interface CompareState { pair: Pair; civ: [number, number]; settlement: [number, number]; period: [Period, Period] | null; align: 'calendar' | 'age' }
const memory: { state: CompareState } = { state: { pair: 'civ', civ: [0, 0], settlement: [0, 0], period: null, align: 'calendar' } }

/** Labels from the engine that need their unit said. */
const WITH_UNIT: Record<string, string> = { Area: 'Land, km²', 'Yearly output': 'Yearly output, food units', 'Output per person': 'Output per person, food units' }
const shown = (v: number | string): string => (typeof v === 'number' ? formatNumber(v) : humanize(v))

interface Track { tick: readonly number[]; value: readonly number[] }
interface Measure { label: string; unit: string; a: Track; b: Track; format: (v: number) => string; /** Scale top when it is fixed, such as a share. */ top?: number }

/** The value at a moment between two samples, or null outside the record. */
function valueAt(t: Track, tick: number): number | null {
  const n = Math.min(t.tick.length, t.value.length)
  if (!n || tick < t.tick[0]! || tick > t.tick[n - 1]!) return null
  let lo = 0, hi = n - 1
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (t.tick[m]! <= tick) lo = m; else hi = m }
  const x0 = t.tick[lo]!, x1 = t.tick[hi]!
  return x1 === x0 ? t.value[lo]! : t.value[lo]! + ((t.value[hi]! - t.value[lo]!) * (tick - x0)) / (x1 - x0)
}

/**
 * Small charts stacked on one time scale with a shared cursor. The kit's LineChart needs both lines to
 * exist at every sample; here one side may begin later or end earlier, and that part stays empty.
 */
function AlignedCharts({ measures, names, offset, calendar }: { measures: Measure[]; names: [string, string]; offset: [number, number]; calendar: boolean }) {
  const [at, setAt] = useState<number | null>(null)
  const W = 640, H = 104
  const range = useMemo(() => {
    let lo = Infinity, hi = -Infinity
    for (const m of measures) for (const [t, o] of [[m.a, offset[0]], [m.b, offset[1]]] as const) if (t.tick.length) { lo = Math.min(lo, t.tick[0]! - o); hi = Math.max(hi, t.tick.at(-1)! - o) }
    return hi > lo ? { lo, hi } : null
  }, [measures, offset[0], offset[1]])
  if (!range) return <Empty>Neither side has enough recorded history to draw yet.</Empty>
  const x = (t: number): number => ((t - range.lo) / (range.hi - range.lo)) * W
  const label = (t: number): string => (calendar ? `Year ${yearNumber(t)}` : t < 4 ? 'Start' : `After ${yearNumber(t)} years`)
  return (
    <div className="hist-charts">
      {measures.map((m) => {
        const sides = [{ t: m.a, o: offset[0] }, { t: m.b, o: offset[1] }]
        const top = m.top ?? Math.max(1e-9, ...m.a.value, ...m.b.value)
        const y = (v: number): number => H - 1 - (v / top) * (H - 8)
        return (
          <figure key={m.label}>
            <figcaption><h3>{m.label}{m.unit && <span>, {m.unit}</span>}</h3>
              <p>{sides.map((s, i) => {
                const n = s.t.value.length, v = at === null ? (n ? s.t.value[n - 1]! : null) : valueAt(s.t, at + s.o)
                return <span key={i} data-side={i}>{names[i]} <b>{v === null ? 'no record' : m.format(v)}</b></span>
              })}</p>
            </figcaption>
            <svg className="k-chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" height={H} role="img"
              aria-label={`${m.label}. ${sides.map((s, i) => `${names[i]}: ${s.t.value.length ? `from ${m.format(s.t.value[0]!)} to ${m.format(s.t.value.at(-1)!)}` : 'no record'}`).join('. ')}`}
              onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAt(range.lo + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (range.hi - range.lo)) }} onPointerLeave={() => setAt(null)}>
              <path d={`M0 ${H - 1}H${W}`} className="hist-base" />
              {sides.map((s, i) => s.t.tick.length > 1 && <path key={i} data-side={i} className="hist-series" d={`M${s.t.tick.map((t, k) => `${x(t - s.o).toFixed(1)} ${y(s.t.value[k] ?? 0).toFixed(1)}`).join('L')}`} />)}
              {at !== null && <path d={`M${x(at)} 0V${H}`} className="hist-cursor" />}
            </svg>
            <p className="hist-axis"><span>{label(range.lo)}</span><span>{at === null ? `Top of scale ${m.format(top)}` : label(at)}</span><span>{label(range.hi)}</span></p>
          </figure>
        )
      })}
    </div>
  )
}

/** Facts about the whole planet between two moments, counted from the yearly record and the loaded events. */
function periodFacts(w: World, events: readonly HistoricalEvent[], p: Period): Record<string, string> {
  const s = w.stats
  const inside = s.tick.map((t, i) => (t >= p.from && t <= p.to ? i : -1)).filter((i) => i >= 0)
  const first = inside[0], last = inside.at(-1)
  const sum = (xs: number[]): number => inside.reduce((n, i) => n + (xs[i] ?? 0), 0)
  const happened = (...types: string[]): string => events.filter((e) => e.tick >= p.from && e.tick <= p.to && e.importance >= 2 && types.includes(e.type)).length.toLocaleString('en')
  if (first === undefined || last === undefined) return {}
  return {
    'People at the start': formatNumber(s.population[first]!), 'People at the end': formatNumber(s.population[last]!), 'Most people at once': formatNumber(Math.max(...inside.map((i) => s.population[i]!))),
    Births: formatNumber(sum(s.births)), Deaths: formatNumber(sum(s.deaths)), 'Technologies gained': formatNumber(s.techs[last]! - s.techs[first]!),
    'Civilizations at the end': formatNumber(s.civs[last]!), 'Settlements at the end': formatNumber(s.settlements[last]!), 'Literate at the end': formatPercent(s.literacy[last]!),
    'Wars begun': happened('war_declared'), 'Famines and epidemics': happened('famine', 'epidemic', 'pandemic'), 'Discoveries and inventions': happened('discovery', 'invention'),
  }
}

export function Compare({ world: w, rev }: { world: World; rev: number }) {
  const [state, setState] = useState(memory.state)
  const events = useStore((s) => s.events)
  const set = (patch: Partial<CompareState>): void => { memory.state = { ...state, ...patch }; setState(memory.state) }
  const { pair } = state
  // Until someone chooses, the two largest living ones are shown.
  const fallback = useMemo(() => {
    const two = <T extends { id: number; endedTick: number; population: number }>(all: readonly T[]): [number, number] => {
      const s = [...all].sort((a, b) => Number(a.endedTick >= 0) - Number(b.endedTick >= 0) || b.population - a.population)
      return [s[0]?.id ?? 0, s[1]?.id ?? 0]
    }
    return { civ: two(w.civs.all()), settlement: two(w.settlements.all()) }
  }, [w, rev])
  const half = Math.floor(w.tick / 8) * 4
  const period = state.period ?? [{ from: 0, to: half }, { from: half, to: w.tick }]
  const ids: [number, number] = pair === 'period' ? [0, 0] : [state[pair][0] || fallback[pair][0], state[pair][1] || fallback[pair][1]]
  const scopes = useMemo<[HistoryScope, HistoryScope]>(() => (pair === 'period' ? [{ kind: 'planet' }, { kind: 'planet' }] : [{ kind: pair, id: ids[0] }, { kind: pair, id: ids[1] }]), [pair, ids[0], ids[1]])
  const a = useScopeFacts(w, scopes[0], rev), b = useScopeFacts(w, scopes[1], rev)
  // Counts are only fair when the smaller events of both sides are in memory too.
  const [sa, sb] = pair === 'period' ? period : [a, b]
  const first = useStoredEvents(sa.from, sa.to), second = useStoredEvents(sb.from, sb.to)
  const names: [string, string] = pair === 'period' ? period.map((p) => `Years ${yearNumber(p.from)} to ${yearNumber(p.to)}`) as [string, string] : [a.name, b.name]

  const rows = useMemo((): ReturnType<typeof compare> => {
    if (pair !== 'period') return compare(w, events, scopes[0], scopes[1])
    const [fa, fb] = [periodFacts(w, events, period[0]), periodFacts(w, events, period[1])]
    return Object.keys({ ...fa, ...fb }).map((label) => ({ label, a: fa[label] ?? 'No record', b: fb[label] ?? 'No record' }))
  }, [w, rev, events, pair, scopes, period[0].from, period[0].to, period[1].from, period[1].to])

  const measures = useMemo((): Measure[] => {
    if (pair === 'period') {
      const s = w.stats
      const cut = (xs: number[], p: Period): Track => { const at = s.tick.map((t, i) => (t >= p.from && t <= p.to ? i : -1)).filter((i) => i >= 0); return { tick: at.map((i) => s.tick[i]!), value: at.map((i) => xs[i]!) } }
      const m = (label: string, unit: string, xs: number[], format = formatNumber): Measure => ({ label, unit, a: cut(xs, period[0]), b: cut(xs, period[1]), format })
      return [m('Population', 'people', s.population), m('Settlements', '', s.settlements), m('Civilizations', '', s.civs), m('Technologies in use', '', s.techs), m('Life expectancy at birth', 'years', s.lifeExpectancy), m('Land under forest', 'share of all land', s.forest, formatPercent)]
    }
    if (pair === 'settlement') {
      const [x, y] = [w.settlements.get(ids[0])?.series, w.settlements.get(ids[1])?.series]
      if (!x || !y) return []
      return [
        { label: 'Population', unit: 'people', a: { tick: x.tick, value: x.population }, b: { tick: y.tick, value: y.population }, format: formatNumber },
        { label: 'Prosperity', unit: 'of 100', a: { tick: x.tick, value: x.prosperity }, b: { tick: y.tick, value: y.prosperity }, format: (v) => String(Math.round(v * 100)), top: 1 },
      ]
    }
    const [x, y] = [w.civs.get(ids[0])?.series, w.civs.get(ids[1])?.series]
    if (!x || !y) return []
    const m = (label: string, unit: string, key: 'population' | 'area' | 'output' | 'tech' | 'stability', format = formatNumber, top?: number): Measure => ({ label, unit, a: { tick: x.tick, value: x[key] }, b: { tick: y.tick, value: y[key] }, format, top })
    return [m('Population', 'people', 'population'), m('Land', 'km²', 'area'), m('Yearly output', 'food units', 'output'), m('Technologies known', '', 'tech'), m('Stability of government', 'of 100', 'stability', (v) => String(Math.round(v * 100)), 1)]
  }, [w, rev, pair, ids[0], ids[1], period[0].from, period[0].to, period[1].from, period[1].to])

  const calendar = pair !== 'period' && state.align === 'calendar'
  const offset: [number, number] = calendar ? [0, 0] : pair === 'period' ? [period[0].from, period[1].from] : [a.from, b.from]
  const missing = pair !== 'period' && (!ids[0] || !ids[1])
  const facts: [ScopeFacts, ScopeFacts] = [a, b]
  const choose = (side: 0 | 1, id: number): void => { if (pair !== 'period') { const next: [number, number] = [...ids]; next[side] = id; set({ [pair]: next }) } }

  return (
    <div className="hist-compare">
      <Tabs<Pair> label="What to compare" value={pair} onChange={(id) => set({ pair: id })} tabs={[{ id: 'civ', label: 'Two civilizations' }, { id: 'settlement', label: 'Two settlements' }, { id: 'period', label: 'Two periods' }]} />
      {missing
        ? <Empty>{pair === 'civ' ? 'Two civilizations are needed for a comparison. This world has fewer.' : 'Two settlements are needed for a comparison. This world has fewer.'}</Empty>
        : (
          <div className="hist-beside">
            <div>
              <table className="hist-table">
                <thead><tr><td />{([0, 1] as const).map((side) => (
                  <th key={side} scope="col" data-side={side} aria-label={names[side]}>
                    {pair === 'period'
                      ? <YearRange side={side} value={period[side]} now={w.tick} onChange={(p) => set({ period: side ? [period[0], p] : [p, period[1]] })} />
                      : <EntityPicker world={w} kind={pair} value={ids[side]} name={facts[side].name} label={side ? 'With' : 'Compare'} onPick={(id) => choose(side, id)} />}
                  </th>
                ))}</tr></thead>
                <tbody>{rows.map((r) => <tr key={r.label}><th scope="row">{WITH_UNIT[r.label] ?? r.label}</th><td>{shown(r.a)}</td><td>{shown(r.b)}</td></tr>)}</tbody>
              </table>
              {rows.length > 0
                ? <Note>{first.missing + second.missing > 0 ? 'Events are counted from those loaded so far. Major ones are always among them.' : 'All stored events of both sides are counted.'}{pair !== 'period' && ' Each side counts what happened between its beginning and its end.'}{pair === 'civ' && ' One food unit feeds one adult for one season.'}</Note>
                : <Empty>There is nothing measured to compare here yet.</Empty>}
              <div className="hist-status" aria-live="polite"><StoredStatus stored={first.busy || first.error || first.missing >= second.missing ? first : second} /></div>
            </div>
            <div>
              {pair !== 'period' && <Tabs label="Line up by" value={state.align} onChange={(align) => set({ align })} tabs={[{ id: 'calendar', label: 'Same calendar years' }, { id: 'age', label: 'Years since each began' }]} />}
              <AlignedCharts measures={measures} names={names} offset={offset} calendar={calendar} />
            </div>
          </div>
        )}
    </div>
  )
}

/** First and last year as numbers, corrected when the field is left. */
function YearRange({ side, value, now, onChange }: { side: number; value: Period; now: number; onChange: (p: Period) => void }) {
  const last = Math.floor(now / 4)
  const field = (key: 'from' | 'to', label: string) => (
    <Field label={label}>
      <input type="number" key={`${key}${value[key]}`} min={0} max={last} defaultValue={Math.floor(value[key] / 4)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
        onBlur={(e) => {
          const year = Math.max(0, Math.min(last, Math.round(Number(e.target.value) || 0)))
          const next = key === 'from' ? { from: Math.min(year * 4, value.to - 4), to: value.to } : { from: value.from, to: Math.max(year * 4, value.from + 4) }
          if (next.from !== value.from || next.to !== value.to) onChange(next)
          else e.target.value = String(Math.floor(value[key] / 4))
        }} />
    </Field>
  )
  return <div className="hist-years" role="group" aria-label={side ? 'Second period' : 'First period'}>{field('from', 'From year')}{field('to', 'To year')}</div>
}
