import { describe, expect, it } from 'vitest'
import { BUILDINGS, CULTURE_AXES, GOODS, OCCUPATIONS, TECH_INDEX } from '../../src/sim/constants.ts'
import type { Tech } from '../../src/sim/constants.ts'
import { bitSet } from '../../src/sim/core/bitset.ts'
import { nearestCell } from '../../src/sim/core/grid.ts'
import { Rng } from '../../src/sim/core/rng.ts'
import { createContext, recount } from '../../src/sim/engine.ts'
import { createCulture, culturalSimilarityOfSettlements, cultureDistance, cultureSystem, refreshCulture } from '../../src/sim/systems/culture.ts'
import { kmBetween } from '../../src/sim/systems/culture/means.ts'
import type { Civ, Culture, HistoricalEvent, Settlement, War, World } from '../../src/sim/types.ts'
import { bareWorld } from '../helpers.ts'

const ax = (a: (typeof CULTURE_AXES)[number]): number => CULTURE_AXES.indexOf(a)
const occ = (o: (typeof OCCUPATIONS)[number]): number => OCCUPATIONS.indexOf(o)
/** Runs only the culture system. Residents are kept the same age so that a fixed population can stand in for generations. */
function run(w: World, years: number, each?: (w: World) => void): HistoricalEvent[] {
  const from = w.history.pending.length
  for (let t = 0; t < years * 4; t++) {
    w.tick++
    for (let r = 0; r < w.people.count; r++) w.people.bornTick[r] = w.people.bornTick[r]! + 1
    each?.(w)
    cultureSystem.run!(createContext(w))
  }
  return w.history.pending.slice(from)
}
const work = (s: Settlement, o: (typeof OCCUPATIONS)[number], n = 40): void => { s.labor.fill(0); s.labor[occ(o)] = n }
const teach = (s: Settlement, ...techs: Tech[]): void => { for (const t of techs) bitSet(s.known, TECH_INDEX[t]) }
const text = (c: Culture): string => [c.art, c.music, c.architecture, c.cuisine, c.clothing, c.philosophy, c.morals, ...c.customs, ...c.celebrations.map((f) => `${f.name} ${f.about}`)].join(' ')
/** Puts both settlements under one culture. */
function onePeople(w: World): [Settlement, Settlement, Culture] {
  const [a, b] = w.settlements.all() as [Settlement, Settlement]
  w.people.culture.fill(a.cultureId, 0, w.people.count)
  b.cultureId = a.cultureId
  Object.assign(w.cultures.must(2), { endedTick: 0, adherents: 0 })
  return [a, b, w.cultures.must(a.cultureId)]
}
const war = (w: World, civId: number): War => w.wars.create((id) => ({
  id, name: 'the River War', goal: 'territory', kind: 'interstate', attackers: [civId], defenders: [99], startTick: w.tick, endTick: -1, score: 0, casualties: { attackers: 0, defenders: 0, civilians: 0 }, battles: [], outcome: '', causeEventId: 0,
  eventId: createContext(w).emit({ type: 'war_declared', importance: 3, title: 'The River War began', description: 'War.', cause: 'A dispute over a ford.', settlements: [1], civs: [civId] }), guerrilla: 0,
}))

