/** One command's view of the data directory: the index, the opened worlds, and how they are loaded and saved. */
import path from 'node:path'
import fs from 'node:fs'
import { ENGINE_VERSION, SCHEMA_VERSION, TICKS_PER_YEAR } from '../sim/constants.ts'
import { emitEvent } from '../sim/history/log.ts'
import type { RunRecord, SnapshotInfo, WorldIndex, WorldManifest } from '../sim/persist/layout.ts'
import type { GodCommand, HistoricalEvent, Intervention, World } from '../sim/types.ts'
import type { Engine } from './engine.ts'
import { pack, packJson, plainJson, prettyJson, sha256, Transaction, unpack, writeDurable } from './files.ts'
import {
  appendInterventions, mergeIntoBlocks, NO_COMPACTION, readHighlights, thinHighlights, trimHistory, updateConsequences, writeHighlights, type CompactionCursor,
} from './history.ts'
import { DEFAULT_BUDGET, manageStorage, type Level } from './storage.ts'

export const CYCLE_MS = 3 * 3600_000
const RUNS_KEPT = 400
const QUARANTINE_KEPT = 5

/** The request itself is at fault: repeating it cannot help. The CLI exits with status 2. */
export class RefusedError extends Error {}

export interface Session {
  tx: Transaction
  engine: Engine
  index: WorldIndex
  now: Date
  by: string
  log: (line: string) => void
  budget: number | undefined
  /** Repairs and oddities met on the way. They end up in the run record. */
  problems: string[]
  recovered: boolean
}
/** Bookkeeping that only the runner needs; kept in worlds/<id>/runner.json. */
interface RunnerState { schema: 1; restores: { at: string; tick: number }[]; compaction: CompactionCursor }

export interface OpenWorld {
  id: string
  dir: string
  w: World
  manifest: WorldManifest
  state: RunnerState
  /** The verified file this world came from. It becomes `previous` when the world is saved. */
  source: { bytes: Buffer; tick: number } | null
  /** Saved events that may still gain consequences, with the number they had when last written. */
  watched: { event: HistoricalEvent; written: number }[]
  /** Packed form of `w`, valid until the world changes. */
  packed: Buffer | null
}

export const yearOf = (tick: number): number => Math.floor(tick / TICKS_PER_YEAR)
export const count = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+$)/g, ',')
/** "25 years", "1 year", "2.5 years" */
export function span(ticks: number): string {
  const years = ticks / TICKS_PER_YEAR
  return `${Number.isInteger(years) ? count(years) : years.toFixed(2).replace(/0$/, '')} ${years === 1 ? 'year' : 'years'}`
}
/** Simulated years per second of computing, with a decimal while it is slow. */
export const speed = (ticks: number, seconds: number): string => {
  const rate = ticks / TICKS_PER_YEAR / Math.max(seconds, 0.001)
  return `${rate < 10 ? rate.toFixed(1) : count(rate)} years per second`
}
const stamp = (d: Date): string => d.toISOString().replace(/[-:]|\.\d+/g, '')
const worldDir = (id: string): string => `worlds/${id}`
const livingCivs = (w: World): number => w.civs.filter((c) => c.endedTick < 0).length
/** Null for files that are missing or are not JSON. */
export const parse = <T>(bytes: Buffer | null): T | null => {
  if (!bytes) return null
  try { return JSON.parse(bytes.toString('utf8')) as T } catch { return null }
}

