import { createElement } from 'react'
import type { FunctionComponent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it } from 'vitest'
import { FLAG, GOODS, TECH_INDEX } from '../../src/sim/constants.ts'
import { bitSet } from '../../src/sim/core/bitset.ts'
import type { Civ, HistoricalEvent, PersonRecord, War, World } from '../../src/sim/types.ts'
import { offersOf } from '../../src/sim/systems/techrules.ts'
import { aimOf, figuresOf, goodsOf, membersOf, withinReach } from '../../src/web/panels/civData.ts'
import { EventHistory } from '../../src/web/panels/civParts.tsx'
import { EventPanel, rations, WarPanel } from '../../src/web/panels/EventPanel.tsx'
import { choices, regionChoices } from '../../src/web/panels/historyParts.tsx'
import { EVERYONE, livingMaps, viewers } from '../../src/web/panels/map/areas.ts'
import { needs } from '../../src/web/panels/measures/TechGraph.tsx'
import { CellPanel, SpeciesPanel } from '../../src/web/panels/NaturePanels.tsx'
import { SettlementPanel } from '../../src/web/panels/SettlementPanel.tsx'
import { feedRows } from '../../src/web/panels/timeline/feedModel.ts'
import { LanguagePanel } from '../../src/web/panels/WorldviewPanels.tsx'
import { endOf } from '../../src/web/shell/entity.ts'
import { buildIndex, pastPeople, search } from '../../src/web/shell/searchIndex.ts'
import { deadNames, extendHistory, showHistory } from '../../src/web/state/archive.ts'
import { recallFollow } from '../../src/web/state/follow.ts'
import { createLocalArchive, deadName } from '../../src/web/state/localArchive.ts'
import { actions, getState, setState } from '../../src/web/state/store.ts'
import { bareWorld } from '../helpers.ts'

const tech = (t: keyof typeof TECH_INDEX): number => TECH_INDEX[t]
const event = (id: number, patch: Partial<HistoricalEvent>): HistoricalEvent =>
  ({ id, tick: 100, type: 'era', importance: 2, title: `Event ${id}`, description: '', cell: -1, people: [], settlements: [], civs: [], cause: 'test', causes: [], consequences: [], data: {}, ...patch })
const record = (id: number, patch: Partial<PersonRecord> = {}): PersonRecord => ({
  id, given: `P${id}`, family: 'Old', sex: 0, born: 0, died: 120, cause: 'old_age', mother: 0, father: 0, spouse: 0, children: 0, birthSettlement: 1, settlement: 1, civ: 0, culture: 1, language: 1, religion: 1,
  occupation: 0, fame: 0, flags: 0, traits: [], personality: [], skills: [], memories: [], deathEvent: 1, ...patch,
})
const found = (w: World): Civ => {
  const civ = w.civs.create((id) => ({
    id, name: 'Tarv', demonym: 'Tarv', kind: 'chiefdom', color: 0xaa8844, foundedTick: 100, endedTick: -1, endCause: '', parentId: 0, overlordId: 0, capitalId: 1, cultureId: 1, languageId: 1, religionId: 1, ideologyId: 0,
    government: { kind: 'chiefdom', sinceTick: 100, legitimacy: 0.6, corruption: 0.1, stability: 0.7, taxRate: 0, succession: 'heir', term: 0, nextContestTick: 0 },
    leaderId: 0, leaders: [], laws: [], institutions: [], factions: [], treasury: 0, currency: null, population: 60, area: 4200, known: new Uint32Array(4), mapId: 1, militaryStrength: 0, soldiers: 0, warWeariness: 0, output: 100, growth: 0, crisis: 0,
    series: { tick: [], population: [], area: [], output: [], tech: [], stability: [] },
  }) as unknown as Civ)
  w.settlements.must(1).civId = civ.id
  civ.known.set(w.settlements.must(1).known)
  return civ
}
let w: World
const open = (events: HistoricalEvent[] = []): void => { setState({ selection: null, follow: null, events }); actions.setWorld(w, 'live') }
const html = <P extends object>(panel: FunctionComponent<P>, props: P): string => renderToStaticMarkup(createElement(panel, props)).replaceAll('&quot;', '"').replaceAll('&#x27;', "'")
const text = <P extends object>(panel: FunctionComponent<P>, props: P): string => html(panel, props).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
beforeEach(() => { w = bareWorld(); open() })

const button = (t: string): RegExp => new RegExp(`<button[^>]*>${t}</button>`)

