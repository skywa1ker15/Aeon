/**
 * Workbench for the measures view with a hand-made, richer state than bareWorld. Sample data only, never shipped.
 *   src/web/dev/measures.html?tab=Economy&scope=2     the view as a visitor sees it (add &bare for the untouched bareWorld)
 *   src/web/dev/measures.html?real=300&seed=x         a generated world after 300 simulated years, coarse grid
 *   src/web/dev/measures.html?stack=Genes,Nature      several sections under each other, without the header
 */
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/instrument-sans/index.css'
import '../ui/tokens.css'
import '../app.css'
import { DEATH_CAUSES, GOODS, GOVERNMENTS, HAZARD_KINDS, N_GOODS, N_TRAITS, SETTLEMENT_KINDS, TECHS } from '../../sim/constants.ts'
import type { Tech } from '../../sim/constants.ts'
import type { Guild, Settlement, World } from '../../sim/types.ts'
import { Rng } from '../../sim/core/rng.ts'
import { bitSet } from '../../sim/core/bitset.ts'
import { bareWorld } from '../../../tests/helpers.ts'
import { actions, setState } from '../state/store.ts'
import { MeasuresView } from '../panels/MeasuresView.tsx'
import { Economy } from '../panels/measures/Economy.tsx'
import { Genes } from '../panels/measures/Genes.tsx'
import { LensProvider, makeLens } from '../panels/measures/lens.tsx'
import { Nature } from '../panels/measures/Nature.tsx'
import { Politics } from '../panels/measures/Politics.tsx'
import { Population } from '../panels/measures/Population.tsx'
import { Simulation } from '../panels/measures/Simulation.tsx'
import { Technology } from '../panels/measures/Technology.tsx'

const q = new URLSearchParams(location.search)

