import { beforeEach, describe, expect, it } from 'vitest'
import { TECH_INDEX, N_GOODS, SCHEMA_VERSION } from '../../src/sim/constants.ts'
import { EntityTable } from '../../src/sim/core/table.ts'
import { addConsequence, emitEvent, killPerson } from '../../src/sim/history/log.ts'
import { createContext, recount, stepTick } from '../../src/sim/engine.ts'
import { duplicateWorld, openBundle, packBundle } from '../../src/sim/persist/bundle.ts'
import { crc32 } from '../../src/sim/persist/checksum.ts'
import { decodeWorld, encodeWorld, SaveError } from '../../src/sim/persist/codec.ts'
import { gzip } from '../../src/sim/persist/compress.ts'
import { decodeContainer, encodeContainer } from '../../src/sim/persist/container.ts'
import { fitPeople, migrate } from '../../src/sim/persist/migrate.ts'
import { validateWorld } from '../../src/sim/persist/validate.ts'
import { gain, openBooks } from '../../src/sim/systems/economy/stock.ts'
import type { Civ, Disease, KnowledgeMap, War, World } from '../../src/sim/types.ts'
import { bareWorld } from '../helpers.ts'

const same = (a: Uint8Array, b: Uint8Array): boolean => Buffer.compare(a, b) === 0
const trip = (v: unknown): any => decodeContainer('TEST', encodeContainer('TEST', v), 'a test')
const emit = (w: World, title: string, causes: number[] = []): number =>
  emitEvent(w, { type: 'drought', importance: 4, title, description: `${title} near Orun.`, cause: 'rain far below normal', causes })
/** A civ with the first settlement as its capital and its first resident as leader. */
const addCiv = (w: World): Civ => {
  const s = w.settlements.get(1)!
  const c = w.civs.create((id): Civ => ({
    id, name: 'Orun', demonym: 'Orun', kind: 'chiefdom', color: 0xaa5533, foundedTick: 300, endedTick: -1, endCause: '', parentId: 0, overlordId: 0, capitalId: s.id, cultureId: 1, languageId: 1, religionId: 1, ideologyId: 0,
    government: { kind: 'chiefdom', sinceTick: 300, legitimacy: 0.6, corruption: 0.1, stability: 0.6, taxRate: 0.1, term: 0, nextContestTick: -1, succession: 'elder' },
    leaderId: w.people.id[20]!, leaders: [], laws: [], institutions: [], factions: [], treasury: 0, currency: null, population: 60, area: 1, known: s.known.slice(), mapId: s.mapId, militaryStrength: 0, soldiers: 0, warWeariness: 0,
    output: 0, growth: 0, crisis: 0, series: { tick: [], population: [], area: [], output: [], tech: [], stability: [] },
  }))
  s.civId = c.id
  w.planet.owner[s.cell] = c.id
  return c
}

let w: World
beforeEach(() => { w = bareWorld() })

