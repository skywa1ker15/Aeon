import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { bareWorld } from '../helpers.ts'
import { openBundle } from '../../src/sim/persist/bundle.ts'
import { decodeWorld, encodeWorld } from '../../src/sim/persist/codec.ts'
import { gzip, gzipJson } from '../../src/sim/persist/compress.ts'
import { EVENT_BLOCK } from '../../src/sim/persist/layout.ts'
import type { SnapshotInfo, WorldManifest } from '../../src/sim/persist/layout.ts'
import { packPeople } from '../../src/sim/persist/people-block.ts'
import { createWorld, DEFAULT_CONFIG } from '../../src/sim/world.ts'
import type { HistoricalEvent, PersonRecord, World } from '../../src/sim/types.ts'
import { recipeOf } from '../../src/web/panels/god/recipe.ts'
import { createAutosaver } from '../../src/web/state/autosave.ts'
import * as data from '../../src/web/state/data.ts'
import type { SaveRecord } from '../../src/web/state/idb.ts'
import { actions, getState, setState } from '../../src/web/state/store.ts'
import { getQuestion, keep, leave, opened, privateWorld, unsaved } from '../../src/web/state/unsaved.ts'
import { applyLocal, createSandboxWorld, startSandbox } from '../../src/web/worker/client.ts'
import type { FromWorker, ToWorker } from '../../src/web/worker/protocol.ts'

// ───────── a browser without a screen: files, storage and a worker that only carries out commands
const { shelf } = vi.hoisted(() => ({ shelf: new Map<string, { info: SaveRecord; data: Uint8Array }>() }))
vi.mock('../../src/web/state/idb.ts', () => ({
  listRecords: async () => [...shelf.values()].map((x) => x.info).sort((a, b) => (a.savedAt < b.savedAt ? 1 : -1)),
  writeSave: async (info: SaveRecord, bytes: Uint8Array) => { shelf.set(info.key, { info, data: bytes }) },
  readSave: async (key: string) => { const x = shelf.get(key); if (!x) throw new Error('This save no longer exists'); return x },
  removeSave: async (key: string) => { shelf.delete(key) },
}))
class CommandWorker {
  onmessage: ((e: { data: FromWorker }) => void) | null = null
  private world: World | null = null
  terminate(): void { this.onmessage = null }
  postMessage(m: ToWorker): void {
    const answer = (r: FromWorker): void => queueMicrotask(() => this.onmessage?.({ data: r }))
    const show = (): void => answer({ type: 'state', bytes: encodeWorld(this.world!), events: [], dead: [], speed: 0 })
    if (m.type === 'load') this.world = decodeWorld(m.bytes)
    if (m.type === 'create') { this.world = bareWorld({ level: 3, size: 5, seed: m.options.seed }); this.world.meta.id = m.options.id; show() }
    if (m.type === 'apply') { this.world!.interventions.push({ id: 1, tick: this.world!.tick, command: m.command, by: 'me', result: 'Done', ok: true, eventId: 0 }); show() }
    if (m.type === 'run') { this.world!.tick += m.ticks; show() }
    if ('id' in m) answer({ type: 'done', id: m.id, result: null })
  }
}
const site = new Map<string, Uint8Array>()
const json = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value))
const sha = async (b: Uint8Array): Promise<string> => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b as Uint8Array<ArrayBuffer>))].map((x) => x.toString(16).padStart(2, '0')).join('')

const LAST = EVENT_BLOCK * 5 + 100
/** Ten people live, with the numbers 1 to 10. Those who died have the ones after. */
const FIRST_DEAD = 11, DEAD = 9000
const DEAD_IDS = Array.from({ length: DEAD }, (_, i) => FIRST_DEAD + i)
const event = (id: number, title = `e${id}`): HistoricalEvent =>
  ({ id, tick: Math.floor(id / 30), type: 'era', importance: id % 50 === 0 ? 3 : 0, title, description: '', cell: -1, people: [], settlements: [], civs: [], cause: 'test', causes: [], consequences: [], data: {} })
