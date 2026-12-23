import { useCallback, useEffect, useMemo, useState } from 'react'
import { SEASONS } from '../../../sim/constants.ts'
import { personBiography } from '../../../sim/history/narrative.ts'
import { nounOf, TECH_DEFS } from '../../../sim/systems/techdefs.ts'
import type { HistoricalEvent, World } from '../../../sim/types.ts'
import { eventCoverage, loadEvents } from '../../state/data.ts'
import { useStore } from '../../state/store.ts'
import { Button, Empty, EntityLink, Rows, Section } from '../../ui/kit.tsx'
import { openHistory } from '../historyReading.ts'
import type { Reader } from './kin.ts'
import { allEvents, kinIndex } from './model.ts'
import type { Subject } from './model.ts'
import { Gauge, PersonLink, Sentence } from './parts.tsx'
import * as say from './words.ts'

const FIRST_EVENTS = 8
/** Event files fetched without asking. */
const FEW_FILES = 3

export function LifeTab({ w, rev, s, kin }: { w: World; rev: number; s: Subject; kin: Reader }) {
  const loaded = useStore((st) => st.events)
  const events = useMemo(() => allEvents(w, loaded), [w, rev, loaded])
  const own = useMemo(() => events.filter((e) => e.people.includes(s.id)), [events, s.id])
  const story = useMemo(() => {
    const row = s.now?.row
    const record = row === undefined ? (kinIndex(w).dead.get(s.id) ?? kin.records().find((r) => r.id === s.id)) : undefined
    const who = row ?? record
    if (who === undefined) return []
    // The memories follow below with their links, so the paragraph that lists them is left out here.
    return personBiography(w, who, own, kin.records()).split('\n\n').filter((p) => !/^What s?he remember/.test(p)).map((p) => p.replace(/in year -(\d+)/g, '$1 years before the record begins'))
  }, [w, s, own, kin])
  const n = s.now
  const aboard = w.exploration?.space?.find((x) => x.station?.crew.includes(s.id))?.station
  const place = (id: number) => { const p = w.settlements.get(id); return p ? <EntityLink to={{ kind: 'settlement', id }}>{p.name}</EntityLink> : null }
  const civ = w.civs.get(s.civ), faith = w.religions.get(s.religion), tongue = w.languages.get(s.language), culture = w.cultures.get(s.culture)
  const people = civ ? <><EntityLink to={{ kind: 'civ', id: civ.id }}>{civ.name}</EntityLink>{culture && culture.name !== civ.name && <>, of <EntityLink to={{ kind: 'culture', id: culture.id }}>{culture.name}</EntityLink> culture</>}</>
    : culture ? <><EntityLink to={{ kind: 'culture', id: culture.id }}>{culture.name}</EntityLink>, under no ruler</> : null
  const shared: [string, React.ReactNode][] = [
    ['Partner', s.spouse ? <PersonLink id={s.spouse} kin={kin} /> : null], ['People', people],
    ['Faith', faith ? <EntityLink to={{ kind: 'religion', id: faith.id }}>{faith.name}</EntityLink> : 'None recorded'], ['Language', tongue ? <EntityLink to={{ kind: 'language', id: tongue.id }}>{tongue.name}</EntityLink> : null],
    ['Born', <>{w.settlements.has(s.birthSettlement) && <>{place(s.birthSettlement)}, </>}{SEASONS[((s.born % 4) + 4) % 4]}, {say.yearText(s.born)}</>],
  ]
  return (
    <>
      <Section title={n ? `This ${SEASONS[((w.tick % 4) + 4) % 4]}` : 'The end'}>
        {n ? <>
          <p className="pp-lead">{s.given} {say.doing(n.action)}{n.army > 0 && w.armies.get(n.army) ? ` with ${w.armies.get(n.army)!.name}` : ''}.</p>
          <Rows rows={[['Work', say.occupation(s.occupation)], ['Home', place(s.settlement)], ['Aboard', aboard ? `${aboard.name}, a station in orbit, since ${say.yearText(aboard.crewSince)}` : null], ...shared, ['Standing', say.standing(n.status)], ['Wealth', wealth(w, s)]]} />
          <div className="pp-goal"><p>{say.Their(s)} aim is to {say.goal(n.goal)}.</p><Gauge label="Progress" value={n.goalProgress} words={say.progress(n.goalProgress)} /></div>
        </> : <>
          <p className="pp-lead">{s.given} {say.deathWords(s.cause)}{w.settlements.has(s.settlement) && <> in {place(s.settlement)}</>} in {say.yearText(s.died)}. {s.deathEvent > 0 && events.some((e) => e.id === s.deathEvent) && <EntityLink to={{ kind: 'event', id: s.deathEvent }}>See how it happened</EntityLink>}</p>
          <Rows rows={[['Last work', say.occupation(s.occupation)], ...shared, ['Standing', s.inner ? say.standing(s.inner.status) : null]]} />
        </>}
      </Section>
      {story.length > 0 && <Section title="Life story"><div className="pp-story">{story.map((p, i) => <p key={i}>{p}</p>)}</div></Section>}
      <Section title={n ? 'What stays in memory' : 'What stayed in memory'}>
        {s.memories.length === 0 ? <Empty>{!s.detail ? say.unkept(s, 'memories') : `${s.given} ${n ? 'carries' : 'carried'} no strong memories.`}</Empty>
          : <ul className="pp-memories">{[...s.memories].sort((a, b) => b.tick - a.tick).map((m, i) => <li key={i}><Memory s={s} m={m} kin={kin} events={events} /></li>)}</ul>}
      </Section>
      <Events w={w} s={s} own={own} events={events} />
    </>
  )
}

