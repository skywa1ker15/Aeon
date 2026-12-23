import { useEffect, useMemo, useRef, useState } from 'react'
import type { Civ, World } from '../../sim/types.ts'
import type { SnapshotInfo } from '../../sim/persist/layout.ts'
import { actions, useStore } from '../state/store.ts'
import type { Mode } from '../state/store.ts'
import { loadEvents, openSnapshot, returnToLive } from '../state/data.ts'
import { Button, formatDate, formatYear } from '../ui/kit.tsx'
import { CivBars } from './timeline/CivBars.tsx'
import { Plot } from './timeline/Plot.tsx'
import type { PlotHistory, Probe } from './timeline/Plot.tsx'
import { familyLabel, familyOf } from './timeline/kinds.tsx'
import { collectMarks, makeScale, nearestIndex, zoomView } from './timeline/model.ts'
import type { TimeView } from './timeline/model.ts'
import { CopyFromHere, ReplayControls, useReplay } from './timeline/Replay.tsx'
import { replaySteps } from './timeline/replay.ts'
import { PlayButton, TimeControls, message, useTransport } from './timeline/Transport.tsx'
import './timeline.css'

/** What the instrument needs to know about a stretch of history. */
interface Known extends PlotHistory { worldId: string; landmarks: World['history']['landmarks']; civs: readonly Civ[]; samples: World['stats'] }
const knownOf = (w: World): Known => ({ worldId: w.meta.id, stats: w.stats, samples: w.stats, eras: w.history.eras, last: [w.tick, w.people.count], landmarks: w.history.landmarks, civs: w.civs.all() })
/** History of the shared world as last shown live, so a replay still sits inside the whole of it. */
let shared: Known | null = null
/** The state shown before the latest one, to notice where a private copy branched off. */
let before: { mode: Mode; worldId: string; tick: number } | null = null

const people = (n: number): string => `${n.toLocaleString('en')} ${n === 1 ? 'person' : 'people'}`
const plural = (n: number, one: string, many: string): string => `${n.toLocaleString('en')} ${n === 1 ? one : many}`

/** The time instrument: population over all of history, eras, events, saved moments, and the controls that move time. */
export function Timeline() {
  const world = useStore((s) => s.world)
  return world ? <Instrument key={world.meta.id} world={world} /> : null
}

