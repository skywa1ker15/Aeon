/** One event with its causes and effects, and the record of a war. */
import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { GOODS, SEASONS, TECHS } from '../../sim/constants.ts'
import { CAMPAIGN_RATION } from '../../sim/systems/warfare/armies.ts'
import type { Army, HistoricalEvent, War, World } from '../../sim/types.ts'
import { loadEvents } from '../state/data.ts'
import type { Selection } from '../state/store.ts'
import { useStore } from '../state/store.ts'
import { Bars, Button, Empty, EntityLink, Note, Rows, Section, cssColor, formatDate, formatNumber, formatPercent, humanize } from '../ui/kit.tsx'
import { aimOf } from './civData.ts'
import type { Aim } from './civData.ts'
import { CausalGraph } from './worldviews/causes.tsx'
import { CivLink, FlyButton, Head, Lookup, More, PersonLink, PlaceLine, Scale, Series, SettlementLink, inDate, inYear, lasting, lower, placeName, plural, sentence, useEvents } from './worldviews/shared.tsx'
import { regionPlace } from './worldviews/wild.tsx'

// ───────── event
export function EventPanel({ id }: { id: number }) {
  const w = useStore((s) => s.world)
  const rev = useStore((s) => s.rev)
  return w ? <article className="wv"><EventRecord key={id} id={id} w={w} rev={rev} /></article> : <Empty>No world is open.</Empty>
}
function EventRecord({ id, w, rev }: { id: number; w: World; rev: number }) {
  const events = useEvents(w, rev)
  const e = useMemo(() => events.find((x) => x.id === id), [events, id])
  const mark = e ? undefined : w.history.landmarks.find((l) => l.id === id)
  const [looked, setLooked] = useState(false)
  // Landmarks are kept in the world without their text; the full event sits in a published block.
  useEffect(() => {
    if (e || !mark) return
    let live = true
    void loadEvents(mark.tick, mark.tick).catch(() => []).then(() => { if (live) setLooked(true) })
    return () => { live = false }
  }, [e, mark])
  if (e) return <EventBody e={e} events={events} w={w} rev={rev} />
  if (mark) return <><Head title={mark.title}>{formatDate(mark.tick)}</Head><Empty>{looked ? 'Only the title and date of this event are available. Its full text is not in the published history.' : 'The full text of this event is being fetched.'}</Empty></>
  return <Empty>Event {id} is not in the history that is loaded.</Empty>
}

