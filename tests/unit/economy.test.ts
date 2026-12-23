import { describe, expect, it } from 'vitest'
import { GOODS, N_GOODS, N_NEEDS, OCCUPATIONS, TECH_INDEX } from '../../src/sim/constants.ts'
import type { Good, HazardKind, Occupation, Tech } from '../../src/sim/constants.ts'
import { bitSet } from '../../src/sim/core/bitset.ts'
import { cellsWithin, findPath } from '../../src/sim/core/grid.ts'
import { createContext } from '../../src/sim/engine.ts'
import { along, prevailingWind } from '../../src/sim/systems/disasters/weather.ts'
import { gameAt } from '../../src/sim/systems/ecology.ts'
import { foul } from '../../src/sim/systems/economy/smoke.ts'
import { lookAround, survey } from '../../src/sim/systems/behaviour/survey.ts'
import { addStock, auditStocks, carriage, economySystem, expectedFish, expectedGame, gini, takeStock } from '../../src/sim/systems/economy.ts'
import { observe } from '../../src/sim/systems/disasters/weather.ts'
import type { Civ, Settlement, World } from '../../src/sim/types.ts'
import { bareWorld } from '../helpers.ts'

type Labour = Partial<Record<Occupation, number>>
const good = (g: Good): number => GOODS.indexOf(g)
const BAND: Tech[] = ['fire', 'stone_tools', 'hafting', 'shelter', 'sewn_clothing']
const FARM: Tech[] = [...BAND, 'agriculture', 'pottery', 'weaving']
const FORAGERS: Labour = { forager: 0.38, hunter: 0.06, crafter: 0.05 }
const FARMERS: Labour = { farmer: 0.36, forager: 0.05, crafter: 0.05, builder: 0.02 }

/** Mild weather all year and a country in full leaf. */
function world(size: number, techs: Tech[], seed = 'economy'): World {
  const w = bareWorld({ size, techs, seed })
  w.planet.temp.fill(1500)
  w.planet.vegetation.fill(0.75)
  return w
}
/** Runs only the economy: labour is a fixed share of the people, plants grow back as environment lets them. */
function run(w: World, seasons: number, labour: Labour | ((s: Settlement) => Labour), each?: (w: World) => void): void {
  const handler = economySystem.handlers!['economy:arrive']!
  for (let i = 0; i < seasons; i++) {
    w.tick++
    const ctx = createContext(w)
    const v = w.planet.vegetation
    for (let c = 0; c < v.length; c++) if (!w.planet.water[c] && v[c]! < 0.75) v[c] = v[c]! + (0.75 - v[c]!) * 0.3
    for (const s of w.settlements) {
      s.labor.fill(0)
      for (const [k, share] of Object.entries(typeof labour === 'function' ? labour(s) : labour)) s.labor[OCCUPATIONS.indexOf(k as Occupation)] = share * s.population
    }
    for (let e = w.queue.popDue(w.tick); e; e = w.queue.popDue(w.tick)) handler(ctx, e.payload)
    economySystem.run!(ctx)
    each?.(w)
  }
}
/** A minimal civ around one settlement. */
function civ(w: World, s: Settlement, o: Partial<Civ> = {}): Civ {
  const c = w.civs.create((id) => ({
    id, name: `${s.name} League`, demonym: s.name, kind: 'state', color: 0x808080, foundedTick: 0, endedTick: -1, endCause: '', parentId: 0, overlordId: 0, capitalId: s.id, cultureId: s.cultureId, languageId: s.languageId, religionId: s.religionId, ideologyId: 0,
    government: { kind: 'monarchy', sinceTick: 0, legitimacy: 0.6, corruption: 0.1, stability: 0.6, taxRate: 0.1, term: 0, nextContestTick: -1, succession: 'heir' }, leaderId: 0, leaders: [], laws: [], institutions: [], factions: [], treasury: 0, currency: null,
    population: s.population, area: 1, known: s.known, mapId: s.mapId, militaryStrength: 0, soldiers: 0, warWeariness: 0, output: 0, growth: 0, crisis: 0, series: { tick: [], population: [], area: [], output: [], tech: [], stability: [] }, ...o,
  }))
  s.civId = c.id
  return c
}
/** Moves the second settlement three cells from the first, so that they can meet. */
function neighbours(w: World): [Settlement, Settlement] {
  const [a, b] = [w.settlements.must(1), w.settlements.must(2)]
  const cell = cellsWithin(w.planet.grid, a.cell, 3, (c) => w.planet.water[c] === 0).at(-1)!
  w.planet.settlementAt[b.cell] = 0
  b.cell = cell
  w.planet.settlementAt[cell] = b.id
  const m = w.maps.must(a.mapId)
  m.cells[cell >>> 5]! |= 1 << (cell & 31)
  return [a, b]
}
const events = (w: World, type: string) => w.history.pending.filter((e) => e.type === type)