// ───────────────────────── index
export function readIndex(tx: Transaction, problems: string[]): WorldIndex {
  const bytes = tx.read('index.json')
  const index = parse<WorldIndex>(bytes)
  if (index?.schema === 1 && Array.isArray(index.worlds)) return index
  const manifests = tx.list('worlds/').filter((f) => /^worlds\/[^/]+\/manifest\.json$/.test(f)).map((f) => parse<WorldManifest>(tx.read(f))).filter((m) => m !== null)
  if (!bytes && tx.list('worlds/').length === 0) return { schema: 1, active: '', worlds: [] }
  if (manifests.length === 0) throw new Error(`index.json is ${bytes ? 'unreadable' : 'missing'} and no world manifest is left to rebuild it from`)
  manifests.sort((a, b) => (a.lastSuccessAt < b.lastSuccessAt ? 1 : -1))
  problems.push(`index.json was ${bytes ? 'unreadable' : 'missing'} and has been rebuilt from ${manifests.length} world manifest(s)`)
  return {
    schema: 1, active: manifests[0]!.worldId,
    worlds: manifests.map((m) => ({ id: m.worldId, name: m.name, seed: m.seed, tick: m.tick, population: m.population, updatedAt: m.lastSuccessAt, archived: false })),
  }
}
export function indexEntry(s: Session, id: string): WorldIndex['worlds'][number] {
  const entry = s.index.worlds.find((x) => x.id === id)
  if (!entry) throw new RefusedError(id ? `There is no world "${id}". Known: ${s.index.worlds.map((x) => x.id).join(', ') || 'none'}` : 'There is no world yet. Create one with "init"')
  return entry
}
/** Short, readable and unique: "aeon-7f3a9c". */
export function newWorldId(s: Session, name: string, seed: string): string {
  const base = `${name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'world'}-${sha256(Buffer.from(seed)).slice(0, 6)}`
  let id = base
  for (let n = 2; s.index.worlds.some((x) => x.id === id); n++) id = `${base}-${n}`
  return id
}

// ───────────────────────── opening
const onTimeline = (state: RunnerState, s: SnapshotInfo): boolean => state.restores.every((r) => r.at < s.savedAt || s.tick <= r.tick)

/** Keeps a damaged file for inspection. Written at once: even a run that fails afterwards must not lose the evidence. */
function quarantine(s: Session, id: string, file: string, bytes: Buffer): string {
  const rel = `quarantine/${id}/${sha256(bytes).slice(0, 12)}-${path.basename(file)}`
  if (!s.tx.exists(rel)) writeDurable(path.join(s.tx.root, rel), bytes)
  const all = s.tx.list(`quarantine/${id}/`)
  const age = (f: string): number => fs.statSync(path.join(s.tx.root, f), { throwIfNoEntry: false })?.mtimeMs ?? 0
  for (const old of all.filter((f) => f !== rel).sort((a, b) => age(b) - age(a)).slice(QUARANTINE_KEPT - 1)) s.tx.remove(old)
  return rel
}

/** Reads a saved world, checking the checksum when one is known. Returns the reason instead when it is not usable. */
function tryState(s: Session, rel: string, sum: string | null): { w: World; bytes: Buffer } | string {
  const bytes = s.tx.read(rel)
  if (!bytes) return 'is missing'
  if (sum !== null && sha256(bytes) !== sum) return 'does not match its checksum'
  try { return { w: s.engine.decode(unpack(bytes)), bytes } } catch (e) { return `cannot be read (${(e as Error).message})` }
}

/** Rebuilds a lost manifest from the files themselves. Slow, but only ever needed after damage. */
function rebuildManifest(s: Session, id: string, seen: string): WorldManifest {
  const dir = worldDir(id)
  for (const file of ['current.aeon.gz', 'previous.aeon.gz']) {
    const found = tryState(s, `${dir}/${file}`, null)
    if (typeof found === 'string') continue
    const m = newManifest(found.w, s.now)
    m.current = { file, bytes: found.bytes.length, sha256: sha256(found.bytes) }
    m.tick = found.w.tick
    m.population = found.w.people.count
    for (const kind of ['events', 'people'] as const) {
      m[kind].blocks = s.tx.list(`${dir}/${kind}/`).map((f) => Number(path.basename(f, '.json.gz'))).filter(Number.isInteger).sort((a, b) => a - b)
    }
    for (const f of s.tx.list(`${dir}/snapshots/`)) {
      const snap = tryState(s, f, null)
      if (typeof snap === 'string') continue
      const [, kind = 'auto'] = /^(auto|named|backup)-/.exec(path.basename(f)) ?? []
      m.snapshots.push({
        file: f.slice(dir.length + 1), tick: snap.w.tick, bytes: snap.bytes.length, sha256: sha256(snap.bytes), kind: kind as SnapshotInfo['kind'], label: `Year ${count(yearOf(snap.w.tick))} (recovered)`,
        population: snap.w.people.count, civs: livingCivs(snap.w), savedAt: fs.statSync(path.join(s.tx.root, f)).mtime.toISOString(),
      })
    }
    const good = (parse<RunRecord[]>(s.tx.read(`${dir}/runs.json`)) ?? []).filter((r) => r.status !== 'failed')
    m.sequence = good.length
    m.clockAt = m.lastSuccessAt = good.at(-1)?.finishedAt ?? s.now.toISOString()
    s.problems.push(`The manifest of ${id} was ${seen} and has been rebuilt from its files`)
    return m
  }
  throw new Error(`The manifest of ${id} is ${seen} and no saved state can be read either`)
}

