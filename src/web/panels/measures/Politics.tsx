import { useState } from 'react'
import type { Civ, Relation, Treaty, War } from '../../../sim/types.ts'
import { Bars, Empty, EntityLink, formatPercent, humanize, Rows } from '../../ui/kit.tsx'
import { Block, Table, Trend } from './frame.tsx'
import { capital, CivLink, count, INDEPENDENT, open, PersonLink, useFigure, useLens, whole, WORLD, yearOf } from './lens.tsx'
import { diverge, Matrix } from './Matrix.tsx'
import { Scatter } from './Scatter.tsx'

const IN_MATRIX = 10
const signed = (v: number): string => (v < 0 ? `−${Math.abs(Math.round(v))}` : `${Math.round(v)}`)

function Relations() {
  const { w, civ, civs } = useLens()
  // One civilization: itself first, then those it knows. The whole world: the ten largest.
  const shown = (civ ? [civ, ...civs.filter((c) => c !== civ && w.relations.find((r) => (r.a === civ.id && r.b === c.id) || (r.b === civ.id && r.a === c.id)))] : civs).slice(0, IN_MATRIX)
  const byPair = useFigure((l) => new Map(l.w.relations.all().map((r) => [`${Math.min(r.a, r.b)}:${Math.max(r.a, r.b)}`, r])))
  const between = (r: number, c: number): Relation | undefined => { const a = shown[r]?.id ?? 0, b = shown[c]?.id ?? 0; return byPair.get(`${Math.min(a, b)}:${Math.max(a, b)}`) }
  const [at, setAt] = useState<[number, number] | null>(null)
  if (shown.length < 2) return <Block title="Relations" span={7}><Empty>{civs.length < 2 ? 'Relations need at least two civilizations.' : `${civ?.name ?? 'This civilization'} has met no other civilization.`}</Empty></Block>
  // Until someone picks a pair, describe the worst one.
  let now = at && at[0] < shown.length && at[1] < at[0] ? at : null
  if (!now) {
    let worst = Infinity
    now = [1, 0]
    shown.forEach((_, r) => { for (let c = 0; c < r; c++) { const q = between(r, c); if (q && q.opinion < worst) { worst = q.opinion; now = [r, c] } } })
  }
  const [r, c] = now
  const rel = between(r, c), a = shown[r]!, b = shown[c]!
  return (
    <Block title="Relations between civilizations" span={7} say={civs.length > shown.length ? `Opinion between the ${civ ? 'civilizations it knows' : `${shown.length} largest`}, from −100 to 100.` : 'Opinion of each other, from −100 to 100.'}>
      <Matrix lower caption="Opinion between civilizations" rows={shown.map((x) => ({ key: x.id, head: <CivLink id={x.id} /> }))} cols={shown.map((x) => ({ key: x.id, head: x.name }))} active={now} onActive={setAt}
        cell={(i, j) => {
          const q = between(i, j), pair = `${shown[i]!.name} and ${shown[j]!.name}`
          return q ? { text: signed(q.opinion), fill: diverge(q.opinion / 100), strong: q.atWar > 0, label: `${pair}: opinion ${signed(q.opinion)}${q.atWar ? ', at war' : ''}` } : { text: '', label: `${pair} have not met` }
        }} />
      <p className="ms-readout">
        <CivLink id={a.id} /> and <CivLink id={b.id} />{' '}
        {rel ? <>hold an opinion of {signed(rel.opinion)}, with tension {whole(rel.tension)} and trust {whole(rel.trust)} out of 100. They met in year {yearOf(rel.contactTick)}.{rel.lastReason && ` Last change: ${rel.lastReason.replace(/\.$/, '')}.`}
          {rel.atWar > 0 && w.wars.get(rel.atWar) && <> They are fighting <EntityLink to={{ kind: 'war', id: rel.atWar }}>{w.wars.get(rel.atWar)!.name}</EntityLink>.</>}</> : 'have not met.'}
      </p>
      <p className="ms-scope-note">Rust is hostile, blue is friendly, dark is neutral. An outlined cell is a war, an empty one means the two have not met.</p>
    </Block>
  )
}

const Sides = ({ ids }: { ids: number[] }) => <>{ids.slice(0, 3).map((id, i) => <span key={id}>{i > 0 && ', '}<CivLink id={id} /></span>)}{ids.length > 3 && ` and ${ids.length - 3} more`}</>
const losses = (x: War): number => x.casualties.attackers + x.casualties.defenders + x.casualties.civilians

