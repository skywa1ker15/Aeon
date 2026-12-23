import { describe, expect, it } from 'vitest'
import { ACTIONS, GOODS, N_PERSONALITY, N_SKILLS, OCCUPATIONS, TECH_INDEX } from '../../src/sim/constants.ts'
import type { Tech } from '../../src/sim/constants.ts'
import { bitClear, bitCount, bitHas, bitSet } from '../../src/sim/core/bitset.ts'
import { cellSizeKm, isCoastal, isLand } from '../../src/sim/core/geo.ts'
import { cellAngle, eachNeighbor } from '../../src/sim/core/grid.ts'
import { Rng } from '../../src/sim/core/rng.ts'
import { createContext } from '../../src/sim/engine.ts'
import { copyMap, createMap, explorationShare, explorationSystem, knows, knowsDeposit, reveal, shareMap } from '../../src/sim/systems/exploration.ts'
import { landCraft, longestCrossing, roundTheWorld, seaCraft, travel, windings } from '../../src/sim/systems/exploration/travel.ts'
import type { Expedition, HistoricalEvent, Settlement, SimContext, World } from '../../src/sim/types.ts'
import { bareWorld } from '../helpers.ts'

/** One season with only this system running. */
function season(w: World, prepare?: (ctx: SimContext) => void): void {
  w.tick++
  const ctx = createContext(w)
  prepare?.(ctx)
  for (let e = w.queue.popDue(w.tick); e; e = w.queue.popDue(w.tick)) explorationSystem.handlers![e.kind]!(ctx, e.payload)
  explorationSystem.run!(ctx)
  w.people.sweep()
}
const events = (w: World, type: string): HistoricalEvent[] => w.history.pending.filter((e) => e.type === type)
const teach = (s: Settlement, ...techs: Tech[]): void => techs.forEach((t) => bitSet(s.known, TECH_INDEX[t]))
/** Every adult of a settlement wants to explore, is skilled and has strong nerves. */
function restless(w: World, s: Settlement): void {
  const p = w.people
  for (let r = 0; r < p.count; r++) if (p.settlement[r] === s.id && p.ageYears(r, w.tick) >= 16) {
    p.action[r] = ACTIONS.indexOf('explore')
    p.personality.fill(230, r * N_PERSONALITY, (r + 1) * N_PERSONALITY)
    p.skills.fill(180, r * N_SKILLS, (r + 1) * N_SKILLS)
    p.dueTick[r] = -1
  }
}
/** Runs until the first party leaves. */
function firstParty(w: World, prepare?: (ctx: SimContext) => void): Expedition {
  for (let i = 0; i < 400 && !w.exploration?.parties.length; i++) season(w, prepare)
  const party = w.exploration?.parties[0]
  if (!party) throw new Error('nobody left')
  return party
}
const coast = (w: World): number => {
  for (let c = 0; c < w.planet.grid.count; c++) if (isCoastal(w.planet, c)) return c
  throw new Error('no coast')
}
/** Puts a finished journey on the schedule, as if the first five adults had left a year ago. */
function sendOut(w: World, s: Settlement, o: Partial<Expedition> & Pick<Expedition, 'path'>): Expedition {
  const p = w.people
  const rows = Array.from({ length: p.count }, (_, r) => r).filter((r) => p.settlement[r] === s.id && p.ageYears(r, w.tick) >= 18).slice(0, 5)
  const st = (w.exploration ??= { nextId: 1, parties: [], firsts: {} })
  const party: Expedition = {
    id: st.nextId++, leaderId: p.id[rows[0]!]!, members: rows.map((r) => p.id[r]!), settlementId: s.id, purpose: 'wonder', mode: 'land', departTick: w.tick - 4, returnTick: w.tick + 1,
    supplies: 1, quality: 1, leaderName: p.fullName(rows[0]!), cause: `${p.fullName(rows[0]!)} wanted to see the coast`, causes: [], ...o,
  }
  st.parties.push(party)
  w.queue.push(party.returnTick, 'exploration:return', { id: party.id })
  return party
}

