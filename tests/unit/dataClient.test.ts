import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { HistoricalEvent, PersonRecord } from '../../src/sim/types.ts'
import { EVENT_BLOCK } from '../../src/sim/persist/layout.ts'
import type { WorldManifest } from '../../src/sim/persist/layout.ts'
import { blockOf, blocksForTicks, createBlockCache, createLru, inTicks, mergeEvents, survivingBlocks } from '../../src/web/state/blocks.ts'
import { formatHash, parseHash } from '../../src/web/state/link.ts'
import type { Link } from '../../src/web/state/link.ts'
import { createLocalArchive, createSpool } from '../../src/web/state/localArchive.ts'
import { BROKEN, unpackFile } from '../../src/web/state/net.ts'
import { gzip } from '../../src/sim/persist/compress.ts'
import { createPacer } from '../../src/web/worker/pacer.ts'

const event = (id: number, tick: number, importance: HistoricalEvent['importance'] = 1, title = `e${id}`): HistoricalEvent =>
  ({ id, tick, type: 'era', importance, title, description: '', cell: -1, people: [], settlements: [], civs: [], cause: 'test', causes: [], consequences: [], data: {} })
const person = (id: number, mother: number, father: number): PersonRecord => ({
  id, given: `P${id}`, family: '', sex: 0, born: id, died: id + 100, cause: 'old_age', mother, father, spouse: 0, children: 0, birthSettlement: 1, settlement: 1, civ: 0, culture: 1, language: 1, religion: 1,
  occupation: 0, fame: 0, flags: 0, traits: [], personality: [], skills: [], memories: [], deathEvent: id,
})
const manifest = (o: { tick: number; nextId: number; oldestFullBlock?: number; worldId?: string }): WorldManifest => ({
  schema: 1, worldId: o.worldId ?? 'w', name: '', seed: '', engineVersion: '', schemaVersion: 1, sequence: 1, tick: o.tick, population: 0, current: { file: '', bytes: 0, sha256: '' }, previous: null, snapshots: [],
  events: { nextId: o.nextId, blocks: [], oldestFullBlock: o.oldestFullBlock ?? 0 }, people: { blocks: [] }, lastSuccessAt: '', clockAt: '', yearsPerCycle: 25, nextRunExpectedAt: '', storage: { bytes: 0, budgetBytes: 0, level: 'ok', notes: [] },
})

describe('shared links', () => {
  it('reads every part and writes it back unchanged', () => {
    const link: Link = { world: 'terra-1', selection: { kind: 'person', id: 123 }, view: 'map', cell: 4021, tick: 1200 }
    expect(formatHash(link)).toBe('#w=terra-1&s=person:123&v=map&c=4021&t=1200')
    expect(parseHash(formatHash(link))).toEqual(link)
  })
  it('accepts escaped colons and the first cell', () => {
    expect(parseHash('#s=civ%3A7')).toEqual({ selection: { kind: 'civ', id: 7 } })
    expect(parseHash('#s=cell:0&c=0')).toEqual({ selection: { kind: 'cell', id: 0 }, cell: 0 })
  })
  it('drops malformed parts and keeps the good ones', () => {
    for (const bad of ['', '#', '#main', '#w=../secret', '#w=a/b', '#w=a..b', '#w=.x', '#s=person', '#s=person:0', '#s=person:-4', '#s=person:1e3', '#s=person:1:2', '#s=ghost:4', '#v=admin', '#c=x', '#c=-1']) expect(parseHash(bad), bad).toEqual({})
    expect(parseHash('#w=ok&s=ghost:4&v=history')).toEqual({ world: 'ok', view: 'history' })
  })
  it('leaves the default view and empty links out', () => {
    expect(formatHash({ view: 'observe' })).toBe('')
    expect(formatHash({ world: 'a', view: 'observe' })).toBe('#w=a')
  })
})

describe('LRU', () => {
  it('drops what was not used for the longest time', () => {
    const lru = createLru<string, number>(2)
    lru.set('a', 1); lru.set('b', 2)
    expect(lru.get('a')).toBe(1)
    lru.set('c', 3)
    expect([lru.has('a'), lru.has('b'), lru.has('c')]).toEqual([true, false, true])
  })
  it('counts weight, survives replacement and always keeps the newest', () => {
    const lru = createLru<number, number[]>(5, (v) => v.length)
    lru.set(1, [1, 1]); lru.set(2, [1, 1]); lru.set(1, [1, 1, 1])
    expect(lru.size).toBe(2)
    lru.set(3, [1])
    expect(lru.entries().map(([k]) => k)).toEqual([1, 3])
    lru.set(4, new Array(9).fill(1))
    expect(lru.entries().map(([k]) => k)).toEqual([4])
  })
})
describe('block cache', () => {
  it('joins simultaneous requests and forgets failures', async () => {
    let calls = 0
    const cache = createBlockCache<number>(100, async (b) => { calls++; if (b === 9 && calls < 3) throw new Error('offline'); return [b] })
    expect(await Promise.all([cache.get(1), cache.get(1)])).toEqual([[1], [1]])
    expect(calls).toBe(1)
    await expect(cache.get(9)).rejects.toThrow('offline')
    expect(await cache.get(9)).toEqual([9])
    expect(cache.loaded().map(([b]) => b)).toEqual([1, 9])
  })
  it('discards answers that arrive after a reset', async () => {
    let answer = (_: number[]): void => {}
    const cache = createBlockCache<number>(100, () => new Promise((r) => { answer = r }))
    const old = cache.get(1)
    cache.reset()
    answer([1])
    expect(await old).toEqual([1])
    expect(cache.has(1)).toBe(false)
  })
})

