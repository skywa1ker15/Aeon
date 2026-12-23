import { useMemo } from 'react'
import type { World } from '../../../sim/types.ts'
import { loadLive, returnToLive } from '../../state/data.ts'
import { getState, useStore } from '../../state/store.ts'
import type { AppState } from '../../state/store.ts'
import { Button, Empty, EntityLink, Note, Rows, formatDate, formatYear, humanize } from '../../ui/kit.tsx'
import { sharedTarget } from './desk.ts'
import { copyText, formatWhen, worldLink } from './files.ts'
import { sizeName } from './recipe.ts'
import { TaskLine, useTask } from './task.tsx'

export const peopleIn = (w: World): number => { let n = 0; for (const s of w.settlements) if (s.endedTick < 0) n += s.population; return n }
const showing = (s: AppState): string =>
  s.mode === 'live' ? 'The shared world, newest published state' : s.mode === 'replay' ? `A past state of the shared world${s.replayOf?.label ? `, "${s.replayOf.label}"` : ''}` : sharedTarget(s) ? 'A private copy, only in this browser' : 'A private world, only in this browser'

/** What is open now: where it came from, how it began, and how to come back to it. */
export function ThisWorld({ world, rev, onGrow }: { world: World; rev: number; /** Opens the creation form with this world's beginnings. */ onGrow: () => void }) {
  const what = useStore(showing)
  const mode = useStore((s) => s.mode)
  const manifest = useStore((s) => s.manifest)
  const target = useStore(sharedTarget)
  const past = useStore((s) => (s.mode === 'replay' ? s.replayOf?.tick : undefined))
  const task = useTask()
  const people = useMemo(() => peopleIn(world), [world, rev])
  const copy = (text: string, name: string): void => void copyText(text).then((ok) => task.say(ok ? `Copied the ${name}.` : `The browser refused to copy. The ${name} is ${text}`))
  const { scenario } = world
  const params = Object.entries(scenario.parameters)
  return (
    <div className="gw-this">
      <article>
        <h3 className="gw-name">{world.meta.name}</h3>
        <p className="gw-about">{scenario.title}</p>
        {scenario.summary ? <p className="gw-story">{scenario.summary}</p> : <Empty>This world has no written account of its beginning.</Empty>}
        {scenario.groups.length > 0 && (
          <>
            <h3 className="gw-title">The first groups</h3>
            <table className="gw-table">
              <thead><tr><th>Place</th><th className="gw-num">People at the start</th><th>Note</th></tr></thead>
              <tbody>{scenario.groups.map((g) => (
                <tr key={g.settlementId}>
                  <td data-label="Place"><EntityLink to={{ kind: 'settlement', id: g.settlementId }}>{world.settlements.get(g.settlementId)?.name ?? `Settlement ${g.settlementId}`}</EntityLink></td>
                  <td data-label="People at the start" className="gw-num">{g.population.toLocaleString('en')}</td>
                  <td data-label="Note">{g.note}</td>
                </tr>
              ))}</tbody>
            </table>
          </>
        )}
        {params.length > 0 && <details className="gw-more"><summary>Numbers rolled at the start</summary><Rows rows={params.map(([k, v]) => [humanize(k), typeof v === 'number' ? v.toLocaleString('en', { maximumFractionDigits: 3 }) : v])} /></details>}
      </article>
      <aside aria-label="Facts">
        <Rows rows={[
          ['Showing', what],
          ['Date', formatDate(world.tick)],
          ['Living people', people.toLocaleString('en')],
          ['Seed', <span className="gw-seed" key="seed">{world.meta.seed}</span>],
          ['Planet', `${sizeName(world.config.gridLevel)}, ${world.planet.grid.count.toLocaleString('en')} cells, radius ${Math.round(world.planet.radiusKm).toLocaleString('en')} km`],
          ['Engine', `${world.meta.engineVersion}, save format ${world.meta.schemaVersion}`],
          ['Copied from', world.meta.parentWorldId],
          ['Last update', target && manifest ? formatWhen(manifest.lastSuccessAt) : null],
          ['Next update', target && manifest ? `expected ${formatWhen(manifest.nextRunExpectedAt)}` : null],
          ['Pace', target && manifest ? `${manifest.yearsPerCycle} simulated years for every 3 real hours` : null],
        ]} />
        <div className="gw-inline">
          <Button onClick={() => copy(world.meta.seed, 'seed')}>Copy seed</Button>
          <Button onClick={onGrow}>Grow it again</Button>
          {target && <Button onClick={() => copy(worldLink(target, past), 'link')}>Copy link</Button>}
          {mode !== 'live' && <Button onClick={() => void task.run('Opening the shared world', async () => { if (!(await returnToLive())) return ''; const s = getState(); if (s.mode !== 'live' || !s.world) throw new Error('No shared world is published here, so there is nothing to return to.'); return `Showing ${s.world.meta.name}, ${formatYear(s.world.tick).toLowerCase()}.` })}>Return to the shared world</Button>}
        </div>
        <TaskLine task={task} />
        <Note>{target ? `The link opens ${past === undefined ? 'the shared world at its newest state' : 'this snapshot'}. ` : ''}The seed grows the same planet and the same first people only with the same planet size and starting options. Grow it again fills them all in for a private world.</Note>
      </aside>
    </div>
  )
}

/** Every world on this site. */
export function PublishedWorlds() {
  const index = useStore((s) => s.index)
  const open = useStore((s) => (s.mode === 'live' ? s.world?.meta.id ?? '' : ''))
  const task = useTask()
  return (
    <section className="gw-block">
      <h3 className="gw-title">Published worlds</h3>
      {!index || index.worlds.length === 0 ? <Empty>No world is published on this site yet.</Empty> : (
        <table className="gw-table">
          <thead><tr><th>World</th><th>Seed</th><th className="gw-num">Year</th><th className="gw-num">People</th><th>Updated</th><th>State</th><th><span className="gw-hidden">Open</span></th></tr></thead>
          <tbody>{index.worlds.map((w) => (
            <tr key={w.id}>
              <td data-label="World"><strong>{w.name}</strong></td>
              <td data-label="Seed"><span className="gw-seed">{w.seed}</span></td>
              <td data-label="Year" className="gw-num">{Math.floor(w.tick / 4).toLocaleString('en')}</td>
              <td data-label="People" className="gw-num">{w.population.toLocaleString('en')}</td>
              <td data-label="Updated">{formatWhen(w.updatedAt)}</td>
              <td data-label="State">{w.archived ? 'Archived' : w.id === index.active ? 'Advancing' : 'Resting'}</td>
              <td className="gw-act">{w.id === open ? <span className="k-note">Open now</span> : <Button disabled={!!task.busy} onClick={() => void task.run(`Opening ${w.name}`, async () => { if (!(await loadLive(w.id))) return ''; if (getState().world?.meta.id !== w.id) throw new Error(`${w.name} did not open.`); return `${w.name} is open.` })} aria-label={`Open ${w.name}`}>Open</Button>}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
      <TaskLine task={task} />
    </section>
  )
}
