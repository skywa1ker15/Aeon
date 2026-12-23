import { GOODS, N_GOODS } from '../../../sim/constants.ts'
import type { World } from '../../../sim/types.ts'
import type { RunRecord } from '../../../sim/persist/layout.ts'
import { useStore } from '../../state/store.ts'
import { Bars, cx, Empty, formatNumber, humanize, Meter, Rows } from '../../ui/kit.tsx'
import { Block, Table } from './frame.tsx'
import { capital, count, share, useFigure, useLens, whole, yearOf } from './lens.tsx'

const bytes = (n: number): string => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} kB` : `${n} bytes`)
const moment = (iso: string): string => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? 'Unknown' : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) }
const TRIGGER: Record<RunRecord['trigger'], string> = { schedule: 'Schedule', manual: 'By hand', command: 'Owner command', init: 'New world', restore: 'Restore' }
const STATUS: Record<RunRecord['status'], string> = { ok: 'Completed', failed: 'Failed', partial: 'Stopped early', recovered: 'Recovered' }

interface Check { what: string; counted: number; expected: number }
/** Independent counts of the same thing. They must agree whatever happened in the simulation. */
function checks(w: World, alive: number, byCiv: number): Check[] {
  const { ledger: l, settlements } = w
  let inPlaces = 0
  for (const s of settlements) if (s.endedTick < 0) inPlaces += s.population
  return [
    { what: 'People alive and the ledger', counted: alive, expected: l.founders + l.births + l.created - l.deaths - l.removed },
    { what: 'Residents of all settlements and people alive', counted: inPlaces, expected: alive },
    { what: 'People by civilization, plus those in none, and people alive', counted: byCiv, expected: alive },
    { what: 'Deaths by cause and all deaths', counted: l.deathsByCause.reduce((a, b) => a + b, 0), expected: l.deaths },
  ]
}

interface GoodBook { good: number; start: number; made: number; used: number; lost: number; held: number; off: number }
/** Everything held at the start and made since, minus use and loss, must be in store or on the road. Empty until the books open. */
function goodsLedger(w: World): GoodBook[] {
  const e = w.economy
  if (!e.opening) return []
  const held = new Float64Array(N_GOODS)
  for (const s of w.settlements) for (let g = 0; g < N_GOODS; g++) held[g]! += s.stock[g]!
  for (const c of w.caravans) held[c.good]! += c.amount
  return Array.from(held, (now, good) => {
    const [start, made, used, lost] = [e.opening![good]!, e.extracted[good]!, e.consumed[good]!, e.spoiled[good]!]
    const gap = Math.abs(start + made - used - lost - now)
    // Stocks are 32-bit numbers, so a millionth of the turnover is rounding, not a missing good.
    return { good, start, made, used, lost, held: now, off: gap > 1e-5 * (1 + start + made) ? gap : 0 }
  }).filter((b) => b.start + b.made + b.held > 0).sort((a, b) => b.off - a.off || b.made - a.made)
}

export function Simulation() {
  const { w, peopleOf, alive } = useLens()
  const manifest = useStore((s) => s.manifest), runs = useStore((s) => s.runs), mode = useStore((s) => s.mode)
  const l = w.ledger
  const results = useFigure((x) => checks(x.w, x.alive, [...x.peopleOf.entries()].reduce((n, [id, k]) => n + (id === 0 || x.w.civs.get(id) ? k : 0), 0)))
  const books = useFigure((x) => goodsLedger(x.w))
  const wrong = results.filter((c) => c.counted !== c.expected).length + books.filter((b) => b.off > 0).length
  const recent = [...runs].reverse()
  const last = recent[0]
  const timings = Object.entries(last?.timings ?? {}).sort((a, b) => b[1] - a[1])
  const spent = timings.reduce((n, [, s]) => n + s, 0)
  const sums: [string, number, string][] = [['Founders', l.founders, ''], ['Births', l.births, '+'], ['Deaths', l.deaths, '−'], ...(l.created ? [['Added by the owner', l.created, '+'] as [string, number, string]] : []), ...(l.removed ? [['Removed by the owner', l.removed, '−'] as [string, number, string]] : [])]
  const none = mode === 'sandbox' ? 'This is a private copy in your browser, so it has no published record.' : 'No published record has been loaded for this world.'
  return (
    <>
      <h2>{wrong ? `${capital(count(wrong, 'check does', 'checks do'))} not agree. The figures in this view may be off.` : `Every person is accounted for: ${whole(l.founders + l.births + l.created)} have lived, ${whole(alive)} are alive.`}</h2>
      <p className="ms-lead">This section always describes the whole world, whatever is chosen above.</p>
      <div className="ms-grid">
        <Block title="Population ledger" span={5}>
          <table className="ms-sum">
            <caption className="ms-hidden">Founders plus births minus deaths gives the people alive</caption>
            <tbody>{sums.map(([label, n, sign]) => <tr key={label}><th scope="row">{label}</th><td>{sign}</td><td>{whole(n)}</td></tr>)}</tbody>
            <tfoot><tr><th scope="row">Alive now</th><td /><td>{whole(l.founders + l.births + l.created - l.deaths - l.removed)}</td></tr></tfoot>
          </table>
        </Block>
        <Block title="Checks" span={7} say="The same quantity counted in two ways.">
          <Table<Check> caption="Reconciliation checks" unit="checks" rows={results} keyOf={(c) => c.what} cols={[
            { head: 'Compared', cell: (c) => c.what }, { head: 'Counted', num: true, wide: true, cell: (c) => whole(c.counted) }, { head: 'Expected', num: true, wide: true, cell: (c) => whole(c.expected) },
            { head: 'Result', cell: (c) => <span className={cx(c.counted !== c.expected && 'ms-bad')}>{c.counted === c.expected ? 'Agree' : `Off by ${whole(Math.abs(c.counted - c.expected))}`}</span> },
          ]} />
        </Block>
        <Block title="Goods ledger" span={12} say={books.length ? 'What was there at the start and what was made, less what was used and lost, must equal what is in store and on the road.' : undefined}>
          {books.length ? <Table<GoodBook> caption="Goods since the beginning" unit="goods" page={6} rows={books} keyOf={(b) => b.good} cols={[
            { head: 'Good', cell: (b) => humanize(GOODS[b.good]!) }, { head: 'At the start', num: true, wide: true, cell: (b) => whole(b.start) }, { head: 'Made', num: true, cell: (b) => whole(b.made) }, { head: 'Used', num: true, cell: (b) => whole(b.used) },
            { head: 'Lost', num: true, wide: true, cell: (b) => whole(b.lost) }, { head: 'Held now', num: true, cell: (b) => whole(b.held) }, { head: 'Result', cell: (b) => <span className={cx(b.off > 0 && 'ms-bad')}>{b.off > 0 ? `Off by ${formatNumber(b.off)}` : 'Agree'}</span> },
          ]} /> : <Empty>No goods have been counted yet.</Empty>}
        </Block>
        <Block title="Runs" span={7} say={last ? `The latest run ${last.status === 'ok' ? 'completed' : `ended as ${STATUS[last.status].toLowerCase()}`} and covered ${count((last.toTick - last.fromTick) / 4, 'year', 'years')} in ${last.simSeconds.toFixed(0)} seconds.` : undefined}>
          {recent.length ? <Table<RunRecord> caption="Simulation runs, newest first" unit="runs" page={10} rows={recent} keyOf={(r) => r.id} cols={[
            { head: 'Finished', cell: (r) => moment(r.finishedAt) }, { head: 'Started by', wide: true, cell: (r) => TRIGGER[r.trigger] }, { head: 'Years', cell: (r) => `${yearOf(r.fromTick)} to ${yearOf(r.toTick)}` },
            { head: 'Events', num: true, wide: true, cell: (r) => whole(r.events) }, { head: 'Seconds', num: true, cell: (r) => r.simSeconds.toFixed(0) }, { head: 'Memory', num: true, wide: true, cell: (r) => `${whole(r.peakMemoryMb)} MB` },
            { head: 'Result', cell: (r) => <span className={cx(r.status === 'failed' && 'ms-bad')} title={r.error ?? (r.problems.join('. ') || undefined)}>{STATUS[r.status]}</span> },
          ]} /> : <Empty>{none}</Empty>}
          {last && (last.error || last.problems.length > 0) && <p className="ms-say">{last.error ?? last.problems.join('. ')}</p>}
        </Block>
        <Block title="Where the time goes" span={5} say={timings.length ? 'Seconds per system in the latest run.' : undefined}>
          {timings.length ? <><Bars items={timings.slice(0, 8).map(([k, v]) => ({ key: k, label: capital(k), value: v }))} format={(v) => v.toFixed(1)} />{timings.length > 8 && <p className="ms-scope-note">{timings.length === 9 ? 'The one other system' : `The ${timings.length - 8} other systems`} took {share(timings.slice(8).reduce((n, [, s]) => n + s, 0), spent)} of the time.</p>}</> : <Empty>{last ? 'The latest run did not record times per system.' : none}</Empty>}
        </Block>
        <Block title="Storage" span={5}>
          {manifest ? <>
            <Meter label="Used" value={manifest.storage.bytes / Math.max(1, manifest.storage.budgetBytes)} text={share(manifest.storage.bytes, manifest.storage.budgetBytes)} color={manifest.storage.level === 'critical' ? 'var(--bad)' : undefined} />
            <p className="ms-say">{bytes(manifest.storage.bytes)} of {bytes(manifest.storage.budgetBytes)}.{manifest.storage.notes.length > 0 && ` ${manifest.storage.notes.join(' ')}`}</p>
            <Rows rows={[['World file', bytes(manifest.current.bytes)], ['Snapshots', manifest.snapshots.length ? `${manifest.snapshots.length}, together ${bytes(manifest.snapshots.reduce((n, s) => n + s.bytes, 0))}` : 'None'], ['Saved versions', whole(manifest.sequence)], ['Last saved', moment(manifest.lastSuccessAt)], ['Next run expected', moment(manifest.nextRunExpectedAt)]]} />
          </> : <Empty>{none}</Empty>}
        </Block>
        <Block title="This world" span={7}>
          <Rows rows={[
            ['Name', w.meta.name], ['Seed', w.meta.seed], ['Engine', `${w.meta.engineVersion}, format ${w.meta.schemaVersion}`], ['Copied from', w.meta.parentWorldId], ['Grid', `${whole(w.planet.grid.count)} cells, ${whole(w.planet.radiusKm)} km radius`],
            ['Population limit', `${whole(w.config.maxPopulation)}, ${share(alive, w.config.maxPopulation)} reached`], ['Events recorded', whole(w.history.nextEventId - 1)], ['Civilizations now', whole([...peopleOf.keys()].filter((k) => k > 0).length)],
            ['Owner interventions', w.interventions.length ? whole(w.interventions.length) : 'None'], ['Changed physical rules', w.rules.overrides.length ? w.rules.overrides.map((o) => `${o.rule} ${o.from} to ${o.to}`).join(', ') : 'None'],
          ]} />
        </Block>
      </div>
    </>
  )
}
