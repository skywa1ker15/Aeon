import { useEffect, useRef, useState } from 'react'
import type { SnapshotInfo } from '../../../sim/persist/layout.ts'
import { prepareSnapshot } from '../../state/data.ts'
import { Button } from '../../ui/kit.tsx'
import { stepAfter, stepBefore } from './replay.ts'
import type { Transport } from './Transport.tsx'

/** How long each saved moment stays on screen, in milliseconds. */
const STAY = 4000

export interface Replay {
  playing: boolean
  before: SnapshotInfo | null
  next: SnapshotInfo | null
  /** How many of the saved moments have been reached, and how many there are. */
  at: number
  count: number
  go: (s: SnapshotInfo) => void
  toggle: () => void
}

/** Steps through the saved moments of the recorded history. Nothing is simulated: every step opens what was stored. `open` resolves false when a moment did not open. */
export function useReplay(on: boolean, steps: readonly SnapshotInfo[], now: number, open: (s: SnapshotInfo, quiet: boolean) => Promise<boolean>): Replay {
  const [playing, setPlaying] = useState(false)
  const latest = useRef(open)
  latest.current = open
  const next = stepAfter(steps, now)
  // Leaving the past or reaching the last saved moment ends the replay.
  useEffect(() => { if (!on || !next) setPlaying(false) }, [on, next])
  useEffect(() => {
    if (!playing || !on || !next) return
    let live = true
    void prepareSnapshot(next)
    const timer = setTimeout(() => void latest.current(next, true).then((ok) => { if (!ok && live) setPlaying(false) }), STAY)
    return () => { live = false; clearTimeout(timer) }
  }, [playing, on, next])
  const go = (s: SnapshotInfo): void => void open(s, false)
  return {
    playing, before: stepBefore(steps, now), next, at: steps.filter((s) => s.tick <= now).length, count: steps.length, go,
    toggle: () => {
      if (playing) { setPlaying(false); return }
      // At the end, and from the present, it starts over from the first moment.
      if (on && next) { setPlaying(true); return }
      const first = steps[0]
      if (first) void open(first, false).then((ok) => { if (ok) setPlaying(true) })
    },
  }
}

export function ReplayControls({ r }: { r: Replay }) {
  return (
    <div className="tl-set" role="group" aria-label="Saved moments of the recorded history">
      <Button className="tl-btn" disabled={!r.before} title="Previous saved moment" aria-label="Previous saved moment" onClick={() => r.go(r.before!)}>Back</Button>
      <Button className="tl-play" tone="main" disabled={r.count < 2} aria-label={r.playing ? 'Pause the replay' : r.next ? 'Play through the saved moments' : 'Play again from the first saved moment'} onClick={r.toggle}>{r.playing ? 'Pause' : 'Play'}</Button>
      <Button className="tl-btn" disabled={!r.next} title="Next saved moment" aria-label="Next saved moment" onClick={() => r.go(r.next!)}>Next</Button>
      <span className="tl-unit">{r.count < 2 ? 'the only one' : `${Math.max(1, r.at)} of ${r.count}`}</span>
    </div>
  )
}
/** A new run is another thing than the recorded history, so it has a button of its own. */
export const CopyFromHere = ({ t }: { t: Transport }) => (
  <Button className="tl-btn" tone="quiet" disabled={t.busy} onClick={(e) => t.request({ kind: 'play', speed: t.speed }, e.currentTarget)}>Run a private copy from here</Button>
)
