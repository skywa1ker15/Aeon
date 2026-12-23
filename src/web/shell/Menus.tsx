import { Suspense, lazy } from 'react'
import { actions, setState, useStore } from '../state/store.ts'
import type { AppState, Overlays } from '../state/store.ts'
import { ErrorBoundary } from './ErrorBoundary.tsx'
import { writePref } from './prefs.ts'

const AudioControl = lazy(() => import('../audio/AudioControl.tsx').then((m) => ({ default: m.AudioControl })))

const SWITCHES: [keyof Omit<Overlays, 'climate'>, string][] = [
  ['territory', 'Territories'], ['settlements', 'Settlements'], ['routes', 'Trade routes'], ['armies', 'Armies and wars'], ['hazards', 'Natural hazards'], ['labels', 'Names'], ['exploration', 'Explored land only'],
]
const GROUND: [Overlays['climate'], string][] = [['none', 'Natural'], ['temperature', 'Temperature'], ['rain', 'Rainfall'], ['biome', 'Biome'], ['vegetation', 'Plant cover']]
const QUALITY: [AppState['quality'], string][] = [['auto', 'Automatic'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High']]

/** What is drawn on the planet. */
export function LayerControls() {
  const overlays = useStore((s) => s.overlays)
  const scoped = useStore((s) => s.selection?.kind === 'civ' || s.follow?.kind === 'civ')
  return (
    <>
      <fieldset className="sh-set">
        <legend>Show on the planet</legend>
        {SWITCHES.map(([key, label]) => (
          <label key={key} className="sh-check">
            <input type="checkbox" checked={overlays[key]} onChange={(e) => actions.overlay({ [key]: e.target.checked })} />
            <span>{label}</span>
          </label>
        ))}
        {overlays.exploration && !scoped && <p className="k-note">Select a civilization to see the land it knows.</p>}
      </fieldset>
      <Choices legend="Colour the land by" name="climate" options={GROUND} value={overlays.climate} onChange={(climate) => actions.overlay({ climate })} />
    </>
  )
}

/** Sound, drawing quality and keys. */
export function SettingControls() {
  const quality = useStore((s) => s.quality)
  return (
    <>
      <div className="sh-set" role="group" aria-label="Sound">
        <p className="sh-legend">Sound</p>
        <ErrorBoundary region="Sound"><Suspense fallback={null}><AudioControl /></Suspense></ErrorBoundary>
      </div>
      <Choices legend="Drawing quality" name="quality" options={QUALITY} value={quality} onChange={(q) => { setState({ quality: q }); writePref('quality', q) }} />
      <div className="sh-set sh-keys">
        <p className="sh-legend">Keys</p>
        <dl><dt><kbd>/</kbd></dt><dd>Search</dd><dt><kbd>Esc</kbd></dt><dd>Close what is open</dd></dl>
      </div>
    </>
  )
}

function Choices<T extends string>({ legend, name, options, value, onChange }: { legend: string; name: string; options: [T, string][]; value: T; onChange: (v: T) => void }) {
  return (
    <fieldset className="sh-set">
      <legend>{legend}</legend>
      <div className="sh-choices">
        {options.map(([id, label]) => (
          <label key={id} className="sh-choice"><input type="radio" name={name} checked={value === id} onChange={() => onChange(id)} /><span>{label}</span></label>
        ))}
      </div>
    </fieldset>
  )
}
