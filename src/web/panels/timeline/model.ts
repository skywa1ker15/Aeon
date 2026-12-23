/** Geometry of the time instrument: scale, zoom, curve, marks, labels, lanes. Pure, no DOM. */
import type { Civ, HistoricalEvent, HistoryState, StatSeries } from '../../../sim/types.ts'
import type { EventType } from '../../../sim/constants.ts'

export const PAD_L = 20, PAD_R = 26
/** Closest zoom: ten years across the screen. */
export const MIN_SPAN = 40

/** null = all of history. `end` null = the right edge follows the newest moment. */
export type TimeView = { span: number; end: number | null } | null
export interface Scale { from: number; to: number; width: number; x(tick: number): number; tick(x: number): number }

export function makeScale(view: TimeView, end: number, width: number): Scale {
  const full = Math.max(end, MIN_SPAN)
  const span = view ? Math.min(view.span, full) : full
  const to = view && view.end !== null ? Math.max(span, Math.min(full, view.end)) : full
  const from = to - span
  const inner = Math.max(1, width - PAD_L - PAD_R)
  return { from, to, width, x: (t) => PAD_L + ((t - from) / span) * inner, tick: (x) => from + ((x - PAD_L) / inner) * span }
}
/** Zooms by `factor` (below 1 = closer) and keeps `anchor` where it is on screen. */
export function zoomView(s: Scale, end: number, factor: number, anchor: number): TimeView {
  const full = Math.max(end, MIN_SPAN)
  const old = s.to - s.from
  const span = Math.max(MIN_SPAN, old * factor)
  if (span >= full) return null
  const at = Math.max(s.from, Math.min(s.to, anchor))
  return clampView(span, at + ((s.to - at) / old) * span, full)
}
export const panView = (s: Scale, end: number, by: number): TimeView => clampView(s.to - s.from, s.to + by, Math.max(end, MIN_SPAN))
function clampView(span: number, to: number, full: number): TimeView {
  if (span >= full) return null
  return { span, end: to >= full - 1 ? null : Math.max(span, to) }
}

/** Year marks on round numbers, at least `gap` px apart. */
export function yearTicks(s: Scale, gap = 88): number[] {
  const perYear = (s.x(4) - s.x(0))
  let step = 1
  for (const k of [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000]) { step = k; if (k * perYear >= gap) break }
  const out: number[] = []
  for (let y = Math.max(0, Math.ceil(s.tick(0) / 4 / step) * step); y * 4 <= s.tick(s.width); y += step) out.push(y)
  return out
}

/** Index of the sample closest to a tick, or -1. */
export function nearestIndex(ticks: ArrayLike<number>, t: number): number {
  let a = 0, b = ticks.length - 1
  if (b < 0) return -1
  while (b - a > 1) { const m = (a + b) >> 1; if (ticks[m]! < t) a = m; else b = m }
  return Math.abs(t - ticks[a]!) <= Math.abs(ticks[b]! - t) ? a : b
}

export interface Curve { points: [number, number][]; max: number }
/** Population samples inside the view plus one on each side, thinned to one per pixel; `last` closes the curve at the present. */
export function populationCurve(stats: Pick<StatSeries, 'tick' | 'population'>, last: [tick: number, population: number], s: Scale): Curve {
  const n = Math.min(stats.tick.length, stats.population.length)
  const all: [number, number][] = []
  for (let i = 0; i < n; i++) if (stats.tick[i]! < last[0]) all.push([stats.tick[i]!, stats.population[i]!])
  all.push(last)
  const lo = s.tick(0), hi = s.tick(s.width)
  let a = all.findIndex((p) => p[0] >= lo), b = all.length - 1
  if (a < 0) a = all.length - 1
  while (b > a && all[b]![0] > hi) b--
  a = Math.max(0, a - 1)
  b = Math.min(all.length - 1, b + 1)
  const stride = Math.max(1, Math.floor((b - a) / Math.max(1, s.width)))
  const points: [number, number][] = []
  let max = 0
  for (let i = a; i <= b; i += stride) { points.push(all[i]!); max = Math.max(max, all[i]![1]) }
  if (points.at(-1) !== all[b]) { points.push(all[b]!); max = Math.max(max, all[b]![1]) }
  return { points, max }
}
/** Straight line between the neighbouring points of the drawn curve. */
export function curveAt(points: [number, number][], t: number): number {
  if (!points.length) return 0
  if (t <= points[0]![0]) return points[0]![1]
  for (let i = 1; i < points.length; i++) {
    const [t1, v1] = points[i]!
    if (t <= t1) { const [t0, v0] = points[i - 1]!; return v0 + ((v1 - v0) * (t - t0)) / Math.max(1, t1 - t0) }
  }
  return points.at(-1)![1]
}

