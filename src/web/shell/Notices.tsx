import { useEffect, useState } from 'react'
import { findChildren, findPerson, loadEvents, loadLive, returnToLive } from '../state/data.ts'
import { heirOf } from '../state/family.ts'
import type { HistoricalEvent, PersonRecord, World } from '../../sim/types.ts'
import { actions, setState, useStore } from '../state/store.ts'
import type { Selection } from '../state/store.ts'
import { formatDate, formatYear } from '../ui/kit.tsx'
import { cellOf, endOf, levelOf, nameOf, orientation, placeName, sameEntity } from './entity.ts'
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
  const level = useStore((s) => s.camera.level)
  const cell = useStore((s) => s.camera.cell)
  if (!world) return null
  return (
    <>
      {level === 'surface' && (
        <p className="sh-note"><button type="button" className="k-link" onClick={() => actions.select(homeAt(world, cell))}>{placeName(world, cell)}</button>
          <button type="button" className="sh-tool" onClick={() => actions.flyTo(cell, 'globe')}>Back to orbit</button></p>
      )}
      {follow && <Followed key={`${follow.kind}${follow.id}`} who={follow} world={world} events={events} />}
    </>
  )
}
/** Whom the visitor follows, with the way to them; or that they are gone, with the event that tells how. */
function Followed({ who, world: w, events }: { who: Selection; world: World; events: HistoricalEvent[] }) {
  const selected = useStore((s) => sameEntity(who, s.selection))
  const there = useStore((s) => s.camera.cell === cellOf(w, events, who))
  const dead = who.kind === 'person' && !w.people.isAlive(who.id)
  const [record, setRecord] = useState<PersonRecord | null>(null)
  useEffect(() => {
    if (!dead) { setRecord(null); return }
    let live = true
    void findPerson(who.id).catch(() => null).then((r) => { if (live) setRecord(r) })
    return () => { live = false }
  }, [dead, who.id, w])
  // A life is short beside the history of a world, so the visitor can go on with the next generation.
  const [heir, setHeir] = useState<{ id: number; generation: number } | null>(null)
  useEffect(() => {
    if (!dead) { setHeir(null); return }
    let live = true
    void heirOf(w, who.id, { person: findPerson, children: findChildren }).then((x) => { if (live) setHeir(x) })
    return () => { live = false }
  }, [dead, who.id, w])
  const heirRow = heir ? w.people.row(heir.id) : -1
  const next = heir && heirRow >= 0 && <button type="button" className="sh-tool" onClick={() => actions.follow({ kind: 'person', id: heir.id })}>Follow {w.people.fullName(heirRow)}, {heir.generation === 1 ? (w.people.sex[heirRow] ? 'a son' : 'a daughter') : heir.generation === 2 ? 'a grandchild' : 'a descendant'}</button>
  const end = who.kind !== 'person' ? endOf(w, events, who) : record ? { tick: record.died, event: record.deathEvent } : null
  const name = nameOf(w, events, who) ?? (record ? `${record.given} ${record.family}`.trim() : 'someone who has died')
  const link = <button type="button" className="k-link" onClick={() => actions.select(who)}>{name}</button>
  const stop = <button type="button" className="sh-tool" onClick={() => actions.follow(null)}>Stop following</button>
  // The death may lie further back than the events loaded with the world.
  const tell = ({ tick, event }: { tick: number; event: number }): void => { void loadEvents(tick, tick).catch(() => []).then(() => actions.select({ kind: 'event', id: event })) }
  // In a saved moment, people born later do not exist yet.
  if (dead && w.people.nextId <= who.id) return null
  if (end) return (
    <p className="sh-note" role="status">{link} {who.kind === 'person' ? 'died' : 'came to an end'} in {formatDate(end.tick).toLowerCase()}.
      {end.event > 0 && <button type="button" className="k-link" onClick={() => tell(end)}>See how it happened</button>}{next}{stop}</p>
  )
  if (selected && there) return null
  const cell = cellOf(w, events, who)
  return (
    <p className="sh-note">Following {link}
      {!there && cell >= 0 && <button type="button" className="sh-tool" onClick={() => actions.flyTo(cell, levelOf(who))}>Go there</button>}{stop}</p>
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
