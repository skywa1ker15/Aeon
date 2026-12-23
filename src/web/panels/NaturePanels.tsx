/** Species, disease and terrain-cell profiles. */
import { useMemo } from 'react'
import { BIOMES, N_IMMUNITIES, ROCKS, SEASONS, WATER_LAKE, WATER_NONE } from '../../sim/constants.ts'
import { bitHas } from '../../sim/core/bitset.ts'
import { hasFreshWater, isCoastal } from '../../sim/core/geo.ts'
import { eachNeighbor } from '../../sim/core/grid.ts'
import { riverShare, seasonalRain, seasonalTemperature } from '../../sim/systems/environment-weather.ts'
import type { Disease, KnowledgeMap, Species, World } from '../../sim/types.ts'
import { Button, Empty, EntityLink, Meter, Note, Rows, Section, formatPercent, humanize } from '../ui/kit.tsx'
import { openHistory } from './historyReading.ts'
import { CivLink, Head, Lineage, Lookup, More, RangeBar, Series, SettlementLink, SpreadBars, coords, depthOrHeight, flyTo, inDate, inYear, lasting, lower, nearestSettlement, placeName, plural, sentence, useBranches, useEvents, useSpread } from './worldviews/shared.tsx'
import { Creature } from './worldviews/creature.tsx'
import { FoodWeb, GUILD, habitatWord, headcount, lossWords, regionPlace, totalOf, useTrend, weight } from './worldviews/wild.tsx'

interface Body<T> { w: World; rev: number; x: T }
const degrees = (c: number): string => `${c.toFixed(1).replace('-0.0', '0.0').replace('-', '−')} °C`

