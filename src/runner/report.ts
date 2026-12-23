/** Text for people: the console, `status`, and the GitHub job summary. */
import fs from 'node:fs'
import { TICKS_PER_YEAR } from '../sim/constants.ts'
import type { RunRecord, WorldManifest } from '../sim/persist/layout.ts'
import type { Outcome, Status } from './operations.ts'
import { count, speed, yearOf } from './session.ts'

const size = (bytes: number): string => (bytes < 1048576 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1048576).toFixed(1)} MB`)
const LABEL: Record<RunRecord['status'], string> = { ok: 'Completed', partial: 'Completed in part', recovered: 'Recovered from damaged files', failed: 'Failed' }

function rows(run: RunRecord, m: WorldManifest | null): [string, string][] {
  const years = (run.toTick - run.fromTick) / TICKS_PER_YEAR
  return [
    ['Result', LABEL[run.status]],
    ...(m ? [['World', `${m.name} (${m.worldId}), seed ${m.seed}`], ['People', count(m.population)]] as [string, string][] : []),
    ['Years', years === 0 ? `${count(yearOf(run.toTick))}, no time passed` : `${count(yearOf(run.fromTick))} to ${count(yearOf(run.toTick))}`],
    ['Recorded', `${count(run.events)} events, ${count(run.births)} births, ${count(run.deaths)} deaths${run.commands ? `, ${run.commands} commands` : ''}`],
    ['Computing', `${run.simSeconds.toFixed(1)} s${run.simSeconds > 0 && years > 0 ? `, ${speed(run.toTick - run.fromTick, run.simSeconds)}` : ''}, ${count(run.peakMemoryMb)} MB of memory`],
    ...(m ? [['Storage', `${size(m.storage.bytes)} of ${size(m.storage.budgetBytes)} (${m.storage.level}), ${m.snapshots.length} snapshots`], ['Next run expected', m.nextRunExpectedAt]] as [string, string][] : []),
  ]
}

export function runText({ run, manifest }: Outcome): string {
  const lines = rows(run, manifest).map(([k, v]) => `${k.padEnd(18)} ${v}`)
  for (const p of [...run.problems, ...(manifest?.storage.notes ?? [])]) lines.push(`  - ${p}`)
  return lines.join('\n')
}

/** Appends a table to the job summary of a GitHub Actions run; does nothing elsewhere. */
export function writeSummary(title: string, run: RunRecord, manifest: WorldManifest | null, file = process.env['GITHUB_STEP_SUMMARY']): void {
  if (!file) return
  const cell = (text: string): string => text.replaceAll('|', '\\|').replaceAll('\n', ' ')
  const notes = [...(run.error ? [run.error] : []), ...run.problems, ...(manifest?.storage.notes ?? [])]
  const slowest = Object.entries(run.timings ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 5)
  fs.appendFileSync(file, [
    `### ${title}`, '', '| | |', '|---|---|', ...rows(run, manifest).map(([k, v]) => `| ${k} | ${cell(v)} |`),
    ...(slowest.length ? [`| Slowest systems | ${slowest.map(([k, v]) => `${k} ${v.toFixed(1)} s`).join(', ')} |`] : []), '', ...notes.map((n) => `- ${cell(n)}`), '', '',
  ].join('\n'))
}

export function writeFailure(title: string, message: string, file = process.env['GITHUB_STEP_SUMMARY']): void {
  if (file) fs.appendFileSync(file, `### ${title}\n\nThe saved world is unchanged.\n\n    ${message.replaceAll('\n', '\n    ')}\n\n`)
}

export function statusText(s: Status, now = new Date()): string {
  if (s.index.worlds.length === 0) return 'There is no world yet. Create one with "init".'
  return s.index.worlds.map((x) => {
    const m = s.manifests.find((y) => y.worldId === x.id)
    const head = `${x.name} (${x.id})${x.id === s.index.active ? ', active' : x.archived ? ', archived' : ''}`
    if (!m) return `${head}\n  The manifest is missing or unreadable; the next run rebuilds it`
    const run = s.lastRuns[x.id]
    const late = x.id === s.index.active ? now.getTime() - Date.parse(m.nextRunExpectedAt) : 0
    return [
      head, `  Year ${count(yearOf(m.tick))}, ${count(m.population)} people, seed ${m.seed}`,
      `  Saved ${m.lastSuccessAt} (run ${m.sequence})${late > 3600_000 ? `, the next run is ${(late / 3600_000).toFixed(1)} hours late` : ''}`,
      `  ${size(m.storage.bytes)} of ${size(m.storage.budgetBytes)} used (${m.storage.level}), ${m.snapshots.length} snapshots, ${m.events.blocks.length} event blocks, ${m.people.blocks.length} people blocks`,
      ...m.storage.notes.map((n) => `  ${n}`), ...(run ? [`  Last run: ${LABEL[run.status].toLowerCase()}${run.error ? `, ${run.error}` : ''}`] : []),
    ].join('\n')
  }).join('\n\n')
}
