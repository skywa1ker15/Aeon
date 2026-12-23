import { useState } from 'react'
import { loadLive, returnToLive } from '../state/data.ts'
import type { World } from '../../sim/types.ts'
import { actions, setState, useStore } from '../state/store.ts'
import type { Selection } from '../state/store.ts'
import { formatYear } from '../ui/kit.tsx'
import { nameOf, orientation, placeName, sameEntity } from './entity.ts'
import { readPref, writePref } from './prefs.ts'

/** Says when the screen does not show the live world, and leads back to it. */
export function ModeStrip() {
  const mode = useStore((s) => s.mode)
  const status = useStore((s) => s.status)
  const statusText = useStore((s) => s.statusText)
  const replayTick = useStore((s) => s.replayOf?.tick ?? s.world?.tick ?? 0)
  const liveTick = useStore((s) => s.manifest?.tick)
  const [busy, setBusy] = useState(false)
  const run = (work: () => Promise<unknown>) => (): void => { setBusy(true); void work().finally(() => setBusy(false)) }
  const live = <button type="button" className="k-link" disabled={busy} onClick={run(returnToLive)}>Return to live</button>
  if (status === 'error') return <div className="sh-strip" data-tone="bad" role="alert"><p>{statusText}</p><button type="button" className="k-link" disabled={busy} onClick={run(mode === 'live' ? () => loadLive() : returnToLive)}>{mode === 'live' ? 'Try again' : 'Return to live'}</button></div>
  if (mode === 'replay') return (
    <div className="sh-strip" role="status">
      <p>You are looking at {formatYear(replayTick).toLowerCase()} as it was saved.{liveTick !== undefined && ` The shared world has reached ${formatYear(liveTick).toLowerCase()}.`}</p>{live}
    </div>
  )
  if (mode === 'sandbox') return (
    <div className="sh-strip" role="status">
      {liveTick === undefined
        ? <><p>This private world runs only in this browser. Save it under Worlds to keep it.</p><button type="button" className="k-link" onClick={() => actions.open('worlds')}>Open Worlds</button></>
        : <><p>This is your private copy. What happens here stays in this browser and never reaches the shared world.</p>{live}</>}
    </div>
  )
  return null
}

/** What the loader is doing or has to say, over whatever is on screen. Text comes from the loader itself. */
export function Message() {
  const status = useStore((s) => s.status)
  const text = useStore((s) => s.statusText)
  if (!text || status === 'error') return null
  return (
    <p className="sh-note sh-message" role="status">{text}
      {status === 'ready' && <button type="button" className="sh-tool" onClick={() => setState({ statusText: '' })}>Dismiss</button>}</p>
  )
}

/** Short lines inside the view of the planet: where the camera stands and whom it follows. */
export function CameraNotes() {
  const world = useStore((s) => s.world)
  const events = useStore((s) => s.events)
  const follow = useStore((s) => s.follow)
  const selected = useStore((s) => sameEntity(s.follow, s.selection))
  const level = useStore((s) => s.camera.level)
  const cell = useStore((s) => s.camera.cell)
  if (!world) return null
  return (
    <>
      {level === 'surface' && (
        <p className="sh-note"><button type="button" className="k-link" onClick={() => actions.select(homeAt(world, cell))}>{placeName(world, cell)}</button>
          <button type="button" className="sh-tool" onClick={() => { actions.follow(null); actions.flyTo(cell, 'globe') }}>Back to orbit</button></p>
      )}
      {follow && !selected && (
        <p className="sh-note">Following <button type="button" className="k-link" onClick={() => actions.select(follow)}>{nameOf(world, events, follow) ?? 'someone who has died'}</button>
          <button type="button" className="sh-tool" onClick={() => actions.follow(null)}>Stop</button></p>
      )}
    </>
  )
}
const homeAt = (w: World, cell: number): Selection => {
  const id = w.planet.settlementAt[cell] ?? 0
  return id ? { kind: 'settlement', id } : { kind: 'cell', id: cell }
}

/** Shown until dismissed once in this browser. */
export function Orientation() {
  const world = useStore((s) => s.world)
  const [open, setOpen] = useState(() => readPref('oriented') !== 'yes')
  if (!open || !world) return null
  return (
    <aside className="sh-orient sh-glass" aria-label="How to begin">
      <p>{orientation(world)}</p>
      <button type="button" className="sh-tool" onClick={() => { writePref('oriented', 'yes'); setOpen(false) }}>Got it</button>
    </aside>
  )
}