export function readManifest(s: Session, id: string): WorldManifest {
  const bytes = s.tx.read(`${worldDir(id)}/manifest.json`)
  const m = parse<WorldManifest>(bytes)
  if (m?.schema === 1 && m.worldId === id && m.current && Array.isArray(m.snapshots)) {
    if (m.schemaVersion > SCHEMA_VERSION) throw new RefusedError(`World ${id} was saved by engine ${m.engineVersion} (schema ${m.schemaVersion}), but this engine reads schemas up to ${SCHEMA_VERSION}`)
    return m
  }
  s.recovered = true
  return rebuildManifest(s, id, bytes ? 'unreadable' : 'missing')
}

/** Loads a world from the newest file that is intact: current, then previous, then snapshots. Damage is recorded, never hidden. */
export function openWorld(s: Session, id: string): OpenWorld {
  indexEntry(s, id)
  const dir = worldDir(id)
  const manifest = readManifest(s, id)
  const state = parse<RunnerState>(s.tx.read(`${dir}/runner.json`)) ?? { schema: 1, restores: [], compaction: { ...NO_COMPACTION } }
  const candidates = [{ ...manifest.current, what: 'The current state' }]
  if (manifest.previous) candidates.push({ ...manifest.previous, what: 'The previous state' })
  for (const x of manifest.snapshots.filter((x) => x.tick <= manifest.tick && onTimeline(state, x)).sort((a, b) => b.tick - a.tick || (a.savedAt < b.savedAt ? 1 : -1))) candidates.push({ ...x, what: `Snapshot "${x.label}"` })

  const faults: string[] = []
  for (const c of candidates) {
    const found = tryState(s, `${dir}/${c.file}`, c.sha256)
    if (typeof found === 'string') {
      const bytes = s.tx.read(`${dir}/${c.file}`)
      faults.push(`${c.what} (${c.file}) ${found}${bytes ? `; the damaged file is kept as ${quarantine(s, id, c.file, bytes)}` : ''}`)
      continue
    }
    const o: OpenWorld = { id, dir, w: found.w, manifest, state, source: { bytes: found.bytes, tick: found.w.tick }, watched: [], packed: null }
    if (faults.length > 0) {
      s.recovered = true
      s.problems.push(...faults, `Continued from ${c.what.charAt(0).toLowerCase()}${c.what.slice(1)} at year ${count(yearOf(o.w.tick))}`)
      manifest.snapshots = manifest.snapshots.filter((x) => s.tx.exists(`${dir}/${x.file}`))
      o.w.meta.name = manifest.name
      const gone = rewind(s, o, 'recovery').filter((e) => e.type === 'intervention')
      if (gone.length > 0) s.problems.push(`Lost with the damaged state, to be repeated by the owner if still wanted: ${gone.map((e) => e.title).join('; ')}`)
      const lost = manifest.tick - o.w.tick
      if (lost > 0) {
        owe(o, lost)
        s.problems.push(`The last ${span(lost)} are missing and will be simulated again`)
      }
    }
    watch(o)
    return o
  }
  throw new Error(`World ${id} has no readable state left. ${faults.join('. ')}`)
}

// ───────────────────────── a world's clock
/** Moves the clock back so that later runs owe these ticks. */
export function owe(o: OpenWorld, ticks: number): void { shiftClock(o, -ticks) }
export function shiftClock(o: OpenWorld, ticks: number): void {
  const ms = (ticks / TICKS_PER_YEAR / o.w.config.yearsPerCycle) * CYCLE_MS
  o.manifest.clockAt = new Date(Date.parse(o.manifest.clockAt) + ms).toISOString()
}

