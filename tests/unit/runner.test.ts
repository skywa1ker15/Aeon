import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { bareWorld } from '../helpers.ts'
import { DEATH_CAUSES } from '../../src/sim/constants.ts'
import { decodeWorld, encodeWorld } from '../../src/sim/persist/codec.ts'
import { duplicateWorld, openBundle, packBundle } from '../../src/sim/persist/bundle.ts'
import { validateWorld } from '../../src/sim/persist/validate.ts'
import { packPeople, unpackPeople } from '../../src/sim/persist/people-block.ts'
import { emitEvent, killPerson } from '../../src/sim/history/log.ts'
import type { InterventionLine, RunRecord, SnapshotInfo, WorldIndex, WorldManifest } from '../../src/sim/persist/layout.ts'
import type { CommandSpec, GodCommand, HistoricalEvent, PersonRecord, SimContext, World } from '../../src/sim/types.ts'
import { createContext } from '../../src/sim/engine.ts'
import type { Engine } from '../../src/runner/engine.ts'
import { unpack, unpackJson, walk } from '../../src/runner/files.ts'
import { thinHighlights } from '../../src/runner/history.ts'
import { acquireLock, LockedError } from '../../src/runner/lock.ts'
import { command, compact, exportWorld, importWorld, init, logLostRun, publish, restore, runCycle, snapshot, verify, type Env } from '../../src/runner/operations.ts'
import { writeSummary } from '../../src/runner/report.ts'
import { retainSnapshots } from '../../src/runner/storage.ts'

// ───────── a small deterministic stand-in for the engine: every season has an event, and once a year someone dies and someone is born
const RUNNER_KINDS = ['advance_years', 'save_snapshot', 'delete_snapshot', 'restore_snapshot', 'create_world', 'duplicate_world', 'set_active_world', 'archive_world', 'rename_world']
const spec = (kind: string, more: Partial<CommandSpec> = {}): CommandSpec => ({ kind, label: kind.replaceAll('_', ' '), group: 'worlds', description: '', params: [], ...more })

function season(w: World): void {
  w.tick++
  const at = w.settlements.must(1)
  const importance = w.tick % 200 === 0 ? 4 : w.tick % 40 === 0 ? 3 : w.tick % 8 === 0 ? 2 : 1
  const id = emitEvent(w, { type: 'festival', importance, title: `Gathering at ${at.name}`, description: `The people of ${at.name} met in season ${w.tick}.`, cause: 'The season turned', settlements: [1] })
  // What happens now is a consequence of something in the previous year, often in an earlier run.
  const earlier = w.history.recent.findLast((e) => e.tick === w.tick - 6)
  if (earlier && w.tick % 4 === 1) { earlier.consequences.push(`Led to event ${id}`); emitEvent(w, { type: 'art', importance: 1, title: 'A song', description: 'A song about the gathering.', cause: 'The gathering was remembered', causes: [earlier.id] }) }
  if (w.tick % 4 !== 0) return
  const p = w.people
  const child = p.add()
  const parent = Array.from({ length: child }, (_, r) => r).find((r) => p.settlement[r] === 1)!
  for (const k of ['settlement', 'birthSettlement', 'culture', 'language', 'religion'] as const) p[k][child] = p[k][parent]!
  p.bornTick[child] = w.tick
  p.given[child] = `Child${p.id[child]}`
  w.ledger.births++
  emitEvent(w, { type: 'birth', importance: 0, title: `${p.given[child]} was born`, description: 'A child.', cause: 'Birth', people: [p.id[child]!] })
  killPerson({ w } as SimContext, 0, DEATH_CAUSES[0])
  p.sweep()
  for (const s of w.settlements) {
    s.population = p.settlement.subarray(0, p.count).filter((id) => id === s.id).length
    s.peakPopulation = Math.max(s.peakPopulation, s.population)
  }
}
const fake = (over: Partial<Engine> = {}): Engine => ({
  create: ({ id, name, seed, config }) => {
    const w = bareWorld({ seed, size: 14, level: 3 })
    Object.assign(w.meta, { id, name })
    Object.assign(w.config, config)
    return w
  },
  encode: encodeWorld, decode: decodeWorld, validate: validateWorld,
  advance(w, ticks, o = {}) {
    for (let i = 0; i < ticks; i++) { season(w); if (o.onTick?.(w) === false) return i + 1 }
    return ticks
  },
  commands: [...RUNNER_KINDS.map((k) => spec(k, { runner: true })), spec('rain', { destructive: true })],
  parseEnvelope(w, json) {
    const e = JSON.parse(json) as { worldId: string; commands: GodCommand[]; note: string }
    const unknown = e.commands.filter((c) => !RUNNER_KINDS.includes(c.kind) && c.kind !== 'rain')
    return e.worldId !== w.meta.id || unknown.length > 0 ? { ok: false, errors: ['Command 1: Unknown command'] } : { ok: true, envelope: { v: 1, ...e } }
  },
  apply(w, c, by) {
    w.rules.rainfall = Number(c.params['amount'])
    const done = { id: w.interventions.length + 1, tick: w.tick, command: c, by, result: `Rainfall is now ${w.rules.rainfall}`, ok: true, eventId: 0 }
    w.interventions.push(done)
    emitEvent(w, { type: 'intervention', importance: 2, title: done.result, description: done.result, cause: 'The owner' })
    return done
  },
  duplicate: duplicateWorld, packBundle, openBundle, ...over,
})

