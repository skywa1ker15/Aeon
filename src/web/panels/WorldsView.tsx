import { useState } from 'react'
import { useStore } from '../state/store.ts'
import { Empty, Tabs } from '../ui/kit.tsx'
import { Runs, Snapshots, Storage } from './god/Archive.tsx'
import { PrivateWorlds } from './god/Private.tsx'
import { recipeOf } from './god/recipe.ts'
import type { Recipe } from './god/recipe.ts'
import { PublishedWorlds, ThisWorld } from './god/ThisWorld.tsx'
import './god.css'

type Tab = 'this' | 'snapshots' | 'runs' | 'private'
let lastTab: Tab | null = null

/** The open world, the published ones and their past, and private worlds in this browser. */
export function WorldsView() {
  const world = useStore((s) => s.world)
  const rev = useStore((s) => s.rev)
  const [picked, setPicked] = useState(lastTab)
  const [recipe, setRecipe] = useState<Recipe | null>(null)
  const choose = (t: Tab): void => { lastTab = t; setPicked(t) }
  const tab = picked ?? (world ? 'this' : 'private')
  return (
    <div className="gw-view">
      <header className="gw-head"><h2>Worlds</h2></header>
      <Tabs label="Worlds" value={tab} onChange={(t) => { setRecipe(null); choose(t) }}
        tabs={[{ id: 'this', label: 'This world' }, { id: 'snapshots', label: 'Snapshots' }, { id: 'runs', label: 'Runs and storage' }, { id: 'private', label: 'Private worlds' }]} />
      {tab === 'this' && <>{world ? <ThisWorld world={world} rev={rev} onGrow={() => { setRecipe(recipeOf(world)); choose('private') }} /> : <Empty>No world is open.</Empty>}<PublishedWorlds /></>}
      {tab === 'snapshots' && <Snapshots />}
      {tab === 'runs' && <div className="gw-archive"><Runs /><Storage /></div>}
      {tab === 'private' && <PrivateWorlds from={recipe} />}
    </div>
  )
}
