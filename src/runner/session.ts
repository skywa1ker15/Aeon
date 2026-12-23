/** One command's view of the data directory: the index, the opened worlds, and how they are loaded and saved. */
import path from 'node:path'
import fs from 'node:fs'
import { ENGINE_VERSION, SCHEMA_VERSION, TICKS_PER_YEAR } from '../sim/constants.ts'
import { emitEvent } from '../sim/history/log.ts'
import type { AbandonedPast, LostHistory, RunRecord, SnapshotInfo, WorldIndex, WorldManifest } from '../sim/persist/layout.ts'
import type { GodCommand, HistoricalEvent, Intervention, World } from '../sim/types.ts'
import type { Engine } from './engine.ts'
import { pack, packJson, plainJson, prettyJson, sha256, Transaction, unpack, writeDurable } from './files.ts'
import {
  appendInterventions, ARCHIVE_FILES, blockOf, blockPath, blockSpan, contradictedFrom, cutHistory, dropBlock, joined, mergeIntoBlocks, NO_COMPACTION, readArchive, readHighlights, readInterventions, rebuildHighlights, thinHighlights, updateConsequences,
  writeArchive, writeBlock, writeHighlights, type BlockKind, type CompactionCursor, type Past,
} from './history.ts'
import { DEFAULT_BUDGET, manageStorage, type Level } from './storage.ts'

export const CYCLE_MS = 3 * 3600_000
const RUNS_KEPT = 400
/** Damaged world states kept per world. Damaged history is never thinned: no other copy of it exists here. */
const QUARANTINE_KEPT = 5
/** Snapshots searched for the events of a lost block. */
const WITNESSES = 6
const EARLIER = ' (earlier timeline)'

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
  /** Worlds opened so far, for the repair of their files. */
  open: Map<string, OpenWorld>
  /** True for checks: they report damage and leave every file as it is. */
  readOnly?: boolean
  /** True when the simulation could not get past some season and the world was left standing before it. */
  stuck?: boolean
  /** Number of the submission being applied; the same when it is sent again. */
  request?: string
}
/** Bookkeeping that only the runner needs; kept in worlds/<id>/runner.json. */
interface RunnerState {
  schema: 1
  /** Returns to a snapshot made before snapshots recorded their own `past`. */
  restores: { at: string; tick: number }[]
  compaction: CompactionCursor
  /** Second copy of what only the manifest knows, for the day it has to be rebuilt. */
  spare?: { pasts: Record<string, AbandonedPast>; lost: LostHistory[] }
}
const newState = (): RunnerState => ({ schema: 1, restores: [], compaction: { ...NO_COMPACTION } })

