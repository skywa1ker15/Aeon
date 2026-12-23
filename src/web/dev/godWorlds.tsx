/**
 * Workbench for GodView and WorldsView with a filled store. Sample data for judging the look only; not part of the production build.
 *   src/web/dev/godWorlds.html?view=god|worlds&mode=live|sandbox&desk=full&click=Label|Label   (clicks buttons and tabs by their text, in order; wait:3000 pauses)
 */
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/instrument-sans/index.css'
import '../ui/tokens.css'
import '../app.css'
import { bareWorld } from '../../../tests/helpers.ts'
import type { RunRecord, SnapshotInfo } from '../../sim/persist/layout.ts'
import { GodView } from '../panels/GodView.tsx'
import { WorldsView } from '../panels/WorldsView.tsx'
import { patchDesk } from '../panels/god/desk.ts'
import { LeaveQuestion } from '../shell/PrivateWorld.tsx'
import { actions, setState } from '../state/store.ts'

const q = new URLSearchParams(location.search)
const MB = 1048576
const day = (d: number, h: number): string => new Date(Date.UTC(2026, 11, d, h, 17)).toISOString()

const w = bareWorld({ level: 4, size: 80, seed: 'sample-seed' })
w.meta.name = 'Sample world'
w.scenario = {
  title: 'Two camps on a northern river',
  summary: 'Two groups of foragers live in mild forest north of a wide ocean. They speak unrelated languages and have not met. The nearer one has fresh water all year; the other depends on autumn rain.',
  groups: w.settlements.all().map((s) => ({ settlementId: s.id, cell: s.cell, population: 80, note: s.id === 1 ? 'Beside the river' : 'On higher ground' })), parameters: { groups: 2, people: 160, land_share: 0.57, mean_temperature: 14.2 },
}
w.interventions.push(
  { id: 1, tick: 120, command: { kind: 'heal_settlement', params: { settlement: 1 } }, by: 'owner', result: 'Healed 80 people in Orun; 12 infections ended.', ok: true, eventId: 41 },
  { id: 2, tick: 200, command: { kind: 'set_gravity', params: { value: 11.2 } }, by: 'owner', result: 'Gravity went from 9.81 to 11.2 m/s².', ok: true, eventId: 44 },
  { id: 3, tick: 260, command: { kind: 'create_people', params: { settlement: 2, count: 40 } }, by: 'owner', result: 'Tevan has no room for 40 more people.', ok: false, eventId: 0 },
)
w.rules.gravity = 11.2
w.rules.overrides.push({ rule: 'gravity', from: 9.81, to: 11.2, tick: 200, interventionId: 2 })
w.rules.overrides.push({ rule: 'rates.disease', from: 1, to: 1.5, tick: 320, interventionId: 4 })
w.config.rates.disease = 1.5

const snapshots: SnapshotInfo[] = [40, 120, 200, 280, 360, 400].map((tick, i) => ({ file: `s${tick}`, tick, bytes: (1.2 + i * 0.2) * MB, sha256: '', kind: i === 2 ? 'named' : i === 4 ? 'backup' : 'auto', label: i === 2 ? 'Before the change of gravity' : '', population: 90 + i * 14, civs: 0, savedAt: day(12 + i * 2, 9) }))
const run = (i: number, o: Partial<RunRecord> = {}): RunRecord => ({ id: `run-${i}`, trigger: 'schedule', startedAt: day(20, i * 3), finishedAt: day(20, i * 3), status: 'ok', fromTick: 200 + i * 40, toTick: 240 + i * 40, events: 31 + i, births: 12, deaths: 9, simSeconds: 4.2, peakMemoryMb: 212, bytesWritten: 1.6 * MB, commands: 0, problems: [], timings: { behaviour: 1.4, economy: 0.9, environment: 0.7, health: 0.3, lifecycle: 0.2 }, ...o })
setState({
  index: { schema: 1, active: 'test', worlds: [
    { id: 'test', name: 'Sample world', seed: 'sample-seed', tick: 400, population: 160, updatedAt: day(23, 14), archived: false },
    { id: 'old', name: 'First attempt', seed: 'k3m9xw2qpd', tick: 5210, population: 3412, updatedAt: day(2, 11), archived: true },
  ] },
  manifest: { schema: 1, worldId: 'test', name: 'Sample world', seed: 'sample-seed', engineVersion: '1.0.0', schemaVersion: 1, sequence: 42, tick: 400, population: 160, current: { file: 'c', bytes: 2.1 * MB, sha256: '' }, previous: { file: 'p', bytes: 2 * MB, sha256: '', tick: 380 }, snapshots, events: { nextId: 5210, blocks: [0, 1, 2], oldestFullBlock: 0 }, people: { blocks: [0] }, lastSuccessAt: day(23, 14), clockAt: day(23, 14), yearsPerCycle: 25, nextRunExpectedAt: day(23, 17), storage: { bytes: 88 * MB, budgetBytes: 700 * MB, level: 'ok', notes: [] } },
  runs: [run(1), run(2), run(3, { status: 'failed', toTick: 320, error: 'validateWorld: population ledger is off by 2 (160 rows, 158 expected)', events: 0, births: 0, deaths: 0 }), run(4, { status: 'recovered', problems: ['The saved state did not match its checksum. It was set aside and the previous one was used.'] }), run(5, { trigger: 'command', commands: 2 })],
})
const heal = { key: 901, command: { kind: 'heal_settlement', params: { settlement: 1 } } }
const kill = { key: 902, command: { kind: 'destroy_population', params: { settlement: 2, percent: 30 } } }
if (q.get('desk') === 'full') patchDesk('test', { list: [heal, kill], note: 'Testing how a loss changes the balance', trial: { busy: '', error: '', ranTo: -1, lines: [
  { ...heal, status: 'done', text: 'Healed 80 people in Orun; 12 infections ended.', eventId: 41 }, { ...kill, status: 'refused', text: 'Tevan has nobody left to lose.', eventId: 0 },
] } })
actions.setWorld(w, q.get('mode') === 'sandbox' ? 'sandbox' : 'live')
actions.select({ kind: 'settlement', id: 1 })
createRoot(document.getElementById('root')!).render(<>{q.get('view') === 'worlds' ? <WorldsView /> : <GodView />}<LeaveQuestion /></>)
document.body.style.overflow = 'auto'

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
await document.fonts.ready
await pause(500)
for (const label of q.get('click')?.split('|') ?? []) {
  if (label.startsWith('wait:')) { await pause(Number(label.slice(5))); continue }
  const el = [...document.querySelectorAll<HTMLElement>('button, summary, input, select')].find((b) => (b.textContent || b.getAttribute('placeholder') || b.getAttribute('aria-label') || '').trim().startsWith(label))
  if (!el) console.error(`nothing to click: ${label}`)
  el?.click()
  el?.focus()
  await pause(400)
}
;(window as unknown as Record<string, unknown>)['__READY__'] = true
