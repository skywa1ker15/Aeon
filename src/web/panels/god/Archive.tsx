import { useMemo, useState } from 'react'
import type { RunRecord, SnapshotInfo } from '../../../sim/persist/layout.ts'
import { openSnapshot } from '../../state/data.ts'
import { getState, useStore } from '../../state/store.ts'
import { Bars, Button, Empty, Meter, Note, Rows, formatPercent, formatYear, humanize } from '../../ui/kit.tsx'
import { formatBytes, formatSeconds, formatWhen } from './files.ts'
import { TaskLine, useTask } from './task.tsx'

const KEPT: Record<SnapshotInfo['kind'], string> = { auto: 'Automatic, thinned out over time', named: 'Kept until the owner deletes it', backup: 'Safety backup' }
const PAGE = 40
/** Published past states, newest first. */
export function Snapshots() {
  const manifest = useStore((s) => s.manifest)
  const replaying = useStore((s) => (s.mode === 'replay' ? s.replayOf?.file ?? '' : ''))
  const task = useTask()
  const [shown, setShown] = useState(PAGE)
  const list = useMemo(() => [...(manifest?.snapshots ?? [])].sort((a, b) => b.tick - a.tick || b.savedAt.localeCompare(a.savedAt)), [manifest])
  if (list.length === 0) return <Empty>{manifest ? `${manifest.name} has no snapshots yet. The scheduled runs add them as time passes.` : 'No published world is loaded, so there are no snapshots to replay.'}</Empty>
  return (
    <section className="gw-block">
      <Note>Replaying shows {manifest!.name} exactly as it was saved. It changes nothing, and you can return to the newest state at any time.</Note>
      <table className="gw-table">
        <thead><tr><th>Snapshot</th><th className="gw-num">Year</th><th className="gw-num">People</th><th className="gw-num">Civilizations</th><th>Saved</th><th className="gw-num">Size</th><th><span className="gw-hidden">Replay</span></th></tr></thead>
        <tbody>{list.slice(0, shown).map((s) => (
          <tr key={s.file}>
            <td data-label="Snapshot"><strong>{s.label || formatYear(s.tick)}</strong><small>{KEPT[s.kind]}{s.rulesVersion !== undefined && `. Rules version ${s.rulesVersion}`}</small></td>
            <td data-label="Year" className="gw-num">{Math.floor(s.tick / 4).toLocaleString('en')}</td>
            <td data-label="People" className="gw-num">{s.population.toLocaleString('en')}</td>
            <td data-label="Civilizations" className="gw-num">{s.civs.toLocaleString('en')}</td>
            <td data-label="Saved">{formatWhen(s.savedAt)}</td>
            <td data-label="Size" className="gw-num">{formatBytes(s.bytes)}</td>
            <td className="gw-act">{s.file === replaying ? <span className="k-note">Showing now</span> : (
              <Button disabled={!!task.busy} aria-label={`Replay ${s.label || formatYear(s.tick)}`} onClick={() => void task.run(`Opening ${formatYear(s.tick).toLowerCase()}`, async () => { if (!(await openSnapshot(s))) return ''; if (getState().replayOf?.file !== s.file) throw new Error('The snapshot did not open.'); return `Showing ${formatYear(s.tick).toLowerCase()}.` })}>Replay</Button>
            )}</td>
          </tr>
        ))}</tbody>
      </table>
      {list.length > shown && <Button onClick={() => setShown(shown + PAGE)}>Show older ones</Button>}
      <TaskLine task={task} />
    </section>
  )
}