/** Height of the curve at every pixel column, for keeping text clear of the line. */
export function crestLine(points: [number, number][], s: Scale, y: (v: number) => number): Float32Array {
  const out = new Float32Array(Math.ceil(s.width) + 1)
  let i = 0
  for (let x = 0; x < out.length; x++) {
    const t = s.tick(x)
    while (i < points.length - 2 && points[i + 1]![0] < t) i++
    out[x] = y(curveAt(points.slice(i, i + 2), t))
  }
  return out
}

export interface TimeMark { id: number; tick: number; type: EventType; importance: number; title: string }
/** Landmarks kept in the world plus every loaded event of note, by time. */
export function collectMarks(landmarks: HistoryState['landmarks'], events: HistoricalEvent[], end: number): TimeMark[] {
  const out: TimeMark[] = []
  const major = new Set<number>()
  for (const e of events) if (e.importance >= 1 && e.type !== 'era' && e.tick <= end) { out.push(e); if (e.importance >= 4) major.add(e.id) }
  for (const l of landmarks) if (l.type !== 'era' && l.tick <= end && !major.has(l.id)) out.push(l)
  return out.sort((a, b) => a.tick - b.tick || a.id - b.id)
}
/** Marks worth drawing at this zoom: the most important level first, lower ones only while there is room, one per slot. */
export function visibleMarks(marks: TimeMark[], s: Scale, slot = 13): TimeMark[] {
  const lo = s.tick(6), hi = s.tick(s.width - 6)
  const inView = marks.filter((m) => m.tick >= lo && m.tick <= hi)
  const room = s.width / 40
  let floor = 4
  while (floor > 1 && inView.filter((m) => m.importance >= floor).length < room * 0.5) floor--
  const slots = new Map<number, TimeMark>()
  for (const m of inView) {
    if (m.importance < floor) continue
    const k = Math.floor(s.x(m.tick) / slot)
    const had = slots.get(k)
    if (!had || m.importance > had.importance) slots.set(k, m)
  }
  return [...slots.values()]
}

export interface MarkLabel { mark: TimeMark; x: number; left: number; right: number; row: number; text: string }
/**
 * Greedy placement, most important first. A label sits right of its leader line (left near the
 * edge) in one of `rows` rows and never crosses another label, leader or anything `blocked`.
 */
export function placeLabels(marks: TimeMark[], s: Scale, measure: (t: string) => number, o: { rows: number; maxWidth: number; limit: number; blocked: (left: number, right: number, row: number) => boolean }): MarkLabel[] {
  const out: MarkLabel[] = []
  const leaders: { x: number; row: number }[] = []
  const order = [...marks].filter((m) => m.importance >= 2).sort((a, b) => b.importance - a.importance || b.tick - a.tick)
  for (const mark of order) {
    if (out.length >= o.limit) break
    const x = s.x(mark.tick)
    const text = fitText(mark.title, o.maxWidth, measure)
    const w = measure(text)
    const flip = x + 8 + w > s.width - 6
    const left = flip ? x - 8 - w : x + 8, right = left + w
    if (left < 6) continue
    for (let row = 0; row < o.rows; row++) {
      const lo = Math.min(left, x) - 9, hi = Math.max(right, x) + 9
      const free = !out.some((l) => l.row === row && Math.min(l.left, l.x) < hi && Math.max(l.right, l.x) > lo)
        && !o.blocked(lo, hi, row)
        // A leader drops from its own row to the baseline, so it passes through every row below.
        && !leaders.some((l) => l.row < row && l.x > lo && l.x < hi)
        && !out.some((l) => l.row > row && x > l.left - 5 && x < l.right + 5)
      if (!free) continue
      out.push({ mark, x, left, right, row, text })
      leaders.push({ x, row })
      break
    }
  }
  return out
}
/** Shortens to the width at a word boundary where possible. */
export function fitText(text: string, max: number, measure: (t: string) => number): string {
  if (measure(text) <= max) return text
  let lo = 1, hi = text.length
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (measure(`${text.slice(0, m)}…`) <= max) lo = m; else hi = m - 1 }
  const cut = text.slice(0, lo)
  const space = cut.lastIndexOf(' ')
  return `${(space > lo * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:]+$/, '')}…`
}

/** Packs lifespans into as few rows as possible. Independent of zoom, so bars keep their row. */
export function packCivs(civs: readonly Civ[], end: number): { civ: Civ; lane: number; from: number; to: number }[] {
  const gap = end * 0.012
  const lanes: number[] = []
  return [...civs].sort((a, b) => a.foundedTick - b.foundedTick || a.id - b.id).map((civ) => {
    const to = civ.endedTick >= 0 ? civ.endedTick : end
    let lane = lanes.findIndex((e) => e + gap <= civ.foundedTick)
    if (lane < 0) lane = lanes.length
    lanes[lane] = to
    return { civ, lane, from: civ.foundedTick, to }
  })
}
