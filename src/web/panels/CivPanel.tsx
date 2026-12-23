import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { GOODS, TECHS } from '../../sim/constants.ts'
import type { Civ, Government, Relation, Settlement, Treaty, War, World } from '../../sim/types.ts'
import { civSummary } from '../../sim/history/narrative.ts'
import { INSTITUTION_WORK } from '../../sim/systems/politics/institutions.ts'
import { TECH_DEFS } from '../../sim/systems/technology.ts'
import { useStore } from '../state/store.ts'
import { Bars, Button, Empty, EntityLink, Note, Rows, Section, Tabs, cssColor, formatNumber, formatPercent, formatYear, humanize } from '../ui/kit.tsx'
import {
  aimOf, figuresOf, goodsOf, isLiving, knownList, lacksOf, landOf, membersOf, notable, occupationName, otherIn, relationsOf, routesOf, summarizePeople, techName, treatyActive, warsOf, withinReach,
} from './civData.ts'
import type { Aim, PeopleSummary } from './civData.ts'
import {
  Chart, EventHistory, Figures, Gauge, Gauges, GoodsTable, Header, Item, Knowledge, MixLine, More, Notables, PersonRef, Ref, Routes, joined, plural, sentence, share, techNames, visit, yearOf,
} from './civParts.tsx'
import { openDirectory } from './directoryFilters.ts'
import { openHistory } from './historyReading.ts'
import { materials } from './techWords.ts'

type Tab = 'state' | 'society' | 'economy' | 'knowledge' | 'relations' | 'history'
const TABS: { id: Tab; label: string }[] = [
  { id: 'state', label: 'State' }, { id: 'society', label: 'Society' }, { id: 'economy', label: 'Economy' }, { id: 'knowledge', label: 'Knowledge' }, { id: 'relations', label: 'Relations' }, { id: 'history', label: 'History' },
]
interface Props { w: World; rev: number; civ: Civ; members: Settlement[]; people: PeopleSummary }

/** Record of a living or ended civilization. */
export function CivPanel({ id }: { id: number }) {
  const w = useStore((s) => s.world)
  const rev = useStore((s) => s.rev)
  const [tab, setTab] = useState<Tab>('state')
  const civ = w?.civs.get(id)
  const data = useMemo(() => {
    if (!w) return null
    const members = membersOf(w, id)
    const ids = new Set(members.map((s) => s.id))
    return { members, people: summarizePeople(w, (s) => ids.has(s)) }
  }, [w, rev, id])
  if (!w || !data) return <Empty>No world is open.</Empty>
  if (!civ) return <Empty>This world has no civilization with number {id}.</Empty>
  const living = isLiving(civ)
  const capital = w.settlements.get(civ.capitalId)
  const props: Props = { w, rev, civ, ...data }
  return (
    <article className="cv">
      <Header name={civ.name} color={cssColor(civ.color)}>
        {living
          ? <>{kindName(civ.kind)} founded in year {yearOf(civ.foundedTick)}{civ.parentId > 0 && <>, once part of <Ref w={w} kind="civ" id={civ.parentId} /></>}.</>
          : <>{kindName(civ.kind)} that lasted {plural(Math.round((civ.endedTick - civ.foundedTick) / 4), 'year')}, from year {yearOf(civ.foundedTick)} to year {yearOf(civ.endedTick)}. {civ.endCause && `Why it ended: ${sentence(civ.endCause)}`}</>}
      </Header>
      {living && capital && isLiving(capital) && (
        <div className="cv-actions">
          <Button onClick={() => visit(capital.cell, 'surface')}>Go to {capital.name}, the capital</Button>
        </div>
      )}
      <div className="cv-tabs"><Tabs label={`Parts of the record of ${civ.name}`} tabs={TABS} value={tab} onChange={setTab} /></div>
      <div role="tabpanel" aria-label={TABS.find((t) => t.id === tab)!.label} key={`${id}-${tab}`}>
        {tab === 'state' && <State {...props} />}
        {tab === 'society' && <Society {...props} />}
        {tab === 'economy' && <Economy {...props} />}
        {tab === 'knowledge' && <Technology {...props} />}
        {tab === 'relations' && <Relations {...props} />}
        {tab === 'history' && <Past {...props} />}
      </div>
    </article>
  )
}

