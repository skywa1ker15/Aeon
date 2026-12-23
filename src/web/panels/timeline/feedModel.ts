/** Rows of the event feed: filtering, year groups, offsets. Pure, no DOM. */
import type { HistoricalEvent, World } from '../../../sim/types.ts'
import type { Selection } from '../../state/store.ts'
import { familyOf } from './kinds.tsx'
import type { EventFamily } from './kinds.tsx'

export type FeedRow =
  | { kind: 'year'; key: string; year: number }
  | { kind: 'event'; key: string; event: HistoricalEvent }
  /** Between the fully loaded recent events and the older major ones. */
  | { kind: 'gap'; key: string; beforeTick: number }
export const YEAR_H = 36, EVENT_H = 34, OPEN_H = 78, GAP_H = 84
export const heightOf = (r: FeedRow, open: number): number => (r.kind === 'year' ? YEAR_H : r.kind === 'gap' ? GAP_H : r.event.id === open ? OPEN_H : EVENT_H)

/** Loaded events up to the shown moment, plus the ones the world itself still carries, ascending by id. */
export function eventsShown(world: World, loaded: HistoricalEvent[]): HistoricalEvent[] {
  const last = loaded.at(-1)?.id ?? 0
  const fresh = world.history.recent.filter((e) => e.id > last)
  return [...loaded, ...fresh].filter((e) => e.tick <= world.tick)
}

/**
 * Ids are handed out without gaps, so walking back from the newest event while ids stay
 * consecutive finds where complete coverage ends. Everything older is highlights only.
 */
export function coverageStart(events: HistoricalEvent[]): number {
  let i = events.length - 1
  while (i > 0 && events[i - 1]!.id === events[i]!.id - 1) i--
  return i
}

/** Whether an event names a person, settlement or civilization. */
export const names = (e: HistoricalEvent, who: Selection): boolean => (who.kind === 'person' ? e.people : who.kind === 'settlement' ? e.settlements : who.kind === 'civ' ? e.civs : []).includes(who.id)

/** Newest first, a heading per year; `about` limits the list to events that name someone. The gap row appears only when lesser events may be missing below it. */
export function feedRows(events: HistoricalEvent[], family: EventFamily | 'all', least: number, about: Selection | null = null): FeedRow[] {
  const rows: FeedRow[] = []
  const start = coverageStart(events)
  const partial = least < 3 && events.length > 0 && events[start]!.id > 1
  let year = NaN
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!
    if (partial && i === start - 1) rows.push({ kind: 'gap', key: 'gap', beforeTick: events[start]!.tick })
    if (e.importance < least || (family !== 'all' && familyOf(e.type) !== family) || (about && !names(e, about))) continue
    const y = Math.floor(e.tick / 4)
    if (y !== year) { year = y; rows.push({ kind: 'year', key: `y${y}`, year: y }) }
    rows.push({ kind: 'event', key: `e${e.id}`, event: e })
  }
  if (partial && start === 0) rows.push({ kind: 'gap', key: 'gap', beforeTick: events[0]!.tick })
  return rows
}

/** Top edge of each row, with the total height as the last entry. */
export function rowOffsets(rows: FeedRow[], open: number): Float64Array {
  const tops = new Float64Array(rows.length + 1)
  for (let i = 0; i < rows.length; i++) tops[i + 1] = tops[i]! + heightOf(rows[i]!, open)
  return tops
}
/** Row covering a scroll position. */
export function rowAt(tops: Float64Array, y: number): number {
  let a = 0, b = Math.max(0, tops.length - 2)
  while (a < b) { const m = (a + b + 1) >> 1; if (tops[m]! <= y) a = m; else b = m - 1 }
  return a
}

export function placeOf(world: World, e: HistoricalEvent): string {
  for (const id of e.settlements) { const s = world.settlements.get(id); if (s) return s.name }
  for (const id of e.civs) { const c = world.civs.get(id); if (c) return c.name }
  return ''
}
export const cellOf = (world: World, e: HistoricalEvent): number => (e.cell >= 0 ? e.cell : world.settlements.get(e.settlements[0] ?? 0)?.cell ?? -1)