const person = (id: number, deathEvent = id, given = `P${id}`): PersonRecord => ({
  id, given, family: '', sex: 0, born: 0, died: Math.floor(deathEvent / 30), cause: 'old_age', mother: 0, father: 0, spouse: 0, children: 0, birthSettlement: 1, settlement: 1, civ: 0, culture: 1, language: 1, religion: 1,
  occupation: 0, fame: 0, flags: 0, traits: [], personality: [], skills: [], memories: [], deathEvent,
})
const range = (from: number, to: number): number[] => Array.from({ length: to - from }, (_, i) => from + i)
/** The world as it was when `nextEventId` was the next number to give out. */
function worldAt(nextEventId: number): World {
  const w = bareWorld({ level: 3, size: 5 })
  Object.assign(w.meta, { id: 'terra', name: 'Terra' })
  w.tick = Math.floor(nextEventId / 30)
  w.history.nextEventId = nextEventId
  w.people.nextId += DEAD
  return w
}
const put = async (path: string, bytes: Uint8Array): Promise<{ file: string; bytes: number; sha256: string }> => {
  site.set(`worlds/terra/${path}`, bytes)
  return { file: path, bytes: bytes.length, sha256: await sha(bytes) }
}
const snapshotOf = async (nextEventId: number, more: Partial<SnapshotInfo> = {}): Promise<SnapshotInfo> => {
  const w = worldAt(nextEventId)
  return { ...(await put(`snapshots/${more.label ?? nextEventId}.aeon.gz`, await gzip(encodeWorld(w)))), tick: w.tick, kind: 'auto', label: '', population: 10, civs: 0, savedAt: `2026-01-${10 + Math.floor(w.tick / 100)}`, ...more }
}
let manifest: WorldManifest
async function publish(): Promise<void> {
  const events = Map.groupBy(range(1, LAST).map((id) => event(id)), (e) => Math.floor(e.id / EVENT_BLOCK))
  for (const [b, list] of events) await put(`events/${b}.json.gz`, await gzipJson(list))
  const dead = Map.groupBy(DEAD_IDS.map((id) => person(id)), (p) => Math.floor(p.id / 4096))
  for (const [b, list] of dead) await put(`people/${b}.json.gz`, await gzipJson(b === 0 ? packPeople(list) : list))
  await put('highlights.json.gz', await gzipJson(range(1, LAST).filter((id) => id % 50 === 0).map((id) => event(id))))
  await put('runs.json', json([]))
  // The world went back once, to event 5,001: what the other timeline saw from there on is in an archive.
  const past = { folder: 'archive/a', fromEventId: 5001 }
  await put('archive/a/events.json.gz', await gzipJson(range(4990, 7000).map((id) => event(id, `other ${id}`))))
  await put('archive/a/people.json.gz', await gzipJson([...range(5001, 5200).map((id) => person(id, id, `Other${id}`)), person(5300, 6900, 'Later')]))
  const w = worldAt(LAST)
  manifest = {
    schema: 1, worldId: 'terra', name: 'Terra', seed: 'test', engineVersion: '', schemaVersion: 1, sequence: 7, tick: w.tick, population: 10, current: await put('current.aeon.gz', await gzip(encodeWorld(w))),
    previous: { file: 'previous.aeon.gz', bytes: 1, sha256: '', tick: w.tick - 10 }, snapshots: [await snapshotOf(3000), await snapshotOf(8000), await snapshotOf(6500, { label: 'Left behind', kind: 'backup', past })],
    events: { nextId: LAST, blocks: [0, 1, 2, 3, 4, 5], oldestFullBlock: 0 }, people: { blocks: [0, 1, 2] }, lastSuccessAt: '', clockAt: '', yearsPerCycle: 25, nextRunExpectedAt: '', storage: { bytes: 0, budgetBytes: 1, level: 'ok', notes: [] },
  }
  site.set('worlds/terra/manifest.json', json(manifest))
  site.set('index.json', json({ schema: 1, active: 'terra', worlds: [{ id: 'terra', name: 'Terra', seed: 'test', tick: w.tick, population: 10, updatedAt: '', archived: false }] }))
}
const until = async (test: () => boolean): Promise<void> => { for (let i = 0; i < 400 && !test(); i++) await new Promise((r) => setTimeout(r, 5)); expect(test()).toBe(true) }
const answer = async (go: boolean): Promise<string> => { await until(() => getQuestion() !== null); const q = getQuestion()!; q.answer(go); return q.what }
const act = (): Promise<unknown> => applyLocal({ kind: 'rain', params: {} })

let published: [string, Uint8Array][] = []
beforeAll(async () => { await publish(); published = [...site] })
beforeEach(() => {
  vi.stubGlobal('Worker', CommandWorker)
  vi.stubGlobal('document', { baseURI: 'http://aeon.test/', hidden: false, addEventListener: () => {} })
  vi.stubGlobal('location', { hash: '', pathname: '/', search: '' })
  vi.stubGlobal('history', { state: null, replaceState: () => {} })
  vi.stubGlobal('addEventListener', () => {})
  vi.stubGlobal('fetch', async (url: URL) => { const b = site.get(decodeURI(url.pathname).replace('/data/', '')); return b ? new Response(b as Uint8Array<ArrayBuffer>) : new Response('', { status: 404 }) })
  shelf.clear()
  site.clear()
  for (const [path, bytes] of published) site.set(path, bytes)
})
afterEach(() => {
  if (unsaved()) keep(getState().world!)
  vi.useRealTimers()
})