// ───────────────────────── new worlds
function newManifest(w: World, now: Date): WorldManifest {
  const at = now.toISOString()
  return {
    schema: 1, worldId: w.meta.id, name: w.meta.name, seed: w.meta.seed, engineVersion: ENGINE_VERSION, schemaVersion: SCHEMA_VERSION, sequence: 0, tick: w.tick, population: w.people.count,
    current: { file: 'current.aeon.gz', bytes: 0, sha256: '' }, previous: null, snapshots: [], events: { nextId: w.history.nextEventId, blocks: [], oldestFullBlock: 0 }, people: { blocks: [] },
    lastSuccessAt: at, clockAt: at, yearsPerCycle: w.config.yearsPerCycle, nextRunExpectedAt: at, storage: { bytes: 0, budgetBytes: DEFAULT_BUDGET, level: 'ok', notes: [] },
  }
}
/** Registers a world that has no files yet. It becomes active only when there is no active world or when asked. */
export function adoptWorld(s: Session, w: World, activate: boolean): OpenWorld {
  const { id, name, seed } = w.meta
  if (s.index.worlds.some((x) => x.id === id)) throw new RefusedError(`World "${id}" already exists`)
  s.index.worlds.push({ id, name, seed, tick: w.tick, population: w.people.count, updatedAt: s.now.toISOString(), archived: false })
  if (activate || !s.index.active) s.index.active = id
  return { id, dir: worldDir(id), w, manifest: newManifest(w, s.now), state: { schema: 1, restores: [], compaction: { ...NO_COMPACTION } }, source: null, watched: [], packed: null }
}

// ───────────────────────── history
/** Notes how many consequences each recent event has, to notice later which ones have grown. */
export const watch = (o: OpenWorld): void => { o.watched = o.w.history.recent.map((event) => ({ event, written: event.consequences.length })) }

/** Moves everything the engine has recorded since the last call into the saved blocks. */
export function flushHistory(s: Session, o: OpenWorld): void {
  const { tx } = s
  const h = o.w.history
  const { pending, pendingDead } = h
  h.pending = []
  h.pendingDead = []
  const m = o.manifest
  if (pending.length > 0) mergeIntoBlocks(tx, o.dir, 'events', m.events.blocks, pending)
  if (pendingDead.length > 0) mergeIntoBlocks(tx, o.dir, 'people', m.people.blocks, pendingDead)
  m.events.nextId = h.nextEventId
  // Events of earlier runs may have led to something since.
  const grown = o.watched.filter((x) => x.event.consequences.length !== x.written).map((x) => x.event)
  if (grown.length > 0) updateConsequences(tx, o.dir, m.events.blocks, grown)
  const notable = [...grown, ...pending].filter((e) => e.importance >= 3)
  if (notable.length > 0) {
    const all = new Map(readHighlights(tx, o.dir).map((e) => [e.id, e]))
    for (const e of notable) if (all.has(e.id) || !grown.includes(e)) all.set(e.id, e)
    writeHighlights(tx, o.dir, thinHighlights([...all.values()].sort((a, b) => a.id - b.id)))
  }
  watch(o)
}

/** Takes history back to the world's present state. What came later is archived, so blocks never tell two stories at once, and its events are returned. */
function rewind(s: Session, o: OpenWorld, why: 'recovery' | 'restore'): HistoricalEvent[] {
  const { tx } = s
  const m = o.manifest
  const cut = trimHistory(tx, o.dir, o.w, { events: m.events.blocks, people: m.people.blocks })
  m.events.blocks = cut.eventBlocks
  m.people.blocks = cut.peopleBlocks
  m.events.oldestFullBlock = Math.min(m.events.oldestFullBlock, (cut.eventBlocks.at(-1) ?? -1) + 1)
  m.events.nextId = o.w.history.nextEventId
  writeHighlights(tx, o.dir, readHighlights(tx, o.dir).filter((e) => e.id < o.w.history.nextEventId))
  // Consequences written after this moment have not happened yet.
  updateConsequences(tx, o.dir, m.events.blocks, o.w.history.recent)
  const at = `${o.dir}/archive/${stamp(s.now)}-${why}-year-${yearOf(o.w.tick)}`
  if (cut.events.length > 0) tx.write(`${at}/events.json.gz`, packJson(cut.events))
  if (cut.people.length > 0) tx.write(`${at}/people.json.gz`, packJson(cut.people))
  return cut.events
}

