import { N_TRAITS, TRAITS } from '../../../sim/constants.ts'
import type { Disease } from '../../../sim/types.ts'
import { Empty, EntityLink, humanize } from '../../ui/kit.tsx'
import { DivergingBars } from './DivergingBars.tsx'
import { Block, Facts, Table, Trend } from './frame.tsx'
import { capital, count, share, useFigure, useLens, whole, WORLD, yearOf } from './lens.tsx'

const LEVEL = (v: number): string => v.toFixed(3)
const CARRIED = { air: 'Air', water: 'Water', contact: 'Contact', vector: 'Insects and animals' } as const
const points = (v: number): string => `${v < 0 ? '−' : '+'}${Math.abs(v).toFixed(1)}`

export function Genes() {
  const { w, civ, scope, rows } = useLens()
  const g = w.genetics
  const shifts = useFigure((l) => {
    const sums = new Float64Array(N_TRAITS), p = l.w.people
    for (const r of l.rows) for (let t = 0; t < N_TRAITS; t++) sums[t]! += p.traits[r * N_TRAITS + t]!
    return TRAITS.map((t, i) => ({ key: t, label: humanize(t), value: l.rows.length ? sums[i]! / l.rows.length - l.w.genetics.founderTraitMeans[i]! : 0 })).sort((a, b) => Math.abs(b.value) - Math.abs(a.value))
  })
  const ill = useFigure((l) => {
    const n = new Map<number, number>()
    for (const r of l.rows) { const d = l.w.people.infection[r]!; if (d) n.set(d, (n.get(d) ?? 0) + 1) }
    return n
  })
  const lines = useFigure((l) => {
    const mt = new Set<number>(), y = new Set<number>()
    for (const r of l.rows) { mt.add(l.w.people.mtLine[r]!); if (l.w.people.sex[r]) y.add(l.w.people.yLine[r]!) }
    return { mt: mt.size, y: y.size }
  })
  // Founders' averages are written when humanity is seeded; without them a shift means nothing.
  const founded = g.founderTraitMeans.some((v) => v > 0)
  const diseases = [...w.diseases].sort((a, b) => (ill.get(b.id) ?? 0) - (ill.get(a.id) ?? 0) || (a.extinctTick < 0 ? 0 : 1) - (b.extinctTick < 0 ? 0 : 1) || b.totalDeaths - a.totalDeaths)
  const sick = [...ill.values()].reduce((a, b) => a + b, 0)
  const status = (d: Disease): string => (d.extinctTick >= 0 ? `Gone since ${yearOf(d.extinctTick)}` : ill.get(d.id) ? `${whole(ill.get(d.id)!)} ill now` : 'No one ill now')
  const who = civ ? `the people of ${civ.name}` : scope === WORLD ? 'everyone alive' : 'the people outside civilizations'
  const top = shifts[0]
  return (
    <>
      <h2>{sick ? `${whole(sick)} people are ill, ${share(sick, rows.length)} of ${who}.` : `Nobody is ill${civ ? ` in ${civ.name}` : ''}.`}{founded && top && Math.abs(top.value) >= 1 ? ` Compared with the founders, ${top.label.toLowerCase()} has changed the most.` : ''}</h2>
      <div className="ms-grid">
        <Block title="Genetic diversity" span={6} worldOnly say="The chance that a person inherits two different variants of a gene. It falls when a population is small or isolated.">
          <Trend x={g.series.tick} lines={[{ label: 'Diversity', values: g.series.diversity }]} label="Genetic diversity" format={LEVEL} />
        </Block>
        <Block title="Difference between populations" span={6} worldOnly say="Fst is the share of genetic variation that lies between groups. Zero means one mixed population.">
          <Trend x={g.series.tick} lines={[{ label: 'Fst', values: g.series.fst }]} label="Fst between populations" format={LEVEL} />
        </Block>
        <Block title="Traits compared with the founders" span={7} say={founded ? `Change in the average of ${who}, in points on a scale from 0 to 255. Orange is higher than the founders, blue is lower.` : undefined}>
          {founded && rows.length ? <DivergingBars items={shifts} format={points} /> : <Empty>{rows.length ? 'The founders’ averages were not recorded in this world.' : 'Nobody is alive to compare.'}</Empty>}
        </Block>
        <Block title="Lines of descent" span={5}>
          <Facts facts={[[whole(lines.mt), 'mother lines'], [whole(lines.y), 'father lines'], ...(scope === WORLD && g.effectivePopulation > 0 ? [[whole(g.effectivePopulation), 'effective population'] as [string, string]] : [])]} />
          <p className="ms-say">Everyone in one mother line descends from the same woman through mothers alone. Father lines work the same way through fathers.{scope === WORLD && g.effectivePopulation > 0 && ' The effective population is how many people take part in passing on genes.'}</p>
          <h4>Populations</h4>
          {scope !== WORLD && <p className="ms-scope-note">This record is kept for the whole world only.</p>}
          {g.populations.length ? <Table caption="Genetic populations by culture" unit="populations" page={8} rows={[...g.populations].sort((a, b) => b.size - a.size)} keyOf={(p) => p.cultureId} cols={[
            { head: 'Culture', cell: (p) => { const c = w.cultures.get(p.cultureId); return c ? <EntityLink to={{ kind: 'culture', id: c.id }}>{c.name}</EntityLink> : <span className="ms-faint">Unrecorded</span> } },
            { head: 'People', num: true, cell: (p) => whole(p.size) }, { head: 'Diversity', num: true, cell: (p) => p.diversity.toFixed(2) }, { head: 'Distance', num: true, cell: (p) => p.divergence.toFixed(2) }, { head: 'Newcomers', num: true, wide: true, cell: (p) => share(p.inflow, 1) },
          ]} /> : <Empty>No separate populations have been measured yet.</Empty>}
        </Block>
        <Block title="Diseases" span={12} say={diseases.length ? `${capital(count(diseases.length, 'disease has', 'diseases have'))} appeared, and killed ${whole(diseases.reduce((n, d) => n + d.totalDeaths, 0))} people in the whole world.` : undefined}>
          {diseases.length ? <Table caption="Diseases, most active first" unit="diseases" page={10} rows={diseases} keyOf={(d) => d.id} cols={[
            { head: 'Disease', cell: (d) => <EntityLink to={{ kind: 'disease', id: d.id }}>{capital(d.name)}</EntityLink> }, { head: civ ? `In ${civ.name}` : 'Now', cell: status },
            { head: 'Spreads by', wide: true, cell: (d) => CARRIED[d.transmission] }, { head: 'First seen', wide: true, num: true, cell: (d) => yearOf(d.emergedTick) },
            { head: 'Fell ill', wide: true, num: true, cell: (d) => whole(d.totalCases) }, { head: 'Died', num: true, cell: (d) => whole(d.totalDeaths) }, { head: 'Kills', num: true, wide: true, cell: (d) => (d.totalCases ? share(d.totalDeaths, d.totalCases) : 'Unknown') },
          ]} /> : <Empty>No disease has appeared yet.</Empty>}
        </Block>
      </div>
    </>
  )
}
