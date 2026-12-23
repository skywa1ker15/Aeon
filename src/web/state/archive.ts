import type { HistoricalEvent, PersonRecord, World } from '../../sim/types.ts'
import { EVENT_BLOCK, PEOPLE_BLOCK } from '../../sim/persist/layout.ts'
import type { AbandonedPast, WorldManifest } from '../../sim/persist/layout.ts'
import { unpackPeople } from '../../sim/persist/people-block.ts'
import { blockOf, blocksForTicks, createBlockCache, errorText, inTicks, mergeEvents, reasonText, survivingBlocks } from './blocks.ts'
import type { BlockCache } from './blocks.ts'
import { createLocalArchive, deadName } from './localArchive.ts'
import type { DeadName, LocalArchive } from './localArchive.ts'
import { fetchJson, MissingFile } from './net.ts'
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
const readBlock = async <T>(kind: 'events' | 'people', block: number, m = source()): Promise<T[]> => {
  const data = await fetchJson<unknown>(`worlds/${m.worldId}/${kind}/${block}.json.gz`, m.sequence)
  return (kind === 'people' ? unpackPeople(data) : data) as T[]
}
const eventBlocks = createBlockCache<HistoricalEvent>(EVENT_BUDGET, (b) => readBlock('events', b))
const peopleBlocks = createBlockCache<PersonRecord>(PEOPLE_BUDGET, (b) => readBlock('people', b))
/** Names from the registry blocks read so far. They are small, so unlike the records all of them stay. */
let names = new Map<number, DeadName[]>()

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

/** What led to a snapshot of a timeline that the world has left, for the part the published blocks no longer tell. */
export async function readAbandoned(manifest: WorldManifest, past: AbandonedPast, snapshot: World): Promise<{ local: LocalArchive; note: string }> {
  const local = createLocalArchive()
  const { nextEventId } = snapshot.history
  const without = 'This moment belongs to a timeline the world has left. The events and deaths after the parting'
  if (nextEventId <= past.fromEventId) return { local, note: '' }
  if (!past.folder) return { local, note: `${without} are no longer kept, so they are missing here.` }
  const file = (kind: 'events' | 'people'): Promise<unknown> => fetchJson<unknown>(`worlds/${manifest.worldId}/${past.folder}/${kind}.json.gz`, manifest.sequence)
  try {
    // Without any deaths there is no such file.
    const [events, people] = await Promise.all([file('events'), file('people').catch((e: unknown) => { if (e instanceof MissingFile) return []; throw e })])
    local.add((events as HistoricalEvent[]).filter((e) => e.id < nextEventId), unpackPeople(people).filter((p) => p.deathEvent < nextEventId).sort((a, b) => a.deathEvent - b.deathEvent))
    return { local, note: '' }
  } catch (e) { return { local, note: `${without} could not be read, so they are missing here. ${reasonText(e)}` } }
}