// ───────── species
export function SpeciesPanel({ id }: { id: number }) {
  return <Lookup find={(w) => w.species.get(id)} missing="This species is not part of the world that is open.">{(x, w, rev) => <SpeciesBody key={id} x={x} w={w} rev={rev} />}</Lookup>
}
function SpeciesBody({ w, rev, x: s }: Body<Species>) {
  const total = totalOf(s), trend = useTrend(w, rev, s), gone = s.extinctTick >= 0
  const regions = useMemo(() => w.planet.regions.filter((r) => (s.pop[r.index] ?? 0) >= 1).map((r) => ({ r, n: Math.round(s.pop[r.index]!), ...regionPlace(w, r) })).sort((a, b) => b.n - a.n), [w, rev, s])
  const branches = useBranches(w.species, rev, (x) => ({ from: x.originTick, to: x.extinctTick, size: totalOf(x) }))
  const events = useEvents(w, rev)
  const about = events.filter((e) => e.data['speciesId'] === s.id || e.data['species'] === s.id || ('species' in e.data && e.data['parent'] === s.id)).reverse()
  const ending = gone ? about.find((e) => e.type === 'species_extinct') : undefined
  const taming = s.domesticatedTick >= 0 ? about.find((e) => e.type === 'domestication') : undefined
  const diseases = w.diseases.filter((d) => d.reservoirSpecies === s.id)
  const apart = s.isolated && w.planet.regions[s.isolated.region], cutOff = apart && regionPlace(w, apart)
  const a = /^[aeiou]/.test(GUILD[s.guild]) ? 'An' : 'A'
  return (
    <>
      <figure className="wv-specimen" data-sea={s.marine || undefined}><Creature species={s} width={300} height={170} title={`Drawing of ${s.name}, side view`} /></figure>
      <Head title={s.name}>
        {a} {GUILD[s.guild]} of about {weight(s.bodyMassKg)}{s.marine ? ' that lives in the sea' : ''}. {gone ? `It died out in ${inDate(s.extinctTick)}.` : total > 0 ? `${headcount(total)} ${total === 1 ? 'animal' : 'animals'} in ${plural(regions.length, 'region')}.` : 'No living animals are counted.'}
      </Head>
      {gone && <p className="wv-prose">{ending ? <>{sentence(ending.cause)} <EntityLink to={{ kind: 'event', id: ending.id }}>See how it ended</EntityLink></> : 'The event that ended it is not among the loaded history.'}</p>}
      <Rows rows={[
        ['Trend', trend || (gone ? null : 'Unknown, because the world keeps no earlier counts')],
        ['Lately killed by', gone ? null : lossWords(s)],
        ['Growth', gone ? null : `${formatPercent(s.growth)} a year where there is room`],
        ['Temper', s.aggression > 0.66 ? 'attacks people' : s.aggression > 0.33 ? 'defends itself' : 'flees from people'],
        ['Cut off', !gone && s.isolated && cutOff ? `A population in the ${cutOff.name.toLowerCase()} near ${cutOff.where} has lived apart since ${inYear(s.isolated.sinceTick)}` : null],
        ['First seen', s.originTick > 0 ? inYear(s.originTick) : 'here since the world began'],
        ['Taming', s.domesticatedTick >= 0 ? <>Tamed in {inYear(s.domesticatedTick)}{taming && <>. <EntityLink to={{ kind: 'event', id: taming.id }}>See how</EntityLink></>}</> : s.domesticable ? 'It could be tamed. Nobody has done so.' : 'It cannot be tamed.'],
        ['Carries', diseases.length ? <Series items={diseases.map((d) => <EntityLink key={d.id} to={{ kind: 'disease', id: d.id }}>{d.name}</EntityLink>)} /> : null],
      ]} />
      <Section title="Food web"><FoodWeb w={w} rev={rev} s={s} /></Section>
      <Section title="Where it lives">
        <p className="wv-prose">{s.biomes.length > 0 && <>At home in {<Series items={s.biomes.map(lower)} />}. </>}It can live where a usual winter is no colder than {degrees(s.tempMin)} and a usual summer no warmer than {degrees(s.tempMax)}, as averages over the season:</p>
        <RangeBar lo={s.tempMin} hi={s.tempMax} min={-45} max={50} unit="°C" label={`From ${degrees(s.tempMin)} to ${degrees(s.tempMax)}`} />
        {regions.length === 0 ? <Empty>{gone ? 'No region holds it any more.' : 'It is not found in any region now.'}</Empty> : (
          <More items={regions} first={6} noun="regions" className="wv-regions" render={(g) => (
            <><button type="button" className="k-link" aria-label={`Fly to ${g.name}, ${g.where}`} onClick={() => flyTo(g.cell, 'globe')}>{g.name}<em>{g.where}</em></button><span>{headcount(g.n)}<em>habitat {habitatWord(g.r.habitat)}</em></span><i aria-hidden="true"><b style={{ width: `${(g.n / regions[0]!.n) * 100}%` }} /></i></>
          )} />
        )}
      </Section>
      {about.length > 0 && <Section title="What happened to it"><More items={about} first={5} noun="events" className="wv-dated" render={(e) => <><span>{inYear(e.tick)}</span><EntityLink to={{ kind: 'event', id: e.id }}>{e.title}</EntityLink></>} /></Section>}
      <Section title="Descent">
        <Lineage items={branches} id={s.id} kind="species" now={w.tick} sizeOf="living animals" alone={`${s.name} has no recorded ancestor and no daughter species.`} />
      </Section>
    </>
  )
}