describe('knowledge maps', () => {
  it('reveals, shares and copies cells and keeps the count exact', () => {
    const w = bareWorld(), ctx = createContext(w)
    const [a, b] = w.settlements.all() as [Settlement, Settlement]
    expect(reveal(w, a.mapId, a.cell, 2)).toBe(19)
    expect(reveal(w, a.mapId, a.cell, 2)).toBe(0)
    expect(reveal(w, b.mapId, b.cell, 5)).toBeGreaterThan(80)
    expect(shareMap(ctx, a.mapId, b.mapId)).toBeGreaterThan(0)
    expect(knows(w, b.mapId, a.cell)).toBe(true)
    expect(knows(w, a.mapId, b.cell)).toBe(false)
    const copy = copyMap(w, b.mapId)
    reveal(w, copy.id, coast(w), 1)
    for (const m of w.maps) expect(m.count).toBe(bitCount(m.cells))
    expect(copy.count).toBeGreaterThan(w.maps.must(b.mapId).count)
    expect(explorationShare(w, copy.id)).toBeCloseTo(copy.count / w.planet.grid.count, 10)
  })

  it('keeps one map per people and drops maps nobody uses', () => {
    const w = bareWorld()
    const [a, b] = w.settlements.all() as [Settlement, Settlement]
    const orphan = createMap(w).id
    reveal(w, a.mapId, a.cell, 3)
    b.mapId = a.mapId
    for (let i = 0; i < 4; i++) season(w)
    expect(b.mapId).not.toBe(a.mapId)
    expect(knows(w, b.mapId, a.cell)).toBe(true)
    expect(w.maps.has(orphan)).toBe(false)
  })

  it('widens the known country where hunters range, and not where nobody does', () => {
    const w = bareWorld()
    const [a, b] = w.settlements.all() as [Settlement, Settlement]
    a.labor[OCCUPATIONS.indexOf('hunter')] = 20
    for (let i = 0; i < 40; i++) season(w)
    const known = (s: Settlement): number => w.maps.must(s.mapId).count
    expect(known(b)).toBe(7)
    expect(known(a)).toBeGreaterThan(known(b))
  })

  it('forgets far country over generations unless it is drawn and written down', () => {
    const run = (techs: Tech[]): { before: number; after: number; home: boolean } => {
      const w = bareWorld()
      const s = w.settlements.must(1)
      teach(s, ...techs)
      reveal(w, s.mapId, s.cell, 9)
      const before = w.maps.must(s.mapId).count
      for (let i = 0; i < 4 * 80; i++) season(w)
      return { before, after: w.maps.must(s.mapId).count, home: knows(w, s.mapId, s.cell) }
    }
    const oral = run([]), charted = run(['cartography', 'writing'])
    expect(oral.after).toBeLessThan(oral.before * 0.8)
    expect(oral.home).toBe(true)
    expect(charted.after).toBe(charted.before)
  })

  it('gives a landmark a name in the language of the first people to map it', () => {
    const w = bareWorld()
    const s = w.settlements.must(2)
    w.planet.features.push({ kind: 'river', name: '', cell: s.cell, size: 9, namedByCulture: 0 }, { kind: 'ocean', name: '', cell: w.planet.grid.count - 1, size: 900, namedByCulture: 0 })
    w.planet.volcanoes.push({ cell: s.cell, name: '', vigor: 1, lastEruptionTick: 0 })
    for (let i = 0; i < 4; i++) season(w)
    expect(w.planet.features[0]!.name).not.toBe('')
    expect(w.planet.features[0]!.namedByCulture).toBe(s.cultureId)
    expect(w.planet.volcanoes[0]!.name).not.toBe('')
    if (!knows(w, s.mapId, w.planet.grid.count - 1)) expect(w.planet.features[1]!.name).toBe('')
    const e = events(w, 'exploration').find((x) => x.title.includes(w.planet.features[0]!.name))
    expect(e?.settlements).toEqual([s.id])
  })

  it('shows the whole planet to a people with satellites', () => {
    const w = bareWorld()
    const s = w.settlements.must(1)
    teach(s, 'satellites')
    for (let i = 0; i < 4; i++) season(w)
    const m = w.maps.must(s.mapId)
    expect(m.count).toBe(w.planet.grid.count)
    expect(bitCount(m.cells)).toBe(m.count)
    expect(events(w, 'exploration').filter((e) => e.importance === 4)).toHaveLength(1)
  })
})

