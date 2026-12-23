/** The runner's operations. Each one locks the data, works on a staged copy, and commits all of it or nothing. */
import fs from 'node:fs'
import path from 'node:path'
import { TICKS_PER_YEAR } from '../sim/constants.ts'
import type { InterventionLine, RunRecord, WorldManifest } from '../sim/persist/layout.ts'
import type { HistoricalEvent, PersonRecord } from '../sim/types.ts'
import { advanced, applyEnvelope, createWorldIn, randomSeed, type Envelope, type NewWorld } from './commands.ts'
import type { Engine } from './engine.ts'
import { recoverStaging, replaceFile, sha256, Transaction, unpack, writeDurable } from './files.ts'
import { appendInterventions, blockOf, blockPath, mergeIntoBlocks, readBlock, readHighlights, thinHighlights, wasApplied, writeHighlights, type BlockKind } from './history.ts'
import { acquireLock } from './lock.ts'
import {
  adoptWorld, commit, count, findSnapshot, indexEntry, logAction, newWorldId, openWorld, owe, parse, readIndex, readManifest, readRuns, RefusedError, restoreSnapshot, runsWith, setAside, shiftClock, span, stageWorld, takeSnapshot, yearOf,
  type OpenWorld, type Session,
} from './session.ts'
import { advanceWorld, autoSnapshot, checkWorld, isCritical, ticksDue } from './simulate.ts'
import { describeLoss, type Level } from './storage.ts'

export interface Env {
  root: string
  engine: () => Engine | Promise<Engine>
  /** World to act on; the active one when omitted. */
  world?: string
  now?: Date
  by?: string
  budget?: number
  log?: (line: string) => void
  /** Number of the submission. One that was saved already is not applied again. */
  request?: string
  /** Why the attempt before this one failed. That attempt left no other trace. */
  afterFailure?: string
}
export interface Outcome { run: RunRecord; manifest: WorldManifest | null; saved: boolean }

/** The log keeps 400 runs, so one bad run must not fill it. */
const PROBLEMS_KEPT = 25
const newRun = (trigger: RunRecord['trigger'], now: Date): RunRecord => ({
  id: `${now.toISOString().replace(/[-:]|\.\d+/g, '')}-${trigger}`, trigger, startedAt: now.toISOString(), finishedAt: now.toISOString(), status: 'ok', fromTick: 0, toTick: 0,
  events: 0, births: 0, deaths: 0, simSeconds: 0, peakMemoryMb: 0, bytesWritten: 0, commands: 0, problems: [],
})

/** Runs `body` under the lock and commits the worlds it returns, the main one last. A failure leaves the saved state as it was and is added to the run log. */
async function operate(env: Env, command: string, trigger: RunRecord['trigger'], body: (s: Session, run: RunRecord) => OpenWorld[] | Promise<OpenWorld[]>, upkeep?: { maxBlocks: number; force?: Level }): Promise<Outcome> {
  const now = env.now ?? new Date()
  const began = performance.now()
  const lock = acquireLock(env.root, command, now)
  const run = newRun(trigger, now)
  if (env.afterFailure) run.problems.push(`An earlier attempt failed and this one started over: ${env.afterFailure}`)
  const finish = (): void => {
    run.finishedAt = new Date(now.getTime() + performance.now() - began).toISOString()
    run.peakMemoryMb = Math.round(process.resourceUsage().maxRSS / 1024)
    const more = run.problems.length - PROBLEMS_KEPT
    if (more > 0) run.problems.splice(PROBLEMS_KEPT, more, `${more} more; "verify" lists what the world still has`)
  }
  let world = env.world ?? ''
  try {
    const engine = await env.engine()
    if (lock.note) run.problems.push(lock.note)
    const repaired = recoverStaging(env.root)
    if (repaired) run.problems.push(repaired)
    const tx = new Transaction(env.root)
    const s: Session = { tx, engine, index: { schema: 1, active: '', worlds: [] }, open: new Map(), now, by: env.by ?? 'owner', log: env.log ?? (() => {}), budget: env.budget, problems: run.problems, recovered: false, ...(env.request && { request: env.request }) }
    tx.onDamage = (rel, bytes, reason) => setAside(s, rel, bytes, reason)
    s.index = readIndex(tx, run.problems, s)
    world ||= s.index.active
    const saved = await body(s, run)
    finish()
    if (s.recovered) run.status = 'recovered'
    const main = saved.at(-1)
    if (!main) return { run, manifest: null, saved: false }
    for (const o of saved) stageWorld(s, o, o === main ? run : undefined, upkeep)
    commit(s, saved)
    return { run, manifest: main.manifest, saved: true }
  } catch (e) {
    finish()
    run.status = 'failed'
    run.error = (e as Error).message
    logFailure(env, world, run)
    throw e
  } finally { lock.release() }
}

