/** Keeps the saved data inside its budget: which snapshots stay, and how old history is condensed. */
import type { LostHistory, SnapshotInfo, WorldManifest } from '../sim/persist/layout.ts'
import type { World } from '../sim/types.ts'
import type { Transaction } from './files.ts'
import { compactPeople, dropOldEvents, type CompactionCursor } from './history.ts'

/** GitHub Pages stops at 1 GB per site and recommends repositories below 1 GB, so the data stays well under it. */
export const DEFAULT_BUDGET = 700 * 1024 * 1024
export type Level = WorldManifest['storage']['level']
/** Births and deaths leave the event blocks after this many years; the people registry keeps both. */
const ROUTINE_YEARS = 300
const KEEP_BACKUPS = 6

interface Policy {
  /** Years after which local (importance 1) events are dropped, and after which ordinary people keep only their outline. */
  localYears: number
  detailYears: number
  /** Snapshots may lie this share of their age apart. */
  spacing: number
  /** Cycles between automatic snapshots. */
  every: number
}
export const POLICIES: Record<Level, Policy> = {
  ok: { localYears: 4000, detailYears: Infinity, spacing: 0.15, every: 1 },
  watch: { localYears: 2000, detailYears: 500, spacing: 0.3, every: 2 },
  critical: { localYears: 600, detailYears: 100, spacing: 0.6, every: 8 },
}
const levelOf = (bytes: number, budget: number): Level => (bytes >= budget * 0.9 ? 'critical' : bytes >= budget * 0.7 ? 'watch' : 'ok')

/**
 * Automatic snapshots to keep: dense in recent times, ever wider apart in the distant past, so their number grows
 * with the logarithm of the world's age. The first and the last always stay. Stable: a snapshot kept now is
 * dropped later only because it has aged, never because of the order of calls.
 */
export function retainSnapshots(snapshots: readonly SnapshotInfo[], tick: number, spacing: number): { keep: SnapshotInfo[]; drop: SnapshotInfo[] } {
  const drop = new Set<SnapshotInfo>()
  const autos = snapshots.filter((s) => s.kind === 'auto' && !s.past).sort((a, b) => a.tick - b.tick)
  for (let i = 1, last = autos[0]; i < autos.length - 1; i++) {
    const s = autos[i]!, next = autos[i + 1]!
    if (next.tick - last!.tick <= (tick - next.tick) * spacing) drop.add(s)
    else last = s
  }
  // An automatic snapshot of a timeline the world has left is a way back, like a backup.
  const backups = snapshots.filter((s) => s.kind === 'backup' || (s.kind === 'auto' && s.past)).sort((a, b) => (a.savedAt < b.savedAt ? 1 : -1))
  for (const s of backups.slice(KEEP_BACKUPS)) drop.add(s)
  return { keep: snapshots.filter((s) => !drop.has(s)), drop: [...drop] }
}

const number = (n: number): string => n.toLocaleString('en')
/** One sentence on records that are gone for good. */
export const describeLoss = (x: LostHistory): string =>
  `${x.kind === 'events' ? 'Events' : 'Records of the dead'} with the numbers ${number(x.from)} to ${number(x.to)} were lost or are incomplete since ${x.foundAt.slice(0, 10)}: ${x.reason}`

const mb = (n: number): string => `${(n / 1048576).toFixed(1)} MB`

export interface StorageTarget { tx: Transaction; dir: string; w: World; manifest: WorldManifest; cursor: CompactionCursor; budget: number }
/**
 * Condenses what the current level allows and updates the manifest's storage record. Named snapshots, events of
 * importance 2 and above with the events that led to them, and people who mattered are never touched. `maxBlocks`
 * bounds the work of one run.
 */
export function manageStorage(t: StorageTarget, maxBlocks = 60, force?: Level): void {
  const { tx, dir, w, manifest: m, cursor, budget } = t
  const before = { events: cursor.droppedEvents, people: cursor.shortenedPeople, removed: cursor.removedPeople }
  const level = force ?? levelOf(tx.totalBytes(), budget)
  const policy = POLICIES[level]
  const notes: string[] = []
  const history = { tx, dir, events: m.events, people: m.people, cursor, w }
  const over = (): boolean => tx.totalBytes() > budget
  const ago = (years: number): number => w.tick - years * 4

  const { keep, drop } = retainSnapshots(m.snapshots, w.tick, policy.spacing)
  for (const s of drop) tx.remove(`${dir}/${s.file}`)
  m.snapshots = keep
  dropOldEvents(history, 0, ago(ROUTINE_YEARS), maxBlocks)
  dropOldEvents(history, 1, ago(policy.localYears), maxBlocks)
  const shortened = !Number.isFinite(policy.detailYears) || compactPeople(history, 'shorten', ago(policy.detailYears), maxBlocks)
  // First the archives no snapshot can lead back to; the others only when that is not enough.
  let abandoned = 0
  const dropArchives = (which: (folder: string) => boolean): void => {
    for (const f of tx.list(`${dir}/archive/`)) if (which(f.slice(dir.length + 1, f.lastIndexOf('/')))) { tx.remove(f); abandoned++ }
  }
  const used = new Set(m.snapshots.map((x) => x.past?.folder))
  if (level === 'critical') dropArchives((folder) => !used.has(folder))
  if (level === 'critical' && over() && [...used].some(Boolean)) {
    dropArchives(() => true)
    m.snapshots = m.snapshots.map((x) => (x.past ? { ...x, past: { ...x.past, folder: '' } } : x))
  }
  // Last resort. Without it a world that runs for years would outgrow what can be published at all.
  if (level === 'critical' && shortened && over()) compactPeople(history, 'remove', ago(1000), maxBlocks, () => !over())

  const bytes = tx.totalBytes()
  if (drop.length) notes.push(`Thinned ${drop.length} older automatic snapshots`)
  if (abandoned) notes.push('Deleted the archived history of abandoned timelines to free space')
  if (cursor.droppedEvents > before.events) notes.push(`Condensed ${cursor.droppedEvents - before.events} routine or local events from distant years`)
  if (cursor.shortenedPeople > before.people) notes.push(`Reduced ${cursor.shortenedPeople - before.people} records of ordinary people who died over ${policy.detailYears} years ago to name, life and family, without their traits, skills and memories`)
  if (cursor.removedPeople > before.removed) notes.push(`Removed ${cursor.removedPeople - before.removed} records of ordinary people who died over 1,000 years ago because the data was over budget`)
  if (cursor.removedPeople > 0) notes.push(`${cursor.removedPeople} records of ordinary people have been removed over this world's life`)
  for (const x of m.lost ?? []) notes.push(describeLoss(x))
  const after = levelOf(bytes, budget)
  if (after !== 'ok') notes.push(`Using ${mb(bytes)} of ${mb(budget)}${after === 'critical' ? '; automatic snapshots are taken less often' : ''}`)
  m.storage = { bytes, budgetBytes: budget, level: after, notes }
}
