import { memo, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import type { HistoryState, StatSeries } from '../../../sim/types.ts'
import type { SnapshotInfo } from '../../../sim/persist/layout.ts'
import { formatNumber, formatYear } from '../../ui/kit.tsx'
import { familyColor, familyOf, markPath } from './kinds.tsx'
import type { EventFamily } from './kinds.tsx'
import { crestLine, curveAt, fitText, panView, placeLabels, populationCurve, visibleMarks, yearTicks, zoomView } from './model.ts'
import type { MarkLabel, Scale, TimeMark, TimeView } from './model.ts'

export const ERA_H = 28
const AXIS_H = 24, ROW_H = 18
const areaHeight = (compact: boolean): number => (compact ? 66 : 78)
export const plotHeight = (compact: boolean): number => ERA_H + areaHeight(compact) + AXIS_H

/** What the pointer or keyboard is on: a moment, and the event or saved moment there, if any. */
export interface Probe { tick: number; mark?: TimeMark; snap?: SnapshotInfo }
export interface PlotHistory { stats: Pick<StatSeries, 'tick' | 'population'>; eras: HistoryState['eras']; last: [tick: number, population: number] }
interface Props {
  history: PlotHistory
  /** Newest known tick; the shown world may be earlier (replay). */
  end: number
  now: number
  /** Tick where the private copy left shared history, or null. */
  branch: number | null
  marks: TimeMark[]
  snaps: SnapshotInfo[]
  scale: Scale
  setView: (v: TimeView) => void
  selected: TimeMark | null
  probe: Probe | null
  onHover: (p: Probe | null) => void
  onPin: (p: Probe | null) => void
  onOpen: (p: Probe) => void
  valueText: string
  compact: boolean
  /** Width kept free at the right of the era band for the zoom controls. */
  toolbar: number
}

// ───────── text measuring, repeated once the web font is in
let canvas: CanvasRenderingContext2D | null = null
const widths = new Map<string, number>()
function measure(text: string): number {
  let w = widths.get(text)
  if (w === undefined) {
    canvas ??= document.createElement('canvas').getContext('2d')!
    canvas.font = "13px 'Instrument Sans Variable', system-ui, sans-serif"
    w = canvas.measureText(text).width
    if (widths.size > 4000) widths.clear()
    widths.set(text, w)
  }
  return w
}
function useFontsReady(): number {
  const [n, setN] = useState(0)
  useEffect(() => { let on = true; void document.fonts.ready.then(() => { widths.clear(); if (on) setN(1) }); return () => { on = false } }, [])
  return n
}

/** Tab hanging from the baseline: a moment that can be opened. */
const notch = (x: number, y: number, half: number, h: number): string => `M${(x - half).toFixed(1)} ${y}h${2 * half}v${h - 2}l-1.5 2h${3 - 2 * half}l-1.5 -2Z`

interface EraSpan { name: string; a: number; b: number; start: boolean; left: number; text: string; current: boolean }
interface Layout { drawn: TimeMark[]; labels: MarkLabel[]; curve: ReturnType<typeof populationCurve>; y: (population: number) => number; scaleText: string; scaleRow: number; eras: EraSpan[] }

/** Everything that does not follow the pointer. */
const Backdrop = memo(function Backdrop({ now, end, branch, snaps, scale, layout, compact }: Pick<Props, 'now' | 'end' | 'branch' | 'snaps' | 'scale' | 'compact'> & { layout: Layout }) {
  const clip = useId()
  const W = scale.width, base = ERA_H + areaHeight(compact)
  const { drawn, labels, curve, y, scaleText, scaleRow, eras } = layout
  const xy = curve.points.map(([t, v]) => `${scale.x(t).toFixed(1)} ${y(v).toFixed(1)}`)
  const crest = `M${xy.join('L')}`
  const nowX = scale.x(now)
  // Named events stand out; the rest stay quiet until the pointer finds them.
  const named = new Set(labels.map((l) => l.mark.id))
  const paths = new Map<string, { family: EventFamily; quiet: boolean; d: string }>()
  for (const m of drawn) {
    const family = familyOf(m.type), quiet = !named.has(m.id) && m.importance < 5, key = family + quiet
    const d = markPath(family, scale.x(m.tick), base - 9, m.importance >= 5 ? 4.8 : quiet ? 2.7 : 3.9)
    paths.set(key, { family, quiet, d: (paths.get(key)?.d ?? '') + d })
  }
  return (
    <>
      <defs>
        <clipPath id={`${clip}a`}><rect x="0" y={ERA_H} width={W} height={base - ERA_H} /></clipPath>
        {branch !== null && <clipPath id={`${clip}b`}><rect x={scale.x(branch)} y={ERA_H - 2} width={Math.max(0, W - scale.x(branch))} height={base - ERA_H + 4} /></clipPath>}
      </defs>
      {eras.map((e) => (
        <g key={e.a}>
          {e.start && <><line className="tl-hair" x1={e.a} x2={e.a} y1={ERA_H} y2={base} /><line className="tl-era-edge" x1={e.a} x2={e.a} y1={6} y2={ERA_H} /></>}
          {e.text && <text className="tl-era" data-current={e.current || undefined} x={e.left} y={18}>{e.text}</text>}
        </g>
      ))}
      <line className="tl-hair" x1="0" x2={W} y1={ERA_H - 0.5} y2={ERA_H - 0.5} />
      {curve.points.length > 1 ? (
        <g clipPath={`url(#${clip}a)`}>
          <path className="tl-land" d={`${crest}L${xy.at(-1)!.split(' ')[0]} ${base}L${xy[0]!.split(' ')[0]} ${base}Z`} />
          <path className="tl-crest" d={crest} />
          {branch !== null && <path className="tl-crest tl-private" d={crest} clipPath={`url(#${clip}b)`} />}
        </g>
      ) : <text className="tl-label" x={W / 2} y={base - 26} textAnchor="middle">The population record begins with the first full year.</text>}
      {scaleText && <text className="tl-scale" x={20} y={ERA_H + 15 + scaleRow * ROW_H}>{scaleText}</text>}
      {labels.map((l) => {
        const row = ERA_H + 11 + l.row * ROW_H
        return (
          <g key={l.mark.id}>
            <path className="tl-leader" d={`M${l.x.toFixed(1)} ${row - 5}V${base - 15}`} />
            <text className="tl-label" data-major={l.mark.importance >= 5 || undefined} x={l.left < l.x ? l.right : l.left} textAnchor={l.left < l.x ? 'end' : 'start'} y={row + 4}>{l.text}</text>
          </g>
        )
      })}
      {[...paths].sort((a, b) => Number(b[1].quiet) - Number(a[1].quiet)).map(([key, { family, quiet, d }]) => <path key={key} className="tl-mark" data-quiet={quiet || undefined} d={d} fill={familyColor(family)} fillRule="evenodd" />)}
      {now < end - 1 && nowX < W && <rect className="tl-later" x={Math.max(0, nowX)} y={ERA_H} width={W - Math.max(0, nowX)} height={base - ERA_H} />}
      <line className="tl-base" x1="0" x2={W} y1={base + 0.5} y2={base + 0.5} />
      <path className="tl-notches" d={snaps.map((s) => scale.x(s.tick)).filter((x) => x > 0 && x < W).map((x) => notch(x, base, 3, 6)).join('')} />
      {nowX >= 0 && nowX <= W && (
        <g className="tl-now">
          <line x1={nowX} x2={nowX} y1={ERA_H} y2={base + 7} />
          <circle cx={nowX} cy={y(curveAt(curve.points, now))} r="4" />
        </g>
      )}
    </>
  )
})

/** Round years along the axis; the one under the crosshair tag steps aside. */
function YearLabels({ scale, base, compact, cursor }: { scale: Scale; base: number; compact: boolean; cursor: number | null }) {
  return yearTicks(scale, compact ? 72 : 92).map((year, i) => {
    const x = scale.x(year * 4)
    if (x < 8 || x > scale.width - 30) return null
    return (
      <g key={year}>
        <line className="tl-base" x1={x} x2={x} y1={base} y2={base + 5} />
        {(cursor === null || Math.abs(x + (x < 40 ? 20 : 0) - cursor) > 76) && <text className="tl-year" x={x} y={base + 20} textAnchor={x < 40 ? 'start' : 'middle'}>{i === 0 ? `Year ${year.toLocaleString('en')}` : year.toLocaleString('en')}</text>}
      </g>
    )
  })
}

/** The plot: eras, population silhouette, event marks, saved moments, playhead. One slider for pointer and keyboard. */
export function Plot(props: Props) {
  const { history, end, now, marks, snaps, scale, setView, selected, probe, onHover, onPin, onOpen, valueText, compact, toolbar, branch } = props
  const ref = useRef<HTMLDivElement>(null)
  const hint = useId()
  const fonts = useFontsReady()
  const base = ERA_H + areaHeight(compact)
  const layout = useMemo((): Layout => {
    const curve = populationCurve(history.stats, history.last, scale)
    const drawn = visibleMarks(marks, scale, compact ? 18 : 13)
    const y = (v: number): number => base - (v / Math.max(1, curve.max)) * (base - ERA_H - 8)
    const nowX = scale.x(now), W = scale.width
    const written = `${formatNumber(curve.max)} people`, scaleEnd = 26 + measure(written)
    const scaleText = curve.points.length > 1 && nowX > scaleEnd ? written : ''
    const crest = crestLine(curve.points, scale, y)
    // Text stays clear of the population line: wholly above it or wholly inside the silhouette.
    const struck = (left: number, right: number, row: number): boolean => {
      const top = ERA_H + 3 + row * ROW_H, under = crest.subarray(Math.max(0, Math.floor(left)), Math.max(1, Math.ceil(right)))
      return Math.min(...under) < top + 15 && Math.max(...under) > top
    }
    const scaleRow = struck(20, scaleEnd, 0) ? 1 : 0
    const labels = placeLabels(drawn, scale, measure, {
      rows: compact ? 2 : 3, maxWidth: compact ? 170 : 240, limit: Math.ceil(W / 150),
      blocked: (left, right, row) => (left < nowX + 2 && right > nowX - 2) || (row === scaleRow && scaleText !== '' && left < scaleEnd) || struck(left, right, row),
    })
    const eras = history.eras.flatMap((e, i): EraSpan[] => {
      const to = e.toTick > e.fromTick ? e.toTick : history.eras[i + 1]?.fromTick ?? end
      const a = Math.max(scale.x(e.fromTick), 0), b = Math.min(scale.x(to), W)
      if (b <= 0 || a >= W) return []
      const start = e.fromTick > scale.from, left = Math.max(a + (start ? 8 : 0), 20)
      const text = fitText(e.name, Math.max(0, Math.min(b, W - toolbar) - left - 8), measure)
      // A stub of a name says nothing; the crosshair names the era instead.
      return [{ name: e.name, a, b, start, left, text: text.length >= Math.min(e.name.length, 14) ? text : '', current: now >= e.fromTick && (now <= to || i === history.eras.length - 1) }]
    })
    return { curve, drawn, labels, y, scaleText, scaleRow, eras }
  }, [history, marks, scale, now, end, compact, toolbar, base, fonts])

  /** The thing under a point: label, mark or saved moment within reach; otherwise just the moment. */
  const probeAt = (x: number, y: number, reach: number): Probe => {
    const tick = Math.max(0, Math.min(end, Math.round(scale.tick(x))))
    const near = <T,>(items: T[], at: (i: T) => number, limit: number): T | undefined => {
      let best: T | undefined, d = limit
      for (const i of items) { const q = Math.abs(scale.x(at(i)) - x); if (q <= d) { d = q; best = i } }
      return best
    }
    const snap = near(snaps, (s) => s.tick, reach)
    if (y >= base - 1 && snap) return { tick: snap.tick, snap }
    if (y >= ERA_H && y < base) {
      const row = Math.floor((y - ERA_H - 2) / ROW_H)
      const label = layout.labels.find((l) => l.row === row && x >= Math.min(l.left, l.x) - 4 && x <= Math.max(l.right, l.x) + 4)
      const mark = label?.mark ?? near(layout.drawn, (m) => m.tick, reach - 2)
      if (mark) return { tick: mark.tick, mark }
    }
    return snap ? { tick: snap.tick, snap } : { tick }
  }

  // ── pointer: hover reads, click opens, drag pans when zoomed in, two fingers zoom
  const pointers = useRef(new Map<number, number>())
  const drag = useRef({ x: 0, moved: false, scale })
  const local = (e: { clientX: number; clientY: number }): [number, number] => { const r = ref.current!.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] }
  const reachOf = (e: ReactPointerEvent): number => (e.pointerType === 'touch' ? 20 : 11)
  const zoomed = scale.to - scale.from < Math.max(end, 40)
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    const [x, y] = local(e)
    pointers.current.set(e.pointerId, x)
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x, moved: false, scale }
    if (pointers.current.size === 2) drag.current.moved = true
    onHover(probeAt(x, y, reachOf(e)))
  }
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const [x, y] = local(e)
    const held = pointers.current
    const before = held.get(e.pointerId)
    if (before !== undefined && held.size === 2) {
      const other = [...held].find(([id]) => id !== e.pointerId)![1]
      const was = Math.abs(before - other), is = Math.abs(x - other)
      if (was > 10 && is > 10) setView(zoomView(scale, end, was / is, scale.tick((x + other) / 2)))
      held.set(e.pointerId, x)
      return
    }
    if (before !== undefined) {
      if (Math.abs(x - drag.current.x) > 4) drag.current.moved = true
      if (drag.current.moved && zoomed) {
        const s = drag.current.scale
        setView(panView(s, end, s.tick(drag.current.x) - s.tick(x)))
        onHover(null)
        return
      }
    }
    onHover(probeAt(x, y, reachOf(e)))
  }
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const known = pointers.current.delete(e.pointerId)
    if (!known) return
    const p = probeAt(...local(e), reachOf(e))
    if (drag.current.moved) { if (e.pointerType === 'touch' && !zoomed) onPin(p); return }
    if (p.mark || p.snap) onOpen(p)
    // A plain year stays put when there is a saved moment to offer for it.
    else onPin(snaps.length && Math.abs(p.tick - now) > 3 ? p : null)
  }
  // React attaches wheel listeners as passive; zooming has to stop the page from scrolling.
  const wheel = useRef<(e: WheelEvent) => void>(() => {})
  wheel.current = (e) => {
    e.preventDefault()
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) setView(panView(scale, end, (e.deltaX / scale.width) * (scale.to - scale.from)))
    else setView(zoomView(scale, end, Math.exp(Math.max(-80, Math.min(80, e.deltaY)) * 0.004), scale.tick(local(e)[0])))
  }
  useEffect(() => {
    const el = ref.current!
    const fn = (e: WheelEvent): void => wheel.current(e)
    el.addEventListener('wheel', fn, { passive: false })
    return () => el.removeEventListener('wheel', fn)
  }, [])

  // ── keyboard
  const go = (p: Probe): void => {
    onPin(p)
    if (p.tick < scale.from || p.tick > scale.to) setView(panView(scale, end, p.tick - (scale.from + scale.to) / 2))
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const at = probe?.tick ?? now
    const step = Math.max(4, Math.round((scale.to - scale.from) / 400) * 4)
    const dir = e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'PageUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' || e.key === 'PageDown' ? -1 : 0
    if (dir && (e.shiftKey || e.key.startsWith('Page'))) {
      const stops: Probe[] = [...layout.drawn.map((mark) => ({ tick: mark.tick, mark })), ...snaps.map((snap) => ({ tick: snap.tick, snap }))].sort((a, b) => a.tick - b.tick)
      const next = dir > 0 ? stops.find((s) => s.tick > at) : stops.findLast((s) => s.tick < at)
      if (next) go(next)
    } else if (dir) go({ tick: Math.max(0, Math.min(end, at + dir * step)) })
    else if (e.key === 'Home') go({ tick: 0 })
    else if (e.key === 'End') go({ tick: end })
    else if (e.key === 'Enter' || e.key === ' ') { if (probe) onOpen(probe) }
    else if (e.key === 'Escape' && probe) onPin(null)
    else if (e.key === '+' || e.key === '=') setView(zoomView(scale, end, 0.5, at))
    else if (e.key === '-') setView(zoomView(scale, end, 2, at))
    else if (e.key === '0') setView(null)
    else return
    e.preventDefault()
  }

  return (
    <div className="tl-plot" ref={ref} role="slider" tabIndex={0} aria-label="Moment in history" aria-valuemin={0} aria-valuemax={Math.floor(end / 4)} aria-valuenow={Math.floor((probe?.tick ?? now) / 4)} aria-valuetext={valueText} aria-describedby={hint}
      data-hit={probe?.mark || probe?.snap ? true : undefined} data-event={probe?.mark ? true : undefined} style={{ height: plotHeight(compact) }}
      onBlur={(e) => { if (!e.currentTarget.closest('.tl')?.contains(e.relatedTarget)) onPin(null) }}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={(e) => { pointers.current.delete(e.pointerId); onHover(null) }} onPointerLeave={() => { if (!pointers.current.size) onHover(null) }} onKeyDown={onKeyDown}>
      <svg width={scale.width} height={plotHeight(compact)} aria-hidden="true">
        <Backdrop now={now} end={end} branch={branch} snaps={snaps} scale={scale} layout={layout} compact={compact} />
        <YearLabels scale={scale} base={base} compact={compact} cursor={probe ? scale.x(probe.tick) : null} />
        {selected && selected !== probe?.mark && <path className="tl-mark tl-selected" d={markPath(familyOf(selected.type), scale.x(selected.tick), base - 9, 5.6)} fillRule="evenodd" />}
        {probe && <Cursor probe={probe} scale={scale} base={base} layout={layout} />}
      </svg>
      <span id={hint} hidden>Arrow keys move by years. Shift with arrow keys jumps between events and saved moments. Enter opens the one you are on. Plus, minus and zero zoom.</span>
    </div>
  )
}

