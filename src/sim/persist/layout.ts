/**
 * File layout of the `world-data` branch, copied verbatim to `data/` on the website.
 *
 *   index.json                          WorldIndex
 *   worlds/<id>/manifest.json           WorldManifest (written last: it commits the run)
 *   worlds/<id>/current.aeon.gz         full world (codec.encodeWorld, gzipped)
 *   worlds/<id>/snapshots/<name>.aeon.gz  historical snapshots listed in the manifest
 *   worlds/<id>/events/<block>.json.gz  HistoricalEvent[], block = floor(id / EVENT_BLOCK)
 *   worlds/<id>/people/<block>.json.gz  PersonRecord[] of the dead, block = floor(id / PEOPLE_BLOCK)
 *   worlds/<id>/highlights.json.gz      HistoricalEvent[] with importance >= 3, thinned to HIGHLIGHT_LIMIT
 *   worlds/<id>/interventions.jsonl     append-only administrative log
 *   worlds/<id>/runs.json               RunRecord[] newest last, last 400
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
export const EMPTY_INDEX: WorldIndex = { schema: 1, active: '', worlds: [] }