describe('container', () => {
  it('uses the standard CRC-32, whatever the alignment', () => {
    const text = new TextEncoder().encode('x123456789')
    expect(crc32(text.subarray(1))).toBe(0xcbf43926)
    expect(crc32(text.slice(1))).toBe(0xcbf43926)
  })
  it('keeps values JSON cannot hold, shared objects, awkward keys and property order', () => {
    const shared = { n: 1 }
    const v = {
      z: NaN, a: Infinity, m: -Infinity, zero: -0, gone: undefined, list: [1, undefined, null], first: shared, again: { deep: [shared] }, $: 'dollar', 10: 'ten', text: 'Ōrun "ü" \ud800',
      bytes: Uint8Array.of(1, 2, 3), odd: new Float64Array([NaN, 0.1]).subarray(1), table: EntityTable.load({ nextId: 9, items: [{ id: 4, axes: Float32Array.of(0.5) }] }),
    }
    const r = trip(v)
    expect([r.z, r.a, r.m]).toEqual([NaN, Infinity, -Infinity])
    expect(Object.is(r.zero, -0)).toBe(true)
    expect('gone' in r).toBe(false)
    expect(r.list).toEqual([1, undefined, null])
    expect(r.again.deep[0]).toBe(r.first)
    expect([r.$, r[10], r.text]).toEqual(['dollar', 'ten', v.text])
    expect(r.bytes).toEqual(v.bytes)
    expect(r.odd).toEqual(Float64Array.of(0.1))
    expect(r.table.must(4).axes[0]).toBe(0.5)
    expect(r.table.nextId).toBe(9)
    expect(Object.keys(r)).toEqual(Object.keys(v).filter((k) => k !== 'gone'))
  })
  it('refuses anything that is not plain data and says where it is', () => {
    const put = (x: unknown): (() => unknown) => () => { (w.settlements.get(2) as unknown as Record<string, unknown>)['extra'] = { list: [0, x] }; return encodeWorld(w) }
    expect(put(new Map())).toThrow(new SaveError('Cannot save settlements.items[1].extra.list[1]: a Map is not plain data.'))
    expect(put(() => 1)).toThrow(/settlements\.items\[1\]\.extra\.list\[1\]: a function/)
    expect(put(new Set())).toThrow(SaveError)
    expect(put(new Date(0))).toThrow(/a Date/)
    expect(put(10n)).toThrow(/a bigint/)
  })
})