// ───────── disease
const ROUTE: Record<Disease['transmission'], string> = { air: 'through the air', water: 'through fouled water', contact: 'by touch', vector: 'by biting insects and fleas' }
/** One hundred untreated cases, with the ones that die filled in. */
function Hundred({ deaths }: { deaths: number }) {
  return (
    <svg className="wv-hundred" viewBox="0 0 250 62" role="img" aria-label={`${deaths} of every 100 untreated cases die`}>
      {Array.from({ length: 100 }, (_, i) => <circle key={i} cx={6.25 + (i % 20) * 12.5} cy={6.5 + Math.floor(i / 20) * 12.3} r="4" data-dead={i < deaths || undefined} />)}
    </svg>
  )
}
export function DiseasePanel({ id }: { id: number }) {
  return <Lookup find={(w) => w.diseases.get(id)} missing="This disease is not part of the world that is open.">{(x, w, rev) => <DiseaseBody key={id} x={x} w={w} rev={rev} />}</Lookup>
}
function DiseaseBody({ w, rev, x: d }: Body<Disease>) {
  const spread = useSpread(w, rev, 'infection', d.id)
  const immune = useMemo(() => {
    const p = w.people
    let n = 0
    for (let r = 0; r < p.count; r++) if (!p.dead[r]) for (let k = 0; k < N_IMMUNITIES; k++) if (p.immune[r * N_IMMUNITIES + k] === d.id) { n++; break }
    return n
  }, [w, rev, d.id])
  const events = useEvents(w, rev)
  const origin = events.find((e) => e.id === d.eventId)
  const branches = useBranches(w.diseases, rev, (x) => ({ from: x.emergedTick, to: x.extinctTick, size: x.cases }))
  const animal = w.species.get(d.reservoirSpecies), parent = w.diseases.get(d.parentId)
  const per100 = Math.round(d.lethality * 100), outbreaks = [...(d.outbreaks ?? [])].sort((a, b) => b.current - a.current || b.cases - a.cases)
  return (
    <>
      <Head title={humanize(d.name)}>
        {d.extinctTick >= 0 ? `This disease has not been seen since ${inYear(d.extinctTick)}.` : spread.total > 0 ? `${plural(spread.total, 'person is', 'people are')} ill with it now.` : 'Nobody is ill with it now.'} It spreads {ROUTE[d.transmission]}.
      </Head>
      {d.symptoms && <p className="wv-prose">{sentence(humanize(d.symptoms))}</p>}
      <Rows rows={[
        ['Cases so far', d.totalCases.toLocaleString('en')],
        ['Deaths so far', `${d.totalDeaths.toLocaleString('en')}${d.totalCases >= 30 ? `, ${formatPercent(d.totalDeaths / d.totalCases)} of cases` : ''}`],
        ['Contagion', `One case infects about ${d.contagion.toFixed(1)} others a season in a crowded place`],
        ['Lasts', lasting(d.duration)],
        ['Immunity', d.immunity >= 9999 ? 'for life after recovery' : d.immunity <= 0 ? 'none after recovery' : `${lasting(d.immunity)} after recovery`],
        ['Immune now', plural(immune, 'person', 'people')],
        ['Inoculated', d.vaccinated ? plural(d.vaccinated, 'person', 'people') : null],
      ]} />
      <Section title="How deadly it is">
        <Hundred deaths={per100} />
        <p className="wv-prose">{per100 === 0 ? 'Fewer than one in 100 untreated cases dies.' : `Of every 100 untreated cases, about ${per100} ${per100 === 1 ? 'dies' : 'die'}.`}</p>
      </Section>
      <Section title="Where it is now">
        {outbreaks.length > 0 ? <More items={outbreaks} first={5} noun="outbreaks" className="wv-paras" render={(o) => (
          <><SettlementLink w={w} id={o.settlementId} />: {plural(o.current, 'case')} now, {o.cases.toLocaleString('en')} in all and {plural(o.deaths, 'death')} since {inDate(o.startTick)}. {o.how ? sentence(humanize(o.how)) : o.fromId > 0 ? <>It came from <SettlementLink w={w} id={o.fromId} />.</> : ''}{o.quarantined && ' The place is under quarantine.'}</>
        )} /> : <SpreadBars spread={spread} noun="people who are ill" none="There are no active cases anywhere." />}
      </Section>
      <Section title="Origin">
        <p className="wv-prose">
          It appeared in {inDate(d.emergedTick)}{animal ? <> and came to people from the <EntityLink to={{ kind: 'species', id: animal.id }}>{animal.name.toLowerCase()}</EntityLink></> : parent ? <> as a new strain of <EntityLink to={{ kind: 'disease', id: parent.id }}>{parent.name}</EntityLink></> : ''}.{origin && <> {sentence(origin.cause)} <EntityLink to={{ kind: 'event', id: origin.id }}>See the first outbreak</EntityLink></>}
        </p>
      </Section>
      <Section title="Strains">
        <Lineage items={branches} id={d.id} kind="disease" now={w.tick} sizeOf="active cases" alone="No other strains of it are known." />
      </Section>
    </>
  )
}

