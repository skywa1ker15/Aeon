// Calibration probe: runs worlds headless and prints how they develop.
//   node scripts/probe.ts --seeds a,b,c --years 1000 --every 100 --level 6
import { createWorld } from '../src/sim/world.ts'
import { advance, type StepTimings } from '../src/sim/engine.ts'
import { validateWorld } from '../src/sim/persist/validate.ts'
import { DEATH_CAUSES, TECHS } from '../src/sim/constants.ts'
import type { World } from '../src/sim/types.ts'

const arg = (k: string, d: string): string => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1]! : d }
const years = +arg('years', '500'), every = +arg('every', '100'), level = +arg('level', '6')
const pad = (v: unknown, n: number): string => String(v).padStart(n)
const drain = (w: World, counts: Record<string, number>): void => {
  for (const e of w.history.pending) counts[e.type] = (counts[e.type] ?? 0) + 1
  w.history.pending.length = 0
  w.history.pendingDead.length = 0
}
for (const seed of arg('seeds', 'alpha').split(',')) {
  const t0 = performance.now()
  const w = createWorld({ id: seed, name: seed, seed, config: { gridLevel: level } })
  console.log(`\n=== ${seed}: ${w.scenario.title} | genesis ${(performance.now() - t0).toFixed(0)} ms | ${w.people.count} people, ${w.settlements.size} bands, ${w.species.size} species`)
  console.log('  year   pop  settl civs wars techs  farmed forest  food  birth/yr death/yr  ev/yr  ms/tick  problems')
  const timings: StepTimings = {}
  const events: Record<string, number> = {}
  let births = 0, deaths = 0, ev = w.history.nextEventId
  for (let y = 0; y < years; y += every) {
    const t = performance.now()
    let done = 0
    try { done = advance(w, every * 4, { timings, now: () => performance.now(), onTick: (x) => { if (x.tick % 40 === 0) drain(x, events) } }) } catch (e) { console.log(`  CRASH at year ${(w.tick / 4).toFixed(2)}:`, (e as Error).stack?.split('\n').slice(0, 6).join('\n    ')); break }
    drain(w, events)
    const alive = w.settlements.filter((s) => s.endedTick < 0)
    let farmed = 0, forest = 0, land = 0
    for (let c = 0; c < w.planet.grid.count; c++) if (!w.planet.water[c]) { land++; farmed += w.planet.farmed[c]!; forest += w.planet.forest[c]! }
    const food = alive.reduce((a, s) => a + s.foodSecurity * s.population, 0) / Math.max(1, w.people.count)
    const problems = validateWorld(w)
    const n = w.history.nextEventId
    console.log(`${pad(Math.floor(w.tick / 4), 6)} ${pad(w.people.count, 5)} ${pad(alive.length, 6)} ${pad(w.civs.filter((c) => c.endedTick < 0).length, 4)} ${pad(w.wars.filter((x) => x.endTick < 0).length, 4)} ${pad(w.tech.first.filter(Boolean).length, 5)} ${pad(farmed.toFixed(1), 7)} ${pad((forest / land).toFixed(3), 6)} ${pad(food.toFixed(2), 5)} ${pad(((w.ledger.births - births) / every).toFixed(1), 8)} ${pad(((w.ledger.deaths - deaths) / every).toFixed(1), 8)} ${pad(((n - ev - (w.ledger.births - births) - (w.ledger.deaths - deaths)) / every).toFixed(1), 6)} ${pad(((performance.now() - t) / done).toFixed(2), 8)}  ${problems.length ? `${problems.length}: ${problems.slice(0, 2).join(' | ')}` : 'none'}`)
    births = w.ledger.births; deaths = w.ledger.deaths; ev = n
    if (w.people.count === 0) { console.log('  extinct'); break }
  }
  const total = Object.values(timings).reduce((a, b) => a + b, 0)
  console.log('  time:', Object.entries(timings).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => `${k} ${((v / total) * 100).toFixed(0)}%`).join(', '))
  console.log('  deaths:', w.ledger.deathsByCause.map((n, i) => [DEATH_CAUSES[i], n] as const).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', '))
  console.log('  events:', Object.entries(events).filter(([k]) => k !== 'birth' && k !== 'death').sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', '))
  console.log('  first techs:', w.tech.first.map((f, i) => (f && f.tick > 0 ? `${TECHS[i]}@${Math.floor(f.tick / 4)}` : '')).filter(Boolean).slice(0, 60).join(' '))
}