/** One civilization: how it is ruled now and everyone who has ruled it. */
function Rulers({ civ }: { civ: Civ }) {
  const g = civ.government
  return (
    <Block title="Government" span={7}>
      <Rows rows={[
        ['Rule', `${humanize(g.kind)} since year ${yearOf(g.sinceTick)}`], ['Leader', <PersonLink key="leader" id={civ.leaderId} name={civ.leaders.at(-1)?.name} />], ['Legitimacy', formatPercent(g.legitimacy)], ['Stability', formatPercent(g.stability)],
        ['Corruption', formatPercent(g.corruption)], ['Tax', formatPercent(g.taxRate)], ['Soldiers', whole(civ.soldiers)], ['Pays tribute to', civ.overlordId ? <CivLink key="overlord" id={civ.overlordId} /> : null],
      ]} />
      <h4>Rulers</h4>
      {civ.leaders.length ? <Table caption={civ.leadersForgotten ? `The founder and the latest rulers of ${civ.name}, latest first. The names of ${civ.leadersForgotten} between them are no longer listed` : `Everyone who has led ${civ.name}, latest first`} unit="rulers" page={6} rows={[...civ.leaders].reverse()} keyOf={(l) => `${l.personId}:${l.fromTick}`} cols={[
        { head: 'Name', cell: (l) => <PersonLink id={l.personId} name={l.name} /> }, { head: 'Years', cell: (l) => `${yearOf(l.fromTick)} to ${l.toTick < 0 ? 'now' : yearOf(l.toTick)}` },
        { head: 'Came to power', wide: true, cell: (l) => capital(l.how) }, { head: 'End', wide: true, cell: (l) => capital(l.end) || 'In power' },
      ]} /> : <Empty>No ruler has been recorded.</Empty>}
    </Block>
  )
}

