import type { HistoricalEvent } from '../../sim/types.ts'
import { EVENT_BLOCK } from '../../sim/persist/layout.ts'
import type { WorldManifest } from '../../sim/persist/layout.ts'

/** Pure helpers for block files and event lists. Event ids rise with time, so a list sorted by id is sorted by tick. */

export const blockOf = (id: number, size: number): number => Math.floor(id / size)

export interface Lru<K, V> {
  readonly size: number
  /** Reading counts as use. */
  get(key: K): V | undefined
  has(key: K): boolean
  set(key: K, value: V): void
  delete(key: K): void
  /** Oldest use first. */
  entries(): [K, V][]
}
/** Keeps the most recently used entries whose weights add up to at most `limit`; the newest one always stays. */
export function createLru<K, V>(limit: number, weigh: (value: V) => number = () => 1): Lru<K, V> {
  const map = new Map<K, V>()
  let weight = 0
  const drop = (key: K): void => {
    const old = map.get(key)
    if (old !== undefined && map.delete(key)) weight -= weigh(old)
  }
  return {
    get size() { return map.size },
    get(key) {
      const value = map.get(key)
      if (value !== undefined) { map.delete(key); map.set(key, value) }
      return value
    },
    has: (key) => map.has(key),
    set(key, value) {
      drop(key)
      map.set(key, value)
      weight += weigh(value)
      for (const oldest of map.keys()) { if (weight <= limit || map.size === 1) break; drop(oldest) }
    },
    delete: drop,
    entries: () => [...map],
  }
}

export interface BlockCache<T> {
  /** From memory, from a running request, or freshly loaded. */
  get(block: number): Promise<T[]>
  has(block: number): boolean
  /** Everything in memory, ascending block. */
  loaded(): [number, T[]][]
  /** Forgets every block except those `keep` accepts; requests under way are discarded when they arrive. */
  reset(keep?: (block: number) => boolean): void
}
/** `limit` counts items, not blocks: old blocks are thin, recent ones full. */
export function createBlockCache<T>(limit: number, load: (block: number) => Promise<T[]>): BlockCache<T> {
  const lru = createLru<number, T[]>(limit, (items) => items.length + 1)
  let running = new Map<number, Promise<T[]>>()
  return {
    get(block) {
      const hit = lru.get(block) ?? running.get(block)
      if (hit) return Promise.resolve(hit)
      const mine = running
      const request = load(block).then((items) => {
        if (running === mine) lru.set(block, items)
        return items
      }).finally(() => mine.delete(block))
      mine.set(block, request)
      return request
    },
    has: (block) => lru.has(block),
    loaded: () => lru.entries().sort((a, b) => a[0] - b[0]),
    reset(keep) {
      running = new Map()
      for (const [block] of lru.entries()) if (!keep?.(block)) lru.delete(block)
    },
  }
}

/** Union of two id-sorted lists. For the same id the entry from `b` wins. */
export function mergeEvents(a: HistoricalEvent[], b: HistoricalEvent[]): HistoricalEvent[] {
  if (a.length === 0) return b
  if (b.length === 0) return a
  if (a[a.length - 1]!.id < b[0]!.id) return a.concat(b)
  const out: HistoricalEvent[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    const d = a[i]!.id - b[j]!.id
    if (d < 0) out.push(a[i++]!)
    else { out.push(b[j++]!); if (d === 0) i++ }
  }
  while (i < a.length) out.push(a[i++]!)
  while (j < b.length) out.push(b[j++]!)
  return out
}

/** Index of the first entry for which `test` holds, in a list where it turns true once and stays true. */
export function firstWhere<T>(list: readonly T[], test: (x: T) => boolean): number {
  let lo = 0
  let hi = list.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (test(list[mid]!)) hi = mid
    else lo = mid + 1
  }
  return lo
}
export const inTicks = <T extends { tick: number }>(list: readonly T[], from: number, to: number): T[] =>
  list.slice(firstWhere(list, (e) => e.tick >= from), firstWhere(list, (e) => e.tick > to))

/**
 * Published blocks that may hold events of ticks `from`..`to`, judged by the events already known.
 * Files do not state their time span, so every block between the nearest known neighbours qualifies.
 */
export function blocksForTicks(blocks: readonly number[], known: readonly { id: number; tick: number }[], from: number, to: number, endId: number): number[] {
  const before = known[firstWhere(known, (e) => e.tick >= from) - 1]
  const after = known[firstWhere(known, (e) => e.tick > to)]
  const lo = blockOf(before?.id ?? 0, EVENT_BLOCK)
  const hi = blockOf(Math.min(after?.id ?? Infinity, endId - 1), EVENT_BLOCK)
  return blocks.filter((b) => b >= lo && b <= hi)
}

/**
 * Which event blocks in memory are still true after a newer manifest: untouched ones of an unbroken timeline.
 * Events from `settledId` on could still have gained consequences since they were loaded.
 */
export function survivingBlocks(old: WorldManifest, next: WorldManifest, restored: boolean, settledId: number): (block: number) => boolean {
  if (restored || old.worldId !== next.worldId || next.tick < old.tick || next.events.nextId < old.events.nextId) return () => false
  // Blocks below oldestFullBlock have lost their routine events; one that crossed that line must be read again.
  return (b) => (b + 1) * EVENT_BLOCK <= settledId && (b >= next.events.oldestFullBlock || b < old.events.oldestFullBlock)
}

export const megabytes = (bytes: number): string => (bytes < 950_000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1e6).toFixed(1)} MB`)
export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))
/** The same as a sentence of its own. */
export const reasonText = (e: unknown): string => `${errorText(e).replace(/\.$/, '')}.`
