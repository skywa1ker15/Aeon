import type { SnapshotInfo } from '../../../sim/persist/layout.ts'

/** The saved moments a replay goes through: one per date, oldest first, without those of a past that the world later went back on. */
export function replaySteps(snaps: readonly SnapshotInfo[]): SnapshotInfo[] {
  const byTick = new Map<number, SnapshotInfo>()
  for (const s of snaps) if (!s.past && !byTick.has(s.tick)) byTick.set(s.tick, s)
  return [...byTick.values()].sort((a, b) => a.tick - b.tick)
}
export const stepAfter = (steps: readonly SnapshotInfo[], tick: number): SnapshotInfo | null => steps.find((s) => s.tick > tick) ?? null
export const stepBefore = (steps: readonly SnapshotInfo[], tick: number): SnapshotInfo | null => steps.findLast((s) => s.tick < tick) ?? null
