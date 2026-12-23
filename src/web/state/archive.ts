import type { HistoricalEvent, PersonRecord, World } from '../../sim/types.ts'
import { EVENT_BLOCK, PEOPLE_BLOCK } from '../../sim/persist/layout.ts'
import type { WorldManifest } from '../../sim/persist/layout.ts'
import { blockOf, blocksForTicks, createBlockCache, inTicks, mergeEvents, survivingBlocks } from './blocks.ts'
import type { LocalArchive } from './localArchive.ts'
import { fetchJson } from './net.ts'
import { getState, setState } from './store.ts'

/**
 * The past of the world on screen. It can come from published blocks (live, replay), from this browser
 * (a new private world) or from both (a private copy of the shared world). Event ids decide what belongs:
 * published records from `endId` on lie in the shared world's future and are never shown here.
 */
export interface History { published: { manifest: WorldManifest; highlights: HistoricalEvent[] } | null; local: LocalArchive | null; endId: number }

const NOTHING: History = { published: null, local: null, endId: 1 }

/** Events and dead held in memory from published blocks. */
const EVENT_BUDGET = 100_000
const PEOPLE_BUDGET = 40_000
const AT_ONCE = 8

let world: World | null = null
let shown = NOTHING
export const currentHistory = (): Readonly<History> => shown
/** Highlights and loaded blocks merged; rebuilt when either changes. */
let publishedList: HistoricalEvent[] | null = null

const source = (): WorldManifest => {
  if (!shown.published) throw new Error('This world has no published history')
  return shown.published.manifest
}
const readBlock = <T>(kind: 'events' | 'people', block: number): Promise<T[]> => {
  const m = source()
  return fetchJson<T[]>(`worlds/${m.worldId}/${kind}/${block}.json.gz`, m.sequence)
}
const eventBlocks = createBlockCache<HistoricalEvent>(EVENT_BUDGET, (b) => readBlock('events', b))
const peopleBlocks = createBlockCache<PersonRecord>(PEOPLE_BUDGET, (b) => readBlock('people', b))

const publishedEvents = (): HistoricalEvent[] => {
  if (!shown.published) return []
  const { endId } = shown
  publishedList ??= mergeEvents(shown.published.highlights, eventBlocks.loaded().flatMap(([, list]) => list)).filter((e) => e.id < endId)
  return publishedList
}
/** Writes everything known into the store. The world's own recent list wins: it has the latest consequences. */
function publish(): void {
  if (!world) return
  const known = shown.local ? mergeEvents(publishedEvents(), shown.local.events()) : publishedEvents()
  setState({ events: mergeEvents(mergeEvents(known, world.history.recent), world.history.pending) })
}

/** Connects the store's events to the past of `next`. Published blocks in memory are kept where they still hold. */
export function showHistory(next: World, history: History, restored = false): void {
  const from = shown.published?.manifest
  const to = history.published?.manifest
  if (!from || !to || from.worldId !== to.worldId) { eventBlocks.reset(); peopleBlocks.reset() }
  else if (from.sequence !== to.sequence) {
    // A private copy counts its own events on from the fork, so its ids say nothing about published blocks.
    eventBlocks.reset(survivingBlocks(from, to, restored, shown.local ? 0 : (world?.history.recent[0]?.id ?? 0)))
    peopleBlocks.reset()
  }
  world = next
  shown = history
  publishedList = null
  publish()
}
/** Takes a newer state of the private world together with what happened since the last one. */
export function extendHistory(next: World, events: readonly HistoricalEvent[], dead: readonly PersonRecord[]): void {
  world = next
  shown.local?.add(events, dead)
  shown.local?.refresh(next.history.recent)
  publish()
}

const publishedBlocks = (from: number, to: number): number[] =>
  shown.published ? blocksForTicks(shown.published.manifest.events.blocks, publishedEvents(), from, to, shown.endId) : []

/** Loads the newest events there are, so the feed and recent lives are complete from the start. */
export async function loadNewest(blocks: number): Promise<void> {
  const at = shown
  const list = at.published?.manifest.events.blocks.filter((b) => b <= blockOf(at.endId - 1, EVENT_BLOCK)).slice(-blocks) ?? []
  await Promise.all(list.map((b) => eventBlocks.get(b)))
  if (shown !== at) return
  publishedList = null
  publish()
}

