import { useMemo, useRef, useState } from 'react'
import type { Civ, HistoricalEvent, World } from '../../sim/types.ts'
import { actions, useStore } from '../state/store.ts'
import { Button, cssColor, Empty } from '../ui/kit.tsx'
import { useWidth } from './directoryIndex.tsx'
import { spanText, yearNumber } from './historyParts.tsx'

const LANE = 46, THICK = 24, TOP = 34, BEND = 24
const FIRST_SHOWN = 60

/** Civ that took in another one, by the merger event that names both. Unknown ends are left open. */
export function mergers(w: World, events: readonly HistoricalEvent[]): Map<number, number> {
  const into = new Map<number, number>()
  const read = (e: { type: string; tick: number; civs: number[] }): void => {
    if (e.type !== 'civ_merged') return
    for (const id of e.civs) {
      const c = w.civs.get(id)
      if (!c || c.endedTick < 0 || Math.abs(c.endedTick - e.tick) > 8) continue
      const other = e.civs.find((x) => { const o = w.civs.get(x); return x !== id && o && o.foundedTick <= e.tick && (o.endedTick < 0 || o.endedTick > e.tick) })
      if (other) into.set(id, other)
    }
  }
  w.history.landmarks.forEach(read)
  events.forEach(read)
  return into
}

const peak = (c: Civ): number => c.series.population.reduce((a, b) => Math.max(a, b), c.endedTick < 0 ? c.population : 0)

interface Placed { civ: Civ; y: number; end: number; ribbon: string; /** Thickness where it begins and ends. */ start: number; stop: number; label: { x: number; y: number } }