describe('the question before a private world is closed', () => {
  const open = (tick: number): World => { const w = bareWorld({ level: 3, size: 5 }); w.tick = tick; return w }
  it('notices commands given while time stands still, and what was saved', async () => {
    const w = open(8)
    opened(w)
    actions.setWorld(w, 'sandbox')
    expect(unsaved()).toBe(false)
    expect(await leave('Leaving')).toBe(0)
    w.interventions.push({ id: 1, tick: 8, command: { kind: 'rain', params: {} }, by: 'me', result: '', ok: true, eventId: 0 })
    expect(unsaved()).toBe(true)
    keep(w)
    expect(unsaved()).toBe(false)
    w.history.nextEventId++
    expect(unsaved()).toBe(true)
    actions.setWorld(w, 'live')
    expect(unsaved()).toBe(false)
  })
  it('keeps the world on "no", and asks again about another one begun in the meantime', async () => {
    const w = open(8)
    opened(w)
    w.tick++
    actions.setWorld(w, 'sandbox')
    const no = leave('Leaving')
    expect(await answer(false)).toBe('Leaving')
    expect(await no).toBeNull()
    const yes = leave('Leaving')
    await answer(true)
    const pass = await yes
    expect(pass).toBe(privateWorld().session)
    expect(await leave('Leaving', pass!)).toBe(pass)
    opened(w)
    w.tick++
    const second = leave('Leaving', pass!)
    await answer(false)
    expect(await second).toBeNull()
    // A pass from a moment when nothing was at risk covers nothing.
    const third = leave('Leaving', 0)
    await answer(false)
    expect(await third).toBeNull()
  })
  it('stands before every way out: live, a snapshot, another world, a save, a file, a new world', async () => {
    await data.loadLive()
    await startSandbox()
    expect(await data.returnToLive()).toBe(true) // nothing has happened in the copy
    await startSandbox()
    await act()
    const mine = getState().world
    await data.saveLocal('Kept')
    await act()
    const file = new File([await (await data.exportBundle(() => {})).blob.arrayBuffer()], 'w.aeon.gz')
    const [save] = await data.listSaves()
    for (const go of [data.returnToLive, () => data.openSnapshot(manifest.snapshots[0]!), () => data.loadLive('terra'), () => data.loadSave(save!.key), () => data.importBundle(file), () => createSandboxWorld({ name: 'n', seed: 's' })]) {
      const done = go()
      await answer(false)
      expect(await done).toBe(false)
      expect([getState().mode, getState().status, getState().world?.interventions.length]).toEqual(['sandbox', 'ready', 2])
    }
    expect(mine).not.toBeNull()
    const done = data.returnToLive()
    await answer(true)
    expect(await done).toBe(true)
    expect([getState().mode, getState().world!.interventions.length]).toEqual(['live', 0])
  })
  it('is asked again when the private world was begun while a snapshot was loading', async () => {
    await data.loadLive()
    const real = globalThis.fetch
    let arrive = (): void => {}
    vi.stubGlobal('fetch', async (url: URL) => { if (url.pathname.includes('snapshots')) await new Promise<void>((r) => { arrive = r }); return real(url) })
    const going = data.openSnapshot(manifest.snapshots[1]!)
    await startSandbox()
    await act()
    arrive()
    expect(await answer(false)).toContain('Opening the snapshot of year 66')
    expect(await going).toBe(false)
    expect([getState().mode, getState().status]).toEqual(['sandbox', 'ready'])
  })
})

describe('an automatic save', () => {
  it('is offered after the page was closed, and counts as unsaved once opened', async () => {
    await data.loadLive()
    await startSandbox()
    await act()
    await until(() => shelf.size === 1)
    const [auto] = await data.abandoned()
    expect([auto!.auto, auto!.origin]).toEqual([true, { worldId: 'terra', endId: LAST }])
    const record = shelf.get(auto!.key)!
    const back = data.returnToLive()
    await answer(true)
    await back
    await until(() => shelf.size === 0)
    shelf.set(auto!.key, record) // as if the page had been closed instead
    expect(await data.loadSave(auto!.key)).toBe(true)
    expect([getState().mode, getState().world!.interventions.length, unsaved()]).toEqual(['sandbox', 1, true])
    await data.saveLocal('Named')
    expect([...shelf.values()].map((x) => [x.info.name, x.info.auto ?? false])).toEqual([['Named', false]])
    expect(unsaved()).toBe(false)
  })
})

