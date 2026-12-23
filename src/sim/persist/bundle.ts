import { EVENT_TYPES } from '../constants.ts'
import type { HistoricalEvent, Intervention, PersonRecord, World } from '../types.ts'
import { decodeWorld, encodeWorld, SaveError, WORLD_MAGIC } from './codec.ts'
import { gunzip, gzip } from './compress.ts'
import { decodeContainer, encodeContainer, hasMagic } from './container.ts'
import type { InterventionLine } from './layout.ts'
import { validateWorld } from './validate.ts'

/**
 * A bundle is one gzipped file that holds a world together with the history that normally lives in
 * separate blocks. It uses the same container as a world, with its own magic, and carries the world
 * as the exact bytes of encodeWorld, checksum included.
 */
export const BUNDLE_MAGIC = 'AEOB'
export const BUNDLE_FORMAT = 1

export interface BundleInfo {
  format: number
  worldId: string
  worldName: string
  seed: string
  parentWorldId: string | null
  tick: number
  population: number
  schemaVersion: number
  engineVersion: string
  /** Wall-clock text supplied by the caller, '' when not given. */
  exportedAt: string
}
export interface BundleInput {
  world: World
  /** History already written to blocks. Unsaved events and deaths are added from the world. */
  events?: readonly HistoricalEvent[]
  people?: readonly PersonRecord[]
  interventions?: readonly Intervention[]
  /** The owner log (interventions.jsonl): unlike the list inside the world it has real dates and notes, and restores take nothing from it. */
  log?: readonly InterventionLine[]
  exportedAt?: string
}
export interface WorldBundle {
  info: BundleInfo
  world: World
  /** Oldest first, one entry per id. */
  events: HistoricalEvent[]
  people: PersonRecord[]
  interventions: Intervention[]
  /** Empty in bundles made without it. */
  log: InterventionLine[]
  /** Findings of validateWorld. Empty = the world is consistent and safe to run. */
  problems: string[]
}

/** Joins saved and unsaved records. The unsaved copy wins: it may have gained consequences since. */
const merged = <T extends { id: number }>(saved: readonly T[], unsaved: readonly T[]): T[] => {
  const byId = new Map<number, T>()
  for (const x of saved) byId.set(x.id, x)
  for (const x of unsaved) byId.set(x.id, x)
  return [...byId.values()].sort((a, b) => a.id - b.id)
}
const infoOf = (w: World, exportedAt: string): BundleInfo => ({
  format: BUNDLE_FORMAT, worldId: w.meta.id, worldName: w.meta.name, seed: w.meta.seed, parentWorldId: w.meta.parentWorldId, tick: w.tick, population: w.people.count,
  schemaVersion: w.meta.schemaVersion, engineVersion: w.meta.engineVersion, exportedAt,
})

export function packBundle(o: BundleInput): Promise<Uint8Array> {
  const { world: w } = o
  return gzip(encodeContainer(BUNDLE_MAGIC, {
    info: infoOf(w, o.exportedAt ?? ''),
    world: encodeWorld(w),
    events: merged(o.events ?? [], w.history.pending),
    people: merged(o.people ?? [], w.history.pendingDead),
    interventions: o.interventions ?? w.interventions,
    ...(o.log?.length ? { log: o.log } : {}),
  }))
}