function Memory({ s, m, kin, events }: { s: Subject; m: Subject['memories'][number]; kin: Reader; events: HistoricalEvent[] }) {
  const [withRef, plain] = say.memory(s, m.kind)
  const kind = say.refersTo(m.kind)
  // A reference counts as an event only when that event happened when the memory was made.
  const event = kind !== 'person' && m.ref > 0 ? events.find((e) => e.id === m.ref && Math.abs(e.tick - m.tick) <= 4) : undefined
  const tech = kind === 'tech' && !event && m.ref > 0 && TECH_DEFS[m.ref] ? nounOf(TECH_DEFS[m.ref]!) : undefined
  const person = kind === 'person' && m.ref > 0 && kin.subject(m.ref)
  return (
    <>
      <p>{person ? <Sentence text={withRef} part={<PersonLink id={m.ref} kin={kin} />} /> : tech ? <Sentence text={withRef} part={tech} /> : plain}</p>
      {event && <p><EntityLink to={{ kind: 'event', id: event.id }}>{event.title}</EntityLink></p>}
      <small>{say.cap(say.yearText(m.tick))}, {say.weight(m.valence)}</small>
    </>
  )
}

function Events({ w, s, own, events }: { w: World; s: Subject; own: HistoricalEvent[]; events: HistoricalEvent[] }) {
  const [all, setAll] = useState(false)
  const [reading, setReading] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle')
  const start = Math.max(0, s.born), end = s.died >= 0 ? s.died : w.tick
  const missing = useMemo(() => { const c = eventCoverage(start, end); return c.needed - c.loaded }, [events, start, end])
  const gap = missing > 0 && reading !== 'done'
  const span = `${say.yearText(start)} to ${say.yearText(end)}`
  const read = useCallback(() => { setReading('busy'); loadEvents(start, end).then(() => setReading('done'), () => setReading('failed')) }, [start, end])
  // A short stretch is fetched at once; a long life waits for the button.
  useEffect(() => { if (missing > 0 && missing <= FEW_FILES && reading === 'idle') read() }, [missing, reading, read])
  const shown = all ? own : own.slice(-FIRST_EVENTS)
  return (
    <Section title="In the history">
      {own.length === 0 ? <Empty>No event {gap ? 'read so far' : 'on record'} names {s.given}.</Empty>
        : <ol className="pp-events">{shown.map((e) => <li key={e.id}><time>Year {say.yearOf(e.tick).toLocaleString('en')}</time><EntityLink to={{ kind: 'event', id: e.id }}>{e.title}</EntityLink></li>)}</ol>}
      {own.length > FIRST_EVENTS && <Button tone="quiet" className="pp-wide" onClick={() => setAll(!all)}>{all ? `Show the latest ${FIRST_EVENTS}` : `Show all ${own.length} events`}</Button>}
      {gap && <Button className="pp-wide" disabled={reading === 'busy'} onClick={read}>{reading === 'busy' ? `Reading ${span}` : `Read events from ${span}`}</Button>}
      <Button className="pp-wide" onClick={() => openHistory({ kind: 'person', id: s.id })}>Read {say.their(s)} chronicle</Button>
      {reading === 'failed' && <p className="k-note" role="status">The events from {span} could not all be read. The ones that arrived are shown above.</p>}
    </Section>
  )
}

/** Where a person's belongings stand among the grown people of the same place. */
function wealth(w: World, s: Subject): string {
  const p = w.people, mine = s.now!.wealth
  if ((w.tick - s.born) / 4 < 15) return 'Depends on the family'
  let less = 0, n = 0
  for (let r = 0; r < p.count; r++) if (p.settlement[r] === s.settlement && !p.dead[r] && r !== s.now!.row && w.tick - p.bornTick[r]! >= 60) { n++; if (p.wealth[r]! < mine) less++ }
  if (n < 5) return ''
  const here = w.settlements.get(s.settlement)?.name ?? 'this place', share = Math.round((less / n) * 100)
  return less === n ? `Owns more than any other adult in ${here}` : share === 0 ? `Among the poorest adults in ${here}` : `Owns more than ${share}% of the adults in ${here}`
}