describe('goods and prices', () => {
  it('gives prices in food and ranks products by what they are worth', () => {
    const s = w.settlements.must(1), G = (g: string): number => GOODS.indexOf(g as (typeof GOODS)[number])
    s.produced[G('wood')] = 100
    s.produced[G('machines')] = 4
    s.stock[G('machines')] = 1
    s.price[G('machines')] = 1.2
    s.produced[G('food')] = 60
    expect(goodsOf([s]).find((g) => g.good === G('machines'))).toMatchObject({ price: expect.closeTo(1.2), worth: expect.closeTo(30) })
    const civ = found(w)
    expect(html(SettlementPanel, { id: 1 })).not.toBe('')
    const rows = [...goodsOf(membersOf(w, civ.id))].sort((a, b) => b.made * b.worth - a.made * a.worth).map((g) => GOODS[g.good])
    expect(rows.slice(0, 3)).toEqual(['machines', 'food', 'wood'])
  })
})

describe('wars', () => {
  it('are described by kind and goal together', () => {
    expect(aimOf({ kind: 'rebellion', goal: 'liberation' })).toBe('bondage')
    expect(aimOf({ kind: 'rebellion', goal: 'resources' })).toBe('dues')
    expect(aimOf({ kind: 'raid', goal: 'raid' })).toBe('feud')
    expect(aimOf({ kind: 'interstate', goal: 'raid' })).toBe('raid')
    expect(aimOf({ kind: 'interstate', goal: 'liberation' })).toBe('liberation')
    const civ = found(w)
    const war = w.wars.create((id) => ({ id, name: 'Tarv Rebellion', kind: 'rebellion', goal: 'liberation', attackers: [civ.id], defenders: [], startTick: 380, endTick: -1, score: 0, casualties: { attackers: 0, defenders: 0, civilians: 0 }, battles: [], outcome: '', causeEventId: 0, eventId: 0, guerrilla: 0 }) as War)
    expect(text(WarPanel, { id: war.id })).toContain('A rebellion against bondage.')
  })
  it('say how long the food of an army lasts at what a soldier eats on campaign', () => {
    expect(rations({ supplies: 15, soldiers: Array.from({ length: 10 }, (_, i) => i + 1) })).toBe('food for 3 seasons on campaign')
    expect(rations({ supplies: 30, soldiers: Array.from({ length: 10 }, (_, i) => i + 1) })).toBe('food for 6 seasons on campaign')
    expect(rations({ supplies: 0, soldiers: [1] })).toBe('out of food')
  })
})

describe('technologies', () => {
  it('name the materials a place must have', () => {
    expect(needs(tech('bronze'))).toMatch(/^It needs .*copper working.*\. The place must have tin and copper, nearby or through trade\.$/)
    expect(needs(tech('fire'))).toBe('It needs no earlier technology.')
    expect(needs(tech('sail'))).toContain('The place must have')
  })
  it('come within reach place by place, with its own knowledge, materials and people', () => {
    const civ = found(w), [a, b] = [w.settlements.must(1), w.settlements.must(2)]
    b.civId = civ.id
    const members = membersOf(w, civ.id), t = tech('bronze')
    const has = (r: ReturnType<typeof withinReach>, list: 'ready' | 'hard'): boolean => r[list].includes(t)
    // Known in the union of the two places, but in neither of them alone: nobody is prepared.
    bitSet(a.known, tech('copper_working'))
    bitSet(b.known, tech('kiln'))
    for (const s of members) civ.known.forEach((_, i) => { civ.known[i]! |= s.known[i]! })
    let r = withinReach(w, civ, members)
    expect(has(r, 'ready') || has(r, 'hard') || r.short.some((x) => x.tech === t)).toBe(false)
    // Prepared, but without tin.
    bitSet(a.known, tech('kiln'))
    r = withinReach(w, civ, members)
    expect(r.short.find((x) => x.tech === t)!.lacks.flat()).toContain('tin')
    expect(has(r, 'ready')).toBe(false)
    // Tin and copper arrive through trade; then only skill can be missing.
    a.stock[GOODS.indexOf('tin')] = a.stock[GOODS.indexOf('copper')] = 1000
    r = withinReach(w, civ, members)
    expect(offersOf(w, a)).toBeGreaterThan(0)
    expect(r.short.some((x) => x.tech === t)).toBe(false)
    expect(has(r, 'ready') || has(r, 'hard')).toBe(true)
  })
})

