import type { HistoricalEvent, PersonRecord } from '../../sim/types.ts'
import { gunzipJson, gzipJson } from '../../sim/persist/compress.ts'
import { createBlockCache, mergeEvents } from './blocks.ts'

/** Long append-only list: the newest items stay as objects, older ones are gzipped with a few searchable number columns beside them. */
export interface Spool<T> {
  readonly count: number
  push(items: readonly T[]): void
  /** Newest items, still unpacked. */
  tail(): readonly T[]
  /** Puts what `later` returns in the place of newest items. */
  amend(later: (item: T) => T | undefined): void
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
    amend(later) { for (let i = 0; i < tail.length; i++) { const x = later(tail[i]!); if (x) tail[i] = x } },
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
/** Unpacked older parts of each kind kept in memory. */
const OPEN_PARTS = 40
/** Events of at least this importance are always at hand, as the highlights of the shared world are. */
const MAJOR = 3

/** What lists and searches need to know about someone who has died. */
export type DeadName = Pick<PersonRecord, 'id' | 'born' | 'died' | 'fame' | 'children' | 'occupation' | 'flags' | 'settlement' | 'civ' | 'deathEvent'> & { name: string }
export const deadName = (p: PersonRecord): DeadName => ({
  id: p.id, name: `${p.given} ${p.family}`.trim(), born: p.born, died: p.died, fame: p.fame, children: p.children, occupation: p.occupation, flags: p.flags, settlement: p.settlement, civ: p.civ, deathEvent: p.deathEvent,
})

/** History that exists only in this browser: what a private copy has lived through. */
export interface LocalArchive {
  /** Newly drained events and dead. Both ascend: events by id, the dead by time of death. */
  add(events: readonly HistoricalEvent[], dead: readonly PersonRecord[]): void
  /** Takes over later versions of events already held (they gain consequences for a while). */
  refresh(recent: readonly HistoricalEvent[]): void
  /** Every major event, the newest lesser ones and the older ones unpacked so far. */
  events(): HistoricalEvent[]
  /** Unpacks the lesser events of a period, newest first, as far as memory allows. */
  unpack(from: number, to: number): Promise<void>
  coverage(from: number, to: number): { loaded: number; needed: number }
  person(id: number): Promise<PersonRecord | null>
  /** Everyone who died here, by time of death. */
  names(): readonly DeadName[]
  /** Ids of the dead whose mother or father is `id`. */
  childrenOf(id: number): number[]
  dump(): Promise<{ events: HistoricalEvent[]; people: PersonRecord[] }>
}
export function createLocalArchive(): LocalArchive {
  let major: HistoricalEvent[] = []
  /** Births, deaths and other routine, and the events that mattered somewhere. The first are many, so each has its own spool and neither pushes the other out. */
  const kept = [0, 1].map(() => {
    const spool = createSpool<HistoricalEvent>(EVENTS_PER_PART, (e) => [e.tick])
    const opened = createBlockCache<HistoricalEvent>(OPEN_PARTS * (EVENTS_PER_PART + 1), (i) => spool.read(i))
    const partsFor = (from: number, to: number): number[] => spool.parts().flatMap(({ columns: [ticks] }, i) => (ticks![0]! <= to && ticks![ticks!.length - 1]! >= from ? [i] : []))
    return { spool, opened, partsFor }
  })
  const [routine, local] = [kept[0]!.spool, kept[1]!.spool]
  const dead = createSpool<PersonRecord>(PEOPLE_PER_PART, (p) => [p.id, p.mother, p.father])
  const names: DeadName[] = []
  return {
    add(events, people) {
      major = mergeEvents(major, events.filter((e) => e.importance >= MAJOR))
      local.push(events.filter((e) => e.importance > 0 && e.importance < MAJOR))
      routine.push(events.filter((e) => e.importance === 0))
      dead.push(people)
      for (const p of people) names.push(deadName(p))
    },
    refresh(recent) {
      const held = new Set(major.slice(-recent.length).map((e) => e.id)), later = new Map(recent.map((e) => [e.id, e]))
      major = mergeEvents(major, recent.filter((e) => held.has(e.id)))
      // The world's recent events are far fewer than the newest ones a spool leaves unpacked.
      local.amend((e) => later.get(e.id))
    },
    events: () => kept.reduce((list, { spool, opened }) => mergeEvents(list, opened.loaded().flatMap(([, part]) => part).concat(spool.tail())), major),
    async unpack(from, to) { await Promise.all(kept.flatMap(({ opened, partsFor }) => partsFor(from, to).slice(-OPEN_PARTS).map((i) => opened.get(i)))) },
    coverage(from, to) {
      const needed = kept.flatMap(({ opened, partsFor }) => partsFor(from, to).map((i) => opened.has(i)))
      return { loaded: needed.filter(Boolean).length, needed: needed.length }
    },
    async person(id) {
      const recent = dead.tail().find((p) => p.id === id)
      if (recent) return recent
      const part = dead.parts().findLastIndex(({ columns: [ids] }) => ids!.includes(id))
      return part < 0 ? null : ((await dead.read(part)).find((p) => p.id === id) ?? null)
    },
    names: () => names,
    childrenOf(id) {
      const out = dead.tail().filter((p) => p.mother === id || p.father === id).map((p) => p.id)
      for (const { columns: [ids, mothers, fathers] } of dead.parts()) {
        for (let i = 0; i < ids!.length; i++) if (mothers![i] === id || fathers![i] === id) out.push(ids![i]!)
      }
      return out
    },
    async dump() { return { events: mergeEvents(mergeEvents(major, await local.all()), await routine.all()), people: await dead.all() } },
  }
}
