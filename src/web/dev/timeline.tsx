/**
 * Workbench for the timeline and the event feed with a made-up long history. Not part of the production build.
 *   src/web/dev/timeline.html?mode=live|replay|sandbox&years=2431&part=both|feed|timeline&gap=1
 * `window.tick(n)` advances the fixture by n seasons with new events, as the worker would.
 */
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/instrument-sans/index.css'
import '../ui/tokens.css'
import '../app.css'
import { actions, setState } from '../state/store.ts'
import type { Mode } from '../state/store.ts'
import { Timeline } from '../panels/Timeline.tsx'
import { EventFeed } from '../panels/EventFeed.tsx'
import { bareWorld } from '../../../tests/helpers.ts'
import { Rng } from '../../sim/core/rng.ts'
import type { Civ, HistoricalEvent, World } from '../../sim/types.ts'
import type { EventType } from '../../sim/constants.ts'
import type { WorldManifest } from '../../sim/persist/layout.ts'

const q = new URLSearchParams(location.search)
const years = Number(q.get('years') ?? 2431), end = years * 4 + 2
const rng = new Rng(77)
const places = ['Orun', 'Tevan', 'Sarrik', 'High Teva', 'Mouth of the Ner', 'Kolden', 'Ashfen']
const kinds: [EventType, (p: string) => string][] = [
  ['invention', (p) => `Farming begins at ${p}`], ['war_declared', (p) => `The Ner war reaches ${p}`], ['eruption', (p) => `Mount Harrow erupts above ${p}`], ['civ_founded', (p) => `${p} becomes a kingdom`],
  ['religion_founded', (p) => `The Quiet River faith begins in ${p}`], ['famine', (p) => `Three years of famine in ${p}`], ['epidemic', (p) => `Grey fever spreads from ${p}`], ['writing', (p) => `Clay tablets are written at ${p}`],
  ['civ_collapsed', (p) => `The crown of ${p} falls`], ['discovery', (p) => `Copper is worked at ${p}`], ['settlement_founded', (p) => `${p} is founded`], ['trade_route', (p) => `A road opens between Orun and ${p}`],
]
const names = ['Ana Orun', 'Tor Tevan', 'Eka Sarrik', 'Ran Kolden']
let id = 0
function happen(tick: number, importance: HistoricalEvent['importance'], w: World): HistoricalEvent {
  const [type, title] = importance === 0 ? ([rng.next() < 0.5 ? 'birth' : 'death', () => `${names[rng.int(0, 3)]} ${rng.next() < 0.5 ? 'was born' : 'died'}`] as const) : kinds[rng.int(0, kinds.length - 1)]!
  const s = w.settlements.all()[rng.int(0, 1)]!
  return { id: ++id, tick, type, importance, title: title(importance === 0 ? s.name : places[rng.int(0, 6)]!), description: '', cell: s.cell, people: [], settlements: [s.id], civs: [], cause: 'fixture', causes: [], consequences: [], data: {} }
}

const w = bareWorld({ level: 4, size: Number(q.get('size') ?? 900) })
w.meta.name = 'Aeon'
w.tick = end
const all: HistoricalEvent[] = []
let pop = 240, health = 1
for (let y = 0; y <= years; y++) {
  if (rng.next() < 0.004) health = 0.93
  health = Math.min(1, health + 0.006)
  pop = Math.max(60, Math.min(9000, pop * (1 + (y < 700 ? 0.0007 : 0.0018) * (1 - pop / 9400)) * (0.995 + rng.next() * 0.01) * (health < 0.99 ? health + 0.02 : 1)))
  if (y % 2 === 0) { w.stats.tick.push(y * 4); w.stats.population.push(Math.round(pop)); w.stats.settlements.push(Math.max(2, Math.round(pop / 90))); w.stats.civs.push(y < 420 ? 0 : 3 + Math.round(pop / 1500)) }
  for (let s = 0; s < 4; s++) {
    if (y > years - 60) for (let k = 0; k < 6; k++) all.push(happen(y * 4 + s, 0, w))
    if (rng.next() < 0.45) { const r = rng.next(); all.push(happen(y * 4 + s, r < 0.004 ? 5 : r < 0.035 ? 4 : r < 0.12 ? 3 : r < 0.4 ? 2 : 1, w)) }
  }
}
w.stats.step = 2
const fit = w.people.count / w.stats.population.at(-1)!
w.stats.population = w.stats.population.map((v) => Math.round(v * fit))
w.history.eras = ([['Age of the first fires', 0, 512], ['The river settlements', 512, 1130], ['The bronze kingdoms', 1130, 1540], ['The long hunger', 1540, 1622], ['Age of letters', 1622, years]] as const)
  .filter((e) => e[1] < years).map(([name, a, b]) => ({ name, fromTick: a * 4, toTick: Math.min(b, years) * 4, why: '' }))