function richWorld(): World {
  const w = bareWorld({ level: 5, size: 2100, techs: TECHS.slice(0, 20) as unknown as Tech[] })
  const rng = new Rng(7), p = w.people, now = 4 * 2411
  const names = ['Tarn', 'Oruvel', 'Kesh', 'Medua', 'Nare', 'Sollin', 'Bracca', 'Ithe', 'Vorun', 'Pell', 'Astrana', 'Quell', 'Dorrow', 'Lume', 'Hask', 'Ennis', 'Yarrow', 'Teld', 'Moru', 'Cassin', 'Fenna', 'Orsk', 'Rill', 'Umbar', 'Zelle', 'Corvane', 'Thessa', 'Wend']
  const base = w.settlements.must(1)
  for (const n of names) w.settlements.create((id) => ({ ...structuredClone(base), id, name: n, cell: base.cell + id * 3 }))
  const places = w.settlements.all()
  const weight = places.map((_, i) => 1 / (i + 1.5) ** 0.8)
  const total = weight.reduce((a, b) => a + b, 0)
  const pick = (): Settlement => { let x = rng.next() * total; for (let i = 0; i < places.length; i++) { x -= weight[i]!; if (x <= 0) return places[i]! } return places[0]! }
  for (const s of places) s.population = 0
  for (let r = 0; r < p.count; r++) {
    p.bornTick[r] = now - Math.floor(80 * (1 - Math.sqrt(1 - rng.next() * 0.98)) * 4)
    const s = pick()
    p.birthSettlement[r] = s.id
    p.settlement[r] = (rng.next() < 0.22 ? pick() : s).id
    w.settlements.must(p.settlement[r]!).population++
    p.wealth[r] = rng.next() ** 6 * 90
    if (rng.next() < 0.014) p.infection[r] = 1
    if (rng.next() < 0.01) p.fame[r] = rng.next() * 9
    for (let t = 0; t < N_TRAITS; t++) p.traits[r * N_TRAITS + t] = Math.max(0, Math.min(255, p.traits[r * N_TRAITS + t]! + Math.round(Math.sin(t * 5) * 14)))
  }
  w.tick = now
  const civNames = ['Tarvi', 'Oru League', 'Keshar', 'Medua', 'Narethi', 'Sollin', 'Braccan Host', 'Ithe', 'Vorun', 'Pell', 'Astra']
  const time = (n: number): number[] => Array.from({ length: n }, (_, i) => Math.round((now / (n - 1)) * i))
  const rise = (n: number, top: number, bump = 0.12): number[] => Array.from({ length: n }, (_, i) => Math.max(0, top * (i / (n - 1)) ** 1.7 * (1 + Math.sin(i / 5) * bump) + top * 0.04))
  civNames.forEach((name, k) => w.civs.create((id) => ({
    id, name, demonym: name, kind: 'kingdom', color: 0x99aa88, foundedTick: 4000 + k * 300, endedTick: k === 10 ? 9000 : -1, endCause: '', parentId: 0, overlordId: 0, capitalId: id, cultureId: 1, languageId: 1, religionId: 1, ideologyId: 0,
    government: { kind: GOVERNMENTS[(k * 3) % 8]!, sinceTick: 5000, legitimacy: 0.25 + rng.next() * 0.7, corruption: 0.2, stability: 0.2 + rng.next() * 0.75, taxRate: rng.next() * 0.2, term: 0, nextContestTick: -1, succession: 'heir' },
    leaderId: p.id[40 + k * 9]!, leaders: [], laws: [], institutions: [], factions: [], treasury: 20, currency: k < 4 ? { name: ['shell mark', 'dram', 'kesh', 'silver bar'][k]!, sinceTick: 7000 + k * 200, inflation: 0.01 * k, ...(k ? { level: 1 + 0.45 * k } : {}) } : null, population: 0, area: 220 - k * 18, known: base.known.slice(), mapId: 1, militaryStrength: 5, soldiers: 60 - k * 5, warWeariness: 0,
    output: 9000 - k * 700, growth: 0.02, crisis: 0, series: { tick: time(120), population: rise(120, 1100 - k * 90), area: rise(120, 220), output: rise(120, 9000 - k * 700), tech: rise(120, 50), stability: rise(120, 0.8) },
  })))
  places.forEach((s, i) => {
    s.civId = i < 26 ? (i % 10) + 1 : 0
    s.kind = SETTLEMENT_KINDS[s.population > 260 ? 4 : s.population > 140 ? 3 : s.population > 80 ? 2 : 0]!
    s.mobile = s.kind === 'band'
    s.foodSecurity = 0.7 + rng.next()
    for (let t = 20; t < 62; t++) if (rng.next() < (s.civId ? 1 - s.civId / 14 : 0.1) * (1 - (t - 20) / 60)) bitSet(s.known, t)
    for (let g = 0; g < N_GOODS; g++) { const live = g < 12 || (g > 14 && g < 20); s.price[g] = 0.4 + rng.next() * 3; s.stock[g] = live ? s.population * rng.next() * (g % 4 === 1 ? 0.6 : 5) : 0; s.produced[g] = live && rng.next() < 0.6 ? s.population * rng.next() * 1.6 : 0; s.consumed[g] = live ? s.population * (g === 0 ? 0.9 : rng.next() * 0.7) : 0 }
  })
  for (let a = 1; a <= 10; a++) for (let b = a + 1; b <= 10; b++) if (rng.next() < 0.8) w.relations.create((id) => ({ id, a, b, opinion: Math.round((rng.next() * 2 - 1) * 90), tension: Math.round(rng.next() * 90), trust: Math.round(rng.next() * 70), trade: 4, contactTick: 4000 + id * 30, atWar: id === 3 ? 1 : 0, rivalry: false, lastReason: 'a border raid in autumn' }))
  w.wars.create((id) => ({ id, name: 'War of the Salt Road', goal: 'resources', kind: 'interstate', attackers: [1], defenders: [4, 5], startTick: 9500, endTick: -1, score: 12, casualties: { attackers: 41, defenders: 57, civilians: 12 }, battles: [], outcome: '', causeEventId: 0, eventId: 0, guerrilla: 0 }))
  w.wars.create((id) => ({ id, name: 'Braccan Rising', goal: 'independence', kind: 'rebellion', attackers: [7], defenders: [2], startTick: 7100, endTick: 7190, score: -40, casualties: { attackers: 80, defenders: 31, civilians: 22 }, battles: [], outcome: 'crushed', causeEventId: 0, eventId: 0, guerrilla: 0.4 }))
  w.treaties.create((id) => ({ id, kind: 'trade', members: [1, 2], name: 'Reed Market Accord', signedTick: 8800, expiresTick: 9900, endedTick: -1, terms: [], eventId: 4 }))
  w.treaties.create((id) => ({ id, kind: 'alliance', members: [4, 5, 8], name: 'Pact of Medua', signedTick: 9100, expiresTick: 0, endedTick: -1, terms: [], eventId: 5 }))
  for (let i = 0; i < 14; i++) w.tradeRoutes.create((id) => ({ id, from: 1 + i, to: 2 + ((i * 7) % 26), path: [], volume: 900 / (i + 1), goods: [6, 16, 1].slice(0, 1 + (i % 3)), openedTick: 6000 + i * 100, closedTick: -1, bySea: i % 4 === 0, blockedBy: i === 2 ? 4 : 0 }))
  for (let t = 0; t < 58; t++) w.tech.first[t] = { tick: t < 9 ? 0 : 900 + Math.round((t - 9) ** 1.25 * 68), inventorId: p.id[t * 11]!, inventorName: 'Eka Oruk', settlementId: 1 + (t % 28), civId: t < 24 ? 0 : 1 + (t % 9), how: t % 3 ? 'invention' : 'accident while drying clay', eventId: t }
  for (const s of places) s.known[1]! &= ~(1 << 3)
  w.tech.log.push({ tech: 35, tick: 8800, settlementId: 1, civId: 1, personId: 0, how: 'lost', eventId: 9 })
  const n = 400
  Object.assign(w.stats, {
    tick: time(n), population: rise(n, 4100), births: rise(n, 960, 0.2), deaths: rise(n, 828, 0.3), settlements: rise(n, 30), civs: rise(n, 10).map(Math.round), wars: rise(n, 2.4, 0.9).map(Math.round), techs: rise(n, 58), co2: rise(n, 34, 0.02).map((v) => v + 274), temperature: rise(n, 0.7, 0.6).map((v) => v - 0.2),
    forest: rise(n, 0.16, 0.02).map((v) => 0.62 - v), biodiversity: rise(n, 6, 0.03).map((v) => Math.round(20 - v)), output: rise(n, 52000), lifeExpectancy: rise(n, 12, 0.1).map((v) => 27 + v), literacy: rise(n, 0.2), urban: rise(n, 0.3, 0.05),
  })
  Object.assign(w.economy, { worldOutput: 52400, tradeVolume: 6100, prices: Float32Array.from({ length: N_GOODS }, () => 0.5 + rng.next() * 2) })
  w.economy.series = { tick: time(300), output: rise(300, 52000), trade: rise(300, 6100, 0.3), inequality: rise(300, 0.4, 0.05).map((v) => 0.18 + v) }
  w.ledger = { ...w.ledger, founders: 310, births: 48200, deaths: 48510 - p.count, deathsByCause: DEATH_CAUSES.map(() => 0), moves: 21840 }
  let left = w.ledger.deaths
  ;[0.2, 0.09, 0.01, 0.06, 0.02, 0.27, 0.03, 0.22, 0.03, 0.02, 0.02, 0.01].forEach((f, i) => { const k = Math.round(w.ledger.deaths * f); w.ledger.deathsByCause[i] = k; left -= k })
  w.ledger.deathsByCause[12]! += left
  w.economy.opening = new Float64Array(N_GOODS)
  for (const s of places) s.stock.forEach((v, g) => { w.economy.extracted[g]! += v * 9; w.economy.consumed[g]! += v * 7; w.economy.spoiled[g]! += v })
  w.climate.anomaly = 0.5; w.climate.co2 = 308
  Object.assign(w.genetics, { diversity: 0.41, fst: 0.06, effectivePopulation: 910, founderTraitMeans: new Float32Array(N_TRAITS).fill(128), series: { tick: time(200), diversity: rise(200, 0.05, 0.02).map((v) => 0.47 - v), fst: rise(200, 0.07, 0.1) } })
  const drift = Array.from({ length: N_TRAITS }, (_, t) => rise(200, t === 10 ? 21 : 3, 0.1).map((v) => 128 + v))
  w.genetics.record = { tick: time(200), effective: rise(200, 910), mtLines: rise(200, 60).map((v) => Math.round(140 - v)), inflow: rise(200, 0.04, 0.2), isolation: rise(200, 0.4, 0.05).map((v) => 0.7 - v), traits: drift, roots: drift.map((_, t) => rise(200, 4, 0.05).map((v) => 128 + (t % 2 ? v : -v))) }
  w.genetics.traitVariance.fill(780)
  w.genetics.gone = [{ cultureId: 91, name: 'Osh', tick: 6100, peak: 212, peakTick: 4100, heirs: 38 }, { cultureId: 92, name: 'Tirren', tick: 7420, peak: 64, peakTick: 7010, heirs: 0 }]
  w.genetics.populations = [{ cultureId: 1, size: 2600, diversity: 0.42, divergence: 0.03, isolation: 0.2, inflow: 0.06 }, { cultureId: 2, size: 1600, diversity: 0.39, divergence: 0.08, isolation: 0.5, inflow: 0.02 }]
  w.diseases.create((id) => ({ id, name: 'Marsh fever', parentId: 0, emergedTick: 3500, extinctTick: -1, reservoirSpecies: 1, transmission: 'water', contagion: 1.8, lethality: 0.08, duration: 2, immunity: 12, symptoms: '', cases: 40, totalCases: 9100, totalDeaths: 702, eventId: 0 }))
  w.diseases.create((id) => ({ id, name: 'Grey cough', parentId: 0, emergedTick: 6000, extinctTick: 7800, reservoirSpecies: 0, transmission: 'air', contagion: 3, lethality: 0.2, duration: 2, immunity: 40, symptoms: '', cases: 0, totalCases: 5200, totalDeaths: 1190, eventId: 0 }))
  const beasts: [string, Guild, number, number, number[]][] = [['River reed', 'plankton', 0.001, 9e9, []], ['Silt worm', 'decomposer', 0.004, 4e9, []], ['Reed fly', 'insect', 0.001, 6e9, []], ['Fen goat', 'browser', 42, 90000, []], ['Brown vole', 'small_mammal', 0.05, 8e6, []], ['Marsh crane', 'bird', 4, 200000, [4]], ['Silver carp', 'fish', 3, 5e6, [2]], ['Black boar', 'omnivore', 95, 21000, [6, 4]], ['Hill lynx', 'predator', 24, 3100, [6, 7, 5]], ['Great bear', 'apex', 260, 640, [1, 5, 9]], ['Grey wolf', 'apex', 44, 2300, [1, 5]], ['Tide seal', 'sea_mammal', 120, 900, [8]], ['Bone vulture', 'scavenger', 7, 6000, [1]], ['Cave hyena', 'predator', 60, 0, [1]]]
  const deer = w.species.must(1)
  for (const [name, guild, bodyMassKg, count, prey] of beasts) w.species.create((id) => ({ ...structuredClone(deer), id, name, guild, bodyMassKg, prey, extinctTick: count ? -1 : 8100, pop: Float32Array.from(count > 1000 ? [count * 0.8, count * 0.2] : [count, 0]) }))
  w.hazards.create((id) => ({ id, kind: HAZARD_KINDS[0], cell: base.cell, cells: [base.cell, base.cell + 1], startTick: now - 5, endTick: now + 3, severity: 0.62, eventId: 3, name: 'Dry years of Tarn' }))
  w.planet.owner.forEach((_, c) => { if (!w.planet.water[c] && c % 3 === 0) w.planet.owner[c] = 1 + (c % 10) })
  if (GOODS.length !== N_GOODS) throw new Error('vocabulary mismatch')
  return w
}

