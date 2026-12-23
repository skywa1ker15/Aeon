import { Suspense, lazy, useEffect, useRef, useState } from 'react'
import type { ComponentType, RefObject } from 'react'
import { actions, useStore } from '../state/store.ts'
import type { Selection } from '../state/store.ts'
import { ErrorBoundary } from './ErrorBoundary.tsx'
import { Side } from './Side.tsx'
import { canFollow, cellOf, levelOf, nameOf, sameEntity } from './entity.ts'

type Record_ = ComponentType<{ id: number }>
const nature = () => import('../panels/NaturePanels.tsx')
const worldviews = () => import('../panels/WorldviewPanels.tsx')
const events = () => import('../panels/EventPanel.tsx')
const PANELS: Record<Selection['kind'], Record_> = {
  person: lazy(() => import('../panels/PersonPanel.tsx').then((m) => ({ default: m.PersonPanel }))),
  settlement: lazy(() => import('../panels/SettlementPanel.tsx').then((m) => ({ default: m.SettlementPanel }))),
  civ: lazy(() => import('../panels/CivPanel.tsx').then((m) => ({ default: m.CivPanel }))),
  religion: lazy(() => worldviews().then((m) => ({ default: m.ReligionPanel }))),
  language: lazy(() => worldviews().then((m) => ({ default: m.LanguagePanel }))),
  culture: lazy(() => worldviews().then((m) => ({ default: m.CulturePanel }))),
  ideology: lazy(() => worldviews().then((m) => ({ default: m.IdeologyPanel }))),
  species: lazy(() => nature().then((m) => ({ default: m.SpeciesPanel }))),
  disease: lazy(() => nature().then((m) => ({ default: m.DiseasePanel }))),
  cell: lazy(() => nature().then((m) => ({ default: m.CellPanel }))),
  event: lazy(() => events().then((m) => ({ default: m.EventPanel }))),
  war: lazy(() => events().then((m) => ({ default: m.WarPanel }))),
}
interface Visit { selection: Selection; top: number }

/** The record of whatever is selected, with the way back through earlier selections. */
export function Inspector({ focusNext }: { /** Set when the next selection should take keyboard focus. */ focusNext: RefObject<boolean> }) {
  const selection = useStore((s) => s.selection)
  const world = useStore((s) => s.world)
  const following = useStore((s) => sameEntity(s.follow, s.selection))
  const loaded = useStore((s) => s.events)
  useStore((s) => s.rev)
  const [trail, setTrail] = useState<Visit[]>([])
  const last = useRef<Selection | null>(null)
  const returning = useRef<Visit | null>(null)
  const body = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const was = last.current, back = returning.current, asked = focusNext.current
    last.current = selection
    returning.current = null
    focusNext.current = false
    if (!selection) { setTrail([]); return }
    const el = body.current
    if (!el) return
    // A link that opened this record is gone by now; keep the keyboard here.
    if (asked || (was && document.activeElement === document.body)) el.focus({ preventScroll: true })
    if (sameEntity(was, selection)) return
    if (!back && was) { const top = el.scrollTop; setTrail((t) => [...t, { selection: was, top }].slice(-40)) }
    el.scrollTop = 0
    if (back) requestAnimationFrame(() => requestAnimationFrame(() => { el.scrollTop = back.top }))
  }, [selection, focusNext])

  if (!selection || !world) return null
  const Panel = PANELS[selection.kind]
  const before = trail.at(-1)
  const beforeName = before ? nameOf(world, loaded, before.selection) : null
  const cell = cellOf(world, loaded, selection)
  const key = `${selection.kind}${selection.id}`
  const bar = (
    <>
      {before && (
        <button type="button" className="sh-tool sh-back" aria-label={beforeName ? `Back to ${beforeName}` : undefined} title={beforeName ?? undefined}
          onClick={() => { returning.current = before; setTrail((t) => t.slice(0, -1)); actions.select(before.selection) }}>
          Back{beforeName && <span> to {beforeName}</span>}
        </button>
      )}
      <span className="sh-grow" />
      {(following || canFollow(world, selection)) && <button type="button" className="sh-tool" aria-pressed={following} onClick={() => actions.follow(following ? null : selection)}>{following ? 'Following' : 'Follow'}</button>}
      {cell >= 0 && <button type="button" className="sh-tool" onClick={() => { actions.open('observe'); actions.flyTo(cell, levelOf(selection)) }}>Show on planet</button>}
      <button type="button" className="sh-tool" onClick={() => actions.select(null)}>Close</button>
    </>
  )
  return (
    <Side side="right" label={nameOf(world, loaded, selection) ?? 'Record'} bar={bar} onClose={() => actions.select(null)} bodyRef={body}>
      <ErrorBoundary region="This record" resetKey={key}>
        <Suspense fallback={null}><Panel key={key} id={selection.id} /></Suspense>
      </ErrorBoundary>
    </Side>
  )
}
