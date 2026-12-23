import { describe, expect, it } from 'vitest'
import type { SnapshotInfo } from '../../src/sim/persist/layout.ts'
import { replaySteps, stepAfter, stepBefore } from '../../src/web/panels/timeline/replay.ts'

const snap = (tick: number, o: Partial<SnapshotInfo> = {}): SnapshotInfo => ({ file: `${tick}`, tick, bytes: 1, sha256: '', kind: 'auto', label: '', population: 1, civs: 0, savedAt: '', ...o })

describe('replay of saved moments', () => {
  it('goes through each date once, in order, and leaves out a past that was undone', () => {
    const undone = snap(300, { past: {} as NonNullable<SnapshotInfo['past']> })
    const steps = replaySteps([snap(800), snap(400, { kind: 'named' }), snap(400), undone, snap(0)])
    expect(steps.map((s) => s.tick)).toEqual([0, 400, 800])
    expect([stepBefore(steps, 0), stepBefore(steps, 400)?.tick, stepAfter(steps, 400)?.tick, stepAfter(steps, 800)]).toEqual([null, 0, 800, null])
    // From a moment of the undone past the replay goes on along the one that counts.
    expect([stepBefore(steps, 300)?.tick, stepAfter(steps, 300)?.tick]).toEqual([0, 400])
  })
})
