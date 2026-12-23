import { useMemo, useState } from 'react'
import { N_TECHS, TECHS } from '../../../sim/constants.ts'
import { bitHas, bitUnion } from '../../../sim/core/bitset.ts'
import { TECH_DEFS } from '../../../sim/systems/techdefs.ts'
import type { TechDomain } from '../../../sim/systems/techdefs.ts'
import { Empty, EntityLink, Field, humanize } from '../../ui/kit.tsx'
import { Block, Table, Trend } from './frame.tsx'
import { capital, CivLink, count, INDEPENDENT, list, PersonLink, PlaceLink, useFigure, useLens, whole, WORLD, yearOf } from './lens.tsx'
import type { Lens } from './lens.tsx'
import { Matrix, shade } from './Matrix.tsx'
import { techName, techNoun } from './summary.ts'
import { needs, TechGraph } from './TechGraph.tsx'

const DOMAINS: TechDomain[] = ['survival', 'food', 'materials', 'construction', 'transport', 'knowledge', 'society', 'military', 'medicine', 'energy', 'science', 'industry', 'information', 'space']
const membersOf = (d: TechDomain): number[] => TECH_DEFS.flatMap((t, i) => (t.domain === d ? [i] : []))
const COLUMNS = 10

/** Number of places in scope that practise each technology, and what the whole world still practises or has in writing. */
function practice({ places, w }: Lens): { here: Uint16Array; anywhere: Uint16Array; written: Uint16Array } {
  const here = new Uint16Array(N_TECHS), anywhere = new Uint16Array(N_TECHS), written = new Uint16Array(N_TECHS)
  const inScope = new Set(places)
  for (const s of w.settlements) if (s.endedTick < 0) for (let t = 0; t < N_TECHS; t++) {
    if (bitHas(s.known, t)) { anywhere[t]!++; if (inScope.has(s)) here[t]!++ }
    if (bitHas(s.recorded, t)) written[t]!++
  }
  return { here, anywhere, written }
}

/** Columns are the largest civilizations, or the largest settlements where none exist or one is chosen. */
function DomainMatrix() {
  const { w, civs, scope, places } = useLens()
  const byCiv = scope === WORLD && civs.length > 0
  const cols = useFigure((l) => (l.scope === WORLD && l.civs.length > 0
    ? l.civs.slice(0, COLUMNS).map((c) => { const known = c.known.slice(); for (const s of l.places) if (s.civId === c.id) bitUnion(known, s.known); return { id: c.id, name: c.name, known } })
    : l.places.slice(0, COLUMNS).map((s) => ({ id: s.id, name: s.name, known: s.known }))))
  const rows = useMemo(() => DOMAINS.map((d) => ({ d, techs: membersOf(d) })).filter((r) => r.techs.length && r.techs.some((t) => w.tech.first[t] || cols.some((c) => bitHas(c.known, t)))), [cols, w])
  const [at, setAt] = useState<[number, number]>([1, 0])
  if (!rows.length || !cols.length) return <Block title="Who knows what" span={7}><Empty>No technology is known here yet.</Empty></Block>
  const r = Math.min(at[0], rows.length - 1), c = Math.min(at[1], cols.length - 1)
  const row = rows[r]!, col = cols[c]!
  const known = row.techs.filter((t) => bitHas(col.known, t)), missing = row.techs.filter((t) => !bitHas(col.known, t) && w.tech.first[t])
  const names = (ts: number[]): string => list(ts.map(techNoun))
  const Link = byCiv ? CivLink : PlaceLink
  return (
    <Block title="Who knows what" span={7} say={`Technologies known by ${byCiv ? 'each of the largest civilizations' : 'each of the largest settlements'}, by field${byCiv && civs.length > COLUMNS ? `. ${civs.length - COLUMNS} smaller civilizations are not drawn` : !byCiv && places.length > COLUMNS ? `. ${places.length - COLUMNS} smaller settlements are not drawn` : ''}.`}>
      <Matrix caption="Technologies known, by field" active={[r, c]} onActive={setAt} rows={rows.map((x) => ({ key: x.d, head: <>{humanize(x.d)} <small>{x.techs.length}</small></> }))} cols={cols.map((x) => ({ key: x.id, head: <Link id={x.id} /> }))}
        cell={(i, j) => { const n = rows[i]!.techs.filter((t) => bitHas(cols[j]!.known, t)).length, all = rows[i]!.techs.length; return { text: String(n), fill: n ? shade(n / all) : undefined, label: `${cols[j]!.name}, ${rows[i]!.d}: ${n} of ${all}` } }} />
      <p className="ms-readout"><Link id={col.id} /> knows {known.length ? `${names(known)}` : 'nothing'} in {row.d}.{missing.length > 0 && ` It lacks ${names(missing)}, known elsewhere or in the past.`}</p>
      <p className="ms-scope-note">The number beside each field is how many technologies it can hold. Fields nobody has touched are left out.</p>
    </Block>
  )
}

