import { useMemo, useState } from 'react'
import { DEATH_CAUSES, SETTLEMENT_KINDS } from '../../../sim/constants.ts'
import { Bars, Empty, humanize } from '../../ui/kit.tsx'
import { Block, Facts, Table, Trend } from './frame.tsx'
import { capital, CivLink, count, INDEPENDENT, PersonLink, PlaceLink, share, useFigure, useLens, whole, WORLD, yearOf } from './lens.tsx'
import type { Lens } from './lens.tsx'
import { Pyramid } from './Pyramid.tsx'
import type { Band } from './Pyramid.tsx'

const STEP = 5
function ageBands({ w, rows }: Lens): { bands: Band[]; rowsOf: number[][]; median: number; mean: number } {
  const bands: Band[] = [], rowsOf: number[][] = []
  const ages = new Float32Array(rows.length)
  rows.forEach((r, i) => {
    const age = w.people.ageYears(r, w.tick)
    ages[i] = age
    const k = Math.floor(age / STEP)
    for (let j = bands.length; j <= k; j++) { bands.push({ from: j * STEP, to: j * STEP + STEP - 1, women: 0, men: 0 }); rowsOf.push([]) }
    if (w.people.sex[r]) bands[k]!.men++
    else bands[k]!.women++
    rowsOf[k]!.push(r)
  })
  ages.sort()
  return { bands, rowsOf, median: ages[ages.length >> 1] ?? 0, mean: ages.reduce((a, b) => a + b, 0) / Math.max(1, ages.length) }
}

function AgePyramid() {
  const { w } = useLens()
  const { bands, rowsOf, median } = useFigure(ageBands)
  const [at, setAt] = useState(4)
  const i = Math.min(at, bands.length - 1)
  const known = useMemo(() => [...(rowsOf[i] ?? [])].sort((a, b) => w.people.fame[b]! - w.people.fame[a]! || a - b).slice(0, 6), [rowsOf, i, w])
  const b = bands[i]
  if (!b) return <Block title="Age and sex" span={5}><Empty>Nobody is alive to count.</Empty></Block>
  const all = b.women + b.men
  return (
    <Block title="Age and sex" span={5} say={`Half of the people are younger than ${Math.round(median)}.`}>
      <Pyramid bands={bands} active={i} onActive={setAt} />
      <p className="ms-readout"><b>Ages {b.from} to {b.to}</b> {count(b.women, 'woman', 'women')}, {count(b.men, 'man', 'men')}{known.length > 0 && <>{all > known.length ? ', among them ' : ': '}{known.map((r, k) => <span key={w.people.id[r]}>{k > 0 && ', '}<PersonLink id={w.people.id[r]!} /></span>)}</>}.</p>
    </Block>
  )
}

/** People by civilization for the whole world, by settlement inside one civilization. Both add up to the total. */
function WherePeopleLive() {
  const { w, places, rows, scope, civs, peopleOf } = useLens()
  const kinds = useFigure((l) => SETTLEMENT_KINDS.map((k, i) => ({ k, i, n: l.places.filter((s) => s.kind === k).reduce((a, s) => a + s.population, 0) })).filter((x) => x.n > 0))
  const byCiv = scope === WORLD && civs.length > 0
  const items = byCiv
    ? [...civs.slice(0, 8).map((c) => ({ key: c.id, label: <CivLink id={c.id} />, value: peopleOf.get(c.id) ?? 0 })),
      ...(civs.length > 8 ? [{ key: 'rest', label: `${civs.length - 8} smaller`, value: civs.slice(8).reduce((n, c) => n + (peopleOf.get(c.id) ?? 0), 0) }] : []),
      ...(peopleOf.get(INDEPENDENT) ? [{ key: 'none', label: 'No civilization', value: peopleOf.get(INDEPENDENT)! }] : [])]
    : places.slice(0, 10).map((s) => ({ key: s.id, label: <PlaceLink id={s.id} />, value: s.population }))
  const town = w.stats.urban.at(-1), moving = places.filter((s) => s.mobile).length
  return (
    <Block title="Where people live" span={7} say={places.length ? `${capital(count(places.length, 'settlement', 'settlements'))}${moving === places.length ? ', all of them moving with the food' : moving ? `, ${count(moving, 'of them moves', 'of them move')} with the food` : ''}.${scope === WORLD && town !== undefined ? (town ? ` ${share(town, 1)} of people live in towns and cities.` : ' None is a town yet.') : ''}` : undefined}>
      <Bars items={items} format={whole} />
      {!byCiv && places.length > 10 && <p className="ms-scope-note">The ten largest of {whole(places.length)}. They hold {share(places.slice(0, 10).reduce((n, s) => n + s.population, 0), rows.length)} of the people counted here.</p>}
      <h4>By kind of settlement</h4>
      <Bars items={kinds.map((x) => ({ key: x.k, label: humanize(x.k), value: x.n }))} format={whole} />
    </Block>
  )
}

