import type { HistoricalEvent, PersonRecord } from '../../sim/types.ts'
import { gunzipJson, gzipJson } from '../../sim/persist/compress.ts'
import { createBlockCache, mergeEvents } from './blocks.ts'

/** Long append-only list: the newest items stay as objects, older ones are gzipped with a few searchable number columns beside them. */
export interface Spool<T> {
  readonly count: number
  push(items: readonly T[]): void
  /** Newest items, still unpacked. */
  tail(): readonly T[]
  /** Older parts. columns[k][i] is the k-th key of item i. */
  parts(): readonly { columns: Uint32Array[] }[]
  read(part: number): Promise<T[]>
  /** Everything, oldest first. */
  all(): Promise<T[]>
}
export function createSpool<T>(partSize: number, keys: (item: T) => number[]): Spool<T> {
  let tail: T[] = []
  let count = 0
  /** `raw` serves reads until the gzipped form is ready. */
  const parts: { columns: Uint32Array[]; raw: T[] | null; packed: Uint8Array | null }[] = []
  const read = (i: number): Promise<T[]> => {
    const part = parts[i]!
    return part.raw ? Promise.resolve(part.raw) : gunzipJson<T[]>(part.packed!)
  }
  return {
    get count() { return count },
    push(items) {
      for (const x of items) tail.push(x)
      count += items.length
      while (tail.length >= partSize * 2) {
        const raw = tail.slice(0, partSize)
        tail = tail.slice(partSize)
        const rows = raw.map(keys)
        const part: (typeof parts)[number] = { columns: rows[0]!.map((_, k) => Uint32Array.from(rows, (r) => r[k]!)), raw, packed: null }
        parts.push(part)
        void gzipJson(raw).then((packed) => { part.packed = packed; part.raw = null })
      }
    },
    tail: () => tail,
    parts: () => parts,
    read,
    async all() {
      const out: T[] = []
      for (let i = 0; i < parts.length; i++) for (const x of await read(i)) out.push(x)
      return out.concat(tail)
    },
  }
}

const EVENTS_PER_PART = 2048
const PEOPLE_PER_PART = 1024
/** Unpacked older parts kept in memory. */
const OPEN_PARTS = 40

/** History that exists only in this browser: what a private copy has lived through. */
export interface LocalArchive {
  /** Newly drained events and dead. Both ascend: events by id, the dead by time of death. */
  add(events: readonly HistoricalEvent[], dead: readonly PersonRecord[]): void
  /** Takes over later versions of events already held (they gain consequences for a while). */
  refresh(recent: readonly HistoricalEvent[]): void
  /** Every notable event, the newest routine ones and the older ones unpacked so far. */
  events(): HistoricalEvent[]
  /** Unpacks the routine events of a period, newest first, as far as memory allows. */
  unpack(from: number, to: number): Promise<void>
  coverage(from: number, to: number): { loaded: number; needed: number }
  person(id: number): Promise<PersonRecord | null>
  /** Ids of the dead whose mother or father is `id`. */
  childrenOf(id: number): number[]
  dump(): Promise<{ events: HistoricalEvent[]; people: PersonRecord[] }>
}
export function createLocalArchive(): LocalArchive {
  let notable: HistoricalEvent[] = []
  const routine = createSpool<HistoricalEvent>(EVENTS_PER_PART, (e) => [e.tick])
  const dead = createSpool<PersonRecord>(PEOPLE_PER_PART, (p) => [p.id, p.mother, p.father])
  const opened = createBlockCache<HistoricalEvent>(OPEN_PARTS * (EVENTS_PER_PART + 1), (i) => routine.read(i))
  const partsFor = (from: number, to: number): number[] =>
    routine.parts().flatMap(({ columns: [ticks] }, i) => (ticks![0]! <= to && ticks![ticks!.length - 1]! >= from ? [i] : []))
  return {
    add(events, people) {
      notable = mergeEvents(notable, events.filter((e) => e.importance > 0))
      routine.push(events.filter((e) => e.importance === 0))
      dead.push(people)
    },
    refresh(recent) {
      const first = notable[0]?.id ?? Infinity
      notable = mergeEvents(notable, recent.filter((e) => e.id >= first))
    },
    events: () => mergeEvents(notable, opened.loaded().flatMap(([, list]) => list).concat(routine.tail())),
    async unpack(from, to) { await Promise.all(partsFor(from, to).slice(-OPEN_PARTS).map((i) => opened.get(i))) },
    coverage(from, to) {
      const needed = partsFor(from, to)
      return { loaded: needed.filter((i) => opened.has(i)).length, needed: needed.length }
    },
    async person(id) {
      const recent = dead.tail().find((p) => p.id === id)
      if (recent) return recent
      const part = dead.parts().findLastIndex(({ columns: [ids] }) => ids!.includes(id))
      return part < 0 ? null : ((await dead.read(part)).find((p) => p.id === id) ?? null)
    },
    childrenOf(id) {
      const out = dead.tail().filter((p) => p.mother === id || p.father === id).map((p) => p.id)
      for (const { columns: [ids, mothers, fathers] } of dead.parts()) {
        for (let i = 0; i < ids!.length; i++) if (mothers![i] === id || fathers![i] === id) out.push(ids![i]!)
      }
      return out
    },
    async dump() { return { events: mergeEvents(notable, await routine.all()), people: await dead.all() } },
  }
}
