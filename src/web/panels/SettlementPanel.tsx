import { useMemo, useState } from 'react'
import { BUILDINGS, GOODS } from '../../sim/constants.ts'
import type { Settlement, World } from '../../sim/types.ts'
import { distanceKm } from '../../sim/core/geo.ts'
import { bitHas } from '../../sim/core/bitset.ts'
import { describeName } from '../../sim/systems/language/names.ts'
import { useStore } from '../state/store.ts'
import { Bars, Button, Empty, EntityLink, Meter, Note, Rows, Section, Tabs, formatDate, formatNumber, humanize } from '../ui/kit.tsx'
import { goodsOf, isLiving, knownList, notable, occupationName, placeOf, routesOf, summarizePeople, techName } from './civData.ts'
import type { PeopleSummary } from './civData.ts'
import {
  AgePyramid, Chart, EventHistory, Gauge, Gauges, GoodsTable, Header, Item, Knowledge, MixLine, More, Notables, PersonRef, Ref, ResidentList, Routes, amount, joined, plural, sentence, share, techNames, visit, wordFor, yearOf,
} from './civParts.tsx'
import { openHistory } from './historyReading.ts'

type Tab = 'life' | 'people' | 'goods' | 'knowledge' | 'history'
const TABS: { id: Tab; label: string }[] = [
  { id: 'life', label: 'Life' }, { id: 'people', label: 'People' }, { id: 'goods', label: 'Goods' }, { id: 'knowledge', label: 'Knowledge' }, { id: 'history', label: 'History' },
]
interface Props { w: World; rev: number; s: Settlement; people: PeopleSummary }

/** Record of a band, village, town or city, inhabited or not. */
export function SettlementPanel({ id }: { id: number }) {
  const w = useStore((x) => x.world)
  const rev = useStore((x) => x.rev)
  const [tab, setTab] = useState<Tab>('life')
  const s = w?.settlements.get(id)
  const people = useMemo(() => (w ? summarizePeople(w, (x) => x === id) : null), [w, rev, id])
  if (!w || !people) return <Empty>No world is open.</Empty>
  if (!s) return <Empty>This world has no settlement with number {id}.</Empty>
  const living = isLiving(s)
  const war = s.besiegedBy ? w.wars.get(s.besiegedBy) : undefined
  const props: Props = { w, rev, s, people }
  return (
    <article className="cv">
      <Header name={s.name}>
        {living ? (
          <>{s.kind === 'band' ? 'A band on the move' : `A ${s.kind}`} of {plural(people.rows.length, 'person', 'people')}
            {s.civId > 0 ? <>, {w.civs.get(s.civId)?.capitalId === s.id ? 'the capital of' : 'part of'} <Ref w={w} kind="civ" id={s.civId} />.</> : '. It answers to no larger state.'}</>
        ) : (
          <>{humanize(s.kind)} left empty in year {yearOf(s.endedTick)}, {plural(Math.max(0, Math.round((s.endedTick - s.foundedTick) / 4)), 'year')} after it was founded. {s.endCause && `Why: ${sentence(s.endCause)}`}</>
        )}
      </Header>
      {living && s.occupierId > 0 && s.occupierId !== s.civId && <p className="cv-alert">Occupied by the forces of <Ref w={w} kind="civ" id={s.occupierId} />.</p>}
      {living && s.besiegedBy > 0 && <p className="cv-alert">Under siege{war && <> in <EntityLink to={{ kind: 'war', id: war.id }}>{war.name}</EntityLink></>}.</p>}
      <div className="cv-actions">
        <Button onClick={() => visit(s.cell, 'globe')}>Find on the globe</Button>
      </div>
      <div className="cv-tabs cv-loose"><Tabs label={`Parts of the record of ${s.name}`} tabs={TABS} value={tab} onChange={setTab} /></div>
      <div role="tabpanel" aria-label={TABS.find((t) => t.id === tab)!.label} key={`${id}-${tab}`}>
        {tab === 'life' && <Life {...props} />}
        {tab === 'people' && <People {...props} />}
        {tab === 'goods' && <Goods {...props} />}
        {tab === 'knowledge' && <Knowing {...props} />}
        {tab === 'history' && <Past {...props} />}
      </div>
    </article>
  )
}