// ───────── state
const kindName = (k: string): string => (k === 'city_state' ? 'City-state' : humanize(k))
const SUCCESSION: Record<Government['succession'], string> = {
  elder: 'The most respected elder leads', heir: 'Rule passes to an heir', election: 'The people elect their leader', council: 'A council chooses the leader',
  strength: 'Whoever is strongest takes power', clergy: 'The clergy choose the leader', merit: 'Leaders are chosen for their ability',
}

function State({ w, rev, civ, members, people }: Props) {
  const living = isLiving(civ)
  const land = useMemo(() => landOf(w, civ.id), [w, rev, civ])
  const g = civ.government
  const total = people.rows.length
  const vassals = w.civs.filter((c) => c.overlordId === civ.id && isLiving(c))
  const heirs = w.civs.filter((c) => c.parentId === civ.id)
  const held = w.settlements.filter((s) => s.occupierId === civ.id && s.civId !== civ.id && isLiving(s))
  const lost = members.filter((s) => s.occupierId > 0 && s.occupierId !== civ.id)
  const link = (kind: 'civ' | 'settlement') => (x: { id: number }) => <Ref w={w} kind={kind} id={x.id} />
  const current = civ.leaders.at(-1)
  // An ended civilization has no leader id any more; its last reign closed on the day it ended.
  const reign = current && (living ? current.personId === civ.leaderId && current.toTick < 0 : current.toTick < 0 || current.toTick >= civ.endedTick) ? current : undefined
  const row = w.people.row(civ.leaderId)
  const past = civ.leaders.filter((l) => l !== reign).reverse()
  const top = civ.series.population.length ? Math.max(...civ.series.population) : 0
  return (
    <>
      <Section>
        {living && (
          <dl className="cv-pair">
            <div><dt>People</dt><dd><b>{total.toLocaleString('en')}</b>{share(total, w.people.count)} of everyone alive</dd></div>
            <div><dt>Land</dt><dd><b>{formatNumber(land.km2)} km²</b>{share(land.share, 1)} of all land</dd></div>
          </dl>
        )}
        <Rows rows={[
          ['Largest population', !living && top > 0 ? `${top.toLocaleString('en')}, in year ${yearOf(civ.series.tick[civ.series.population.indexOf(top)]!)}` : null],
          ['Capital', civ.capitalId ? <Ref w={w} kind="settlement" id={civ.capitalId} /> : 'None'],
          ['Settlements', living ? members.length : null],
          ['Pays tribute to', civ.overlordId ? <Ref w={w} kind="civ" id={civ.overlordId} /> : null],
          ['Receives tribute from', vassals.length ? <>{joined(vassals.map(link('civ')))}</> : null],
          ['Occupies', held.length ? <>{joined(held.slice(0, 6).map(link('settlement')))}{held.length > 6 && ` and ${held.length - 6} more`}</> : null],
          ['Occupied by others', lost.length ? <>{joined(lost.slice(0, 6).map(link('settlement')))}{lost.length > 6 && ` and ${lost.length - 6} more`}</> : null],
          ['Split off from it', heirs.length ? <>{joined(heirs.map(link('civ')))}</> : null],
        ]} />
      </Section>
      <Section title={living ? humanize(g.kind) : `${humanize(g.kind)}, at the end`}>
        <p className="cv-prose">
          In place since year {yearOf(g.sinceTick)}. {SUCCESSION[g.succession]}{g.term > 0 ? `, every ${plural(Math.max(1, Math.round(g.term / 4)), 'year')}.` : '. Leaders serve for life.'}
          {living && g.term > 0 && g.nextContestTick > w.tick && ` The next contest is due in year ${yearOf(g.nextContestTick)}.`}
        </p>
        <Gauges>
          <Gauge label="Legitimacy" value={g.legitimacy} words={['Rejected', 'Contested', 'Accepted', 'Solid', 'Beyond doubt']} alarm={g.legitimacy < 0.3} />
          <Gauge label="Stability" value={g.stability} words={['Collapsing', 'Shaky', 'Uneasy', 'Steady', 'Firm']} alarm={g.stability < 0.3} />
          <Gauge label="Corruption" value={g.corruption} words={['Rare', 'Occasional', 'Common', 'Widespread', 'Everywhere']} alarm={g.corruption > 0.6} />
          {civ.crisis > 0.05 && <Gauge label="Crisis" value={civ.crisis} words={['Slight', 'Moderate', 'Serious', 'Grave', 'Total']} alarm={civ.crisis > 0.4} />}
        </Gauges>
      </Section>
      <Section title={living ? 'Leader' : 'Last leader'}>
        {row >= 0 || reign ? (
          <ul className="cv-list"><Item title={<PersonRef w={w} id={reign?.personId ?? civ.leaderId} name={reign?.name} />} value={row >= 0 ? `${Math.floor(w.people.ageYears(row, w.tick))} years old` : undefined}>
            {reign ? <>{living ? `Leads since year ${yearOf(reign.fromTick)}` : `Led from year ${yearOf(reign.fromTick)}`}, {plural(Math.max(0, Math.floor(((living ? w.tick : civ.endedTick) - reign.fromTick) / 4)), 'year')}{living && ' so far'}. {sentence(reign.how)} {!living && reign.end && sentence(reign.end)}</> : 'No record of how the reign began.'}
          </Item></ul>
        ) : <Empty>{living ? 'Nobody leads it right now.' : 'Nobody led it at the end.'}</Empty>}
        {past.length > 0 && (
          <>
            <h4>{plural(past.length + (civ.leadersForgotten ?? 0), 'earlier leader')}</h4>
            <More items={past} first={4} noun="leaders" tight>{(l) => (
              <Item key={`${l.personId}-${l.fromTick}`} title={<PersonRef w={w} id={l.personId} name={l.name} />} value={l.toTick >= 0 ? `Year ${yearOf(l.fromTick)} to ${yearOf(l.toTick)}` : `From year ${yearOf(l.fromTick)}`}>
                {[sentence(l.how), sentence(l.end)].filter(Boolean).join(' ')}
              </Item>
            )}</More>
            {!!civ.leadersForgotten && <Note>The founder and the latest leaders are listed. {civ.leadersForgotten} between them are told of only by their events.</Note>}
          </>
        )}
      </Section>
      <Section title="Factions">
        {civ.factions.length ? (
          <ul className="cv-list">{[...civ.factions].sort((a, b) => b.support - a.support).map((f) => (
            <Item key={f.id} title={f.name} value={`${formatPercent(f.support)} support`} bar={f.support}>
              {sentence(f.aim)}{f.leaderId > 0 && w.people.row(f.leaderId) >= 0 && <> Led by <PersonRef w={w} id={f.leaderId} />.</>}{f.ideologyId > 0 && <> Follows <Ref w={w} kind="ideology" id={f.ideologyId} />.</>}{f.radical > 0.6 && ' Ready to use force.'}
            </Item>
          ))}</ul>
        ) : <Empty>{living ? 'No organised factions.' : 'It had no organised factions.'}</Empty>}
      </Section>
      <Section title="Laws">
        {civ.laws.length ? <ul className="cv-list cv-tight">{[...civ.laws].sort((a, b) => a.sinceTick - b.sinceTick).map((l) => <Item key={l.law} title={humanize(l.law)} value={`since year ${yearOf(l.sinceTick)}`} />)}</ul> : <Empty>{living ? 'No laws have been set down.' : 'It had no recorded laws.'}</Empty>}
      </Section>
      <Section title="Institutions">
        {civ.institutions.length ? (
          <ul className="cv-list cv-tight">{[...civ.institutions].sort((a, b) => b.strength - a.strength).map((x) => (
            <Item key={`${x.kind}-${x.foundedTick}-${x.settlementId}`} title={x.name || humanize(x.kind)} value={`strength ${Math.round(x.strength * 100)}`}>
              {humanize(x.kind)} in <Ref w={w} kind="settlement" id={x.settlementId} none="no fixed place" />, founded in year {yearOf(x.foundedTick)}. {INSTITUTION_WORK[x.kind]}
            </Item>
          ))}</ul>
        ) : <Empty>{living ? 'No institutions yet.' : 'It had no institutions.'}</Empty>}
      </Section>
    </>
  )
}

