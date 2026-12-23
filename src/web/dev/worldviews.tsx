/**
 * Private workbench for the worldview, nature and event records, with an invented, well-filled world.
 *   src/web/dev/worldviews.html?show=religion:2,language:3,species:4   several records side by side
 *   src/web/dev/worldviews.html?show=creatures                         every body plan at once
 * Options: w (column width), click=Show all|By settlement (presses named buttons in turn). Not part of the production build.
 */
import { createRoot } from 'react-dom/client'
import type { FC } from 'react'
import '@fontsource-variable/instrument-sans/index.css'
import '../ui/tokens.css'
import '../app.css'
import { bareWorld } from '../../../tests/helpers.ts'
import { HAZARD_KINDS } from '../../sim/constants.ts'
import { bitSet } from '../../sim/core/bitset.ts'
import { cellsWithin } from '../../sim/core/grid.ts'
import { observe } from '../../sim/systems/disasters/weather.ts'
import { Rng } from '../../sim/core/rng.ts'
import { emitEvent } from '../../sim/history/log.ts'
import type { Civ, Guild, Language, Species, World } from '../../sim/types.ts'
import { actions } from '../state/store.ts'
import { CellPanel, DiseasePanel, SpeciesPanel } from '../panels/NaturePanels.tsx'
import { CulturePanel, IdeologyPanel, LanguagePanel, ReligionPanel } from '../panels/WorldviewPanels.tsx'
import { EventPanel, WarPanel } from '../panels/EventPanel.tsx'
import { Creature } from '../panels/worldviews/creature.tsx'

const q = new URLSearchParams(location.search)
const Y = (y: number): number => y * 4

