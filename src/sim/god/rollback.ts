/** Undo for a command that fails half-way: the world is copied before the command and put back in place after a failure. */
import { EntityTable } from '../core/table.ts'
import { EventQueue } from '../core/queue.ts'
import { PeopleStore } from '../core/people.ts'
import type { World } from '../types.ts'

type Bag = Record<string, unknown>

/** Deep copy of one part of the world. The grid is immutable and stays shared. */
function copy(x: unknown): unknown {
  if (x instanceof EntityTable) return EntityTable.load(structuredClone(x.dump()))
  if (x instanceof PeopleStore) return PeopleStore.load(x.dump())
  if (x instanceof EventQueue) return EventQueue.load(structuredClone(x.dump()))
  return typeof x === 'object' && x !== null ? structuredClone(x) : x
}

/** Writes `from` into the existing object `to`, so that references held elsewhere stay valid. */
function overwrite(to: Bag, from: Bag): void {
  if (Array.isArray(to)) to.length = 0
  for (const k of Object.keys(to)) if (!(k in from)) delete to[k]
  Object.assign(to, from)
}

/** Returns a function that puts the world back to this moment. `interventions` is the caller's own log and is left alone. */
export function checkpoint(w: World): () => void {
  const world = w as unknown as Bag
  const saved: Bag = {}
  for (const key of Object.keys(world)) if (key !== 'planet' && key !== 'interventions') saved[key] = copy(world[key])
  const planet: Bag = {}
  for (const [key, value] of Object.entries(w.planet)) planet[key] = key === 'grid' ? value : copy(value)
  return () => {
    for (const key of Object.keys(saved)) {
      const now = world[key], then = saved[key]
      if (typeof now === 'object' && now !== null && typeof then === 'object' && then !== null) overwrite(now as Bag, then as Bag)
      else world[key] = then
    }
    for (const key of Object.keys(world)) if (!(key in saved) && key !== 'planet' && key !== 'interventions') delete world[key]
    overwrite(w.planet as unknown as Bag, planet)
  }
}