// ───────────────────────── snapshots
function packed(s: Session, o: OpenWorld): Buffer {
  flushHistory(s, o)
  o.packed ??= pack(s.engine.encode(o.w))
  return o.packed
}
export function takeSnapshot(s: Session, o: OpenWorld, kind: SnapshotInfo['kind'], label: string): SnapshotInfo {
  const bytes = packed(s, o)
  const base = `snapshots/${kind}-${String(o.w.tick).padStart(7, '0')}`
  let file = `${base}.aeon.gz`
  for (let n = 2; s.tx.exists(`${o.dir}/${file}`); n++) file = `${base}-${n}.aeon.gz`
  s.tx.write(`${o.dir}/${file}`, bytes)
  const info: SnapshotInfo = { file, tick: o.w.tick, bytes: bytes.length, sha256: sha256(bytes), kind, label, population: o.w.people.count, civs: livingCivs(o.w), savedAt: s.now.toISOString() }
  o.manifest.snapshots.push(info)
  return info
}
/** Finds a snapshot by file name or label, or, unless `exact`, by year ("year 1200" or "1200": the newest one at or before it). */
export function findSnapshot(o: OpenWorld, wanted: string, exact = false): SnapshotInfo {
  const q = wanted.trim().toLowerCase()
  const list = o.manifest.snapshots
  const named = list.findLast((x) => [x.file, path.basename(x.file), path.basename(x.file, '.aeon.gz'), x.label].some((v) => v.toLowerCase() === q))
  if (named) return named
  const year = exact ? undefined : /^(?:year )?([\d,]+)$/.exec(q)?.[1]?.replaceAll(',', '')
  const near = year === undefined ? undefined : list.filter((x) => yearOf(x.tick) <= Number(year) && onTimeline(o.state, x)).sort((a, b) => b.tick - a.tick)[0]
  if (near) return near
  throw new RefusedError(`No snapshot matches "${wanted}". Available: ${list.map((x) => `${path.basename(x.file, '.aeon.gz')} (${x.label})`).join(', ') || 'none'}`)
}

/** Returns the world to a snapshot. The state being left is kept as a backup, and later history goes to the archive. */
export function restoreSnapshot(s: Session, o: OpenWorld, info: SnapshotInfo): string {
  const found = tryState(s, `${o.dir}/${info.file}`, info.sha256)
  if (typeof found === 'string') throw new Error(`Snapshot "${info.label}" (${info.file}) ${found}`)
  const left = o.w.tick
  const backup = takeSnapshot(s, o, 'backup', `Before returning to year ${count(yearOf(info.tick))}`)
  const { name } = o.w.meta
  o.w = found.w
  o.w.meta.name = name
  o.packed = null
  o.source = { bytes: found.bytes, tick: found.w.tick }
  rewind(s, o, 'restore')
  o.state.restores.push({ at: s.now.toISOString(), tick: info.tick })
  o.manifest.snapshots = o.manifest.snapshots.filter((x) => {
    if (x.tick <= info.tick || x.kind !== 'auto') return true
    s.tx.remove(`${o.dir}/${x.file}`)
    return false
  }).map((x) => (x.kind === 'named' && x.tick > info.tick && !x.label.endsWith('(earlier timeline)') ? { ...x, label: `${x.label} (earlier timeline)` } : x))
  watch(o)
  const text = `Returned from year ${count(yearOf(left))} to year ${count(yearOf(info.tick))} (${info.label})`
  emitEvent(o.w, {
    type: 'intervention', importance: 3, title: `The world returned to year ${count(yearOf(info.tick))}`,
    description: `The owner of this world took it back from year ${count(yearOf(left))} to year ${count(yearOf(info.tick))}. The years in between are kept in an archive but no longer happened here.`,
    cause: "The will of the world's owner, from outside the simulation", data: { fromYear: yearOf(left), toYear: yearOf(info.tick), backup: backup.label },
  })
  return text
}