w.history.landmarks = all.filter((e) => e.importance >= 4)
const colors = [0xb0684a, 0x5f8f8a, 0x9a8ec0, 0xc2a25a, 0x7d9b63, 0xa86f86, 0x6c8fb3, 0xcf8f6a]
for (let i = 0; i < Math.min(26, Math.floor((years - 400) / 70)); i++) {
  const from = 420 + rng.int(0, Math.max(1, years - 600)), life = rng.int(60, 900), over = from + life < years
  w.civs.create((n) => ({ id: n, name: ['Tarvi', 'Orunid', 'Kolden League', 'Sarrik', 'Neren', 'Ashfen', 'Upper Teva', 'Harrow'][i % 8]!, kind: 'kingdom', color: colors[i % 8]!, foundedTick: from * 4, endedTick: over ? (from + life) * 4 : -1 }) as unknown as Civ)
}
const known = q.has('gap') ? all.filter((e) => e.importance >= 3 || e.tick > end - 100) : all
const manifest = {
  schema: 1, worldId: w.meta.id, tick: end, nextRunExpectedAt: new Date(Date.now() + 5.4e6).toISOString(), events: { nextId: id + 1, blocks: [], oldestFullBlock: 0 },
  snapshots: Array.from({ length: Math.min(24, Math.floor(years / 60)) }, (_, i) => ({ file: `s${i}`, tick: Math.round((end * i) / 24), bytes: 1, sha256: '', kind: 'auto' as const, label: '', population: 0, civs: 0, savedAt: '' })),
} as unknown as WorldManifest
const mode = (q.get('mode') ?? 'live') as Mode
const show = (tick: number, m: Mode): void => { const copy = Object.assign(Object.create(Object.getPrototypeOf(w)) as World, w, { tick }); actions.setWorld(copy, m) }
setState({ manifest })
if (years > 0) actions.addEvents(known)
show(end, 'live')
Object.assign(window, {
  tick(n: number) {
    const fresh: HistoricalEvent[] = []
    for (let i = 0; i < n; i++) { w.tick++; if (w.tick % 8 === 0) { w.stats.tick.push(w.tick); w.stats.population.push(w.stats.population.at(-1)! + rng.int(-20, 26)); w.stats.settlements.push(60); w.stats.civs.push(6) } fresh.push(happen(w.tick, rng.next() < 0.02 ? 4 : 1, w)) }
    actions.addEvents(fresh)
    show(w.tick, 'sandbox')
  },
  show,
})

const part = q.get('part') ?? 'both'
createRoot(document.getElementById('root')!).render(
  <div style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', background: 'radial-gradient(circle at 60% 40%, #33505c 0, #1b2c35 26%, #0a0c0d 48%)' }}>
    <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
      {part !== 'timeline' && <div className="k-panel" style={{ width: 'min(420px, 100%)', boxSizing: 'border-box', margin: 16, padding: 20 }}><EventFeed /></div>}
    </div>
    {part !== 'feed' && <Timeline />}
  </div>,
)
void document.fonts.ready.then(() => setTimeout(() => {
  if (mode === 'replay') show(Math.round(end * 0.5), 'replay')
  if (mode === 'sandbox') { show(end, 'sandbox'); setState({ playback: { playing: true, speed: 25 } }) }
  setTimeout(() => { (window as unknown as Record<string, unknown>)['__READY__'] = true }, 400)
}, 200))
