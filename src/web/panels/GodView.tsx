import { useState } from 'react'
import { COMMANDS } from '../../sim/god/commands.ts'
import { useStore } from '../state/store.ts'
import { Empty, Tabs } from '../ui/kit.tsx'
import { CommandForm } from './god/CommandForm.tsx'
import { CommandList, Submit, Trial } from './god/CommandList.tsx'
import { patchDesk, sharedTarget, specOf, useDesk } from './god/desk.ts'
import { Powers } from './god/Powers.tsx'
import { Interventions, Rules } from './god/Record.tsx'
import './god.css'

type Tab = 'commands' | 'record' | 'rules'
let lastTab: Tab = 'commands'

/** Owner command builder: compose, try on a private copy, export for submission. */
export function GodView() {
  const world = useStore((s) => s.world)
  const rev = useStore((s) => s.rev)
  // A private copy shares its desk with the world it was copied from.
  const desk = useStore((s) => sharedTarget(s) ?? s.world?.meta.id ?? '')
  const kind = useDesk(desk).kind
  const [tab, setTab] = useState<Tab>(lastTab)
  const choose = (t: Tab): void => { lastTab = t; setTab(t) }
  const spec = specOf(kind) ?? COMMANDS[0]
  return (
    <div className="gw-view">
      <header className="gw-head">
        <h2>God mode</h2>
        <p>Anyone may try these commands on a private copy of the world, which stays in this browser. Only the owner of the repository can change the shared world, by submitting the exported commands through the owner workflow on GitHub; this page holds no credentials.</p>
      </header>
      {!world ? <Empty>No world is open, so there is nothing to act on. Open or create one under Worlds.</Empty> : (
        <>
          <Tabs label="God mode" value={tab} onChange={choose} tabs={[{ id: 'commands', label: 'Commands' }, { id: 'record', label: 'Past interventions' }, { id: 'rules', label: 'Physical rules' }]} />
          {tab === 'record' && <Interventions world={world} rev={rev} />}
          {tab === 'rules' && <Rules world={world} rev={rev} />}
          {tab === 'commands' && (spec ? (
            <div className="gw-bench">
              <Powers chosen={spec} onChoose={(c) => patchDesk(desk, { kind: c.kind, editing: 0 })} />
              <CommandForm key={spec.kind} world={world} rev={rev} desk={desk} spec={spec} />
              <div className="gw-desk">
                <CommandList world={world} rev={rev} desk={desk} />
                <Trial world={world} desk={desk} />
                <Submit world={world} rev={rev} desk={desk} />
              </div>
            </div>
          ) : <Empty>This version of the engine offers no commands.</Empty>)}
        </>
      )}
    </div>
  )
}