const TRIGGER: Record<RunRecord['trigger'], string> = { schedule: 'Scheduled', manual: 'Started by hand', command: 'Owner command', init: 'World created', restore: 'Snapshot restored' }
const STATUS: Record<RunRecord['status'], string> = { ok: 'Completed', failed: 'Failed', partial: 'Stopped early', recovered: 'Recovered from an older save' }
/** What the scheduled runner did, including everything that went wrong. */
export function Runs() {
  const runs = useStore((s) => s.runs)
  const [shown, setShown] = useState(PAGE)
  const list = useMemo(() => [...runs].reverse(), [runs])
  const bad = runs.filter((r) => r.status === 'failed').length
  const rescued = runs.filter((r) => r.status === 'recovered').length
  return (
    <section>
      <h3 className="gw-title">Run log</h3>
      {list.length === 0 ? <Empty>No runs are recorded for this world.</Empty> : (
        <>
          <Note>Last {list.length === 1 ? 'run' : `${list.length.toLocaleString('en')} runs`}: {bad} failed{rescued ? `, ${rescued} recovered from an older save` : ''}.</Note>
          <ol className="gw-runs">{list.slice(0, shown).map((r) => <Run key={r.id} run={r} />)}</ol>
          {list.length > shown && <Button onClick={() => setShown(shown + PAGE)}>Show older runs</Button>}
        </>
      )}
    </section>
  )
}
function Run({ run }: { run: RunRecord }) {
  const years = (run.toTick - run.fromTick) / 4
  const slow = Object.entries(run.timings ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 8)
  return (
    <li data-status={run.status}>
      <div className="gw-run-line">
        <strong>{STATUS[run.status]}</strong>
        <span>{TRIGGER[run.trigger]}, {formatWhen(run.startedAt)}</span>
        <span>{years > 0 ? `${years.toLocaleString('en')} years, to ${formatYear(run.toTick).toLowerCase()}` : `No time passed, ${formatYear(run.toTick).toLowerCase()}`}</span>
      </div>
      {run.error && <p className="gw-bad">{run.error}</p>}
      {run.problems.length > 0 && <ul className="gw-problems">{run.problems.map((p, i) => <li key={i}>{p}</li>)}</ul>}
      <details className="gw-more"><summary>Details</summary>
        <Rows rows={[
          ['Events', run.events.toLocaleString('en')], ['Births and deaths', `${run.births.toLocaleString('en')} and ${run.deaths.toLocaleString('en')}`], ['Owner commands', run.commands || null],
          ['Simulation time', formatSeconds(run.simSeconds)], ['Peak memory', `${Math.round(run.peakMemoryMb).toLocaleString('en')} MB`], ['Written', formatBytes(run.bytesWritten)], ['Finished', formatWhen(run.finishedAt)], ['Run', run.id],
        ]} />
        {slow.length > 0 && <><p className="k-note">Seconds in the slowest systems</p><Bars items={slow.map(([k, v]) => ({ key: k, label: humanize(k), value: v, color: 'var(--text-3)' }))} format={(v) => v.toFixed(1)} /></>}
      </details>
    </li>
  )
}

const LEVEL = { ok: 'There is room to spare.', watch: 'It is filling up, so fewer snapshots and routine events are kept.', critical: 'It is nearly full, so snapshots are taken less often and routine events are dropped sooner.' } as const
/** Space used by the published world. */
export function Storage() {
  const m = useStore((s) => s.manifest)
  if (!m) return <section><h3 className="gw-title">Published storage</h3><Empty>No published world is loaded, so there is nothing to measure.</Empty></section>
  const used = m.storage.bytes / Math.max(1, m.storage.budgetBytes)
  const snapshots = m.snapshots.reduce((n, s) => n + s.bytes, 0)
  return (
    <section>
      <h3 className="gw-title">Published storage</h3>
      <p className="gw-story">{formatBytes(m.storage.bytes)} of the {formatBytes(m.storage.budgetBytes)} set aside for data. {LEVEL[m.storage.level]}</p>
      <Meter label="Used" value={used} text={used > 0 && used < 0.01 ? '<1%' : formatPercent(used)} color={m.storage.level === 'critical' ? 'var(--bad)' : undefined} />
      <Rows rows={[
        ['Newest state', formatBytes(m.current.bytes)],
        ['Previous state', m.previous ? formatBytes(m.previous.bytes) : 'none yet'],
        ['Snapshots', `${m.snapshots.length} files, ${formatBytes(snapshots)}`],
        ['Event files', m.events.blocks.length.toLocaleString('en')],
        ['Files of the dead', m.people.blocks.length.toLocaleString('en')],
        ['Successful runs', m.sequence.toLocaleString('en')],
      ]} />
      {m.storage.notes.length > 0 && <ul className="gw-problems">{m.storage.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
    </section>
  )
}