describe('culture', () => {
  it('describes only what the people have, and updates when that changes', () => {
    const w = bareWorld({ techs: ['stone_tools', 'fire'] })
    const s = w.settlements.must(1), c = w.cultures.must(1)
    refreshCulture(w, c)
    const before = text(c)
    expect(before).not.toMatch(/drum|flute|woven|cloth|pots|bronze|brick|wheat|barley|maize|sorghum|deer|write|printed/i)
    expect(c.style.roof).toBe('thatch')
    teach(s, 'hafting', 'shelter', 'music', 'agriculture', 'pottery', 'weaving', 'dyeing', 'masonry')
    s.stock[GOODS.indexOf('stone')] = 50
    s.labor[occ('farmer')] = 30; s.labor[occ('hunter')] = 10
    s.buildings[BUILDINGS.indexOf('temple')] = 1
    refreshCulture(w, c)
    expect(c.cuisine).toMatch(/clay pots/)
    expect(c.music).toMatch(/drums/)
    expect(c.clothing).toMatch(/dyed/)
    expect(c.architecture).toMatch(/cut stone|timber/)
    expect(c.architecture).toContain(`temple at ${s.name}`)
    expect(text(c)).toMatch(/plains deer/)
    expect(c.celebrations.map((f) => f.name)).toContain('Harvest Feast')
  })

  it('creates cultures shaped by land, and daughters close to their parent', () => {
    const w = bareWorld(), g = w.planet.grid
    const hot = nearestCell(g, 1, 0, 0), cold = nearestCell(g, 0.2, 0.97, 0)
    const mean = (cell: number, a: number): number => { let sum = 0; for (let i = 0; i < 40; i++) sum += createCulture(w, new Rng(i), { name: `x${cell}-${i}`, cell }).axes[a]!; return sum / 40 }
    expect(mean(cold, ax('austerity'))).toBeGreaterThan(mean(hot, ax('austerity')) + 0.05)
    const parent = createCulture(w, new Rng(1), { name: 'P', cell: hot }), child = createCulture(w, new Rng(2), { name: 'C', cell: hot, parentId: parent.id }), stranger = createCulture(w, new Rng(3), { name: 'S', cell: cold })
    expect(cultureDistance(w, parent.id, parent.id)).toBe(0)
    expect(cultureDistance(w, parent.id, child.id)).toBeLessThan(cultureDistance(w, parent.id, stranger.id))
    expect(cultureDistance(w, stranger.id, parent.id)).toBeCloseTo(cultureDistance(w, parent.id, stranger.id), 12)
  })

  it('lets war raise the martial axis and hunger raise austerity', () => {
    const calm = bareWorld(), fighting = bareWorld(), hungry = bareWorld()
    for (const w of [calm, fighting, hungry]) work(w.settlements.must(1), 'farmer')
    fighting.settlements.must(1).civId = 7
    war(fighting, 7)
    hungry.settlements.must(1).foodSecurity = 0.4
    for (const w of [calm, fighting, hungry]) run(w, 25)
    const axis = (w: World, a: number): number => w.cultures.must(1).axes[a]!
    expect(axis(fighting, ax('martial'))).toBeGreaterThan(axis(calm, ax('martial')) + 0.12)
    expect(axis(hungry, ax('austerity'))).toBeGreaterThan(axis(calm, ax('austerity')) + 0.12)
    expect(axis(fighting, ax('openness'))).toBeLessThan(axis(calm, ax('openness')))
  })

  it('records a shift caused by a long war and links it to that war', () => {
    const w = bareWorld(), s = w.settlements.must(1)
    work(s, 'farmer'); s.civId = 7
    w.cultures.must(1).axes[ax('martial')] = 0.35
    const x = war(w, 7)
    const shift = run(w, 80).find((e) => e.type === 'culture_shift' && e.data['culture'] === 1 && e.title.includes('courage'))
    expect(shift?.cause).toContain('the River War')
    expect(shift?.causes).toContain(x.eventId)
  })

  it('splits an isolated settlement from its people and keeps the books right', () => {
    const w = bareWorld()
    const [a, b, c] = onePeople(w)
    work(a, 'farmer'); work(b, 'herder')
    b.inequality = 0.4
    const split = run(w, 600).find((e) => e.type === 'culture_split')
    expect(split).toBeDefined()
    expect(split!.cause).toMatch(/km from/)
    const daughter = w.cultures.must(split!.data['culture'] as number)
    expect(daughter.parentId).toBe(c.id)
    expect(a.cultureId).not.toBe(b.cultureId)
    for (const k of w.cultures) {
      let n = 0
      for (let r = 0; r < w.people.count; r++) if (w.people.culture[r] === k.id) n++
      expect(k.adherents).toBe(n)
    }
    expect(culturalSimilarityOfSettlements(w, a, b)).toBeLessThan(culturalSimilarityOfSettlements(w, a, a))
  })

  it('grows two peoples out of one where two states share a crowded land, and none where one state rules it all', () => {
    const splits = (states: number, seed: string): HistoricalEvent[] => {
      const w = bareWorld({ seed, level: 5 }), g = w.planet.grid
      const [a] = onePeople(w)
      const near = Array.from({ length: g.count }, (_, c) => c).filter((c) => w.planet.water[c] === 0 && !w.planet.settlementAt[c] && kmBetween(w, c, a.cell) < 320)
      for (let i = 0; i < 28; i++) {
        const cell = near[Math.floor((i * near.length) / 28)]!
        const s = w.settlements.create((id) => ({ ...structuredClone(a), id, name: `Place ${id}`, cell, foundedTick: 0 }))
        w.planet.settlementAt[cell] = s.id
      }
      for (const s of w.settlements) { s.civId = states === 2 && g.pos[s.cell * 3 + 2]! > g.pos[a.cell * 3 + 2]! ? 2 : 1; work(s, 'farmer') }
      for (const id of [1, 2]) w.civs.create(() => ({ id, name: ['Tevar', 'Orun'][id - 1]!, cultureId: 1, capitalId: w.settlements.find((s) => s.civId === id)?.id ?? 0, foundedTick: 0, endedTick: -1 }) as unknown as Civ)
      expect(w.settlements.filter((s) => s.civId === 2).length > 5).toBe(states === 2)
      return run(w, 900).filter((e) => e.type === 'culture_split')
    }
    const seeds = ['a', 'b', 'c'], two = seeds.map((x) => splits(2, x)), one = seeds.map((x) => splits(1, x))
    expect(two.filter((x) => x.length > 0).length).toBeGreaterThanOrEqual(2)
    expect(two.flat().length).toBeGreaterThan(one.flat().length + 1)
    for (const x of two) expect(x.length).toBeLessThan(8)
    expect(two.flat()[0]!.cause).toMatch(/ruled one and .* the other/)
  }, 60_000)

  it('keeps close neighbours one people for far longer than distant ones', () => {
    const splits = (near: boolean): number => ['a', 'b', 'c', 'd'].filter((seed) => {
      const w = bareWorld({ seed })
      const [a, b] = onePeople(w)
      if (near) b.cell = w.planet.grid.neighbors[a.cell * 6]!
      work(a, 'forager'); work(b, 'forager')
      return run(w, 500).some((e) => e.type === 'culture_split')
    }).length
    expect(splits(true)).toBeLessThan(splits(false))
  })

  it('assimilates a minority, children first, and closes a culture that has nobody left', () => {
    const w = bareWorld(), p = w.people, far = w.settlements.must(2)
    for (let r = 0; r < p.count; r++) if (p.settlement[r] === far.id) p.culture[r] = 1
    far.cultureId = 1
    const minority: number[] = []
    for (let r = 0; r < p.count; r++) if (p.settlement[r] === 1 && r % 4 === 0) { p.culture[r] = 2; minority.push(r) }
    run(w, 12)
    const kept = (young: boolean): number => { const g = minority.filter((r) => p.ageYears(r, w.tick) < 16 === young); return g.filter((r) => p.culture[r] === 2).length / g.length }
    expect(kept(true)).toBeLessThan(kept(false))
    w.config.rates.culturalDrift = 6
    const end = run(w, 400).find((e) => e.type === 'culture_merged' && e.data['previous'] === 2)
    expect(end?.title).toBe('The last Teva took up Oru ways')
    expect(w.cultures.must(2)).toMatchObject({ adherents: 0 })
    expect(w.cultures.must(2).endedTick).toBeGreaterThan(0)
  })

  it('gives a newcomer without a culture their settlement\'s, and turns a settlement when newcomers outnumber it', () => {
    const w = bareWorld(), p = w.people, s = w.settlements.must(1)
    p.culture[0] = 0
    run(w, 1)
    expect(p.culture[0]).toBe(1)
    for (let r = 0; r < p.count; r++) if (p.settlement[r] === 2 && r % 3) p.settlement[r] = 1
    for (let r = 0; r < p.count; r++) if (p.settlement[r] === 1 && p.culture[r] === 1 && r % 2) p.settlement[r] = 2
    recount(w)
    const shift = run(w, 1).find((e) => e.type === 'culture_shift')
    expect(s.cultureId).toBe(2)
    expect(shift?.title).toContain(s.name)
  })

  it('has living makers create works about real events, and keeps a day for a disaster', () => {
    const w = bareWorld({ techs: ['fire', 'stone_tools', 'hafting', 'shelter', 'music', 'cave_art'] })
    const s = w.settlements.must(1)
    s.prosperity = 0.8
    w.people.occupation.fill(occ('artist'), 20, 40)
    const flood = createContext(w).emit({ type: 'flood', importance: 3, title: `The river flooded ${s.name}`, description: 'Water.', cause: 'Heavy spring rain.', settlements: [s.id] })
    const events = run(w, 120, () => { if (w.history.recent[0]) w.history.recent[0].tick = w.tick - 8 })
    const art = events.filter((e) => e.type === 'art' && e.settlements[0] === s.id)
    expect(art.length).toBeGreaterThan(0)
    for (const e of art) {
      expect(w.people.fame[w.people.row(e.people[0]!)]).toBeGreaterThan(0)
      expect(e.cause.length).toBeGreaterThan(20)
    }
    expect(art.some((e) => e.causes.includes(flood))).toBe(true)
    const day = w.cultures.must(1).celebrations.find((f) => f.eventId === flood)
    expect(day?.name).toBe('Day of High Water')
    expect(events.find((e) => e.type === 'festival' && e.causes.includes(flood))?.title).toContain('Day of High Water')
    expect(w.cultures.must(1).works!.length).toBeLessThanOrEqual(24)
  })

  it('starts a golden age from surplus, prosperity and gifted makers, and ends it with want', () => {
    const w = bareWorld({ size: 160, techs: ['fire', 'stone_tools', 'hafting', 'shelter', 'music', 'cave_art'] })
    const s = w.settlements.must(1)
    Object.assign(s, { prosperity: 0.85, foodSecurity: 1.5 })
    w.people.occupation.fill(occ('artist'), 40, 110)
    let start: HistoricalEvent | undefined
    for (let y = 0; y < 300 && !start; y++) start = run(w, 1).find((e) => e.title.startsWith('A golden age'))
    expect(start?.importance).toBe(3)
    expect(start!.causes.length).toBeGreaterThanOrEqual(2)
    s.foodSecurity = 0.5
    const end = run(w, 2).find((e) => e.title.startsWith('The golden age'))
    expect(end?.causes).toContain(start!.id)
    expect(end?.cause).toMatch(/50 percent/)
  })

  it('is deterministic and keeps every axis inside 0..1', () => {
    const once = (): World => { const w = bareWorld({ seed: 'same' }); run(w, 150); return w }
    const a = once(), b = once()
    expect(a.history.pending).toEqual(b.history.pending)
    expect(a.cultures.dump()).toEqual(b.cultures.dump())
    for (const s of a.settlements) for (const v of s.folkways!) { expect(v).toBeGreaterThan(0); expect(v).toBeLessThan(1) }
    for (const e of a.history.pending) expect(`${e.title}${e.description}${e.cause}`).not.toMatch(/undefined|NaN|null/)
  })
})