// ───────── society
function Society({ w, rev, civ, members, people }: Props) {
  const total = people.rows.length
  const culture = w.cultures.get(civ.cultureId), language = w.languages.get(civ.languageId), religion = w.religions.get(civ.religionId), ideology = w.ideologies.get(civ.ideologyId)
  const known = useMemo(() => notable(w, people.rows, 8), [w, people])
  const events = useStore((s) => s.events)
  const figures = useMemo(() => figuresOf(w, civ, members, events), [w, rev, civ, members, events])
  const work = people.occupations.slice(0, 7)
  return (
    <>
      <Section title="Settlements">
        {members.length ? (
          <More items={members} noun="settlements" tight>{(s) => (
            <Item key={s.id} title={<><Ref w={w} kind="settlement" id={s.id} /><span className="cv-aside">{s.kind}{s.id === civ.capitalId && ', the capital'}{s.occupierId > 0 && s.occupierId !== civ.id && <>, held by <Ref w={w} kind="civ" id={s.occupierId} /></>}</span></>} value={plural(s.population, 'person', 'people')} />
          )}</More>
        ) : <Empty>{isLiving(civ) ? 'It holds no settlements.' : 'It holds no settlements any more.'}</Empty>}
        {members.length > 0 && <div className="cv-actions cv-after"><Button onClick={() => openDirectory('settlements', { civ: civ.id })}>Compare them in the directory</Button></div>}
      </Section>
      <Section title="Culture and belief">
        <Strand title="Culture" link={culture && <Ref w={w} kind="culture" id={culture.id} />} text={culture && (culture.art || culture.morals || culture.architecture)} none="No official culture." mix={total > 0 && <MixLine w={w} kind="culture" mix={people.cultures} total={total} none="no culture" />} />
        <Strand title="Language" link={language && <Ref w={w} kind="language" id={language.id} />} none="No official language." mix={total > 0 && <MixLine w={w} kind="language" mix={people.languages} total={total} none="no language" />}
          text={language && (language.script ? `Written in ${language.script.name}, ${{ logographic: 'a system of word signs', syllabary: 'a syllabary', alphabet: 'an alphabet', abjad: 'a consonant alphabet' }[language.script.kind]}, since year ${yearOf(language.script.sinceTick)}.` : 'Spoken only. It has no writing.')} />
        <Strand title="Religion" link={religion && <Ref w={w} kind="religion" id={religion.id} />} none="No official religion." mix={total > 0 && <MixLine w={w} kind="religion" mix={people.religions} total={total} none="no religion" />}
          text={religion && sentence(`${humanize(religion.kind)}${religion.deities.length ? ` with ${plural(religion.deities.length, 'deity', 'deities')}` : ''}${religion.tenets[0] ? `. ${sentence(religion.tenets[0])}` : ''}`)} />
        <Strand title="Ideology" link={ideology && <Ref w={w} kind="ideology" id={ideology.id} />} text={ideology?.summary} none="No political ideology has taken hold." mix={total > 0 && people.ideologies.some(([id]) => id > 0) && <MixLine w={w} kind="ideology" mix={people.ideologies} total={total} none="no ideology" />} />
      </Section>
      {total > 0 && (
        <Section title="Its people">
          <p className="cv-prose">{share(people.children, total)} are children under 14. {people.literate ? `${share(people.literate, total)} can read and write.` : 'Nobody can read or write.'}</p>
          <h4>What they do</h4>
          <div className="cv-bars"><Bars items={work.map(([o, n]) => ({ key: o, label: occupationName(o), value: n, color: 'var(--text-2)' }))} /></div>
          <div className="cv-actions cv-after"><Button onClick={() => openDirectory('people', { civ: civ.id })}>List all its people</Button></div>
        </Section>
      )}
      <Section title="Important people">
        {figures.length ? <Figures w={w} figures={figures} /> : <Empty>Nobody is on record yet as a ruler, founder or inventor {isLiving(civ) ? 'of' : 'from'} this civilization.</Empty>}
        <Note>Rulers, founders, first inventors, commanders, artists, and people named in its major events, as far as events are loaded.</Note>
        <div className="cv-actions cv-after"><Button onClick={() => openDirectory('people', { civ: civ.id, state: 'past' })}>List everyone who died in it</Button></div>
      </Section>
      {total > 0 && (
        <Section title="Best known living people">
          {known.length ? <Notables w={w} rows={known} where /> : <Empty>Nobody living here is widely known yet.</Empty>}
        </Section>
      )}
    </>
  )
}
const Strand = ({ title, link, text, mix, none }: { title: string; link: ReactNode; text: string | undefined; mix: ReactNode; none: string }) => (
  <div className="cv-strand"><h4>{title}</h4><p>{link ? <>{link}. {text && sentence(text)}</> : none}</p>{mix && <p className="k-note">Among its people: {mix}.</p>}</div>
)