/** Each civilization as a band as thick as its population. Splits leave their parent, mergers flow into their successor. */
export function Descent({ world: w, rev }: { world: World; rev: number }) {
  const events = useStore((s) => s.events)
  const selection = useStore((s) => s.selection)
  const box = useRef<HTMLDivElement>(null)
  const width = Math.max(640, useWidth(box))
  const [all, setAll] = useState(false)
  const [over, setOver] = useState<number | null>(null)
  const into = useMemo(() => mergers(w, events), [w, rev, events])

  const chosen = useMemo(() => {
    const civs = w.civs.all()
    if (all || civs.length <= FIRST_SHOWN) return [...civs]
    const keep = new Set([...civs].sort((a, b) => peak(b) - peak(a)).slice(0, FIRST_SHOWN).map((c) => c.id))
    // Ancestors stay, so no line starts from nowhere.
    for (const id of [...keep]) for (let c = w.civs.get(id); c && c.parentId && !keep.has(c.parentId); c = w.civs.get(c.parentId)) keep.add(c.parentId)
    return civs.filter((c) => keep.has(c.id))
  }, [w, rev, all])

  const plot = useMemo(() => {
    if (!chosen.length) return null
    const first = Math.min(...chosen.map((c) => c.foundedTick)), t0 = Math.max(0, first - (w.tick - first) * 0.04)
    const x = (t: number): number => 4 + ((t - t0) / Math.max(1, w.tick - t0)) * (width - 12)
    const most = Math.max(1, ...chosen.map(peak))
    const thick = (n: number): number => Math.max(1.5, (n / most) * THICK)
    const lanes: { from: number; to: number }[][] = []
    const laneOf = new Map<number, number>()
    const free = (lane: number, from: number, to: number): boolean => !lanes[lane]!.some((s) => from < s.to && to > s.from)
    for (const c of [...chosen].sort((a, b) => a.foundedTick - b.foundedTick || a.id - b.id)) {
      // A lane is taken until the name has room as well as the band.
      const from = x(c.foundedTick) - BEND - 6, to = Math.max(x(c.endedTick < 0 ? w.tick : c.endedTick) + BEND, x(c.foundedTick) + c.name.length * 8 + 12)
      const near = laneOf.get(c.parentId) ?? lanes.length
      let lane = lanes.map((_, i) => i).filter((i) => free(i, from, to)).sort((a, b) => Math.abs(a - near) - Math.abs(b - near))[0]
      // A new lane is cheaper to read than a link across half the drawing.
      if (lane === undefined || (laneOf.has(c.parentId) && Math.abs(lane - near) > 6)) { lane = lanes.length; lanes.push([]) }
      lanes[lane]!.push({ from, to })
      laneOf.set(c.id, lane)
    }
    const y = (id: number): number => TOP + laneOf.get(id)! * LANE + LANE * 0.66
    const placed: Placed[] = chosen.map((c) => {
      const stop = c.endedTick < 0 ? w.tick : c.endedTick, cy = y(c.id), s = c.series
      const points: [number, number][] = s.tick.map((t, i) => [x(Math.min(stop, t)), thick(s.population[i]!) / 2])
      if (!points.length) points.push([x(c.foundedTick), thick(c.population) / 2])
      if (points[0]![0] > x(c.foundedTick)) points.unshift([x(c.foundedTick), points[0]![1]])
      if (points.at(-1)![0] < x(stop)) points.push([x(stop), c.endedTick < 0 ? thick(c.population) / 2 : points.at(-1)![1]])
      const upper = points.map(([px, h]) => `${px.toFixed(1)} ${(cy - h).toFixed(1)}`), lower = points.map(([px, h]) => `${px.toFixed(1)} ${(cy + h).toFixed(1)}`).reverse()
      // The name sits just above the part of the band below it.
      const left = points[0]![0], rise = Math.max(...points.filter(([px]) => px <= left + c.name.length * 8 + 8).map(([, h]) => h))
      return { civ: c, y: cy, end: x(stop), label: { x: Math.min(left, width - c.name.length * 8), y: cy - rise - 5 }, ribbon: `M${upper.join('L')}L${lower.join('L')}Z`, start: points[0]![1] * 2, stop: points.at(-1)![1] * 2 }
    })
    const shown = new Set(chosen.map((c) => c.id))
    const links = placed.flatMap((p) => {
      const out: { key: string; d: string; color: number; width: number }[] = []
      const bend = (x0: number, y0: number, x1: number, y1: number): string => `M${x0} ${y0}C${x0 + BEND * 0.7} ${y0} ${x1 - BEND * 0.7} ${y1} ${x1} ${y1}`
      const at = x(p.civ.foundedTick)
      if (shown.has(p.civ.parentId)) out.push({ key: `s${p.civ.id}`, d: bend(at - BEND, y(p.civ.parentId), at + 1, p.y), color: p.civ.color, width: p.start })
      const next = into.get(p.civ.id)
      if (next && shown.has(next)) out.push({ key: `m${p.civ.id}`, d: bend(p.end - 1, p.y, p.end + BEND, y(next)), color: p.civ.color, width: p.stop })
      return out
    })
    const years = (w.tick - t0) / 4, unit = 10 ** Math.floor(Math.log10(Math.max(10, years / 4)))
    const step = [1, 2, 5, 10].map((k) => k * unit).find((s) => years / s <= width / 130) ?? unit * 10
    const axis = Array.from({ length: Math.floor(years / step) + 1 }, (_, i) => (Math.ceil(t0 / 4 / step) + i) * step).filter((yr) => yr * 4 <= w.tick).map((yr) => ({ year: yr, x: x(yr * 4) }))
    return { placed, links, axis, height: TOP + lanes.length * LANE + 10, most }
  }, [w, rev, chosen, into, width])

  if (!plot) return <Empty>No civilization has formed yet, so there is nothing to draw.</Empty>
  const total = w.civs.size
  const picked = selection?.kind === 'civ' ? selection.id : null
  const focus = w.civs.get(over ?? picked ?? 0)
  const about = (c: Civ): string => {
    const next = into.get(c.id), parent = w.civs.get(c.parentId)
    return `${c.name}, ${spanText(c.foundedTick, c.endedTick, w.tick)}. ${parent ? `Split from ${parent.name}. ` : ''}At most ${peak(c).toLocaleString('en')} people.${next ? ` Merged into ${w.civs.get(next)!.name}.` : c.endedTick >= 0 && c.endCause ? ` ${c.endCause.replace(/\.$/, '')}.` : ''}`
  }
  return (
    <div className="hist-descent">
      <p className="hist-lead">Every band is one civilization, as thick as its population. A band that leaves another split from it; a band that flows into another joined it. The thickest stands for {plot.most.toLocaleString('en')} people.</p>
      <p className="hist-readout" aria-live="polite">{focus ? about(focus) : 'Point at a band to read about it, or select it to open its record.'}</p>
      <div className="hist-flow" ref={box}>
        <svg width={width} height={plot.height} role="group" aria-label="Civilizations over time" onPointerLeave={() => setOver(null)}>
          {plot.axis.map((a) => <g key={a.year}><path className="hist-grid" d={`M${a.x} 20V${plot.height}`} /><text x={a.x} y="13" className="hist-year" textAnchor={a.x > width - 40 ? 'end' : a.x < 30 ? 'start' : 'middle'}>{a.year === plot.axis[0]!.year ? `Year ${a.year.toLocaleString('en')}` : a.year.toLocaleString('en')}</text></g>)}
          {plot.links.map((l) => <path key={l.key} d={l.d} fill="none" stroke={cssColor(l.color)} strokeWidth={l.width} opacity="0.6" />)}
          {plot.placed.map((p) => (
            <g key={p.civ.id} className="hist-civ" role="button" tabIndex={0} aria-label={about(p.civ)} data-on={p.civ.id === picked || undefined}
              onPointerEnter={() => setOver(p.civ.id)} onFocus={() => setOver(p.civ.id)} onBlur={() => setOver(null)} onClick={() => actions.select({ kind: 'civ', id: p.civ.id })}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); actions.select({ kind: 'civ', id: p.civ.id }) } }}>
              <path d={p.ribbon} fill={cssColor(p.civ.color)} />
              <text x={p.label.x} y={p.label.y}>{p.civ.name}</text>
            </g>
          ))}
        </svg>
      </div>
      {total > FIRST_SHOWN && <p className="hist-more"><span>{all ? `All ${total} civilizations are drawn.` : `The ${FIRST_SHOWN} largest of ${total} civilizations are drawn, with their ancestors.`}</span><Button onClick={() => setAll(!all)}>{all ? 'Show the largest' : 'Show all of them'}</Button></p>}
      <p className="k-note">The right edge is today, year {yearNumber(w.tick)}.</p>
    </div>
  )
}