describe('events and blocks', () => {
  it('places ids in blocks', () => {
    expect([1, EVENT_BLOCK - 1, EVENT_BLOCK, EVENT_BLOCK * 3 + 1].map((id) => blockOf(id, EVENT_BLOCK))).toEqual([0, 0, 1, 3])
  })
  it('merges sorted lists, later versions winning', () => {
    const merged = mergeEvents([event(1, 1), event(3, 1), event(5, 2)], [event(2, 1), event(3, 1, 1, 'new'), event(9, 4)])
    expect(merged.map((e) => e.id)).toEqual([1, 2, 3, 5, 9])
    expect(merged[2]!.title).toBe('new')
    expect(mergeEvents([event(1, 1)], [event(2, 1)]).length).toBe(2)
    expect(mergeEvents([], [])).toEqual([])
  })
  it('cuts tick ranges inclusively', () => {
    const list = [event(1, 0), event(2, 4), event(3, 4), event(4, 8)]
    expect(inTicks(list, 4, 4).map((e) => e.id)).toEqual([2, 3])
    expect(inTicks(list, 5, 7)).toEqual([])
    expect(inTicks(list, -5, 99).length).toBe(4)
  })
  it('narrows a period to the blocks that can hold it', () => {
    const blocks = [0, 1, 2, 3, 4, 5]
    const known = [event(10, 5), event(EVENT_BLOCK + 3, 40), event(EVENT_BLOCK * 3 + 3, 90), event(EVENT_BLOCK * 4 + 3, 140)]
    const end = EVENT_BLOCK * 6
    expect(blocksForTicks(blocks, known, 50, 80, end)).toEqual([1, 2, 3])
    // An event at the edge itself does not prove that earlier ones of the same tick are in its block.
    expect(blocksForTicks(blocks, known, 90, 90, end)).toEqual([1, 2, 3, 4])
    expect(blocksForTicks(blocks, known, 150, 200, end)).toEqual([4, 5])
    expect(blocksForTicks(blocks, [], 0, 10, end)).toEqual(blocks)
    expect(blocksForTicks(blocks, known, 0, 1000, EVENT_BLOCK * 2)).toEqual([0, 1])
    expect(blocksForTicks([0, 2, 5], known, 50, 80, end)).toEqual([2])
  })
  it('keeps only blocks that a newer manifest cannot have changed', () => {
    const old = manifest({ tick: 100, nextId: EVENT_BLOCK * 5 + 10, oldestFullBlock: 1 })
    const next = manifest({ tick: 200, nextId: EVENT_BLOCK * 7, oldestFullBlock: 3 })
    const settled = EVENT_BLOCK * 4 + 100
    expect([0, 1, 2, 3, 4, 5].filter(survivingBlocks(old, next, false, settled))).toEqual([0, 3])
    expect([0, 3].filter(survivingBlocks(old, next, true, settled))).toEqual([])
    expect([0, 3].filter(survivingBlocks(old, manifest({ tick: 90, nextId: EVENT_BLOCK * 9 }), false, settled))).toEqual([])
    expect([0, 3].filter(survivingBlocks(old, manifest({ tick: 200, nextId: EVENT_BLOCK * 9, worldId: 'x' }), false, settled))).toEqual([])
  })
})