/**
 * Loads all events of a period into the store, newest first, and returns them. When the period holds more than fits
 * in memory, what fits stays loaded and the error says so.
 */
export async function loadPeriod(from: number, to: number): Promise<HistoricalEvent[]> {
  const at = shown
  let taken = 0
  let full = false
  for (const tried = new Set<number>(); ;) {
    // Judged again after every batch: loaded events narrow down which blocks can still matter.
    const batch = publishedBlocks(from, to).filter((b) => !tried.has(b) && !eventBlocks.has(b)).slice(-AT_ONCE)
    if (batch.length === 0) break
    if (taken >= EVENT_BUDGET * 0.75) { full = true; break }
    for (const list of await Promise.all(batch.map((b) => eventBlocks.get(b)))) taken += list.length
    for (const b of batch) tried.add(b)
    if (shown !== at) throw new Error('The world on screen changed while its history was loading')
    publishedList = null
  }
  await at.local?.unpack(from, to)
  if (shown !== at) throw new Error('The world on screen changed while its history was loading')
  publish()
  const { loaded, needed } = periodCoverage(from, to)
  if (full || loaded < needed) throw new Error(`This period holds too many events to show at once; the most recent ${loaded} of ${needed} parts are loaded. Choose a shorter period.`)
  return inTicks(getState().events, from, to)
}
/** How many of the block files that can hold events of a period are in memory. */
export function periodCoverage(from: number, to: number): { loaded: number; needed: number } {
  const blocks = publishedBlocks(from, to)
  const local = shown.local?.coverage(from, to) ?? { loaded: 0, needed: 0 }
  return { loaded: blocks.filter((b) => eventBlocks.has(b)).length + local.loaded, needed: blocks.length + local.needed }
}

/** Dead people of the shown timeline in one registry block. */
const deadIn = async (block: number): Promise<PersonRecord[]> => {
  const { endId, published } = shown
  if (!published?.manifest.people.blocks.includes(block)) return []
  return (await peopleBlocks.get(block)).filter((p) => p.deathEvent < endId)
}
/** The permanent record of someone who has died in this world's past, or null. */
export async function findDead(id: number): Promise<PersonRecord | null> {
  const { world } = getState()
  if (!world || id <= 0 || id >= world.people.nextId || world.people.isAlive(id)) return null
  return (await shown.local?.person(id)) ?? (await deadIn(blockOf(id, PEOPLE_BLOCK))).find((p) => p.id === id) ?? null
}

/** Ids of all children of a person, oldest first. */
export async function childrenOf(id: number): Promise<number[]> {
  const { world } = getState()
  if (!world || id <= 0) return []
  const p = world.people
  const found = new Set(shown.local?.childrenOf(id))
  for (let r = 0; r < p.count; r++) if (!p.dead[r] && (p.mother[r] === id || p.father[r] === id)) found.add(p.id[r]!)
  if (shown.published) {
    // Ids rise with birth, so children sit in later blocks. None is born more than a year after a parent's death.
    const last = p.isAlive(id) ? world.tick : ((await findDead(id))?.died ?? world.tick) + 4
    for (let b = blockOf(id, PEOPLE_BLOCK); b <= blockOf(p.nextId - 1, PEOPLE_BLOCK); b++) {
      const dead = await deadIn(b)
      for (const d of dead) if (d.mother === id || d.father === id) found.add(d.id)
      if (dead.length > 0 && dead[0]!.born > last) break
    }
  }
  return [...found].sort((a, b) => a - b)
}

/** All history in memory up to the state `until`, in the form a bundle takes. The private copy may run on meanwhile. */
export async function historyForExport(until: World): Promise<{ events: HistoricalEvent[]; people: PersonRecord[] }> {
  const { endId } = shown
  const end = until.history.nextEventId
  const own = await shown.local?.dump()
  const people = new Map<number, PersonRecord>()
  for (const [, list] of peopleBlocks.loaded()) for (const p of list) if (p.deathEvent < endId) people.set(p.id, p)
  for (const p of own?.people ?? []) people.set(p.id, p)
  return { events: mergeEvents(getState().events, own?.events ?? []).filter((e) => e.id < end), people: [...people.values()].filter((p) => p.deathEvent < end) }
}
