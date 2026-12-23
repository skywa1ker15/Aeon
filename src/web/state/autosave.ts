/**
 * One automatic save per private world, rewritten while the world changes. It is removed as soon as the world has been
 * saved under a name or left on purpose, so the ones that remain are worlds whose page was closed too early.
 */
import type { World } from '../../sim/types.ts'
import { listRecords } from './idb.ts'
import type { SaveRecord } from './idb.ts'
import { getState, subscribe } from './store.ts'
import { mark, privateWorld, unsaved } from './unsaved.ts'

/** After the world stands still, and at most this often while it runs. Slow devices get longer pauses. */
const REST_MS = 1500
const RUNNING_MS = 60_000

export interface Autosaver {
  /** Writes now when there is something to write. */
  flush(): Promise<void>
  /** The open world exists under a name now. */
  drop(): Promise<void>
}
type Slot = { session: number; key: string; stored: string; onDisk: boolean }
/** The visitor has opened this very record again, so it now belongs to the open world. */
const reopened = (slot: Slot): boolean => slot.session !== privateWorld().session && slot.key === privateWorld().autosave
/** `write` stores the open world under a key and returns the state it stored. `claim` tells other pages that this key is in use. */
export function createAutosaver(o: { write: (key: string) => Promise<World>; remove: (key: string) => Promise<void>; newKey: () => string; claim: (key: string) => void; failed: (e: unknown) => void }): Autosaver {
  let slot: Slot | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let due = Infinity
  let writing: Promise<void> | null = null
  /** End and cost of the last write. */
  let last = -Infinity
  let cost = 0
  /** No new attempt before this time, after one that failed. */
  let hold = 0
  /** Session whose record from an earlier visit has been taken over. */
  let adopted = 0

  const discard = async (): Promise<void> => {
    clearTimeout(timer)
    due = Infinity
    const old = slot
    slot = null
    if (old?.onDisk && !reopened(old)) await o.remove(old.key).catch(o.failed)
  }
  const pending = (): World | null => {
    const { world } = getState()
    return unsaved() && slot && mark(world!) !== slot.stored ? world : null
  }
  async function write(): Promise<void> {
    clearTimeout(timer)
    due = Infinity
    if (writing || !pending()) return writing ?? undefined
    const mine = slot!
    const began = performance.now()
    writing = o.write(mine.key).then((stored) => {
      mine.onDisk = true
      mine.stored = mark(stored)
      // Saved by name or left while this was being written.
      if (slot !== mine && !reopened(mine)) return o.remove(mine.key)
    }).catch((e: unknown) => {
      hold = performance.now() + RUNNING_MS
      o.failed(e)
    }).finally(() => {
      writing = null
      last = performance.now()
      cost = last - began
      look()
    })
    return writing
  }
  function look(): void {
    const { mode, playback } = getState()
    const at = privateWorld()
    if (slot && (mode !== 'sandbox' || slot.session !== at.session)) void discard()
    if (mode !== 'sandbox' || !unsaved()) return
    if (!slot) {
      const record = at.session !== adopted ? at.autosave : ''
      adopted = at.session
      slot = { session: at.session, key: record || o.newKey(), stored: record && mark(getState().world!), onDisk: record !== '' }
      o.claim(slot.key)
    }
    if (writing || !pending()) return
    const when = Math.max(performance.now() + REST_MS, hold, playback.playing ? last + Math.max(RUNNING_MS, cost * 20) : last + Math.min(5000, cost * 4))
    if (when >= due) return
    clearTimeout(timer)
    due = when
    timer = setTimeout(() => void write(), when - performance.now())
  }
  // The store changes many times a second; only these parts matter here.
  let seen = ''
  subscribe(() => {
    const { rev, mode, playback } = getState()
    const now = `${rev}:${mode}:${playback.playing}:${privateWorld().session}`
    if (now === seen) return
    seen = now
    look()
  })
  return { flush: write, drop: discard }
}

/** Keys are held as locks for as long as their page lives, so another tab can tell a closed page from an open one. */
export function claimKey(key: string): void {
  void globalThis.navigator?.locks?.request(key, () => new Promise(() => {})).catch(() => {})
}
/** Automatic saves whose page is gone, newest first. */
export async function abandoned(): Promise<SaveRecord[]> {
  const autos = (await listRecords()).filter((s) => s.auto)
  if (autos.length === 0) return []
  const held = new Set((await navigator.locks?.query().catch(() => null))?.held?.map((l) => l.name))
  return autos.filter((s) => !held.has(s.key))
}