interface Found { tech: number; tick: number; inventorId: number; inventorName: string; settlementId: number; civId: number; how: string; eventId: number }

function Explorer({ tech, onSelect }: { tech: number; onSelect: (t: number) => void }) {
  const { w, places } = useLens()
  const { here, anywhere } = useFigure(practice)
  const status = (t: number): string => (here[t] ? `${whole(here[t]!)} of ${count(places.length, 'place', 'places')}` : anywhere[t] ? 'Known elsewhere' : w.tech.first[t] ? 'Lost' : 'Not discovered')
  const def = TECH_DEFS[tech]
  const opens = TECH_DEFS.flatMap((d, i) => (d.requires.flat().includes(TECHS[tech]!) ? [techNoun(i)] : []))
  return (
    <Block title="What leads to what" span={12}>
      {def ? <>
        <div className="ms-pick">
          <Field label="Technology">
            <select value={tech} onChange={(e) => onSelect(Number(e.target.value))}>
              {DOMAINS.map((d) => <optgroup key={d} label={humanize(d)}>{membersOf(d).map((t) => <option key={t} value={t}>{techName(t)}</option>)}</optgroup>)}
            </select>
          </Field>
          <p className="ms-say">{def.description} {needs(tech)} {opens.length ? `It opens the way to ${list(opens)}.` : 'Nothing further builds on it.'}</p>
        </div>
        <TechGraph tech={tech} status={status} known={(t) => here[t]! > 0} onSelect={onSelect} />
        <p className="ms-scope-note">Time runs from left to right: what comes before, the chosen technology, what follows. Select any of them to put it in the middle.</p>
      </> : <Empty>The catalogue of technologies is empty in this version.</Empty>}
    </Block>
  )
}