// ───────── economy
function Economy({ w, rev, civ, members }: Props) {
  const ids = useMemo(() => new Set(members.map((s) => s.id)), [members])
  const goods = useMemo(() => goodsOf(members), [members, rev])
  const routes = useMemo(() => routesOf(w, (s) => ids.has(s)), [w, rev, ids])
  const made = [...goods].filter((g) => g.made * g.worth > 0).sort((a, b) => b.made * b.worth - a.made * a.worth).slice(0, 3)
  const traded = new Map<number, number>()
  for (const r of routes) for (const g of r.goods) traded.set(g, (traded.get(g) ?? 0) + r.volume / r.goods.length)
  const topTraded = [...traded].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([g]) => goodName(g))
  const c = civ.currency
  const living = isLiving(civ)
  return (
    <>
      <Section>
        <dl className="cv-pair">
          <div><dt>{living ? 'Output in a year' : 'Output in its last year'}</dt><dd><b>{formatNumber(civ.output)}</b>{civ.population > 0 ? `worth ${(civ.output / civ.population).toFixed(1)} seasons of food a person` : 'in seasons of food for one person'}</dd></div>
          <div><dt>{living ? 'Change in a year' : 'Change before the end'}</dt><dd><b>{civ.growth > 0 ? '+' : civ.growth < 0 ? '−' : ''}{Math.abs(civ.growth * 100).toFixed(1)}%</b>{!living ? '' : civ.growth > 0.005 ? 'growing' : civ.growth < -0.005 ? 'shrinking' : 'level'}</dd></div>
        </dl>
        <Rows rows={[
          ['Taxes', civ.government.taxRate > 0 ? `${formatPercent(civ.government.taxRate)} of income` : 'None'],
          ['Treasury', formatNumber(civ.treasury)],
          ['Currency', c ? `${c.name}, since year ${yearOf(c.sinceTick)}` : living ? 'None. People barter.' : 'None. People bartered.'],
          ['Inflation', c ? `${(c.inflation * 100).toFixed(1)}% a year` : null],
          ['Price level', c?.level === undefined ? null : `What cost 100 when this coinage began ${living ? 'costs' : 'cost'} ${formatNumber(Math.round(100 * c.level))} ${living ? 'now' : 'at the end'}`],
          ['Main goods made, by value', made.length ? sentenceList(made.map((g) => goodName(g.good))) : null],
          ['Main goods traded', topTraded.length ? sentenceList(topTraded) : null],
        ]} />
      </Section>
      <Chart title="Output over time" label="Output" x={civ.series.tick} y={civ.series.output} />
      {living && <Section title="Goods">{goods.length ? <GoodsTable goods={goods} /> : <Empty>{members.length ? 'No goods have been made or stored yet.' : 'It has no settlements that make or store goods.'}</Empty>}</Section>}
      {living && <Section title="Trade routes">{routes.length ? <Routes w={w} routes={routes} /> : <Empty>No open trade routes.</Empty>}</Section>}
    </>
  )
}
const goodName = (g: number): string => (GOODS[g] ?? 'unknown goods').replaceAll('_', ' ')
const sentenceList = (xs: string[]): string => { const t = xs.join(', '); return t.charAt(0).toUpperCase() + t.slice(1) }