/** Records that name this event as their own, as label and link. */
function belongsTo(w: World, e: HistoricalEvent): [string, ReactNode][] {
  const out: [string, ReactNode][] = []
  const add = (how: string, to: Selection, name: string): void => { out.push([how, <EntityLink to={to}>{name}</EntityLink>]) }
  for (const x of w.wars) if (x.eventId === e.id) add('Began', { kind: 'war', id: x.id }, x.name)
    else if (x.battles.some((b) => b.eventId === e.id)) add('Fought in', { kind: 'war', id: x.id }, x.name)
    else if (x.causeEventId === e.id) add('Led to', { kind: 'war', id: x.id }, x.name)
  for (const x of w.diseases) if (x.eventId === e.id) add('First seen', { kind: 'disease', id: x.id }, x.name)
    else if (x.outbreaks?.some((o) => o.eventId === e.id)) add('Outbreak of', { kind: 'disease', id: x.id }, x.name)
  for (const x of w.religions) if (x.eventId === e.id) add('Founded', { kind: 'religion', id: x.id }, x.name)
  for (const x of w.treaties) if (x.eventId === e.id && x.name) out.push(['Treaty', `${x.name}, ${x.endedTick >= 0 ? `ended in ${inYear(x.endedTick)}` : 'still in force'}`])
  return out
}
const POINTERS: [ending: RegExp, kind: Selection['kind'], table: (w: World) => { get(id: number): { name: string } | undefined }][] = [
  [/civ$/i, 'civ', (w) => w.civs], [/settlement$/i, 'settlement', (w) => w.settlements], [/war$/i, 'war', (w) => w.wars], [/religion$/i, 'religion', (w) => w.religions], [/language$/i, 'language', (w) => w.languages],
  [/culture$/i, 'culture', (w) => w.cultures], [/ideology$/i, 'ideology', (w) => w.ideologies], [/disease$/i, 'disease', (w) => w.diseases], [/species$/i, 'species', (w) => w.species],
]
const YES = new Set(['success'])
const SHARE = new Set(['severity', 'habitat', 'farmed', 'forest', 'literacy', 'inequality'])
/** What `parent` and `previous` point at is told by the entity they stand beside: a culture and its parent, a strain and the disease it came from. */
const beside = (e: HistoricalEvent) => POINTERS.find(([end, kind]) => (kind === 'species' || kind === 'culture' || kind === 'disease' || kind === 'language') && Object.keys(e.data).some((x) => end.test(x.replace(/Id$/, ''))))
/** One stored detail in words: ids and indices become names or links, shares become percentages, and ids that mean nothing to a reader are dropped. */
function datum(w: World, e: HistoricalEvent, title: (id: number) => string | undefined, key: string, v: number | string): ReactNode {
  if (typeof v === 'string') return humanize(v)
  const k = key.replace(/Id$/, ''), hit = POINTERS.find(([end]) => end.test(k)) ?? (k === 'parent' || k === 'previous' ? beside(e) : undefined)
  if (k === 'deposit') return null
  if (k === 'remembers' || k === 'hazardEvent') return v > 0 ? <EntityLink to={{ kind: 'event', id: v }}>{title(v) ?? 'An earlier event'}</EntityLink> : null
  if (k === 'season') return humanize(SEASONS[v % 4]!)
  if (hit) { const x = hit[2](w).get(v); return x ? <EntityLink to={{ kind: hit[1], id: v } as Selection}>{x.name}</EntityLink> : null }
  if (/(person|leader|founder|inventor|commander|killer|artist|author)$/i.test(k)) return v > 0 ? <PersonLink w={w} id={v} /> : null
  if (k === 'tech' || k === 'technology') return TECHS[v] ? humanize(TECHS[v]) : null
  if (k === 'good') return GOODS[v] ? humanize(GOODS[v]) : null
  if (k === 'region') { const r = w.planet.regions[v]; if (!r) return null; const at = regionPlace(w, r); return `${at.name}, ${at.where}` }
  if (YES.has(k)) return v ? 'Yes' : 'No'
  if (key !== k) return null
  return SHARE.has(k) && v >= 0 && v <= 1 ? formatPercent(v) : Number.isInteger(v) ? v.toLocaleString('en') : formatNumber(v)
}
/** Units that engine modules append to a key: distanceKm becomes "Distance, km". */
const UNITS: [RegExp, string][] = [[/(?<=[a-z])Kmh$/, ', km/h'], [/(?<=[a-z])Km$/, ', km'], [/(?<=[a-z])Mm$/, ', mm'], [/(?<=[a-z])Metres$/, ', m'], [/(?<=[a-z])C$/, ', °C'], [/(?<=[a-z0-9])Ppm$/i, ', ppm'], [/(?<=[a-z])Wm2$/, ', W/m²'], [/(?<=[a-z])Percent$/, ', percent']]
function dataLabel(key: string): string {
  const unit = UNITS.find(([end]) => end.test(key)), name = unit ? key.replace(unit[0], '') : key
  return humanize(name.replace(/Id$/, '').replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase()).replace(/^Co2$/, 'CO₂') + (unit?.[1] ?? '')
}
const WEIGHT = ['Routine', 'Local', 'Notable', 'Major', 'Changed a civilization', 'Changed the world']