// ───────── life
const foodWord = (f: number): string => (f < 0.5 ? 'Starving' : f < 0.9 ? 'Short' : f < 1.2 ? 'Enough' : 'Plenty')
function Life({ w, s, people }: Props) {
  const living = isLiving(s)
  const place = useMemo(() => placeOf(w, s.cell), [w, s.cell])
  const meaning = useMemo(() => describeName(w, s.languageId, s.name), [w, s])
  const hazards = w.hazards.filter((h) => h.cell === s.cell || h.cells.includes(s.cell))
  const buildings = [...s.buildings].map((n, i) => ({ n, i })).filter((b) => b.n > 0).sort((a, b) => b.n - a.n)
  const p = w.planet
  const famine = living ? s.accounts?.famineId ?? 0 : 0
  return (
    <>
      <Section title="Place">
        <Rows rows={[
          ['Name', meaning && `It means “${meaning}”`],
          ['Ground', place.ground],
          ['Position', place.coordinates],
          ['This season', `${Math.round(p.temp[s.cell]! / 100)} °C, ${p.rain[s.cell]} mm of rain${p.snow[s.cell]! > 40 ? ', snow on the ground' : ''}`],
          ['Moving to', s.mobile && s.destCell >= 0 && s.destCell !== s.cell ? `${humanize(placeOf(w, s.destCell).ground).split(',')[0]}, ${formatNumber(Math.round(distanceKm(p, s.cell, s.destCell)))} km away` : null],
        ]} />
      </Section>
      <Section title="Dangers now">
        {hazards.length || people.ill.length || famine ? (
          <ul className="cv-list cv-tight">
            {famine > 0 && <Item title={<EntityLink to={{ kind: 'event', id: famine }}>Famine</EntityLink>} value={`${plural(s.hungerSeasons, 'season')} of hunger`} />}
            {hazards.map((h) => <Item key={`h${h.id}`} title={h.eventId ? <EntityLink to={{ kind: 'event', id: h.eventId }}>{h.name || humanize(h.kind)}</EntityLink> : h.name || humanize(h.kind)} value={wordFor(h.severity, ['Mild', 'Moderate', 'Severe', 'Extreme'])}>{h.name && h.name.toLowerCase() !== h.kind ? `${humanize(h.kind)} since` : 'Since'} {formatDate(h.startTick).toLowerCase()}.</Item>)}
            {people.ill.map(([id, n]) => <Item key={`d${id}`} title={<Ref w={w} kind="disease" id={id} none="An unnamed illness" />} value={`${n} ill`}>{share(n, people.rows.length)} of the residents.</Item>)}
          </ul>
        ) : <Empty>{living ? 'No natural hazard or illness is recorded here.' : 'No natural hazard is recorded here.'}</Empty>}
      </Section>
      {living && (
        <Section title="Living conditions">
          <Gauges>
            <Meter label="Food" value={s.foodSecurity / 1.5} text={`${foodWord(s.foodSecurity)} ${Math.round(s.foodSecurity * 100)}%`} color={s.foodSecurity < 0.9 ? 'var(--bad)' : 'var(--text-2)'} />
            <Meter label="Water" value={s.waterSecurity / 1.5} text={`${s.waterSecurity < 0.5 ? 'Scarce' : s.waterSecurity < 0.9 ? 'Short' : s.waterSecurity < 1.2 ? 'Enough' : 'Plenty'} ${Math.round(s.waterSecurity * 100)}%`} color={s.waterSecurity < 0.9 ? 'var(--bad)' : 'var(--text-2)'} />
            <Gauge label="Housing" value={s.housing} words={['Exposed', 'Crowded', 'Basic', 'Good', 'Ample']} alarm={s.housing < 0.25} />
            <Gauge label="Sanitation" value={s.sanitation} words={['Foul', 'Poor', 'Fair', 'Clean', 'Very clean']} alarm={s.sanitation < 0.25} />
            <Gauge label="Prosperity" value={s.prosperity} words={['Destitute', 'Poor', 'Modest', 'Well off', 'Rich']} alarm={s.prosperity < 0.15} />
            <Gauge label="Unrest" value={s.unrest} words={['Calm', 'Grumbling', 'Tense', 'Angry', 'Near revolt']} alarm={s.unrest > 0.5} />
          </Gauges>
          <Note>Food and water show what is available for the coming year as a share of what is needed. Housing shows how many of the people have shelter.{s.hungerSeasons > 0 && ` People here have been hungry for ${plural(s.hungerSeasons, 'season')} in a row.`}</Note>
        </Section>
      )}
      <Section title="Buildings">
        {buildings.length ? <dl className="cv-counts">{buildings.map(({ n, i }) => <div key={i}><dt>{humanize(BUILDINGS[i]!)}</dt><dd>{n.toLocaleString('en')}</dd></div>)}</dl> : <Empty>{s.mobile ? 'Nothing permanent. The group carries its shelters with it.' : 'No buildings stand here.'}</Empty>}
        {living && s.works && BUILDINGS[s.works.building] && <Note>Being built now: {BUILDINGS[s.works.building]!.replaceAll('_', ' ')}.</Note>}
      </Section>
      <Rockets w={w} s={s} />
    </>
  )
}