describe('world codec', () => {
  it('restores every part of a world and encodes it to the same bytes again', () => {
    emit(w, 'The dry year')
    w.queue.push(420, 'test:later', { settlement: 1 })
    w.climate.anomaly = NaN
    const bytes = encodeWorld(w)
    const r = decodeWorld(bytes)
    expect(same(encodeWorld(r), bytes)).toBe(true)
    expect(r.planet.grid).toBe(w.planet.grid)
    expect(r.people.dump()).toEqual(w.people.dump())
    expect(r.settlements.dump()).toEqual(w.settlements.dump())
    expect(r.planet.elevation).toEqual(w.planet.elevation)
    expect(r.queue.dump()).toEqual(w.queue.dump())
    expect(r.climate.anomaly).toBeNaN()
    r.planet.soil[0] = 0.123
    expect(w.planet.soil[0]).not.toBeCloseTo(0.123)
  })
  it('reads a file from any offset of a larger buffer', () => {
    const bytes = encodeWorld(w)
    const pool = Buffer.alloc(bytes.length + 11)
    pool.set(bytes, 3)
    expect(same(encodeWorld(decodeWorld(pool.subarray(3, 3 + bytes.length))), bytes)).toBe(true)
  })
  it('rejects damaged, truncated and foreign files', () => {
    const bytes = encodeWorld(w)
    for (const at of [4, 12, 17, 21, 30, 2000, bytes.length >> 1, bytes.length - 1]) {
      const bad = bytes.slice()
      bad[at]! ^= 1
      expect(() => decodeWorld(bad), `byte ${at}`).toThrow(SaveError)
    }
    const flipped = bytes.slice(); flipped[bytes.length >> 1]! ^= 64
    expect(() => decodeWorld(flipped)).toThrow(/checksum/)
    expect(() => decodeWorld(bytes.subarray(0, bytes.length - 100))).toThrow(/cut off/)
    expect(() => decodeWorld(bytes.subarray(0, 10))).toThrow(/cut off/)
    expect(() => decodeWorld(new TextEncoder().encode('{"not":"a world"}'))).toThrow(/not an AEON world/)
    expect(() => decodeWorld(encodeContainer('AEON', { meta: { schemaVersion: SCHEMA_VERSION }, tick: 4 }))).toThrow(/incomplete/)
  })
  it('refuses a newer schema and carries an older one forward step by step', () => {
    w.meta.schemaVersion = SCHEMA_VERSION + 1
    expect(() => decodeWorld(encodeWorld(w))).toThrow(new RegExp(`saved with schema ${SCHEMA_VERSION + 1}.*Update AEON`))
    w.meta.schemaVersion = 1
    const steps = [{ from: 2, note: '', apply: (x: World) => { x.climate.co2 *= 2 } }, { from: 1, note: '', apply: (x: World) => { x.climate.co2 = 300 } }]
    migrate(w, steps, 3)
    expect(w.climate.co2).toBe(600)
    expect(w.meta.schemaVersion).toBe(3)
    expect(() => migrate(w, steps, 4)).toThrow(/schema 3 to 4/)
  })
  it('fills what an older engine did not know', () => {
    const s = w.settlements.get(1)!
    s.price = s.price.slice(0, N_GOODS - 2)
    s.stock = s.stock.slice(0, N_GOODS - 2)
    delete (w.config.rates as Partial<World['config']['rates']>).ecology
    // Knowledge of ore was once shared by everyone with the place on their map.
    const ore = w.planet.deposits.all()[0]!, [near, far] = w.maps.all() as [KnowledgeMap, KnowledgeMap]
    delete near.ores; delete far.ores
    near.cells[ore.cell >>> 5]! |= 1 << (ore.cell & 31)
    const r = decodeWorld(encodeWorld(w))
    expect(r.config.rates.ecology).toBe(1)
    expect([r.maps.must(near.id).ores, r.maps.must(far.id).ores]).toEqual([[ore.id], []])
    expect([...r.settlements.get(1)!.price]).toEqual(new Array(N_GOODS).fill(1))
    expect(r.settlements.get(1)!.stock[0]).toBe(s.stock[0])
    const dump = w.people.dump()
    const skills = dump.columns['skills'] as Uint8Array
    dump.columns['skills'] = Uint8Array.from({ length: dump.count * 3 }, (_, i) => i % 251)
    expect([...(fitPeople(dump).columns['skills'] as Uint8Array).slice(skills.length / dump.count, skills.length / dump.count + 4)]).toEqual([3, 4, 5, 0])
    dump.columns['health'] = new Float32Array(3)
    expect(() => fitPeople(dump)).toThrow(/health/)
  })
  it('continues exactly like the world that was never saved', () => {
    const copy = decodeWorld(encodeWorld(w))
    for (let i = 0; i < 12; i++) stepTick(w)
    for (let i = 0; i < 5; i++) stepTick(copy)
    // A consequence added after loading must reach the unsaved event as well as the live feed.
    const late = decodeWorld(encodeWorld(copy))
    for (let i = 0; i < 7; i++) stepTick(late)
    expect(same(encodeWorld(late), encodeWorld(w))).toBe(true)
    const id = emit(late, 'The dry year')
    const again = decodeWorld(encodeWorld(late))
    addConsequence(again, id, 'Teven lost its harvest')
    expect(again.history.pending.at(-1)!.consequences).toEqual(['Teven lost its harvest'])
  })
})