/** Adds a failed run to the log on its own; every other file stays untouched. */
function logFailure(env: Env, world: string, run: RunRecord): void {
  const dir = `worlds/${world}`
  if (!world || !fs.existsSync(path.join(env.root, dir))) return
  try { addToLog(env.root, dir, run) } catch (e) { env.log?.(`The failure could not be logged: ${(e as Error).message}`) }
}
/** A damaged log is left alone: the next run that is saved keeps it for inspection and begins a new one. */
function addToLog(root: string, dir: string, run: RunRecord): void {
  const runs = readRuns(new Transaction(root), dir)
  if (!runs) throw new Error(`${dir}/runs.json is unreadable and was left as it is`)
  replaceFile(path.join(root, dir, 'runs.json'), runsWith(runs, run))
}
/** Tells the run log about a run that failed in every attempt. The workflow throws those away with everything they wrote. */
export function logLostRun(env: Env, o: { trigger: RunRecord['trigger']; reason: string; startedAt?: Date }): void {
  const now = env.now ?? new Date()
  const lock = acquireLock(env.root, 'log-failure', now)
  try {
    const { index, manifests } = status(env.root)
    const m = manifests.find((x) => x.worldId === (env.world || index.active))
    if (!m) throw new RefusedError(`There is no world${env.world ? ` "${env.world}"` : ''} whose run log could be told about it`)
    const run: RunRecord = { ...newRun(o.trigger, o.startedAt ?? now), finishedAt: now.toISOString(), status: 'failed', fromTick: m.tick, toTick: m.tick, error: o.reason }
    addToLog(env.root, `worlds/${m.worldId}`, run)
  } finally { lock.release() }
}
const chosen = (env: Env, s: Session): string => indexEntry(s, env.world ?? s.index.active).id

// ───────────────────────── worlds and time
export const init = (env: Env, o: Omit<NewWorld, 'seed'> & { seed?: string }): Promise<Outcome> =>
  operate(env, 'init', 'init', (s, run) => [createWorldIn(s, { ...o, seed: o.seed?.trim() || randomSeed() }, run)])

export interface CycleOptions { trigger?: 'schedule' | 'manual'; years?: number; maxSeconds?: number }
/**
 * Brings the active world up to the present. Years follow from the real time since the world's own clock, not from the
 * schedule, so missed or late starts lose nothing. The clock advances only by years that were simulated: whatever the
 * limits cut off is owed to the next run. Years asked for by hand come on top of the elapsed time.
 */
export const runCycle = (env: Env, o: CycleOptions = {}): Promise<Outcome> => operate(env, 'run', o.trigger ?? 'manual', (s, run) => {
  const open = openWorld(s, chosen(env, s))
  run.fromTick = run.toTick = open.w.tick
  const { maxYearsPerRun, maxRunSeconds } = open.w.config
  const again = o.years !== undefined && s.request !== undefined && wasApplied(s.tx, open.dir, s.request)
  if (again) s.log('These years were added before, so only the time that has passed since is simulated')
  const asked = o.years === undefined || again ? null : Math.round(o.years * TICKS_PER_YEAR)
  if (asked !== null && asked > maxYearsPerRun * TICKS_PER_YEAR) throw new RefusedError(`One run may add at most ${span(maxYearsPerRun * TICKS_PER_YEAR)} to ${open.w.meta.name}, not ${span(asked)}`)
  if (asked !== null) owe(open, asked)
  const due = asked ?? ticksDue(open, s.now, o.trigger === 'schedule')
  if (due === 0 && !s.recovered) {
    s.log(`${open.w.meta.name} is up to date at year ${count(yearOf(open.w.tick))}; its clock stands at ${open.manifest.clockAt}`)
    return []
  }
  const planned = Math.min(due, Math.round(maxYearsPerRun * TICKS_PER_YEAR))
  s.log(`${open.w.meta.name}, year ${count(yearOf(open.w.tick))}: simulating ${span(planned)}`)
  const done = planned > 0 ? advanceWorld(s, open, planned, o.maxSeconds ?? maxRunSeconds, run) : 0
  shiftClock(open, done)
  if (done < due) {
    run.status = 'partial'
    s.problems.push(`Simulated ${span(done)} of the ${span(due)} due before ${s.stuck ? 'the simulation failed' : `reaching the ${done < planned ? 'time' : 'yearly'} limit`}; the rest is carried to the next runs`)
  }
  // Time that nobody asked for just passes; years asked for by hand are an act of the owner.
  if (asked !== null) logAction(s, open, { kind: 'advance_years', params: { years: asked / TICKS_PER_YEAR } }, { ok: true, text: advanced(open, done, due) }, '')
  checkWorld(s, open)
  if (done > 0) autoSnapshot(s, open)
  return [open]
})