/** Connects the store's events to the past of `next`. Published blocks in memory are kept where they still hold. */
export function showHistory(next: World, history: History, restored = false): void {
  const from = shown.published?.manifest
  const to = history.published?.manifest
  if (!from || !to || from.worldId !== to.worldId) { eventBlocks.reset(); peopleBlocks.reset(); names = new Map() }
  else if (from.sequence !== to.sequence) {
    // A private copy counts its own events on from the fork, so its ids say nothing about published blocks.
    eventBlocks.reset(survivingBlocks(from, to, restored, shown.local ? 0 : (world?.history.recent[0]?.id ?? 0)))
    peopleBlocks.reset()
    names = new Map()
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

/** Registry files whose names have not been read yet, newest first. */
export const unreadDead = (): number[] =>
  world && shown.published ? shown.published.manifest.people.blocks.filter((b) => !names.has(b) && b <= blockOf(world!.people.nextId - 1, PEOPLE_BLOCK)).reverse() : []
/** Reads the names of all who died, calling `step` whenever more of them are known. */
export async function readDead(step: () => void): Promise<void> {
  const into = names
  for (let batch = unreadDead().slice(0, 4); batch.length > 0; batch = unreadDead().slice(0, 4)) {
    const lists = await Promise.all(batch.map((b) => peopleBlocks.get(b)))
    if (names !== into) return
    batch.forEach((b, i) => into.set(b, lists[i]!.map(deadName)))
    step()
  }
}
/** Everyone known to have died by now: from the registry files read so far, this browser's own past, and those the world has yet to hand over. */
export function deadNames(): DeadName[] {
  if (!world) return []
  const { tick, history: { pendingDead } } = world, late = new Set(pendingDead.map((p) => p.id))
  const past = (p: DeadName): boolean => p.deathEvent < shown.endId && p.died <= tick && !late.has(p.id)
  return [...[...names.values()].flatMap((list) => list.filter(past)), ...(shown.local?.names() ?? []).filter((p) => !late.has(p.id)), ...pendingDead.map(deadName)]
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

/** All history in memory up to the state `until`, in the form a bundle takes. The world on screen may run on or change meanwhile. */
export async function historyForExport(until: World): Promise<{ events: HistoricalEvent[]; people: PersonRecord[] }> {
  const { endId, local } = shown
  const { events } = getState()
  const published = peopleBlocks.loaded()
  const end = until.history.nextEventId
  const own = await local?.dump()
  const people = new Map<number, PersonRecord>()
  for (const [, list] of published) for (const p of list) if (p.deathEvent < endId) people.set(p.id, p)
  for (const p of own?.people ?? []) people.set(p.id, p)
  return { events: mergeEvents(events, own?.events ?? []).filter((e) => e.id < end), people: [...people.values()].filter((p) => p.deathEvent < end) }
}

/** Records of about 500 bytes each. The file is put together as one text, and browsers limit those to 536 million characters. */
const WHOLE_LIMIT = 800_000
const READ_AT_ONCE = 4
export interface WholeHistory {
  events: HistoricalEvent[]
  people: PersonRecord[]
  /** Files of the published history that could not be read, each with the reason. Trying again may help. */
  failed: string[]
  /** What was left out because it would not fit into one file, oldest records first. */
  omitted: string[]
  /** What damage had already taken from the shared world for good. */
  lost: string[]
}
/** The complete history up to the state `until`: what this browser holds, and every published file of the same past. */
export async function wholeHistory(until: World, say: (text: string) => void, limit = WHOLE_LIMIT): Promise<WholeHistory> {
  const at = shown
  const held = await historyForExport(until)
  const failed: string[] = []
  const omitted: string[] = []
  let size = held.events.length + held.people.length
  const gather = async <T extends { id: number }>(kind: 'events' | 'people', blockSize: number, lastId: number, what: string, cache: BlockCache<T>): Promise<T[]> => {
    const manifest = at.published?.manifest
    // Newest first, so that a history too large for one file loses its oldest part.
    const blocks = (manifest?.[kind].blocks ?? []).filter((b) => b <= blockOf(lastId, blockSize)).sort((a, b) => b - a)
    const lists: T[][] = []
    for (let i = 0; i < blocks.length; i += READ_AT_ONCE) {
      if (size >= limit) {
        omitted.push(`${what} with numbers below ${((blocks[i]! + 1) * blockSize).toLocaleString('en')}`)
        break
      }
      say(`Reading ${what}, file ${i + 1} of ${blocks.length}`)
      await Promise.all(blocks.slice(i, i + READ_AT_ONCE).map(async (b) => {
        try {
          const list = shown === at && cache.has(b) ? await cache.get(b) : await readBlock<T>(kind, b, manifest)
          size += list.length
          lists.push(list)
        } catch (e) { failed.push(`${what} ${Math.max(1, b * blockSize).toLocaleString('en')} to ${Math.min(lastId, (b + 1) * blockSize - 1).toLocaleString('en')}: ${errorText(e)}`) }
      }))
    }
    return lists.flat().sort((a, b) => a.id - b.id)
  }
  const events = (await gather('events', EVENT_BLOCK, at.endId - 1, 'events', eventBlocks)).filter((e) => e.id < at.endId)
  const people = new Map((await gather('people', PEOPLE_BLOCK, until.people.nextId - 1, 'records of the dead', peopleBlocks)).filter((p) => p.deathEvent < at.endId).map((p) => [p.id, p]))
  for (const p of held.people) people.set(p.id, p)
  const lost = (at.published?.manifest.lost ?? []).filter((x) => (x.kind === 'events' ? x.from < at.endId : x.from < until.people.nextId))
    .map((x) => `${x.kind === 'events' ? 'events' : 'records of the dead'} ${x.from.toLocaleString('en')} to ${x.to.toLocaleString('en')} (${x.reason})`)
  return { events: mergeEvents(events, held.events), people: [...people.values()].sort((a, b) => a.id - b.id), failed, omitted, lost }
}