function EventBody({ e, events, w, rev }: { e: HistoricalEvent; events: HistoricalEvent[]; w: World; rev: number }) {
  const byId = useMemo(() => new Map(events.map((x) => [x.id, x])), [events])
  const title = (id: number): string | undefined => (byId.get(id) ?? w.history.landmarks.find((l) => l.id === id))?.title
  const missing = e.causes.filter((c) => !byId.has(c))
  const linked = e.causes.length > 0 || events.some((x) => x.causes.includes(e.id))
  const owners = useMemo(() => belongsTo(w, e), [w, rev, e])
  const data = Object.entries(e.data).filter(([k]) => k !== 'key' && !(k === 'warId' && owners.length > 0)).map(([k, v]): [string, ReactNode] => [dataLabel(k), datum(w, e, title, k, v)]).filter(([, v]) => v !== null && v !== '')
  const civs = e.civs.filter((c) => w.civs.has(c)), settlements = e.settlements.filter((s) => w.settlements.has(s))
  return (
    <>
      <Head title={e.title}>{formatDate(e.tick)}</Head>
      {e.cell >= 0 && <PlaceLine w={w} cell={e.cell} />}
      <Section>
        <p className="wv-story">{sentence(e.description)}</p>
        {owners.length > 0 && <Rows rows={owners} />}
      </Section>
      <Section title="Why it happened">
        <p className="wv-prose">{sentence(humanize(e.cause))}</p>
        <CausalGraph events={events} e={e} />
        {!linked && <Note>No earlier event is recorded as its cause, and nothing loaded so far followed from it.</Note>}
        {missing.length > 0 && <Earlier missing={missing} tick={e.tick} />}
      </Section>
      <Section title="What it changed">
        {e.consequences.length === 0 ? <Empty>No lasting consequence is recorded.</Empty> : <More items={e.consequences} first={8} noun="consequences" className="wv-ruled" render={sentence} />}
      </Section>
      {(e.people.length > 0 || settlements.length > 0 || civs.length > 0) && <Section title="Who was involved">
        {e.people.length > 0 && <More items={e.people} first={6} noun="people" className="wv-people" render={(p) => <PersonLink w={w} id={p} />} />}
        <Rows rows={[
          [settlements.length === 1 ? 'Settlement' : 'Settlements', settlements.length ? <Series items={settlements.slice(0, 12).map((s) => <SettlementLink key={s} w={w} id={s} />)} /> : null],
          [civs.length === 1 ? 'Polity' : 'Polities', civs.length ? <Series items={civs.slice(0, 12).map((c) => <CivLink key={c} w={w} id={c} />)} /> : null],
        ]} />
      </Section>}
      <Section title="On record"><Rows rows={[['Event', humanize(e.type)], ['Weight', WEIGHT[e.importance] ?? null], ...data]} /></Section>
    </>
  )
}
/** Offers to fetch the published history in which the missing causes should be. */
function Earlier({ missing, tick }: { missing: number[]; tick: number }) {
  const [reach, setReach] = useState(0)
  const [busy, setBusy] = useState(false)
  const next = reach === 0 ? 200 : reach * 4, from = Math.max(0, tick - next)
  const what = missing.length === 1 ? 'One earlier cause is' : `${missing.length} earlier causes are`
  return (
    <div className="wv-earlier">
      <Note>{reach > 0 && !busy ? `${what} not in the published history back to ${inYear(tick - reach)}.` : `${what} older than the history loaded so far.`}</Note>
      {tick - reach > 0 && <Button disabled={busy} onClick={() => { setBusy(true); void loadEvents(from, tick).catch(() => []).then(() => { setBusy(false); setReach(next) }) }}>{busy ? 'Loading' : `Load history from ${inYear(from)}`}</Button>}
    </div>
  )
}