describe('economy', () => {
  it('takes only what is there, records it, and shrugs off bad amounts', () => {
    const w = world(20, BAND), ctx = createContext(w), s = w.settlements.must(1)
    addStock(ctx, s, 'copper', 5)
    expect(takeStock(ctx, s, 'copper', 8)).toBeCloseTo(5)
    expect(takeStock(ctx, s, 'copper', 1)).toBe(0)
    addStock(ctx, s, 'copper', NaN)
    addStock(ctx, s, 'copper', -3)
    expect(takeStock(ctx, s, 'copper', NaN)).toBe(0)
    expect(s.stock[good('copper')]).toBe(0)
    expect(w.economy.extracted[good('copper')]).toBeCloseTo(5)
    expect(w.economy.consumed[good('copper')]).toBeCloseTo(5)
  })

  it('lets a band of 40 roughly feed itself, while 120 people strip the same land and starve', () => {
    const small = world(40, BAND), large = world(120, BAND)
    run(small, 40, FORAGERS)
    run(large, 40, FORAGERS)
    const a = small.settlements.must(1), b = large.settlements.must(1)
    expect(a.foodSecurity).toBeGreaterThan(0.85)
    expect(a.hungerSeasons).toBe(0)
    expect(b.foodSecurity).toBeLessThan(0.75)
    expect(large.planet.vegetation[b.cell]).toBeLessThan(small.planet.vegetation[a.cell]! - 0.15)
    const famine = events(large, 'famine').find((e) => e.settlements[0] === 1)!
    expect(famine.cause).toMatch(/120 people lived off land that fed \d+/)
  })

  it('accounts for every unit and never leaves negative or invalid numbers', () => {
    const w = world(150, [...FARM, 'animal_husbandry', 'copper_working', 'mining'])
    neighbours(w)
    run(w, 120, { ...FARMERS, miner: 0.03, trader: 0.02, herder: 0.04, healer: 0.01, artist: 0.01 }, (x) => {
      for (const s of x.settlements) for (let g = 0; g < N_GOODS; g++) {
        expect(s.stock[g]! >= 0 && Number.isFinite(s.stock[g]!)).toBe(true)
        expect(s.price[g]! > 0 && s.price[g]! <= 8).toBe(true)
      }
    })
    expect(auditStocks(w)).toEqual([])
    for (const s of w.settlements) for (const x of [s.prosperity, s.inequality]) expect(x >= 0 && x <= 1).toBe(true)
    expect([...w.people.wealth.subarray(0, w.people.count)].every((x) => x >= 0 && Number.isFinite(x))).toBe(true)
  })

  it('opens fields at the expense of forest and wears their soil', () => {
    const w = world(150, FARM), s = w.settlements.must(1), p = w.planet
    run(w, 120, FARMERS)
    const near = cellsWithin(p.grid, s.cell, 1)
    const farmed = near.reduce((n, c) => n + p.farmed[c]!, 0)
    expect(farmed).toBeGreaterThan(0.3)
    expect(near.some((c) => p.farmed[c]! > 0.2 && p.soil[c]! < 0.595)).toBe(true)
    for (const c of near) expect(p.farmed[c]! + p.forest[c]!).toBeLessThanOrEqual(1.0001)
    expect(s.produced[good('food')]).toBeGreaterThan(s.population * 0.8)
  })

  it('waters fields from the river as it runs now', () => {
    const harvest = (share: number): number => {
      const w = world(110, [...FARM, 'irrigation']), s = w.settlements.must(1)
      for (const c of cellsWithin(w.planet.grid, s.cell, 1)) { w.planet.river[c] = 2; w.planet.farmed[c] = 0.3; w.planet.moisture[c] = 0.2 }
      observe(w).record.flow!.fill(share)
      run(w, 1, { farmer: 0.4 })
      return s.produced[0]!
    }
    expect(harvest(0.05)).toBeLessThan(harvest(1) * 0.75)
    expect(harvest(0.6)).toBeCloseTo(harvest(1), 3)
  })

  it('leaves more of the woods standing where the law protects them', () => {
    const woods = (laws: Civ['laws']): number => {
      const w = world(110, FARM), s = w.settlements.must(1)
      civ(w, s, { laws })
      const near = cellsWithin(w.planet.grid, s.cell, 1)
      for (const c of near) w.planet.forest[c] = 0.92
      run(w, 120, FARMERS, () => { s.foodSecurity = Math.max(s.foodSecurity, 1) })
      return near.reduce((n, c) => n + w.planet.forest[c]!, 0)
    }
    expect(woods([{ law: 'forest_protection', sinceTick: 0 }])).toBeGreaterThan(woods([]) + 0.02)
  })

  it('leaves the woods on ground that its faith holds sacred, though not when people starve', () => {
    const grove = (sacredTo: number, foodSecurity = 1): number => {
      const w = world(80, FARM), s = w.settlements.must(1)
      const cell = cellsWithin(w.planet.grid, s.cell, 1).find((c) => c !== s.cell && w.planet.water[c] === 0)!
      for (const c of cellsWithin(w.planet.grid, s.cell, 1)) w.planet.forest[c] = 0.92
      if (sacredTo) w.religions.must(sacredTo).sacredCells = [{ cell, name: 'Oru Grove', why: 'x' }]
      run(w, 60, FARMERS, () => { s.foodSecurity = foodSecurity < 1 ? foodSecurity : Math.max(s.foodSecurity, 1) })
      return w.planet.forest[cell]!
    }
    expect(grove(1)).toBeCloseTo(0.92, 6)
    expect(grove(0)).toBeLessThan(0.915)
    // Another people's holy wood means nothing to them.
    expect(grove(2)).toBe(grove(0))
    expect(grove(1, 0.4)).toBeLessThan(0.92 - 0.001)
  })

  it('turns a drought into failed harvests, dear food, a famine that names the drought, an economic crisis, and relief when the rain returns', () => {
    const w = world(400, FARM), s = w.settlements.must(1), nation = civ(w, s)
    run(w, 60, FARMERS)
    const before = { price: s.price[0]!, security: s.foodSecurity }
    expect(before.security).toBeGreaterThan(0.95)
    w.history.keys = {}
    const drought = createContext(w).emit({ type: 'drought', importance: 2, title: 'Drought in the north', description: 'No rain fell.', cause: 'A dry spell', cell: s.cell })
    w.hazards.create((id) => ({ id, kind: 'drought', cell: s.cell, cells: cellsWithin(w.planet.grid, s.cell, 3), startTick: w.tick, endTick: w.tick + 40, severity: 0.8, eventId: drought, name: 'The Long Drought' }))
    w.planet.moisture.fill(0.16)
    run(w, 10, FARMERS)
    const famine = events(w, 'famine').find((e) => e.settlements[0] === s.id)!
    const dear = events(w, 'market').find((e) => e.settlements[0] === s.id && e.id > drought)!
    expect(dear.causes).toContain(drought)
    expect(dear.description).toMatch(/Food cost \d+\.\d times its usual worth/)
    expect(dear.tick).toBeLessThanOrEqual(famine.tick)
    expect(famine.causes).toContain(drought)
    expect(famine.cause).toContain('Long Drought')
    expect(s.price[0]).toBeGreaterThan(before.price * 1.5)
    expect(s.foodSecurity).toBeLessThan(0.7)
    expect(s.accounts!.famineId).toBe(famine.id)
    expect(nation.growth).toBeLessThan(0)
    expect(events(w, 'economic_crisis')[0]!.causes).toContain(famine.id)
    w.hazards.remove(1)
    w.planet.moisture.fill(0.55)
    run(w, 30, FARMERS)
    expect(s.accounts!.famineId).toBe(0)
    expect(famine.consequences.some((x) => x.startsWith('Food was sufficient again'))).toBe(true)
  })

  it('feeds the high-ranked first only where society is unequal', () => {
    const gap = (hierarchy: number): number => {
      const w = world(60, BAND), s = w.settlements.must(1), p = w.people
      w.cultures.must(s.cultureId).axes[1] = hierarchy
      const rows = createContext(w).residents(s.id).filter((r) => p.ageYears(r, w.tick) >= 20)
      rows.forEach((r, i) => { p.status[r] = i % 2 ? 0.9 : 0.1 })
      s.stock[0] = 20
      run(w, 1, {})
      const mean = (odd: number): number => { const xs = rows.filter((_, i) => i % 2 === odd); return xs.reduce((n, r) => n + p.needs[r * N_NEEDS]!, 0) / xs.length }
      return mean(1) - mean(0)
    }
    expect(gap(1)).toBeGreaterThan(20)
    expect(gap(0)).toBeCloseTo(0)
  })

  it('uses stone and clay from the first season, because they lie on the surface', () => {
    const w = world(60, ['fire', 'stone_tools', 'pottery']), s = w.settlements.must(1)
    const [stone, clay, iron] = (['stone', 'clay', 'iron'] as const).map((kind) => w.planet.deposits.create((id) => ({ id, cell: s.cell, kind, initial: 5000, remaining: 5000, discovered: false })))
    run(w, 1, FARMERS)
    expect([stone!.discovered, clay!.discovered, iron!.discovered]).toEqual([true, true, false])
    expect(s.produced[good('stone')]).toBeGreaterThan(0)
    expect(stone!.remaining).toBeLessThan(5000)
  })

  it('does not dig what only strangers have found', () => {
    const w = world(120, [...FARM, 'mining', 'copper_working']), s = w.settlements.must(1), other = w.settlements.must(2)
    const d = w.planet.deposits.create((id) => ({ id, cell: s.cell, kind: 'copper', initial: 500, remaining: 500, discovered: true }))
    w.maps.must(other.mapId).ores = [d.id]
    // Nobody here goes looking, so only word from outside can tell them.
    w.config.rates.discovery = 0
    run(w, 8, { ...FARMERS, miner: 0.06 })
    expect([s.produced[good('copper')], d.remaining]).toEqual([0, 500])
    w.maps.must(s.mapId).ores = [d.id]
    run(w, 1, { ...FARMERS, miner: 0.06 })
    expect(s.produced[good('copper')]).toBeGreaterThan(0)
  })

  it('digs metal only from a real deposit and reports when it runs out', () => {
    const w = world(120, [...FARM, 'mining', 'copper_working']), s = w.settlements.must(1), other = w.settlements.must(2)
    const d = w.planet.deposits.create((id) => ({ id, cell: s.cell, kind: 'copper', initial: 60, remaining: 60, discovered: false }))
    run(w, 60, { ...FARMERS, miner: 0.06 })
    expect(d.discovered).toBe(true)
    expect(d.remaining).toBe(0)
    expect(w.economy.extracted[good('copper')]).toBeCloseTo(60, 1)
    expect(other.produced[good('copper')]).toBe(0)
    expect(events(w, 'discovery')[0]!.people).toHaveLength(1)
    expect(events(w, 'resource_depleted')).toHaveLength(1)
  })

  it('carries goods from plenty to want with a living trader, and stops when war breaks out', () => {
    const w = world(120, FARM), [a, b] = neighbours(w)
    const ca = civ(w, a), cb = civ(w, b)
    const relation = w.relations.create((id) => ({ id, a: ca.id, b: cb.id, opinion: 10, tension: 5, trust: 30, trade: 0, contactTick: 0, atWar: 0, rivalry: false, lastReason: '' }))
    a.stock[good('salt')] = 900
    b.stock[good('cloth')] = 900
    const labour: Labour = { ...FARMERS, trader: 0.03 }
    run(w, 24, labour)
    const route = w.tradeRoutes.all()[0]!
    expect(route.path.at(-1) === a.cell || route.path.at(-1) === b.cell).toBe(true)
    expect(route.volume).toBeGreaterThan(0)
    expect(route.goods).toEqual(expect.arrayContaining([good('salt'), good('cloth')]))
    expect(b.stock[good('salt')]).toBeGreaterThan(1)
    expect(w.caravans.all().every((c) => c.amount > 0 && w.people.isAlive(c.traderId))).toBe(true)
    expect(auditStocks(w)).toEqual([])
    expect(events(w, 'trade_route')[0]!.cause).toMatch(/times as much in/)
    const war = createContext(w).emit({ type: 'war_declared', importance: 3, title: 'War', description: 'War.', cause: 'A quarrel' })
    w.wars.create((id) => ({ id, name: 'Salt War', goal: 'trade', kind: 'interstate', attackers: [ca.id], defenders: [cb.id], startTick: w.tick, endTick: -1, score: 0, casualties: { attackers: 0, defenders: 0, civilians: 0 }, battles: [], outcome: '', causeEventId: 0, eventId: war, guerrilla: 0 }))
    const busy = route.volume
    route.blockedBy = cb.id
    run(w, 8, labour)
    expect(w.caravans.size).toBe(0)
    expect(route.volume).toBeLessThan(busy * 0.6)
    relation.atWar = 1
    run(w, 6, labour)
    // A siege keeps people out of their fields.
    const free = b.produced[0]!
    b.besiegedBy = 1
    run(w, 1, labour)
    expect(b.produced[0]).toBeLessThan(free * 0.6)
    expect(route.closedTick).toBeGreaterThan(0)
    expect(events(w, 'trade_route').at(-1)!.causes).toContain(war)
    expect(auditStocks(w)).toEqual([])
  })

  it('mints a currency from trade and debases it when soldiers cannot be paid', () => {
    const w = world(150, [...FARM, 'currency']), [a, b] = neighbours(w)
    const c = civ(w, a)
    b.civId = c.id
    run(w, 60, { ...FARMERS, trader: 0.04 }, (x) => {
      // Two places with different plenty keep having reasons to trade.
      x.settlements.must(1).stock[good('salt')] = 400
      x.settlements.must(2).stock[good('gold')] = 40
    })
    expect(c.currency).not.toBeNull()
    expect(events(w, 'currency')).toHaveLength(1)
    expect(c.currency!.inflation).toBeLessThan(0.1)
    expect(c.treasury).toBeGreaterThan(0)
    c.soldiers = 250
    c.treasury = 0
    run(w, 12, { ...FARMERS, trader: 0.04 }, () => { c.treasury = 0 })
    expect(c.currency!.inflation).toBeGreaterThan(0.2)
    expect(c.currency!.level).toBeGreaterThan(1.3)
    expect(events(w, 'currency').at(-1)!.data['priceLevel']).toBeGreaterThan(100)
    expect(events(w, 'currency').at(-1)!.cause).toContain('250 soldiers')
    // Once the soldiers are paid, coin that has lost nearly all its worth is replaced.
    c.soldiers = 0
    c.currency!.level = 1200
    run(w, 40, { ...FARMERS, trader: 0.04 })
    expect(c.currency!.level).toBeLessThan(5)
    expect(events(w, 'currency').at(-1)!.title).toContain('anew')
  })

  it('keeps the books sound in a year when full granaries leave nobody earning anything', () => {
    const w = world(60, ['fire', 'agriculture']), p = w.people
    run(w, 8, { farmer: 0.25 }, () => { for (const s of w.settlements) { s.stock.fill(0); s.stock[0] = 60 * 40 } })
    expect([...p.wealth.subarray(0, p.count)].every((x) => Number.isFinite(x) && x >= 0)).toBe(true)
    for (const s of w.settlements) for (const x of [s.treasury, s.inequality, s.prosperity, s.foodSecurity]) expect(Number.isFinite(x)).toBe(true)
  })

  it('lets starving people who can hardly work find something to eat, but not enough for a crowd', () => {
    const ration = (size: number): number => {
      const w = world(size, BAND), s = w.settlements.must(1)
      s.stock.fill(0)
      run(w, 3, {})
      return s.accounts!.yields.at(w.tick % 4)!
    }
    expect(ration(30)).toBeGreaterThan(0.5)
    expect(ration(400)).toBeLessThan(0.3)
  })

  it('moves more goods between two peoples under a trade treaty, and brings grain to a hungry town without waiting for the yearly fair', () => {
    const traded = (treaty: boolean): number => {
      const w = world(120, FARM), [a, b] = neighbours(w), ca = civ(w, a), cb = civ(w, b)
      if (treaty) w.treaties.create((id) => ({ id, kind: 'trade', members: [ca.id, cb.id], name: 'Treaty of the Ford', signedTick: w.tick, expiresTick: w.tick + 4000, endedTick: -1, terms: [], eventId: 0 }))
      let sum = 0, seen = 0
      run(w, 40, { ...FARMERS, trader: 0.002 }, () => {
        // Each side has plenty of one good and uses up the other as fast as it comes.
        a.stock[good('salt')] = b.stock[good('cloth')] = 900
        a.stock[good('cloth')] = b.stock[good('salt')] = 0
        for (const c of w.caravans) if (c.id > seen) { seen = c.id; sum += c.amount }
      })
      return sum
    }
    expect(traded(true)).toBeGreaterThan(1.2 * traded(false))
    const w = world(150, FARM), [a, b] = neighbours(w)
    b.civId = civ(w, a).id
    a.stock[0] = 1500
    b.stock[0] = 0
    let trips = 0, seen = 0
    run(w, 12, (s) => (s === a ? { ...FARMERS, trader: 0.02 } : { crafter: 0.1 }), () => { a.stock[0] = 1500; const last = Math.max(0, ...w.caravans.all().map((c) => c.id)); if (last > seen && w.caravans.find((c) => c.good === 0 && c.to === b.id)) trips++; seen = Math.max(seen, last) })
    expect(trips).toBeGreaterThan(5)
  })

  it('shares fortunes out again: parents hand property on in equal parts and the very rich give feasts', () => {
    const w = world(60, FARM), s = w.settlements.must(1), p = w.people, rows = createContext(w).residents(s.id)
    const grown = rows.filter((r) => p.ageYears(r, w.tick) >= 20 && p.ageYears(r, w.tick) < 45), [parent, first, second, rich] = [rows.find((r) => p.ageYears(r, w.tick) >= 58)!, grown[0]!, grown[1]!, grown[2]!]
    for (const r of rows) { p.wealth[r] = 2; if (p.mother[r] === p.id[parent] || p.father[r] === p.id[parent]) p.mother[r] = p.father[r] = 0 }
    p.mother[first] = p.mother[second] = p.id[parent]!
    p.father[first] = p.father[second] = 0
    p.wealth[parent] = 60
    p.wealth[rich] = 3000
    run(w, 4, FARMERS)
    expect(p.wealth[first]!).toBeGreaterThan(p.wealth[grown[3]!]! + 2)
    expect(Math.abs(p.wealth[first]! - p.wealth[second]!)).toBeLessThan(2)
    const before = p.wealth[rich]!
    run(w, 40, FARMERS)
    expect(p.wealth[rich]!).toBeLessThan(before * 0.2)
    expect(s.inequality).toBeLessThan(0.5)
  })

  it('tells people what a hunter can really bring home', () => {
    const w = world(60, BAND), s = w.settlements.must(1), hunters = 12
    w.species.must(1).pop[0] = 8e6
    const game = gameAt(w, s.cell, false)
    const each = expectedGame(game, hunters - 1, 1)
    run(w, 1, { hunter: (0.85 * hunters) / 60 })
    // Bare-handed hunters do a little worse than the well-equipped ones people have in mind.
    expect(s.produced[0]! / hunters).toBeGreaterThan(0.6 * each)
    expect(s.produced[0]! / hunters).toBeLessThan(1.4 * each)
    expect(expectedGame(game, 60, 1)).toBeLessThan(0.6 * each)
    expect(expectedFish(game, 5, 1, true)).toBeGreaterThan(expectedFish(game, 5, 1, false))
  })

  it('crosses open sea only with ocean-going ships', () => {
    const w = world(20, BAND), g = w.planet.grid
    const from = w.settlements.must(1).cell
    const sea = cellsWithin(g, from, 60).find((c) => w.planet.water[c] === 1)!
    expect(findPath(g, from, sea, carriage(w, 0), 4000)).toBeNull()
    expect(findPath(g, from, sea, carriage(w, 2), 4000)).not.toBeNull()
  })

  it('gives the same result from the same state', () => {
    const make = (): World => { const w = world(80, FARM, 'same'); bitSet(w.settlements.must(1).known, TECH_INDEX.dyeing); neighbours(w); run(w, 40, { ...FARMERS, trader: 0.02 }); return w }
    const [x, y] = [make(), make()]
    for (const id of [1, 2]) { expect([...x.settlements.must(id).stock]).toEqual([...y.settlements.must(id).stock]); expect([...x.settlements.must(id).price]).toEqual([...y.settlements.must(id).price]) }
    expect([...x.people.wealth.subarray(0, x.people.count)]).toEqual([...y.people.wealth.subarray(0, y.people.count)])
  })

  const FACTORY_TOWN: Tech[] = [...FARM, 'iron_smelting', 'mechanics', 'steam_engine', 'coal_mining', 'factories']
  const HANDS: Labour = { farmer: 0.2, laborer: 0.2, crafter: 0.02, engineer: 0.03 }
  /** Cloth made in a season by a town that has every material except those left out, and its energy price in the end. */
  const mill = (without: Good[], hands: Labour = HANDS): { cloth: number; energy: number } => {
    const w = world(300, FACTORY_TOWN), s = w.settlements.must(1)
    let cloth = 0
    run(w, 12, hands, () => {
      cloth = s.produced[good('cloth')]!
      s.stock.fill(400)
      s.stock[good('cloth')] = s.stock[good('energy')] = 0
      for (const g of without) s.stock[good(g)] = 0
    })
    return { cloth, energy: s.price[good('energy')]! }
  }
  it('drives factories with the energy made in the same season, and with machines', () => {
    const running = mill([]), dark = mill(['coal']), bare = mill(['machines', 'iron'])
    expect(running.cloth).toBeGreaterThan(dark.cloth * 1.4)
    expect(running.cloth).toBeGreaterThan(bare.cloth * 1.4)
    // Without either there is still what people make by hand.
    expect(mill(['coal', 'machines', 'iron']).cloth).toBeGreaterThan(0)
  })

  it('prices energy by what the season supplied, although nothing of it is left over', () => {
    expect(mill([]).energy).toBeLessThan(1.3)
    expect(mill(['coal']).energy).toBeGreaterThan(5)
  })

  it('counts homes without electronics as poorer where people know them', () => {
    const comfort = (stock: number): number => {
      const w = world(60, [...FARM, 'electronics']), s = w.settlements.must(1)
      run(w, 24, FARMERS, () => { s.stock[good('electronics')] = stock })
      return s.prosperity
    }
    expect(comfort(60)).toBeGreaterThan(comfort(0) + 0.02)
  })

  it('leaves people cold in winter when the wood is gone', () => {
    const winter = (wood: number, temp: number): { fuel: number; felt: number } => {
      const w = world(60, FARM), s = w.settlements.must(1)
      w.planet.temp.fill(temp)
      w.planet.forest.fill(0)
      s.stock[good('wood')] = wood
      run(w, 1, FARMERS)
      const ctx = createContext(w)
      return { fuel: s.accounts!.cold!, felt: survey(lookAround(ctx), s, ctx.residents(s.id)).cold }
    }
    const warm = winter(500, -800), bare = winter(0, -800)
    expect(warm.fuel).toBe(0)
    expect(bare.fuel).toBeGreaterThan(0.5)
    expect(bare.felt).toBeGreaterThan(warm.felt + 6)
    expect(winter(0, 2200).fuel).toBe(0)
  })

  it('takes the harvest of fields under ash, fire and drought, but not of those below a mountain that only smokes', () => {
    const harvest = (kind?: HazardKind, erupted = true, irrigated = false): number => {
      const w = world(100, irrigated ? [...FARM, 'irrigation'] : FARM), s = w.settlements.must(1), cells = cellsWithin(w.planet.grid, s.cell, 2)
      if (irrigated) w.planet.river[s.cell] = 5
      run(w, 40, FARMERS)
      if (kind) w.hazards.create((id) => ({ id, kind, cell: s.cell, cells, startTick: w.tick, endTick: w.tick + 4, severity: 1, eventId: 0, name: '' }))
      if (kind === 'eruption') w.planet.volcanoes.push({ cell: s.cell, name: '', vigor: 1, lastEruptionTick: erupted ? w.tick : 0 })
      run(w, 1, { farmer: 0.36 })
      return s.produced[0]!
    }
    const usual = harvest()
    expect(harvest('eruption')).toBeLessThan(usual * 0.6)
    expect(harvest('eruption', false)).toBeCloseTo(usual)
    expect(harvest('wildfire')).toBeLessThan(usual * 0.75)
    expect(harvest('drought')).toBeLessThan(usual * 0.65)
    expect(harvest('drought', true, true)).toBeGreaterThan(harvest(undefined, true, true) * 0.7)
  })

  it('spreads smoke downwind and carries waste down the river to the sea', () => {
    const w = world(60, BAND), p = w.planet, home = w.settlements.must(1).cell, near = cellsWithin(p.grid, home, 1).slice(1)
    const sea = p.water.indexOf(1), bay = cellsWithin(p.grid, sea, 2).filter((c) => p.water[c])
    p.downstream[home] = near[0]!
    p.downstream[near[0]!] = sea
    foul(w, home, 0.4)
    expect(p.pollution[home]).toBeCloseTo(0.2)
    const wind = prevailingWind(p, home), byWind = [...near.slice(1)].sort((a, b) => along(p, home, b, wind) - along(p, home, a, wind))
    expect(p.pollution[byWind[0]!]).toBeGreaterThan(p.pollution[byWind.at(-1)!]! * 2)
    expect(bay.reduce((n, c) => n + p.pollution[c]!, 0)).toBeCloseTo(0.09)
    expect(p.pollution.reduce((a, b) => a + b, 0)).toBeCloseTo(0.4)
    // Ground that is full hands the rest on.
    foul(w, home, 6)
    expect(p.pollution[home]).toBe(1)
    expect(p.pollution[byWind[0]!]).toBeGreaterThan(0.8)
    expect(Math.max(...p.pollution)).toBeLessThanOrEqual(1)
  })

  it('pays the taxes of an occupied town to the power that holds it', () => {
    const paid = (held: boolean): [own: number, holder: number] => {
      const w = world(150, FARM), [a, b] = [w.settlements.must(1), w.settlements.must(2)], own = civ(w, a), holder = civ(w, b)
      b.population = 0
      for (let r = 0; r < w.people.count; r++) if (w.people.settlement[r] === b.id) w.people.settlement[r] = 0
      if (held) a.occupierId = holder.id
      run(w, 4, FARMERS)
      return [own.treasury, holder.treasury]
    }
    const [free, none] = paid(false), [lost, won] = paid(true)
    expect(free).toBeGreaterThan(1)
    expect(none).toBe(0)
    expect(lost).toBe(0)
    expect(won).toBeGreaterThan(free)
  })

  it('leaves the crisis of a state to politics and hands it the economic strain', () => {
    const w = world(200, FARM), s = w.settlements.must(1), nation = civ(w, s, { crisis: 0.3 })
    run(w, 40, FARMERS)
    expect(nation.strain).toBeLessThan(0.1)
    w.planet.moisture.fill(0.12)
    run(w, 12, FARMERS)
    expect(nation.strain).toBeGreaterThan(0.4)
    expect(nation.crisis).toBe(0.3)
  })

  it('starves the poor of a crowded town in a long failure of the harvest, while a small camp gets by', () => {
    const worst = (size: number, labour: Labour): number[] => {
      const w = world(size, FARM), s = w.settlements.must(1)
      w.cultures.must(s.cultureId).axes[1] = 0.9
      run(w, 40, FARMERS)
      w.planet.moisture.fill(0.14)
      w.planet.vegetation.fill(0.4)
      run(w, 6, labour, () => { w.planet.vegetation.fill(0.4) })
      return createContext(w).residents(s.id).map((r) => w.people.needs[r * N_NEEDS]!)
    }
    const town = worst(300, FARMERS), camp = worst(20, FORAGERS)
    expect(town.filter((x) => x < 110).length / town.length).toBeGreaterThan(0.3)
    expect(camp.filter((x) => x < 110).length).toBe(0)
  })

  it('measures inequality as a Gini coefficient', () => {
    expect(gini(Float64Array.of(2, 2, 2, 2))).toBeCloseTo(0)
    expect(gini(Float64Array.of(0, 0, 0, 8))).toBeCloseTo(0.75)
    expect(gini(new Float64Array(5))).toBe(0)
  })
})