// ───────── helpers
const T0 = Date.parse('2026-03-01T00:00:00Z'), HOUR = 3600_000
let root = ''
const env = (hours: number, over: Partial<Env> = {}): Env => ({ root, engine: () => fake(), now: new Date(T0 + hours * HOUR), by: 'tester', ...over })
const read = <T>(rel: string): T => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8')) as T
const index = (): WorldIndex => read('index.json')
const dir = (): string => `worlds/${index().active}`
const manifest = (): WorldManifest => read(`${dir()}/manifest.json`)
const runs = (): RunRecord[] => read(`${dir()}/runs.json`)
const blocks = <T>(kind: 'events' | 'people'): T[] => manifest()[kind].blocks.flatMap((b) => {
  const data = unpackJson<T[]>(fs.readFileSync(path.join(root, `${dir()}/${kind}/${b}.json.gz`)))
  return kind === 'people' ? (unpackPeople(data) as T[]) : data
})
const current = (): World => decodeWorld(unpack(fs.readFileSync(path.join(root, dir(), 'current.aeon.gz'))))
const ownerLog = (world: string): InterventionLine[] => fs.readFileSync(path.join(root, `worlds/${world}/interventions.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as InterventionLine)
const damage = (rel: string): void => { const f = path.join(root, rel), b = fs.readFileSync(f); b[b.length >> 1]! ^= 0xff; fs.writeFileSync(f, b) }
const contents = (skip: string[] = []): Record<string, string> => Object.fromEntries(walk(root).filter((f) => !skip.some((s) => f.path.endsWith(s))).map((f) => [f.path, fs.readFileSync(path.join(root, f.path), 'base64')]))
const submit = (hours: number, ...commands: GodCommand[]): ReturnType<typeof command> => command(env(hours), { json: JSON.stringify({ v: 1, worldId: index().active, commands, note: 'why' }) })
const cycle = (hours: number, over: Partial<Env> = {}): ReturnType<typeof runCycle> => runCycle(env(hours, over), { trigger: 'schedule' })
const sound = async (): Promise<void> => expect((await verify(env(0), true)).errors).toEqual([])

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'aeon-runner-'))
  await init(env(0), { seed: 'river', name: 'Oru' })
})
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }) })

describe('a scheduled run', () => {
  it('advances the world, writes complete and connected history, and gives equal bytes for an equal past', async () => {
    const start = manifest()
    expect(start.snapshots.map((s) => s.label)).toEqual(['Genesis'])
    await cycle(3)
    const boundary = manifest().events.nextId
    const { run } = await cycle(6)
    const m = manifest()
    expect([m.tick - start.tick, m.sequence, run.status]).toEqual([200, 3, 'ok'])
    expect(m.previous!.tick).toBe(start.tick + 100)
    const events = blocks<HistoricalEvent>('events')
    expect(events.map((e) => e.id)).toEqual(Array.from({ length: m.events.nextId - 1 }, (_, i) => i + 1))
    expect(blocks<PersonRecord>('people')).toHaveLength(50)
    expect(current().history.pending).toEqual([])
    expect(runs().map((r) => r.trigger)).toEqual(['init', 'schedule', 'schedule'])
    expect([run.births, run.deaths]).toEqual([25, 25])
    expect(m.storage.bytes).toBeGreaterThan(1000)
    expect(fs.existsSync(path.join(root, '.lock')) || fs.existsSync(path.join(root, '.staging'))).toBe(false)
    await sound()

    // Saved history learns what an event of the first run led to in the second.
    const effect = events.find((e) => e.id >= boundary && e.causes.some((c) => c < boundary))!
    expect(events.find((e) => e.id === effect.causes[0])!.consequences).toEqual([`Led to event ${effect.id - 1}`])
    const saved = fs.readFileSync(path.join(root, dir(), 'events/0.json.gz'))
    fs.rmSync(root, { recursive: true })
    await init(env(0), { seed: 'river', name: 'Oru' })
    for (const h of [3, 6]) await cycle(h)
    expect(fs.readFileSync(path.join(root, dir(), 'events/0.json.gz')).equals(saved)).toBe(true)
  })
})

describe('elapsed time', () => {
  it('counts from the clock of the world, carries what the limits cut off, and loses nothing', async () => {
    const start = manifest().tick
    // Early cron start: a full cycle, and the clock runs half an hour ahead.
    await cycle(2.5)
    expect(manifest().tick - start).toBe(100)
    expect(Date.parse(manifest().clockAt) - T0).toBe(3 * HOUR)
    // Ten days offline are 1,975 further years; one run may do 400.
    const { run } = await cycle(240)
    expect([run.status, run.toTick - run.fromTick]).toEqual(['partial', 1600])
    expect(run.problems.join()).toContain('400 years of the 1,975 years')
    for (let i = 0; i < 4; i++) await cycle(240)
    expect(manifest().tick - start).toBe(80 * 100)
    const before = manifest().sequence
    expect((await cycle(240)).saved).toBe(false)
    expect(manifest().sequence).toBe(before)
  })
  it('stops at the time limit and owes the rest; years asked for by hand come on top', async () => {
    const slow = fake()
    const pause = new Int32Array(new SharedArrayBuffer(4))
    const engine = fake({ advance: (w, n, o = {}) => slow.advance(w, n, { ...o, onTick: (x) => { Atomics.wait(pause, 0, 0, 4); return o.onTick?.(x) } }) })
    const { run } = await runCycle(env(3, { engine: () => engine }), { trigger: 'schedule', maxSeconds: 0.05 })
    const done = run.toTick - run.fromTick
    expect(run.status).toBe('partial')
    expect(done).toBeLessThan(60)
    expect(Date.parse(manifest().clockAt) - T0).toBeCloseTo((done / 100) * 3 * HOUR, -1)
    await runCycle(env(3))
    expect(manifest().tick - run.fromTick).toBe(100)
    await runCycle(env(4), { years: 10 })
    expect(manifest().tick - run.fromTick).toBe(140)
    await cycle(6)
    expect(manifest().tick - run.fromTick).toBe(240)
  })
})

describe('trouble', () => {
  it('recovers from the previous state, says so, keeps the evidence and ends where an undamaged world would', async () => {
    for (const h of [3, 6, 9]) await cycle(h)
    await cycle(12)
    const healthy = { events: blocks<HistoricalEvent>('events'), people: blocks<PersonRecord>('people'), tick: manifest().tick }
    fs.rmSync(root, { recursive: true })
    await init(env(0), { seed: 'river', name: 'Oru' })
    for (const h of [3, 6, 9]) await cycle(h)
    damage(`${dir()}/current.aeon.gz`)
    const { run } = await cycle(12)
    expect(run.status).toBe('recovered')
    expect(run.problems.join(' ')).toMatch(/does not match its checksum.*quarantine.*previous state.*last 25 years are missing/)
    expect(walk(path.join(root, 'quarantine'))).toHaveLength(1)
    expect(manifest().tick).toBe(healthy.tick)
    expect(blocks('events')).toEqual(healthy.events)
    expect(blocks('people')).toEqual(healthy.people)
    await sound()
  })
  it('falls back to a snapshot, and rebuilds a lost manifest and index', async () => {
    for (const h of [3, 6, 9]) await cycle(h)
    const active = dir(), tick = manifest().tick
    damage(`${active}/current.aeon.gz`)
    damage(`${active}/previous.aeon.gz`)
    const { run } = await cycle(9)
    expect(run.problems.join(' ')).toContain('Continued from snapshot')
    expect(manifest().tick).toBe(tick)
    fs.writeFileSync(path.join(root, active, 'manifest.json'), '{"schema":1')
    fs.rmSync(path.join(root, 'index.json'))
    await expect(cycle(12)).rejects.toThrow('no world manifest is left')
    fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({ schema: 1, active: path.basename(active), worlds: [{ id: path.basename(active), name: 'Oru', seed: 'river', tick, population: 28, updatedAt: '', archived: false }] }))
    const again = await cycle(13)
    expect(again.run.status).toBe('recovered')
    expect(manifest().tick).toBeGreaterThan(tick)
    expect(manifest().snapshots.length).toBeGreaterThan(2)
    await sound()
    // A command given while no time passed is lost with the damaged file: that is said, and its events do not linger.
    const next = manifest().events.nextId
    await submit(13, { kind: 'rain', params: { amount: 0.5 } }, { kind: 'rename_world', params: { name: 'Teva' } })
    damage(`${active}/current.aeon.gz`)
    const lost = await cycle(13)
    expect(lost.run.problems.join()).toContain('to be repeated by the owner if still wanted: Rainfall is now 0.5')
    expect([manifest().events.nextId, manifest().name, current().meta.name]).toEqual([next, 'Teva', 'Teva'])
    await sound()
  })
  it('of a dead process is cleared: its lock is replaced, an unfinished save is dropped, a checked one is completed', async () => {
    const held = acquireLock(root, 'run', new Date(T0))
    await expect(cycle(3)).rejects.toThrow(LockedError)
    held.release()
    const leave = (info: object): void => fs.writeFileSync(path.join(root, '.lock'), JSON.stringify({ command: 'run', ...info }))
    leave({ pid: 2 ** 22 + 1, host: os.hostname(), startedAt: new Date(T0 + 2.9 * HOUR).toISOString() })
    expect((await cycle(3)).run.problems.join()).toContain('Replaced a stale lock')
    leave({ pid: 1, host: 'elsewhere', startedAt: new Date(T0 + 5 * HOUR).toISOString() })
    await expect(cycle(6)).rejects.toThrow('pid 1 on elsewhere')
    expect((await cycle(8)).run.status).toBe('ok')
    fs.mkdirSync(path.join(root, '.staging', dir()), { recursive: true })
    fs.writeFileSync(path.join(root, '.staging', dir(), 'current.aeon.gz'), 'half')
    expect((await cycle(9)).run.problems.join()).toContain('partial files were discarded')
    // Power fails while the checked files are being moved into place.
    const tick = manifest().tick
    const rename = fs.renameSync
    let moves = 0
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => { if (String(a).includes('.staging') && !String(a).endsWith('.new') && ++moves > 2) throw new Error('power cut'); rename(a, b) })
    await expect(cycle(12)).rejects.toThrow('power cut')
    spy.mockRestore()
    const { run } = await cycle(12)
    expect(run.problems.join()).toContain('were moved into place')
    expect(manifest().tick).toBe(tick + 100)
    await sound()
  })
  it('never saves a broken world or a refused submission, and records the failure', async () => {
    await cycle(3)
    const before = contents(['runs.json'])
    await expect(submit(4, { kind: 'rain', params: { amount: 2 } }, { kind: 'nonsense', params: {} })).rejects.toThrow('nothing was changed')
    expect(contents(['runs.json'])).toEqual(before)
    expect(runs().at(-1)).toMatchObject({ status: 'failed', trigger: 'command' })
    const cheat = fake({ advance: (w, n, o) => { w.ledger.births += 5; return fake().advance(w, n, o) } })
    await expect(cycle(6, { engine: () => cheat })).rejects.toThrow(/was not saved.*ledger expects 33 people.*28 are alive/)
    expect(contents(['runs.json'])).toEqual(before)
    expect(runs().at(-1)).toMatchObject({ status: 'failed', trigger: 'schedule' })
    expect(runs().at(-1)!.error).toContain('ledger')
    expect((await cycle(6)).run.status).toBe('ok')
  })
})

describe('owner commands', () => {
  it('apply in order, are logged, and change what is saved', async () => {
    await cycle(3)
    const tick = manifest().tick, next = manifest().events.nextId
    const { run } = await submit(3, { kind: 'rain', params: { amount: 0.5 } }, { kind: 'save_snapshot', params: { label: 'Dry start' } }, { kind: 'advance_years', params: { years: 5 } }, { kind: 'rename_world', params: { name: 'Teva' } })
    expect([run.status, run.commands, run.toTick - tick, run.events]).toEqual(['ok', 4, 20, manifest().events.nextId - next])
    const w = current()
    expect([w.rules.rainfall, w.meta.name, w.interventions.length]).toEqual([0.5, 'Teva', 4])
    expect(manifest().snapshots.map((s) => `${s.kind} ${s.label}`)).toEqual(['named Genesis', 'auto Year 125', 'backup Before "rain"', 'named Dry start'])
    const log = fs.readFileSync(path.join(root, dir(), 'interventions.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
    expect(log.map((l) => [l['kind'], l['by'], l['note']])).toEqual(['rain', 'save_snapshot', 'advance_years', 'rename_world'].map((k) => [k, 'tester', 'why']))
    // The extra years did not use up real time.
    expect(Date.parse(manifest().clockAt) - T0).toBe(3 * HOUR)
    await sound()
  })
  it('are named in the log of every world they changed, with their event; so are years asked for by hand', async () => {
    const first = index().active
    await submit(1, { kind: 'create_world', params: { name: 'Second Sun', seed: 'x' } }, { kind: 'save_snapshot', params: { label: 'Start' } }, { kind: 'restore_snapshot', params: { snapshot: 'Start' } })
    const second = index().worlds.find((w) => w.name === 'Second Sun')!.id
    await submit(1, { kind: 'rename_world', params: { world: second, name: 'Late Sun' } }, { kind: 'archive_world', params: { world: second, archived: true } })
    await runCycle(env(1), { years: 10 })
    expect(ownerLog(second).map((l) => [l.kind, l.by, l.note])).toEqual(['create_world', 'rename_world', 'archive_world'].map((k) => [k, 'tester', 'why']))
    const log = ownerLog(first)
    expect(log.map((l) => l.kind)).toEqual(['create_world', 'save_snapshot', 'restore_snapshot', 'rename_world', 'archive_world', 'advance_years'])
    expect(log.at(-1)).toMatchObject({ by: 'tester', ok: true, params: { years: 10 }, result: expect.stringContaining('Simulated 10 years') as string })
    const event = blocks<HistoricalEvent>('events').find((e) => e.id === log[2]!.event)!
    expect([event.type, event.title]).toEqual(['intervention', expect.stringContaining('The world returned') as string])
    expect(current().interventions.find((i) => i.command.kind === 'restore_snapshot')!.eventId).toBe(event.id)
    // Time that passes by itself is nobody's act.
    await cycle(6)
    expect(ownerLog(first)).toHaveLength(log.length)
    await sound()
  })
  it('create a world of the size that was asked for, since a seed grows another planet at another size', async () => {
    for (const [size, level] of [['small', 4], ['medium', 5], ['full', 6]] as const) {
      await submit(1, { kind: 'create_world', params: { name: `Size ${size}`, seed: size, size, activate: true } })
      expect([current().meta.name, current().config.gridLevel]).toEqual([`Size ${size}`, level])
    }
  })
  it('refuse a workflow note that could not go into the public log', async () => {
    const send = (note: string): ReturnType<typeof command> => command(env(1), { json: JSON.stringify({ v: 1, worldId: index().active, commands: [{ kind: 'rain', params: { amount: 1 } }], note: '' }), note })
    await expect(send('x'.repeat(501))).rejects.toThrow('nothing was changed. The note of the workflow is longer than 500')
    await expect(send('a\u202Eb')).rejects.toThrow('control or invisible')
    await send('- too wet')
    expect(ownerLog(index().active).at(-1)!.note).toBe('- too wet')
  })
  it('share one time limit, and what does not fit into it is owed', async () => {
    const quick = fake(), pause = new Int32Array(new SharedArrayBuffer(4))
    const engine = fake({ advance: (w, n, o = {}) => quick.advance(w, n, { ...o, onTick: (x) => { Atomics.wait(pause, 0, 0, 5); return o.onTick?.(x) } }) })
    const start = manifest().tick, more = { kind: 'advance_years', params: { years: 100 } }
    const began = performance.now()
    const { run } = await command(env(0, { engine: () => engine }), { json: JSON.stringify({ v: 1, worldId: index().active, commands: [more, more, more, { kind: 'rain', params: { amount: 3 } }], note: '' }), seconds: 1 })
    expect(performance.now() - began).toBeLessThan(2500)
    expect(run.commands).toBe(4)
    const done = manifest().tick - start
    expect(done).toBeLessThan(1200)
    expect(current().rules.rainfall).toBe(3)
    // 100 ticks make a cycle of three hours: the clock was set back by everything that is still missing.
    expect(T0 - Date.parse(manifest().clockAt)).toBeCloseTo(((1200 - done) / 100) * 3 * HOUR, -1)
  })
  it('manage several worlds, of which only the active one ages', async () => {
    const first = index().active
    await submit(1, { kind: 'create_world', params: { name: 'Second Sun', seed: 'x' } }, { kind: 'duplicate_world', params: { name: 'Twin' } }, { kind: 'archive_world', params: { world: first } })
    expect(runs().at(-1)).toMatchObject({ status: 'partial', commands: 3 })
    const second = index().worlds.find((w) => w.name === 'Second Sun')!, twin = index().worlds.find((w) => w.name === 'Twin')!
    expect(index().active).toBe(first)
    await submit(30, { kind: 'set_active_world', params: { world: second.id } })
    await cycle(33)
    const ticks = Object.fromEntries(index().worlds.map((w) => [w.id, w.tick]))
    expect(ticks[second.id]! - second.tick).toBe(100)
    expect([ticks[first], ticks[twin.id]]).toEqual([400, 400])
    expect(read<WorldManifest>(`worlds/${twin.id}/manifest.json`).worldId).toBe(twin.id)
    await sound()
  })
})

describe('restoring', () => {
  /** Everything the files say about the past, to compare one moment with another. */
  const story = (): { events: HistoricalEvent[]; people: PersonRecord[]; major: HistoricalEvent[] } => ({
    events: blocks<HistoricalEvent>('events'), people: blocks<PersonRecord>('people'), major: unpackJson<HistoricalEvent[]>(fs.readFileSync(path.join(root, dir(), 'highlights.json.gz'))),
  })
  /** The same past, followed by the event that reports the return. */
  const expectPast = (was: ReturnType<typeof story>): void => {
    const now = story(), returned = now.events.pop()!
    expect(returned.title).toContain('The world returned')
    expect(now.events).toEqual(was.events)
    expect(now.people).toEqual(was.people)
    expect(now.major.filter((e) => e.id !== returned.id)).toEqual(was.major)
  }
  const backups = (): SnapshotInfo[] => manifest().snapshots.filter((s) => s.kind === 'backup')
  const archives = (): string[] => [...new Set(walk(path.join(root, dir(), 'archive')).map((f) => f.path.split('/')[0]!))]

  it('returns to a snapshot without mixing two pasts, and can itself be undone', async () => {
    for (const h of [3, 6]) await cycle(h)
    await snapshot(env(6), 'Midway')
    const mid = { tick: manifest().tick, next: manifest().events.nextId, story: story() }
    for (const h of [9, 12]) await cycle(h)
    await snapshot(env(12), 'Harvest')
    const end = { tick: manifest().tick, next: manifest().events.nextId, story: story() }
    await restore(env(12), 'midway')
    expect(manifest().tick).toBe(mid.tick)
    expectPast(mid.story)
    expect(blocks<HistoricalEvent>('events').at(-1)!.id).toBe(mid.next)
    expect(manifest().snapshots.map((s) => [s.label, s.past?.fromEventId])).toEqual([
      ['Genesis', undefined], ['Year 125', undefined], ['Year 150', undefined], ['Midway', undefined], ['Harvest (earlier timeline)', mid.next], ['Before returning to year 150', mid.next],
    ])
    const archived = unpackJson<HistoricalEvent[]>(fs.readFileSync(path.join(root, dir(), 'archive', archives()[0]!, 'events.json.gz')))
    expect(archived.filter((e) => e.id >= mid.next)).toHaveLength(end.next - mid.next)
    await sound()

    // Another timeline goes on from there and reuses the numbers of the events that were taken out.
    await cycle(15)
    const other = { tick: manifest().tick, story: story() }
    expect(new Set(other.story.events.map((e) => e.id)).size).toBe(other.story.events.length)
    expect(other.story.events.some((e) => e.id >= mid.next && e.id < end.next && e.title !== end.story.events[e.id - 1]!.title)).toBe(true)
    await sound()

    // The state that was left is kept as a backup, with the history that led to it.
    const { run } = await restore(env(15), backups()[0]!.file)
    expect(run).toMatchObject({ status: 'ok', problems: [] })
    expect(manifest().tick).toBe(end.tick)
    expectPast(end.story)
    expect(manifest().snapshots.find((s) => s.label.startsWith('Harvest'))).toMatchObject({ label: 'Harvest', nextEventId: end.next })
    expect(manifest().snapshots.find((s) => s.label === 'Harvest')!.past).toBeUndefined()
    expect(archives()).toHaveLength(1)
    await sound()
    // And so is the second timeline: every return can be undone.
    await restore(env(15), backups().at(-1)!.file)
    expect(manifest().tick).toBe(other.tick)
    expectPast(other.story)
    await cycle(18)
    await sound()
    await expect(restore(env(18), 'never made')).rejects.toThrow('No snapshot matches')
  })
  it('finds the way through several timelines that branch off each other, even at the same moment', async () => {
    await cycle(3)
    await submit(3, { kind: 'save_snapshot', params: { label: 'Fork' } }, { kind: 'rain', params: { amount: 0.5 } }, { kind: 'save_snapshot', params: { label: 'Dry' } })
    await cycle(6)
    const a = story()
    // Two returns in one submission, both to the same year: "Dry" has one event more than "Fork".
    await submit(6, { kind: 'restore_snapshot', params: { snapshot: 'Dry' } }, { kind: 'restore_snapshot', params: { snapshot: 'Fork' } })
    expect(archives()).toHaveLength(2)
    expect(manifest().snapshots.find((s) => s.label.startsWith('Dry'))!.past).toBeDefined()
    await cycle(9)
    const b = story()
    const endOfA = backups().find((x) => x.label.startsWith('Before returning'))!
    await restore(env(9), 'fork')
    const endOfB = backups().at(-1)!
    await cycle(12)
    const c = story()
    await restore(env(12), endOfA.file)
    const endOfC = backups().at(-1)!
    expectPast(a)
    await restore(env(12), endOfB.file)
    expectPast(b)
    await restore(env(12), endOfC.file)
    expectPast(c)
    await sound()
    // The manifest is lost: which snapshot belongs to which past is still known.
    fs.rmSync(path.join(root, dir(), 'manifest.json'))
    await cycle(15)
    await restore(env(15), endOfA.file)
    expectPast(a)
    await sound()
  })
  it('publishes the history of a timeline that was left for as long as a snapshot of it is kept', async () => {
    const site = `${root}-site`
    try {
      for (const h of [3, 6, 9]) await cycle(h)
      const end = manifest().events.nextId
      await restore(env(9), '125')
      const [left] = backups(), at = `${dir()}/${left!.past!.folder}`
      publish(root, site)
      const told = <T>(kind: string): T[] => unpackJson(fs.readFileSync(path.join(site, at, `${kind}.json.gz`)))
      expect(told<HistoricalEvent>('events').filter((e) => e.id >= left!.past!.fromEventId)).toHaveLength(end - left!.past!.fromEventId)
      expect(unpackPeople(unpackJson(fs.readFileSync(path.join(site, at, 'people.json.gz')))).every((p) => p.deathEvent >= left!.past!.fromEventId)).toBe(true)
      for (const s of manifest().snapshots.filter((x) => x.past)) await submit(9, { kind: 'delete_snapshot', params: { snapshot: s.file } })
      publish(root, site)
      expect(walk(site).filter((f) => f.path.includes('archive'))).toEqual([])
    } finally { fs.rmSync(site, { recursive: true, force: true }) }
  })
  it('is exact on any journey between the timelines', async () => {
    for (const start of [2, 5]) {
      let x = start * 7919, hour = 0
      const roll = (n: number): number => { x = (x * 1103515245 + 12345) % 2 ** 31; return Math.floor((x / 2 ** 31) * n) }
      const tell = (end = Infinity): string => JSON.stringify([blocks<HistoricalEvent>('events').filter((e) => e.id < end), blocks<PersonRecord>('people').filter((p) => p.deathEvent < end)])
      /** What the files said when a snapshot was taken, by the checksum of the snapshot. */
      const told = new Map<string, string>()
      fs.rmSync(root, { recursive: true })
      await init(env(0), { seed: 'river', name: 'Oru' })
      for (let step = 0; step < 20; step++) {
        for (const s of manifest().snapshots) if (!told.has(s.sha256)) told.set(s.sha256, tell(s.nextEventId))
        const what = roll(10), known = manifest().snapshots
        if (what < 3) await runCycle(env(hour += 0.72 * (1 + roll(3))))
        else if (what < 5) await submit(hour, { kind: 'rain', params: { amount: roll(5) } }, { kind: 'save_snapshot', params: { label: `Rain ${step}` } })
        else {
          const target = known[roll(known.length)]!, left = tell()
          expect((await restore(env(hour), target.file)).run.problems).toEqual([])
          expect(tell(target.nextEventId) === told.get(target.sha256), `journey ${start}, step ${step}, to ${target.file}`).toBe(true)
          for (const s of manifest().snapshots) if (!told.has(s.sha256)) told.set(s.sha256, left)
        }
      }
      await sound()
    }
  })
  it('says what cannot come back when the archive is gone, and never fills the gap with another timeline', async () => {
    for (const h of [3, 6, 9]) await cycle(h)
    const end = { tick: manifest().tick, next: manifest().events.nextId }, last = blocks<HistoricalEvent>('events')
    await restore(env(9), '125')
    await cycle(12)
    fs.rmSync(path.join(root, dir(), 'archive'), { recursive: true })
    const { run } = await restore(env(12), backups()[0]!.file)
    const fromEventId = manifest().lost![0]!.from
    expect(run.problems.join()).toMatch(/Events \d+ to [\d,]+ of this timeline .* are lost: their archive .* is missing/)
    expect(manifest().tick).toBe(end.tick)
    expect(blocks<HistoricalEvent>('events').slice(0, -1).map((e) => e.id)).toEqual(last.filter((e) => e.id < fromEventId).map((e) => e.id))
    expect(manifest().storage.notes.join()).toContain('were lost or are incomplete')
    expect(await verify(env(12), true)).toMatchObject({ errors: [], lost: [expect.stringContaining(` to ${(end.next - 1).toLocaleString('en')} were lost`) as string] })
  })
})

describe('storage', () => {
  const snap = (tick: number, kind: SnapshotInfo['kind'] = 'auto'): SnapshotInfo => ({ file: `${kind}-${tick}`, tick, bytes: 1, sha256: '', kind, label: '', population: 0, civs: 0, savedAt: new Date(tick * 1000).toISOString() })
  it('stays bounded: snapshots and routine history thin out with age, but what mattered and what was named stays', async () => {
    let list = [snap(0, 'named'), snap(330, 'named')]
    for (let tick = 0; tick <= 400_000; tick += 100) list = retainSnapshots([...list, snap(tick), snap(tick, 'backup')], tick, 0.15).keep
    const autos = list.filter((s) => s.kind === 'auto').map((s) => s.tick)
    expect(autos.length).toBeGreaterThan(30)
    expect(autos.length).toBeLessThan(110)
    expect([autos[0], autos.at(-1)]).toEqual([0, 400_000])
    for (let i = 2; i < autos.length; i++) expect(autos[i]! - autos[i - 1]!).toBeLessThanOrEqual(Math.max(100, (400_000 - autos[i - 1]!) * 0.15))
    expect(list.filter((s) => s.kind === 'named')).toHaveLength(2)
    expect(list.filter((s) => s.kind === 'backup')).toHaveLength(6)
    const events = Array.from({ length: 900 }, (_, i) => ({ id: i + 1, importance: i % 100 === 0 ? 5 : i % 10 === 0 ? 4 : 3 }) as HistoricalEvent)
    const kept = thinHighlights(events, 200)
    expect(kept.length).toBeLessThanOrEqual(200)
    expect([4, 5].map((n) => kept.filter((e) => e.importance === n).length)).toEqual([81, 9])

    await cycle(3)
    for (let i = 0; i < 3; i++) await cycle(200)
    const before = blocks<HistoricalEvent>('events'), people = blocks<PersonRecord>('people')
    const { manifest: m } = await compact(env(200, { budget: 40_000 }), 'critical')
    const after = blocks<HistoricalEvent>('events')
    expect(m!.storage.level).toBe('critical')
    expect(m!.storage.notes.join(' ')).toMatch(/Condensed .* events/)
    expect(after.length).toBeLessThan(before.length)
    expect(after.filter((e) => e.importance >= 2)).toEqual(before.filter((e) => e.importance >= 2))
    expect(blocks<PersonRecord>('people').map((p) => p.id)).toEqual(people.map((p) => p.id))
    expect(m!.snapshots.some((s) => s.label === 'Genesis')).toBe(true)
    await sound()
  })
})

describe('moving worlds around', () => {
  it('exports with history, imports under a new id, and publishes only what the site reads', async () => {
    for (const h of [3, 6]) await cycle(h)
    const file = path.join(root, '..', `${path.basename(root)}.bundle`), site = `${root}-site`, summary = `${root}-summary.md`
    try {
      await submit(6, { kind: 'rain', params: { amount: 1.5 } })
      const log = ownerLog(index().active)
      await exportWorld(env(6), file)
      const { manifest: copy } = await importWorld(env(7), file, { name: 'Copy', activate: true })
      expect(log.at(-1)!.note).toBe('why')
      expect(ownerLog(copy!.worldId)).toEqual([...log, expect.objectContaining({ kind: 'import_world' })])
      expect(index().active).toBe(copy!.worldId)
      expect(index().worlds).toHaveLength(2)
      expect(blocks<HistoricalEvent>('events')).toHaveLength(copy!.events.nextId - 1)
      expect(current().meta.parentWorldId).toBe(index().worlds[0]!.id)
      const broken = fs.readFileSync(file)
      broken[broken.length >> 1]! ^= 0xff
      fs.writeFileSync(file, broken)
      await expect(importWorld(env(7), file)).rejects.toThrow('was not imported')
      damage(`${dir()}/current.aeon.gz`)
      const outcome = await cycle(10)
      publish(root, site)
      const published = walk(site).map((f) => f.path)
      expect(published).toContain(`${dir()}/current.aeon.gz`)
      expect(published.filter((f) => /quarantine|archive|runner\.json|previous/.test(f))).toEqual([])
      expect(() => publish(root, path.join(root, 'site'))).toThrow('must not contain each other')
      writeSummary('Run', outcome.run, outcome.manifest, summary)
      expect(fs.readFileSync(summary, 'utf8')).toContain('| Result | Recovered from damaged files |')
    } finally { for (const f of [file, site, summary]) fs.rmSync(f, { recursive: true, force: true }) }
  })
})

describe('a season the simulation cannot compute', () => {
  /** Fails while the season `at` is computed, by an error or by people out of thin air, unless chance has taken `turns` other courses. */
  const cursed = (at: number, turns: number, how: 'throws' | 'breaks'): Engine => {
    const whole = fake()
    return fake({
      advance(w, ticks, o = {}) {
        for (let i = 0; i < ticks; i++) {
          if (w.tick + 1 === at && (w.meta.detour ?? 0) < turns) {
            if (how === 'throws') { w.tick++; throw new Error('No road leads from here') }
            w.ledger.births += 5
          }
          whole.advance(w, 1)
          if (o.onTick?.(w) === false) return i + 1
        }
        return ticks
      },
    })
  }
  it('is passed on another course, which is saved with the world, told in the run log and leaves no gap in history', async () => {
    const start = manifest().tick
    for (const [how, turns, why] of [['throws', 1, 'No road leads from here'], ['breaks', 2, 'failed its consistency check']] as const) {
      fs.rmSync(root, { recursive: true })
      await init(env(0), { seed: 'river', name: 'Oru' })
      const { run } = await cycle(3, { engine: () => cursed(start + 71, turns, how) })
      expect([run.status, run.toTick - run.fromTick, run.births, run.deaths]).toEqual(['ok', 100, 25, 25])
      expect(run.problems).toHaveLength(turns)
      expect(run.problems[0]).toContain(`(${how === 'throws' ? why : `The world ${why}`}`)
      expect(run.problems[0]).toMatch(/Chance takes another course from year 117$/)
      expect(current().meta.detour).toBe(turns)
      await cycle(6)
      const events = blocks<HistoricalEvent>('events')
      expect(events.map((e) => e.id)).toEqual(Array.from({ length: manifest().events.nextId - 1 }, (_, i) => i + 1))
      // What was led to after going back still reaches the saved events.
      for (const e of events) for (const c of e.causes) expect(events[c - 1]!.consequences).toContain(`Led to event ${e.id - 1}`)
      expect(blocks('people')).toHaveLength(50)
      await sound()
    }
  })
  it('stops the world just before it when no other course helps, and fails only when nothing at all could be done', async () => {
    const start = manifest().tick, engine = (): Engine => cursed(start + 71, 99, 'breaks')
    const { run } = await cycle(3, { engine })
    expect([run.status, run.toTick - run.fromTick]).toEqual(['partial', 70])
    expect(run.problems.join()).toContain('17.5 years of the 25 years due before the simulation failed')
    expect(current().meta.detour).toBeUndefined()
    await sound()
    await expect(cycle(6, { engine })).rejects.toThrow('was not saved')
    expect(manifest().tick - start).toBe(70)
  })
  it('gives chance another course only from there on', () => {
    const w = bareWorld({ seed: 'river', size: 14, level: 3 }), draw = (): number => createContext(w).rng('weather').next()
    const usual = draw()
    w.meta.detour = 1
    expect(draw()).not.toBe(usual)
    expect(draw()).toBe(draw())
    w.meta.detour = 0
    expect(draw()).toBe(usual)
  })
})

describe('repeated and failed runs', () => {
  it('apply a submission once, however often it arrives', async () => {
    const json = JSON.stringify({ v: 1, worldId: index().active, commands: [{ kind: 'advance_years', params: { years: 5 } }], note: '' }), from = manifest().tick
    const send = (request: string): ReturnType<typeof command> => command(env(0, { request }), { json })
    expect((await send('71')).saved).toBe(true)
    expect((await send('71')).saved).toBe(false)
    expect(manifest().tick - from).toBe(20)
    await send('72')
    await runCycle(env(0, { request: '73' }), { years: 5 })
    expect((await runCycle(env(0, { request: '73' }), { years: 5 })).saved).toBe(false)
    expect(manifest().tick - from).toBe(60)
    await expect(runCycle(env(0), { years: 401 })).rejects.toThrow('at most 400 years')
  })
  it('share one time limit between all commands of a submission, and say what is left', async () => {
    const pause = new Int32Array(new SharedArrayBuffer(4)), quick = fake()
    const slow = fake({ advance: (w, n, o = {}) => quick.advance(w, n, { ...o, onTick: (x) => { Atomics.wait(pause, 0, 0, 5); return o.onTick?.(x) } }) })
    const commands = Array.from({ length: 3 }, () => ({ kind: 'advance_years', params: { years: 100 } }))
    const { run } = await command(env(0, { engine: () => slow }), { json: JSON.stringify({ v: 1, worldId: index().active, commands, note: '' }), seconds: 0.3 })
    expect(run.simSeconds).toBeLessThan(0.6)
    expect(run.status).toBe('partial')
    expect(run.problems.join()).toMatch(/the other .* years are left for the next runs/)
    expect(Date.parse(manifest().clockAt)).toBeLessThan(T0 - 30 * HOUR)
  })
  it('that failed in every attempt are in the run log, with the reason of an attempt that was repeated', async () => {
    await cycle(3)
    const state = contents(['runs.json'])
    logLostRun(env(6), { trigger: 'schedule', reason: 'GitHub could not be reached', startedAt: new Date(T0 + 5 * HOUR) })
    expect(contents(['runs.json'])).toEqual(state)
    expect(runs().at(-1)).toMatchObject({ status: 'failed', trigger: 'schedule', error: 'GitHub could not be reached', startedAt: '2026-03-01T05:00:00.000Z', finishedAt: '2026-03-01T06:00:00.000Z', fromTick: manifest().tick })
    expect(() => logLostRun(env(6, { world: 'nowhere' }), { trigger: 'command', reason: '' })).toThrow('There is no world "nowhere"')
    const { run } = await cycle(6, { afterFailure: 'Too slow' })
    expect([run.status, run.problems]).toEqual(['ok', ['An earlier attempt failed and this one started over: Too slow']])
  })
})

describe('damaged history', () => {
  const at = (rel: string): string => path.join(root, dir(), rel)
  const cut = (rel: string): Buffer => { const whole = fs.readFileSync(at(rel)); fs.writeFileSync(at(rel), whole.subarray(0, whole.length >> 1)); return whole }
  /** Long enough for several blocks of events: 400 years a run, about 2.8 events a season. */
  const age = async (): Promise<void> => { for (let i = 0; i < 2; i++) await cycle(400) }
  const kept = (): string[] => walk(path.join(root, 'quarantine')).map((f) => f.path)

  it('does not stop the world: what is missing or unreadable is named, kept, partly put back and remembered', async () => {
    await age()
    const before = blocks<HistoricalEvent>('events'), dead = blocks<PersonRecord>('people'), { nextId } = manifest().events
    expect(manifest().events.blocks).toEqual([0, 1, 2])
    fs.rmSync(at('events/1.json.gz'))
    const bytes = [cut('events/2.json.gz'), cut('people/0.json.gz')].map((b) => b.subarray(0, b.length >> 1))
    const damaged = await verify(env(400), true)
    expect(damaged.errors.join()).toMatch(/events block 1 is missing.*events\/2\.json\.gz cannot be read \(unexpected end of file\).*people\/0\.json\.gz cannot be read/)
    expect(kept()).toEqual([])

    const { run } = await runCycle(env(400), { years: 5 })
    expect(run.status).toBe('recovered')
    const said = run.problems.join('\n')
    expect(said).toMatch(/events\/1\.json\.gz with events 2,048 to 4,095 is missing\. [\d,]+ of them were put back/)
    expect(said).toMatch(/events\/2\.json\.gz with events 4,096 to [\d,]+ is damaged: unexpected end of file \(kept as quarantine\/.*-events-2\.json\.gz\)/)
    expect(said).toMatch(/people\/0\.json\.gz with the records of the dead among people 1 to \d+ is damaged.*What it held is lost/)
    for (const b of bytes) expect(kept().some((f) => fs.readFileSync(path.join(root, 'quarantine', f)).equals(b))).toBe(true)
    // Major events come from the highlights, lesser ones from the memory of the snapshots taken since. None is made up.
    const after = new Map(blocks<HistoricalEvent>('events').map((e) => [e.id, e]))
    for (const e of before) {
      const now = after.get(e.id)
      if (e.id < 2048 || e.importance >= 3) expect(now?.title, `event ${e.id}`).toBe(e.title)
      if (now) expect([now.tick, now.title]).toEqual([e.tick, e.title])
    }
    expect(before.filter((e) => e.id >= 2048 && after.has(e.id)).length).toBeGreaterThan(300)
    expect(blocks<PersonRecord>('people').length).toBeLessThan(dead.length)
    expect(manifest().lost!.map((x) => [x.kind, x.from, x.to])).toEqual([['events', 2048, 4095], ['events', 4096, nextId - 1], ['people', 1, expect.any(Number) as number]])

    // Later runs go on normally, but the loss stays on record.
    const next = await runCycle(env(400), { years: 5 })
    expect([next.run.status, next.run.problems]).toEqual(['ok', []])
    expect(next.manifest!.storage.notes.filter((n) => n.includes('were lost or are incomplete'))).toHaveLength(3)
    const report = await verify(env(400), true)
    expect([report.errors, report.lost.length]).toEqual([[], 3])
  })
  it('is found by upkeep and export too, and the list of major events is put together again', async () => {
    await age()
    const major = unpackJson<HistoricalEvent[]>(fs.readFileSync(at('highlights.json.gz')))
    cut('highlights.json.gz')
    cut('events/0.json.gz')
    const { run } = await compact(env(400))
    expect(run.status).toBe('recovered')
    expect(runs().at(-1)!.status).toBe('recovered')
    expect(run.problems.join()).toContain('events/0.json.gz with events 1 to 2,047 is damaged')
    await cycle(403)
    const now = unpackJson<HistoricalEvent[]>(fs.readFileSync(at('highlights.json.gz')))
    // Block 0 and the highlights were damaged at once: only the memory of the snapshots is left of that time.
    expect(now.filter((e) => e.id >= 2048).map((e) => e.id)).toEqual(expect.arrayContaining(major.filter((e) => e.id >= 2048).map((e) => e.id)))
    fs.rmSync(at('highlights.json.gz'))
    expect((await cycle(406)).run.problems.join()).toMatch(/list of major events was missing\. It was put together again from the event files and has \d+ entries/)
    expect(unpackJson<HistoricalEvent[]>(fs.readFileSync(at('highlights.json.gz'))).slice(0, now.length)).toEqual(now)
  })
  it('of the runner itself is kept and reported: run log, bookkeeping, manifest and index', async () => {
    await cycle(3)
    const files = ['runs.json', 'runner.json'].map((f) => `${dir()}/${f}`)
    for (const f of files) fs.writeFileSync(path.join(root, f), '[{"id":')
    expect((await verify(env(3))).errors).toHaveLength(2)
    const failing = fake({ advance: () => { throw new Error('No season today') } })
    await expect(cycle(6, { engine: () => failing })).rejects.toThrow('No season today')
    expect(fs.readFileSync(path.join(root, files[0]!), 'utf8')).toBe('[{"id":')
    const { run } = await cycle(6)
    expect(run.status).toBe('recovered')
    expect(run.problems.join()).toMatch(/runner\.json of .* is unreadable \(kept as quarantine.*runs\.json of .* is unreadable \(kept as quarantine/)
    expect(runs()).toHaveLength(1)
    // The index comes back from the manifests, and a manifest from the files of its world.
    const whole = fs.readFileSync(path.join(root, 'index.json')), home = dir(), { tick, snapshots } = manifest()
    fs.writeFileSync(path.join(root, 'index.json'), '{"worlds"')
    const second = await cycle(9)
    expect([second.run.status, index().active, manifest().tick]).toEqual(['recovered', path.basename(home), tick + 100])
    expect(second.run.problems.join()).toMatch(/index\.json was unreadable \(kept as quarantine\/index\/.*Its world is active/)
    fs.writeFileSync(path.join(root, 'index.json'), whole)
    fs.writeFileSync(at('manifest.json'), 'gone')
    const third = await cycle(12)
    expect(third.run.problems.join()).toMatch(/manifest of .* was unreadable \(kept as quarantine\/.*manifest\.json\) and has been rebuilt/)
    expect(manifest().tick).toBe(tick + 200)
    expect(manifest().snapshots.length).toBeGreaterThan(snapshots.length)
    expect(kept().map((f) => path.basename(f).replace(/^\w+-/, '')).sort()).toEqual(['index.json', 'manifest.json', 'runner.json', 'runs.json'])
    await sound()
  })
  it('of the owner log takes out the broken lines and keeps the rest readable', async () => {
    await submit(1, { kind: 'rain', params: { amount: 1 } }, { kind: 'rain', params: { amount: 2 } }, { kind: 'rain', params: { amount: 3 } })
    const file = at('interventions.jsonl'), lines = fs.readFileSync(file, 'utf8').trim().split('\n')
    // The second line is broken, and the last one has lost its end.
    fs.writeFileSync(file, `${lines[0]}\n{"at":\n${lines[2]}`)
    expect((await verify(env(1))).errors).toEqual([expect.stringContaining('interventions.jsonl cannot be read, the first is line 2')])
    const { run } = await submit(1, { kind: 'rain', params: { amount: 4 } })
    expect([run.status, run.problems]).toEqual(['recovered', [expect.stringMatching(/^Line 2 of interventions\.jsonl cannot be read and was taken out \(kept as quarantine/)]])
    expect(ownerLog(path.basename(dir())).map((l) => l.params['amount'])).toEqual([1, 3, 4])
    fs.rmSync(file)
    expect((await verify(env(1))).errors).toEqual([expect.stringContaining('interventions.jsonl is missing')])
    expect((await cycle(4)).run.problems.join()).toContain('the dates and notes of these 4 acts are lost')
    expect((await cycle(7)).run.problems).toEqual([])
    await sound()
  })
  it('never drops a world from the index without a word', async () => {
    await submit(1, { kind: 'duplicate_world', params: { name: 'Twin' } })
    const twin = index().worlds.find((w) => w.name === 'Twin')!.id
    fs.writeFileSync(path.join(root, 'index.json'), '')
    fs.writeFileSync(path.join(root, `worlds/${twin}/manifest.json`), '{}')
    const { run } = await cycle(3)
    expect(run.status).toBe('recovered')
    expect(run.problems.join()).toContain(`The world ${twin} has no readable manifest either and is no longer listed. Its files under worlds/${twin} were left as they are`)
    expect(index().worlds.map((w) => w.name)).toEqual(['Oru'])
    expect(fs.existsSync(path.join(root, `worlds/${twin}/current.aeon.gz`))).toBe(true)
  })
  it('makes an export say that it is incomplete', async () => {
    for (const h of [3, 6]) await cycle(h)
    const file = `${root}.bundle`
    try {
      expect(await exportWorld(env(6), file)).toMatchObject({ complete: true, problems: [], tick: manifest().tick, expectedTick: manifest().tick })
      cut('current.aeon.gz')
      const old = await exportWorld(env(6), file)
      expect(old).toMatchObject({ complete: false, tick: manifest().tick - 100, expectedTick: manifest().tick })
      expect(old.problems.join()).toContain('Continued from the previous state')
      await cycle(9)
      cut('events/0.json.gz')
      expect(await exportWorld(env(9), file)).toMatchObject({ complete: false, tick: manifest().tick, problems: [expect.stringContaining('events/0.json.gz')] as string[] })
      // Exporting changes nothing: the next run finds the damage again and repairs it.
      expect((await cycle(12)).run.problems.join()).toContain('events/0.json.gz')
    } finally { fs.rmSync(file, { force: true }) }
  })
})

describe('what storage upkeep keeps', () => {
  it('the events behind notable ones and those the world points to, however old and small', async () => {
    const quiet = fake()
    // Every 200 seasons a small event leads to another small one, and that to a notable one.
    const engine = fake({
      advance(w, ticks, o = {}) {
        for (let i = 0; i < ticks; i++) {
          quiet.advance(w, 1)
          if (w.tick % 200 === 100) {
            const [first, second] = ['Spark', 'Smoke'].map((title, k) => [title, k] as const).reduce<number[]>((ids, [title]) => [...ids, emitEvent(w, { type: 'festival', importance: title === 'Spark' ? 0 : 1, title, description: title, cause: 'Embers', causes: ids.slice(-1) })], [])
            void first
            emitEvent(w, { type: 'wildfire', importance: 2, title: 'Fire', description: 'Fire.', cause: 'Smoke', causes: [second!] })
          }
          if (o.onTick?.(w) === false) return i + 1
        }
        return ticks
      },
    })
    const run = (hours: number): ReturnType<typeof cycle> => cycle(hours, { engine: () => engine })
    for (let i = 0; i < 3; i++) await run(400)
    const all = blocks<HistoricalEvent>('events')
    await compact(env(400), 'critical')
    const events = new Map(blocks<HistoricalEvent>('events').map((e) => [e.id, e])), old = current().tick - 700 * 4
    const gone = all.filter((e) => !events.has(e.id))
    expect(gone.length).toBeGreaterThan(500)
    expect(gone.filter((e) => ['Spark', 'Smoke', 'Fire'].includes(e.title))).toEqual([])
    const fires = [...events.values()].filter((e) => e.title === 'Fire' && e.tick < old)
    expect(fires.length).toBeGreaterThan(3)
    for (const f of fires) expect(events.get(events.get(f.causes[0]!)!.causes[0]!)!.title).toBe('Spark')
    // Notable events have small causes of their own in this world too; none of them points into nothing.
    for (const e of events.values()) if (e.importance >= 2) for (const c of e.causes) expect(events.has(c)).toBe(true)
  })
  it('everyone who ever lived: old records lose their inner detail and are packed, not deleted', async () => {
    // Ids start high, so that the first block of people closes early.
    fs.rmSync(root, { recursive: true })
    const plain = fake(), engine = (): Engine => fake({ create: (o) => { const w = plain.create(o); w.people.nextId = 4000; return w } })
    await init(env(0, { engine }), { seed: 'river', name: 'Oru' })
    for (let i = 0; i < 4; i++) await cycle(400)
    const before = blocks<PersonRecord>('people'), size = fs.statSync(path.join(root, dir(), 'people/0.json.gz')).size
    expect(manifest().people.blocks).toEqual([0, 1])
    const { manifest: m } = await compact(env(400), 'critical')
    expect(m!.storage.notes.join()).toMatch(/Reduced \d+ records .* to name, life and family, without their traits, skills and memories/)
    // Everything but the inner detail is still there, for families above all.
    const inner = { traits: [], personality: [], skills: [], memories: [] }
    expect(blocks<PersonRecord>('people')).toEqual(before.map((p) => (p.id < 4096 && p.fame < 1 ? { ...p, ...inner } : p)))
    expect(fs.statSync(path.join(root, dir(), 'people/0.json.gz')).size).toBeLessThan(size / 2)
    await sound()
    // Only what cannot be published at all any more is given up, and that is said for good.
    const last = await compact(env(400, { budget: 20_000 }), 'critical')
    expect(last.manifest!.storage.notes.join()).toMatch(/Removed \d+ records of ordinary people who died over 1,000 years ago because the data was over budget/)
  })
  it('packs records without loss and refuses what it does not understand', () => {
    const w = bareWorld({ seed: 'river', size: 14, level: 3 })
    for (const r of [0, 3, 4, 9]) killPerson({ w } as SimContext, r, DEATH_CAUSES[0])
    const dead = w.history.pendingDead.sort((a, b) => a.id - b.id), bare = dead.map((p, i) => (i === 1 ? p : { ...p, traits: [], personality: [], skills: [], memories: [] }))
    expect(packPeople(dead)).toBe(dead)
    const packed = packPeople(bare)
    expect(Array.isArray(packed)).toBe(false)
    expect(packed).toMatchObject({ rest: [dead[1]] })
    expect(unpackPeople(JSON.parse(JSON.stringify(packed)))).toEqual(bare)
    expect(() => unpackPeople({ v: 2 })).toThrow('not a list of people')
    const short = JSON.parse(JSON.stringify(packed)) as { columns: Record<string, unknown[]> }
    short.columns['mother']!.pop()
    expect(() => unpackPeople(short)).toThrow('its column "mother" does not have 3 entries')
  })
})

describe('worlds and seeds', () => {
  it('refuses a second world from a seed that is in use, and points to the copy command', async () => {
    const { run } = await submit(1, { kind: 'create_world', params: { name: 'Again', seed: ' river ' } }, { kind: 'duplicate_world', params: { name: 'Twin' } })
    expect(run).toMatchObject({ status: 'partial', problems: [expect.stringMatching(/Oru \(oru-\w+\) already has the seed "river".*duplicate_world/)] as string[] })
    expect(index().worlds.map((w) => w.name)).toEqual(['Oru', 'Twin'])
    await expect(init(env(2), { seed: 'river' })).rejects.toThrow('already has the seed')
  })
})
