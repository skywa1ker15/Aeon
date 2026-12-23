import { useState } from 'react'
import { GOODS, N_GOODS } from '../../../sim/constants.ts'
import { VALUE } from '../../../sim/systems/economy/goods.ts'
import type { Settlement, World } from '../../../sim/types.ts'
import { Bars, cx, Empty, humanize } from '../../ui/kit.tsx'
import { Block, Facts, Table, Trend } from './frame.tsx'
import { capital, CivLink, count, list, PlaceLink, share, useFigure, useLens, whole, WORLD, yearOf } from './lens.tsx'
import type { Lens } from './lens.tsx'

const amount = (v: number): string => (v >= 10 ? whole(v) : v.toFixed(1))
const goodName = (i: number): string => humanize(GOODS[i] ?? 'unknown')
const ENERGY = GOODS.indexOf('energy')

interface GoodRow { good: number; /** Compared with the normal worth of this good: 1 = normal. */ price: number; made: number; used: number; stock: number; /** Seasons the store lasts at this season's use; null when nothing is used, and for energy, which nobody can store. */ lasts: number | null }
/** Every good that is stored, made or used in scope. The price is the average paid, weighted by residents. */
function goods({ places }: Lens): GoodRow[] {
  const people = places.reduce((n, s) => n + s.population, 0)
  return Array.from({ length: N_GOODS }, (_, good) => {
    let price = 0, made = 0, used = 0, stock = 0
    for (const s of places) { price += s.price[good]! * s.population; made += s.produced[good]!; used += s.consumed[good]!; stock += s.stock[good]! }
    return { good, price: people ? price / people : 0, made, used, stock, lasts: used > 0 && good !== ENERGY ? stock / used : null }
  }).filter((g) => g.made + g.used + g.stock > 0.005).sort((a, b) => (a.lasts ?? 1e9) - (b.lasts ?? 1e9) || b.used - a.used)
}

/** Gini coefficient and the share of the richest tenth, over the adults in scope. */
function wealth({ w, rows }: Lens): { adults: number; gini: number; topTenth: number } {
  const xs = rows.filter((r) => w.people.ageYears(r, w.tick) >= 14)
  const v = Float32Array.from(xs, (r) => Math.max(0, w.people.wealth[r]!)).sort()
  let sum = 0, weighted = 0, top = 0
  const cut = v.length - Math.max(1, Math.round(v.length / 10))
  v.forEach((x, i) => { sum += x; weighted += x * (i + 1); if (i >= cut) top += x })
  const n = v.length
  return { adults: n, gini: sum > 0 ? (2 * weighted) / (n * sum) - (n + 1) / n : 0, topTenth: sum > 0 ? top / sum : 0 }
}

/** Yearly output from the settlement's own books; before the first reckoning, this season's goods at world prices. Both in units of food. */
const outputOf = (w: World, s: Settlement): number => s.accounts?.output ?? s.produced.reduce((n, x, g) => n + x * VALUE[g]! * w.economy.prices[g]!, 0)
/** Price of one unit in units of food at its normal worth. */
const cost = (v: number): string => (v >= 100 ? whole(v) : v >= 10 ? v.toFixed(1) : v.toFixed(2))

