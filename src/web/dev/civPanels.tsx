/**
 * Workbench for the civilization and settlement records with a hand-made, richer state than bareWorld.
 *   src/web/dev/civPanels.html?panels=civ:1:State,settlement:1:People&width=420
 * Each entry is kind:id:tab. `bare` uses the untouched bareWorld.
 */
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/instrument-sans/index.css'
import '../ui/tokens.css'
import '../app.css'
import { FLAG, OCCUPATIONS, TECHS, TECH_INDEX } from '../../sim/constants.ts'
import type { Tech } from '../../sim/constants.ts'
import type { Civ, HistoricalEvent, World } from '../../sim/types.ts'
import { bitSet } from '../../sim/core/bitset.ts'
import { bareWorld } from '../../../tests/helpers.ts'
import { actions } from '../state/store.ts'
import { CivPanel } from '../panels/CivPanel.tsx'
import { SettlementPanel } from '../panels/SettlementPanel.tsx'

const q = new URLSearchParams(location.search)

/** Enough state for every section of both records to have something to show. */
function richWorld(): World {
  const w = bareWorld({ level: 5, size: 640, techs: TECHS.slice(0, 34) as unknown as Tech[] })
  w.tick = 4 * 912
  const p = w.people
  const wave = (r: number, k: number): number => { const x = Math.sin(r * 12.9898 + k * 78.233) * 43758.5453; return x - Math.floor(x) }
  const jobs = ['farmer', 'farmer', 'farmer', 'farmer', 'herder', 'crafter', 'builder', 'miner', 'trader', 'soldier', 'healer', 'priest', 'scholar', 'official', 'fisher'] as const
  for (let r = 0; r < p.count; r++) {
    const age = Math.floor(78 * (1 - Math.sqrt(1 - wave(r, 1) * 0.97)))
    p.bornTick[r] = w.tick - age * 4 - (r % 4)
    p.occupation[r] = OCCUPATIONS.indexOf(age < 14 ? 'child' : jobs[Math.floor(wave(r, 2) * jobs.length)]!)
    if (age > 13 && wave(r, 3) < 0.12) p.flags[r]! |= FLAG.literate
    if (age > 20 && wave(r, 4) < 0.02) p.fame[r] = 0.4 + wave(r, 5) * 9
    if (wave(r, 6) < 0.09) { p.culture[r] = 2; p.religion[r] = 2 }
    if (wave(r, 7) < 0.02) p.infection[r] = 1
  }
  w.diseases.create((id) => ({ id, name: 'Marsh fever', parentId: 0, emergedTick: 3500, extinctTick: -1, reservoirSpecies: 1, transmission: 'water', contagion: 1.8, lethality: 0.08, duration: 2, immunity: 12, symptoms: 'fever', cases: 20, totalCases: 90, totalDeaths: 6, eventId: 0 }))
  const ticks = Array.from({ length: 60 }, (_, i) => 1250 + i * 40)
  const curve = (top: number, dip: number): number[] => ticks.map((_, i) => top * (0.12 + 0.88 * (i / 59) ** 1.4) * (1 - dip * Math.exp(-(((i - 38) / 4) ** 2))))
  const civ = (name: string, demonym: string, color: number, capitalId: number, o: Partial<Civ> = {}): Civ => w.civs.create((id) => ({
    id, name, demonym, kind: 'kingdom', color, foundedTick: 1250, endedTick: -1, endCause: '', parentId: 0, overlordId: 0, capitalId, cultureId: capitalId || 1, languageId: capitalId || 1, religionId: capitalId || 1, ideologyId: 0,
    government: { kind: 'monarchy', sinceTick: 1980, legitimacy: 0.68, corruption: 0.37, stability: 0.27, taxRate: 0.12, term: 0, nextContestTick: 0, succession: 'heir' },
    leaderId: 0, leaders: [], laws: [], institutions: [], factions: [], treasury: 0, currency: null, population: 640, area: 0, known: new Uint32Array(4), mapId: 1, militaryStrength: 120, soldiers: 0, warWeariness: 0, output: 5200, growth: 0.013, crisis: 0,
    series: { tick: ticks, population: curve(1280, 0.45).map(Math.round), area: curve(84000, 0.2), output: curve(5200, 0.5), tech: ticks.map((_, i) => 14 + Math.floor(i / 3)), stability: ticks.map((_, i) => 0.55 + 0.25 * Math.sin(i / 6)) }, ...o,
  }))
  const head = p.id[205]!, rival = p.id[900]!
  p.flags[205]! |= FLAG.leader
  p.bornTick[205] = w.tick - 51 * 4
  const a = civ('Kingdom of Orun', 'Oru', 0xc48a4a, 1, {
    leaderId: head, overlordId: 0, soldiers: 48, warWeariness: 0.34, treasury: 418.2, crisis: 0.22, currency: { name: 'shell mark', sinceTick: 3010, inflation: 0.034, level: 2.36 },
    leaders: [
      { personId: 90001, name: 'Sera Oruk', fromTick: 1250, toTick: 1398, how: 'united the river camps', end: 'died of old age' }, { personId: 90002, name: 'Dano Oruk', fromTick: 1398, toTick: 1610, how: 'inherited from Sera Oruk', end: 'killed in battle' },
      { personId: 90003, name: 'Mirel Tasso', fromTick: 1610, toTick: 1980, how: 'chosen by the council', end: 'overthrown' }, { personId: 90004, name: 'Joren Oruk', fromTick: 1980, toTick: 2600, how: 'seized the throne', end: 'died of illness' },
      { personId: 90005, name: 'Ilka Oruk', fromTick: 2600, toTick: 3504, how: 'inherited from Joren Oruk', end: 'died of old age' }, { personId: head, name: p.fullName(205), fromTick: 3504, toTick: -1, how: 'inherited from Ilka Oruk', end: '' },
    ],
    laws: [{ law: 'customary_law', sinceTick: 1250 }, { law: 'taxation', sinceTick: 2044 }, { law: 'written_law', sinceTick: 2912 }, { law: 'state_religion', sinceTick: 3100 }],
    institutions: [{ kind: 'council', name: 'Council of the Reed Hall', foundedTick: 1300, settlementId: 1, strength: 0.71 }, { kind: 'court', name: 'River Court', foundedTick: 2912, settlementId: 1, strength: 0.44 }],
    factions: [{ id: 1, name: 'Landholders', ideologyId: 0, leaderId: p.id[230]!, support: 0.46, aim: 'keep land in the hands of old families', radical: 0.1 }, { id: 2, name: 'Granary League', ideologyId: 1, leaderId: p.id[240]!, support: 0.31, aim: 'share the grain stores after bad harvests', radical: 0.7 }],
    ideologyId: 1,
  })
  const b = civ('Teva League', 'Tevi', 0x6f9fb0, 2, { kind: 'league', militaryStrength: 180, soldiers: 60, leaderId: rival })
  const c = civ('Free Marches', 'Marcher', 0x8f7fb0, 0, { kind: 'tribe', parentId: 1, capitalId: 0, touch: { tick: 3300, how: 'route', civId: 2 }, isolated: { tick: 3380, cause: 'The last trade with Teva League had stopped in year 825, and the sea lay between them', eventId: 0 } })
  const d = civ('Sarn Chiefdom', 'Sarn', 0x7f9a6a, 0, { kind: 'chiefdom', foundedTick: 1500, endedTick: 2912, endCause: 'its last villages were absorbed by the Kingdom of Orun after nine years of drought', leaders: [{ personId: 90010, name: 'Pell Sarn', fromTick: 1500, toTick: 2912, how: 'led the founding families', end: 'fled when the chiefdom fell' }] })
  TECHS.slice(0, 34).forEach((_, i) => { bitSet(a.known, i); if (i < 26) bitSet(b.known, i); if (i < 9) bitSet(c.known, i); bitSet(d.known, i % 20) })
  for (const t of ['writing', 'sail', 'calendar', 'wheel', 'bronze', 'masonry', 'mathematics'] as const) bitSet(b.known, TECH_INDEX[t])
  for (const t of ['wheel', 'sail'] as const) bitSet(c.known, TECH_INDEX[t])
  w.ideologies.create((id) => ({ id, name: 'Common Store', foundedTick: 3300, endedTick: -1, parentId: 0, axes: new Float32Array(7), founderId: 0, summary: 'Holds that grain belongs to everyone who helped to grow it', adherents: 210 }))
  for (let r = 0; r < p.count; r++) if (wave(r, 8) < 0.3) p.ideology[r] = 1
  Object.assign(w.cultures.get(1)!, { art: 'River clay figures with inlaid shell, made by women for the spring flood' })
  Object.assign(w.religions.get(1)!, { kind: 'polytheism', deities: [{ name: 'Una', domain: 'rivers' }, { name: 'Kesh', domain: 'harvest' }], tenets: ['no one may bar another from water'] })
  w.languages.get(1)!.script = { kind: 'syllabary', name: 'reed script', sinceTick: 2800 }
  const s1 = w.settlements.get(1)!, s2 = w.settlements.get(2)!
  Object.assign(s1, { kind: 'town', civId: 1, foundedTick: 60, foodSecurity: 0.78, waterSecurity: 1.1, housing: 0.61, sanitation: 0.22, unrest: 0.44, prosperity: 0.52, inequality: 0.38, treasury: 92, hungerSeasons: 2, peakPopulation: 803, founderId: 90001 })
  Object.assign(s2, { kind: 'village', civId: 2, foundedTick: 300, parentId: 1 })
  const cells = w.planet.grid.count
  for (let k = 0; k < cells; k++) if (w.planet.water[k] === 0) w.planet.owner[k] = Math.abs(w.planet.grid.lon[k]! - 0.2) < 0.3 ? 1 : Math.abs(w.planet.grid.lon[k]! - 0.7) < 0.2 ? 2 : 0
  const places = ['Halm', 'Orvik', 'Sadda', 'Nerim', 'Kolde', 'Upper Orun', 'Tamsk', 'Brae', 'Issel']
  places.forEach((name, i) => w.settlements.create((id) => ({ ...structuredClone(s1), id, name, kind: i < 5 ? 'village' : 'camp', cell: s1.cell + i * 7 + 3, parentId: 1, foundedTick: 700 + i * 120, population: 0, civId: 1 })))
  for (let r = 0; r < 640; r++) if (wave(r, 9) < 0.45) p.settlement[r] = 3 + Math.floor(wave(r, 10) ** 1.7 * places.length)
  for (const s of w.settlements) { s.population = 0; for (let r = 0; r < p.count; r++) if (p.settlement[r] === s.id) s.population++ }
  const good: [number, number, number, number, number][] = [[0, 610, 655, 380, 1.62], [1, 90, 84, 120, 0.8], [3, 24, 22, 40, 0.7], [4, 41, 38, 22, 1.1], [6, 0, 14, 9, 2.4], [15, 19, 17, 61, 1.9], [16, 33, 20, 74, 1.2], [17, 18, 21, 12, 2.1], [24, 12, 9, 140, 1.4]]
  for (const s of w.settlements) for (const [g, made, used, stock, price] of good) { const k = s.population / 640; s.produced[g] = made * k; s.consumed[g] = used * k; s.stock[g] = stock * k; s.price[g] = price }
  for (const [i, n] of [[0, 12], [1, 40], [2, 71], [4, 6], [5, 3], [6, 44], [8, 9], [12, 1], [15, 1], [16, 1]] as const) s1.buildings[i] = n
  for (const t of ['agriculture', 'granaries', 'irrigation', 'herbal_lore', 'burial_rites'] as const) bitSet(s1.recorded, TECH_INDEX[t])
  for (let r = 0; r < p.count; r++) { p.knowledge.fill(0, r * 4, r * 4 + 4); for (let t = 0; t < 34; t++) if (wave(r, 40 + t) < 0.45 - t * 0.0135) bitSet(p.knowledge, t, r * 4) }
  s1.series = { tick: ticks, population: curve(420, 0.4).map(Math.round), prosperity: ticks.map((_, i) => 0.45 + 0.2 * Math.sin(i / 7)) }
  w.hazards.create((id) => ({ id, kind: 'drought', cell: s1.cell, cells: [s1.cell], startTick: w.tick - 5, endTick: w.tick + 3, severity: 0.62, eventId: 6, name: 'Long Dry' }))
  w.tradeRoutes.create((id) => ({ id, from: 1, to: 2, path: [], volume: 214, goods: [16, 6, 17], openedTick: 2300, closedTick: -1, bySea: false, blockedBy: 2 }))
  w.tradeRoutes.create((id) => ({ id, from: 3, to: 1, path: [], volume: 88, goods: [0], openedTick: 2700, closedTick: -1, bySea: false, blockedBy: 0 }))
  w.caravans.create((id) => ({ id, routeId: 1, good: 6, amount: 6.4, departTick: w.tick - 1, arriveTick: w.tick + 1, from: 2, to: 1, traderId: p.id[700]! }))
  w.relations.create((id) => ({ id, a: 1, b: 2, opinion: -58, tension: 81, trust: 12, trade: 22, contactTick: 1300, atWar: 1, rivalry: true, lastReason: 'the Teva League blocked the salt road during the drought' }))
  w.relations.create((id) => ({ id, a: 3, b: 1, opinion: 34, tension: 18, trust: 60, trade: 8, contactTick: 1250, atWar: 0, rivalry: false, lastReason: 'grain was sent after the flood of year 880' }))
  w.treaties.create((id) => ({ id, kind: 'non_aggression', members: [1, 3], name: 'Pact of Halm', signedTick: 3520, expiresTick: 3760, endedTick: -1, terms: ['no raids across the Halm river', 'captives are returned within a year'], eventId: 4 }))
  w.wars.create((id) => ({ id, name: 'Salt Road War', goal: 'trade', kind: 'interstate', attackers: [1], defenders: [2], startTick: 3600, endTick: -1, score: -34, casualties: { attackers: 31, defenders: 18, civilians: 9 }, battles: [], outcome: '', causeEventId: 6, eventId: 5, guerrilla: 0 }))
  w.wars.create((id) => ({ id, name: 'First Tevan Raid', goal: 'raid', kind: 'raid', attackers: [2], defenders: [1], startTick: 2400, endTick: 2408, score: 10, casualties: { attackers: 4, defenders: 11, civilians: 3 }, battles: [], outcome: 'the raiders left with 40 head of cattle', causeEventId: 0, eventId: 3, guerrilla: 0 }))
  w.armies.create((id) => ({ id, civId: 1, warId: 1, name: 'Army of the Reed Hall', commanderId: p.id[250]!, soldiers: Array.from({ length: 48 }, (_, i) => p.id[260 + i]!), cell: s2.cell, targetCell: s2.cell, path: [], homeId: 1, supplies: 0.5, morale: 0.46, training: 0.4, state: 'marching' }))
  for (const [t, tick, who] of [['weaving', 3012, 90005], ['copper_working', 3390, p.id[270]!], ['iron_smelting', 3621, p.id[280]!]] as const) w.tech.log.push({ tech: TECH_INDEX[t], tick, settlementId: 1, civId: 1, personId: who, how: 'found while firing clay in a hotter kiln', eventId: 3 })
  const ev = (id: number, tick: number, importance: HistoricalEvent['importance'], type: HistoricalEvent['type'], title: string): HistoricalEvent => ({ id, tick, type, importance, title, description: title, cell: s1.cell, people: [], settlements: [1], civs: [1], cause: 'demo', causes: [], consequences: [], data: {} })
  actions.addEvents([
    ev(1, 1250, 4, 'civ_founded', 'The river camps unite as the Kingdom of Orun'), ev(2, 2044, 2, 'law', 'Orun begins to tax its harvests'), ev(3, 2400, 2, 'raid', 'Tevan raiders drive off cattle near Halm'), ev(4, 3520, 2, 'treaty', 'Orun and the Free Marches sign the Pact of Halm'),
    ev(5, 3600, 3, 'war_declared', 'Orun marches to reopen the salt road'), ev(6, 3643, 3, 'drought', 'The Long Dry settles over the Orun valley'), ...Array.from({ length: 34 }, (_, i) => ev(7 + i, 3500 + i * 4, i % 3 ? 0 : 1, i % 2 ? 'birth' : 'market', i % 3 ? 'A child is born in Orun' : 'Grain prices rise in Orun')),
  ])
  // `space` in the address gives the first town a spaceport and a station.
  if (q.has('space')) w.exploration = { nextId: 1, parties: [], firsts: {}, space: [{
    homeId: 1, portEventId: 0, satelliteEventId: 0, accidentEventId: 0, launches: 41, flights: 6, lost: 2, satellites: [w.tick + 8, w.tick + 30], groundedUntil: w.tick + 6,
    station: { name: 'Toraror', eventId: 3, builtTick: w.tick - 26, crew: [p.id[230]!, p.id[240]!, p.id[250]!], crewSince: w.tick - 5, supplies: 2, trouble: 'Orun was under siege', troubleCauses: [], archive: new Uint32Array(4) },
  }] }
  return w
}