describe('validateWorld', () => {
  it('accepts a consistent world, before and after a death', () => {
    addCiv(w)
    expect(validateWorld(w)).toEqual([])
    killPerson(createContext(w), 21, 'illness')
    w.people.sweep()
    recount(w)
    expect(validateWorld(w)).toEqual([])
  })
  it('names each inconsistency', () => {
    const c = addCiv(w), p = w.people, s = w.settlements.get(2)!
    const says = (pattern: RegExp, damage: (x: World) => void): void => {
      const x = decodeWorld(encodeWorld(w))
      damage(x)
      expect(validateWorld(x).join('\n')).toMatch(pattern)
    }
    const wed = Array.from({ length: p.count }, (_, r) => r).find((r) => p.spouse[r])!
    const child = Array.from({ length: p.count }, (_, r) => r).find((r) => p.mother[r])!
    says(/ledger expects 121 people/, (x) => { x.ledger.births++ })
    says(/deaths but 0 by cause/, (x) => { x.ledger.deaths++; x.ledger.births++ })
    says(/Two people share the id 1/, (x) => { x.people.id[1] = 1 })
    says(/not younger than their mother/, (x) => { x.people.bornTick[child] = -4000 })
    says(/their own parent/, (x) => { x.people.father[3] = x.people.id[3]! })
    says(/who is unmarried/, (x) => { x.people.spouse[wed] = 0 })
    says(/speaks language 77/, (x) => { x.people.language[0] = 77 })
    says(/settlement 9, which does not exist/, (x) => { x.people.settlement[0] = 9 })
    says(/lives in Tevan, which ended/, (x) => { x.settlements.get(2)!.endedTick = 399 })
    says(/recorded with 61 people but has 60/, (x) => { x.settlements.get(2)!.population = 61 })
    says(/planet shows nobody there/, (x) => { x.planet.settlementAt[s.cell] = 0 })
    says(/shows Tevan, which lies on cell/, (x) => { x.planet.settlementAt[5] = 2 })
    says(/impossible stock value -5 at index 3/, (x) => { x.settlements.get(1)!.stock[3] = -5 })
    says(/impossible price value NaN/, (x) => { x.settlements.get(1)!.price[2] = NaN })
    says(/3 cells belong to civ 8, which does not exist/, (x) => { x.planet.owner.fill(8, 0, 3) })
    says(/1 cells belong to Orun, which ended at tick 350/, (x) => { x.civs.get(c.id)!.endedTick = 350 })
    says(/led by person 5000, who is not alive/, (x) => { x.civs.get(c.id)!.leaderId = 5000 })
    says(/capital of Orun \(civ 1\), Tevan, belongs to nobody/, (x) => { x.civs.get(c.id)!.capitalId = 2 })
    says(/due at tick 10/, (x) => { x.queue.push(10, 'test:old') })
    says(/names event 1 as a cause/, (x) => { emit(x, 'A'); x.history.pending[0]!.causes.push(1) })
    says(/practising bow, but 0 do/, (x) => { for (const t of [0, 1, 2, 5]) x.tech.holders[t] = 2; x.tech.holders[TECH_INDEX.bow] = 4 })
    says(/open to Tevan, which ended|joins settlements 1 and 7/, (x) => { x.tradeRoutes.create((id) => ({ id, from: 1, to: 7, path: [], volume: 0, goods: [], openedTick: 390, closedTick: -1, bySea: false, blockedBy: 0 })) })
    says(/lists civ 9, which does not exist/, (x) => { x.wars.create((id): War => ({ id, name: 'Reed War', goal: 'raid', kind: 'raid', attackers: [1], defenders: [9], startTick: 390, endTick: -1, score: 0, casualties: { attackers: 0, defenders: 0, civilians: 0 }, battles: [], outcome: '', causeEventId: 0, eventId: 0, guerrilla: 0 })) })
    says(/1 of its 2 soldiers who are not alive/, (x) => { x.people.army[20] = 1; x.armies.create((id) => ({ id, civId: 1, warId: 0, name: 'First Spears', commanderId: 21, soldiers: [21, 5000], cell: 3, targetCell: 3, path: [], homeId: 1, supplies: 1, morale: 1, training: 0, state: 'mustering' })) })
    expect(validateWorld(w)).toEqual([])
  })
  it('compares records with what they are about: goods, land, patients and events', () => {
    addCiv(w)
    openBooks(w)
    gain(w, w.settlements.get(1)!, 0, 50)
    const sick = w.diseases.create((id): Disease => ({ id, name: 'Reed fever', parentId: 0, emergedTick: 390, extinctTick: -1, reservoirSpecies: 0, transmission: 'water', contagion: 1, lethality: 0.1, duration: 2, immunity: 8, symptoms: 'fever', cases: 3, totalCases: 3, totalDeaths: 0, eventId: 0 }))
    for (const r of [1, 2, 3]) w.people.infection[r] = sick.id
    emit(w, 'The dry year')
    expect(validateWorld(w)).toEqual([])
    const says = (pattern: RegExp, damage: (x: World) => void): void => {
      const x = decodeWorld(encodeWorld(w))
      damage(x)
      expect(validateWorld(x)).toEqual([expect.stringMatching(pattern)])
    }
    says(/hold 297 units of food, but everything made, used and lost so far adds up to 290/, (x) => { x.settlements.get(2)!.stock[0]! += 7 })
    says(/\(settlement 1\) belongs to civ 1 but lies on land of nobody/, (x) => { x.planet.owner.fill(0) })
    says(/Reed fever \(disease 1\) is recorded with 3 cases, but 4 living people carry it/, (x) => { x.people.infection[7] = 1 })
    says(/recorded with 30 cases, but 3 living/, (x) => { x.diseases.must(1).cases = 30 })
    says(/Event 1, "The dry year", names person 5000, settlement 9, civ 4, which does not exist/, (x) => { Object.assign(x.history.pending[0]!, { people: [1, 5000], settlements: [1, 9], civs: [4] }) })
    // Land that is about to be dealt out anew, and a patient who died after the count, are no faults.
    w.planet.owner.fill(0)
    w.planet.ownerStale = true
    w.people.infection[3] = 0
    expect(validateWorld(w)).toEqual([])
  })
  it('summarises a widespread fault instead of drowning the rest', () => {
    w.people.culture.fill(50)
    w.people.needs.fill(0)
    w.people.stress.fill(NaN)
    w.settlements.get(1)!.stock[0] = NaN
    const problems = validateWorld(w)
    expect(problems.length).toBeLessThanOrEqual(100)
    expect(problems).toContain('112 more problems with person references.')
    expect(problems.some((x) => x.includes('impossible stock value'))).toBe(true)
  })
})