interface Flow { from: number; to: number; n: number }
function moves({ w, rows }: Lens): { away: number; flows: Flow[] } {
  const p = w.people
  const flows = new Map<string, Flow>()
  let away = 0
  for (const r of rows) {
    const from = p.birthSettlement[r]!, to = p.settlement[r]!
    if (from === to || !from) continue
    away++
    const f = flows.get(`${from}:${to}`) ?? { from, to, n: 0 }
    f.n++
    flows.set(`${from}:${to}`, f)
  }
  return { away, flows: [...flows.values()].sort((a, b) => b.n - a.n || a.from - b.from) }
}
function Migration() {
  const { w, rows } = useLens()
  const { away, flows } = useFigure(moves)
  return (
    <Block title="Movement between settlements" span={5} say={away ? `${share(away, rows.length)} of the people live somewhere other than where they were born.` : 'Everyone still lives where they were born.'}>
      {flows.length > 0 && <Table caption="Largest movements from birthplace to present home" unit="movements" page={7} rows={flows} keyOf={(f) => `${f.from}:${f.to}`} cols={[
        { head: 'Born in', cell: (f) => <PlaceLink id={f.from} /> }, { head: 'Lives in', cell: (f) => <PlaceLink id={f.to} /> }, { head: 'People', num: true, cell: (f) => whole(f.n) },
      ]} />}
      <p className="ms-scope-note">{whole(w.ledger.moves)} moves have been recorded in the whole world since the beginning.</p>
    </Block>
  )
}

/** The statistics hold totals between two samples, and samples grow further apart with age: divide by the years between. */
function perYear({ w }: Lens): { x: number[]; births: number[]; deaths: number[] } {
  const { tick, births, deaths } = w.stats
  const years = (i: number): number => (tick[i]! - tick[i - 1]!) / 4
  const from = tick.slice(1)
  return { x: from, births: from.map((_, i) => births[i + 1]! / years(i + 1)), deaths: from.map((_, i) => deaths[i + 1]! / years(i + 1)) }
}
/** Life expectancy is stored as 0 while too few deaths are known; those years are left out. */
function lifespans({ w }: Lens): { x: number[]; years: number[] } {
  const known = w.stats.lifeExpectancy.flatMap((v, i) => (v > 0 ? [i] : []))
  return { x: known.map((i) => w.stats.tick[i]!), years: known.map((i) => w.stats.lifeExpectancy[i]!) }
}

export function Population() {
  const { w, civ, scope, rows } = useLens()
  const { stats, ledger } = w
  const { mean } = useFigure(ageBands)
  const causes = useFigure((l) => l.w.ledger.deathsByCause.map((n, i) => ({ key: i, label: capital(DEATH_CAUSES[i] ?? 'unknown'), value: n })).filter((c) => c.value > 0).sort((a, b) => b.value - a.value))
  const x = civ ? civ.series.tick : stats.tick, people = civ ? civ.series.population : stats.population
  const peak = people.reduce((top, v, i) => (v > (people[top] ?? 0) ? i : top), 0)
  const life = stats.lifeExpectancy.at(-1), pace = useFigure(perYear), spans = useFigure(lifespans)
  const top = causes.slice(0, 9)
  return (
    <>
      <h2>{scope === INDEPENDENT || !people.length ? `${whole(rows.length)} people, ${mean.toFixed(0)} years old on average.` : (people[peak] ?? 0) <= rows.length ? `There have never been more people than now, ${whole(rows.length)}.` : `The population peaked at ${whole(people[peak]!)} in year ${yearOf(x[peak]!)} and stands at ${whole(rows.length)} now.`}</h2>
      <div className="ms-grid">
        <Block title="People alive" span={7} say={scope === INDEPENDENT ? 'No history is kept for people outside civilizations.' : undefined}>
          {scope !== INDEPENDENT && <Trend x={x} lines={[{ label: 'People', values: people }]} label="People alive over time" format={whole} height={180} />}
          <Facts facts={[[whole(rows.length), 'alive now'], [mean.toFixed(0), 'average age'], ...(life ? [[life.toFixed(0), 'years expected at birth, whole world'] as [string, string]] : [])]} />
        </Block>
        <AgePyramid />
        <Block title="Births and deaths" span={7} worldOnly say={`${whole(ledger.births)} births and ${whole(ledger.deaths)} deaths since the beginning. The lines show how many a year.`}>
          <Trend x={pace.x} lines={[{ label: 'Births', values: pace.births }, { label: 'Deaths', values: pace.deaths }]} label="Births and deaths per year" format={(v) => (v < 10 ? v.toFixed(1) : whole(v))} height={150} />
        </Block>
        <Block title="Causes of death" span={5} worldOnly say={top[0] ? `${top[0].label} has killed the most people, ${share(top[0].value, ledger.deaths)} of all deaths.` : undefined}>
          {top.length ? <Bars items={[...top, ...(causes.length > 9 ? [{ key: -1, label: `${causes.length - 9} other causes`, value: causes.slice(9).reduce((n, c) => n + c.value, 0) }] : [])]} format={whole} /> : <Empty>Nobody has died yet.</Empty>}
        </Block>
        <Block title="Life expectancy at birth" span={6} worldOnly say="Years a newborn can expect at the death rates of the time.">
          <Trend x={spans.x} lines={[{ label: 'Years', values: spans.years }]} label="Life expectancy at birth" format={(v) => v.toFixed(1)} />
        </Block>
        <Block title="Living in towns and cities" span={6} worldOnly say="Share of everyone alive whose settlement is a town or larger.">
          <Trend x={stats.tick} lines={[{ label: 'Share', values: stats.urban }]} label="Urban share" format={(v) => share(v, 1)} />
        </Block>
        <WherePeopleLive />
        <Migration />
      </div>
    </>
  )
}
