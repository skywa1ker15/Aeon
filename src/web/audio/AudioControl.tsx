import type { CSSProperties } from 'react'
import { setState, useStore } from '../state/store.ts'
import type { AppState } from '../state/store.ts'
import { Note } from '../ui/kit.tsx'
import './audio.css'

const change = (patch: Partial<AppState['audio']>): void => setState((s) => ({ audio: { ...s.audio, ...patch } }))

/** Mute button and volume slider for the ambience. Sound is off until the visitor turns it on. */
export function AudioControl() {
  const { muted, volume } = useStore((s) => s.audio)
  if (typeof AudioContext === 'undefined') return <Note>This browser cannot play the ambience.</Note>
  const silent = muted || volume === 0
  const percent = Math.round(volume * 100)
  const action = silent ? 'Turn sound on' : 'Mute sound'
  return (
    <div className="audio-control" role="group" aria-label="Sound" data-silent={silent}>
      <button type="button" aria-label={action} title={action} onClick={() => change(silent ? { muted: false, volume: volume || 0.6 } : { muted: true })}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5Z" />
          {silent ? <path d="m16 9.5 5 5m0-5-5 5" /> : <path d={volume > 0.5 ? 'M15.4 9.2a4 4 0 0 1 0 5.6M18 6.6a7.6 7.6 0 0 1 0 10.8' : 'M15.4 9.2a4 4 0 0 1 0 5.6'} />}
        </svg>
      </button>
      {/* Moving the slider is a clear wish to hear something, so it also unmutes. */}
      <input type="range" min={0} max={100} step={5} value={percent} aria-label="Volume" aria-valuetext={muted ? `${percent} percent, muted` : `${percent} percent`}
        style={{ '--at': `${percent}%` } as CSSProperties} onChange={(e) => change({ volume: Number(e.target.value) / 100, muted: false })} />
    </div>
  )
}