// ───────── knowledge
function Technology({ w, rev, civ, members, people }: Props) {
  const known = useMemo(() => knownList(civ.known), [civ, rev])
  const lacks = useMemo(() => lacksOf(w, civ), [w, rev, civ])
  const reach = useMemo(() => withinReach(w, civ, members), [w, rev, civ, members])
  const news = useMemo(() => w.tech.log.filter((x) => x.civId === civ.id).sort((a, b) => b.tick - a.tick), [w, rev, civ])
  const written = useMemo(() => {
    const seen = new Set<number>()
    for (const s of members) for (const t of knownList(s.recorded)) seen.add(t)
    return seen.size
  }, [members, rev])
  const total = people.rows.length
  return (
    <>
      <Section>
        <dl className="cv-pair">
          <div><dt>Technologies</dt><dd><b>{known.length}</b>of {TECHS.length} that are possible</dd></div>
          <div><dt>Written down</dt><dd><b>{written}</b>{total > 0 && (people.literate ? `${share(people.literate, total)} of people can read` : 'nobody can read')}</dd></div>
        </dl>
      </Section>
      <Section title="By field">{known.length ? <Knowledge known={civ.known} /> : <Empty>It practises no technologies.</Empty>}</Section>
      <Section title="Discoveries and losses">
        {news.length ? (
          <More items={news} first={5} noun="entries">{(x, i) => (
            <Item key={i} title={x.eventId ? <EntityLink to={{ kind: 'event', id: x.eventId }}>{techName(x.tech)}</EntityLink> : techName(x.tech)} value={formatYear(x.tick)}>
              {sentence(x.how)} In <Ref w={w} kind="settlement" id={x.settlementId} none="an unknown place" />{x.personId > 0 && <PersonBy w={w} id={x.personId} tech={x.tech} />}.
            </Item>
          )}</More>
        ) : <Empty>Its people have made no discoveries of their own. What they know came from before or from others.</Empty>}
      </Section>
      <Section title="Known elsewhere, missing here">
        {lacks.length ? (
          <More items={lacks} first={6} noun="technologies" tight>{(x) => <Item key={x.tech} title={techName(x.tech)} value={`${x.holders} of ${plural(x.others, 'other civilization')}`} />}</More>
        ) : <Empty>{w.civs.filter((c) => c.id !== civ.id && isLiving(c)).length ? 'Every technology that other civilizations use is known here too.' : 'There is no other civilization to compare it with.'}</Empty>}
      </Section>
      {isLiving(civ) && reach.ready.length > 0 && (
        <Section title="Could be discovered next">
          <More items={reach.ready} first={5} noun="technologies" tight>{(t) => <Item key={t} title={techName(t)}>{TECH_DEFS[t]!.description}</Item>}</More>
          <Note>In at least one of its settlements people know everything these build on, have the materials and are skilled enough.</Note>
        </Section>
      )}
      {isLiving(civ) && reach.short.length > 0 && (
        <Section title="Held back by missing materials">
          <More items={reach.short} first={5} noun="technologies" tight>{(x) => <Item key={x.tech} title={techName(x.tech)}>{sentence(`no settlement that is ready for it has ${materials(x.lacks)}`)}</Item>}</More>
        </Section>
      )}
      {isLiving(civ) && reach.hard.length > 0 && (
        <Section title="Too hard for now">
          <p className="cv-prose">{techNames(reach.hard)}.</p>
          <Note>The groundwork and the materials are there, but nobody in those settlements is skilled or learned enough.</Note>
        </Section>
      )}
      <Chart title="Technologies over time" label="Technologies" x={civ.series.tick} y={civ.series.tech} />
    </>
  )
}
/** Names the discoverer when the world still holds the name. */
const PersonBy = ({ w, id, tech }: { w: World; id: number; tech: number }) => {
  const first = w.tech.first[tech]
  const name = first?.inventorId === id ? first.inventorName : undefined
  return name || w.people.row(id) >= 0 ? <>, by <PersonRef w={w} id={id} name={name} /></> : null
}