describe('important people', () => {
  it('include the dead, with their roles, also after the civilization has ended', () => {
    const civ = found(w), events = [
      event(5, { importance: 3, title: 'The wall was built', civs: [civ.id], people: [905] }),
      event(6, { importance: 4, title: 'Tarv met Oru', civs: [civ.id, 99], people: [901, 906] }),
      event(7, { importance: 1, title: 'A feast', civs: [civ.id], people: [907] }),
    ]
    civ.leaders.push({ personId: 901, name: 'Ada Tarvi', fromTick: 100, toTick: 180, how: 'chosen', end: 'died' })
    w.tech.first[tech('wheel')] = { tick: 150, inventorId: 902, inventorName: 'Bo Tarvi', settlementId: 1, civId: civ.id, how: '', eventId: 3 }
    w.settlements.must(1).founderId = 903
    w.religions.must(1).founderId = 904
    const list = figuresOf(w, civ, membersOf(w, civ.id), events)
    expect(list.map((f) => f.id).sort()).toEqual([901, 902, 903, 904, 905])
    expect(list.find((f) => f.id === 902)).toMatchObject({ name: 'Bo Tarvi', roles: [{ text: 'First in the world to work out the wheel, year 37', event: 3 }] })
    expect(list.find((f) => f.id === 901)!.roles.map((r) => r.text)).toEqual(['Led it from year 25 to 45', 'Tarv met Oru, year 25'])
    // Of an ended civilization the rulers and the events remain.
    w.settlements.must(1).civId = 0
    civ.endedTick = 200
    expect(figuresOf(w, civ, [], events).map((f) => f.id)).toEqual(expect.arrayContaining([901, 902, 905]))
  })
})

describe('event details', () => {
  it('turn stored ids into names and drop those that mean nothing', () => {
    open([
      event(11, { type: 'festival', title: 'A feast', data: { culture: 1, remembers: 12, season: 1 } }), event(12, { title: 'The great flood' }),
      event(13, { type: 'culture_shift', data: { culture: 1, previous: 2 } }), event(14, { type: 'discovery', data: { deposit: 2671, kind: 'salt', size: 97360 } }), event(15, { type: 'culture_split', data: { culture: 2, parent: 1, difference: 31 } }),
    ])
    expect(text(EventPanel, { id: 11 })).toMatch(/Remembers The great flood Season Summer/)
    expect(text(EventPanel, { id: 13 })).toMatch(/Previous Teva/)
    expect(text(EventPanel, { id: 15 })).toMatch(/Parent Oru /)
    const deposit = text(EventPanel, { id: 14 })
    expect(deposit).not.toMatch(/2,671|Deposit/)
    expect(deposit).toMatch(/Kind Salt/)
  })
})

describe('places and nature', () => {
  it('links a hazard only to an event that exists, and leads to the history of the region', () => {
    const { cell } = w.settlements.must(1)
    const hazard = w.hazards.create((id) => ({ id, kind: 'drought', name: '', cell, cells: [cell], severity: 0.4, startTick: 390, endTick: 420, eventId: 0 }) as unknown as World['hazards'] extends { create(f: (id: number) => infer T): unknown } ? T : never)
    expect(html(CellPanel, { id: cell })).not.toMatch(button('See the event'))
    hazard.eventId = 9
    expect(html(CellPanel, { id: cell })).toMatch(button('See the event'))
    expect(html(CellPanel, { id: cell })).toMatch(button('Read the history of this region'))
  })
  it('states temperature limits as usual winters and summers', () => {
    expect(text(SpeciesPanel, { id: 1 })).toContain('where a usual winter is no colder than −20.0 °C and a usual summer no warmer than 32.0 °C')
  })
  it('explains a place name that an older language gave', () => {
    const parent = w.languages.must(1)
    parent.nameMeanings = { Orun: 'white river' }
    w.languages.must(2).parentId = 1
    w.settlements.must(1).languageId = 2
    expect(text(LanguagePanel, { id: 2 })).toMatch(/Orun \(white river\)/)
    expect(text(SettlementPanel, { id: 1 })).toContain('It means “white river”')
  })
})