export function Politics() {
  const { w, civ, civs, scope, peopleOf } = useLens()
  const involves = (ids: number[]): boolean => !civ || ids.includes(civ.id)
  const wars = w.wars.filter((x) => involves([...x.attackers, ...x.defenders])).sort((a, b) => (a.endTick < 0 ? 0 : 1) - (b.endTick < 0 ? 0 : 1) || b.startTick - a.startTick)
  const active = wars.filter((x) => x.endTick < 0).length
  const treaties = w.treaties.filter((t) => t.endedTick < 0 && involves(t.members)).sort((a, b) => b.signedTick - a.signedTick)
  const forms = useFigure((l) => {
    const n = new Map<string, number>()
    for (const c of l.civs) n.set(c.government.kind, (n.get(c.government.kind) ?? 0) + 1)
    return [...n].sort((a, b) => b[1] - a[1])
  })
  const dots = useFigure((l) => l.civs.slice(0, 40).map((c) => ({
    key: c.id, label: c.name, x: c.government.legitimacy, y: c.government.stability, size: l.peopleOf.get(c.id) ?? 0,
    detail: `Legitimacy ${Math.round(c.government.legitimacy * 100)}, stability ${Math.round(c.government.stability * 100)}, ${whole(l.peopleOf.get(c.id) ?? 0)} people`,
  })))
  if (scope === INDEPENDENT) return <Empty>People outside civilizations have no government, wars or treaties. Choose the whole world or a civilization.</Empty>
  if (!civs.length && !w.civs.size) return <><h2>No civilization has formed yet.</h2><p className="ms-lead">Governments, wars and treaties appear here once settlements unite.</p></>
  return (
    <>
      <h2>{civ ? `${civ.name} is ruled as a ${humanize(civ.government.kind).toLowerCase()} with ${formatPercent(civ.government.stability)} stability` : `${capital(count(civs.length, 'civilization stands', 'civilizations stand'))}${w.civs.size > civs.length ? ` and ${count(w.civs.size - civs.length, 'has', 'have')} ended` : ''}`}{active ? `, with ${count(active, 'war', 'wars')} being fought.` : '. No war is being fought.'}</h2>
      <div className="ms-grid">
        {civ ? <Rulers civ={civ} /> : <Block title="Governments" span={7}>
          <Table<Civ> caption="Governments of living civilizations" unit="civilizations" page={10} rows={civs} keyOf={(c) => c.id} cols={[
            { head: 'Civilization', cell: (c) => <CivLink id={c.id} /> }, { head: 'Rule', cell: (c) => humanize(c.government.kind) },
            { head: 'Leader', wide: true, cell: (c) => <PersonLink id={c.leaderId} name={c.leaders.at(-1)?.personId === c.leaderId ? c.leaders.at(-1)?.name : 'None'} /> },
            { head: 'People', num: true, cell: (c) => whole(peopleOf.get(c.id) ?? 0) }, { head: 'Land, km²', num: true, wide: true, cell: (c) => whole(c.area) }, { head: 'Soldiers', num: true, wide: true, cell: (c) => whole(c.soldiers) }, { head: 'Tax', num: true, cell: (c) => formatPercent(c.government.taxRate) },
          ]} />
        </Block>}
        <Block title="Stability and legitimacy" span={5} say="Legitimacy is how far people accept the rulers. Stability is how firmly the state holds. Larger marks have more people.">
          {dots.length ? <Scatter dots={dots} x="Legitimacy" y="Stability" corners={['Held, not accepted', 'Accepted, not held']} focus={civ?.id} onSelect={(id) => open('civ', id)} /> : <Empty>No civilization is standing.</Empty>}
        </Block>
        <Relations />
        {civ ? <Block title="Stability and land over time" span={5}>
          <Trend x={civ.series.tick} lines={[{ label: 'Stability', values: civ.series.stability }]} label={`Stability of ${civ.name} over time`} format={formatPercent} height={100} />
          <h4>Land held</h4>
          <Trend x={civ.series.tick} lines={[{ label: 'Land', values: civ.series.area }]} label={`Land held by ${civ.name} over time`} format={(v) => `${whole(v)} km²`} height={100} />
        </Block> : <Block title="Forms of government" span={5}>
          <Bars items={forms.map(([k, n]) => ({ key: k, label: humanize(k), value: n }))} />
          <h4>Civilizations over time</h4>
          <Trend x={w.stats.tick} lines={[{ label: 'Civilizations', values: w.stats.civs }]} label="Living civilizations over time" format={whole} height={90} />
          <h4>Wars over time</h4>
          <Trend x={w.stats.tick} lines={[{ label: 'Wars', values: w.stats.wars }]} label="Wars being fought over time" format={whole} height={90} />
        </Block>}
        <Block title="Wars" span={7} say={wars.length ? `${capital(count(wars.length, 'war', 'wars'))} on record, ${active ? `${count(active, 'still being fought', 'still being fought')}` : wars.length === 1 ? 'now over' : 'all over'}.` : undefined}>
          {wars.length ? <Table caption="Wars, active ones first" unit="wars" page={8} rows={wars} keyOf={(x) => x.id} cols={[
            { head: 'War', cell: (x) => <EntityLink to={{ kind: 'war', id: x.id }}>{x.name}</EntityLink> }, { head: 'Attackers', wide: true, cell: (x) => <Sides ids={x.attackers} /> }, { head: 'Defenders', wide: true, cell: (x) => <Sides ids={x.defenders} /> },
            { head: 'Years', cell: (x) => `${yearOf(x.startTick)} to ${x.endTick < 0 ? 'now' : yearOf(x.endTick)}` }, { head: 'Deaths', num: true, cell: (x) => whole(losses(x)) },
          ]} /> : <Empty>{civ ? `${civ.name} has never been at war.` : 'No war has been fought in this world.'}</Empty>}
        </Block>
        <Block title="Treaties in force" span={5} say={scope === WORLD && treaties.length ? `${capital(count(treaties.length, 'treaty binds', 'treaties bind'))} civilizations.` : undefined}>
          {treaties.length ? <Table<Treaty> caption="Treaties in force, newest first" unit="treaties" page={8} rows={treaties} keyOf={(t) => t.id} cols={[
            { head: 'Treaty', cell: (t) => (t.eventId ? <EntityLink to={{ kind: 'event', id: t.eventId }}>{t.name || humanize(t.kind)}</EntityLink> : t.name || humanize(t.kind)) }, { head: 'Between', cell: (t) => <Sides ids={t.members} /> },
            { head: 'Ends', num: true, cell: (t) => (t.expiresTick > 0 ? yearOf(t.expiresTick) : 'Open') },
          ]} /> : <Empty>No treaty is in force.</Empty>}
        </Block>
      </div>
    </>
  )
}