// ───────── war
const GOAL: Record<Aim, string> = {
  bondage: 'against bondage', dues: 'over dues and food', feud: 'to answer earlier raids',
  territory: 'over land', resources: 'over resources', conquest: 'of conquest', independence: 'for independence', succession: 'over who should rule', religion: 'over faith', ideology: 'over how to govern', revenge: 'of revenge',
  raid: 'for plunder', revolution: 'to overthrow the rulers', liberation: 'to free occupied land', trade: 'over trade',
}
const KIND: Record<War['kind'], string> = { interstate: 'A war', civil: 'A civil war', rebellion: 'A rebellion', revolution: 'A revolution', separatist: 'A war of separation', raid: 'A raiding war' }
/** How long the food an army carries lasts on campaign, without what it finds on the way or gets from home. */
export const rations = (a: Pick<Army, 'supplies' | 'soldiers'>): string => {
  const seasons = a.supplies / (Math.max(1, a.soldiers.length) * CAMPAIGN_RATION)
  return seasons <= 0.05 ? 'out of food' : seasons < 0.95 ? 'food for less than a season on campaign' : `food for ${plural(Math.round(seasons), 'season')} on campaign`
}
export function WarPanel({ id }: { id: number }) {
  return <Lookup find={(w) => w.wars.get(id)} missing="This war is not part of the world that is open.">{(x, w, rev) => <WarBody key={id} x={x} w={w} rev={rev} />}</Lookup>
}
function WarBody({ w, rev, x: war }: { w: World; rev: number; x: War }) {
  const events = useEvents(w, rev)
  const cause = events.find((e) => e.id === war.causeEventId), start = events.find((e) => e.id === war.eventId)
  const over = war.endTick >= 0, end = over ? war.endTick : w.tick
  const armies = w.armies.filter((a) => a.warId === war.id)
  const lead = Math.round(Math.abs(war.score)), ahead = war.score > 0 ? war.attackers : war.defenders
  const dead = war.casualties.attackers + war.casualties.defenders + war.casualties.civilians
  const campaign = (war.campaignDeaths?.[0] ?? 0) + (war.campaignDeaths?.[1] ?? 0)
  const worst = Math.max(1, ...war.battles.map((b) => Math.max(b.losses[0], b.losses[1])))
  const treaty = w.treaties.find((t) => t.kind === 'peace' && t.signedTick >= war.startTick && t.signedTick <= end + 8 && over && war.attackers.some((a) => t.members.includes(a)) && war.defenders.some((d) => t.members.includes(d)))
  const sideName = (ids: number[]): ReactNode => <Series items={ids.map((c) => <CivLink key={c} w={w} id={c} />)} />
  const names = (ids: number[]): string => ids.map((c) => w.civs.get(c)?.name ?? 'an unrecorded polity').join(', ')
  // `winner` is the id of the civ that held the field, 0 when neither did.
  const victor = (b: War['battles'][number]): ReactNode => (b.winner === 0 ? 'neither side won' : war.attackers.includes(b.winner) || war.defenders.includes(b.winner) ? <><CivLink w={w} id={b.winner} /> won</> : null)
  const side = (title: string, ids: number[], lost: number): ReactNode => {
    const men = armies.filter((a) => ids.includes(a.civId)).reduce((n, a) => n + a.soldiers.length, 0), field = men > 0 ? `${men.toLocaleString('en')} in the field` : 'no army in the field'
    return (
      <div>
        <h3>{title}</h3>
        <ul className="wv-list">{ids.map((c) => <li key={c}><i style={{ background: cssColor(w.civs.get(c)?.color ?? 0x8b8a84) }} /><CivLink w={w} id={c} /></li>)}</ul>
        <p>{plural(lost, 'soldier')} lost{over ? '' : `, ${field}`}</p>
      </div>
    )
  }
  return (
    <>
      <Head title={war.name}>
        {KIND[war.kind]} {GOAL[aimOf(war)]}. It began in {inDate(war.startTick)} and {over ? `ended in ${inDate(war.endTick)}, after ${lasting(war.endTick - war.startTick)}` : `has gone on for ${lasting(w.tick - war.startTick)}`}.
      </Head>
      <div className="wv-sides">{side('Attackers', war.attackers, war.casualties.attackers)}{side('Defenders', war.defenders, war.casualties.defenders)}</div>
      <Section title={over ? 'How it ended' : 'How it stands'}>
        {over && <p className="wv-story">{war.outcome ? sentence(war.outcome) : 'No outcome is recorded.'}</p>}
        <Scale name="Balance of the war" left="Defenders" right="Attackers" value={(war.score + 100) / 200} text={lead < 5 ? 'Neither side is ahead' : `${names(ahead)} ahead by ${lead} of 100`} />
        <p className="wv-prose">{lead < 5 ? `Neither side ${over ? 'had' : 'has'} the upper hand.` : <>{sideName(ahead)} {over ? 'finished' : ahead.length === 1 ? 'is' : 'are'} ahead, {lead} points of a possible 100.</>}{war.guerrilla > 0.25 && ` ${war.guerrilla > 0.66 ? 'Most' : 'Some'} of the fighting ${over ? 'was' : 'is'} by small bands, not armies.`}</p>
        {treaty && <Rows rows={[['Peace', <>{treaty.eventId ? <EntityLink to={{ kind: 'event', id: treaty.eventId }}>{treaty.name || 'Peace treaty'}</EntityLink> : treaty.name}, {inDate(treaty.signedTick)}</>], ['Terms', treaty.terms.length ? sentence(treaty.terms.join('; ')) : null]]} />}
      </Section>
      <Section title="Why it began">
        {cause ? <p className="wv-prose">{sentence(cause.description || cause.title)} That was in {inDate(cause.tick)}. <EntityLink to={{ kind: 'event', id: cause.id }}>See what led to it</EntityLink></p>
          : start ? <p className="wv-prose">{sentence(humanize(start.cause))}</p> : <Empty>The event behind this war is not in the loaded history.</Empty>}
        {start && <EntityLink to={{ kind: 'event', id: start.id }}>See the start of the war and what followed</EntityLink>}
      </Section>
      <Section title="The dead">
        {dead === 0 ? <Empty>No death is recorded in this war{over ? '.' : ' so far.'}</Empty> : (
          <>
            <p className="wv-prose">{plural(dead, 'person', 'people')} {over ? 'died' : 'have died'}.</p>
            <Bars format={(v) => v.toLocaleString('en')} items={[{ key: 'a', label: 'Attackers', value: war.casualties.attackers }, { key: 'd', label: 'Defenders', value: war.casualties.defenders }, { key: 'c', label: 'Civilians', value: war.casualties.civilians, color: 'var(--bad)' }]} />
            {campaign > 0 && <Note>Hunger, cold, disease and shipwreck on campaign killed {plural(campaign, 'more soldier')}.</Note>}
          </>
        )}
      </Section>
      <Section title="Battles">
        {war.battles.length === 0 ? <Empty>{over ? 'It ended without a battle.' : 'No battle has been fought yet.'}</Empty> : (
          <>
            <p className="wv-versus" aria-hidden="true"><span>Attackers lost</span><span>Defenders lost</span></p>
            <More items={[...war.battles].reverse()} first={6} noun="battles" className="wv-battles" render={(b) => (
              <>
                <p>{b.eventId ? <EntityLink to={{ kind: 'event', id: b.eventId }}>{b.name}</EntityLink> : b.name}<small>{formatDate(b.tick)}{victor(b) && <>, {victor(b)}</>}</small></p>
                <div role="img" aria-label={`Attackers lost ${b.losses[0]}, defenders lost ${b.losses[1]}`}>
                  <span>{b.losses[0].toLocaleString('en')}</span><i><b style={{ width: `${(b.losses[0] / worst) * 100}%` }} /></i><i><b style={{ width: `${(b.losses[1] / worst) * 100}%` }} /></i><span>{b.losses[1].toLocaleString('en')}</span>
                </div>
              </>
            )} />
          </>
        )}
      </Section>
      <Section title="Armies in the field">
        {armies.length === 0 ? <Empty>{over ? 'The armies of this war have gone home.' : 'No army is in the field now.'}</Empty> : <More items={armies} first={5} noun="armies" className="wv-armies" render={(a) => (
          <div className="wv-place">
            <div>
              <strong>{a.name}</strong>
              <p>{plural(a.soldiers.length, 'soldier')} of <CivLink w={w} id={a.civId} />{a.commanderId > 0 && <> under <PersonLink w={w} id={a.commanderId} /></>}, {a.state === 'guerrilla' ? 'fighting from hiding' : a.state} at {placeName(w, a.cell).replace(/^(Land|Water)/, (x) => x.toLowerCase())}.</p>
              <p>Morale {formatPercent(a.morale)}, training {formatPercent(a.training)}, {rations(a)}.</p>
            </div>
            <FlyButton cell={a.cell} name={a.name} />
          </div>
        )} />}
      </Section>
    </>
  )
}