async function realWorld(): Promise<World> {
  const [{ createWorld }, { advance }] = await Promise.all([import('../../sim/world.ts'), import('../../sim/engine.ts')])
  const w = createWorld({ id: 'dev', name: 'Workbench', seed: q.get('seed') ?? 'workbench', config: { gridLevel: 4 } })
  advance(w, Number(q.get('real')) * 4)
  return w
}
const world = q.has('real') ? await realWorld() : q.has('bare') ? bareWorld({ level: 4, size: 80 }) : richWorld()
actions.setWorld(world, 'live')
if (!q.has('bare') && !q.has('real')) {
  const run = (i: number, status: 'ok' | 'failed') => ({ id: String(i), trigger: 'schedule' as const, startedAt: '2026-12-20T03:00:00Z', finishedAt: `2026-12-2${i}T03:04:00Z`, status, fromTick: 9244 + i * 100 - 100, toTick: 9244 + i * 100, events: 240 + i, births: 900, deaths: 850, simSeconds: 41 + i, peakMemoryMb: 380, bytesWritten: 4e6, commands: 0, problems: status === 'failed' ? ['The push to the data branch was rejected'] : [], timings: { behaviour: 14.2, economy: 8.1, ecology: 4, lifecycle: 3.3, health: 2.2, genetics: 2, technology: 1.4, culture: 1.1, politics: 0.8 } })
  setState({
    runs: [run(1, 'ok'), run(2, 'failed'), run(3, 'ok')],
    manifest: { schema: 1, worldId: 'x', name: 'Sample', seed: 's', engineVersion: '1', schemaVersion: 1, sequence: 88, tick: world.tick, population: world.people.count, current: { file: '', bytes: 4.1e6, sha256: '' }, previous: null, snapshots: [{ file: '', tick: 1, bytes: 3e6, sha256: '', kind: 'auto', label: '', population: 1, civs: 1, savedAt: '' }], events: { nextId: 1, blocks: [], oldestFullBlock: 0 }, people: { blocks: [] }, lastSuccessAt: '2026-12-23T03:04:00Z', clockAt: '2026-12-23T03:04:00Z', yearsPerCycle: 25, nextRunExpectedAt: '2026-12-23T06:00:00Z', storage: { bytes: 212e6, budgetBytes: 900e6, level: 'ok', notes: [] } },
  })
}
document.body.style.overflow = 'auto'
const ALL: Record<string, () => React.ReactNode> = { Population, Economy, Politics, Technology, Genes, Nature, Simulation }
const stack = q.get('stack')?.split(',')
createRoot(document.getElementById('root')!).render(stack
  ? <LensProvider value={makeLens(world, 1, Number(q.get('scope') ?? -1))}>{stack.map((k) => { const Part = ALL[k]!; return <div className="ms-root" key={k} style={{ paddingBottom: 24 }}><div className="ms-panel"><Part /></div></div> })}</LensProvider>
  : <MeasuresView />)
/** Opens the wanted section the way a visitor would. */
const press = (): void => {
  const tab = [...document.querySelectorAll<HTMLButtonElement>('[role=tab]')].find((t) => t.textContent === (q.get('tab') ?? 'Population'))
  tab?.click()
  const scope = document.querySelector<HTMLSelectElement>('.ms-scope select')
  if (scope && q.has('scope')) { scope.value = q.get('scope')!; scope.dispatchEvent(new Event('change', { bubbles: true })) }
}
void document.fonts.ready.then(() => { setTimeout(press, 200); setTimeout(() => { (window as unknown as Record<string, unknown>)['__READY__'] = true }, 900) })
