/**
 * Private workbench for PeoplesView and HistoryView with an invented, well-filled world.
 *   src/web/dev/directory.html?view=peoples&topic=languages
 *   src/web/dev/directory.html?view=history&click=Compare        presses the named buttons, tabs or links in turn (| separates them)
 * Options: scroll (px), select=civ:3. Not part of the production build.
 */
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/instrument-sans/index.css'
import '../ui/tokens.css'
import '../app.css'
import { bareWorld } from '../../../tests/helpers.ts'
import { CIV_KINDS, FLAG, GOVERNMENTS, OCCUPATIONS } from '../../sim/constants.ts'
import type { EventType } from '../../sim/constants.ts'
import { Rng } from '../../sim/core/rng.ts'
import { emitEvent } from '../../sim/history/log.ts'
import type { Civ, World } from '../../sim/types.ts'
import { actions } from '../state/store.ts'
import type { Selection } from '../state/store.ts'
import { HistoryView } from '../panels/HistoryView.tsx'
import { openDirectory, PeoplesView } from '../panels/PeoplesView.tsx'

const q = new URLSearchParams(location.search)
const NOW = 1840 * 4

function sampleWorld(): World {
  const w = bareWorld({ size: 700, level: 5, seed: 'directory' })
  const rng = new Rng(77)
  const pick = <T,>(xs: readonly T[]): T => xs[rng.int(0, xs.length - 1)]!
  const name = (n = rng.int(2, 3)): string => { let s = ''; for (let i = 0; i < n; i++) s += pick(['k', 't', 'r', 'm', 's', 'v', 'l', 'n', 'd', 'h', 'sh', 'y']) + pick(['a', 'e', 'i', 'o', 'u', 'ai', 'an', 'or']); return s[0]!.toUpperCase() + s.slice(1) }
  const year = (y: number): number => Math.round(y * 4)
  w.tick = NOW
  const [culture, language, religion] = [w.cultures.get(1)!, w.languages.get(1)!, w.religions.get(1)!]
  const span = (from: number): [number, number] => { const a = rng.int(from, 1500); return [year(a), rng.chance(0.35) ? year(rng.int(a + 80, 1830)) : -1] }
  for (let i = 0; i < 9; i++) { const parent = rng.int(1, w.cultures.size); const [a, b] = span(200); w.cultures.create((id) => ({ ...culture, id, name: name(), parentId: rng.chance(0.7) ? parent : 0, foundedTick: Math.max(a, w.cultures.get(parent)!.foundedTick + 40), endedTick: b, color: rng.int(0x606060, 0xd0c0b0), customs: ['Shared harvest table', 'River burial'].slice(0, rng.int(0, 2)), adherents: b < 0 ? rng.int(20, 600) : 0 })) }
  for (let i = 0; i < 17; i++) { const parent = w.languages.get(rng.int(1, w.languages.size))!; const [a, b] = span(150); w.languages.create((id) => ({ ...language, id, name: name(), parentId: rng.chance(0.85) ? parent.id : 0, familyId: parent.familyId, foundedTick: Math.max(a, parent.foundedTick + 60), endedTick: b, script: rng.chance(0.4) ? { kind: 'syllabary', name: name(), sinceTick: a } : null, dialects: rng.chance(0.5) ? [{ name: name(), settlementId: 1, divergence: 0.2 }] : [], speakers: b < 0 ? rng.int(12, 900) : 0 })) }
  for (let i = 0; i < 8; i++) { const parent = rng.int(1, w.religions.size); const [a, b] = span(300); w.religions.create((id) => ({ ...religion, id, name: `The ${name()} way`, kind: pick(['polytheism', 'monotheism', 'dualism', 'nature', 'ancestor'] as const), parentId: rng.chance(0.4) ? parent : 0, foundedTick: a, endedTick: b, adherents: b < 0 ? rng.int(20, 700) : 0 })) }
  const deer = w.species.get(1)!
  for (const [n, guild, marine, kg] of [['Ridge wolf', 'predator', 0, 42], ['Reed heron', 'bird', 0, 2], ['Silver shoal', 'fish', 1, 0.3], ['Marsh ox', 'browser', 0, 540], ['Grey whale', 'sea_mammal', 1, 28000], ['Stone hare', 'small_mammal', 0, 3.1], ['Cave bear', 'omnivore', 0, 390]] as const) w.species.create((id) => ({ ...deer, id, name: n, guild, marine: !!marine, bodyMassKg: kg, pop: Float32Array.from([rng.int(300, 90000), 0]), extinctTick: n === 'Cave bear' ? year(1204) : -1, domesticatedTick: n === 'Marsh ox' ? year(860) : -1 }))

  const make = (o: { from: number; to?: number; parent?: number; peak: number; into?: number }): Civ => w.civs.create((id) => {
    const n = name(), to = o.to ?? 1840, tick: number[] = [], population: number[] = [], stability: number[] = [], tech: number[] = [], area: number[] = [], output: number[] = []
    for (let y = o.from; y <= to; y += 10) {
      const t = (y - o.from) / Math.max(1, to - o.from)
      const pop = Math.round(o.peak * (0.18 + 0.82 * Math.min(1, t * 1.7)) * (o.to && t > 0.75 ? 1 - (t - 0.75) * 2.4 : 1) * (1 + 0.08 * Math.sin(y / 23)))
      tick.push(year(y)); population.push(pop); area.push(pop * 9); output.push(pop * 3.1); tech.push(Math.round(14 + y / 40)); stability.push(0.6 + 0.2 * Math.sin(y / 60))
    }
    return {
      id, name: n, demonym: `${n}i`, kind: pick(CIV_KINDS), color: pick([0xc98a4b, 0x6b98ad, 0x7da678, 0xb87587, 0xa08fc4, 0xb8ae55, 0xc4644c]), foundedTick: year(o.from), endedTick: o.to ? year(o.to) : -1, endCause: o.to ? 'Its last towns joined a neighbour' : '',
      parentId: o.parent ?? 0, overlordId: 0, capitalId: 0, cultureId: 1, languageId: 1, religionId: 1, ideologyId: 0,
      government: { kind: pick(GOVERNMENTS), sinceTick: year(o.from), legitimacy: 0.6, corruption: 0.2, stability: 0.6, taxRate: 0.1, term: 0, nextContestTick: -1, succession: 'elder' },
      leaderId: 0, leaders: [], laws: [], institutions: [], factions: [], treasury: 0, currency: null, population: population.at(-1)!, area: area.at(-1)!, known: new Uint32Array(4), mapId: 0, militaryStrength: 0, soldiers: 0, warWeariness: 0,
      output: 100, growth: 0, crisis: 0, series: { tick, population, area, output, tech, stability },
    }
  })
  const [a, b, c, d, e, f, g, h] = [make({ from: 310, peak: 240 }), make({ from: 420, to: 1180, peak: 160 }), make({ from: 560, parent: 1, peak: 90 }), make({ from: 700, to: 1420, parent: 2, peak: 130 }), make({ from: 905, parent: 1, to: 1610, peak: 110 }), make({ from: 1010, peak: 210 }), make({ from: 1250, parent: 6, to: 1500, peak: 60 }), make({ from: 1330, parent: 3, peak: 75 })]
  make({ from: 1660, parent: 1, peak: 40 })

  for (let i = 0; i < 46; i++) {
    const home = w.settlements.get(1)!, [s0, s1] = span(60)
    w.settlements.create((id) => ({ ...home, id, name: name(), kind: pick(['camp', 'village', 'village', 'town', 'city'] as const), foundedTick: s0, endedTick: s1, civId: s1 < 0 ? pick([0, a.id, c.id, f.id, h.id, 9]) : 0, cell: 900 + i * 13, foodSecurity: rng.range(0.5, 1.8), population: 0, peakPopulation: rng.int(40, 400), series: { tick: Array.from({ length: 60 }, (_, k) => s0 + k * 40).filter((t) => t <= (s1 < 0 ? NOW : s1)), population: Array.from({ length: 60 }, (_, k) => Math.round(30 + k * 2 + 12 * Math.sin(k / 4))), prosperity: Array.from({ length: 60 }, (_, k) => 0.4 + 0.2 * Math.sin(k / 9)) } }))
  }
  const homes = w.settlements.filter((s) => s.endedTick < 0)
  const p = w.people
  for (let r = 0; r < p.count; r++) {
    p.bornTick[r] = NOW - Math.round(rng.range(0, 1) ** 1.6 * 330)
    p.given[r] = name(2); p.family[r] = name(2)
    p.settlement[r] = pick(homes).id
    p.occupation[r] = p.ageYears(r, NOW) < 14 ? 1 : rng.int(2, OCCUPATIONS.length - 1)
    p.fame[r] = rng.range(0, 1) ** 9 * 28
    p.status[r] = rng.range(0.1, 0.9)
    if (rng.chance(0.03)) p.flags[r] = p.flags[r]! | pick([FLAG.leader, FLAG.inventor, FLAG.soldier, FLAG.clergy])
  }
  for (const s of homes) { s.population = 0; for (let r = 0; r < p.count; r++) if (p.settlement[r] === s.id) s.population++ }
  for (const x of w.planet.settlementAt.keys()) if (w.planet.water[x] === 0 && x % 3 === 0) w.planet.owner[x] = pick([0, a.id, c.id, f.id, h.id])

  // History: a few hundred linked events in time order.
  const plan: { y: number; run: () => void }[] = []
  let last = 0
  const add = (y: number, type: EventType, importance: 1 | 2 | 3 | 4 | 5, title: string, description: string, cause: string, o: { civs?: number[]; settlements?: number[]; people?: number[] } = {}): void => {
    plan.push({ y, run: () => { last = emitEvent(w, { type, importance, title, description, cause, causes: last && rng.chance(0.5) ? [last] : [], cell: 900, consequences: [], ...o }) } })
  }
  for (const x of w.civs) add(x.foundedTick / 4, x.parentId ? 'civ_split' : 'civ_founded', 4, x.parentId ? `${x.name} broke away from ${w.civs.get(x.parentId)!.name}` : `${x.name} was founded`, `The settlements along the river agreed to follow one council and called themselves ${x.name}.`, x.parentId ? 'Two bad harvests and a quarrel over grain dues' : 'Raids on scattered villages', { civs: [x.id, x.parentId] })
  add(1180, 'civ_merged', 4, `${b.name} joined ${a.name}`, `The last three towns of ${b.name} accepted the rule of ${a.name}.`, 'A war lost and an empty granary', { civs: [b.id, a.id] })
  add(1610, 'civ_merged', 4, `${e.name} joined ${c.name}`, `${e.name} was absorbed by ${c.name} after its council failed to agree on a leader.`, 'A contested succession', { civs: [e.id, c.id] })
  add(1420, 'civ_collapsed', 4, `${d.name} fell apart`, `The towns of ${d.name} stopped paying dues and went their own ways.`, 'Nine years of drought', { civs: [d.id] })
  add(1500, 'civ_merged', 4, `${g.name} returned to ${f.name}`, `${g.name} rejoined ${f.name}.`, 'Shared fear of raids', { civs: [g.id, f.id] })
  for (let y = 40; y < 1838; y += rng.int(2, 9)) {
    const x = pick(w.civs.filter((k) => k.foundedTick < y * 4 && (k.endedTick < 0 || k.endedTick > y * 4)).concat([a])), s = pick(w.settlements.all())
    const [type, title, text, cause] = pick([
      ['drought', `Drought around ${s.name}`, `Rain failed for three seasons around ${s.name} and the wells ran low.`, 'A warm spell weakened the summer rains'],
      ['famine', `Hunger in ${s.name}`, `${s.name} ran out of stored grain before spring and 14 people died.`, 'The harvest failed in the drought'],
      ['war_declared', `${x.name} went to war`, `${x.name} sent warriors over the pass to take back the salt wells.`, 'A quarrel over salt'],
      ['invention', `Pottery was fired in ${s.name}`, `${name()} of ${s.name} learned to fire clay hard enough to hold water.`, 'Long practice with hearths and clay'],
      ['settlement_founded', `${s.name} was founded`, `Thirty-one people settled on the east bank and named the place ${s.name}.`, 'Crowded fields upstream'],
      ['religion_founded', `A new faith in ${s.name}`, `${name()} preached that the river judges the dead.`, 'A flood that spared the shrine'],
      ['leader_change', `${name()} came to lead ${x.name}`, `${name()} was chosen by the elders after the old chief died.`, 'The death of the previous leader'],
    ] as const)
    add(y, type, pick([1, 1, 2, 2, 2, 3, 3, 4]), title, text, cause, { civs: [x.id], settlements: [s.id], people: [rng.int(1, 1300)] })
  }
  for (const x of plan.sort((m, n) => m.y - n.y)) { w.tick = year(x.y); x.run() }
  w.tick = NOW
  w.history.eras = [{ name: 'The age of bands', fromTick: 0, toTick: year(310), why: 'Before the first people' }, { name: 'The river towns', fromTick: year(310), toTick: year(1010), why: 'Farming towns joined into larger peoples' }, { name: 'The salt wars', fromTick: year(1010), toTick: year(1420), why: 'Rivalry over salt' }, { name: 'The long quiet', fromTick: year(1420), toTick: -1, why: 'Few wars' }]
  for (let y = 0; y <= 1840; y += 4) {
    const s = w.stats, pop = Math.round(240 + 1160 * (y / 1840) ** 1.5 + 60 * Math.sin(y / 50) - (y > 1190 && y < 1260 ? 220 : 0))
    s.tick.push(year(y)); s.population.push(pop); s.births.push(Math.round(pop * 0.04)); s.deaths.push(Math.round(pop * 0.037)); s.settlements.push(Math.round(4 + y / 60)); s.civs.push(w.civs.filter((k) => k.foundedTick <= y * 4 && (k.endedTick < 0 || k.endedTick > y * 4)).length); s.wars.push(y % 7 === 0 ? 1 : 0)
    s.techs.push(Math.round(8 + y / 45)); s.co2.push(280); s.temperature.push(0.3 * Math.sin(y / 200)); s.forest.push(0.35 - y / 20000); s.biodiversity.push(12); s.output.push(pop * 3); s.lifeExpectancy.push(31 + y / 300); s.literacy.push(y > 1000 ? (y - 1000) / 9000 : 0); s.urban.push(y > 900 ? (y - 900) / 6000 : 0)
  }
  return w
}

