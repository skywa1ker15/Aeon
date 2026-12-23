import { useState } from 'react'
import type { Guild, Hazard, Species } from '../../../sim/types.ts'
import { Bars, Empty, EntityLink, formatNumber, formatPercent, humanize } from '../../ui/kit.tsx'
import { FoodWeb, foodWeb, GUILD_NAMES } from './FoodWeb.tsx'
import { Block, Facts, Table, Trend } from './frame.tsx'
import { capital, CivLink, count, open, PlaceLink, useFigure, useLens, whole, WORLD, yearOf } from './lens.tsx'

/** A species counts as at risk below this many animals, or when it survives in a single region. */
const FEW = 1000
const degrees = (v: number): string => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)} °C`
export const mass = (tonnes: number): string => (tonnes >= 1 || tonnes === 0 ? `${formatNumber(Math.round(tonnes))} t` : `${Math.max(1, Math.round(tonnes * 1000))} kg`)

export function Nature() {
  const { w, civ, scope, places } = useLens()
  const { climate, stats } = w
  const land = useFigure((l) => {
    const { water, owner, forest, farmed } = l.w.planet
    let cells = 0, trees = 0, fields = 0
    for (let c = 0; c < water.length; c++) {
      if (water[c] || (l.scope !== WORLD && owner[c] !== l.scope)) continue
      cells++; trees += forest[c]!; fields += farmed[c]!
    }
    return { cells, forest: cells ? trees / cells : 0, farmed: cells ? fields / cells : 0 }
  })
  const species = useFigure((l) => l.w.species.all().map((s) => {
    let n = 0, regions = 0
    for (const x of s.pop) { n += x; if (x >= 1) regions++ }
    return { s, n, regions }
  }))
  const web = useFigure((l) => foodWeb(l.w))
  const [picked, setPicked] = useState<Guild | null>(null)
  const guild = web.find((g) => g.guild === picked)?.guild ?? [...web].sort((a, b) => b.eats.length - a.eats.length)[0]?.guild
  const inGuild = species.filter((x) => x.s.guild === guild && x.s.extinctTick < 0).sort((a, b) => b.n * b.s.bodyMassKg - a.n * a.s.bodyMassKg)
  const living = species.filter((x) => x.s.extinctTick < 0)
  const risk = living.filter((x) => x.n < FEW || x.regions <= 1).sort((a, b) => a.n - b.n)
  const gone = species.filter((x) => x.s.extinctTick >= 0).sort((a, b) => b.s.extinctTick - a.s.extinctTick)
  const cells = w.planet.grid.count
  const area = (n: number): string => `${whole((n / cells) * 4 * Math.PI * w.planet.radiusKm ** 2)} km²`
  const hazards = [...w.hazards].filter((h) => scope === WORLD || h.cells.some((c) => c < cells && w.planet.owner[c] === scope) || w.planet.owner[h.cell] === scope).sort((a, b) => b.severity - a.severity)
  const near = (h: Hazard): number => { for (const c of [h.cell, ...h.cells]) { const s = w.planet.settlementAt[c]; if (s) return s } return 0 }
  const name = (x: { s: Species }) => <EntityLink to={{ kind: 'species', id: x.s.id }}>{capital(x.s.name)}</EntityLink>
  const warmer = Math.abs(climate.anomaly) < 0.05 ? 'The world is as warm as its normal climate' : `The world is ${Math.abs(climate.anomaly).toFixed(1)} °C ${climate.anomaly > 0 ? 'warmer' : 'colder'} than its normal climate`
  return (
    <>
      <h2>{warmer}, with {Math.round(climate.co2)} ppm of CO₂ in the air{living.length ? ` and ${count(living.length, 'species', 'species')} alive` : ''}.</h2>
      <div className="ms-grid">
        <Block title="Temperature" span={6} worldOnly say="Difference from the climate this planet was created with.">
          <Trend x={stats.tick} lines={[{ label: 'Change', values: stats.temperature }]} label="Temperature change" format={degrees} zero={false} />
        </Block>
        <Block title="Carbon dioxide" span={6} worldOnly say="Parts per million in the air.">
          <Trend x={stats.tick} lines={[{ label: 'CO₂', values: stats.co2 }]} label="Carbon dioxide" format={(v) => `${Math.round(v)} ppm`} zero={false} />
        </Block>
        <Block title="Forest and fields" span={6} say={civ && !land.cells ? undefined : `${civ ? `Average cover of the land ${civ.name} holds` : scope === WORLD ? 'Average cover of all land' : 'Average cover of land nobody holds'}.`}>
          {land.cells ? <Facts facts={[[formatPercent(land.forest), 'forest'], [`${(land.farmed * 100).toFixed(land.farmed < 0.1 ? 1 : 0)}%`, 'farmed'], [area(land.cells), 'of land']]} /> : <Empty>{civ?.name ?? 'This group'} holds no land yet.</Empty>}
          {scope === WORLD && <Trend x={stats.tick} lines={[{ label: 'Forest', values: stats.forest }]} label="Forest cover over time" format={(v) => `${(v * 100).toFixed(1)}%`} />}
        </Block>
        <Block title="Living species" span={6} worldOnly say={species.length ? `${capital(count(living.length, 'species lives', 'species live'))} here and ${gone.length ? count(gone.length, 'has', 'have') : 'none has'} died out.` : undefined}>
          <Trend x={stats.tick} lines={[{ label: 'Species', values: stats.biodiversity }]} label="Living species over time" format={whole} />
        </Block>
        <Block title="Food web" span={7} worldOnly say={web.length ? 'Each circle is a group of species, its area their total living weight. Lines join eaters and eaten, hunters on top.' : undefined}>
          {guild ? <>
            <FoodWeb web={web} active={guild} onActive={setPicked} format={mass} />
            <h4>{GUILD_NAMES[guild]}</h4>
            <Bars items={inGuild.slice(0, 6).map((x) => ({ key: x.s.id, label: name(x), value: (x.n * x.s.bodyMassKg) / 1000 }))} format={mass} />
            {inGuild.length > 6 && <p className="ms-scope-note">The six heaviest of {inGuild.length} species.</p>}
          </> : <Empty>No wildlife is recorded in this world.</Empty>}
        </Block>
        <Block title="Species at risk" span={5} worldOnly say={living.length ? `Fewer than ${whole(FEW)} animals left, or living in a single region.` : undefined}>
          {risk.length ? <Table caption="Species at risk, rarest first" unit="species" page={8} rows={risk} keyOf={(x) => x.s.id} cols={[
            { head: 'Species', cell: name }, { head: 'Animals', num: true, cell: (x) => whole(x.n) }, { head: 'Regions', num: true, cell: (x) => whole(x.regions) },
          ]} /> : <Empty>{living.length ? 'No living species is this rare.' : 'No wildlife is recorded in this world.'}</Empty>}
          {gone.length > 0 && <><h4>Extinct</h4><Table caption="Extinct species, latest first" unit="species" page={5} rows={gone} keyOf={(x) => x.s.id} cols={[{ head: 'Species', cell: name }, { head: 'Last seen', num: true, cell: (x) => `Year ${yearOf(x.s.extinctTick)}` }]} /></>}
        </Block>
        <Block title="Natural hazards now" span={12} say={hazards.length ? `${capital(count(hazards.length, 'hazard is', 'hazards are'))} active${civ ? ` on the land of ${civ.name}` : ''}.` : undefined}>
          {hazards.length ? <Table caption="Active hazards, most severe first" unit="hazards" page={10} rows={hazards} keyOf={(h) => h.id} cols={[
            { head: 'Hazard', cell: (h) => <button type="button" className="k-link" onClick={() => (h.eventId ? open('event', h.eventId) : open('cell', h.cell))}>{h.name || humanize(h.kind)}</button> },
            { head: 'Kind', wide: true, cell: (h) => humanize(h.kind) }, { head: 'Where', cell: (h) => (near(h) ? <PlaceLink id={near(h)} /> : w.planet.owner[h.cell] ? <CivLink id={w.planet.owner[h.cell]!} /> : <span className="ms-faint">Away from people</span>) },
            { head: 'Since', wide: true, num: true, cell: (h) => yearOf(h.startTick) }, { head: 'Area', num: true, wide: true, cell: (h) => area(h.cells.length) }, { head: 'Severity', num: true, cell: (h) => formatPercent(h.severity) },
          ]} /> : <Empty>{places.length ? 'No drought, flood, fire, storm or other hazard is active.' : 'No hazard is active.'}</Empty>}
        </Block>
      </div>
    </>
  )
}
