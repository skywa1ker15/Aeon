/** One place that turns a request into samples, on the main thread (offline check) or in a worker (live). */
import type { Species } from '../../sim/types.ts'
import { renderLoop } from './loops.ts'
import type { LoopName } from './loops.ts'
import { SHOTS, renderCall } from './shots.ts'
import type { ShotName } from './shots.ts'

/** What a voice depends on. Small enough to post to a worker. */
export type Throat = Pick<Species, 'id' | 'guild' | 'marine' | 'bodyMassKg' | 'prey' | 'look'>
export type Job = { loop: LoopName } | { shot: ShotName; variant: number } | { species: Throat; variant: number }
/** null: this creature has no voice that carries on land. */
export type Samples = Float32Array<ArrayBuffer> | null
export type Renderer = (job: Job, done: (samples: Samples) => void) => void

export const renderJob = (job: Job): Samples => ('loop' in job ? renderLoop(job.loop) : 'shot' in job ? SHOTS[job.shot](job.variant) : renderCall(job.species, job.variant))
export const renderHere: Renderer = (job, done) => done(renderJob(job))

/** Synthesis takes up to a third of a second per sound, so it runs beside the page and never costs a frame. */
export function createWorkerRenderer(): { render: Renderer; close(): void } {
  const worker = new Worker(new URL('./render.worker.ts', import.meta.url), { type: 'module' })
  const waiting = new Map<number, (samples: Samples) => void>()
  let next = 0
  worker.onmessage = (e: MessageEvent<{ id: number; samples: Samples }>) => { waiting.get(e.data.id)?.(e.data.samples); waiting.delete(e.data.id) }
  return { render(job, done) { waiting.set(++next, done); worker.postMessage({ id: next, job }) }, close() { worker.terminate(); waiting.clear() } }
}