function Instrument({ world }: { world: World }) {
  const rev = useStore((s) => s.rev)
  const mode = useStore((s) => s.mode)
  const manifest = useStore((s) => s.manifest)
  const events = useStore((s) => s.events)
  const selection = useStore((s) => s.selection)
  const transport = useTransport()

  const root = useRef<HTMLElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const seen = new ResizeObserver(([e]) => setWidth(Math.round(e!.contentRect.width)))
    seen.observe(root.current!)
    return () => seen.disconnect()
  }, [])
  const compact = width < 720

  const [view, setView] = useState<TimeView>(null)
  const [hover, setHover] = useState<Probe | null>(null)
  const [pin, setPin] = useState<Probe | null>(null)
  const [showCivs, setShowCivs] = useState(false)
  const [showControls, setShowControls] = useState(false)
  const [opening, setOpening] = useState<{ text: string; failed?: boolean } | null>(null)
  const [branch, setBranch] = useState<{ worldId: string; tick: number } | null>(null)

  const own = manifest?.worldId === world.meta.id
  const now = world.tick
  const known = useMemo(() => {
    const here = knownOf(world)
    return mode === 'replay' && shared && shared.worldId === here.worldId && shared.last[0] >= now ? shared : here
    // rev marks a change of content inside the same world object
  }, [world, rev, mode, now])
  useEffect(() => {
    if (mode === 'live') shared = knownOf(world)
    if (mode === 'sandbox' && before && before.mode !== 'sandbox' && (before.worldId === world.meta.id || before.worldId === world.meta.parentWorldId)) setBranch({ worldId: world.meta.id, tick: before.tick })
    before = { mode, worldId: world.meta.id, tick: now }
  }, [world, rev, mode, now])
  const end = Math.max(known.last[0], mode === 'replay' && own ? manifest!.tick : 0)

  const snaps = useMemo(() => (own && mode !== 'sandbox' ? manifest!.snapshots.filter((s) => s.tick <= end).sort((a, b) => a.tick - b.tick) : []), [own, manifest, mode, end])
  const marks = useMemo(() => collectMarks(known.landmarks, events, end), [known, events, end])
  const selected = useMemo(() => (selection?.kind === 'event' ? marks.find((m) => m.id === selection.id) ?? null : null), [selection, marks])
  const scale = useMemo(() => makeScale(view, end, Math.max(width, 200)), [view, end, width])

  // Close up, smaller events matter too: fetch what was recorded in the window once it rests.
  useEffect(() => {
    if (!view || view.span > 200 || !own || mode === 'sandbox') return
    const timer = setTimeout(() => void loadEvents(Math.floor(scale.from), Math.ceil(scale.to)).catch(() => {}), 500)
    return () => clearTimeout(timer)
  }, [view, scale, own, mode])

  // ── readout
  const probe = hover ?? pin
  const past = probe && Math.abs(probe.tick - now) >= 2 ? probe : null
  const sample = past ? nearestIndex(known.samples.tick, past.tick) : -1
  const st = known.samples
  const count = past
    ? past.tick > known.last[0] || sample < 0 ? 'No population was recorded for this moment'
      : `${people(st.population[sample] ?? 0)}, ${plural(st.settlements[sample] ?? 0, 'settlement', 'settlements')}${st.civs[sample] ? `, ${plural(st.civs[sample]!, 'civilization', 'civilizations')}` : ''}`
    : `${people(world.people.count)}, ${plural(world.settlements.filter((s) => s.endedTick < 0).length, 'settlement', 'settlements')}`
  // On an event the line also says what its mark stands for.
  const facts = probe?.mark ? `${familyLabel(familyOf(probe.mark.type))}. ${count}` : count
  const title = past && !past.mark && !past.snap ? formatYear(past.tick) : formatDate(past?.tick ?? now)
  const era = known.eras.findLast((e) => e.fromTick <= (past?.tick ?? now))
  const valueText = [title, facts, era?.name, probe?.mark && `${probe.mark.title}. Press Enter to open it`, probe?.snap && 'Saved moment. Press Enter to open it'].filter(Boolean).join('. ')

  const openMoment = async (snap: SnapshotInfo, quiet = false): Promise<boolean> => {
    if (!quiet) { setOpening({ text: `Opening ${formatYear(snap.tick).toLowerCase()}` }); setPin(null) }
    try { const opened = await openSnapshot(snap); setOpening(null); return opened } catch (e) { setOpening({ text: `The saved moment from ${formatYear(snap.tick).toLowerCase()} could not be opened: ${message(e)}`, failed: true }); return false }
  }
  const steps = useMemo(() => replaySteps(snaps), [snaps])
  const replay = useReplay(mode === 'replay' && own, steps, now, openMoment)
  const open = (p: Probe): void => {
    if (p.snap) { if (!(mode === 'replay' && p.snap.tick === now)) void openMoment(p.snap) }
    else if (p.mark) {
      actions.select({ kind: 'event', id: p.mark.id })
      // Ten years to either side give the event panel its causes and effects.
      if (own && p.mark.tick <= manifest!.tick) void loadEvents(Math.max(0, p.mark.tick - 40), p.mark.tick + 40).catch(() => {})
    }
  }
  const back = async (): Promise<void> => {
    setOpening({ text: 'Returning to the shared world' })
    try { if (await returnToLive()) setView(null); setOpening(null) } catch (e) { setOpening({ text: `The shared world could not be loaded: ${message(e)}`, failed: true }) }
  }

  // While a year is pinned, its saved moment or the nearest one is offered as a button.
  const offer = pin && !hover && !pin.mark && snaps.length ? pin.snap ?? snaps[nearestIndex(snaps.map((s) => s.tick), pin.tick)]! : null
  const status = mode === 'sandbox'
    ? { name: 'Private copy', detail: transport.moving ? (transport.measured === null ? 'Running' : `${transport.measured >= 10 ? Math.round(transport.measured).toLocaleString('en') : transport.measured.toFixed(1)} years a second`) : 'Paused' }
    : mode === 'replay' ? { name: 'Saved moment', detail: 'The shared world has moved on since' }
      : { name: 'Shared world', detail: own ? nextUpdate(manifest!.nextRunExpectedAt) : '' }
  const notice = transport.problem || opening?.text
  const failed = transport.problem !== '' || opening?.failed === true
  const zoomTo = (factor: number): void => setView(zoomView(scale, end, factor, view ? (scale.from + scale.to) / 2 : pin?.tick ?? now))
  const zoom = (
    <div className="tl-zoom" role="group" aria-label="Time range">
      <button type="button" aria-expanded={showCivs} onClick={() => setShowCivs(!showCivs)}>Civilizations</button>
      <button type="button" aria-label="Zoom out" disabled={!view} onClick={() => zoomTo(2)}>−</button>
      <button type="button" aria-label="Zoom in" disabled={scale.to - scale.from <= 40} onClick={() => zoomTo(0.5)}>+</button>
      <button type="button" aria-label="Show all of history" disabled={!view} onClick={() => setView(null)}>All</button>
    </div>
  )
  const returning = mode !== 'live' ? <Button className="tl-btn" onClick={() => void back()}>Return to live</Button>
    : steps.length > 1 && <Button className="tl-btn" aria-label="Replay the recorded history" title="Goes through the saved moments of this world, oldest first" disabled={opening !== null && !opening.failed} onClick={replay.toggle}>Replay</Button>

  return (
    <section className="tl" aria-label="Timeline" ref={root} data-compact={compact || undefined}>
      <div className="tl-row">
        <div className="tl-date" data-past={past ? true : undefined}>
          <strong>{title}</strong>
          <span>{facts}</span>
        </div>
        {offer && !compact && <div className="tl-offer"><Button className="tl-btn" onClick={() => void openMoment(offer)}>Open the {offer === pin?.snap ? '' : 'nearest '}saved moment, {formatYear(offer.tick).toLowerCase()}</Button><Button className="tl-btn" tone="quiet" onClick={() => setPin(null)}>Clear</Button></div>}
        {!(offer && !compact) && !compact && <div className="tl-controls">{mode === 'replay' ? <><ReplayControls r={replay} /><CopyFromHere t={transport} /></> : <><PlayButton t={transport} /><TimeControls t={transport} /></>}</div>}
        {compact && <div className="tl-controls">{mode !== 'replay' && <PlayButton t={transport} />}<Button className="tl-btn" aria-expanded={showControls} onClick={() => setShowControls(!showControls)}>{showControls ? 'Less' : 'More'}</Button></div>}
        {!compact && <div className="tl-mode"><p><strong>{status.name}</strong><span>{status.detail}</span></p>{returning}</div>}
      </div>
      {notice && <p className="tl-notice" role={failed ? 'alert' : 'status'}>{notice}{failed ? <> <button type="button" className="k-link" onClick={() => { setOpening(null); transport.dismiss() }}>Dismiss</button></> : '…'}</p>}
      {width > 0 && (
        <div className="tl-stage">
          <Plot history={known} end={end} now={now} branch={mode === 'sandbox' && branch?.worldId === world.meta.id && branch.tick < now ? branch.tick : null} marks={marks} snaps={snaps} scale={scale} setView={setView}
            probe={probe} onHover={setHover} onPin={setPin} selected={selected} onOpen={open} valueText={valueText} compact={compact} toolbar={compact ? 0 : 216} />
          {!compact && zoom}
        </div>
      )}
      {showCivs && width > 0 && <CivBars civs={known.civs} end={end} scale={scale} here={world.civs} selected={selection?.kind === 'civ' ? selection.id : 0} />}
      {compact && offer && <div className="tl-drawer"><Button className="tl-btn" onClick={() => void openMoment(offer)}>Open the saved moment of {formatYear(offer.tick).toLowerCase()}</Button></div>}
      {compact && (showControls || mode !== 'live') && <div className="tl-mode"><p><strong>{status.name}</strong><span>{status.detail}</span></p>{returning}</div>}
      {compact && (showControls || mode === 'replay') && <div className="tl-drawer">{mode === 'replay' ? <ReplayControls r={replay} /> : <TimeControls t={transport} />}{mode === 'replay' && showControls && <CopyFromHere t={transport} />}{showControls && zoom}</div>}
      {transport.prompt}
    </section>
  )
}

function nextUpdate(at: string): string {
  const d = new Date(at)
  if (Number.isNaN(d.getTime())) return ''
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return d.getTime() > Date.now() ? `Next update expected at ${time}` : `Update was expected at ${time}`
}
