/** Event blocks, people blocks, highlights and the owner log of one world, all edited through a transaction. */
import { isRemembered } from '../sim/history/log.ts'
import { EVENT_BLOCK, HIGHLIGHT_LIMIT, PEOPLE_BLOCK, type InterventionLine } from '../sim/persist/layout.ts'
import { packPeople, unpackPeople } from '../sim/persist/people-block.ts'
import type { HistoricalEvent, PersonRecord, World } from '../sim/types.ts'
import { packJson, unpackJson, type Transaction } from './files.ts'

export type BlockKind = 'events' | 'people'
interface Item { id: number }
const SIZE: Record<BlockKind, number> = { events: EVENT_BLOCK, people: PEOPLE_BLOCK }
export const blockPath = (dir: string, kind: BlockKind, block: number): string => `${dir}/${kind}/${block}.json.gz`
export const blockOf = (kind: BlockKind, id: number): number => Math.floor(id / SIZE[kind])
/** Lowest and highest id a block can hold. Ids start at 1. */
export const blockSpan = (kind: BlockKind, block: number): [number, number] => [Math.max(1, block * SIZE[kind]), (block + 1) * SIZE[kind] - 1]

const openEvents = (data: unknown): unknown[] => {
  if (!Array.isArray(data)) throw new Error('it is not a list of events')
  return data
}
/** Reads a packed list; [] when there is no such file. A damaged one goes to `tx.onDamage`, which puts in its place what is known from elsewhere. */
function readList<T>(tx: Transaction, rel: string, open: (data: unknown) => unknown[]): T[] {
  const bytes = tx.read(rel)
  if (!bytes) return []
  try { return open(unpackJson<unknown>(bytes)) as T[] } catch (e) {
    const reason = (e as Error).message
    if (!tx.onDamage) throw new Error(`${rel} cannot be read (${reason})`)
    return tx.onDamage(rel, bytes, reason) as T[]
  }
}
export const readBlock = <T extends Item>(tx: Transaction, dir: string, kind: BlockKind, block: number): T[] =>
  readList<T>(tx, blockPath(dir, kind, block), kind === 'people' ? unpackPeople : openEvents)
export function writeBlock(tx: Transaction, dir: string, kind: BlockKind, block: number, items: readonly Item[]): void {
  tx.write(blockPath(dir, kind, block), packJson(kind === 'people' ? packPeople(items as readonly PersonRecord[]) : items))
}
/** Takes a block off the manifest's list, which others may be holding on to: it is changed, not replaced. */
export function dropBlock(blocks: number[], block: number): void {
  const at = blocks.indexOf(block)
  if (at >= 0) blocks.splice(at, 1)
}
const addBlock = (blocks: number[], block: number): void => {
  if (blocks.includes(block)) return
  blocks.push(block)
  blocks.sort((a, b) => a - b)
}

/** Merges items into their blocks by id. An item that is already there is replaced, so writing twice is harmless. */
export function mergeIntoBlocks(tx: Transaction, dir: string, kind: BlockKind, blocks: number[], items: readonly Item[]): void {
  const byBlock = new Map<number, Item[]>()
  for (const item of items) {
    const b = blockOf(kind, item.id)
    const list = byBlock.get(b)
    if (list) list.push(item)
    else byBlock.set(b, [item])
  }
  for (const [block, added] of byBlock) {
    const merged = new Map(readBlock(tx, dir, kind, block).map((x) => [x.id, x]))
    for (const x of added) merged.set(x.id, x)
    writeBlock(tx, dir, kind, block, [...merged.values()].sort((a, b) => a.id - b.id))
    addBlock(blocks, block)
  }
}

/**
 * Gives saved events the consequences they have in `events` (the last entry for an id counts) and returns the saved
 * versions from before. Events that were compacted away stay away.
 */