describe('exchange', () => {
  it('teaches both ends of a trade route about each other and sells charts for luxuries', () => {
    const w = bareWorld()
    const [a, b] = w.settlements.all() as [Settlement, Settlement]
    const path = travel(w, new Rng(1), w.maps.must(a.mapId), landCraft(a), a.cell, b.cell, 5000).cells
    w.tradeRoutes.create((id) => ({ id, from: a.id, to: b.id, path, volume: 5, goods: [0], openedTick: w.tick, closedTick: -1, bySea: false, blockedBy: 0 }))
    teach(a, 'cartography', 'writing')
    reveal(w, a.mapId, a.cell, 14)
    const luxuries = GOODS.indexOf('luxuries')
    for (let i = 0; i < 4; i++) season(w)
    // Without anything to pay with, the buyer only learns the road and the country around its partner.
    const unpaid = w.maps.must(b.mapId).count
    expect(knows(w, b.mapId, a.cell)).toBe(true)
    expect(events(w, 'contact')).toHaveLength(1)
    expect(unpaid).toBeLessThan(120)
    b.stock[luxuries] = 100
    for (let i = 0; i < 4 * 12; i++) season(w)
    expect(w.maps.must(b.mapId).count).toBeGreaterThan(unpaid + 200)
    expect(b.stock[luxuries]!).toBeLessThan(100)
    expect(a.stock[luxuries]! + b.stock[luxuries]!).toBeCloseTo(100, 2)
  })
})

describe('travel', () => {
  it('needs boats for water and never goes further from shore than the craft allows', () => {
    const w = bareWorld(), p = w.planet
    const s = w.settlements.must(1), map = w.maps.must(s.mapId), port = coast(w)
    let south = 0
    for (let c = 0; c < p.grid.count; c++) if (p.grid.pos[c * 3 + 1]! < p.grid.pos[south * 3 + 1]!) south = c
    expect(seaCraft(s)).toBeNull()
    const onFoot = travel(w, new Rng(1), map, landCraft(s), port, south, 3000)
    expect(onFoot.cells.every((c) => isLand(p, c))).toBe(true)
    teach(s, 'rafts', 'sail')
    const boat = seaCraft(s)!
    const reach = (cells: number[]): number => {
      let leg = 0, most = 0
      for (const c of cells) {
        let shore = isLand(p, c)
        eachNeighbor(p.grid, c, (n) => { if (isLand(p, n)) shore = true })
        leg = shore ? 0 : leg + cellSizeKm(p)
        most = Math.max(most, leg)
      }
      return most
    }
    const sailed = travel(w, new Rng(1), map, boat, port, south, 3000)
    expect(sailed.cells.some((c) => !isLand(p, c))).toBe(true)
    expect(reach(sailed.cells)).toBeLessThanOrEqual(boat.reachKm)
    teach(s, 'shipbuilding', 'celestial_navigation')
    expect(reach(travel(w, new Rng(1), map, seaCraft(s)!, port, south, 3000).cells)).toBeGreaterThan(boat.reachKm)
  })
})

