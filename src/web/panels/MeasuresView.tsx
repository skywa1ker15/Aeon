import { useDeferredValue, useMemo, useState } from 'react'
import './measures.css'
import { useStore } from '../state/store.ts'
import { Empty, EntityLink, Tabs } from '../ui/kit.tsx'
import { Economy } from './measures/Economy.tsx'
import { Genes } from './measures/Genes.tsx'
import { INDEPENDENT, LensProvider, makeLens, whole, WORLD } from './measures/lens.tsx'
import type { Scope } from './measures/lens.tsx'
import { Nature } from './measures/Nature.tsx'
import { Politics } from './measures/Politics.tsx'
import { Population } from './measures/Population.tsx'
import { Simulation } from './measures/Simulation.tsx'
import { summarise } from './measures/summary.ts'
import { Technology } from './measures/Technology.tsx'

const SECTIONS = { population: Population, economy: Economy, politics: Politics, technology: Technology, genes: Genes, nature: Nature, simulation: Simulation }
type Tab = keyof typeof SECTIONS
const TABS: { id: Tab; label: string }[] = [
  { id: 'population', label: 'Population' }, { id: 'economy', label: 'Economy' }, { id: 'politics', label: 'Politics' }, { id: 'technology', label: 'Technology' },
  { id: 'genes', label: 'Life and genes' }, { id: 'nature', label: 'Nature' }, { id: 'simulation', label: 'Simulation' },
]
/** What was open last, so leaving the view and coming back changes nothing. */
const kept: { tab: Tab; scope: Scope } = { tab: 'population', scope: WORLD }

/** Economy, politics, technology, population, genetics, ecology, climate and the simulation itself, counted from the world state. */
export function MeasuresView() {
  const world = useStore((s) => s.world), status = useStore((s) => s.statusText)
  // A running sandbox changes the world many times a second; the figures may lag a frame behind the controls.
  const rev = useDeferredValue(useStore((s) => s.rev))
  const [tab, setTab] = useState(kept.tab)
  const [scope, setScope] = useState(kept.scope)
  const lens = useMemo(() => (world ? makeLens(world, rev, scope) : null), [world, rev, scope])
  const summary = useMemo(() => (lens ? summarise(lens) : null), [lens])
  if (!lens || !summary) return <div className="ms-root"><Empty>{status}</Empty></div>
  const Section = SECTIONS[tab]
  const none = lens.peopleOf.get(INDEPENDENT) ?? 0
  return (
    <LensProvider value={lens}>
      <div className="ms-root">
        <header className="ms-top">
          <h1>{summary.headline}</h1>
          <p>{summary.body.map((p, i) => (typeof p === 'string' ? p : <EntityLink key={i} to={p.to}>{p.text}</EntityLink>))}</p>
        </header>
        <div className="ms-bar">
          <Tabs label="Measures" tabs={TABS} value={tab} onChange={(t) => { kept.tab = t; setTab(t) }} />
          {lens.civs.length > 0 && (
            <label className="ms-scope"><span>Count</span>
              <select value={lens.scope} onChange={(e) => { kept.scope = Number(e.target.value); setScope(kept.scope) }}>
                <option value={WORLD}>Whole world ({whole(lens.alive)})</option>
                {lens.civs.map((c) => <option key={c.id} value={c.id}>{c.name} ({whole(lens.peopleOf.get(c.id) ?? 0)})</option>)}
                {none > 0 && <option value={INDEPENDENT}>No civilization ({whole(none)})</option>}
              </select>
            </label>
          )}
        </div>
        <div className="ms-panel" role="tabpanel" aria-label={TABS.find((t) => t.id === tab)!.label} key={tab}><Section /></div>
      </div>
    </LensProvider>
  )
}
