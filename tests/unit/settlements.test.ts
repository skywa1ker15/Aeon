import { describe, expect, it } from 'vitest'
import { BUILDINGS, OCCUPATIONS, SETTLEMENT_KINDS, TECH_INDEX } from '../../src/sim/constants.ts'
import type { Tech } from '../../src/sim/constants.ts'
import { bitSet } from '../../src/sim/core/bitset.ts'
import { isLand } from '../../src/sim/core/geo.ts'
import { createContext, recount } from '../../src/sim/engine.ts'
import { capacity } from '../../src/sim/systems/settlements-buildings.ts'
import { holdOf } from '../../src/sim/systems/settlements-size.ts'
import { createScratch } from '../../src/sim/systems/settlements-sites.ts'
import { endSettlement, foundSettlement, moveSettlement, settlementsSystem, siteScore } from '../../src/sim/systems/settlements.ts'
import type { Settlement, SimContext, World } from '../../src/sim/types.ts'
import { bareWorld } from '../helpers.ts'

const b = (name: (typeof BUILDINGS)[number]): number => BUILDINGS.indexOf(name)
const alive = (w: World): Settlement[] => w.settlements.filter((s) => s.endedTick < 0)
/** Both peoples know the whole planet, so that distance rather than ignorance limits them. */
const known = (w: World): World => { for (const m of w.maps) m.cells.fill(0xffffffff); return w }
const teach = (s: Settlement, ...techs: Tech[]): void => { for (const t of techs) bitSet(s.known, TECH_INDEX[t]) }
/** Runs only this system, with `each` standing in for the others. */
function seasons(w: World, n: number, each?: (ctx: SimContext) => void): void {
  for (let i = 0; i < n; i++) {
    w.tick++
    const ctx = createContext(w)
    each?.(ctx)
    settlementsSystem.run!(ctx)
    w.people.sweep()
    recount(w)
  }
}
function checkCells(w: World): void {
  const at = w.planet.settlementAt
  for (const s of alive(w)) { expect(at[s.cell]).toBe(s.id); expect(isLand(w.planet, s.cell)).toBe(true) }
  expect(at.reduce((n, id) => n + (id ? 1 : 0), 0)).toBe(alive(w).length)
}
const makeBand = (s: Settlement): void => { s.mobile = true; s.kind = 'band' }

describe('siteScore', () => {
  it('rejects water, prefers a river to dry ground, and rises once people can farm', () => {
    const w = bareWorld()
    const s = w.settlements.must(1)
    expect(siteScore(w, w.planet.water.indexOf(1), s.known)).toBe(0)
    const wild = siteScore(w, s.cell, s.known)
    w.planet.river[s.cell] = 40
    const river = siteScore(w, s.cell, s.known)
    expect(river).toBeGreaterThan(wild)
    w.planet.soil[s.cell] = 0.95
    teach(s, 'agriculture')
    expect(siteScore(w, s.cell, s.known)).toBeGreaterThan(river)
    expect(siteScore(w, s.cell, s.known)).toBeLessThanOrEqual(1)
  })
})

describe('moving', () => {
  it('takes a band from bare ground to the green cell beside it and keeps the cell index right', () => {
    const w = bareWorld({ size: 30 })
    const s = w.settlements.must(1)
    makeBand(s)
    const from = s.cell, g = w.planet.grid.neighbors
    const green = g[from * 6 + 2]!
    w.planet.vegetation[from] = 0.02
    for (let k = 0; k < 6; k++) w.planet.vegetation[g[from * 6 + k]!] = 0.02
    w.planet.vegetation[green] = 1
    w.planet.river[green] = 10
    seasons(w, 1)
    expect(s.cell).toBe(green)
    checkCells(w)
  })
  it('refuses cells that are taken or under water', () => {
    const w = bareWorld()
    const [a, c] = [w.settlements.must(1), w.settlements.must(2)]
    const ctx = createContext(w)
    expect(moveSettlement(ctx, a, c.cell)).toBe(false)
    expect(moveSettlement(ctx, a, w.planet.water.indexOf(1))).toBe(false)
    checkCells(w)
  })
})

