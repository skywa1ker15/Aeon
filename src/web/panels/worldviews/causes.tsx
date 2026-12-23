/** Causes and effects of one event as a line graph: time runs down, every line joins a cause to what it led to. */
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { causalChain } from '../../../sim/history/query.ts'
import type { HistoricalEvent } from '../../../sim/types.ts'
import { actions } from '../../state/store.ts'
import { Button, formatDate } from '../../ui/kit.tsx'

const LANE = 16, EDGE = 9
interface Link { from: number; to: number; lane: number; direct: boolean }
interface Layout { rows: HistoricalEvent[]; lanes: number[]; links: Link[]; width: number }

/** Steps between an event and everything reachable in one direction. */
function steps(start: number, next: (id: number) => number[]): Map<number, number> {
  const out = new Map([[start, 0]])
  for (let queue = [start], i = 0; i < queue.length; i++) for (const n of next(queue[i]!)) if (!out.has(n)) { out.set(n, out.get(queue[i]!)! + 1); queue.push(n) }
  return out
}
/** Rows are sorted by time. Lanes are given out from the newest event up, so a line never crosses an unrelated event. */
function arrange(rows: HistoricalEvent[], id: number): Layout {
  const at = new Map(rows.map((e, i) => [e.id, i]))
  const lanes: number[] = new Array(rows.length).fill(-1), waiting: (number | null)[] = [], links: Link[] = []
  const free = (): number => { const i = waiting.indexOf(null); return i >= 0 ? i : waiting.push(null) - 1 }
  for (let i = rows.length - 1; i >= 0; i--) {
    const e = rows[i]!
    const held = waiting.indexOf(e.id), lane = held >= 0 ? held : free()
    lanes[i] = lane
    waiting[lane] = null
    for (const c of e.causes) {
      const from = at.get(c)
      if (from === undefined || from >= i) continue
      let via = waiting.indexOf(c)
      if (via < 0) { via = waiting[lane] === null ? lane : free(); waiting[via] = c }
      links.push({ from, to: i, lane: via, direct: c === id || e.id === id })
    }
    if (waiting[lane] === null && lane === waiting.length - 1) waiting.pop()
  }
  return { rows, lanes, links, width: EDGE * 2 + LANE * Math.max(0, ...lanes, ...links.map((l) => l.lane)) }
}

export function CausalGraph({ events, e }: { events: HistoricalEvent[]; e: HistoricalEvent }) {
  const [all, setAll] = useState(false)
  const [tops, setTops] = useState<number[]>([])
  const list = useRef<HTMLOListElement>(null)
  const chain = useMemo(() => {
    const { causes, effects } = causalChain(events, e.id)
    const byId = new Map([...causes, ...effects, e].map((x) => [x.id, x]))
    const kids = new Map<number, number[]>()
    for (const x of byId.values()) for (const c of x.causes) if (byId.has(c)) { const xs = kids.get(c); if (xs) xs.push(x.id); else kids.set(c, [x.id]) }
    const up = steps(e.id, (i) => (byId.get(i)?.causes ?? []).filter((c) => byId.has(c))), down = steps(e.id, (i) => kids.get(i) ?? [])
    const near = (m: Map<number, number>) => (a: HistoricalEvent, b: HistoricalEvent): number => (m.get(a.id) ?? 99) - (m.get(b.id) ?? 99) || b.importance - a.importance || a.id - b.id
    return { causes: [...causes].sort(near(up)), effects: [...effects].sort(near(down)) }
  }, [events, e])
  const graph = useMemo(() => {
    const keep = all ? 60 : 6
    const rows = [...new Map([...chain.causes.slice(0, keep), e, ...chain.effects.slice(0, keep)].map((x) => [x.id, x])).values()].sort((a, b) => a.tick - b.tick || a.id - b.id)
    return arrange(rows, e.id)
  }, [chain, e, all])
  const count = chain.causes.length + chain.effects.length
  useLayoutEffect(() => {
    const el = list.current
    if (!el) return
    const measure = (): void => setTops(Array.from(el.children, (x) => (x as HTMLElement).offsetTop))
    measure()
    const seen = new ResizeObserver(measure)
    seen.observe(el)
    return () => seen.disconnect()
  }, [graph])
  if (count === 0) return null
  const x = (lane: number): number => EDGE + lane * LANE, y = (i: number): number => (tops[i] ?? 0) + 19
  const here = graph.rows.findIndex((r) => r.id === e.id)
  return (
    <div className="wv-causes">
      {tops.length === graph.rows.length && (
        <svg width={graph.width} height="100%" aria-hidden="true">
          {[...graph.links].sort((a, b) => Number(a.direct) - Number(b.direct)).map((l) => {
            const xa = x(graph.lanes[l.from]!), xv = x(l.lane), xb = x(graph.lanes[l.to]!), ya = y(l.from), yb = y(l.to), bend = Math.min(26, yb - ya)
            return <path key={`${l.from}-${l.to}`} data-direct={l.direct || undefined} d={`M${xa} ${ya}${xa === xv ? '' : `C${xa} ${ya + 13} ${xv} ${ya + 13} ${xv} ${ya + 26}`}L${xv} ${yb - bend}C${xv} ${yb - bend / 2} ${xb} ${yb - bend / 2} ${xb} ${yb}`} />
          })}
          {graph.rows.map((r, i) => <circle key={r.id} cx={x(graph.lanes[i]!)} cy={y(i)} r={i === here ? 6 : 3 + Math.min(2, r.importance / 2)} data-now={i === here || undefined} />)}
        </svg>
      )}
      <ol ref={list} style={{ marginLeft: graph.width + 6 }}>
        {graph.rows.map((r, i) => (
          <li key={r.id}>
            {i === here ? <div aria-current="true"><strong>{r.title}</strong><small>This event. {formatDate(r.tick)}</small></div>
              : <button type="button" onClick={() => actions.select({ kind: 'event', id: r.id })}><span>{r.title}</span><small>{formatDate(r.tick)}</small></button>}
          </li>
        ))}
      </ol>
      {!all && count > graph.rows.length - 1 && <Button tone="quiet" className="wv-more" onClick={() => setAll(true)}>{count <= 120 ? `Show all ${count} connected events` : 'Show 60 causes and 60 effects'}</Button>}
    </div>
  )
}