function Goods() {
  const { places } = useLens()
  const rows = useFigure(goods)
  const [picked, setPicked] = useState(0)
  const [all, setAll] = useState(false)
  const g = rows.find((r) => r.good === picked) ?? rows[0]
  const short = rows.filter((r) => r.lasts !== null && r.lasts < 1)
  if (!g) return <Block title="Goods and prices" span={12}><Empty>No goods are stored or made yet.</Empty></Block>
  const priced = places.filter((s) => s.population > 0).sort((a, b) => b.price[g.good]! - a.price[g.good]!)
  const makers = places.filter((s) => s.produced[g.good]! > 0).sort((a, b) => b.produced[g.good]! - a.produced[g.good]!).slice(0, 5)
  const dear = priced[0], cheap = priced.at(-1), worth = (s: Settlement): number => s.price[g.good]! * VALUE[g.good]!
  return (
    <Block title="Goods and prices" span={12} say={short.length ? `${list(short.slice(0, 4).map((r, i) => (i ? goodName(r.good).toLowerCase() : goodName(r.good))))} ${short.length > 1 || GOODS[short[0]!.good]!.endsWith('s') ? 'are' : 'is'} scarcest: the stores hold less than one season of use.` : 'Every good in use is stored for at least one season.'}>
      <div className="ms-goods">
        <div className="ms-table">
          <table>
            <caption className="ms-hidden">Goods, scarcest first</caption>
            <thead><tr><th scope="col">Good</th><th scope="col" className="ms-num">Price</th><th scope="col" className="ms-num ms-wide">Of normal</th><th scope="col" className="ms-num ms-wide">Made</th><th scope="col" className="ms-num ms-wide">Used</th><th scope="col" className="ms-num">In store</th><th scope="col">Store lasts</th></tr></thead>
            <tbody>{(all ? rows : rows.slice(0, 12)).map((r) => (
              <tr key={r.good} className={cx(r === g && 'ms-on')}>
                <td><button type="button" className="k-link" aria-pressed={r === g} onClick={() => setPicked(r.good)}>{goodName(r.good)}</button></td>
                <td className="ms-num">{cost(r.price * VALUE[r.good]!)}</td><td className="ms-num ms-wide">{share(r.price, 1)}</td><td className="ms-num ms-wide">{amount(r.made)}</td><td className="ms-num ms-wide">{amount(r.used)}</td><td className="ms-num">{amount(r.stock)}</td>
                <td>{r.lasts === null ? <span className="ms-faint">{r.used > 0 ? 'Used as it is made' : 'Not used this season'}</span> : <span className="ms-lasts"><i><b style={{ width: `${Math.min(1, r.lasts / 8) * 100}%`, background: r.lasts < 1 ? 'var(--bad)' : undefined }} /></i>{r.lasts > 40 ? 'over 10 years' : `${r.lasts.toFixed(1)} seasons`}</span>}</td>
              </tr>
            ))}</tbody>
          </table>
          {rows.length > 12 && <button type="button" className="ms-more" onClick={() => setAll(!all)}>{all ? 'Show fewer goods' : `Show all ${rows.length} goods`}</button>}
          <p className="ms-scope-note">Made and used are this season. A price is what one unit costs, averaged over residents and counted in units of food at its normal worth. Above 100% of normal a good is scarcer than usual. The bar is full at two years of use.</p>
        </div>
        <div>
          <h4>{goodName(g.good)}</h4>
          {dear && cheap && <p className="ms-say">{dear.price[g.good]! - cheap.price[g.good]! > 0.005
            ? <>One unit is dearest in <PlaceLink id={dear.id} />, at {cost(worth(dear))}, and cheapest in <PlaceLink id={cheap.id} />, at {cost(worth(cheap))}.</>
            : <>One unit costs {cost(worth(dear))} everywhere.</>}</p>}
          {makers.length ? <><p className="ms-say">Made most in these places this season.</p><Bars items={makers.map((s) => ({ key: s.id, label: <PlaceLink id={s.id} />, value: s.produced[g.good]! }))} format={amount} /></> : <p className="ms-say">Nobody made any this season.</p>}
        </div>
      </div>
    </Block>
  )
}

