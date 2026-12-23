/** Event blocks, people blocks, highlights and the owner log of one world, all edited through a transaction. */
import { FLAG } from '../sim/constants.ts'
import { EVENT_BLOCK, HIGHLIGHT_LIMIT, PEOPLE_BLOCK } from '../sim/persist/layout.ts'
import type { HistoricalEvent, PersonRecord, World } from '../sim/types.ts'
import { packJson, unpackJson, type Transaction } from './files.ts'

export type BlockKind = 'events' | 'people'
interface Item { id: number }
const SIZE: Record<BlockKind, number> = { events: EVENT_BLOCK, people: PEOPLE_BLOCK }
export const blockPath = (dir: string, kind: BlockKind, block: number): string => `${dir}/${kind}/${block}.json.gz`
export const blockOf = (kind: BlockKind, id: number): number => Math.floor(id / SIZE[kind])

export function readBlock<T extends Item>(tx: Transaction, dir: string, kind: BlockKind, block: number): T[] {
  const bytes = tx.read(blockPath(dir, kind, block))
  return bytes ? unpackJson<T[]>(bytes) : []
}
function writeBlock(tx: Transaction, dir: string, kind: BlockKind, block: number, items: Item[]): void {
  tx.write(blockPath(dir, kind, block), packJson(items))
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

/** Gives saved events the consequences they have in `events`. Events that were compacted away stay away. */
export function updateConsequences(tx: Transaction, dir: string, blocks: readonly number[], events: readonly HistoricalEvent[]): void {
  const byBlock = Map.groupBy(events, (e) => blockOf('events', e.id))
  for (const [block, list] of byBlock) {
    if (!blocks.includes(block)) continue
    const latest = new Map(list.map((e) => [e.id, e.consequences]))
    let changed = false
    const items = readBlock<HistoricalEvent>(tx, dir, 'events', block).map((e) => {
      const next = latest.get(e.id)
      if (!next || JSON.stringify(next) === JSON.stringify(e.consequences)) return e
      changed = true
      return { ...e, consequences: next }
    })
    if (changed) writeBlock(tx, dir, 'events', block, items)
  }
}

/** Removes everything that happened after the world's current tick and returns it, oldest first. */
export function trimHistory(tx: Transaction, dir: string, w: World, blocks: { events: number[]; people: number[] }): { events: HistoricalEvent[]; people: PersonRecord[]; eventBlocks: number[]; peopleBlocks: number[] } {
  const cut = <T extends Item>(kind: BlockKind, list: number[], from: number, stays: (x: T) => boolean): { gone: T[]; kept: number[] } => {
    const gone: T[] = []
    const kept: number[] = []
    for (const block of list) {
      if (block < from) { kept.push(block); continue }
      const items = readBlock<T>(tx, dir, kind, block)
      const keep = items.filter(stays)
      if (keep.length < items.length) {
        gone.push(...items.filter((x) => !stays(x)))
        if (keep.length > 0) writeBlock(tx, dir, kind, block, keep)
        else tx.remove(blockPath(dir, kind, block))
      }
      if (keep.length > 0) kept.push(block)
    }
    return { gone, kept }
  }
  const events = cut<HistoricalEvent>('events', blocks.events, blockOf('events', w.history.nextEventId), (e) => e.id < w.history.nextEventId)
  // Anyone alive at the restored moment may have died later, so every block from the oldest living person on is checked.
  let oldest = w.people.nextId
  for (let r = 0; r < w.people.count; r++) oldest = Math.min(oldest, w.people.id[r]!)
  const people = cut<PersonRecord>('people', blocks.people, blockOf('people', oldest), (p) => p.died <= w.tick)
  return { events: events.gone, people: people.gone, eventBlocks: events.kept, peopleBlocks: people.kept }
}

// ───────────────────────── highlights
const highlightsPath = (dir: string): string => `${dir}/highlights.json.gz`
export const readHighlights = (tx: Transaction, dir: string): HistoricalEvent[] => {
  const bytes = tx.read(highlightsPath(dir))
  return bytes ? unpackJson<HistoricalEvent[]>(bytes) : []
}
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

// ───────────────────────── owner log
export interface LogLine { at: string; tick: number; by: string; kind: string; params: Record<string, number | string | boolean>; ok: boolean; result: string; note: string }
export function appendInterventions(tx: Transaction, dir: string, lines: readonly LogLine[]): void {
  if (lines.length === 0) return
  const file = `${dir}/interventions.jsonl`
  tx.write(file, Buffer.concat([tx.read(file) ?? Buffer.alloc(0), Buffer.from(lines.map((l) => JSON.stringify(l) + '\n').join(''))]))
}

// ───────────────────────── compaction
/** People the registry never shortens: known beyond their village, or holding a role that history refers to. */
const REMEMBERED = FLAG.leader | FLAG.noble | FLAG.founder | FLAG.commander | FLAG.inventor | FLAG.godMade
const isOrdinary = (p: PersonRecord): boolean => p.fame < 1 && (p.flags & REMEMBERED) === 0
/** Name, life, family and place stay; the inner detail of a long-dead ordinary person goes. */
const shorten = (p: PersonRecord): PersonRecord => ({ ...p, traits: [], personality: [], skills: [], memories: [] })

/** Rewrites one block and reports how many items were dropped and shortened. An emptied block disappears. */
function rewrite<T extends Item>(tx: Transaction, dir: string, kind: BlockKind, block: number, items: T[], change: (x: T) => T | null): { dropped: number; shortened: number } {
  let shortened = 0
  const next: T[] = []
  for (const x of items) {
    const y = change(x)
    if (y && y !== x) shortened++
    if (y) next.push(y)
  }
  const dropped = items.length - next.length
  if (next.length === 0) tx.remove(blockPath(dir, kind, block))
  else if (dropped || shortened) writeBlock(tx, dir, kind, block, next)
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

interface CompactTarget { tx: Transaction; dir: string; events: { blocks: number[]; oldestFullBlock: number }; people: { blocks: number[] }; cursor: CompactionCursor; nextEventId: number; nextPersonId: number }

/** Drops events of one importance from closed blocks that ended before `beforeTick`, oldest first, at most `maxBlocks`. */
export function dropOldEvents(t: CompactTarget, importance: 0 | 1, beforeTick: number, maxBlocks: number): void {
  const open = blockOf('events', t.nextEventId)
  let next = importance === 0 ? t.events.oldestFullBlock : t.cursor.localEvents
  for (const block of t.events.blocks.filter((b) => b >= next && b < open).slice(0, maxBlocks)) {
    const items = readBlock<HistoricalEvent>(t.tx, t.dir, 'events', block)
    if (items.length > 0 && items.at(-1)!.tick >= beforeTick) break
    t.cursor.droppedEvents += rewrite(t.tx, t.dir, 'events', block, items, (e) => (e.importance <= importance ? null : e)).dropped
    next = block + 1
  }
  t.events.blocks = t.events.blocks.filter((b) => t.tx.exists(blockPath(t.dir, 'events', b)))
  if (importance === 0) t.events.oldestFullBlock = next
  else { t.cursor.localEvents = next; t.events.oldestFullBlock = Math.max(t.events.oldestFullBlock, next) }
}

/** Shortens or removes the records of ordinary people whose whole block died out before `beforeTick`. */
export function compactPeople(t: CompactTarget, mode: 'shorten' | 'remove', beforeTick: number, maxBlocks: number, enough: () => boolean = () => false): void {
  const open = blockOf('people', t.nextPersonId)
  const cursor = mode === 'shorten' ? 'detail' : 'registry'
  for (const block of t.people.blocks.filter((b) => b >= t.cursor[cursor] && b < open).slice(0, maxBlocks)) {
    if (enough()) break
    const items = readBlock<PersonRecord>(t.tx, t.dir, 'people', block)
    if (items.some((p) => p.died >= beforeTick)) break
    const done = rewrite(t.tx, t.dir, 'people', block, items, (p) => (!isOrdinary(p) ? p : mode === 'remove' ? null : p.traits.length > 0 || p.memories.length > 0 ? shorten(p) : p))
    t.cursor.shortenedPeople += done.shortened
    t.cursor.removedPeople += done.dropped
    t.cursor[cursor] = block + 1
  }
  t.people.blocks = t.people.blocks.filter((b) => t.tx.exists(blockPath(t.dir, 'people', b)))
}