export function updateConsequences(tx: Transaction, dir: string, blocks: readonly number[], events: readonly HistoricalEvent[]): HistoricalEvent[] {
  const before: HistoricalEvent[] = []
  const byBlock = Map.groupBy(events, (e) => blockOf('events', e.id))
  for (const [block, list] of [...byBlock].sort((a, b) => a[0] - b[0])) {
    if (!blocks.includes(block)) continue
    const latest = new Map(list.map((e) => [e.id, e.consequences]))
    let changed = false
    const items = readBlock<HistoricalEvent>(tx, dir, 'events', block).map((e) => {
      const next = latest.get(e.id)
      if (!next) return e
      before.push(e)
      if (JSON.stringify(next) === JSON.stringify(e.consequences)) return e
      changed = true
      return { ...e, consequences: next }
    })
    if (changed) writeBlock(tx, dir, 'events', block, items)
  }
  return before
}

/** The parts of the manifest that list the blocks. */
export interface BlockLists { events: { blocks: number[] }; people: { blocks: number[] } }
export interface Past { events: HistoricalEvent[]; people: PersonRecord[] }

/** Takes the events from number `from` on, and everyone whose death is one of them, out of the blocks and returns them, oldest first. */
export function cutHistory(tx: Transaction, dir: string, m: BlockLists, from: number, oldestPerson = 0): Past {
  const cut = <T extends Item>(kind: BlockKind, first: number, stays: (x: T) => boolean): T[] => {
    const gone: T[] = []
    for (const block of m[kind].blocks.filter((b) => b >= first)) {
      const items = readBlock<T>(tx, dir, kind, block)
      const keep = items.filter(stays)
      if (keep.length === items.length) continue
      for (const x of items) if (!stays(x)) gone.push(x)
      if (keep.length > 0) { writeBlock(tx, dir, kind, block, keep); continue }
      tx.remove(blockPath(dir, kind, block))
      dropBlock(m[kind].blocks, block)
    }
    return gone
  }
  return { events: cut<HistoricalEvent>('events', blockOf('events', from), (e) => e.id < from), people: cut<PersonRecord>('people', blockOf('people', oldestPerson), (p) => p.deathEvent < from) }
}

/**
 * Compares the blocks with what a world itself remembers. Returns null when they tell the same story, otherwise the number
 * from which they tell another one: the first after the last event both agree on.
 */
export function contradictedFrom(tx: Transaction, dir: string, blocks: readonly number[], w: World): number | null {
  const saved = new Map<number, HistoricalEvent>()
  const { recent } = w.history
  for (const block of new Set(recent.map((e) => blockOf('events', e.id)))) if (blocks.includes(block)) for (const e of readBlock<HistoricalEvent>(tx, dir, 'events', block)) saved.set(e.id, e)
  let agreed = 0
  for (const e of recent) {
    const other = saved.get(e.id)
    if (!other) continue
    if (other.tick !== e.tick || other.title !== e.title) return agreed > 0 ? agreed + 1 : recent[0]!.id
    agreed = e.id
  }
  return null
}

// ───────────────────────── archives of abandoned timelines
export const ARCHIVE_FILES = ['events.json.gz', 'people.json.gz']
/** Null when the archive no longer exists or its events cannot be read. */
export function readArchive(tx: Transaction, dir: string, folder: string): Past | null {
  if (!folder) return null
  const events = readList<HistoricalEvent>(tx, `${dir}/${folder}/events.json.gz`, openEvents)
  return events.length > 0 ? { events, people: readList<PersonRecord>(tx, `${dir}/${folder}/people.json.gz`, unpackPeople) } : null
}
export function writeArchive(tx: Transaction, dir: string, folder: string, past: Past): void {
  // Both are written even when empty, so that a missing one can be told from an uneventful time.
  tx.write(`${dir}/${folder}/events.json.gz`, packJson(past.events))
  tx.write(`${dir}/${folder}/people.json.gz`, packJson(packPeople(past.people)))
}
/** One entry per id, ascending; entries of the second list win. */
export const joined = <T extends Item>(a: readonly T[], b: readonly T[]): T[] => [...new Map([...a, ...b].map((x) => [x.id, x])).values()].sort((x, y) => x.id - y.id)

// ───────────────────────── highlights
const highlightsPath = (dir: string): string => `${dir}/highlights.json.gz`
export const readHighlights = (tx: Transaction, dir: string): HistoricalEvent[] => readList<HistoricalEvent>(tx, highlightsPath(dir), openEvents)
export const writeHighlights = (tx: Transaction, dir: string, events: HistoricalEvent[]): void => tx.write(highlightsPath(dir), packJson(events))