describe('local archive', () => {
  it('spools old items and reads everything back in order', async () => {
    const spool = createSpool<{ n: number }>(4, (x) => [x.n])
    for (let n = 0; n < 19; n += 3) spool.push([{ n }, { n: n + 1 }, { n: n + 2 }])
    expect(spool.count).toBe(21)
    expect(spool.tail().length).toBeLessThan(8)
    expect((await spool.all()).map((x) => x.n)).toEqual(Array.from({ length: 21 }, (_, i) => i))
    expect([...spool.parts()[1]!.columns[0]!]).toEqual([4, 5, 6, 7])
    await new Promise((r) => setTimeout(r, 50))
    expect(await spool.read(1)).toEqual([{ n: 4 }, { n: 5 }, { n: 6 }, { n: 7 }])
  })
  it('keeps notable events at hand, unpacks routine ones on demand and finds families', async () => {
    const archive = createLocalArchive()
    for (let k = 0; k < 10; k++) archive.add(Array.from({ length: 1000 }, (_, i) => event(k * 1000 + i + 1, k * 10, i === 0 ? 2 : 0)), Array.from({ length: 500 }, (_, i) => person(k * 500 + i + 1, i === 3 ? 7 : 0, i === 4 ? 7 : 0)))
    expect(archive.events().filter((e) => e.importance > 0).length).toBe(10)
    const before = archive.coverage(0, 5)
    expect(before.loaded).toBeLessThan(before.needed)
    await archive.unpack(0, 5)
    expect(archive.coverage(0, 5)).toEqual({ loaded: before.needed, needed: before.needed })
    expect(inTicks(archive.events(), 0, 5).length).toBe(1000)
    expect((await archive.person(12))?.given).toBe('P12')
    expect((await archive.person(4990))?.given).toBe('P4990')
    expect(await archive.person(9999)).toBeNull()
    expect(archive.childrenOf(7).length).toBe(20)
    const all = await archive.dump()
    expect([all.events.length, all.people.length]).toEqual([10000, 5000])
    archive.refresh([event(1, 0, 2, 'renamed')])
    expect(archive.events()[0]!.title).toBe('renamed')
  })
  it('packs old local events away but keeps every major one, over ten thousand years', async () => {
    const archive = createLocalArchive()
    let id = 0
    for (let year = 0; year < 10_000; year += 50) {
      archive.add(Array.from({ length: 400 }, (_, i) => { id++; return event(id, year * 4 + Math.floor(i / 2), i === 0 ? 4 : i === 1 ? 3 : i % 3 === 0 ? 2 : 1) }), [])
      archive.refresh([event(id, year * 4 + 199, 1, `later ${id}`)])
    }
    const held = archive.events()
    expect(held.length).toBeLessThan(400 + 4096)
    expect(held.filter((e) => e.importance >= 3).length).toBe(400)
    expect(held.at(-1)!.title).toBe(`later ${id}`)
    expect(held.every((e, i) => i === 0 || e.id > held[i - 1]!.id)).toBe(true)
    const old = archive.coverage(0, 800)
    expect(old.loaded).toBeLessThan(old.needed)
    await archive.unpack(0, 800)
    expect(inTicks(archive.events(), 0, 799).length).toBe(1600)
    expect((await archive.dump()).events.length).toBe(id)
  })
})

describe('opening files', () => {
  it('unpacks gzip, passes plain bytes and refuses what grows too large or is damaged', async () => {
    const plain = new Uint8Array(200_000).fill(7)
    const packed = (await gzip(plain)) as Uint8Array<ArrayBuffer>
    expect((await unpackFile(new Blob([packed]), 300_000)).length).toBe(200_000)
    expect((await unpackFile(new Blob([plain]), 300_000)).length).toBe(200_000)
    await expect(unpackFile(new Blob([packed]), 100_000)).rejects.toThrow('more than a world can hold')
    await expect(unpackFile(new Blob([packed.slice(0, 60)]), 300_000)).rejects.toThrow('damaged')
  })
  it('refuses broken worlds by the same standard as the runner', () => {
    expect(readFileSync('src/runner/simulate.ts', 'utf8')).toContain(`const CRITICAL = ${String(BROKEN)}`)
    expect(BROKEN.test('The population ledger is off by 2')).toBe(true)
    expect(BROKEN.test('3 settlements are recorded as practising shelter, but 4 do.')).toBe(false)
  })
})

describe('pacer', () => {
  it('owes ticks in step with real time and measures the speed reached', () => {
    const p = createPacer()
    p.start(5, 0) // 20 ticks a second
    let ticks = 0
    for (let t = 50; t <= 3000; t += 50) { const n = p.due(t); p.ran(n, t); ticks += n }
    expect(ticks).toBe(60)
    expect(p.measured(3000)).toBeCloseTo(5, 5)
  })
  it('does not chase a debt it cannot repay', () => {
    const p = createPacer()
    p.start(100, 0)
    expect(p.due(10_000)).toBe(200) // half a second's worth
    p.ran(8, 10_040)
    expect(p.measured(10_040)).toBeLessThan(1)
  })
  it('handles speeds below one tick a second', () => {
    const p = createPacer()
    p.start(0.1, 0) // a tick every 2.5 seconds
    expect(p.due(2000)).toBe(0)
    expect(p.delay()).toBeCloseTo(500, 6)
    expect(p.due(2500)).toBe(1)
    p.ran(1, 2500)
    expect(p.due(5000)).toBe(1)
    p.ran(1, 5000)
    expect(p.measured(5000)).toBeCloseTo(0.1, 6)
  })
})