describe('expeditions', () => {
  it('leaves home, returns with new country, and makes its leader known', () => {
    const w = bareWorld()
    const s = w.settlements.must(1)
    w.config.rates.mortality = 0
    restless(w, s)
    const party = firstParty(w)
    expect(party.members[0]).toBe(party.leaderId)
    expect(party.members.length).toBeGreaterThanOrEqual(2)
    expect(party.path.length).toBeGreaterThanOrEqual(2)
    const far = party.path.at(-1)!
    const fame = w.people.fame[w.people.row(party.leaderId)]!
    expect(knows(w, s.mapId, far)).toBe(false)
    while (w.exploration!.parties.includes(party)) season(w)
    expect(w.tick).toBe(party.returnTick)
    for (const c of party.path) expect(knows(w, s.mapId, c)).toBe(true)
    const r = w.people.row(party.leaderId)
    expect(w.people.fame[r]!).toBeGreaterThan(fame)
    expect([...w.people.memTick.subarray(r * 8, r * 8 + 8)]).toContain(party.returnTick)
  })

  it('goes looking for land because of hunger, and the reason stays linked to the famine', () => {
    const w = bareWorld()
    const s = w.settlements.must(1)
    restless(w, s)
    s.foodSecurity = 0.5
    w.config.rates.mortality = 500
    let famine = 0
    const party = firstParty(w, (ctx) => {
      famine ||= ctx.emit({ type: 'famine', importance: 2, title: 'Famine in Orun', description: 'The hunt failed.', cause: 'No rain fell', settlements: [s.id] })
      ctx.signals.hardship.set(s.id, famine)
    })
    expect(party.purpose).toBe('land')
    expect(party.cause).toContain('50 percent')
    expect(party.causes).toEqual([famine])
    const before = w.people.count
    // With danger turned up this far nobody can come back.
    while (w.exploration!.parties.includes(party)) season(w)
    const loss = events(w, 'exploration').find((e) => e.title.includes('never came back'))!
    expect(loss.causes).toContain(famine)
    expect(loss.data['lost']).toBe(party.members.length)
    expect(w.people.count).toBe(before - party.members.length)
    const deaths = events(w, 'death')
    expect(deaths).toHaveLength(party.members.length)
    for (const d of deaths) expect(d.causes).toContain(loss.id)
    expect(knows(w, s.mapId, party.path.at(-1)!)).toBe(false)
  })

  it('finds ore its people can recognise and introduces strangers to each other once', () => {
    const w = bareWorld()
    w.config.rates.mortality = 0
    const [a, b] = w.settlements.all() as [Settlement, Settlement]
    const rng = new Rng(3)
    const { cells } = travel(w, rng, w.maps.must(a.mapId), { ...landCraft(a) }, a.cell, b.cell, 5000)
    expect(cells.at(-1)).toBe(b.cell)
    const bury = (kind: 'gold' | 'uranium'): number => w.planet.deposits.create((id) => ({ id, cell: cells[1]!, kind, initial: 10, remaining: 10, discovered: false })).id
    const gold = Array.from({ length: 6 }, () => bury('gold')), uranium = bury('uranium')
    const party = sendOut(w, a, { path: cells })
    season(w)
    expect(gold.some((id) => w.planet.deposits.must(id).discovered)).toBe(true)
    expect(w.planet.deposits.must(uranium).discovered).toBe(false)
    const back = events(w, 'exploration').find((e) => e.people.includes(party.leaderId))!
    expect(back.title).toContain('gold')
    const met = events(w, 'contact')
    expect(met).toHaveLength(1)
    expect(met[0]!.settlements).toEqual([a.id, b.id])
    expect(met[0]!.causes).toContain(back.id)
    expect(w.maps.must(b.mapId).met).toContain(a.cultureId)
    sendOut(w, a, { path: cells })
    season(w)
    expect(events(w, 'contact')).toHaveLength(1)
  })

  it('keeps a find on the map of the finders until it is told, sold or found again', () => {
    const w = bareWorld(), ctx = createContext(w)
    const [a, b] = w.settlements.all() as [Settlement, Settlement]
    const { cells } = travel(w, new Rng(3), w.maps.must(a.mapId), landCraft(a), a.cell, b.cell, 5000)
    // Gold a day from the second town, which has mapped the place and never noticed the ore.
    const gold = Array.from({ length: 6 }, () => w.planet.deposits.create((id) => ({ id, cell: cells.at(-2)!, kind: 'gold', initial: 10, remaining: 10, discovered: false })))
    reveal(w, b.mapId, b.cell, 2)
    w.config.rates.mortality = 0
    sendOut(w, a, { path: cells })
    season(w)
    const found = gold.filter((d) => knowsDeposit(w, a.mapId, d.id))
    expect(found.length).toBeGreaterThan(0)
    expect(found.every((d) => d.discovered && !knowsDeposit(w, b.mapId, d.id))).toBe(true)
    expect(w.maps.must(a.mapId).ores).toEqual(found.map((d) => d.id))
    // Their own party can still find the same seams, and that is news at home.
    const back = sendOut(w, b, { path: [...cells].reverse().slice(1, 4) })
    season(w)
    expect(events(w, 'exploration').some((e) => e.people.includes(back.leaderId) && e.title.includes('gold'))).toBe(true)
    // A people that splits off keeps what it knew, and allies tell each other.
    expect(copyMap(w, a.mapId).ores).toEqual(w.maps.must(a.mapId).ores)
    const third = createMap(w)
    shareMap(ctx, a.mapId, third.id)
    expect(third.ores).toEqual(w.maps.must(a.mapId).ores)
    for (const m of w.maps) expect(m.count).toBe(bitCount(m.cells))
  })

  it('records the first voyage around the world, and only one as the first', () => {
    const w = bareWorld()
    w.config.rates.mortality = 0
    const s = w.settlements.must(1), port = coast(w)
    w.planet.settlementAt[s.cell] = 0
    s.cell = port
    w.planet.settlementAt[port] = s.id
    const trail = roundTheWorld(w, new Rng(5), port)!
    expect(trail.cells.at(-1)).toBe(port)
    expect(Math.abs(windings(w.planet, port, trail.cells))).toBeGreaterThan(0.9)
    const voyage = { path: trail.cells, purpose: 'circumnavigation', mode: 'sea' } as const
    const party = sendOut(w, s, voyage)
    season(w)
    const first = events(w, 'exploration').filter((e) => e.importance === 4)
    expect(first).toHaveLength(1)
    expect(first[0]!.title).toContain('around the world')
    expect(w.exploration!.firsts['circumnavigation']).toBe(first[0]!.id)
    expect(w.people.fame[w.people.row(party.leaderId)]!).toBeGreaterThan(10)
    sendOut(w, s, voyage)
    season(w)
    expect(events(w, 'exploration').filter((e) => e.importance === 4)).toHaveLength(1)
  })

  it('recognises an ocean crossing by the open water before a new shore', () => {
    const w = bareWorld(), p = w.planet, port = coast(w)
    // An island far to the south.
    let south = 0
    for (let c = 0; c < p.grid.count; c++) if (p.grid.pos[c * 3 + 1]! < p.grid.pos[south * 3 + 1]!) south = c
    p.water[south] = 0
    const s = w.settlements.must(1)
    teach(s, 'rafts', 'sail', 'shipbuilding', 'celestial_navigation', 'compass')
    const { cells } = travel(w, new Rng(2), w.maps.must(s.mapId), seaCraft(s)!, port, south, 6000)
    const crossing = longestCrossing(p, port, cells)
    expect(cells.at(-1)).toBe(south)
    expect(crossing.km).toBeGreaterThan(0.6 * cellAngle(p.grid, port, south) * p.radiusKm)
    bitClear(w.maps.must(s.mapId).cells, crossing.landfall)
    w.config.rates.mortality = 0
    sendOut(w, s, { path: cells, mode: 'sea' })
    season(w)
    expect(events(w, 'exploration').some((e) => e.importance === 4 && e.title.includes('crossed'))).toBe(true)
    expect(bitHas(w.maps.must(s.mapId).cells, south)).toBe(true)
  })

  it('replays exactly from the same seed', () => {
    const run = (): string => {
      const w = bareWorld({ seed: 'replay' })
      for (const s of w.settlements) { restless(w, s); s.labor[OCCUPATIONS.indexOf('hunter')] = 10 }
      for (let i = 0; i < 120; i++) season(w)
      return JSON.stringify([w.history.pending, [...w.maps].map((m) => [...m.cells]), w.people.count])
    }
    expect(run()).toBe(run())
  })
})
