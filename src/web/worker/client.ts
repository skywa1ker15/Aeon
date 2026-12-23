/** Controls the private simulation running in a Web Worker. The worker owns the world; this side shows what it streams. */
import { TICKS_PER_YEAR } from '../../sim/constants.ts'
import { decodeWorld, encodeWorld } from '../../sim/persist/codec.ts'
import type { GodCommand, Intervention, World } from '../../sim/types.ts'
import { currentHistory, extendHistory, showHistory } from '../state/archive.ts'
import type { History } from '../state/archive.ts'
import { errorText } from '../state/blocks.ts'
import { createLocalArchive } from '../state/localArchive.ts'
import { actions, getState, setState } from '../state/store.ts'
import { leave, opened } from '../state/unsaved.ts'
import type { FromWorker, ToWorker } from './protocol.ts'

let worker: Worker | null = null
/** The worker holds the world on screen, or a later state of it. */
let holding = false
/** Set while a new world is being generated: its first state opens the sandbox. */
let expecting = false
let starting: Promise<void> | null = null
let measured = 0
let lastId = 0
/** Counts play, pause and run orders, so a finished run does not stop what was ordered after it. */
let order = 0
const calls = new Map<number, { resolve: (r: Intervention | null) => void; reject: (e: Error) => void }>()
class Stopped extends Error {}

/** Simulated years per real second that the private copy really reaches; 0 while it stands still. */
export const getMeasuredSpeed = (): number => measured

const setPlaying = (playing: boolean, speed = getState().playback.speed): void => {
  if (!playing) measured = 0
  const p = getState().playback
  if (p.playing !== playing || p.speed !== speed) setState({ playback: { playing, speed } })
}
const failAll = (e: Error): void => {
  for (const c of calls.values()) c.reject(e)
  calls.clear()
}
/** The worker lost its world or died. The last state stays on screen and is handed over again on the next start. */
function lost(error: string): void {
  holding = false
  setPlaying(false)
  setState({ status: 'error', statusText: error })
}

function receive(m: FromWorker): void {
  switch (m.type) {
    case 'progress': return setState({ statusText: `${m.stage}, ${Math.round(m.done * 100)}%` })
    case 'state': {
      const t0 = performance.now()
      const world = decodeWorld(m.bytes)
      if (expecting) {
        expecting = false
        opened(world)
        showHistory(world, { published: null, local: createLocalArchive(), endId: 1 })
        setState({ replayOf: null, selection: null, follow: null, statusText: '' })
      }
      extendHistory(world, m.events, m.dead)
      if (getState().playback.playing) measured = m.speed
      actions.setWorld(world, 'sandbox')
      return post({ type: 'shown', ms: performance.now() - t0 })
    }
    case 'done':
      calls.get(m.id)?.resolve(m.result)
      calls.delete(m.id)
      return
    case 'fail':
      if (m.lost) lost(m.error)
      calls.get(m.id)?.reject(new Error(m.error))
      calls.delete(m.id)
      if (m.lost) failAll(new Error(m.error))
  }
}
const post = (m: ToWorker, transfer: Transferable[] = []): void => worker?.postMessage(m, transfer)

function openWorker(): Worker {
  if (worker) return worker
  const w = new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module', name: 'aeon-sandbox' })
  const fatal = (reason: string): void => {
    if (worker !== w) return
    closeWorker(new Error(reason))
    lost(reason)
  }
  w.onmessage = (e: MessageEvent<FromWorker>) => {
    if (worker !== w) return
    try { receive(e.data) } catch (err) { fatal(`The private world could not be shown: ${errorText(err)}`) }
  }
  w.onerror = (e) => fatal(`The private simulation stopped: ${e.message || 'its program could not be loaded'}`)
  worker = w
  return w
}
function closeWorker(reason: Error): void {
  worker?.terminate()
  worker = null
  holding = false
  expecting = false
  failAll(reason)
}
type Request = Extract<ToWorker, { id: number }>
type Unnumbered<T> = T extends { id: number } ? Omit<T, 'id'> : never
function call(request: Unnumbered<Request>, transfer: Transferable[] = []): Promise<Intervention | null> {
  openWorker()
  const id = ++lastId
  return new Promise((resolve, reject) => {
    calls.set(id, { resolve, reject })
    post({ ...request, id } as Request, transfer)
  })
}
async function hand(world: World): Promise<void> {
  const bytes = encodeWorld(world)
  await call({ type: 'load', bytes }, [bytes.buffer as ArrayBuffer])
  holding = true
}

