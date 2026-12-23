import { useSyncExternalStore } from 'react'
import { COMMANDS } from '../../../sim/god/commands.ts'
import type { CommandEnvelope, CommandSpec, GodCommand, Intervention } from '../../../sim/types.ts'
import { returnToLive } from '../../state/data.ts'
import { getState } from '../../state/store.ts'
import type { AppState, Selection } from '../../state/store.ts'
import { applyLocal, runYears, startSandbox } from '../../worker/client.ts'
import { errorText } from './files.ts'

/**
 * The command desk. It lives outside React so a half-filled form and the list survive
 * closing the view, which people do to pick a place on the planet.
 */
export type DraftValue = string | number | boolean
/** Numbers stay text while they are typed; an unset cell is -1 and an unset entity 0. */
export type Draft = Record<string, DraftValue>
export interface Queued { key: number; command: GodCommand }
export interface TrialLine { key: number; command: GodCommand; status: 'done' | 'refused' | 'skipped' | 'error'; text: string; eventId: number }
export interface Trial { busy: string; lines: TrialLine[]; error: string; /** Tick the copy has been run on to after the commands. */ ranTo: number }
export interface Desk {
  kind: string
  drafts: Record<string, Draft>
  list: Queued[]
  /** Key of the list item open in the form, 0 = a new command. */
  editing: number
  note: string
  trial: Trial | null
}
const EMPTY: Desk = { kind: '', drafts: {}, list: [], editing: 0, note: '', trial: null }

let desks: Record<string, Desk> = {}
const listeners = new Set<() => void>()
const subscribe = (fn: () => void): (() => void) => { listeners.add(fn); return () => listeners.delete(fn) }
const read = (key: string): Desk => desks[key] ?? EMPTY
export const useDesk = (key: string): Desk => useSyncExternalStore(subscribe, () => read(key), () => EMPTY)
export function patchDesk(key: string, patch: Partial<Desk>): void {
  desks = { ...desks, [key]: { ...read(key), ...patch } }
  for (const fn of listeners) fn()
}

export const specOf = (kind: string): CommandSpec | undefined => COMMANDS.find((c) => c.kind === kind)

/** The validator starts with the command's name, which the form already shows. */
export function plainError(label: string, error: string): string {
  const text = error.startsWith(`${label}: `) ? error.slice(label.length + 2) : error
  return `${text.charAt(0).toUpperCase()}${text.slice(1).replace(/[.]$/, '')}.`
}

/** Said when a command does not fit the world as it is, but earlier ones in the list may change that. */
export const LATER = 'The commands before it may change that; it is checked again when its turn comes.'

/** Id of the shared world these commands could be submitted to; null for a private world of its own. */
export function sharedTarget(s: Pick<AppState, 'world' | 'mode' | 'manifest'>): string | null {
  if (!s.world) return null
  const { id, parentWorldId } = s.world.meta
  if (s.mode !== 'sandbox') return id
  return s.manifest && (id === s.manifest.worldId || parentWorldId === s.manifest.worldId) ? s.manifest.worldId : null
}

// ───────── drafts
export function newDraft(spec: CommandSpec, selection: Selection | null): Draft {
  const draft: Draft = {}
  let free = selection
  for (const p of spec.params) {
    if (p.type === 'number') draft[p.name] = String(p.default)
    else if ('default' in p) draft[p.name] = p.default
    else {
      // The selected entity fills the first field that can hold it.
      const fits = free?.kind === p.type
      draft[p.name] = fits ? free!.id : p.type === 'cell' ? -1 : 0
      if (fits) free = null
    }
  }
  return draft
}
export const draftOf = (spec: CommandSpec, command: GodCommand): Draft =>
  Object.fromEntries(spec.params.map((p) => { const v = command.params[p.name] ?? (p.type === 'cell' ? -1 : 0); return [p.name, p.type === 'number' ? String(v) : v] }))