export const command = (env: Env, e: Envelope): Promise<Outcome> => operate(env, 'command', 'command', (s, run) => applyEnvelope(s, e, run))

export const snapshot = (env: Env, name?: string): Promise<Outcome> => operate(env, 'snapshot', 'manual', (s, run) => {
  const o = openWorld(s, chosen(env, s))
  run.fromTick = run.toTick = o.w.tick
  const info = takeSnapshot(s, o, 'named', name?.trim() || `Year ${count(yearOf(o.w.tick))}`)
  s.log(`Saved "${info.label}" (${info.file})`)
  return [o]
})

export const restore = (env: Env, wanted: string): Promise<Outcome> => operate(env, 'restore', 'restore', (s, run) => {
  const o = openWorld(s, chosen(env, s))
  run.fromTick = o.w.tick
  const result = restoreSnapshot(s, o, findSnapshot(o, wanted))
  logAction(s, o, { kind: 'restore_snapshot', params: { snapshot: wanted } }, result, '')
  run.toTick = o.w.tick
  checkWorld(s, o)
  s.log(result.text)
  return [o]
})

export const compact = (env: Env, force?: Level): Promise<Outcome> => operate(env, 'compact', 'manual', (s, run) => {
  const o = openWorld(s, chosen(env, s))
  run.fromTick = run.toTick = o.w.tick
  return [o]
}, { maxBlocks: Infinity, ...(force ? { force } : {}) })

// ───────────────────────── bundles
const allOf = <T extends { id: number }>(s: Session, o: OpenWorld, kind: BlockKind): T[] => o.manifest[kind].blocks.flatMap((b) => readBlock<T>(s.tx, o.dir, kind, b))

/** The owner log as it stands. Lines that cannot be read are reported and left out. */
function readLog(s: Session, o: OpenWorld): InterventionLine[] {
  const lines = (s.tx.read(`${o.dir}/interventions.jsonl`)?.toString('utf8') ?? '').split('\n').filter((l) => l.trim())
  const read = lines.map((l) => parse<InterventionLine>(Buffer.from(l)))
  const bad = read.flatMap((l, i) => (l ? [] : [i + 1]))
  if (bad.length > 0) {
    s.recovered = true
    s.problems.push(`Line ${bad.slice(0, 10).join(', ')}${bad.length > 10 ? ' and others' : ''} of interventions.jsonl cannot be read and is not in the export`)
  }
  return read.filter((l) => l !== null)
}
export interface Exported {
  bytes: number
  name: string
  tick: number
  /** Tick the world should have by its manifest. Later than `tick` when damage forced a return to an older state. */
  expectedTick: number
  /** False when damage kept anything out of the file. */
  complete: boolean
  problems: string[]
  /** What had been lost before. */
  lost: string[]
}
/** Writes the world with its whole recorded history and the owner log to one file. */
export async function exportWorld(env: Env, file: string): Promise<Exported> {
  let out: Omit<Exported, 'problems'> | null = null
  const { run } = await operate(env, 'export', 'manual', async (s) => {
    const o = openWorld(s, chosen(env, s))
    const events = allOf<HistoricalEvent>(s, o, 'events'), people = allOf<PersonRecord>(s, o, 'people')
    const bytes = await s.engine.packBundle({ world: o.w, events, people, log: readLog(s, o), exportedAt: s.now.toISOString() })
    writeDurable(path.resolve(file), bytes)
    out = { bytes: bytes.length, name: o.w.meta.name, tick: o.w.tick, expectedTick: o.manifest.tick, complete: !s.recovered, lost: (o.manifest.lost ?? []).map(describeLoss) }
    return []
  })
  return { ...out!, problems: run.problems }
}