function sample(): World {
  const w = bareWorld({ size: 420, level: 5, seed: 'worldviews' }), rng = new Rng(5), p = w.planet
  w.tick = Y(1212) + 2
  const [a, b] = [w.settlements.get(1)!, w.settlements.get(2)!]
  a.name = 'Taruvel'; b.name = 'Ishkadun'
  const near = cellsWithin(p.grid, a.cell, 6)
  const third = w.settlements.create((id) => ({ ...a, id, name: 'Meroth', cell: near[40]!, civId: 0, foundedTick: Y(640) }))
  p.settlementAt[third.cell] = third.id
  // Polities
  const civ = (name: string, color: number, home: number): Civ => w.civs.create((id) => ({
    id, name, demonym: name, kind: 'kingdom', color, foundedTick: Y(700), endedTick: -1, endCause: '', parentId: 0, overlordId: 0, capitalId: home, cultureId: 1, languageId: 1, religionId: 1, ideologyId: id, leaderId: 0, leaders: [], laws: [], institutions: [], treasury: 0, currency: null,
    government: { kind: 'monarchy', sinceTick: Y(700), legitimacy: 0.6, corruption: 0.2, stability: 0.6, taxRate: 0.1, term: 0, nextContestTick: -1, succession: 'heir' },
    factions: [{ id: 1, name: 'The Granary League', ideologyId: 2, leaderId: 12, support: 0.22, aim: 'share the harvest stores', radical: 0.3 }],
    population: 420, area: 90, known: new Uint32Array(4), mapId: home, militaryStrength: 0, soldiers: 0, warWeariness: 0, output: 1, growth: 0, crisis: 0, series: { tick: [], population: [], area: [], output: [], tech: [], stability: [] },
  }))
  a.civId = civ('Kingdom of Taru', 0xc98a4b, 1).id; b.civId = civ('Ishkari Realm', 0x6b98ad, 2).id
  for (const c of cellsWithin(p.grid, a.cell, 9)) { p.owner[c] = a.civId; bitSet(w.maps.get(1)!.cells, c) }
  // Tongues
  const l1 = w.languages.get(1)!
  Object.assign(l1, { name: 'Old Taruin', foundedTick: 0, consonants: ['p', 'b', 't', 'd', 'k', 'g', 'm', 'n', 'ng', 's', 'sh', 'h', 'l', 'r', 'y', "'"], vowels: ['a', 'e', 'i', 'o', 'u', 'ā', 'ai'], script: { kind: 'syllabary', name: 'Tenna', sinceTick: Y(820) } })
  const words = 'sun:tarsa water:nuvai fire:okash mother:āmba river:vel stone:dorun people:taru star:shinar tree:gomel house:beta sea:marush god:ongar child:nin moon:luyai hand:kasa bread:ropi white:tau death:mor war:hashak king:edun wolf:rukai road:pata'.split(' ').map((x) => x.split(':') as [string, string])
  l1.lexicon = Object.fromEntries(words)
  const kind = (id: number): Language['script'] => [null, { kind: 'alphabet', name: 'Alben', sinceTick: Y(990) } as const, { kind: 'abjad', name: 'Sefir', sinceTick: Y(1010) } as const, { kind: 'logographic', name: 'Hundred Doors', sinceTick: Y(905) } as const][id % 4]!
  const sound = (s: string, k: number): string => (k % 2 ? s.replaceAll('sh', 's').replaceAll('v', 'w') : s.replaceAll('k', 'kh').replaceAll('t', 'th'))
  ;['Taruin', 'Low Taruin', 'Ishkar', 'Merothi', 'Hill Taruin', 'Vesh', 'Coast Ishkar'].forEach((name, k) => {
    const parent = w.languages.get([1, 3, 1, 3, 3, 5, 5][k]!)!
    w.languages.create((id) => ({
      ...l1, id, name, familyId: 1, parentId: parent.id, foundedTick: parent.foundedTick + Y(160 + k * 35), endedTick: k === 5 ? Y(1020) : -1, speakers: k === 5 ? 0 : 60 + k * 40, script: k === 0 ? { ...l1.script! } : kind(id),
      lexicon: Object.fromEntries(Object.entries(parent.lexicon).map(([c, v], i) => [c, i % 3 === k % 3 ? sound(v, k) : v])), changes: ['k became kh', 's became sh before i', 'vowels at the end of words fell silent'],
      grammar: { order: 'SOV', cases: 4, tones: 0, plural: '-ka', adjective: 'before', politeness: k % 2 === 0 }, stress: 'penultimate', loans: { road: 5, king: 5, war: 1 }, nameMeanings: { Taruvel: 'river of the people' },
      dialects: [{ name: 'Harbour speech', settlementId: 1, divergence: 0.18 }, { name: 'Upland speech', settlementId: third.id, divergence: 0.61 }],
    }))
  })
  // Faiths
  const r1 = w.religions.get(1)!
  Object.assign(r1, { name: 'The River Oath', foundedTick: Y(210), kind: 'animism' })
  const faith = (name: string, parentId: number, from: number, to = -1) => w.religions.create((id) => ({
    ...r1, id, name, parentId, foundedTick: Y(from), endedTick: to < 0 ? -1 : Y(to), kind: 'polytheism', founderId: 9, leaderId: 21, zeal: 0.72, tolerance: 0.31, hierarchy: 0.84, institution: 'the Assembly of Reed Keepers', seatId: 1, peakAdherents: 910, adherents: to < 0 ? 300 : 0,
    deities: [{ name: 'Ongar', domain: 'river floods' }, { name: 'Amba', domain: 'birth and grain' }, { name: 'Morush', domain: 'the dead and the sea' }, { name: 'Shinar', domain: 'night travel' }],
    creation: 'Before there was land, Ongar drank the sea and grew heavy. What she could not hold ran out of her hands and became the Vel, and the mud it carried became the first field',
    myths: ['In the flood of year 402 the Vel took nine houses of Taruvel. The people say Morush asked for them by name.', 'A wolf led the first families over the ice and was given a grave like a person.', 'The mountain Dorun once walked to the sea and came back ashamed.', 'Shinar counts the fires each night and wakes whoever let theirs go out.'],
    rituals: ['The first water of spring is poured back into the river', 'The dead are floated past the last house at dusk', 'Nobody lights a fire on the longest night until the priest has'], tenets: ['Never sell water', 'Feed a guest before asking a name', 'Do not name the dead after dark'],
    sacredCells: [{ cell: near[8]!, name: 'The Bend of Nine Houses', why: 'the flood of year 402 was stopped here', visitors: 118 }, { cell: near[30]!, name: 'Mount Dorun', why: 'smoke was seen on its summit the year the faith began' }],
  }))
  faith('The Temple of Four Waters', 1, 604); faith('The Reformed Waters', 2, 905); faith('The Silent Bank', 2, 840, 1101); faith('The Lamp Keepers', 3, 1130)
  // Peoples
  const c1 = w.cultures.get(1)!
  Object.assign(c1, {
    name: 'Taruin', axes: Float32Array.from([0.72, 0.4, 0.22, 0.81, 0.66, 0.9, 0.58, 0.47, 0.35, 0.15]), style: { roof: 'tiered', wall: 0xb79a72, trim: 0x6e3f2b, cloth: 0x2f5964, clothAccent: 0xd9a441, ornament: 0.7 },
    art: 'Painted river reeds and long-necked birds on pale clay, because clay is plentiful on the lower Vel', music: 'Low reed pipes and hand drums, played in the evening when the boats are in', architecture: 'Tiered timber halls on stone footings, raised above the flood line', cuisine: 'River fish, flatbread and sour berries', clothing: 'Blue-dyed wool with a yellow border', philosophy: '', morals: 'A promise made beside water cannot be taken back',
    customs: ['The youngest speaks first at a council', 'A house is swept from the door inward', 'Travellers leave a knot on the ferry post'], celebrations: [{ name: 'Nine Houses', season: 0, about: 'The names of those lost to the flood are read aloud', eventId: 2 }, { name: 'First Boats', season: 1, about: 'Boats are painted and raced to the sea' }],
    works: [{ title: 'The Ferryman’s Count', form: 'epic', personId: 5, by: 'Ran4 Oruk', tick: Y(1104), settlementId: 1, eventId: 3, merit: 9 }], goldenAge: { sinceTick: Y(1090), endTick: Y(1140), eventId: 3, settlementId: 1 },
  })
  w.cultures.get(2)!.name = 'Ishkari'
  w.cultures.create((id) => ({ ...c1, id, name: 'Merothi', parentId: 1, foundedTick: Y(760), adherents: 70, style: { ...c1.style, roof: 'conical' } }))
  w.cultures.create((id) => ({ ...c1, id, name: 'Old Hill People', parentId: 1, foundedTick: Y(500), endedTick: Y(890), adherents: 0 }))
  for (const [name, parentId, from, ax] of [['Ganism', 0, 1010, [0.7, -0.5, 0.6, 0.4, 0.3, -0.2, 0.1]], ['Betism', 1, 1120, [-0.6, 0.8, -0.4, -0.7, -0.2, -0.6, 0.5]]] as const) w.ideologies.create((id) => ({ id, name, parentId, foundedTick: Y(from), endedTick: -1, axes: Float32Array.from(ax), founderId: 14, summary: 'Betism holds that land and wealth should be shared, a people should live within its own borders and no ruler may stand above the people', adherents: 90 }))
  for (let r = 0; r < w.people.count; r++) {
    w.people.religion[r] = rng.weighted([0, 2, 5, 2, 0, 1]); w.people.language[r] = w.people.settlement[r] === 1 ? 2 : 4; w.people.ideology[r] = rng.weighted([5, 2, 1]); w.people.fame[r] = rng.next() * 5
    if (rng.chance(0.12)) { w.people.settlement[r] = third.id; w.people.culture[r] = 3 }
    if (rng.chance(0.06)) w.people.infection[r] = 2
    if (rng.chance(0.2)) w.people.immune[r * 6] = 2
  }
  // Wildlife
  const deer = w.species.get(1)!
  type Look = Species['look']
  const add = (name: string, guild: Guild, bodyPlan: Look['bodyPlan'], kg: number, look: Partial<Look>, extra: Partial<Species> = {}): Species => w.species.create((id) => ({ ...deer, id, name, guild, bodyMassKg: kg, domesticable: false, pop: Float32Array.from([rng.int(900, 90000), 0]), look: { ...deer.look, bodyPlan, horns: 0, tail: 0.3, mane: 0, ...look }, ...extra }))
  Object.assign(deer, { name: 'Glade deer', guild: 'browser' })
  add('Umber wolf', 'predator', 'quadruped', 42, { color: 0x77787c, accent: 0xd0d1d3, tail: 0.7, mane: 0.3 }, { prey: [1, 6, 8], aggression: 0.55 })
  add('Dune lion', 'apex', 'cat', 190, { color: 0xc8963e, accent: 0x7a5320, tail: 0.8, mane: 0.9 }, { prey: [1, 5, 6], aggression: 0.85 })
  add('Ice bear', 'apex', 'bear', 480, { color: 0xe9e6de, accent: 0x8d8a84, tail: 0.1 }, { prey: [1] })
  add('Marsh ox', 'grazer', 'quadruped', 700, { color: 0x5e4431, accent: 0xa98a66, horns: 0.9, tail: 0.5 }, { domesticable: true, domesticatedTick: Y(910) })
  add('Steppe horse', 'grazer', 'quadruped', 330, { color: 0x7b4128, accent: 0x3b2a1a, tail: 0.8, mane: 0.9 })
  add('Frost mammoth', 'grazer', 'quadruped', 4800, { color: 0x6f5a45, accent: 0xd9ceb5, horns: 1, tail: 0.3, mane: 0.5 }, { extinctTick: Y(870), pop: new Float32Array(2) })
  add('Heath hare', 'small_mammal', 'rodent', 3, { color: 0xa58a62, accent: 0xefe0c0, tail: 0.1 })
  add('Oak squirrel', 'small_mammal', 'rodent', 0.6, { color: 0x9a4f2e, accent: 0xe0c9a4, tail: 0.95 })
  add('Marsh heron', 'bird', 'bird', 3, { color: 0x5a6572, accent: 0xb9c1c8, tail: 0.2, mane: 0.4 }, { prey: [13] })
  add('Lake char', 'fish', 'fish', 1, { color: 0xb4babf, accent: 0x5f676e, tail: 0.4 }, { marine: true })
  add('Tide shark', 'fish', 'fish', 300, { color: 0x5f7f86, accent: 0x35506b, tail: 0.9 }, { marine: true })
  add('Reed trout', 'fish', 'fish', 3, { color: 0x6a664a, accent: 0xd9a441, tail: 0.5 })
  add('Blue whale', 'sea_mammal', 'whale', 28000, { color: 0x35506b, accent: 0xb9c1c8, tail: 1 }, { marine: true })
  add('River crocodile', 'predator', 'reptile', 320, { color: 0x4f5a4a, accent: 0x8a8f7a, tail: 1, horns: 0.2 }, { prey: [1, 5, 13] })
  add('Ringed beetle', 'decomposer', 'insect', 0.002, { color: 0x2f2c2b, accent: 0x6e655c })
  add('Tide krill', 'plankton', 'insect', 0.001, { color: 0xc4644c, accent: 0xefe0c0, tail: 0.6 }, { marine: true })
  add('Pale moth', 'insect', 'insect', 0.001, { color: 0xd9ceb5, accent: 0x9c8a6c })
  add('Thorn boar', 'omnivore', 'quadruped', 110, { color: 0x4f4a33, accent: 0x9c8a6c, horns: 0.3, tail: 0.2, mane: 0.4 })
  add('Dusk antelope', 'grazer', 'quadruped', 60, { color: 0xc8aa78, accent: 0x3a3240, horns: 0.7, tail: 0.2 })
  deer.pop = Float32Array.from([41800, 0])
  // Sickness
  w.diseases.create((id) => ({ id, name: 'Grey cough', parentId: 0, emergedTick: Y(980), extinctTick: Y(1130), reservoirSpecies: 5, transmission: 'air', contagion: 3.4, lethality: 0.21, duration: 1, immunity: 9999, symptoms: 'deep cough, fever and blood in the phlegm', cases: 0, totalCases: 2140, totalDeaths: 402, eventId: 0 }))
  w.diseases.create((id) => ({ id, name: 'Bitter cough', parentId: 1, emergedTick: Y(1121), extinctTick: -1, reservoirSpecies: 0, transmission: 'air', contagion: 2.8, lethality: 0.12, duration: 2, immunity: 60, symptoms: 'a dry cough that lasts for weeks, fever and weakness', cases: 48, totalCases: 611, totalDeaths: 64, eventId: 0,
    outbreaks: [{ settlementId: 1, startTick: w.tick - 5, lastTick: w.tick, current: 31, peak: 44, cases: 120, deaths: 11, eventId: 0, fromId: 2, how: 'traders on the road from Ishkadun brought it', causes: [], quarantined: true, peaked: true }, { settlementId: 2, startTick: w.tick - 7, lastTick: w.tick, current: 17, peak: 60, cases: 171, deaths: 19, eventId: 0, fromId: 0, how: '', causes: [], quarantined: false, peaked: true }] }))
  // The place
  const spot = near[3]!
  p.river[spot] = 44; p.downstream[spot] = near[9]!; p.farmed[spot] = 0.31; p.deposits.create((id) => ({ id, cell: spot, kind: 'copper', initial: 900, remaining: 410, discovered: true }))
  p.deposits.create((id) => ({ id, cell: spot, kind: 'clay', initial: 900, remaining: 870, discovered: true }))
  w.maps.get(1)!.ores = p.deposits.filter((d) => d.discovered).map((d) => d.id); w.maps.get(2)!.ores = [p.deposits.find((d) => d.kind === 'clay')!.id]
  p.temp[spot] = p.tempMean[spot]! + 420; p.rain[spot] = 74
  p.features.push({ kind: 'river', name: 'The Vel', cell: spot, size: 44, namedByCulture: 1 }, { kind: 'mountains', name: 'Dorun Heights', cell: near[60]!, size: 12, namedByCulture: 1 })
  // History: a drought that ends in war
  const now = w.tick
  const say = (y: number, type: Parameters<typeof emitEvent>[1]['type'], title: string, cause: string, causes: number[], more: Partial<Parameters<typeof emitEvent>[1]> = {}): number => { w.tick = Y(y) + 1; return emitEvent(w, { type, importance: 2, title, description: `${title}.`, cause, causes, cell: a.cell, settlements: [1], civs: [1], ...more }) }
  const dry = say(1196, 'drought', 'Drought settles over the lower Vel', 'Three seasons of failed rain', [])
  const warm = say(1197, 'climate_shift', 'Summers on the plain grow hotter', 'A warm phase of the natural cycle', [])
  const famine = say(1198, 'famine', 'Taruvel goes hungry', 'The harvest fell to 41 percent of what the town needs', [dry, warm])
  const prices = say(1198, 'market', 'Grain prices triple in Taruvel', 'Stores were nearly empty', [famine])
  const flight = say(1199, 'migration', '63 people leave Taruvel for Ishkadun', 'Two years of hunger', [famine, prices])
  const raid = say(1201, 'raid', 'Taruvel raiders take the Ishkadun granary', 'Hunger at home and a full store across the river', [famine])
  const war = say(1202, 'war_declared', 'The Ishkari Realm declares war on the Kingdom of Taru', 'The raid on the Ishkadun granary was never paid for', [raid, flight], {
    importance: 4, description: 'The Ishkari council voted for war after the Kingdom of Taru refused to return the grain taken from Ishkadun. It is the first war between two polities on the Vel.',
    civs: [1, 2], settlements: [1, 2], people: [3, 5, 9, 14, 21, 33, 40, 52], consequences: ['Trade between Taruvel and Ishkadun stopped', 'Every household in Ishkadun owed one spear', 'The Kingdom of Taru called in its harvest early'], data: { goal: 'revenge', soldiers: 118, grainTaken: 4210, warId: 1, key: 'war:1' },
  })
  const field = say(1203, 'battle', 'Battle of the Nine Houses', 'Both armies wanted the ford', [war])
  say(1203, 'embargo', 'Ishkadun closes its harbour to Taru boats', 'The two peoples are at war', [war])
  const siege = say(1205, 'siege', 'Taruvel is besieged', 'The Taru army lost at the ford', [field])
  say(1206, 'famine', 'Hunger inside the walls of Taruvel', 'No grain reached the town for a year', [siege, dry])
  w.tick = now
  w.wars.create((id) => ({
    id, name: 'War of the Granary', goal: 'revenge', kind: 'interstate', attackers: [2], defenders: [1], startTick: Y(1202) + 1, endTick: -1, score: 38, casualties: { attackers: 61, defenders: 94, civilians: 37 }, campaignDeaths: [14, 6], outcome: '', causeEventId: raid, eventId: war, guerrilla: 0.3,
    battles: [{ tick: Y(1203) + 1, cell: near[8]!, name: 'Battle of the Nine Houses', winner: 2, losses: [22, 41], eventId: field }, { tick: Y(1204), cell: near[9]!, name: 'Fight at Meroth ford', winner: 1, losses: [27, 12], eventId: 0 }, { tick: Y(1205) + 2, cell: a.cell, name: 'Assault on Taruvel', winner: 2, losses: [12, 41], eventId: siege }],
  }))
  w.armies.create((id) => ({ id, civId: 2, warId: 1, name: 'Host of Ishkadun', commanderId: 430, soldiers: Array.from({ length: 84 }, (_, i) => 430 + i), cell: a.cell, targetCell: a.cell, path: [], homeId: 2, supplies: 120, morale: 0.71, training: 0.44, state: 'besieging' }))
  w.hazards.create((id) => ({ id, kind: HAZARD_KINDS[0], cell: spot, cells: near.slice(0, 30), startTick: w.tick - 3, endTick: w.tick + 4, severity: 0.8, eventId: dry, name: '' }))
  observe(w).record.flow!.fill(0.42)
  for (const s of w.settlements) { s.population = 0; for (let r = 0; r < w.people.count; r++) if (w.people.settlement[r] === s.id) s.population++ }
  return w
}