describe('founding and ending', () => {
  it('moves real people with their culture and a share of the stores, and keeps couples together', () => {
    const w = known(bareWorld({ size: 80 }))
    const s = w.settlements.must(1), p = w.people
    makeBand(s)
    const food = s.stock[0]!
    const born = p.count
    let t: Settlement | undefined
    for (let y = 0; y < 60 && !t; y++) { seasons(w, 1, () => { s.foodSecurity = 0.9 }); t = alive(w).find((o) => o.parentId === s.id) }
    expect(t).toBeDefined()
    expect(p.count).toBe(born)
    expect(t!.population).toBeGreaterThanOrEqual(10)
    expect(t!.cultureId).toBe(s.cultureId)
    expect(t!.languageId).toBe(s.languageId)
    expect(t!.founderId).toBeGreaterThan(0)
    expect(s.stock[0]! + t!.stock[0]!).toBeLessThanOrEqual(food + 0.01)
    for (let r = 0; r < p.count; r++) {
      const mate = p.row(p.spouse[r]!)
      if (p.settlement[r] === t!.id && mate >= 0) expect(p.settlement[mate]).toBe(t!.id)
    }
    const e = w.history.recent.find((x) => x.type === 'settlement_founded' && x.settlements[0] === t!.id)!
    expect(e.settlements).toEqual([t!.id, s.id])
    expect(e.cause).toMatch(/\d/)
    checkCells(w)
  })
  it('ends an empty place, remembers the ruin, and lets others build on it', () => {
    const w = known(bareWorld({ size: 60 }))
    const [a, c] = [w.settlements.must(1), w.settlements.must(2)]
    a.buildings[b('well')] = 1
    const ctx = createContext(w)
    for (const r of ctx.residents(a.id)) ctx.kill(r, 'illness')
    w.people.sweep(); recount(w)
    seasons(w, 1)
    expect(a.endedTick).toBe(w.tick)
    expect(a.endCause).toContain('illness')
    expect(w.planet.settlementAt[a.cell]).toBe(0)
    w.tick += 200
    const later = createContext(w)
    const t = foundSettlement(later, c, later.residents(c.id).slice(0, 15), a.cell, { mobile: false, cause: 'Test colony' })
    expect(t.cell).toBe(a.cell)
    expect(t.buildings[b('well')]).toBe(1)
    expect(w.history.recent.at(-1)!.description).toContain(a.name)
    endSettlement(later, a, 'again')
    expect(w.history.recent.filter((e) => e.type === 'settlement_abandoned').length).toBe(1)
  })
  it('lets the last few people of a dying band join their neighbours', () => {
    const w = known(bareWorld({ size: 40 }))
    const [a, c] = [w.settlements.must(1), w.settlements.must(2)]
    makeBand(a)
    c.languageId = a.languageId
    moveSettlement(createContext(w), a, w.planet.grid.neighbors[w.planet.grid.neighbors[c.cell * 6]! * 6 + 1]!)
    const ctx = createContext(w)
    for (const r of ctx.residents(a.id).slice(4)) ctx.kill(r, 'accident')
    w.people.sweep(); recount(w)
    const before = c.population
    seasons(w, 24)
    expect(a.endedTick).toBeGreaterThan(0)
    expect(a.endCause).toContain(c.name)
    expect(c.population).toBe(before + 4)
    checkCells(w)
  })
})

describe('flight', () => {
  it('turns a famine into refugees whose event names the famine as its cause', () => {
    const w = known(bareWorld({ size: 120 }))
    const [a, c] = [w.settlements.must(1), w.settlements.must(2)]
    for (const n of w.planet.grid.neighbors.slice(c.cell * 6, c.cell * 6 + 6)) if (w.planet.settlementAt[n] === 0) { moveSettlement(createContext(w), a, n); break }
    const famine = createContext(w).emit({ type: 'famine', importance: 2, title: 'Famine in Orun', description: 'The stores are empty.', cause: 'Two dry years', settlements: [a.id] })
    const people = w.people.count
    seasons(w, 8, (ctx) => {
      a.foodSecurity = 0.25; a.hungerSeasons++
      c.foodSecurity = 1.3
      ctx.signals.hardship.set(a.id, famine)
      ctx.signals.pushFactors.set(a.id, { hunger: 1, danger: 0, crowding: 0, oppression: 0, eventId: famine })
    })
    expect(w.people.count).toBe(people)
    expect(a.population).toBeLessThan(120)
    const flight = w.history.recent.find((e) => e.type === 'migration' && e.title.includes('fled'))!
    expect(flight.settlements).toEqual([a.id, c.id])
    expect(flight.causes).toContain(famine)
    expect(w.history.recent.find((e) => e.id === famine)!.consequences.length).toBeGreaterThan(0)
    expect(a.unrest).toBeGreaterThan(c.unrest)
  })
})

describe('settling and growing', () => {
  it('makes farmers stop wandering, and a lasting camp of fifty becomes a village', () => {
    const w = known(bareWorld({ size: 44, techs: ['fire', 'stone_tools', 'shelter', 'agriculture', 'pottery'] }))
    w.planet.soil.fill(0.9)
    const s = w.settlements.must(1)
    for (const x of w.settlements) makeBand(x)
    seasons(w, 160)
    expect(s.mobile).toBe(false)
    expect(SETTLEMENT_KINDS.indexOf(s.kind)).toBeGreaterThanOrEqual(1)
    const events = w.history.recent.filter((e) => e.type === 'settlement_founded')
    expect(events.filter((e) => e.importance === 4).length).toBe(1)
    const big = bareWorld({ size: 80 })
    big.settlements.must(1).arrivedTick = 0
    seasons(big, 4)
    expect(big.settlements.must(1).kind).toBe('village')
    expect(big.history.recent.some((e) => e.type === 'settlement_grew')).toBe(true)
  })
})

