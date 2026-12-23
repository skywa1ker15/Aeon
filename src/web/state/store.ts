import { useSyncExternalStore } from 'react'
import type { World } from '../../sim/types.ts'
import type { HistoricalEvent } from '../../sim/types.ts'
import type { RunRecord, SnapshotInfo, WorldIndex, WorldManifest } from '../../sim/persist/layout.ts'
import { rememberFollow } from './follow.ts'

/**
 * live    – the latest published state of the shared world. Never changes locally.
 * replay  – a published historical snapshot. Read-only.
 * sandbox – a private copy running in this browser (worker). Never touches the shared world.
 */
export type Mode = 'live' | 'replay' | 'sandbox'
export type Selection =
  | { kind: 'person' | 'settlement' | 'civ' | 'species' | 'religion' | 'language' | 'culture' | 'war' | 'event' | 'disease' | 'cell' | 'ideology'; id: number }
export type View = 'observe' | 'map' | 'peoples' | 'history' | 'measures' | 'god' | 'worlds'
export interface Overlays { territory: boolean; routes: boolean; settlements: boolean; exploration: boolean; climate: 'none' | 'temperature' | 'rain' | 'biome' | 'vegetation'; hazards: boolean; armies: boolean; labels: boolean }

export interface AppState {
  status: 'loading' | 'ready' | 'empty' | 'error'
  /** Real progress text from the loader, or the real error message. */
  statusText: string
  mode: Mode
  world: World | null
  /** Increases whenever `world` content changes; use as memo key. */
  rev: number
  index: WorldIndex | null
  manifest: WorldManifest | null
  runs: RunRecord[]
  replayOf: SnapshotInfo | null
  view: View
  selection: Selection | null
  /** Person, settlement or civilization that the camera stays with and the event list can be limited to. Remembered per shared world. */
  follow: Selection | null
  /** Camera target and scale, set by the 3D view. */
  camera: { level: 'globe' | 'surface'; cell: number }
  /** Request consumed by the 3D view. */
  flyTo: { cell: number; level: 'globe' | 'surface'; nonce: number } | null
  playback: { playing: boolean; /** Simulated years per real second in the sandbox. */ speed: number }
  /** Visual day clock 0..24, advanced by the 3D view. */
  hour: number
  overlays: Overlays
  audio: { muted: boolean; volume: number }
  quality: 'auto' | 'low' | 'medium' | 'high'
  /** Events loaded so far, ascending id, deduplicated. */
  events: HistoricalEvent[]
  reducedMotion: boolean
}

let state: AppState = {
  status: 'loading', statusText: 'Contacting the observatory', mode: 'live', world: null, rev: 0, index: null, manifest: null, runs: [], replayOf: null,
  view: 'observe', selection: null, follow: null, camera: { level: 'globe', cell: 0 }, flyTo: null, playback: { playing: false, speed: 1 }, hour: 10,
  overlays: { territory: true, routes: true, settlements: true, exploration: false, climate: 'none', hazards: true, armies: true, labels: true },
  audio: { muted: true, volume: 0.6 }, quality: 'auto', events: [], reducedMotion: false,
}
const listeners = new Set<() => void>()
export const getState = (): AppState => state
export function setState(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)): void {
  const next = typeof patch === 'function' ? patch(state) : patch
  state = { ...state, ...next }
  for (const fn of listeners) fn()
}
export const subscribe = (fn: () => void): (() => void) => { listeners.add(fn); return () => listeners.delete(fn) }
/** Selector must return a stable reference or primitive. Combine several calls instead of building objects. */
export function useStore<T>(select: (s: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => select(state), () => select(state))
}

let nonce = 0
export const actions = {
  select(selection: Selection | null): void { setState({ selection }) },
  follow(follow: Selection | null): void {
    setState({ follow })
    // A private copy goes its own way, so what is followed there is not remembered for the shared world.
    if (state.mode === 'live' && state.world) rememberFollow(state.world.meta.id, follow)
  },
  open(view: View): void { setState({ view }) },
  flyTo(cell: number, level: 'globe' | 'surface' = 'surface'): void { setState({ flyTo: { cell, level, nonce: ++nonce } }) },
  overlay(patch: Partial<Overlays>): void { setState((s) => ({ overlays: { ...s.overlays, ...patch } })) },
  setWorld(world: World, mode: Mode): void { setState((s) => ({ world, mode, rev: s.rev + 1, status: 'ready' })) },
  addEvents(events: HistoricalEvent[]): void {
    if (events.length === 0) return
    setState((s) => {
      const byId = new Map(s.events.map((e) => [e.id, e]))
      for (const e of events) byId.set(e.id, e)
      return { events: [...byId.values()].sort((a, b) => a.id - b.id) }
    })
  },
}
