import type { CreateWorldOptions } from '../../sim/world.ts'
import type { GodCommand, HistoricalEvent, Intervention, PersonRecord } from '../../sim/types.ts'

/** Main thread -> worker. Requests with an `id` are answered by exactly one `done` or `fail`. */
export type ToWorker =
  | { type: 'load'; id: number; bytes: Uint8Array }
  | { type: 'create'; id: number; options: Omit<CreateWorldOptions, 'onProgress'> }
  | { type: 'play'; speed: number }
  /** Stops at the tick reached. Its answer comes after the last state. */
  | { type: 'pause'; id: number }
  | { type: 'run'; id: number; ticks: number }
  | { type: 'apply'; id: number; command: GodCommand }
  /** A state was taken in; `ms` is what that cost the main thread. */
  | { type: 'shown'; ms: number }

/** Worker -> main thread. */
export type FromWorker =
  | { type: 'progress'; stage: string; done: number }
  /** The world after its latest tick, with the events and deaths since the previous state. */
  | { type: 'state'; bytes: Uint8Array; events: HistoricalEvent[]; dead: PersonRecord[]; speed: number }
  | { type: 'done'; id: number; result: Intervention | null }
  /** `lost`: the worker gave up its world, because an interrupted step may have left it inconsistent. */
  | { type: 'fail'; id: number; error: string; lost: boolean }