/**
 * Keeps the most important events. When the list is too long, every second event of the least important kind goes,
 * oldest half first, so distant ages stay represented but recent ones are denser. World-changing events always stay.
 */
export function thinHighlights(events: HistoricalEvent[], limit = HIGHLIGHT_LIMIT): HistoricalEvent[] {
  let list = events
  for (const importance of [3, 4]) {
    for (;;) {
      const candidates = list.filter((e) => e.importance === importance)
      const excess = list.length - limit
      if (excess <= 0) return list
      if (candidates.length === 0) break
      const pool = candidates.length > excess * 2 ? candidates.slice(0, Math.max(excess * 2, candidates.length >> 1)) : candidates
      const drop = new Set(pool.filter((_, i) => i % 2 === 1 || candidates.length === 1).slice(0, excess).map((e) => e.id))
      list = list.filter((e) => !drop.has(e.id))
    }
  }
  return list
}

/** Collects the highlights anew from the event blocks, which keep every event of importance 2 and above. */
export function rebuildHighlights(tx: Transaction, dir: string, blocks: readonly number[]): number {
  const list = thinHighlights([...blocks].flatMap((b) => readBlock<HistoricalEvent>(tx, dir, 'events', b).filter((e) => e.importance >= 3)))
  if (list.length > 0) writeHighlights(tx, dir, list)
  else tx.remove(highlightsPath(dir))
  return list.length
}

// ───────────────────────── owner log
/** Whether the log holds an act of this submission. Text typed by a person cannot look like the field: its quotes are escaped. */
export const wasApplied = (tx: Transaction, dir: string, request: string): boolean =>
  (tx.read(`${dir}/interventions.jsonl`)?.toString('utf8') ?? '').includes(`"request":${JSON.stringify(request)}`)
/** The lines of the owner log that can be read, and the numbers of those that cannot. */
export function readInterventions(tx: Transaction, dir: string): { lines: InterventionLine[]; bad: number[]; whole: boolean } {
  const text = tx.read(`${dir}/interventions.jsonl`)?.toString('utf8') ?? ''
  const lines: InterventionLine[] = [], bad: number[] = []
  text.split('\n').forEach((l, i) => {
    if (!l.trim()) return
    try { const line = JSON.parse(l) as InterventionLine | null; if (typeof line?.kind === 'string') { lines.push(line); return } } catch { /* counted below */ }
    bad.push(i + 1)
  })
  return { lines, bad, whole: bad.length === 0 && (text === '' || text.endsWith('\n')) }
}
export function appendInterventions(tx: Transaction, dir: string, lines: readonly InterventionLine[]): void {
  if (lines.length === 0) return
  const file = `${dir}/interventions.jsonl`
  tx.write(file, Buffer.concat([tx.read(file) ?? Buffer.alloc(0), Buffer.from(lines.map((l) => JSON.stringify(l) + '\n').join(''))]))
}

// ───────────────────────── compaction
/** Name, life, family and place stay; the inner detail of a long-dead ordinary person goes. */
const shorten = (p: PersonRecord): PersonRecord => ({ ...p, traits: [], personality: [], skills: [], memories: [] })

/** Rewrites one block and reports how many items were dropped and shortened. An emptied block disappears, also from the list. */
function rewrite<T extends Item>({ tx, dir, ...t }: CompactTarget, kind: BlockKind, block: number, items: T[], change: (x: T) => T | null): { dropped: number; shortened: number } {
  let shortened = 0
  const next: T[] = []
  for (const x of items) {
    const y = change(x)
    if (y && y !== x) shortened++
    if (y) next.push(y)
  }
  const dropped = items.length - next.length
  if (next.length === 0) {
    tx.remove(blockPath(dir, kind, block))
    dropBlock(t[kind].blocks, block)
  } else if (dropped || shortened) writeBlock(tx, dir, kind, block, next)
  return { dropped, shortened }
}

export interface CompactionCursor {
  /** First event block that still has importance 1 events. */
  localEvents: number
  /** First people block that still has full detail. */
  detail: number
  /** First people block from which ordinary people have not been removed. */
  registry: number
  droppedEvents: number
  shortenedPeople: number
  removedPeople: number
}
export const NO_COMPACTION: CompactionCursor = { localEvents: 0, detail: 0, registry: 0, droppedEvents: 0, shortenedPeople: 0, removedPeople: 0 }

