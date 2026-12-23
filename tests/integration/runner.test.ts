import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadEngine } from '../../src/runner/engine.ts'
import { unpackJson, walk } from '../../src/runner/files.ts'
import { command, exportWorld, importWorld, init, publish, restore, runCycle, verify, type Env } from '../../src/runner/operations.ts'
import type { InterventionLine, SnapshotInfo, WorldIndex, WorldManifest } from '../../src/sim/persist/layout.ts'
import { unpackPeople } from '../../src/sim/persist/people-block.ts'
import type { HistoricalEvent, PersonRecord } from '../../src/sim/types.ts'

/** The runner with the real engine on real files, in the order the workflows use them. The unit tests use a stand-in for the engine. */
describe('the life of a shared world', () => {
  const T0 = Date.parse('2026-03-01T00:00:00Z')
  let root = ''
  const env = (hours: number): Env => ({ root, engine: loadEngine, now: new Date(T0 + hours * 3600_000), by: 'owner' })
  const read = <T>(rel: string): T => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8')) as T
  const dir = (): string => `worlds/${read<WorldIndex>('index.json').active}`
  const manifest = (): WorldManifest => read(`${dir()}/manifest.json`)
  const files = (kind: 'events' | 'people'): unknown[] => manifest()[kind].blocks.map((b) => unpackJson(fs.readFileSync(path.join(root, dir(), kind, `${b}.json.gz`))))
  const past = (): { events: HistoricalEvent[]; people: PersonRecord[] } => ({ events: files('events').flat() as HistoricalEvent[], people: files('people').flatMap(unpackPeople) })
  const submit = (hours: number, ...commands: { kind: string; params: Record<string, number | string | boolean> }[]): ReturnType<typeof command> =>
    command(env(hours), { json: JSON.stringify({ v: 1, worldId: manifest().worldId, commands, note: 'integration' }) })
  const intact = async (): Promise<void> => expect(await verify(env(0), true)).toMatchObject({ errors: [], warnings: [], lost: [] })

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'aeon-world-'))
    await init(env(0), { seed: 'runner', name: 'Runner', burnInYears: 30, config: { gridLevel: 5 } })
  })
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

  it('begins, grows older with the clock and obeys its owner', async () => {
    expect(manifest()).toMatchObject({ name: 'Runner', seed: 'runner', tick: 120 })
    const { run } = await runCycle(env(3), { trigger: 'schedule' })
    expect([run.status, run.toTick - run.fromTick, run.problems]).toEqual(['ok', 100, []])
    await intact()
    const done = await submit(3, { kind: 'save_snapshot', params: { label: 'Before the drought' } }, { kind: 'set_rainfall', params: { value: 0.7 } }, { kind: 'advance_years', params: { years: 10 } })
    expect([done.run.status, done.run.commands, manifest().tick]).toEqual(['ok', 3, 260])
    const { events, people } = past()
    expect(events.map((e) => e.id)).toEqual(Array.from({ length: manifest().events.nextId - 1 }, (_, i) => i + 1))
    expect(events.some((e) => e.type === 'intervention')).toBe(true)
    expect(people.length).toBeGreaterThan(20)
    await intact()
  })
  it('goes back to an earlier moment and returns with its whole history', async () => {
    const before = past(), { tick } = manifest()
    await restore(env(3), 'Before the drought')
    expect(manifest().tick).toBe(220)
    await runCycle(env(6), { trigger: 'schedule' })
    await intact()
    const back = manifest().snapshots.findLast((s: SnapshotInfo) => s.kind === 'backup')!
    await restore(env(6), back.file)
    const after = past()
    expect(manifest().tick).toBe(tick)
    expect(after.events.slice(0, -1)).toEqual(before.events)
    expect(after.people).toEqual(before.people)
    await intact()
    expect((await runCycle(env(9), { trigger: 'schedule' })).run.status).toBe('ok')
    await intact()
  })
  it('moves to another place with its history and owner log, and shows visitors only what is theirs to see', async () => {
    const file = `${root}.bundle`, site = `${root}-site`
    try {
      const { events, people } = past()
      const log = fs.readFileSync(path.join(root, dir(), 'interventions.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as InterventionLine)
      expect(await exportWorld(env(9), file)).toMatchObject({ complete: true, problems: [] })
      await importWorld(env(9), file, { name: 'Copy', activate: true })
      expect(past()).toEqual({ events, people })
      expect(fs.readFileSync(path.join(root, dir(), 'interventions.jsonl'), 'utf8').trim().split('\n').slice(0, -1).map((l) => JSON.parse(l) as InterventionLine)).toEqual(log)
      await intact()
      publish(root, site)
      expect(walk(site).filter((f) => /quarantine|runner\.json|previous/.test(f.path))).toEqual([])
    } finally { for (const f of [file, site]) fs.rmSync(f, { recursive: true, force: true }) }
  })
})