// ───────── one place on the planet
export function CellPanel({ id }: { id: number }) {
  return <Lookup find={(w) => (id >= 0 && id < w.planet.grid.count ? { cell: id } : undefined)} missing="This place is not on the planet that is open.">{(x, w, rev) => <CellBody key={id} x={x.cell} w={w} rev={rev} />}</Lookup>
}
const riverWord = (q: number): string => (q >= 100 ? 'A great river' : q >= 25 ? 'A river' : q >= 5 ? 'A small river' : q > 0.5 ? 'A stream' : '')
/** How a river ran over the last year, when that was clearly not normal. */
const flowWord = (share: number): string => (share < 0.03 ? '; its bed is dry now' : share < 0.85 || share > 1.15 ? `; over the last year it carried ${formatPercent(share)} of its normal water` : '')
/** Living civilizations and independent settlements whose own map passes a test. */
const peoplesWho = (w: World, test: (m: KnowledgeMap) => boolean): { civ: boolean; id: number }[] => {
  const has = (mapId: number): boolean => { const m = w.maps.get(mapId); return !!m && test(m) }
  return [...w.civs.filter((c) => c.endedTick < 0 && has(c.mapId)).map((c) => ({ civ: true, id: c.id })), ...w.settlements.filter((s) => s.endedTick < 0 && s.civId === 0 && has(s.mapId)).map((s) => ({ civ: false, id: s.id }))]
}
/** The first six by name, the rest as a number. */
const Peoples = ({ w, list }: { w: World; list: { civ: boolean; id: number }[] }) => (
  <Series items={[...list.slice(0, 6).map((x) => (x.civ ? <CivLink key={`c${x.id}`} w={w} id={x.id} /> : <SettlementLink key={`s${x.id}`} w={w} id={x.id} />)), ...(list.length > 6 ? [`${list.length - 6} more`] : [])]} />
)
function CellBody({ w, rev, x: cell }: Body<number>) {
  const p = w.planet, season = w.tick % 4, dry = p.water[cell] === WATER_NONE
  const here = w.settlements.get(p.settlementAt[cell]!)
  const near = useMemo(() => (here ? null : nearestSettlement(w, cell)), [w, rev, cell, here])
  const region = p.regions[p.region[cell]!]
  const wildlife = useMemo(() => (region ? w.species.filter((s) => s.extinctTick < 0 && (s.pop[region.index] ?? 0) >= 1).map((s) => ({ s, n: Math.round(s.pop[region.index]!) })).sort((a, b) => b.n - a.n) : []), [w, rev, region])
  const knownTo = useMemo(() => peoplesWho(w, (m) => bitHas(m.cells, cell)), [w, rev, cell])
  const climate = useMemo(() => SEASONS.map((name, i) => ({ name, temp: seasonalTemperature(w, cell, i), rain: seasonalRain(w, cell, i) })), [w, rev, cell])
  const events = useEvents(w, rev)
  const past = useMemo(() => events.filter((e) => e.cell === cell && e.importance > 0).reverse(), [events, cell])
  const deposits = useMemo(() => p.deposits.filter((d) => d.cell === cell && d.discovered).map((d) => ({ d, by: peoplesWho(w, (m) => m.ores?.includes(d.id) ?? false) })), [w, rev, cell])
  const hazards = w.hazards.filter((h) => h.cell === cell || h.cells.includes(cell))
  const features = p.features.filter((f) => f.cell === cell && f.name)
  const volcano = p.volcanoes.find((v) => v.cell === cell)
  const temp = p.temp[cell]! / 100, normal = climate[season]!, rain = p.rain[cell]!, biome = lower(BIOMES[p.biome[cell]!] ?? 'land')
  const downstream = p.downstream[cell]!, hot = Math.max(...climate.map((c) => c.temp)), cold = Math.min(...climate.map((c) => c.temp))
  const gap = temp - normal.temp, wet = normal.rain > 5 ? rain / normal.rain : 1
  let hills = 0
  eachNeighbor(p.grid, cell, (n) => { hills = Math.max(hills, Math.abs(p.elevation[n]! - p.elevation[cell]!)) })
  const shape = !dry ? '' : hills > 900 ? 'steep mountains' : hills > 350 ? 'hills' : hills > 120 ? 'rolling land' : 'flat land'
  const owner = p.owner[cell]!
  return (
    <>
      <Head title={here?.name ?? features[0]?.name ?? volcano?.name ?? placeName(w, cell)}>
        {humanize(biome)} at {coords(w, cell)}, {depthOrHeight(w, cell)}. {here && <><EntityLink to={{ kind: 'settlement', id: here.id }}>{here.name}</EntityLink>, a {here.kind} of {plural(here.population, 'person', 'people')}, {here.mobile ? 'is camped' : 'stands'} here.</>}
      </Head>
      {hazards.length > 0 && <Section title="Happening now"><More items={hazards} first={4} noun="hazards" className="wv-paras" render={(h) => (
        <><strong>{h.name || humanize(h.kind)}</strong> since {inDate(h.startTick)}, {h.severity > 0.7 ? 'severe' : h.severity > 0.35 ? 'moderate' : 'mild'}, over {plural(h.cells.length, 'map cell')}.{h.eventId > 0 && <> <EntityLink to={{ kind: 'event', id: h.eventId }}>See the event</EntityLink></>}</>
      )} /></Section>}
      <Section title="Land">
        <Rows rows={[
          ['Shape', shape ? `${humanize(shape)}${isCoastal(p, cell) ? ', on the coast' : ''}` : p.water[cell] === WATER_LAKE ? 'Lake' : 'Open water'],
          ['Rock', humanize(ROCKS[p.rock[cell]!] ?? 'unknown')],
          ['Fresh water', !dry ? null : riverWord(p.river[cell]!) ? <>{riverWord(p.river[cell]!)}{downstream >= 0 && <>, flowing to <EntityLink to={{ kind: 'cell', id: downstream }}>the next cell downstream</EntityLink></>}{flowWord(riverShare(w, cell))}</> : hasFreshWater(p, cell) ? 'A lake close by' : 'No river or lake'],
          ['Ground', p.stress[cell]! > 170 ? 'Under heavy strain; earthquakes are likely' : p.stress[cell]! > 90 ? 'Shakes from time to time' : 'Stable'],
          ['Volcano', volcano ? `${volcano.name || 'Unnamed'}, ${volcano.lastEruptionTick >= 0 ? `last erupted in ${inYear(volcano.lastEruptionTick)}` : 'no eruption on record'}` : null],
        ]} />
      </Section>
      <Section title="Climate">
        <p className="wv-prose">
          This {normal.name} is {degrees(temp)} with {rain.toLocaleString('en')} mm of rain. {Math.abs(gap) < 0.5 ? 'The temperature is normal' : `That is ${Math.abs(gap).toFixed(1)} °C ${gap > 0 ? 'warmer' : 'colder'} than normal`}{normal.rain > 5 && `, and it is ${wet < 0.6 ? 'much drier than usual' : wet < 0.85 ? 'drier than usual' : wet > 1.4 ? 'much wetter than usual' : wet > 1.15 ? 'wetter than usual' : 'about as wet as usual'}`}.
        </p>
        <RangeBar lo={cold} hi={hot} min={-45} max={50} mark={temp} unit="°C" label={`Normal seasons run from ${degrees(cold)} to ${degrees(hot)}; now ${degrees(temp)}`} />
        <table className="wv-seasons">
          <caption>Normal seasons here</caption>
          <thead><tr><td />{climate.map((c, i) => <th key={c.name} scope="col" data-now={i === season || undefined}>{humanize(c.name)}</th>)}</tr></thead>
          <tbody>
            <tr><th scope="row">Mean, °C</th>{climate.map((c, i) => <td key={i} data-now={i === season || undefined}>{c.temp.toFixed(0).replace('-0', '0').replace('-', '−')}</td>)}</tr>
            <tr><th scope="row">Rain, mm</th>{climate.map((c, i) => <td key={i} data-now={i === season || undefined}>{Math.round(c.rain)}</td>)}</tr>
          </tbody>
        </table>
      </Section>
      {dry && <Section title="Soil and plants">
        <Meter label="Soil fertility" value={p.soil[cell]!} />
        <Meter label="Soil moisture" value={p.moisture[cell]!} />
        <Meter label="Plant cover" value={p.vegetation[cell]!} />
        <Meter label="Forest" value={p.forest[cell]!} />
        <Meter label="Farmed" value={p.farmed[cell]!} />
        {p.snow[cell]! > 0 && <Meter label="Snow" value={p.snow[cell]! / 255} />}
        {p.pollution[cell]! > 0.005 && <Meter label="Pollution" value={p.pollution[cell]!} color="var(--bad)" />}
        <Note>Percent of the best possible, or of the land area.</Note>
      </Section>}
      <Section title="Deposits">
        {deposits.length === 0 ? <Empty>Nobody has found anything worth digging for here.</Empty>
          : deposits.map(({ d }) => <Meter key={d.id} label={humanize(d.kind)} value={d.remaining / Math.max(1, d.initial)} text={d.remaining <= 0 ? 'gone' : formatPercent(d.remaining / Math.max(1, d.initial))} />)}
        {deposits.length > 0 && <Note>Share of each deposit still in the ground.</Note>}
        {deposits.map(({ d, by }) => <p key={d.id} className="wv-prose">{humanize(d.kind)}: {by.length === 0 ? 'no living people remember that it is here.' : <>known to <Peoples w={w} list={by} />.</>}</p>)}
      </Section>
      <Section title="People">
        <Rows rows={[
          ['Belongs to', owner ? <CivLink w={w} id={owner} /> : 'No polity claims it'],
          ['Nearest settlement', near ? <><SettlementLink w={w} id={near.s.id} />, {Math.round(near.km).toLocaleString('en')} km away</> : here ? null : 'Nobody lives on the planet'],
        ]} />
        <p className="wv-prose">
          {knownTo.length === 0 ? 'No living people have this place on their maps.' : <>Known to <Peoples w={w} list={knownTo} />.</>}
        </p>
      </Section>
      <Section title="Wildlife of the region">
        {!region || wildlife.length === 0 ? <Empty>No wild animals are counted in this region.</Empty> : (
          <>
            <More items={wildlife} first={6} noun="species" className="wv-wild" render={({ s, n }) => (
              <><Creature species={s} width={46} height={32} /><EntityLink to={{ kind: 'species', id: s.id }}>{s.name}</EntityLink><span>{headcount(n)}</span></>
            )} />
            <Note>Counted over the whole region of {plural(region.cells.length, 'map cell')}, where the habitat is {habitatWord(region.habitat)}.</Note>
          </>
        )}
      </Section>
      {past.length > 0 && <Section title="What happened here"><More items={past} first={5} noun="events" className="wv-dated" render={(e) => <><span>{inYear(e.tick)}</span><EntityLink to={{ kind: 'event', id: e.id }}>{e.title}</EntityLink></>} /></Section>}
      {region && <Section title="The region">
        <p className="wv-prose">This place is part of {region.marine ? 'a stretch of' : 'the'} {lower(region.biome)} of {plural(region.cells.length, 'map cell')}.</p>
        <Button style={{ marginTop: 'var(--s3)' }} onClick={() => openHistory({ kind: 'region', id: region.index })}>Read the history of this region</Button>
      </Section>}
      {features.length > 0 && <Section title="Named features"><More items={features} noun="features" className="wv-pairs" render={(f) => {
        const namer = w.cultures.get(f.namedByCulture)
        return <><strong>{f.name}</strong><span>{f.kind}{namer && <>, named by the <EntityLink to={{ kind: 'culture', id: namer.id }}>{namer.name}</EntityLink></>}</span></>
      }} /></Section>}
    </>
  )
}