actions.setWorld(q.has('bare') ? bareWorld({ level: 5, size: 80 }) : richWorld(), 'live')
const wanted = (q.get('panels') ?? 'civ:1:State,civ:1:Society,settlement:1:Life').split(',').map((x) => x.split(':'))
const width = Number(q.get('width') ?? 420)
document.body.style.overflow = 'auto'
createRoot(document.getElementById('root')!).render(
  <div style={{ display: 'flex', gap: 24, padding: width < 400 ? 0 : 24, alignItems: 'flex-start' }}>
    {wanted.map(([kind, id, tab], i) => (
      <div className="k-panel" data-tab={tab} key={i} style={{ width, padding: 20, boxSizing: 'border-box', flex: 'none' }}>{kind === 'civ' ? <CivPanel id={Number(id)} /> : <SettlementPanel id={Number(id)} />}</div>
    ))}
  </div>,
)
void document.fonts.ready.then(() => setTimeout(() => {
  for (const el of document.querySelectorAll<HTMLElement>('[data-tab]')) for (const b of el.querySelectorAll<HTMLElement>('[role=tab]')) if (b.textContent === el.dataset['tab']) b.click()
  if (q.has('open')) setTimeout(() => document.querySelectorAll('details').forEach((x, i) => { if (i % 5 === 1) x.open = true }), 100)
  setTimeout(() => { (window as unknown as Record<string, unknown>)['__READY__'] = true }, 700)
}, 300))