export function Technology() {
  const { w, civ, scope } = useLens()
  const { here, anywhere, written } = useFigure(practice)
  const found = useFigure((l) => l.w.tech.first.flatMap((f, tech): Found[] => (f && (l.scope === WORLD || f.civId === l.scope) ? [{ tech, ...f }] : [])).sort((a, b) => b.tick - a.tick || b.tech - a.tech))
  const [picked, setPicked] = useState<number | null>(null)
  const tech = picked ?? found.find((f) => TECH_DEFS[f.tech]?.requires.length)?.tech ?? 0
  const steps = useFigure((l) => {
    const ticks = l.w.tech.first.flatMap((f) => (f && (l.scope === WORLD || f.civId === l.scope) ? [f.tick] : [])).sort((a, b) => a - b)
    const x: number[] = [], n: number[] = []
    // Two points per discovery keep the line flat between discoveries.
    ticks.forEach((t, i) => { x.push(t, t); n.push(i, i + 1) })
    if (ticks.length) { x.push(l.w.tick); n.push(ticks.length) }
    return { x, n }
  })
  const lost = w.tech.first.flatMap((f, t) => (f && !anywhere[t] && (scope === WORLD || f.civId === scope) ? [{ t, f, gone: w.tech.log.findLast((e) => e.tech === t && e.personId === 0 && e.how.startsWith('lost')) }] : []))
  const known = here.reduce((n, x) => n + (x > 0 ? 1 : 0), 0)
  const last = found[0], given = found.filter((f) => f.tick <= 0).length, invented = found.filter((f) => f.tick > 0 || f.inventorId > 0)
  const link = (t: number) => <button type="button" className="k-link" onClick={() => setPicked(t)}>{techName(t)}</button>
  return (
    <>
      <h2>{known ? `${whole(known)} technologies are in use${civ ? ` in ${civ.name}` : scope === INDEPENDENT ? ' outside civilizations' : ''}` : 'No technology is in use here'}{last && last.tick > 0 ? `; ${civ ? 'its newest discovery' : 'the newest discovery'} is ${techNoun(last.tech)}, from year ${yearOf(last.tick)}.` : '.'}</h2>
      <div className="ms-grid">
        <DomainMatrix />
        <Block title={civ ? `First discoveries by ${civ.name}` : 'Technologies discovered'} span={5} say={found.length ? `${capital(count(found.length, 'technology', 'technologies'))} of ${N_TECHS} possible ones${civ ? '' : ` have been known here${given ? `, ${count(given, 'of them', 'of them')} from the beginning` : ''}`}.` : undefined}>
          {steps.x.length > 2 && steps.x[0] !== steps.x.at(-1) ? <Trend x={steps.x} lines={[{ label: 'Technologies', values: steps.n }]} label="Technologies discovered over time" format={whole} height={180} /> : <Empty>No discovery has been recorded since the beginning.</Empty>}
          <h4>Lost knowledge</h4>
          {lost.length ? <Table caption="Technologies nobody practises any more" unit="lost technologies" page={6} rows={lost} keyOf={(x) => x.t} cols={[
            { head: 'Technology', cell: (x) => link(x.t) }, { head: 'Lost', cell: (x) => (x.gone ? (x.gone.eventId ? <EntityLink to={{ kind: 'event', id: x.gone.eventId }}>{`Year ${yearOf(x.gone.tick)}`}</EntityLink> : `Year ${yearOf(x.gone.tick)}`) : <span className="ms-faint">Date not recorded</span>) },
            { head: 'In writing', cell: (x) => (written[x.t] ? count(written[x.t]!, 'place', 'places') : 'Nowhere') },
          ]} /> : <p className="ms-say">{found.length ? 'Everything ever discovered is still practised somewhere.' : 'Nothing has been lost.'}</p>}
        </Block>
        <Explorer tech={tech} onSelect={setPicked} />
        <Block title="First inventors" span={12}>
          {invented.length ? <Table caption="First discovery of each technology, newest first" unit="discoveries" page={12} rows={invented} keyOf={(f) => f.tech} cols={[
            { head: 'Technology', cell: (f) => link(f.tech) }, { head: 'Year', cell: (f) => (f.eventId ? <EntityLink to={{ kind: 'event', id: f.eventId }}>{yearOf(f.tick)}</EntityLink> : yearOf(f.tick)) },
            { head: 'Inventor', cell: (f) => <PersonLink id={f.inventorId} name={f.inventorName} /> }, { head: 'Place', cell: (f) => (f.settlementId ? <PlaceLink id={f.settlementId} /> : <span className="ms-faint">Not recorded</span>) },
            { head: 'Civilization', wide: true, cell: (f) => <CivLink id={f.civId} /> }, { head: 'How', wide: true, cell: (f) => capital(f.how.replaceAll('_', ' ')) || <span className="ms-faint">Not recorded</span> },
          ]} /> : <Empty>No inventor has been recorded{civ ? ` in ${civ.name}` : ''} yet.</Empty>}
        </Block>
      </div>
    </>
  )
}
