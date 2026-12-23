import { useMemo, useState } from 'react'
import type { World } from '../../sim/types.ts'
import { useStore } from '../state/store.ts'
import { Empty, Tabs } from '../ui/kit.tsx'
import './person.css'
import { BodyTab } from './person/BodyTab.tsx'
import { deeds } from './person/deeds.ts'
import { FamilyTab } from './person/FamilyTab.tsx'
import { useKin } from './person/kin.ts'
import { LifeTab } from './person/LifeTab.tsx'
import { MindTab } from './person/MindTab.tsx'
import { Ref, Sentence } from './person/parts.tsx'
import { Portrait } from './person/Portrait.tsx'
import { lifeLine, occupation, significance } from './person/words.ts'

const TABS = [{ id: 'life', label: 'Life' }, { id: 'family', label: 'Family' }, { id: 'mind', label: 'Mind' }, { id: 'body', label: 'Body' }] as const
type Tab = (typeof TABS)[number]['id']
const FIRST_DEEDS = 4
/** Going from one person to the next keeps the page that was open. */
let lastTab: Tab = 'life'

/** Everything known about one person, living or dead: life, family, mind and body. */
export function PersonPanel({ id }: { id: number }) {
  const w = useStore((s) => s.world)
  const rev = useStore((s) => s.rev)
  return w ? <Profile w={w} rev={rev} id={id} /> : <Empty>No world is loaded.</Empty>
}

function Profile({ w, rev, id }: { w: World; rev: number; id: number }) {
  const kin = useKin(w, rev)
  const s = kin.subject(id)
  const [tab, setTab] = useState<Tab>(lastTab)
  const [more, setMore] = useState(false)
  const done = useMemo(() => (s ? deeds(w, s) : []), [w, rev, s])
  if (s === undefined) return <Empty>Looking for this person in the archive of the dead.</Empty>
  if (s === null) return <Empty>No record of person {id} exists in this world at year {Math.floor(w.tick / 4).toLocaleString('en')}.</Empty>
  const home = w.settlements.get(s.settlement)
  return (
    <article className="pp" aria-label={s.name}>
      <header className="pp-head">
        <Portrait w={w} s={s} className="pp-portrait" />
        <div>
          <h2>{s.name}</h2>
          <p>{lifeLine(s, w.tick)}.</p>
          <p>{occupation(s.occupation)}{home && <> {s.died < 0 ? 'in' : 'of'} <Ref to={{ kind: 'settlement', id: home.id }}>{home.name}</Ref></>}.</p>
          <p className="pp-quiet">{significance(s)}</p>
        </div>
      </header>
      {done.length > 0 && <ul className="pp-deeds">{(more ? done : done.slice(0, FIRST_DEEDS)).map((d, i) => <li key={i}><Sentence text={d.text} part={<Ref to={d.to}>{d.name}</Ref>} /></li>)}{done.length > FIRST_DEEDS && <li><button type="button" className="k-link" onClick={() => setMore(!more)}>{more ? 'Show fewer' : `Show ${done.length - FIRST_DEEDS} more`}</button></li>}</ul>}
      <div className="pp-tabs"><Tabs tabs={[...TABS]} value={tab} label={`About ${s.name}`} onChange={(t) => { lastTab = t; setTab(t) }} /></div>
      <div role="tabpanel" aria-label={TABS.find((t) => t.id === tab)!.label}>
        {tab === 'life' && <LifeTab key={id} w={w} rev={rev} s={s} kin={kin} />}
        {tab === 'family' && <FamilyTab w={w} s={s} kin={kin} />}
        {tab === 'mind' && <MindTab key={id} w={w} s={s} />}
        {tab === 'body' && <BodyTab w={w} rev={rev} s={s} kin={kin} />}
      </div>
    </article>
  )
}