// ───────────────────────── owner log
/** Adds an action to the permanent log and, for actions of the runner itself, to the world's own list. */
export function logAction(s: Session, o: OpenWorld, command: GodCommand, result: { ok: boolean; text: string }, note: string, engineLogged = false): void {
  if (!engineLogged) {
    const entry: Intervention = { id: (o.w.interventions.at(-1)?.id ?? 0) + 1, tick: o.w.tick, command, by: s.by, result: result.text, ok: result.ok, eventId: 0 }
    o.w.interventions.push(entry)
    o.packed = null
  }
  appendInterventions(s.tx, o.dir, [{ at: s.now.toISOString(), tick: o.w.tick, by: s.by, kind: command.kind, params: command.params, ok: result.ok, result: result.text, note }])
}

// ───────────────────────── saving
export const readRuns = (tx: Transaction, dir: string): RunRecord[] => parse<RunRecord[]>(tx.read(`${dir}/runs.json`)) ?? []
export const runsWith = (runs: RunRecord[], run: RunRecord): Buffer => plainJson([...runs, run].slice(-RUNS_KEPT))

/** Stages the whole world: state, history, snapshots, storage upkeep, manifest and index. Nothing is visible until the commit. */
export function stageWorld(s: Session, o: OpenWorld, run?: RunRecord, upkeep?: { maxBlocks: number; force?: Level }): void {
  const { tx } = s
  const m = o.manifest
  const bytes = packed(s, o)
  const at = s.now.toISOString()
  if (o.source && !o.source.bytes.equals(bytes)) {
    tx.write(`${o.dir}/previous.aeon.gz`, o.source.bytes)
    m.previous = { file: 'previous.aeon.gz', bytes: o.source.bytes.length, sha256: sha256(o.source.bytes), tick: o.source.tick }
  }
  tx.write(`${o.dir}/current.aeon.gz`, bytes)
  Object.assign(m, {
    name: o.w.meta.name, seed: o.w.meta.seed, engineVersion: ENGINE_VERSION, schemaVersion: SCHEMA_VERSION, sequence: m.sequence + 1, tick: o.w.tick, population: o.w.people.count,
    current: { file: 'current.aeon.gz', bytes: bytes.length, sha256: sha256(bytes) }, lastSuccessAt: at, yearsPerCycle: o.w.config.yearsPerCycle, nextRunExpectedAt: new Date(s.now.getTime() + CYCLE_MS).toISOString(),
  } satisfies Partial<WorldManifest>)
  manageStorage({ tx, dir: o.dir, w: o.w, manifest: m, cursor: o.state.compaction, budget: s.budget ?? m.storage.budgetBytes }, upkeep?.maxBlocks, upkeep?.force)
  tx.write(`${o.dir}/runner.json`, prettyJson(o.state))
  if (run) {
    run.bytesWritten = tx.stagedBytes()
    tx.write(`${o.dir}/runs.json`, runsWith(readRuns(tx, o.dir), run))
  }
  Object.assign(indexEntry(s, o.id), { name: o.w.meta.name, tick: o.w.tick, population: o.w.people.count, updatedAt: at })
  tx.write('index.json', prettyJson(s.index))
  tx.write(`${o.dir}/manifest.json`, plainJson(m))
  o.source = { bytes, tick: o.w.tick }
}

/** Commits everything staged, after proving that each saved world can be read back from the staged file. */
export function commit(s: Session, saved: readonly OpenWorld[]): void {
  const last = saved.at(-1)
  s.tx.commit(last ? `${last.dir}/manifest.json` : 'index.json', (readBack) => {
    for (const o of saved) {
      const w = s.engine.decode(unpack(readBack(`${o.dir}/current.aeon.gz`)))
      if (w.tick !== o.w.tick || w.people.count !== o.w.people.count || w.history.nextEventId !== o.w.history.nextEventId) {
        throw new Error(`The staged copy of ${o.id} reads back as year ${yearOf(w.tick)} with ${w.people.count} people instead of year ${yearOf(o.w.tick)} with ${o.w.people.count}; the saved state was left alone`)
      }
    }
  })
}