describe('the past', () => {
  const past = [record(9001, { given: 'Ansa', fame: 12, settlement: 2 }), record(9002, { given: 'Bero', flags: FLAG.leader })]
  it('offers the dead by name beside the living', () => {
    const dead = past.map(deadName)
    expect(choices(w, 'person', 'ansa')).toEqual([])
    expect(choices(w, 'person', 'ansa', { dead })).toEqual([{ id: 9001, label: 'Ansa Old', detail: 'died 30, Tevan' }])
    expect(choices(w, 'family', '', { dead })[0]!.id).toBe(9001)
    const hits = search([...buildIndex(w), ...pastPeople(w, dead)], 'ansa').hits
    expect(hits).toEqual([{ to: { kind: 'person', id: 9001 }, name: 'Ansa Old', about: 'Died in year 30, aged 30, Tevan', group: 'People of the past' }])
    expect(search([...buildIndex(w), ...pastPeople(w, dead)], 'orun').hits[0]!.group).toBe('Settlements')
  })
  it('knows everyone who died in a private world, once each', () => {
    const local = createLocalArchive()
    showHistory(w, { published: null, local, endId: 1 })
    extendHistory(w, [], past)
    w.history.pendingDead.push(record(9002, { given: 'Bero' }), record(9003, { given: 'Cida' }))
    expect(deadNames().map((d) => d.name).sort()).toEqual(['Ansa Old', 'Bero Old', 'Cida Old'])
    showHistory(w, { published: null, local: null, endId: 1 })
  })
  it('offers to load what a private world has stored away', () => {
    const local = createLocalArchive()
    showHistory(w, { published: null, local, endId: 1 })
    extendHistory(w, Array.from({ length: 5000 }, (_, i) => event(i + 1, { tick: 1 + Math.floor(i / 20), importance: 0 })), [])
    const all = (): boolean => true
    const page = text(EventHistory, { w, matches: all, from: 0, to: 400 })
    expect(page).toMatch(/One part of the stored history of these years is not loaded/)
    expect(page).toContain('Load the complete record')
    showHistory(w, { published: null, local: null, endId: 1 })
    expect(text(EventHistory, { w, matches: all, from: 0, to: 400 })).not.toContain('Load the complete record')
  })
  it('puts regions with a history first and names the sea', () => {
    const land = w.planet.regions[0]!.cells[5]!, sea = w.planet.regions[1]!.cells[5]!
    const list = regionChoices(w, [event(1, { cell: sea }), event(2, { cell: sea }), event(3, { cell: land }), event(4, { settlements: [1] })])
    expect(list.map((r) => [r.id, r.marine, r.detail])).toEqual([[0, false, 'Inhabited, 2 events loaded'], [1, true, '2 events loaded']])
    expect(choices(w, 'region', '').map((r) => r.id)).toEqual([0])
  })
})

describe('following', () => {
  it('is remembered per shared world and only for things that exist there', () => {
    actions.follow({ kind: 'settlement', id: 2 })
    expect(recallFollow(w)).toEqual({ kind: 'settlement', id: 2 })
    const other = bareWorld()
    other.meta.id = 'elsewhere'
    expect(recallFollow(other)).toBeNull()
    // A private copy keeps its own.
    actions.setWorld(w, 'sandbox')
    actions.follow(null)
    expect(recallFollow(w)).toEqual({ kind: 'settlement', id: 2 })
    actions.setWorld(w, 'live')
    actions.follow({ kind: 'person', id: w.people.nextId })
    expect(recallFollow(w)).toBeNull()
    actions.follow(null)
    expect(recallFollow(w)).toBeNull()
    expect(getState().follow).toBeNull()
  })
  it('limits the event list to whom it is about, and finds the event that ended them', () => {
    const list = [event(1, { settlements: [2] }), event(2, { settlements: [1] }), event(3, { type: 'settlement_abandoned', importance: 1, settlements: [2, 1] })]
    const ids = (rows: ReturnType<typeof feedRows>): number[] => rows.flatMap((r) => (r.kind === 'event' ? [r.event.id] : []))
    expect(ids(feedRows(list, 'all', 0, { kind: 'settlement', id: 2 }))).toEqual([3, 1])
    expect(endOf(w, list, { kind: 'settlement', id: 2 })).toBeNull()
    w.settlements.must(2).endedTick = 100
    w.settlements.must(1).endedTick = 100
    expect(endOf(w, list, { kind: 'settlement', id: 2 })).toEqual({ tick: 100, event: 3 })
    expect(endOf(w, list, { kind: 'settlement', id: 1 })).toEqual({ tick: 100, event: 0 })
  })
})

describe('maps', () => {
  it('unites the maps of all living peoples', () => {
    bitSet(w.maps.must(1).cells, 3)
    bitSet(w.maps.must(2).cells, 40)
    const { everyone } = viewers(w)
    expect(livingMaps(w)).toHaveLength(2)
    expect(everyone).toMatchObject({ key: EVERYONE })
    expect([everyone!.cells[0], everyone!.cells[1]]).toEqual([1 << 3, 1 << 8])
    // The maps themselves stay as they are.
    expect(w.maps.must(1).cells[1]).toBe(0)
    w.settlements.must(2).endedTick = 300
    expect(viewers(w).everyone!.cells[1]).toBe(0)
  })
})