export const importWorld = (env: Env, file: string, o: { name?: string; activate?: boolean } = {}): Promise<Outcome> => operate(env, 'import', 'init', async (s, run) => {
  if (!fs.existsSync(file)) throw new RefusedError(`There is no file ${file}`)
  const b = await s.engine.openBundle(fs.readFileSync(file)).catch((e: Error) => { throw new RefusedError(`${path.basename(file)} was not imported. ${e.message}`) })
  const bad = b.problems.filter(isCritical)
  if (bad.length > 0) throw new RefusedError(`${path.basename(file)} was not imported because its world is inconsistent. ${bad.slice(0, 5).join(' ')}`)
  const { meta } = b.world
  if (o.name?.trim()) meta.name = o.name.trim()
  if (s.index.worlds.some((x) => x.id === meta.id)) {
    meta.parentWorldId = meta.id
    meta.id = newWorldId(s, meta.name, meta.seed)
  }
  const open = adoptWorld(s, b.world, o.activate ?? false)
  run.fromTick = run.toTick = b.world.tick
  mergeIntoBlocks(s.tx, open.dir, 'events', open.manifest.events.blocks, b.events)
  mergeIntoBlocks(s.tx, open.dir, 'people', open.manifest.people.blocks, b.people)
  writeHighlights(s.tx, open.dir, thinHighlights(b.events.filter((e) => e.importance >= 3)))
  appendInterventions(s.tx, open.dir, b.log)
  takeSnapshot(s, open, 'named', 'Imported')
  logAction(s, open, { kind: 'import_world', params: { file: path.basename(file) } }, { ok: true, text: `Imported ${meta.name} at year ${count(yearOf(b.world.tick))}` }, '')
  s.problems.push(...b.problems)
  return [open]
})

// ───────────────────────── checks
export interface VerifyReport {
  worlds: { id: string; name: string; tick: number; files: number }[]
  errors: string[]
  warnings: string[]
  /** History that earlier damage took away. The files are sound without it, but it does not come back. */
  lost: string[]
}
/** Newest blocks opened by a normal check. Older ones were checked when they were written and are opened by `deep`. */
const RECENT_BLOCKS = 12

/** Reads the saved data back from disk. Errors mean damage; warnings are small inconsistencies inside a sound world. */
export async function verify(env: Env, deep = false): Promise<VerifyReport> {
  const report: VerifyReport = { worlds: [], errors: [], warnings: [], lost: [] }
  const engine = await env.engine()
  const lock = acquireLock(env.root, 'verify', env.now ?? new Date())
  try {
    const repaired = recoverStaging(env.root)
    if (repaired) report.warnings.push(repaired)
    const tx = new Transaction(env.root)
    const s: Session = { tx, engine, index: { schema: 1, active: '', worlds: [] }, now: env.now ?? new Date(), by: '', log: env.log ?? (() => {}), budget: undefined, problems: report.errors, recovered: false, open: new Map(), readOnly: true }
    s.index = readIndex(tx, report.errors)
    if (s.index.worlds.length === 0) report.errors.push('There is no world')
    if (s.index.active && !s.index.worlds.some((x) => x.id === s.index.active)) report.errors.push(`The active world "${s.index.active}" is not in the index`)
    for (const entry of s.index.worlds) {
      if (env.world && entry.id !== env.world) continue
      const dir = `worlds/${entry.id}`
      const fail = (text: string): void => { report.errors.push(`${entry.id}: ${text}`) }
      let m: WorldManifest
      try { m = readManifest(s, entry.id) } catch (e) { fail((e as Error).message); continue }
      if (entry.tick !== m.tick) fail(`the index says tick ${entry.tick}, the manifest ${m.tick}`)

      const states = [{ ...m.current, tick: m.tick, open: true }, ...(m.previous ? [{ ...m.previous, open: true }] : []), ...m.snapshots.map((x) => ({ ...x, open: deep }))]
      for (const f of states) {
        const bytes = tx.read(`${dir}/${f.file}`)
        if (!bytes) { fail(`${f.file} is missing`); continue }
        if (sha256(bytes) !== f.sha256) { fail(`${f.file} does not match its checksum`); continue }
        if (!f.open) continue
        try {
          const w = engine.decode(unpack(bytes))
          if (w.tick !== f.tick) fail(`${f.file} holds tick ${w.tick} instead of ${f.tick}`)
          if (f.file === m.current.file) {
            if (w.meta.id !== entry.id) fail(`${f.file} holds world "${w.meta.id}"`)
            if (w.history.nextEventId !== m.events.nextId) fail(`the next event is ${w.history.nextEventId}, the manifest says ${m.events.nextId}`)
            for (const p of engine.validate(w)) (isCritical(p) ? report.errors : report.warnings).push(`${entry.id}: ${p}`)
          }
        } catch (e) { fail(`${f.file} cannot be read: ${(e as Error).message}`) }
      }
      const attempt = (read: () => string | null): void => { try { const fault = read(); if (fault) fail(fault) } catch (e) { fail((e as Error).message) } }
      for (const f of ['runs.json', 'runner.json']) attempt(() => (parse(tx.read(`${dir}/${f}`)) ? null : `${f} is ${tx.exists(`${dir}/${f}`) ? 'unreadable' : 'missing'}`))
      attempt(() => { readHighlights(tx, dir); return null })
      for (const x of m.snapshots) if (x.past?.folder && !tx.exists(`${dir}/${x.past.folder}/events.json.gz`)) fail(`${x.past.folder}, the history of snapshot "${x.label}", is missing`)
      report.lost.push(...(m.lost ?? []).map((x) => `${entry.id}: ${describeLoss(x)}`))
      for (const kind of ['events', 'people'] as const) {
        const blocks = m[kind].blocks
        for (const missing of blocks.filter((b) => !tx.exists(blockPath(dir, kind, b)))) fail(`${kind} block ${missing} is missing`)
        for (const block of deep ? blocks : blocks.slice(-RECENT_BLOCKS)) {
          if (!tx.exists(blockPath(dir, kind, block))) continue
          attempt(() => {
            const fault = blockFault(kind, block, readBlock(tx, dir, kind, block), m)
            return fault && `${kind} block ${block} ${fault}`
          })
        }
      }
      report.worlds.push({ id: entry.id, name: m.name, tick: m.tick, files: tx.list(`${dir}/`).length })
    }
  } finally { lock.release() }
  return report
}
function blockFault(kind: BlockKind, block: number, items: { id: number }[], m: WorldManifest): string | null {
  let last = -1
  for (const x of items) {
    if (blockOf(kind, x.id) !== block) return `holds entry ${x.id}, which belongs elsewhere`
    if (x.id <= last) return `lists entry ${x.id} after ${last}`
    if (kind === 'events' ? (x as HistoricalEvent).id >= m.events.nextId || (x as HistoricalEvent).tick > m.tick : (x as PersonRecord).died > m.tick) return `holds entry ${x.id} from after the present`
    last = x.id
  }
  return null
}

