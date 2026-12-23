import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react'
import type { ComponentType, LazyExoticComponent } from 'react'
import './shell.css'
import { actions, getState, useStore } from '../state/store.ts'
import type { View } from '../state/store.ts'
import { ErrorBoundary } from './ErrorBoundary.tsx'
import { Header, Nav, VIEWS } from './Header.tsx'
import { Inspector } from './Inspector.tsx'
import { SettingControls } from './Menus.tsx'
import { CameraNotes, Message, ModeStrip, Orientation } from './Notices.tsx'
import { LeftOver } from './PrivateWorld.tsx'
import { Search } from './Search.tsx'
import { Side } from './Side.tsx'
import { Threshold } from './Threshold.tsx'
import { useMedia } from './hooks.ts'
import { readPref, writePref } from './prefs.ts'

const WorldCanvas = lazy(() => import('../three/WorldCanvas.tsx').then((m) => ({ default: m.WorldCanvas })))
const Timeline = lazy(() => import('../panels/Timeline.tsx').then((m) => ({ default: m.Timeline })))
const EventFeed = lazy(() => import('../panels/EventFeed.tsx').then((m) => ({ default: m.EventFeed })))
const FULL: Record<Exclude<View, 'observe'>, LazyExoticComponent<ComponentType>> = {
  map: lazy(() => import('../panels/MapView.tsx').then((m) => ({ default: m.MapView }))),
  peoples: lazy(() => import('../panels/PeoplesView.tsx').then((m) => ({ default: m.PeoplesView }))),
  history: lazy(() => import('../panels/HistoryView.tsx').then((m) => ({ default: m.HistoryView }))),
  measures: lazy(() => import('../panels/MeasuresView.tsx').then((m) => ({ default: m.MeasuresView }))),
  god: lazy(() => import('../panels/GodView.tsx').then((m) => ({ default: m.GodView }))),
  worlds: lazy(() => import('../panels/WorldsView.tsx').then((m) => ({ default: m.WorldsView }))),
}
const typing = (t: EventTarget | null): boolean => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))

/** The frame around the planet: name plate, navigation, events, record, time. */
export function ObservatoryView() {
  const hasWorld = useStore((s) => s.world !== null)
  const view = useStore((s) => s.view)
  const mode = useStore((s) => s.mode)
  const inspecting = useStore((s) => s.selection !== null)
  const quality = useStore((s) => s.quality)
  const compact = useMedia('(max-width: 900px)')
  const [feedPinned, setFeedPinned] = useState(() => readPref('feed') !== 'closed')
  const [sheet, setSheet] = useState<'events' | 'more' | null>(null)
  const [searching, setSearching] = useState(false)
  const focusNext = useRef(false)
  const stage = useRef<HTMLElement>(null)
  const opener = useRef<HTMLElement | null>(null)

  const feedOpen = compact ? sheet === 'events' : feedPinned
  const showFeed = (open: boolean): void => {
    if (compact) { setSheet(open ? 'events' : null); return }
    setFeedPinned(open)
    writePref('feed', open ? 'open' : 'closed')
  }
  useEffect(() => { if (!compact) setSheet(null) }, [compact])
  const closeSearch = useCallback(() => setSearching(false), [])

  // Full views take the keyboard when they open and give it back when they close.
  useEffect(() => {
    if (view !== 'observe') {
      const from = document.activeElement
      if (from instanceof HTMLElement && from !== document.body && !stage.current?.contains(from)) opener.current = from
      stage.current?.focus({ preventScroll: true })
    } else if (opener.current) {
      if (document.activeElement === document.body) opener.current.focus()
      opener.current = null
    }
  }, [view])

  useEffect(() => {
    if (!hasWorld) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || searching) return
      if ((e.key === '/' && !typing(e.target) && !e.ctrlKey && !e.metaKey && !e.altKey) || (e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey))) {
        e.preventDefault()
        setSearching(true)
        return
      }
      if (e.key !== 'Escape') return
      const inRecord = document.activeElement?.closest('.sh-side[data-side="right"]')
      const s = getState()
      if (s.selection && (inRecord || (s.view === 'observe' && !sheet) || compact)) actions.select(null)
      else if (sheet) setSheet(null)
      else if (s.view !== 'observe') actions.open('observe')
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [hasWorld, searching, sheet, compact])

  if (!hasWorld) return <div className="sh-root sh-empty"><Threshold /></div>
  const Full = view === 'observe' ? null : FULL[view]
  const title = VIEWS.find((v) => v.id === view)!.label
  return (
    <div className="sh-root" data-view={view} data-mode={mode} data-quality={quality} data-inspecting={inspecting || undefined}>
      <div className="sh-planet"><ErrorBoundary region="The view of the planet" resetKey={quality}><Suspense fallback={null}><WorldCanvas paused={view !== 'observe'} /></Suspense></ErrorBoundary></div>
      <Nav moreOpen={sheet === 'more'} onMore={() => setSheet(sheet === 'more' ? null : 'more')} onView={() => { setSheet(null); if (compact) actions.select(null) }} />
      <Header onSearch={() => setSearching(true)} />
      <ModeStrip />
      <LeftOver className="sh-strip" />
      <Message />
      {Full ? (
        <main ref={stage} className="sh-stage" tabIndex={-1} aria-label={title} key={view}>
          <button type="button" className="sh-tool sh-stage-close" onClick={() => actions.open('observe')}>Back to planet</button>
          <ErrorBoundary region={title} resetKey={view}><Suspense fallback={null}><Full /></Suspense></ErrorBoundary>
        </main>
      ) : (
        <main className="sh-window">
          <div className="sh-notes">
            {!feedOpen && <button type="button" className="sh-note sh-feed-open" onClick={() => showFeed(true)}>Events</button>}
            <CameraNotes />
          </div>
          <Orientation />
        </main>
      )}
      {feedOpen && (
        <Side side="left" label="Events" away={view !== 'observe'} onClose={() => showFeed(false)} bar={<><h2>Events</h2><span className="sh-grow" /><button type="button" className="sh-tool" onClick={() => showFeed(false)}>Hide</button></>}>
          <ErrorBoundary region="The event list"><Suspense fallback={null}><EventFeed /></Suspense></ErrorBoundary>
        </Side>
      )}
      {sheet === 'more' && (
        <Side side="left" label="More" onClose={() => setSheet(null)} bar={<><h2>More</h2><span className="sh-grow" /><button type="button" className="sh-tool" onClick={() => setSheet(null)}>Close</button></>}>
          <ul className="sh-more">
            {VIEWS.filter((v) => v.more).map((v) => <li key={v.id}><button type="button" aria-current={v.id === view ? 'page' : undefined} onClick={() => { actions.open(v.id); setSheet(null) }}>{v.label}</button></li>)}
          </ul>
          <SettingControls />
        </Side>
      )}
      <Inspector focusNext={focusNext} />
      <div className="sh-time"><ErrorBoundary region="The timeline"><Suspense fallback={null}><Timeline /></Suspense></ErrorBoundary></div>
      {searching && <Search onClose={closeSearch} onPick={() => { focusNext.current = true; setSearching(false); setSheet(null) }} />}
    </div>
  )
}
