/** What the directory shows. Kept outside the view, so coming back finds the same list, and any record can open it at its own people or places. */
import { useSyncExternalStore } from 'react'
import { actions } from '../state/store.ts'
import type { Sort } from './directoryIndex.tsx'
import { uncover } from './historyReading.ts'

export type Topic = 'civs' | 'settlements' | 'people' | 'faiths' | 'languages' | 'cultures' | 'species'
export type State = 'living' | 'past' | 'all'
export interface Filters { q: string; state: State; preset: string; settlement: number; civ: number; work: number; tree: boolean; sort: Sort }
const begin = (topic: Topic): Filters => ({
  q: '', state: topic === 'languages' ? 'all' : 'living', preset: 'everyone', settlement: 0, civ: 0, work: -1, tree: topic === 'languages', sort: { by: topic === 'people' ? 'fame' : 'size', dir: -1 },
})
export const START: Record<Topic, Filters> = { civs: begin('civs'), settlements: begin('settlements'), people: begin('people'), faiths: begin('faiths'), languages: begin('languages'), cultures: begin('cultures'), species: begin('species') }

interface Shown { topic: Topic; filters: Record<Topic, Filters> }
let shown: Shown = { topic: 'civs', filters: START }
const listeners = new Set<() => void>()
const listen = (fn: () => void): (() => void) => { listeners.add(fn); return () => listeners.delete(fn) }
export const useDirectory = (): Shown => useSyncExternalStore(listen, () => shown, () => shown)
export function setDirectory(next: Shown): void { shown = next; for (const fn of listeners) fn() }
/** How far each list is scrolled down. */
export const scrolled: Partial<Record<Topic, number>> = {}

/** Opens the directory at one topic, optionally limited to a settlement or civilization, or to the past. */
export function openDirectory(topic: Topic, limit: { settlement?: number; civ?: number; state?: State } = {}): void {
  delete scrolled[topic]
  setDirectory({ topic, filters: { ...shown.filters, [topic]: { ...START[topic], settlement: limit.settlement ?? 0, civ: limit.civ ?? 0, state: limit.state ?? START[topic].state } } })
  uncover()
  actions.open('peoples')
}
