/**
 * File layout of the `world-data` branch, copied verbatim to `data/` on the website.
 *
 *   index.json                          WorldIndex
 *   worlds/<id>/manifest.json           WorldManifest (written last: it commits the run)
 *   worlds/<id>/current.aeon.gz         full world (codec.encodeWorld, gzipped)
 *   worlds/<id>/snapshots/<name>.aeon.gz  historical snapshots listed in the manifest
 *   worlds/<id>/events/<block>.json.gz  HistoricalEvent[], block = floor(id / EVENT_BLOCK)
 *   worlds/<id>/people/<block>.json.gz  records of the dead, block = floor(id / PEOPLE_BLOCK); open them with people-block.ts
 *   worlds/<id>/highlights.json.gz      HistoricalEvent[] with importance >= 3, thinned to HIGHLIGHT_LIMIT
 *   worlds/<id>/interventions.jsonl     append-only administrative log, one InterventionLine per line
 *   worlds/<id>/runs.json               RunRecord[] newest last, last 400
 *   worlds/<id>/archive/<folder>/       events.json.gz and people.json.gz of a timeline the world has left (see AbandonedPast)
 */
export const EVENT_BLOCK = 2048
export const PEOPLE_BLOCK = 4096
export const HIGHLIGHT_LIMIT = 4000
export interface WorldIndex { schema: 1; active: string; worlds: { id: string; name: string; seed: string; tick: number; population: number; updatedAt: string; archived: boolean }[] }
export interface SnapshotInfo {
  file: string
  tick: number
  bytes: number
  sha256: string
  /** auto = thinned by retention, named = kept until the owner deletes it, backup = previous good state */
  kind: 'auto' | 'named' | 'backup'
  label: string
  population: number
  civs: number
  savedAt: string
  /** The first event number not yet given out at that moment. Missing in snapshots saved by older versions. */
  nextEventId?: number
  /** Version of the rules it lived by, when the owner had changed any (see PhysicalRules). */
  rulesVersion?: number
  /** Present when the world later went back to an earlier moment, so that the blocks no longer tell what led to this one. */
  past?: AbandonedPast
}
/**
 * The history of a timeline the world has left: all events in the blocks with a number below `fromEventId`, plus what
 * is in `folder`. There, events.json.gz also holds the last events before the parting as this timeline left them (they
 * replace the ones in the blocks), and people.json.gz those who died after it. A file that would be empty is not written.
 * An archive may run on past the snapshot: only events below the snapshot's `nextEventId` had happened by then.
 */
export interface AbandonedPast {
  /** Below the folder of the world. Empty when the archive no longer exists. */
  folder: string
  fromEventId: number
  /** What that timeline had already lost to damage. */
  lost?: LostHistory[]
}
/** Records that a missing or damaged file took away for good. */
export interface LostHistory {
  kind: 'events' | 'people'
  /** Numbers of the first and last event or person the file could hold. Some of them may have been condensed away before, or put back from other files. */
  from: number
  to: number
  foundAt: string
  reason: string
}
export interface WorldManifest {
  schema: 1
  worldId: string
  name: string
  seed: string
  engineVersion: string
  schemaVersion: number
  /** Increases by one per successful run. */
  sequence: number
  tick: number
  population: number
  current: { file: string; bytes: number; sha256: string }
  previous: { file: string; bytes: number; sha256: string; tick: number } | null
  snapshots: SnapshotInfo[]
  events: { nextId: number; blocks: number[]; oldestFullBlock: number }
  people: { blocks: number[] }
  /** Missing while nothing has been lost. */
  lost?: LostHistory[]
  lastSuccessAt: string
  /** Wall-clock time the simulation has been advanced to; elapsed time is measured from here. */
  clockAt: string
  yearsPerCycle: number
  nextRunExpectedAt: string
  storage: { bytes: number; budgetBytes: number; level: 'ok' | 'watch' | 'critical'; notes: string[] }
}
export interface RunRecord {
  id: string
  trigger: 'schedule' | 'manual' | 'command' | 'init' | 'restore'
  startedAt: string
  finishedAt: string
  status: 'ok' | 'failed' | 'partial' | 'recovered'
  fromTick: number
  toTick: number
  events: number
  births: number
  deaths: number
  simSeconds: number
  peakMemoryMb: number
  bytesWritten: number
  commands: number
  problems: string[]
  error?: string
  /** Seconds spent per system. */
  timings?: Record<string, number>
}
/** One line of interventions.jsonl. Going back to a snapshot removes nothing from this log. */
export interface InterventionLine {
  /** Real date. */
  at: string
  /** Season of the world it was done in. */
  tick: number
  by: string
  kind: string
  params: Record<string, number | string | boolean>
  /** What the people and places meant were called. */
  names?: Record<string, string>
  ok: boolean
  result: string
  note: string
  /** Its event in the history of the world, when it has one. */
  event?: number
  /** The submission it came with. The same number arriving again is not carried out twice. */
  request?: string
}
export const EMPTY_INDEX: WorldIndex = { schema: 1, active: '', worlds: [] }