describe('world files', () => {
  it('hold every event and everyone who died, although the page had read only the newest part', async () => {
    await data.loadLive()
    expect(getState().events.length).toBeLessThan(LAST / 2)
    const steps: string[] = []
    const f = await data.exportBundle((s) => steps.push(s))
    expect([f.events, f.people, f.failed, f.omitted]).toEqual([LAST - 1, DEAD, [], []])
    expect(steps.some((s) => s.startsWith('Reading events, file'))).toBe(true)
    const b = await openBundle(new Uint8Array(await f.blob.arrayBuffer()))
    expect(b.events.map((e) => e.id)).toEqual(range(1, LAST))
    expect(b.people.map((p) => p.given)).toEqual(DEAD_IDS.map((id) => `P${id}`))
    expect(await data.importBundle(new File([f.blob], 'terra.aeon.gz'))).toBe(true)
    expect((await data.findPerson(17))?.given).toBe('P17')
    expect((await data.loadEvents(0, 10)).length).toBe(329)
  })
  it('name what could not be read, and are whole once it can be', async () => {
    const block = site.get('worlds/terra/events/1.json.gz')!
    site.delete('worlds/terra/events/1.json.gz')
    await data.loadLive()
    const f = await data.exportBundle(() => {})
    expect(f.failed).toEqual(['events 2,048 to 4,095: /data/worlds/terra/events/1.json.gz does not exist'])
    expect(f.lost).toEqual([])
    expect(f.events).toBe(LAST - 1 - EVENT_BLOCK + 41) // the most important ones are known from the highlights
    site.set('worlds/terra/events/1.json.gz', block)
    expect((await data.exportBundle(() => {})).failed).toEqual([])
    // What the runner itself has lost is said too, though nobody can load it.
    site.set('worlds/terra/manifest.json', json({ ...manifest, events: { ...manifest.events, blocks: [0, 2, 3, 4, 5] }, lost: [{ kind: 'events', from: 2048, to: 4095, foundAt: '', reason: 'the file was missing' }] }))
    await data.loadLive()
    expect(await data.exportBundle(() => {})).toMatchObject({ failed: [], lost: ['events 2,048 to 4,095 (the file was missing)'] })
  })
})

describe('damaged and abandoned states', () => {
  it('falls back to the newest snapshot of the present timeline and says why', async () => {
    const broken = site.get('worlds/terra/current.aeon.gz')!.slice()
    broken[broken.length >> 1]! ^= 0xff
    site.set('worlds/terra/current.aeon.gz', broken)
    site.delete('worlds/terra/runs.json')
    await data.loadLive()
    const { world, mode, statusText, events } = getState()
    expect([mode, world!.history.nextEventId]).toEqual(['live', 8000])
    expect(statusText).toContain('could not be read, so this is a snapshot from year 66. The downloaded world does not match its published checksum.')
    expect(statusText).toContain('The run log could not be read.')
    expect(events.at(-1)!.id).toBeLessThan(8000)
    site.delete(`worlds/terra/${manifest.snapshots[1]!.file}`)
    await data.loadLive()
    expect(getState().world!.history.nextEventId).toBe(3000)
  })
  it('replays an abandoned timeline with its own events and dead', async () => {
    await data.loadLive()
    const left = manifest.snapshots[2]!
    await data.openSnapshot(left)
    await data.loadEvents(0, 10_000)
    const { events, mode } = getState()
    expect([mode, events.length]).toEqual(['replay', 6499])
    expect(events.filter((e) => e.title.startsWith('other')).map((e) => e.id)).toEqual(range(4990, 6500))
    expect((await data.findPerson(5100))!.given).toBe('Other5100')
    expect(await data.findPerson(5300)).toBeNull() // died there only later
    expect(await data.findPerson(5500)).toBeNull() // died in the present timeline only
    expect((await data.findPerson(4000))!.given).toBe('P4000')
    // A private copy of that moment keeps that past.
    await startSandbox()
    expect((await data.findPerson(5100))!.given).toBe('Other5100')
    expect((await data.exportBundle(() => {})).events).toBe(6499)
  })
  it('says so when the archive of an abandoned timeline is gone, and invents nothing', async () => {
    await data.loadLive()
    const left = manifest.snapshots[2]!
    await data.openSnapshot({ ...left, past: { folder: '', fromEventId: 5001 } })
    await data.loadEvents(0, 10_000)
    expect(getState().events.at(-1)!.id).toBe(5000)
    expect(getState().statusText).toContain('are no longer kept')
  })
})