// ───────── relations
function Relations({ w, rev, civ }: Props) {
  const treaties = useMemo(() => w.treaties.filter((t) => t.members.includes(civ.id) && treatyActive(t, w.tick)).sort((a, b) => b.signedTick - a.signedTick), [w, rev, civ])
  const relations = useMemo(() => relationsOf(w, civ.id, treaties), [w, rev, civ, treaties])
  const wars = useMemo(() => warsOf(w, civ.id), [w, rev, civ])
  const armies = w.armies.filter((a) => a.civId === civ.id)
  const living = isLiving(civ)
  const now = wars.filter((x) => x.endTick < 0), past = wars.filter((x) => x.endTick >= 0)
  const rank = w.civs.filter((c) => isLiving(c) && c.militaryStrength > civ.militaryStrength).length + 1
  const all = w.civs.filter(isLiving).length
  return (
    <>
      <Section title={now.length ? 'Wars being fought' : 'At peace'}>
        {now.length ? <ul className="cv-list">{now.map((x) => <WarItem key={x.id} w={w} war={x} civ={civ} />)}</ul> : <Empty>{living ? 'It is fighting no wars.' : 'It no longer exists, so it fights no wars.'}</Empty>}
      </Section>
      {living && (
        <Section title="Other civilizations">
          {civ.isolated && <p className="cv-prose">Cut off from every other people since year {yearOf(civ.touch?.tick ?? civ.isolated.tick)}. {sentence(civ.isolated.cause)} {civ.isolated.eventId > 0 && <EntityLink to={{ kind: 'event', id: civ.isolated.eventId }}>Read how it was noticed</EntityLink>}</p>}
          {relations.length ? <More items={relations} first={6} noun="civilizations">{(r) => <RelationItem key={r.id} w={w} r={r} civ={civ} treaties={treaties} />}</More> : <Empty>{civ.touch ? 'None of those it has met is left.' : 'It has not met another civilization.'}</Empty>}
        </Section>
      )}
      {living && (
        <Section title="Treaties">
          {treaties.length ? (
            <ul className="cv-list">{treaties.map((t) => (
              <Item key={t.id} title={t.eventId ? <EntityLink to={{ kind: 'event', id: t.eventId }}>{t.name}</EntityLink> : t.name} value={`since year ${yearOf(t.signedTick)}`}>
                {humanize(t.kind)} with {joined(t.members.filter((m) => m !== civ.id).map((m) => <Ref w={w} kind="civ" id={m} />))}{t.expiresTick > 0 && `, until year ${yearOf(t.expiresTick)}`}. {t.terms.map(sentence).join(' ')}
              </Item>
            ))}</ul>
          ) : <Empty>No treaties are in force.</Empty>}
        </Section>
      )}
      {living && (
        <Section title="Military">
          <Rows rows={[
            ['Soldiers', civ.soldiers > 0 ? `${civ.soldiers.toLocaleString('en')}, ${share(civ.soldiers, civ.population)} of its people` : 'None'],
            ['Strength', civ.militaryStrength > 0 ? `${formatNumber(civ.militaryStrength)}, ${rank === 1 ? 'the strongest' : `number ${rank}`} of ${all}` : null],
          ]} />
          {civ.warWeariness > 0.02 && <Gauges><Gauge label="War weariness" value={civ.warWeariness} words={['Slight', 'Noticeable', 'Tired', 'Exhausted', 'Broken']} alarm={civ.warWeariness > 0.6} /></Gauges>}
          <h4>Armies</h4>
          {armies.length ? (
            <ul className="cv-list">{armies.map((a) => (
              <Item key={a.id} title={a.name} value={plural(a.soldiers.length, 'soldier')}>
                {humanize(a.state)}{a.commanderId > 0 && <>, led by <PersonRef w={w} id={a.commanderId} none="an unnamed commander" /></>}{a.warId > 0 && w.wars.has(a.warId) && <>, in <EntityLink to={{ kind: 'war', id: a.warId }}>{w.wars.get(a.warId)!.name}</EntityLink></>}. Morale {Math.round(a.morale * 100)} of 100. <button type="button" className="k-link" onClick={() => visit(a.cell, 'globe')}>Show where it is</button>
              </Item>
            ))}</ul>
          ) : <Empty>No army is in the field.</Empty>}
        </Section>
      )}
      {past.length > 0 && <Section title="Past wars"><More items={past} first={4} noun="wars">{(x) => <WarItem key={x.id} w={w} war={x} civ={civ} />}</More></Section>}
    </>
  )
}
const CAUSE: Record<Aim, string> = {
  bondage: 'an end to bondage', dues: 'dues and food', feud: 'earlier raids',
  territory: 'land', resources: 'resources', conquest: 'control of the whole country', independence: 'independence', succession: 'who should rule', religion: 'religion', ideology: 'ideology',
  revenge: 'an old wrong', raid: 'plunder', revolution: 'who should hold power', liberation: 'the freedom of a people', trade: 'trade',
}
function WarItem({ w, war, civ }: { w: World; war: War; civ: Civ }) {
  const attacking = war.attackers.includes(civ.id)
  const foes = (attacking ? war.defenders : war.attackers).filter((x) => x > 0)
  const score = attacking ? war.score : -war.score
  const dead = war.casualties.attackers + war.casualties.defenders + war.casualties.civilians
  const over = war.endTick >= 0
  return (
    <Item title={<EntityLink to={{ kind: 'war', id: war.id }}>{war.name}</EntityLink>} value={over ? `Year ${yearOf(war.startTick)} to ${yearOf(war.endTick)}` : `since year ${yearOf(war.startTick)}`}>
      {attacking ? 'Attacked' : 'Attacked by'} {foes.length ? joined(foes.map((x) => <Ref w={w} kind="civ" id={x} />)) : 'people without a state'}. Fought over {CAUSE[aimOf(war)]}. {plural(dead, 'person', 'people')} killed.{' '}
      {over ? sentence(war.outcome) : `${civ.name} is ${score > 20 ? 'winning' : score < -20 ? 'losing' : 'neither winning nor losing'}.`}
    </Item>
  )
}
function RelationItem({ w, r, civ, treaties }: { w: World; r: Relation; civ: Civ; treaties: Treaty[] }) {
  const other = otherIn(r, civ.id)
  const pact = treaties.find((t) => t.kind === 'alliance' && t.members.includes(other))
  const state = r.atWar ? 'At war' : pact ? 'Allied' : r.rivalry ? 'Rivals' : r.opinion > 40 ? 'Friendly' : r.opinion < -40 ? 'Hostile' : r.opinion < -12 ? 'Cool' : r.opinion > 12 ? 'Warm' : 'Neutral'
  const o = Math.round(r.opinion), half = Math.min(100, Math.abs(r.opinion)) / 2
  return (
    <li className="cv-item">
      <div className="cv-head"><span><Ref w={w} kind="civ" id={other} /></span><span>{state}</span></div>
      <div className="cv-scales">
        <div><div className="cv-head"><span>Opinion</span><span>{o > 0 ? '+' : o < 0 ? '−' : ''}{Math.abs(o)}</span></div>
          <span className="cv-bar cv-mid"><b style={{ left: o < 0 ? `${50 - half}%` : '50%', width: `${half}%`, background: o < 0 ? 'var(--bad)' : 'var(--good)' }} /></span></div>
        <div><div className="cv-head"><span>Tension</span><span>{Math.round(r.tension)}</span></div>
          <span className="cv-bar"><b style={{ width: `${Math.min(100, r.tension)}%` }} /></span></div>
      </div>
      {r.lastReason && <p>{sentence(r.lastReason)}</p>}
    </li>
  )
}

// ───────── history
function Past({ w, rev, civ }: Props) {
  const matches = useMemo(() => (e: { civs: number[] }) => e.civs.includes(civ.id), [civ])
  const s = civ.series
  const story = useMemo(() => civSummary(w, civ).split('\n\n'), [w, rev, civ])
  return (
    <>
      <Section title="In short">
        {story.map((p, i) => <p key={i} className="cv-prose">{p}</p>)}
        <div className="cv-actions cv-after"><Button onClick={() => openHistory({ kind: 'civ', id: civ.id })}>Read its chronicle</Button></div>
      </Section>
      <EventHistory w={w} matches={matches} from={civ.foundedTick} to={isLiving(civ) ? w.tick : civ.endedTick} />
      <Chart title="Population" label="People" x={s.tick} y={s.population} />
      <Chart title="Land" label="Area" x={s.tick} y={s.area} format={(v) => `${formatNumber(v)} km²`} />
      <Chart title="Stability" label="Stability" x={s.tick} y={s.stability} format={(v) => String(Math.round(v * 100))} />
    </>
  )
}