/** Opens a world as a private copy with the given past. Used by startSandbox, saves and imports. `autosave` is the key of the automatic save it comes from. */
export async function openSandbox(world: World, history: History, autosave = ''): Promise<void> {
  closeWorker(new Stopped('The private simulation was replaced'))
  await hand(world)
  opened(world, autosave)
  showHistory(world, history)
  setPlaying(false)
  if (getState().world?.meta.id !== world.meta.id) setState({ selection: null, follow: null })
  setState({ replayOf: null, statusText: '' })
  actions.setWorld(world, 'sandbox')
}
/** Copies the shown world into the worker and switches the store to sandbox mode. Does nothing when that is already so. */
export function startSandbox(): Promise<void> {
  const { world, mode } = getState()
  if (starting) return starting
  if (!world) return Promise.reject(new Error('There is no world to copy yet'))
  if (mode === 'sandbox' && holding) return Promise.resolve()
  const { published, local, endId } = currentHistory()
  // A snapshot of an abandoned timeline brings its own archive; elsewhere everything before this moment is published.
  starting = (mode === 'sandbox' ? hand(world) : openSandbox(world, { published, local: local ?? createLocalArchive(), endId: local ? endId : world.history.nextEventId }))
    .finally(() => { starting = null })
  return starting
}

/** Creates a brand-new world from a seed in the worker, reporting real progress to the store. Resolves false when the visitor keeps the private world that is open. */
export async function createSandboxWorld(opts: { name: string; seed: string; config?: Partial<World['config']>; rules?: Partial<World['rules']> }): Promise<boolean> {
  if ((await leave('Creating another one')) === null) return false
  closeWorker(new Stopped('The private simulation was replaced'))
  setPlaying(false)
  // What was on screen stays there until the new world arrives, and returns if none does.
  const before = getState().world ? 'ready' : getState().status === 'empty' ? 'empty' : 'error'
  setState({ status: 'loading', statusText: 'Starting a private simulation' })
  expecting = true
  try {
    await call({ type: 'create', options: { ...opts, id: `private-${Date.now().toString(36)}` } })
    holding = true
    return true
  } catch (e) {
    expecting = false
    if (!(e instanceof Stopped)) setState({ status: before, statusText: `The new world could not be created. ${errorText(e)}` })
    else if (getState().status === 'loading') setState({ status: before })
    throw e
  }
}

/** years per real second; the worker streams new states and events into the store. */
export function play(yearsPerSecond: number): void {
  const speed = Math.min(1e6, Math.max(0.05, yearsPerSecond))
  const mine = ++order
  setPlaying(true, speed)
  void startSandbox().then(
    () => { if (mine === order) { setPlaying(true, speed); post({ type: 'play', speed }) } },
    (e: unknown) => { if (mine === order) { setPlaying(false); setState({ status: 'error', statusText: errorText(e) }) } },
  )
}
export function pause(): void {
  order++
  setPlaying(false)
  post({ type: 'pause', id: ++lastId })
}
/** Pauses and resolves once the state on screen is the last one the private world reached. */
export async function settle(): Promise<void> {
  await starting?.catch(() => {})
  order++
  setPlaying(false)
  if (worker) await call({ type: 'pause' }).catch((e: unknown) => { if (!(e instanceof Stopped)) throw e })
}
/** Advances exactly this many years as fast as possible, then pauses. Resolves early when paused or stopped. */
export async function runYears(years: number): Promise<void> {
  const mine = ++order
  await startSandbox()
  if (mine !== order) return
  setPlaying(true)
  try {
    await call({ type: 'run', ticks: Math.max(1, Math.round(years * TICKS_PER_YEAR)) })
  } catch (e) {
    if (!(e instanceof Stopped)) throw e
  } finally {
    if (mine === order) setPlaying(false)
  }
}
/** Applies a god command to the sandbox copy and resolves with its recorded result. */
export async function applyLocal(command: GodCommand): Promise<Intervention> {
  await startSandbox()
  return (await call({ type: 'apply', command }))!
}
/** Ends the private simulation. The last state stays on screen until another world is opened. */
export function stopSandbox(): void {
  setPlaying(false)
  closeWorker(new Stopped('The private simulation was stopped'))
}