// ───────────────────────── reading and publishing
export interface Status { index: Session['index']; manifests: WorldManifest[]; lastRuns: Record<string, RunRecord | undefined> }
export function status(root: string): Status {
  const tx = new Transaction(root)
  const index = readIndex(tx, [])
  const manifests = index.worlds.map((x) => parse<WorldManifest>(tx.read(`worlds/${x.id}/manifest.json`))).filter((m) => m !== null)
  return { index, manifests, lastRuns: Object.fromEntries(manifests.map((m) => [m.worldId, readRuns(tx, `worlds/${m.worldId}`)?.at(-1)])) }
}

/** Copies what the website reads. Locks, damaged files, archives no snapshot needs and the runner's own notes stay behind. */
export function publish(root: string, out: string, log: (line: string) => void = () => {}): { files: number; bytes: number } {
  const from = path.resolve(root), to = path.resolve(out)
  if (`${to}/`.startsWith(`${from}/`) || `${from}/`.startsWith(`${to}/`)) throw new RefusedError(`The site folder ${out} and the data folder ${root} must not contain each other`)
  const lock = acquireLock(root, 'publish', new Date())
  try {
    const repaired = recoverStaging(root)
    if (repaired) log(repaired)
    const { index, manifests } = status(root)
    if (index.worlds.length === 0) throw new RefusedError('There is no world to publish')
    if (manifests.length < index.worlds.length) throw new Error('A world has no readable manifest; "run" rebuilds it')
    fs.rmSync(path.join(to, 'worlds'), { recursive: true, force: true })
    let files = 0, bytes = 0
    const copy = (rel: string, required = true): void => {
      const source = path.join(from, rel), target = path.join(to, rel)
      if (!fs.existsSync(source)) {
        if (required) throw new Error(`${rel} is listed but missing; run "verify"`)
        return
      }
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.copyFileSync(source, target)
      files++
      bytes += fs.statSync(target).size
    }
    for (const m of manifests) {
      const dir = `worlds/${m.worldId}`
      for (const f of [m.current.file, ...m.snapshots.map((x) => x.file)]) copy(`${dir}/${f}`)
      // A snapshot of a timeline that was left is replayed with that timeline's own history.
      for (const folder of new Set(m.snapshots.map((x) => x.past?.folder))) if (folder) for (const kind of ['events', 'people']) copy(`${dir}/${folder}/${kind}.json.gz`, false)
      for (const kind of ['events', 'people'] as const) for (const b of m[kind].blocks) copy(blockPath(dir, kind, b))
      for (const f of ['highlights.json.gz', 'interventions.jsonl', 'runs.json']) copy(`${dir}/${f}`, false)
      copy(`${dir}/manifest.json`)
    }
    copy('index.json')
    return { files, bytes }
  } finally { lock.release() }
}