describe('growing a world again', () => {
  it('takes size, limits, rules and rates back to what the world began with', () => {
    const w = createWorld({ id: 'a', name: 'First', seed: 'again', config: { gridLevel: 4, maxPopulation: 800, rates: { ...DEFAULT_CONFIG.rates, disease: 2 } }, rules: { gravity: 12 } })
    const change = (rule: string, from: number, to: number): void => { w.rules.overrides.push({ rule, from, to, tick: 4, interventionId: 1 }) }
    change('gravity', 12, 9)
    change('gravity', 9, 9.81)
    w.rules.gravity = 9.81
    change('rates.disease', 2, 1)
    w.config.rates.disease = 1
    change('maxPopulation', 800, 5000)
    w.config.maxPopulation = 5000
    const r = recipeOf(w)
    expect(r).toEqual({ name: 'First', seed: 'again', level: 4, limit: 800, rules: { gravity: 12 }, rates: { disease: 2 } })
    const again = createWorld({ id: 'b', name: r.name, seed: r.seed, config: { gridLevel: r.level, maxPopulation: r.limit, rates: { ...DEFAULT_CONFIG.rates, ...r.rates } }, rules: r.rules })
    expect(again.planet.elevation).toEqual(w.planet.elevation)
    expect(again.scenario).toEqual(w.scenario)
  })
})

// Last, because these turn the clock that the page's own automatic save goes by.
describe('automatic saving', () => {
  const setup = (write?: (key: string) => Promise<World>) => {
    vi.useFakeTimers()
    const disk = new Map<string, number>()
    let writes = 0, n = 0
    const failed = vi.fn()
    const saver = createAutosaver({ write: write ?? (async (key) => { writes++; const w = getState().world!; disk.set(key, w.tick); return w }), remove: async (key) => { disk.delete(key) }, newKey: () => `auto-${++n}`, claim: () => {}, failed })
    const w = bareWorld({ level: 3, size: 5 })
    const live = (tick: number): void => { const next = { ...w, tick }; actions.setWorld(next, 'sandbox') }
    setState({ playback: { playing: false, speed: 1 } })
    opened(w)
    actions.setWorld(w, 'sandbox')
    return { saver, disk, live, failed, w, writes: () => writes }
  }
  it('follows a stop at once, a run every minute, and ends when the world is saved or left', async () => {
    const t = setup()
    await vi.advanceTimersByTimeAsync(5000)
    expect(t.disk.size).toBe(0) // nothing has happened yet
    t.live(500)
    await vi.advanceTimersByTimeAsync(2000)
    expect([...t.disk]).toEqual([['auto-1', 500]])
    setState({ playback: { playing: true, speed: 1 } })
    for (let k = 1; k <= 480; k++) { t.live(500 + k); await vi.advanceTimersByTimeAsync(250) }
    expect(t.writes()).toBe(3)
    setState({ playback: { playing: false, speed: 1 } })
    await vi.advanceTimersByTimeAsync(2000)
    expect([...t.disk]).toEqual([['auto-1', 980]])
    keep(getState().world!)
    await t.saver.drop()
    expect(t.disk.size).toBe(0)
    t.live(990)
    await t.saver.flush()
    expect([...t.disk.values()]).toEqual([990])
    actions.setWorld(t.w, 'live')
    await vi.advanceTimersByTimeAsync(10)
    expect(t.disk.size).toBe(0)
  })
  it('takes over the record a world was opened from, and waits after a failure', async () => {
    const t = setup()
    t.disk.set('auto-old', 400)
    opened(t.w, 'auto-old')
    t.live(400)
    expect(unsaved()).toBe(true)
    t.live(401)
    await vi.advanceTimersByTimeAsync(2000)
    expect([...t.disk]).toEqual([['auto-old', 401]])
    // Opened once more from the same record: it must survive the change of worlds.
    opened(t.w, 'auto-old')
    t.live(401)
    await vi.advanceTimersByTimeAsync(2000)
    expect(t.disk.has('auto-old')).toBe(true)
    actions.setWorld(t.w, 'live')

    const bad = setup(async () => { throw new Error('no room') })
    bad.live(500)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(bad.failed).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(40_000)
    expect(bad.failed).toHaveBeenCalledTimes(2)
    actions.setWorld(bad.w, 'live')
  })
})