/** Opens a bundle, or a bare world file, compressed or not. Throws SaveError when it is damaged or malformed. */
export async function openBundle(file: Uint8Array): Promise<WorldBundle> {
  const bytes = await gunzip(file).catch(() => { throw new SaveError('The file is damaged: it cannot be decompressed.') })
  if (hasMagic(bytes, WORLD_MAGIC)) {
    const world = decodeWorld(bytes)
    return { info: infoOf(world, ''), world, events: merged([], world.history.pending), people: merged([], world.history.pendingDead), interventions: [...world.interventions], log: [], problems: validateWorld(world) }
  }
  const b = decodeContainer(BUNDLE_MAGIC, bytes, 'an AEON world or bundle') as Omit<WorldBundle, 'world' | 'problems'> & { world: Uint8Array }
  if (typeof b !== 'object' || b === null || typeof b.info !== 'object' || !(b.world instanceof Uint8Array)) throw new SaveError('The bundle holds no world.')
  if (!(b.info.format <= BUNDLE_FORMAT)) throw new SaveError(`This bundle uses format ${b.info.format}, but this engine reads formats up to ${BUNDLE_FORMAT}. Update AEON to open it.`)
  b.log ??= []
  const world = decodeWorld(b.world)
  if (b.info.worldId !== world.meta.id || b.info.tick !== world.tick) throw new SaveError(`The bundle describes world "${b.info.worldId}" at tick ${b.info.tick} but contains "${world.meta.id}" at tick ${world.tick}.`)
  checkRecords(world, b)
  return { info: b.info, world, events: b.events, people: b.people, interventions: b.interventions, log: b.log, problems: validateWorld(world) }
}

/** The interface renders these records directly, so their shape must be right before anything uses them. */
function checkRecords(w: World, b: { events: HistoricalEvent[]; people: PersonRecord[]; interventions: Intervention[]; log: InterventionLine[] }): void {
  const types = new Set<string>(EVENT_TYPES)
  const ascending = <T extends { id: number }>(what: string, list: T[], nextId: number, fault: (x: T) => string | false): void => {
    if (!Array.isArray(list)) throw new SaveError(`The bundle has no list of ${what}s.`)
    let last = 0
    list.forEach((x, i) => {
      if (typeof x !== 'object' || x === null || !Number.isInteger(x.id)) throw new SaveError(`${what} ${i + 1} in the bundle has no id.`)
      const bad = x.id <= last ? `follows ${what} ${last}` : x.id >= nextId ? `was never issued by this world (next is ${nextId})` : fault(x)
      if (bad) throw new SaveError(`The bundle's ${what} ${x.id} ${bad}.`)
      last = x.id
    })
  }
  const when = (t: unknown): boolean => Number.isInteger(t) && (t as number) <= w.tick
  ascending('event', b.events, w.history.nextEventId, (e) =>
    !when(e.tick) ? `has the impossible date ${String(e.tick)}`
      : !types.has(e.type) ? `has the unknown type "${String(e.type)}"`
        : ![e.title, e.description, e.cause].every((s) => typeof s === 'string') || !e.cause ? 'lacks a title, description or cause'
          : ![e.people, e.settlements, e.civs, e.causes, e.consequences].every(Array.isArray) && 'lacks its lists of people, places or causes')
  ascending('person', b.people, w.people.nextId, (d) =>
    typeof d.given !== 'string' || typeof d.family !== 'string' ? 'has no name'
      : !when(d.died) || !(d.born <= d.died) ? `was born at tick ${String(d.born)} and died at tick ${String(d.died)}`
        : ![d.traits, d.personality, d.skills, d.memories].every(Array.isArray) ? 'lacks traits, skills or memories' : w.people.isAlive(d.id) && 'is listed as dead but lives in this world')
  if (!Array.isArray(b.interventions)) throw new SaveError('The bundle has no list of interventions.')
  for (const i of b.interventions) if (typeof i?.command?.kind !== 'string' || !when(i.tick)) throw new SaveError(`The bundle's intervention ${String(i?.id)} has no command or an impossible date.`)
  const line = (l: InterventionLine): boolean => typeof l === 'object' && l !== null && [l.at, l.by, l.kind, l.result, l.note].every((x) => typeof x === 'string') && typeof l.params === 'object' && l.params !== null && Number.isInteger(l.tick)
  if (!Array.isArray(b.log) || !b.log.every(line)) throw new SaveError('The owner log in the bundle is malformed.')
}

/** An independent copy under a new identity. It keeps the seed, so it develops the same way until something is changed. */
export function duplicateWorld(w: World, newId: string, newName: string): World {
  if (!newId || newId === w.meta.id) throw new SaveError(`A copy of "${w.meta.id}" needs an id of its own.`)
  const copy = decodeWorld(encodeWorld(w))
  Object.assign(copy.meta, { id: newId, name: newName, parentWorldId: w.meta.id })
  return copy
}