/** Crosshair with its year on the axis and, on an event, the full title. */
function Cursor({ probe, scale, base, layout }: { probe: Probe; scale: Scale; base: number; layout: Layout }) {
  const x = scale.x(probe.tick), W = scale.width
  if (x < -1 || x > W + 1) return null
  const tag = probe.snap ? `Open ${formatYear(probe.tick).toLowerCase()}` : formatYear(probe.tick)
  const tw = measure(tag) + 16, tx = Math.max(4, Math.min(W - tw - 4, x - tw / 2))
  const era = layout.eras.find((e) => x >= e.a && x < e.b)
  const ew = era && !era.text ? measure(era.name) + 14 : 0
  const ex = Math.max(4, Math.min(W - ew - 4, x - ew / 2))
  let title = null
  if (probe.mark) {
    const placed = layout.labels.find((l) => l.mark.id === probe.mark!.id)
    const text = fitText(probe.mark.title, Math.min(420, W - 60), measure)
    const w = measure(text) + 14, y = ERA_H + 11 + (placed?.row ?? 0) * ROW_H
    const left = placed ? placed.left >= placed.x : x + w + 6 < W
    const lx = Math.max(4, Math.min(W - w - 4, left ? x + 1 : x - 1 - w))
    const f = familyOf(probe.mark.type)
    title = (
      <>
        <rect className="tl-tag" x={lx} y={y - 9} width={w} height={ROW_H} rx="4" />
        <text className="tl-title" x={lx + 7} y={y + 4}>{text}</text>
        <path className="tl-mark" d={markPath(f, x, base - 9, 5.6)} fill={familyColor(f)} fillRule="evenodd" />
      </>
    )
  }
  return (
    <g className="tl-cursor">
      <line x1={x} x2={x} y1={ERA_H} y2={base + 4} />
      {ew > 0 && <><rect className="tl-tag" x={ex} y={5} width={ew} height={ROW_H} rx="4" /><text className="tl-title" x={ex + 7} y={18}>{era!.name}</text></>}
      {title}
      {probe.snap && <path className="tl-notches" data-on d={notch(x, base - 3, 5, 9)} />}
      <rect className="tl-tag" x={tx} y={base + 6} width={tw} height={17} rx="4" />
      <text className="tl-title" x={tx + 8} y={base + 19}>{tag}</text>
    </g>
  )
}