const PANELS: Record<string, FC<{ id: number }>> = { religion: ReligionPanel, language: LanguagePanel, culture: CulturePanel, ideology: IdeologyPanel, species: SpeciesPanel, disease: DiseasePanel, cell: CellPanel, event: EventPanel, war: WarPanel }
const w = sample()
actions.setWorld(w, 'live')
actions.addEvents([...w.history.pending])
document.body.style.overflow = 'auto'
const show = q.get('show') ?? 'religion:2,language:2,culture:1'
const width = Number(q.get('w') ?? 420)
createRoot(document.getElementById('root')!).render(show === 'creatures'
  ? <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 20, padding: 20 }}>{w.species.all().map((s) => <figure key={s.id} style={{ margin: 0 }}><Creature species={s} width={220} height={150} title={s.name} /><figcaption>{s.name}</figcaption></figure>)}</div>
  : <div style={{ display: 'flex', gap: 20, padding: width < 400 ? 0 : 20, alignItems: 'flex-start' }}>{show.split(',').map((x) => { const [k, id] = x.split(':'); const P = PANELS[k!]!; return <section key={x} className="k-panel" style={{ width, flex: 'none', boxSizing: 'border-box', padding: 20 }}><P id={id === 'spot' ? w.planet.features[0]!.cell : Number(id)} /></section> })}</div>)
await document.fonts.ready
for (const name of q.get('click')?.split('|') ?? []) {
  await new Promise((r) => setTimeout(r, 150))
  for (const b of document.querySelectorAll('button')) if (b.textContent?.includes(name)) { b.click(); break }
}
setTimeout(() => { (window as unknown as Record<string, unknown>)['__READY__'] = true }, 500)