export function commandOf(spec: CommandSpec, draft: Draft): GodCommand {
  const params: GodCommand['params'] = {}
  for (const p of spec.params) {
    const v = draft[p.name] ?? ''
    // An empty optional field is left out, so it can never be mistaken for a real cell or id.
    if ('optional' in p && p.optional && (v === '' || (p.type === 'cell' ? v === -1 : p.type !== 'text' && v === 0))) continue
    params[p.name] = p.type === 'number' ? (String(v).trim() === '' ? NaN : Number(v)) : v
  }
  return { kind: spec.kind, params }
}
/** Labels of required fields that are still empty. */
export const missingFields = (spec: CommandSpec, draft: Draft): string[] => spec.params.filter((p) => {
  const v = draft[p.name]
  if ('optional' in p && p.optional) return false
  if (p.type === 'number' || p.type === 'text') return String(v ?? '').trim() === ''
  return p.type === 'cell' ? v === undefined || v === -1 : p.type !== 'boolean' && p.type !== 'select' && !v
}).map((p) => p.label)

// ───────── the ordered list
let nextKey = 1
/** Adds the command, or replaces the one being edited, and returns its place in the list. */
export function keepCommand(desk: string, command: GodCommand): number {
  const d = read(desk)
  const at = d.list.findIndex((q) => q.key === d.editing)
  const list = at >= 0 ? d.list.map((q, i) => (i === at ? { ...q, command } : q)) : [...d.list, { key: nextKey++, command }]
  patchDesk(desk, { list, editing: 0 })
  return at >= 0 ? at + 1 : list.length
}
export function moveCommand(desk: string, from: number, to: number): void {
  const list = [...read(desk).list]
  if (to < 0 || to >= list.length) return
  const [item] = list.splice(from, 1)
  list.splice(to, 0, item!)
  patchDesk(desk, { list })
}
export function dropCommand(desk: string, key: number): void {
  const d = read(desk)
  patchDesk(desk, { list: d.list.filter((q) => q.key !== key), editing: d.editing === key ? 0 : d.editing })
}
export const envelopeOf = (worldId: string, d: Desk): CommandEnvelope => ({ v: 1, worldId, commands: d.list.map((q) => q.command), note: d.note.trim() })

// ───────── the private copy
/** Applies the list, in order, to a private copy. `fresh` replaces the present copy with a new one of the published world. */
export async function tryCommands(desk: string, fresh: boolean): Promise<void> {
  const { list } = read(desk)
  const lines: TrialLine[] = []
  const show = (busy: string, error = ''): void => patchDesk(desk, { trial: { busy, lines: [...lines], error, ranTo: -1 } })
  try {
    if (fresh && getState().mode === 'sandbox' && !(await returnToLive())) return
    if (getState().mode !== 'sandbox') {
      show('Copying the world')
      await startSandbox()
      if (getState().mode !== 'sandbox') throw new Error(getState().status === 'error' ? getState().statusText : 'The private copy did not start.')
    }
    for (const [i, q] of list.entries()) {
      show(`Applying command ${i + 1} of ${list.length}`)
      if (specOf(q.command.kind)?.runner) {
        lines.push({ ...q, status: 'skipped', text: 'Skipped. Only the owner workflow can run this one.', eventId: 0 })
        continue
      }
      try {
        const r: Intervention = await applyLocal(q.command)
        lines.push({ ...q, status: r.ok ? 'done' : 'refused', text: r.result, eventId: r.eventId })
      } catch (e) { lines.push({ ...q, status: 'error', text: errorText(e), eventId: 0 }) }
    }
    show('')
  } catch (e) { show('', errorText(e)) }
}
/** Lets the private copy live on, so the consequences can unfold. */
export async function runOn(desk: string, years: number): Promise<void> {
  const trial = read(desk).trial
  if (!trial) return
  const set = (patch: Partial<Trial>): void => patchDesk(desk, { trial: { ...trial, ...patch } })
  set({ busy: `Running the copy for ${years} ${years === 1 ? 'year' : 'years'}`, error: '' })
  try {
    await runYears(years)
    set({ busy: '', ranTo: getState().world?.tick ?? -1 })
  } catch (e) { set({ busy: '', error: errorText(e) }) }
}