/** What has left the spaceport of this place, and who is up there now. */
function Rockets({ w, s }: { w: World; s: Settlement }) {
  const x = w.exploration?.space?.find((o) => o.homeId === s.id)
  if (!x) return null
  const up = x.satellites.filter((end) => end > w.tick).length, st = x.station
  return (
    <Section title="Space flight">
      <Rows rows={[
        ['Rockets launched', x.launches.toLocaleString('en')],
        ['Satellites at work', up > 0 ? up : 'None'],
        ['Crews', x.flights + x.lost > 0 ? `${plural(x.flights, 'crew')} came back${x.lost > 0 ? `, ${plural(x.lost, 'person', 'people')} died` : ''}` : 'Nobody has flown yet'],
        ['Grounded', x.groundedUntil > w.tick ? `No crew flies before ${formatDate(x.groundedUntil).toLowerCase()}` : null],
        ['Station', st && <>{st.eventId > 0 ? <EntityLink to={{ kind: 'event', id: st.eventId }}>{st.name}</EntityLink> : st.name}, since {formatDate(st.builtTick).toLowerCase()}</>],
        ['Aboard now', st && joined(st.crew.map((id) => <PersonRef key={id} w={w} id={id} />))],
        ['Stores aboard', st && `For ${plural(st.supplies, 'season')}${st.trouble ? `. Nothing came last season because ${st.trouble}` : ''}`],
      ]} />
    </Section>
  )
}

// ───────── people
function People({ w, rev, s, people }: Props) {
  const total = people.rows.length
  const known = useMemo(() => notable(w, people.rows, 6), [w, people])
  const [allWork, setAllWork] = useState(false)
  if (total === 0) return <Empty>Nobody lives here{isLiving(s) ? '.' : ' any more.'} At most, {plural(s.peakPopulation, 'person', 'people')} lived here at once.</Empty>
  const work = allWork ? people.occupations : people.occupations.slice(0, 8)
  return (
    <>
      <Section title={plural(total, 'resident')}>
        <AgePyramid female={people.female} male={people.male} />
        <p className="cv-prose" style={{ marginTop: 'var(--s4)' }}>
          {share(people.children, total)} are children under 14. {people.literate ? `${share(people.literate, total)} can read and write.` : 'Nobody can read or write.'} The most people ever here at once was {Math.max(s.peakPopulation, total).toLocaleString('en')}.
        </p>
      </Section>
      <Section title="What they do">
        <div className="cv-bars"><Bars items={work.map(([o, n]) => ({ key: o, label: occupationName(o), value: n, color: 'var(--text-2)' }))} /></div>
        {people.occupations.length > work.length && <Button tone="quiet" className="cv-more" onClick={() => setAllWork(true)}>Show {people.occupations.length - work.length} more kinds of work</Button>}
      </Section>
      <Section title="Culture and belief">
        <Rows rows={[
          ['Culture', <MixLine w={w} kind="culture" mix={people.cultures} total={total} none="No culture" />],
          ['Language', <MixLine w={w} kind="language" mix={people.languages} total={total} none="No language" />],
          ['Second language', s.secondLanguage && s.secondLanguage.share > 0.02 ? <><Ref w={w} kind="language" id={s.secondLanguage.languageId} />, known to {share(s.secondLanguage.share, 1)}</> : null],
          ['Religion', <MixLine w={w} kind="religion" mix={people.religions} total={total} none="No religion" />],
          ['Ideology', people.ideologies.some(([id]) => id > 0) ? <MixLine w={w} kind="ideology" mix={people.ideologies} total={total} none="No ideology" /> : null],
        ]} />
      </Section>
      <Section title="Best known residents">{known.length ? <Notables w={w} rows={known} /> : <Empty>Nobody here is widely known yet.</Empty>}</Section>
      <Section title="Everyone"><ResidentList w={w} rev={rev} rows={people.rows} /></Section>
    </>
  )
}