export interface OpenWorld {
  id: string
  dir: string
  w: World
  manifest: WorldManifest
  state: RunnerState
  /** The saved run log, newest last. */
  runs: RunRecord[]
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
/** With a session, a damaged index is also kept for inspection and the run counts as a recovery. */
export function readIndex(tx: Transaction, problems: string[], s?: Session): WorldIndex {
  const bytes = tx.read('index.json')
  const index = parse<WorldIndex>(bytes)
  if (index?.schema === 1 && Array.isArray(index.worlds)) return index
  const files = tx.list('worlds/')
  const manifests = files.filter((f) => /^worlds\/[^/]+\/manifest\.json$/.test(f)).map((f) => parse<WorldManifest>(tx.read(f))).filter((m) => m?.schema === 1 && typeof m.worldId === 'string') as WorldManifest[]
  if (!bytes && files.length === 0) return { schema: 1, active: '', worlds: [] }
  if (manifests.length === 0) throw new Error(`index.json is ${bytes ? 'unreadable' : 'missing'} and no world manifest is left to rebuild it from`)
  manifests.sort((a, b) => (a.lastSuccessAt < b.lastSuccessAt ? 1 : -1))
  if (s) s.recovered = true
  const kept = s && bytes ? keptAs(quarantine(s, 'index', 'index.json', bytes)) : ''
  problems.push(`index.json was ${bytes ? 'unreadable' : 'missing'}${kept} and has been rebuilt from ${manifests.length} world manifest(s). ${manifests.length > 1 ? 'Which world was active and which were archived is not known: the one saved last is active, and none is archived' : 'Its world is active'}`)
  for (const id of new Set(files.map((f) => f.split('/')[1]!))) if (!manifests.some((m) => m.worldId === id)) problems.push(`The world ${id} has no readable manifest either and is no longer listed. Its files under ${worldDir(id)} were left as they are`)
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
const onTimeline = (state: RunnerState, s: SnapshotInfo): boolean => !s.past && state.restores.every((r) => r.at < s.savedAt || s.tick <= r.tick)

/** Keeps a damaged file for inspection. Written at once: even a run that fails afterwards must not lose the evidence. */
function quarantine(s: Session, id: string, file: string, bytes: Buffer): string {
  const rel = `quarantine/${id}/${sha256(bytes).slice(0, 12)}-${path.basename(file)}`
  if (s.readOnly) return ''
  if (!s.tx.exists(rel)) writeDurable(path.join(s.tx.root, rel), bytes)
  const all = s.tx.list(`quarantine/${id}/`)
  const age = (f: string): number => fs.statSync(path.join(s.tx.root, f), { throwIfNoEntry: false })?.mtimeMs ?? 0
  for (const old of all.filter((f) => f !== rel && f.endsWith('.aeon.gz')).sort((a, b) => age(b) - age(a)).slice(QUARANTINE_KEPT - 1)) s.tx.remove(old)
  return rel
}

const keptAs = (rel: string): string => (rel ? ` (kept as ${rel})` : '')

/** Reads one of the runner's own files. Null when there is none to read; that is reported when the file should be there, and a damaged one is kept. */
function readOwn<T>(s: Session, m: WorldManifest, file: string, valid: (x: T) => boolean, effect: string): T | null {
  const bytes = s.tx.read(`${worldDir(m.worldId)}/${file}`)
  const data = parse<T>(bytes)
  if (data !== null && typeof data === 'object' && valid(data)) return data
  // Every successful run writes these files.
  if (bytes || m.sequence > 0) {
    s.recovered = true
    s.problems.push(`${file} of ${m.worldId} is ${bytes ? `unreadable${keptAs(quarantine(s, m.worldId, file, bytes))}` : 'missing'}. ${effect}`)
  }
  return null
}

/** Events of a lost block that other files still hold: snapshots taken in or right after its time, the highlights, and the world itself. The later source has the more complete list of consequences. */
function stillKnown(s: Session, o: OpenWorld, from: number, to: number): HistoricalEvent[] {
  const known = new Map<number, HistoricalEvent>()
  const note = (list: readonly HistoricalEvent[]): void => { for (const e of list) if (e.id >= from && e.id <= to) known.set(e.id, e) }
  const later = o.manifest.snapshots.filter((x) => onTimeline(o.state, x)).map((x) => ({ ...x, end: endOf(s, o, x) ?? 0 })).filter((x) => x.end > from).sort((a, b) => a.end - b.end)
  const last = later.findIndex((x) => x.end > to)
  for (const x of later.slice(0, last < 0 ? later.length : last + 1).slice(-WITNESSES)) {
    const found = tryState(s, `${o.dir}/${x.file}`, x.sha256)
    if (typeof found !== 'string') note(found.w.history.recent)
  }
  note(readHighlights(s.tx, o.dir))
  note(o.w.history.recent)
  return [...known.values()].sort((a, b) => a.id - b.id)
}

/** Notes for good that the file of a block is gone, and puts in its place the events that other files still hold. */
function loseBlock(s: Session, o: OpenWorld, kind: BlockKind, block: number, reason: string, kept = ''): HistoricalEvent[] {
  const { manifest: m } = o
  const [from, end] = blockSpan(kind, block)
  const to = Math.min(end, (kind === 'events' ? m.events.nextId : o.w.people.nextId) - 1)
  const known = kind === 'events' ? stillKnown(s, o, from, to) : []
  if (known.length > 0) {
    writeBlock(s.tx, o.dir, kind, block, known)
    writeHighlights(s.tx, o.dir, thinHighlights(joined(known.filter((e) => e.importance >= 3), readHighlights(s.tx, o.dir))))
  } else dropBlock(m[kind].blocks, block)
  ;(m.lost ??= []).push({ kind, from, to, foundAt: s.now.toISOString(), reason: `the file ${kind}/${block}.json.gz ${reason}` })
  s.recovered = true
  const what = kind === 'events' ? `events ${count(from)} to ${count(to)}` : `the records of the dead among people ${count(from)} to ${count(to)}`
  s.problems.push(`The file ${kind}/${block}.json.gz with ${what} ${reason}${kept}. ${known.length > 0 ? `${count(known.length)} of them were put back from other files. Whatever else it held is lost` : 'What it held is lost'}`)
  return known
}

/** Takes care of a history file that cannot be read: its bytes are kept, the loss is recorded, and what other files know takes its place. */
export function setAside(s: Session, rel: string, bytes: Buffer, reason: string): unknown[] {
  const [, id = '', file = ''] = /^worlds\/([^/]+)\/(.+)$/.exec(rel) ?? []
  const o = s.open.get(id)
  if (!o) throw new Error(`${rel} cannot be read (${reason})`)
  const kept = keptAs(quarantine(s, id, file.replaceAll('/', '-'), bytes))
  s.tx.remove(rel)
  s.recovered = true
  const [, kind, block] = /^(events|people)\/(\d+)\.json\.gz$/.exec(file) ?? []
  if (block !== undefined) return loseBlock(s, o, kind as BlockKind, Number(block), `is damaged: ${reason}`, kept)
  if (file === 'highlights.json.gz') {
    remakeHighlights(s, o, `is damaged: ${reason}${kept}`)
    return readHighlights(s.tx, o.dir)
  }
  s.problems.push(`${file} is damaged: ${reason}${kept}. What it held of an abandoned timeline is lost`)
  return []
}
/** The owner log is only ever added to, so a broken line would stay in it for good, and the website could not read the rest. */
function mendLog(s: Session, o: OpenWorld): void {
  const rel = `${o.dir}/interventions.jsonl`, bytes = s.tx.read(rel)
  const { lines, bad, whole } = readInterventions(s.tx, o.dir)
  if (whole && (bytes || o.w.interventions.length === 0)) return
  s.tx.write(rel, Buffer.from(lines.map((l) => JSON.stringify(l) + '\n').join('')))
  if (bytes && bad.length === 0) return
  s.recovered = true
  s.problems.push(bytes ? `${bad.length === 1 ? 'Line' : 'Lines'} ${bad.slice(0, 10).join(', ')}${bad.length > 10 ? ' and more' : ''} of interventions.jsonl cannot be read and ${bad.length === 1 ? 'was' : 'were'} taken out${keptAs(quarantine(s, o.id, 'interventions.jsonl', bytes))}`
    : `interventions.jsonl is missing. What the owner did is still known to the world, but the dates and notes of these ${count(o.w.interventions.length)} acts are lost`)
}
function remakeHighlights(s: Session, o: OpenWorld, reason: string): void {
  s.recovered = true
  const n = rebuildHighlights(s.tx, o.dir, o.manifest.events.blocks)
  s.problems.push(`The list of major events ${reason}. It was put together again from the event files and has ${count(n)} entries`)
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
    if (typeof found === 'string') {
      const bytes = s.tx.read(`${dir}/${file}`)
      s.problems.push(`${file} of ${id} ${found}${bytes ? keptAs(quarantine(s, id, file, bytes)) : ''}`)
      continue
    }
    const m = newManifest(found.w, s.now)
    /** Without the old manifest, a snapshot from a timeline the world has left shows only by remembering other events than the files hold. */
    const clashOf = (w: World): AbandonedPast | undefined => {
      let from: number | null = null
      try { from = contradictedFrom(s.tx, dir, m.events.blocks, w) } catch { /* a damaged file is dealt with once the world is open */ }
      return from === null ? undefined : { folder: '', fromEventId: from }
    }
    m.current = { file, bytes: found.bytes.length, sha256: sha256(found.bytes) }
    m.tick = found.w.tick
    m.population = found.w.people.count
    const spare = parse<RunnerState>(s.tx.read(`${dir}/runner.json`))?.spare
    if (spare?.lost?.length) m.lost = spare.lost
    for (const kind of ['events', 'people'] as const) {
      const blocks = m[kind].blocks = s.tx.list(`${dir}/${kind}/`).map((f) => Number(path.basename(f, '.json.gz'))).filter(Number.isInteger).sort((a, b) => a - b)
      const gaps = Array.from({ length: blocks.at(-1) ?? 0 }, (_, b) => b).filter((b) => !blocks.includes(b))
      if (gaps.length > 0) s.problems.push(`There is no file for block ${gaps.slice(0, 20).join(', ')}${gaps.length > 20 ? ' and others' : ''} of the ${kind}. Without the old manifest it is not known whether they were condensed away or are lost`)
    }
    for (const f of s.tx.list(`${dir}/snapshots/`)) {
      const snap = tryState(s, f, null)
      if (typeof snap === 'string') continue
      const [, kind = 'auto'] = /^(auto|named|backup)-/.exec(path.basename(f)) ?? []
      const name = f.slice(dir.length + 1)
      const past = spare?.pasts?.[name] ?? clashOf(snap.w)
      m.snapshots.push({
        file: name, tick: snap.w.tick, bytes: snap.bytes.length, sha256: sha256(snap.bytes), kind: kind as SnapshotInfo['kind'], label: `Year ${count(yearOf(snap.w.tick))} (recovered)`,
        population: snap.w.people.count, civs: livingCivs(snap.w), savedAt: fs.statSync(path.join(s.tx.root, f)).mtime.toISOString(),
        nextEventId: snap.w.history.nextEventId, ...(past && { past }),
      })
    }
    const good = (readRuns(s.tx, dir) ?? []).filter((r) => r.status !== 'failed')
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
  return rebuildManifest(s, id, bytes ? `unreadable${keptAs(quarantine(s, id, 'manifest.json', bytes))}` : 'missing')
}

/** Loads a world from the newest file that is intact: current, then previous, then snapshots. Damage is recorded, never hidden. */
export function openWorld(s: Session, id: string): OpenWorld {
  indexEntry(s, id)
  const dir = worldDir(id)
  const manifest = readManifest(s, id)
  const state = readOwn<RunnerState>(s, manifest, 'runner.json', (x) => Array.isArray(x.restores) && typeof x.compaction === 'object', 'The count of condensed records starts again from zero') ?? newState()
  const runs = readOwn<RunRecord[]>(s, manifest, 'runs.json', Array.isArray, 'The log of earlier runs is lost and a new one begins') ?? []
  // A manifest that had to be rebuilt from the previous state leaves later events in the files.
  const older = manifest.current.file !== 'current.aeon.gz'
  const candidates = [{ ...manifest.current, what: older ? 'The previous state' : 'The current state' }]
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
    const o: OpenWorld = { id, dir, w: found.w, manifest, state, runs, source: { bytes: found.bytes, tick: found.w.tick }, watched: [], packed: null }
    s.open.set(id, o)
    for (const kind of ['events', 'people'] as const) {
      for (const block of manifest[kind].blocks.filter((b) => !s.tx.exists(blockPath(dir, kind, b)))) loseBlock(s, o, kind, block, 'is missing')
    }
    if (o.w.history.landmarks.length > 0 && !s.tx.exists(`${dir}/highlights.json.gz`)) remakeHighlights(s, o, 'was missing')
    mendLog(s, o)
    if (faults.length > 0 || older) {
      s.recovered = true
      s.problems.push(...faults, `Continued from ${c.what.charAt(0).toLowerCase()}${c.what.slice(1)} at year ${count(yearOf(o.w.tick))}`)
      manifest.snapshots = manifest.snapshots.filter((x) => s.tx.exists(`${dir}/${x.file}`))
      o.w.meta.name = manifest.name
      const gone = switchHistory(s, o, o.w, 'recovery').events.filter((e) => e.type === 'intervention')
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
  const o: OpenWorld = { id, dir: worldDir(id), w, manifest: newManifest(w, s.now), state: newState(), runs: [], source: null, watched: [], packed: null }
  s.open.set(id, o)
  return o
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

/** The first event number the world of a snapshot had not given out, or null when that cannot be read. */
function endOf(s: Session, o: OpenWorld, x: SnapshotInfo): number | null {
  if (x.nextEventId !== undefined) return x.nextEventId
  const found = tryState(s, `${o.dir}/${x.file}`, x.sha256)
  return typeof found === 'string' ? null : (x.nextEventId = found.w.history.nextEventId)
}

/**
 * Makes the saved blocks tell the history of `to`, an earlier state of this world or one from a timeline it has left.
 * `snapshot` is the entry `to` was read from. Everything that belongs only to the present timeline moves to an archive,
 * and each snapshot that now lies apart is told where its history is. Coming back brings the archived records home, so
 * nothing is lost either way and the blocks never tell two stories at once. `o.w` must still be the world the blocks are
 * about, except after damage. Returns what was archived and how much came back.
 */
function switchHistory(s: Session, o: OpenWorld, to: World, why: 'recovery' | 'restore', snapshot?: SnapshotInfo): Past & { apart: Set<string>; back: Past | null } {
  const { tx } = s, { dir, manifest: m } = o, { nextEventId: next, recent } = to.history
  const past = snapshot?.past
  const clash = past ? null : contradictedFrom(tx, dir, m.events.blocks, to)
  const fork = Math.min(past?.fromEventId ?? clash ?? next, next)
  const back = past ? readArchive(tx, dir, past.folder) : null

  let oldest = 0
  if (fork === next) { oldest = to.people.nextId; for (let r = 0; r < to.people.count; r++) oldest = Math.min(oldest, to.people.id[r]!) }
  const gone = cutHistory(tx, dir, m, fork, oldest)
  // The last shared events can gain consequences on either side of the fork, so each side keeps its own versions of them.
  const before = updateConsequences(tx, dir, m.events.blocks, [...(back?.events ?? []), ...recent].filter((e) => e.id < fork))
  const left: Past = { events: joined(before, gone.events), people: gone.people }
  const home: Past = { events: (back?.events ?? []).filter((e) => e.id >= fork && e.id < next), people: (back?.people ?? []).filter((p) => p.deathEvent < next) }
  mergeIntoBlocks(tx, dir, 'events', m.events.blocks, home.events)
  mergeIntoBlocks(tx, dir, 'people', m.people.blocks, home.people)
  updateConsequences(tx, dir, m.events.blocks, recent.filter((e) => e.id >= fork))

  // Condensing goes on from the first block that has changed.
  const c = o.state.compaction, block = blockOf('events', fork)
  const person = blockOf('people', [...gone.people, ...home.people].reduce((id, p) => Math.min(id, p.id), Infinity))
  m.events.nextId = next
  m.events.oldestFullBlock = Math.min(m.events.oldestFullBlock, block)
  Object.assign(c, { localEvents: Math.min(c.localEvents, block), detail: Math.min(c.detail, person), registry: Math.min(c.registry, person) })

  // What had been lost before the fork stays lost; losses of the timeline being left go with it.
  const lost = m.lost ?? []
  const known = [...(past?.lost ?? []), ...lost.filter((x) => (x.kind === 'people' || x.from < fork) && !past?.lost?.some((y) => y.kind === x.kind && y.from === x.from))]
  m.lost = known.filter((x) => x.from < (x.kind === 'events' ? next : to.people.nextId)).map((x) => (x.kind === 'events' ? { ...x, to: Math.min(x.to, next - 1) } : x))
  if (fork < next && home.events.length === 0) {
    const reason = clash !== null ? 'the files held the events of another timeline and nothing says where these are' : past?.folder ? `their archive ${past.folder} is missing or damaged` : 'their archive was deleted to save space'
    m.lost.push({ kind: 'events', from: fork, to: next - 1, foundAt: s.now.toISOString(), reason })
    s.recovered = true
    s.problems.push(`Events ${count(fork)} to ${count(next - 1)} of this timeline and the records of those who died in that time are lost: ${reason}`)
  }
  if (back && past && !tx.exists(`${dir}/${past.folder}/people.json.gz`)) {
    const reason = `${past.folder}/people.json.gz is missing or damaged`
    m.lost.push({ kind: 'people', from: 1, to: to.people.nextId - 1, foundAt: s.now.toISOString(), reason: `${reason}, which held those who died after event ${count(fork)}` })
    s.recovered = true
    s.problems.push(`The records of those who died in the years that came back are lost: ${reason}`)
  }
  if (m.lost.length === 0) delete m.lost

  let folder = ''
  if (gone.events.length + gone.people.length > 0) {
    const base = `archive/${stamp(s.now)}-${why}-year-${yearOf(to.tick)}`
    folder = base
    for (let n = 2; tx.list(`${dir}/${folder}/`).length > 0; n++) folder = `${base}-${n}`
    writeArchive(tx, dir, folder, left)
  }
  const mine: AbandonedPast = { folder, fromEventId: fork, ...(lost.length > 0 && { lost }) }
  const apart = new Set<string>(), extended = new Set<string>()
  m.snapshots = m.snapshots.map((x) => {
    if (x === snapshot || (x.past?.folder && x.past.folder === past?.folder && (endOf(s, o, x) ?? Infinity) <= next)) {
      const { past: _, ...rest } = x
      return { ...rest, label: rest.label.replace(EARLIER, '') }
    }
    if (!x.past) {
      const end = endOf(s, o, x)
      if (end === null || end <= fork) return x
      apart.add(x.file)
      return { ...x, past: mine }
    }
    if (x.past.fromEventId <= fork) return x
    // It forked off the timeline that is being left, after the present fork: its archive takes over the stretch in between.
    const { folder: other, fromEventId } = x.past
    if (other && !extended.has(other)) {
      extended.add(other)
      const own = readArchive(tx, dir, other)
      if (own) writeArchive(tx, dir, other, { events: joined(left.events.filter((e) => e.id < fromEventId), own.events), people: joined(left.people.filter((p) => p.deathEvent < fromEventId), own.people) })
    }
    return { ...x, past: { ...x.past, fromEventId: fork } }
  })
  // An archive that has come home completely has served its purpose.
  if (back && past && back.events.every((e) => e.id < next) && !m.snapshots.some((x) => x.past?.folder === past.folder)) for (const f of tx.list(`${dir}/${past.folder}/`)) tx.remove(f)
  rebuildHighlights(tx, dir, m.events.blocks)
  return { ...gone, apart, back: back && home }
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
  const info: SnapshotInfo = { file, tick: o.w.tick, bytes: bytes.length, sha256: sha256(bytes), kind, label, population: o.w.people.count, civs: livingCivs(o.w), savedAt: s.now.toISOString(), nextEventId: o.w.history.nextEventId, ...(o.w.rules.version > 1 && { rulesVersion: o.w.rules.version }) }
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

/** What an owner action did: in words, and the event it left in the world's history, if any. */
export interface ActionResult { ok: boolean; text: string; eventId?: number }

/**
 * Returns the world to a snapshot, also to one of a timeline it has left before. The state being left is kept as a backup
 * together with its history, so that every return can be undone.
 */
export function restoreSnapshot(s: Session, o: OpenWorld, info: SnapshotInfo): ActionResult {
  const found = tryState(s, `${o.dir}/${info.file}`, info.sha256)
  if (typeof found === 'string') throw new Error(`Snapshot "${info.label}" (${info.file}) ${found}`)
  const left = o.w.tick
  const backup = takeSnapshot(s, o, 'backup', `Before returning to year ${count(yearOf(info.tick))}`)
  const { name } = o.w.meta
  const { apart, back } = switchHistory(s, o, found.w, 'restore', info)
  o.w = found.w
  o.w.meta.name = name
  o.packed = null
  o.source = { bytes: found.bytes, tick: found.w.tick }
  o.manifest.snapshots = o.manifest.snapshots.filter((x) => {
    if (x.kind !== 'auto' || !apart.has(x.file)) return true
    s.tx.remove(`${o.dir}/${x.file}`)
    return false
  }).map((x) => (x.kind === 'named' && apart.has(x.file) ? { ...x, label: x.label.replace(EARLIER, '') + EARLIER } : x))
  watch(o)
  const year = count(yearOf(info.tick))
  const text = `Returned from year ${count(yearOf(left))} to year ${year} (${info.label})${back ? `; ${count(back.events.length)} events and ${count(back.people.length)} records of the dead came back from the archive` : ''}`
  const eventId = emitEvent(o.w, {
    type: 'intervention', importance: 3, title: `The world returned to year ${count(yearOf(info.tick))}`,
    description: info.past
      ? `The owner of this world gave up its present course in year ${count(yearOf(left))} and took up one it had left before, as it stood in year ${year}. The years given up are kept in an archive but no longer happened here.`
      : `The owner of this world took it back from year ${count(yearOf(left))} to year ${year}. The years in between are kept in an archive but no longer happened here.`,
    cause: "The will of the world's owner, from outside the simulation", data: { fromYear: yearOf(left), toYear: yearOf(info.tick), backup: backup.label },
  })
  return { ok: true, text, eventId }
}

// ───────────────────────── owner log
/** Adds an action to the permanent log and, for actions of the runner itself, to the world's own list. */
export function logAction(s: Session, o: OpenWorld, command: GodCommand, result: ActionResult, note: string, engineLogged = false): void {
  if (!engineLogged) {
    const entry: Intervention = { id: (o.w.interventions.at(-1)?.id ?? 0) + 1, tick: o.w.tick, command, by: s.by, result: result.text, ok: result.ok, eventId: result.eventId ?? 0 }
    o.w.interventions.push(entry)
    o.packed = null
  }
  logLine(s, o.id, o.w.tick, command, result, note)
}
/** Adds an action to the permanent log of any world, open or not. */
export function logLine(s: Session, worldId: string, tick: number, command: GodCommand, result: ActionResult, note: string): void {
  appendInterventions(s.tx, worldDir(worldId), [{
    at: s.now.toISOString(), tick, by: s.by, kind: command.kind, params: command.params, ...(command.names && { names: command.names }), ok: result.ok, result: result.text, note,
    ...(result.eventId ? { event: result.eventId } : {}), ...(s.request ? { request: s.request } : {}),
  }])
}

// ───────────────────────── saving
/** For looking only: whoever goes on to write the log opens the world, which keeps a damaged one. Null when it is unreadable. */
export const readRuns = (tx: Transaction, dir: string): RunRecord[] | null => {
  const bytes = tx.read(`${dir}/runs.json`)
  const runs = parse<RunRecord[]>(bytes)
  return Array.isArray(runs) ? runs : bytes ? null : []
}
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
  const pasts = Object.fromEntries(m.snapshots.flatMap((x) => (x.past ? [[x.file, x.past]] : [])))
  o.state.spare = { pasts, lost: m.lost ?? [] }
  tx.write(`${o.dir}/runner.json`, prettyJson(o.state))
  if (run) {
    // Upkeep reads old files too and may have met damage.
    if (s.recovered) run.status = 'recovered'
    run.bytesWritten = tx.stagedBytes()
    o.runs = [...o.runs, run]
  }
  tx.write(`${o.dir}/runs.json`, plainJson(o.runs.slice(-RUNS_KEPT)))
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