describe('size', () => {
  it('lets markets, trade and rule feed more people than fields alone', () => {
    const w = known(bareWorld({ size: 200, techs: ['fire', 'stone_tools', 'shelter', 'agriculture'] }))
    const [s, t] = [w.settlements.must(1), w.settlements.must(2)]
    const room = (x: Settlement): number => { const ctx = createContext(w), h = holdOf(ctx, createScratch(ctx), x); return h.fields + h.service }
    const village = room(s)
    expect(village).toBeGreaterThan(40)
    expect(village).toBeLessThan(200)
    w.tradeRoutes.create((id) => ({ id, from: s.id, to: t.id, path: [], volume: 400, goods: [], openedTick: 0, closedTick: -1, bySea: false, blockedBy: 0 }))
    const trading = room(s)
    expect(trading).toBeGreaterThan(village)
    s.buildings[b('market')] = 1
    expect(room(s)).toBe(trading)
    // A small village next door brings its business to the market.
    t.population = 60
    moveSettlement(createContext(w), t, w.planet.grid.neighbors.slice(s.cell * 6, s.cell * 6 + 6).find((c) => w.planet.settlementAt[c] === 0 && isLand(w.planet, c))!)
    w.planet.radiusKm = 300
    expect(room(s)).toBeGreaterThan(trading)
  })
  it('sends the surplus of a crowded village to free land instead of piling up', () => {
    const w = known(bareWorld({ size: 160, techs: ['fire', 'stone_tools', 'shelter', 'agriculture', 'pottery'] }))
    w.planet.soil.fill(0.8)
    seasons(w, 160)
    const list = alive(w)
    expect(list.length).toBeGreaterThanOrEqual(5)
    expect(Math.max(...list.map((s) => s.population))).toBeLessThan(130)
    expect(list.reduce((n, s) => n + s.population, 0)).toBe(320)
    expect(w.history.recent.filter((e) => e.type === 'settlement_founded').every((e) => e.cause.length > 10)).toBe(true)
    checkCells(w)
  })
})

describe('building', () => {
  const town = (builders: number, years: number): Settlement => {
    const w = bareWorld({ size: 100, techs: ['fire', 'stone_tools', 'hafting', 'shelter', 'agriculture', 'pottery', 'masonry'] })
    seasons(w, years * 4, () => { for (const s of w.settlements) s.labor[OCCUPATIONS.indexOf('builder')] = builders })
    return w.settlements.must(1)
  }
  it('needs labour: more builders raise more roofs and public buildings', () => {
    const few = town(0.5, 5), many = town(6, 5)
    expect(capacity(many)).toBeGreaterThan(capacity(few))
    expect(many.housing).toBeGreaterThan(0.95)
    const sum = (s: Settlement): number => s.buildings.reduce((n, x) => n + x, 0)
    expect(sum(many)).toBeGreaterThan(sum(few))
    expect(many.buildings[b('granary')]).toBeGreaterThan(0)
  })
  it('loses roofs when nobody repairs them, and crowding breeds unrest', () => {
    const w = bareWorld({ size: 100, techs: ['fire', 'stone_tools'] })
    const s = w.settlements.must(1)
    s.buildings[b('hut')] = 24
    seasons(w, 1)
    const calm = s.unrest
    expect(s.housing).toBe(1)
    seasons(w, 80)
    expect(s.buildings[b('hut')]).toBeLessThan(16)
    expect(s.housing).toBeLessThan(0.9)
    expect(s.unrest).toBeGreaterThan(calm)
  })
})

it('gives the same history from the same start and keeps every person', () => {
  const run = (): World => {
    const w = known(bareWorld({ seed: 'same', size: 110 }))
    for (const s of w.settlements) makeBand(s)
    seasons(w, 200, () => { for (const s of alive(w)) s.foodSecurity = 0.8 + 0.3 * ((s.id + w.tick) % 3) / 2 })
    return w
  }
  const a = run(), c = run()
  expect(a.history.recent.map((e) => e.title)).toEqual(c.history.recent.map((e) => e.title))
  expect([...a.people.settlement.slice(0, a.people.count)]).toEqual([...c.people.settlement.slice(0, c.people.count)])
  expect(a.people.count).toBe(220)
  expect(alive(a).reduce((n, s) => n + s.population, 0)).toBe(220)
  expect(alive(a).length).toBeGreaterThan(3)
  checkCells(a)
})