/** `events` and `people` are the lists in the manifest itself: blocks that end up empty are taken off them. */
interface CompactTarget { tx: Transaction; dir: string; events: { blocks: number[]; oldestFullBlock: number }; people: { blocks: number[] }; cursor: CompactionCursor; w: World }

/** Every event the world itself still points to: what began a disease, a war or a faith, a first discovery, the day a feast recalls. */
export function namedEvents(w: World): Set<number> {
  const found = new Set<number>()
  const look = (x: unknown): void => {
    if (typeof x !== 'object' || x === null || ArrayBuffer.isView(x)) return
    if (Symbol.iterator in x) { for (const y of x as Iterable<unknown>) look(y); return }
    for (const [key, v] of Object.entries(x)) {
      if (typeof v !== 'number') look(v)
      else if (v > 0 && /eventid$|^famineid$|^pandemicid$/i.test(key)) found.add(v)
    }
  }
  const { history, people: _people, planet: _planet, ...rest } = w
  look(rest)
  for (const e of history.recent) found.add(e.id)
  return found
}
/** Events that must stay whatever their importance: named by the world, or a link in the chain of causes behind a notable event from block `first` on. */
function neededEvents(t: CompactTarget, first: number): Set<number> {
  const needed = namedEvents(t.w)
  // Causes have lower numbers than their effects, so one pass from the newest event back follows every chain to its start.
  for (const block of t.events.blocks.filter((b) => b >= first).reverse()) {
    for (const e of readBlock<HistoricalEvent>(t.tx, t.dir, 'events', block).reverse()) if (e.importance >= 2 || needed.has(e.id)) for (const c of e.causes) needed.add(c)
  }
  return needed
}

/** Drops events of one importance from closed blocks that ended before `beforeTick`, oldest first, at most `maxBlocks`. Links in the causes of notable events stay. */
export function dropOldEvents(t: CompactTarget, importance: 0 | 1, beforeTick: number, maxBlocks: number): void {
  const open = blockOf('events', t.w.history.nextEventId)
  let next = importance === 0 ? t.events.oldestFullBlock : t.cursor.localEvents
  let needed: Set<number> | null = null
  for (const block of t.events.blocks.filter((b) => b >= next && b < open).slice(0, maxBlocks)) {
    const items = readBlock<HistoricalEvent>(t.tx, t.dir, 'events', block)
    if (items.length > 0 && items.at(-1)!.tick >= beforeTick) break
    const stays = (needed ??= neededEvents(t, block))
    t.cursor.droppedEvents += rewrite(t, 'events', block, items, (e) => (e.importance <= importance && !stays.has(e.id) ? null : e)).dropped
    next = block + 1
  }
  if (importance === 0) t.events.oldestFullBlock = next
  else { t.cursor.localEvents = next; t.events.oldestFullBlock = Math.max(t.events.oldestFullBlock, next) }
}

/**
 * Shortens or removes the records of ordinary people whose whole block died out before `beforeTick`. Shortened records are
 * packed much tighter (see people-block.ts). Returns whether every block that old has been dealt with.
 */
export function compactPeople(t: CompactTarget, mode: 'shorten' | 'remove', beforeTick: number, maxBlocks: number, enough: () => boolean = () => false): boolean {
  const open = blockOf('people', t.w.people.nextId)
  const cursor = mode === 'shorten' ? 'detail' : 'registry'
  const due = t.people.blocks.filter((b) => b >= t.cursor[cursor] && b < open)
  for (const block of due.slice(0, maxBlocks)) {
    if (enough()) return false
    const items = readBlock<PersonRecord>(t.tx, t.dir, 'people', block)
    if (items.some((p) => p.died >= beforeTick)) return true
    const done = rewrite(t, 'people', block, items, (p) => (isRemembered(p) ? p : mode === 'remove' ? null : p.traits.length > 0 || p.memories.length > 0 ? shorten(p) : p))
    t.cursor.shortenedPeople += done.shortened
    t.cursor.removedPeople += done.dropped
    t.cursor[cursor] = block + 1
  }
  return due.length <= maxBlocks
}
