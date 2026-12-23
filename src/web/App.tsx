import { useEffect } from 'react'
import { ErrorBoundary } from './shell/ErrorBoundary.tsx'
import { ObservatoryView } from './shell/ObservatoryView.tsx'
import { LeaveQuestion } from './shell/PrivateWorld.tsx'
import { readPref } from './shell/prefs.ts'
import { loadLive } from './state/data.ts'
import { setState } from './state/store.ts'
import type { AppState } from './state/store.ts'

const QUALITIES: AppState['quality'][] = ['auto', 'low', 'medium', 'high']

/** Starts the data client and the soundscape, then hands the screen to the frame. */
export function App() {
  useEffect(() => {
    const still = matchMedia('(prefers-reduced-motion: reduce)')
    const sync = (): void => setState({ reducedMotion: still.matches })
    const saved = QUALITIES.find((q) => q === readPref('quality'))
    if (saved) setState({ quality: saved })
    sync()
    still.addEventListener('change', sync)
    let gone = false
    let stopSound = (): void => {}
    // Sound code is not needed for the first paint.
    void import('./audio/soundscape.ts').then((m) => { if (!gone) stopSound = m.startSoundscape() }).catch((e: unknown) => console.error('Sound is unavailable', e))
    loadLive().catch((e: unknown) => setState({ status: 'error', statusText: e instanceof Error ? e.message : String(e) }))
    return () => { gone = true; stopSound(); still.removeEventListener('change', sync) }
  }, [])
  return <ErrorBoundary region="AEON"><ObservatoryView /><LeaveQuestion /></ErrorBoundary>
}
