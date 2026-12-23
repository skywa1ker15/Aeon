/**
 * What the history view shows. Kept outside the view, so leaving it loses nothing and any record can open it at its
 * own chronicle without loading the whole view with itself.
 */
import { useSyncExternalStore } from 'react'
import type { HistoryScope } from '../../sim/history/query.ts'
import { actions } from '../state/store.ts'

export type Mode = 'chronicle' | 'compare' | 'descent'
export interface Reading { mode: Mode; scope: HistoryScope; /** Chosen years; null = the whole lifetime of the scope. */ period: { from: number; to: number } | null; /** Lowest importance told. */ least: number }
/** A planet is told by its major events, a person by everything that happened to them. */
export const DETAIL: Record<HistoryScope['kind'], number> = { planet: 3, civ: 2, settlement: 1, region: 2, person: 0, family: 0 }

let reading: Reading = { mode: 'chronicle', scope: { kind: 'planet' }, period: null, least: DETAIL.planet }
const listeners = new Set<() => void>()
const listen = (fn: () => void): (() => void) => { listeners.add(fn); return () => listeners.delete(fn) }
/** How far the page is scrolled down. */
export const page = { scroll: 0 }
export const useReading = (): Reading => useSyncExternalStore(listen, () => reading, () => reading)
export function setReading(patch: Partial<Reading>): void { reading = { ...reading, ...patch }; for (const fn of listeners) fn() }

/** On a narrow screen the open record would cover the view that it leads to. */
export const uncover = (): void => { if (matchMedia('(max-width: 900px)').matches) actions.select(null) }

/** Opens the chronicle at one civilization, settlement, person, family or region. */
export function openHistory(scope: HistoryScope): void {
  page.scroll = 0
  setReading({ mode: 'chronicle', scope, period: null, least: DETAIL[scope.kind] })
  uncover()
  actions.open('history')
}
