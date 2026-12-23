import type { HistoricalEvent, World } from '../types.ts'
export type HistoryScope = { kind: 'planet' } | { kind: 'person' | 'family' | 'settlement' | 'civ' | 'region'; id: number }
/** Events in scope, oldest first. `events` is whatever has been loaded. STUB */
export function eventsFor(_w: World, events: HistoricalEvent[], _scope: HistoryScope): HistoricalEvent[] { return events }
/** Structured chronicle: chapters of consecutive years with prose built only from the events given. STUB */
export function chronicle(_w: World, _events: HistoricalEvent[], _scope: HistoryScope): { title: string; fromTick: number; toTick: number; paragraphs: { text: string; eventIds: number[] }[] }[] { return [] }
/** Same measurements for two scopes over a period. STUB */
export function compare(_w: World, _events: HistoricalEvent[], _a: HistoryScope, _b: HistoryScope): { label: string; a: number | string; b: number | string }[] { return [] }
/** Causes and effects around one event. STUB */
export function causalChain(events: HistoricalEvent[], id: number): { causes: HistoricalEvent[]; effects: HistoricalEvent[] } {
  return { causes: [], effects: events.filter((e) => e.causes.includes(id)) }
}
