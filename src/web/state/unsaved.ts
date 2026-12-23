/**
 * Whether the open private world would be lost, and the one question that is asked before it is. Everything that
 * replaces a private world goes through `leave`, whichever button, link or key it began with.
 */
import { useSyncExternalStore } from 'react'
import type { World } from '../../sim/types.ts'
import { getState } from './store.ts'

/** Changes with everything that happens in a world. The date alone would miss commands given while time stands still. */
export const mark = (w: World): string => [w.meta.id, w.meta.seed, w.tick, w.history.nextEventId, w.interventions.length].join(':')

export interface PrivateWorld {
  /** Rises with every private world opened on this page. */
  session: number
  /** Mark of the state that exists somewhere else too: in a save, in a file, in the shared world or in a seed. */
  kept: string
  /** Key of the automatic save this world was opened from, '' when it did not come from one. */
  autosave: string
}
let open: PrivateWorld = { session: 0, kept: '', autosave: '' }
export const privateWorld = (): Readonly<PrivateWorld> => open

/** To be called when a private world opens. One from an automatic save counts as unsaved, because that save goes when the world is left. */
export function opened(world: World, autosave = ''): void {
  open = { session: open.session + 1, kept: autosave ? '' : mark(world), autosave }
}
/** To be called when exactly this state has been stored elsewhere. */
export function keep(world: World): void { open = { ...open, kept: mark(world) } }
export function unsaved(): boolean {
  const { mode, world } = getState()
  return mode === 'sandbox' && world !== null && mark(world) !== open.kept
}

export interface Question { /** What the visitor asked for, as the start of a sentence. */ what: string; answer: (go: boolean) => void }
let question: Question | null = null
const listeners = new Set<() => void>()
const put = (next: Question | null): void => {
  question = next
  for (const fn of listeners) fn()
}
const subscribe = (fn: () => void): (() => void) => { listeners.add(fn); return () => listeners.delete(fn) }
export const getQuestion = (): Question | null => question
export const useQuestion = (): Question | null => useSyncExternalStore(subscribe, getQuestion, getQuestion)

/**
 * Asks before an unsaved private world is closed. Resolves null when the visitor keeps it open, otherwise a pass:
 * hand it back in `pass` right before the world is really replaced, and a private world begun in the meantime is asked about too.
 */
export async function leave(what: string, pass = 0): Promise<number | null> {
  if (!unsaved()) return 0
  const { session } = open
  if (pass === session) return pass
  question?.answer(false)
  const go = await new Promise<boolean>((resolve) => put({ what, answer: (yes) => { put(null); resolve(yes) } }))
  return go ? session : null
}
