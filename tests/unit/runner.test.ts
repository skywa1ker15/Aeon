import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { bareWorld } from '../helpers.ts'
import { DEATH_CAUSES } from '../../src/sim/constants.ts'
import { decodeWorld, encodeWorld } from '../../src/sim/persist/codec.ts'
import { duplicateWorld, openBundle, packBundle } from '../../src/sim/persist/bundle.ts'
import { validateWorld } from '../../src/sim/persist/validate.ts'
import { emitEvent, killPerson } from '../../src/sim/history/log.ts'
import type { RunRecord, SnapshotInfo, WorldIndex, WorldManifest } from '../../src/sim/persist/layout.ts'
import type { CommandSpec, GodCommand, HistoricalEvent, PersonRecord, SimContext, World } from '../../src/sim/types.ts'
import type { Engine } from '../../src/runner/engine.ts'
import { unpack, unpackJson, walk } from '../../src/runner/files.ts'
import { thinHighlights } from '../../src/runner/history.ts'
import { acquireLock, LockedError } from '../../src/runner/lock.ts'
import { command, compact, exportWorld, importWorld, init, publish, restore, runCycle, snapshot, verify, type Env } from '../../src/runner/operations.ts'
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
const blocks = <T>(kind: 'events' | 'people'): T[] => manifest()[kind].blocks.flatMap((b) => unpackJson<T[]>(fs.readFileSync(path.join(root, `${dir()}/${kind}/${b}.json.gz`))))
const current = (): World => decodeWorld(unpack(fs.readFileSync(path.join(root, dir(), 'current.aeon.gz'))))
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
  it('returns to a snapshot without mixing two pasts, and can itself be undone', async () => {
    for (const h of [3, 6]) await cycle(h)
    await snapshot(env(6), 'Midway')
    const mid = { tick: manifest().tick, next: manifest().events.nextId, dead: blocks('people').length }
    for (const h of [9, 12]) await cycle(h)
    const end = { tick: manifest().tick, next: manifest().events.nextId }
    await restore(env(12), 'midway')
    expect(manifest().tick).toBe(mid.tick)
    expect(blocks('people')).toHaveLength(mid.dead)
    const last = blocks<HistoricalEvent>('events').at(-1)!
    expect([last.id, last.type]).toEqual([mid.next, 'intervention'])
    const archive = walk(path.join(root, dir(), 'archive')).filter((f) => f.path.endsWith('events.json.gz'))
    expect(unpackJson<unknown[]>(fs.readFileSync(path.join(root, dir(), 'archive', archive[0]!.path)))).toHaveLength(end.next - mid.next)
    await cycle(15)
    const ids = blocks<HistoricalEvent>('events').map((e) => e.id)
    expect(new Set(ids).size).toBe(ids.length)
    await sound()
    // The state that was left is kept as a backup.
    await restore(env(15), manifest().snapshots.find((s) => s.kind === 'backup')!.file)
    expect(manifest().tick).toBe(end.tick)
    await expect(restore(env(15), 'never made')).rejects.toThrow('No snapshot matches')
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
      await exportWorld(env(6), file)
      const { manifest: copy } = await importWorld(env(7), file, { name: 'Copy', activate: true })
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