describe('bundles and copies', () => {
  it('carries a world with its history and checks it on opening', async () => {
    const first = emit(w, 'The dry year')
    const saved = structuredClone(w.history.pending)
    addConsequence(w, first, 'Hunger in Orun')
    emit(w, 'The second dry year', [first])
    killPerson(createContext(w), 4, 'starvation', { causes: [first] })
    w.people.sweep()
    recount(w)
    const b = await openBundle(await packBundle({ world: w, events: saved, exportedAt: '2026-01-01T00:00:00Z' }))
    expect(same(encodeWorld(b.world), encodeWorld(w))).toBe(true)
    expect(b.events.map((e) => e.id)).toEqual([1, 2, 3])
    expect(b.events[0]!.consequences).toEqual(['Hunger in Orun'])
    expect(b.people[0]!.cause).toBe('starvation')
    expect(b.info).toMatchObject({ worldId: 'test', tick: 400, population: 119, schemaVersion: SCHEMA_VERSION, exportedAt: '2026-01-01T00:00:00Z' })
    expect(b.problems).toEqual([])
    const bare = await openBundle(await gzip(encodeWorld(w)))
    expect(bare.world.meta.id).toBe('test')
    expect(bare.events.length).toBe(3)
  })
  it('rejects damaged bundles and impossible history', async () => {
    emit(w, 'The dry year')
    const future = { ...w.history.pending[0]!, id: 40 }
    await expect(openBundle(await packBundle({ world: w, events: [future] }))).rejects.toThrow(/event 40 was never issued/)
    const file = await packBundle({ world: w })
    await expect(openBundle(file.subarray(0, file.length >> 1))).rejects.toThrow(SaveError)
    await expect(openBundle(Uint8Array.of(1, 2, 3, 4))).rejects.toThrow(/not an AEON world or bundle/)
  })
  it('duplicates a world into an independent one that remembers its parent', () => {
    const d = duplicateWorld(w, 'copy', 'Second Orun')
    expect(d.meta).toMatchObject({ id: 'copy', name: 'Second Orun', parentWorldId: 'test', seed: w.meta.seed })
    d.people.health[0] = 0.1
    d.settlements.get(1)!.stock[0] = 1
    expect(w.people.health[0]).toBeCloseTo(0.9)
    expect(w.settlements.get(1)!.stock[0]).toBe(120)
    expect(() => duplicateWorld(w, 'test', 'x')).toThrow(SaveError)
  })
})