export function Economy() {
  const { w, civ, scope, places, civs } = useLens()
  const { economy } = w
  const rich = useFigure(wealth)
  const makers = useFigure((l) => l.places.map((s) => ({ s, v: outputOf(l.w, s) })).filter((x) => x.v > 0).sort((a, b) => b.v - a.v))
  const routes = useFigure((l) => {
    const here = new Set(l.places.map((s) => s.id))
    return l.w.tradeRoutes.filter((r) => r.closedTick < 0 && (l.scope === WORLD || here.has(r.from) || here.has(r.to))).sort((a, b) => b.volume - a.volume || a.id - b.id)
  })
  const money = civs.filter((c) => c.currency && (scope === WORLD || c.id === scope))
  const output = civ ? civ.output : scope === WORLD ? economy.worldOutput : null
  const x = civ ? civ.series.tick : economy.series.tick
  return (
    <>
      <h2>{output ? `${civ ? civ.name : 'The world'} produced goods worth ${whole(output)} units of food last year${!civ && economy.tradeVolume > 0 ? `, and traded ${share(economy.tradeVolume, output)} of that value` : ''}.` : makers.length ? `${capital(count(makers.length, 'settlement makes', 'settlements make'))} goods worth ${whole(makers.reduce((n, x) => n + x.v, 0))} units of food${places.some((s) => s.accounts) ? ' a year' : ' this season'}.` : 'No output has been recorded yet.'}</h2>
      <p className="ms-lead">Values are counted in food. One unit feeds one adult for one season.</p>
      <div className="ms-grid">
        <Block title="Output and trade" span={7}>
          {scope === 0 ? <Empty>No yearly output is kept for people outside civilizations.</Empty> : civ
            ? <Trend x={x} lines={[{ label: 'Output', values: civ.series.output }]} label={`Yearly output of ${civ.name}`} height={180} />
            : <Trend x={x} lines={[{ label: 'Output', values: economy.series.output }, { label: 'Trade', values: economy.series.trade }]} label="Yearly output and trade" height={180} />}
        </Block>
        <Block title="Wealth and inequality" span={5} say={rich.gini > 0 ? `The richest tenth of adults own ${share(rich.topTenth, 1)} of everything people own.` : 'Nobody owns more than anybody else.'}>
          <Facts facts={[[rich.gini.toFixed(2), 'Gini index of all adults, 0 is equal'], [rich.adults.toLocaleString('en'), 'adults counted']]} />
          {scope === WORLD && <h4>Average inside one settlement</h4>}
          {scope === WORLD && <Trend x={economy.series.tick} lines={[{ label: 'Gini', values: economy.series.inequality }]} label="Average inequality inside settlements over time" format={(v) => v.toFixed(2)} height={100} />}
        </Block>
        <Goods />
        <Block title="Largest producers" span={5} say={makers.length ? (places.some((s) => s.accounts) ? 'Value of everything made in a year.' : 'Value of everything made this season, at world prices.') : undefined}>
          {makers.length ? <Bars items={makers.slice(0, 8).map(({ s, v }) => ({ key: s.id, label: <PlaceLink id={s.id} />, value: v }))} format={amount} /> : <Empty>{places.length ? 'Nothing was made this season.' : 'There are no settlements here.'}</Empty>}
        </Block>
        <Block title="Trade routes" span={7} say={routes.length ? `${capital(count(routes.length, 'route is', 'routes are'))} open${routes.some((r) => r.bySea) ? `, ${count(routes.filter((r) => r.bySea).length, 'of them', 'of them')} by sea` : ''}.` : undefined}>
          {routes.length ? <Table caption="Open trade routes, busiest first" unit="routes" page={8} rows={routes} keyOf={(r) => r.id} cols={[
            { head: 'Between', cell: (r) => <><PlaceLink id={r.from} /> and <PlaceLink id={r.to} />{r.blockedBy > 0 && <span className="ms-bad"> blocked by <CivLink id={r.blockedBy} /></span>}</> },
            { head: 'Goods', wide: true, cell: (r) => list(r.goods.slice(0, 3).map((i) => goodName(i).toLowerCase())) || 'None now' },
            { head: 'Open since', wide: true, num: true, cell: (r) => yearOf(r.openedTick) }, { head: 'Value a year', num: true, cell: (r) => amount(r.volume) },
          ]} /> : <Empty>No trade route is open.</Empty>}
        </Block>
        {scope === WORLD && civs.length > 0 && <Block title="Output by civilization" span={7} say="Value produced last year.">
          <Bars items={[...civs].sort((a, b) => b.output - a.output).slice(0, 10).map((c) => ({ key: c.id, label: <CivLink id={c.id} />, value: c.output }))} format={amount} />
        </Block>}
        <Block title="Currencies" span={scope === WORLD && civs.length > 0 ? 5 : 12} say={money.some((c) => c.currency!.level !== undefined) ? 'Price level: what goods that cost 100 when the coinage began cost now.' : undefined}>
          {money.length ? <Table caption="Currencies" unit="currencies" rows={money} keyOf={(c) => c.id} cols={[
            { head: 'Money', cell: (c) => capital(c.currency!.name) }, { head: 'Used by', cell: (c) => <CivLink id={c.id} /> },
            { head: 'Since', num: true, wide: true, cell: (c) => yearOf(c.currency!.sinceTick) }, { head: 'Inflation', num: true, cell: (c) => `${(c.currency!.inflation * 100).toFixed(1)}%` },
            { head: 'Price level', num: true, cell: (c) => (c.currency!.level === undefined ? 'Not recorded' : whole(100 * c.currency!.level)) },
          ]} /> : <Empty>No one uses money yet. Goods are bartered.</Empty>}
        </Block>
      </div>
    </>
  )
}