const world = sampleWorld()
actions.setWorld(world, 'live')
actions.addEvents([...world.history.pending])
const select = q.get('select')?.split(':')
if (select) actions.select({ kind: select[0], id: Number(select[1]) } as Selection)
const view = q.get('view') ?? 'peoples'
if (q.has('topic')) openDirectory(q.get('topic') as Parameters<typeof openDirectory>[0])
createRoot(document.getElementById('root')!).render(view === 'history' ? <HistoryView /> : <PeoplesView />)

const wait = (ms: number): Promise<void> => new Promise((done) => { setTimeout(done, ms) })
void (async () => {
  await document.fonts.ready
  await wait(500)
  for (const label of q.get('click')?.split('|') ?? []) {
    const target = [...document.querySelectorAll<HTMLElement>('button, a, summary, option')].find((b) => b.textContent?.trim().startsWith(label))
    if (target instanceof HTMLOptionElement) {
      const field = target.closest('select')!
      field.value = target.value
      field.dispatchEvent(new Event('change', { bubbles: true }))
    } else if (target) target.click()
    else console.warn(`Nothing called ${label}`)
    await wait(250)
  }
  document.querySelector('.dir-main, .hist-scroll')?.scrollTo(0, Number(q.get('scroll') ?? 0))
  await wait(400)
  ;(window as unknown as Record<string, unknown>)['__READY__'] = true
})()
