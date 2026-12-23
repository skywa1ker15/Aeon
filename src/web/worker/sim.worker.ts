/** Owns the private copy of a world and runs the engine on it. Nothing here can reach the shared world. */
import { TICKS_PER_YEAR } from '../../sim/constants.ts'
import { advance, createContext, recount } from '../../sim/engine.ts'
import { applyCommand, COMMANDS, validateCommand } from '../../sim/god/commands.ts'
import { decodeWorld, encodeWorld } from '../../sim/persist/codec.ts'
import type { Intervention, World } from '../../sim/types.ts'
import { createWorld } from '../../sim/world.ts'
import { createPacer } from './pacer.ts'
import type { FromWorker, ToWorker } from './protocol.ts'

/** Longest stretch of simulation before messages are read again. */
const SLICE_MS = 40
/** At most four states a second, fewer when encoding or showing them is slow. */
const STATE_MS = 250

const scope = self as unknown as DedicatedWorkerGlobalScope
const post = (m: FromWorker, transfer: Transferable[] = []): void => scope.postMessage(m, transfer)
const now = (): number => performance.now()

let world: World | null = null
let playing = false
/** An exact run in progress: stops at `goal`. */
let run: { id: number; goal: number } | null = null
const pacer = createPacer()
let timer: ReturnType<typeof setTimeout> | undefined
/** The world has changed since the last state was sent. */
let changed = false
let unread = 0
let sentAt = -Infinity
/** Cost of the last state on either side; together they set the pace of the next ones. */
let encodeMs = 0
let showMs = 0

function sendState(): void {
  if (!world) return
  const t0 = now()
  const { history } = world
  const events = history.pending
  const dead = history.pendingDead
  history.pending = []
  history.pendingDead = []
  const bytes = encodeWorld(world)
  post({ type: 'state', bytes, events, dead, speed: playing || run ? pacer.measured(t0) : 0 }, [bytes.buffer as ArrayBuffer])
  changed = false
  unread++
  sentAt = now()
  encodeMs = sentAt - t0
}

function slice(): void {
  if (!world || (!playing && !run)) return
  const t0 = now()
  const owed = run ? run.goal - world.tick : pacer.due(t0)
  if (owed > 0) {
    pacer.ran(advance(world, owed, { onTick: () => now() - t0 < SLICE_MS }), now())
    changed = true
  }
  if (run && world.tick >= run.goal) return finishRun()
  // One state in flight at most, so a busy page never collects a backlog.
  if (changed && unread === 0 && now() - sentAt >= Math.max(STATE_MS, encodeMs * 4, showMs * 5)) sendState()
  const behind = run !== null || pacer.delay() <= 0
  timer = setTimeout(guarded(slice), behind ? 0 : Math.min(pacer.delay(), changed ? 50 : 1000))
}
function finishRun(): void {
  const id = run!.id
  sendState()
  run = null
  playing = false
  post({ type: 'done', id, result: null })
}
function start(): void {
  clearTimeout(timer)
  timer = setTimeout(guarded(slice), 0)
}
/** Stops at the current tick and shows exactly that state. */
function halt(): void {
  clearTimeout(timer)
  playing = false
  if (run) finishRun()
  else if (changed) sendState()
}

function apply(id: number, input: unknown): void {
  if (!world) throw new Error('There is no private world to change')
  const check = validateCommand(world, input)
  const refuse = (error: string): void => post({ type: 'fail', id, error, lost: false })
  if (!check.ok) return refuse(check.error)
  if (COMMANDS.find((c) => c.kind === check.command.kind)?.runner) return refuse('Only the shared world can run this command, through the owner workflow')
  const result: Intervention = applyCommand(createContext(world), check.command, 'private copy')
  // The same tidying a tick ends with: the dead leave, settlement counts match their people.
  world.people.sweep()
  recount(world)
  sendState()
  post({ type: 'done', id, result })
}

function handle(m: ToWorker): void {
  switch (m.type) {
    case 'load':
      halt()
      world = decodeWorld(m.bytes)
      changed = false
      return post({ type: 'done', id: m.id, result: null })
    case 'create':
      world = createWorld({ ...m.options, onProgress: (stage, done) => post({ type: 'progress', stage, done }) })
      sendState()
      return post({ type: 'done', id: m.id, result: null })
    case 'play':
      if (run) finishRun()
      playing = true
      pacer.start(m.speed, now())
      return start()
    case 'pause':
      halt()
      return post({ type: 'done', id: m.id, result: null })
    case 'run':
      if (!world) throw new Error('There is no private world to run')
      if (run) finishRun()
      playing = false
      run = { id: m.id, goal: world.tick + m.ticks }
      pacer.start(0, now())
      return start()
    case 'apply': return apply(m.id, m.command)
    case 'shown':
      unread--
      showMs = m.ms
  }
}

/** A failure inside a step can leave half a tick behind, so the world is dropped; the page still holds the last good state. */
function guarded(work: () => void, id = 0): () => void {
  return () => {
    try { work() } catch (e) {
      clearTimeout(timer)
      const at = world ? ` in year ${Math.floor(world.tick / TICKS_PER_YEAR)}` : ''
      const pending = id || run?.id || 0
      world = null
      run = null
      playing = false
      changed = false
      post({ type: 'fail', id: pending, error: `The simulation failed${at}: ${e instanceof Error ? e.message : String(e)}`, lost: true })
    }
  }
}
scope.onmessage = (e: MessageEvent<ToWorker>) => guarded(() => handle(e.data), 'id' in e.data ? e.data.id : 0)()