// ───────── goods
function Goods({ w, rev, s }: Props) {
  const goods = useMemo(() => goodsOf([s]), [s, rev])
  const routes = useMemo(() => routesOf(w, (x) => x === s.id), [w, rev, s])
  const coming = w.caravans.filter((c) => c.to === s.id && c.arriveTick >= w.tick).sort((a, b) => a.arriveTick - b.arriveTick)
  return (
    <>
      <Section title="Stores and prices">{goods.length ? <GoodsTable goods={goods} /> : <Empty>Nothing is made or stored here.</Empty>}</Section>
      <Section title="Wealth">
        <Rows rows={[['Common treasury', s.treasury > 0 ? formatNumber(s.treasury) : 'Empty'], ['Inequality', `${wordFor(s.inequality, ['Nearly equal', 'Mild', 'Marked', 'Steep', 'Extreme'])}, Gini index ${s.inequality.toFixed(2)}`]]} />
      </Section>
      <Section title="Trade routes">{routes.length ? <Routes w={w} routes={routes} /> : <Empty>No trade routes reach this place.</Empty>}</Section>
      {coming.length > 0 && (
        <Section title="On the way here">
          <More items={coming} noun="shipments" tight>{(c) => (
            <Item key={c.id} title={`${amount(c.amount)} units of ${(GOODS[c.good] ?? 'goods').replaceAll('_', ' ')}`} value={formatDate(c.arriveTick)}>
              From <Ref w={w} kind="settlement" id={c.from} />{c.traderId > 0 && w.people.row(c.traderId) >= 0 && <>, brought by <PersonRef w={w} id={c.traderId} /></>}.
            </Item>
          )}</More>
        </Section>
      )}
    </>
  )
}

// ───────── knowledge
function Knowing({ s, rev, people }: Props) {
  const known = useMemo(() => knownList(s.known), [s, rev])
  const written = useMemo(() => knownList(s.recorded), [s, rev])
  // Skills held by very few people and not on paper vanish when those people die or leave.
  const fragile = useMemo(() => known.filter((t) => people.knowers[t]! > 0 && people.knowers[t]! <= 3 && !bitHas(s.recorded, t)).sort((a, b) => people.knowers[a]! - people.knowers[b]!), [known, people, s])
  return (
    <>
      <Section>
        <dl className="cv-pair">
          <div><dt>Practised here</dt><dd><b>{known.length}</b>{known.length === 1 ? 'technology' : 'technologies'}</dd></div>
          <div><dt>Written down</dt><dd><b>{written.length}</b>{written.length ? 'can outlive those who know it' : 'all of it lives in memory'}</dd></div>
        </dl>
      </Section>
      <Section title="By field">{known.length ? <Knowledge known={s.known} /> : <Empty>Nobody here practises a technology.</Empty>}</Section>
      {fragile.length > 0 && (
        <Section title="Close to being lost">
          <More items={fragile} first={6} noun="technologies" tight>{(t) => <Item key={t} title={techName(t)} value={`${plural(people.knowers[t]!, 'person', 'people')} ${people.knowers[t] === 1 ? 'knows' : 'know'} it`} />}</More>
          <Note>These are not written down here.</Note>
        </Section>
      )}
      {written.length > 0 && <Section title="In writing"><p className="cv-prose">{techNames(written)}.</p></Section>}
    </>
  )
}

// ───────── history
function Past({ w, s }: Props) {
  const matches = useMemo(() => (e: { settlements: number[] }) => e.settlements.includes(s.id), [s])
  const children = w.settlements.filter((x) => x.parentId === s.id)
  const founder = w.people.row(s.founderId)
  return (
    <>
      <Section title="Founding">
        <Rows rows={[
          ['Founded', formatDate(s.foundedTick)],
          ['Founder', s.founderId ? <EntityLink to={{ kind: 'person', id: s.founderId }}>{founder >= 0 ? w.people.fullName(founder) : 'A person who has since died'}</EntityLink> : 'Not recorded'],
          ['Settled from', s.parentId ? <Ref w={w} kind="settlement" id={s.parentId} /> : 'One of the first groups, or not recorded'],
          ['Places it settled', children.length ? <>{joined(children.slice(0, 8).map((c) => <Ref w={w} kind="settlement" id={c.id} />))}{children.length > 8 && ` and ${children.length - 8} more`}</> : null],
        ]} />
      </Section>
      <div className="cv-actions"><Button onClick={() => openHistory({ kind: 'settlement', id: s.id })}>Read its chronicle</Button></div>
      <EventHistory w={w} matches={matches} from={s.foundedTick} to={isLiving(s) ? w.tick : s.endedTick} />
      <Chart title="Population" label="People" x={s.series.tick} y={s.series.population} />
      <Chart title="Prosperity" label="Prosperity" x={s.series.tick} y={s.series.prosperity} format={(v) => String(Math.round(v * 100))} />
    </>
  )
}
