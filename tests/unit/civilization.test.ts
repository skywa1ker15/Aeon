import { describe, expect, it } from 'vitest'
import { createContext } from '../../src/sim/engine.ts'
import { MODS, TECH_INDEX, WATER_NONE } from '../../src/sim/constants.ts'
import { bitHas, bitSet } from '../../src/sim/core/bitset.ts'
import { Rng } from '../../src/sim/core/rng.ts'
import { eachNeighbor } from '../../src/sim/core/grid.ts'
import {
  civilizationSystem, cohesion, createCiv, endCiv, kindFor, members, recomputeTerritory, setOverlord, shapeOf, transferSettlement,
} from '../../src/sim/systems/civilization.ts'
import { colorDistance, demonymOf, hslToRgb, PALETTE } from '../../src/sim/systems/civilization/identity.ts'
import { considerCollapse, considerPartition, considerSeat, considerSecession } from '../../src/sim/systems/civilization/stability.ts'
import { tiesBetween, tradeIndex } from '../../src/sim/systems/civilization/ties.ts'
import { mergePolities, runVassals } from '../../src/sim/systems/civilization/union.ts'
import { signTreaty } from '../../src/sim/systems/diplomacy.ts'
import { newSettlement } from '../../src/sim/systems/settlements.ts'
import type { Civ, Settlement, SimContext, World } from '../../src/sim/types.ts'
import { bareWorld } from '../helpers.ts'

/** Splits part of a settlement off to a free neighbouring cell: same people, culture and language. */
function daughter(w: World, from: Settlement, name: string, people: number, steps = 1): Settlement {
  let cell = from.cell
  for (let i = 0; i < steps; i++) {
    const here = cell
    let next = -1
    eachNeighbor(w.planet.grid, here, (n) => { if (next < 0 && !w.planet.settlementAt[n] && w.planet.water[n] === WATER_NONE) next = n })
    cell = next
  }
  const map = w.maps.create((id) => ({ id, cells: new Uint32Array(Math.ceil(w.planet.grid.count / 32)), count: 0 }))
  const s = newSettlement(w, { name, cell, mobile: false, cultureId: from.cultureId, languageId: from.languageId, religionId: from.religionId, parentId: from.id, mapId: map.id })
  s.known.set(from.known)
  const p = w.people
  let left = people
  // Every third person, so that all ages come along.
  for (let k = 0; k < 3; k++) for (let r = k; r < p.count && left > 0; r += 3) if (p.settlement[r] === from.id) { p.settlement[r] = s.id; left-- }
  from.population -= people
  s.population = s.peakPopulation = people
  return s
}
const step = (w: World): SimContext => { w.tick++; const ctx = createContext(w); civilizationSystem.run!(ctx); return ctx }
const oru = (w: World): Settlement => w.settlements.must(1)
const teva = (w: World): Settlement => w.settlements.must(2)
/** One civ over Orun, the capital, a daughter village and the foreign Tevan. */
function mixedCiv(size = 100): { w: World; ctx: SimContext; civ: Civ; village: Settlement } {
  const w = bareWorld({ size })
  const village = daughter(w, oru(w), 'Kes', Math.floor(size * 0.4))
  const ctx = createContext(w)
  const civ = createCiv(ctx, [oru(w), village], { cause: 'A test union' })
  transferSettlement(ctx, teva(w), civ.id, 'A test conquest')
  return { w, ctx, civ, village }
}
/** Rules every world must satisfy after any tick. */
function expectSound(w: World): void {
  const living = new Set(w.civs.filter((c) => c.endedTick < 0).map((c) => c.id))
  for (const s of w.settlements) if (s.civId) { expect(s.endedTick).toBeLessThan(0); expect(living.has(s.civId)).toBe(true) }
  for (const c of w.civs) if (c.endedTick < 0) {
    const seat = w.settlements.must(c.capitalId)
    expect(seat.endedTick).toBeLessThan(0)
    expect(seat.civId).toBe(c.id)
    expect(w.maps.has(c.mapId)).toBe(true)
  }
  for (const id of w.planet.owner) if (id) expect(living.has(id)).toBe(true)
}

describe('founding', () => {
  it('gathers people, knowledge and maps under one capital and records why', () => {
    const w = bareWorld({ size: 80 })
    bitSet(teva(w).known, TECH_INDEX.pottery)
    const ctx = createContext(w)
    const civ = createCiv(ctx, [oru(w), teva(w)], { cause: 'A shared fear of raiders', leaderId: w.people.id[70]! })
    expect(civ.population).toBe(160)
    expect(members(ctx, civ).map((s) => s.id)).toEqual([1, 2])
    expect(bitHas(civ.known, TECH_INDEX.pottery) && bitHas(civ.known, TECH_INDEX.fire)).toBe(true)
    expect(oru(w).mapId).toBe(civ.mapId)
    expect(teva(w).mapId).toBe(civ.mapId)
    expect(w.maps.size).toBe(1)
    const event = w.history.recent.find((e) => e.type === 'civ_founded')!
    expect(event.cause).toBe('A shared fear of raiders')
    expect(event.civs).toEqual([civ.id])
    expect(event.description).toContain('160 people')
    expectSound(w)
  })
  it('gives neighbours names of their own and colours that can be told apart', () => {
    const w = bareWorld()
    const ctx = createContext(w)
    const a = createCiv(ctx, [oru(w)], { cause: 'test' }), b = createCiv(ctx, [teva(w)], { cause: 'test' })
    expect(a.name).not.toBe(b.name)
    expect(colorDistance(a.color, b.color)).toBeGreaterThan(20_000)
    expect(new Set(PALETTE).size).toBe(PALETTE.length)
    expect(hslToRgb(0, 1, 0.5)).toBe(0xff0000)
    expect([demonymOf('Tarva'), demonymOf('Orun'), demonymOf('Tarvi')]).toEqual(['Tarvi', 'Oruni', 'Tarvin'])
  })
  it('happens by itself where kin share a language, and not between distant strangers', () => {
    const w = bareWorld({ size: 160 })
    const village = daughter(w, oru(w), 'Kes', 60)
    for (let y = 0; y < 400 && w.civs.size === 0; y++) for (let i = 0; i < 4; i++) step(w)
    expect(w.civs.size).toBe(1)
    const civ = w.civs.must(1)
    expect(oru(w).civId).toBe(civ.id)
    expect(village.civId).toBe(civ.id)
    expect(teva(w).civId).toBe(0)
    expect(w.history.recent.find((e) => e.type === 'civ_founded')!.cause).toMatch(/language/)
    expectSound(w)
  })
})

describe('territory', () => {
  it('spreads from settlements over land, stops at water and never outlives its civ', () => {
    const { w, ctx, civ } = mixedCiv(300)
    for (const s of w.settlements) { s.kind = 'city'; s.population = 900 }
    recomputeTerritory(ctx)
    const p = w.planet
    let cells = 0
    for (let c = 0; c < p.grid.count; c++) if (p.owner[c]) { cells++; expect(p.owner[c]).toBe(civ.id); expect(p.water[c]).toBe(WATER_NONE) }
    expect(cells).toBeGreaterThan(3)
    expect(civ.area).toBeGreaterThan(0)
    for (const s of members(ctx, civ)) expect(p.owner[s.cell]).toBe(civ.id)
    endCiv(ctx, civ, 'test')
    expect(p.owner.every((x) => x === 0)).toBe(true)
  })
  it('grows with the settlements and cannot jump a strait without boats', () => {
    const w = bareWorld({ size: 60 })
    const s = oru(w), p = w.planet
    s.mods[MODS.indexOf('sea_travel')] = 0
    const ctx = createContext(w)
    const civ = createCiv(ctx, [s], { cause: 'test' })
    recomputeTerritory(ctx)
    const small = civ.area
    s.population = 2500
    s.kind = 'city'
    recomputeTerritory(ctx)
    expect(civ.area).toBeGreaterThan(small)
    // Ring of sea around the town: it holds only its own cell until it can sail.
    eachNeighbor(p.grid, s.cell, (n) => { p.water[n] = 1 })
    recomputeTerritory(ctx)
    expect(p.owner.reduce((n, x) => n + (x === civ.id ? 1 : 0), 0)).toBe(1)
    s.mods[MODS.indexOf('sea_travel')] = 3
    recomputeTerritory(ctx)
    expect(p.owner.reduce((n, x) => n + (x === civ.id ? 1 : 0), 0)).toBeGreaterThan(1)
  })
  describe('under a border settlement', () => {
    /** Orun and Tevan three cells apart, each its own civ of 2,500 people. */
    const neighbours = (): { w: World; ctx: SimContext; a: Civ; b: Civ; cells: (owner: number) => number[] } => {
      const w = bareWorld({ size: 60, level: 6 }), g = w.planet.grid
      let cell = oru(w).cell
      for (let i = 0; i < 3; i++) cell = g.neighbors[cell * 6]!
      w.planet.settlementAt[teva(w).cell] = 0
      teva(w).cell = cell
      w.planet.settlementAt[cell] = 2
      const ctx = createContext(w)
      const [a, b] = [oru(w), teva(w)].map((s) => createCiv(ctx, [s], { cause: 'test' })) as [Civ, Civ]
      for (const s of w.settlements) { s.population = 2500; s.kind = 'town' }
      recomputeTerritory(ctx)
      return { w, ctx, a, b, cells: (owner) => Array.from(w.planet.owner.keys()).filter((c) => w.planet.owner[c] === owner) }
    }
    it('the line stays where it was sworn, however one side grows or the other shrinks, until the treaty ends', () => {
      const { w, ctx, a, b, cells } = neighbours()
      const hers = cells(b.id)
      const passed = (): number => hers.filter((c) => w.planet.owner[c] === a.id).length
      const pact = signTreaty(ctx, 'border', [a.id, b.id], 40, ['The border stays where it runs today'], 'Quarrels over land')
      Object.assign(oru(w), { population: 9000, kind: 'metropolis' })
      const area = a.area
      recomputeTerritory(ctx)
      expect(a.area).toBeGreaterThan(area)
      expect(passed()).toBe(0)
      Object.assign(teva(w), { population: 200, kind: 'village' })
      for (let i = 0; i < 5; i++) recomputeTerritory(ctx)
      expect(passed()).toBe(0)
      pact.endedTick = w.tick
      recomputeTerritory(ctx)
      expect(passed()).toBeGreaterThan(20)
      expectSound(w)
    })
    it('a band is a guest on the other side, and a town that is handed over keeps its fields', () => {
      const { w, ctx, a, b, cells } = neighbours()
      signTreaty(ctx, 'border', [a.id, b.id], 40, ['The border stays where it runs today'], 'Quarrels over land')
      const before = cells(b.id).length
      const free = cells(b.id).find((c) => !w.planet.settlementAt[c] && !Array.from({ length: 6 }, (_, k) => w.planet.grid.neighbors[c * 6 + k]!).some((n) => w.planet.owner[n] !== b.id))!
      const band = newSettlement(w, { name: 'Wanderers', cell: free, mobile: true, cultureId: 1, languageId: 1, religionId: 1, civId: a.id, mapId: a.mapId })
      band.population = 30
      recomputeTerritory(ctx)
      expect(w.planet.owner[free]).toBe(b.id)
      expect(cells(b.id).length).toBe(before)
      const town = newSettlement(w, { name: 'Kes', cell: cells(b.id).find((c) => !w.planet.settlementAt[c])!, mobile: false, cultureId: 2, languageId: 2, religionId: 2, civId: b.id, mapId: b.mapId })
      Object.assign(town, { population: 1500, kind: 'town', foundedTick: 0, arrivedTick: 0 })
      recomputeTerritory(ctx)
      const mine = cells(a.id).length
      transferSettlement(ctx, town, a.id, 'A test cession')
      recomputeTerritory(ctx)
      expect(w.planet.owner[town.cell]).toBe(a.id)
      expect(cells(a.id).length).toBeGreaterThan(mine + 3)
    })
  })
})

describe('transfers and endings', () => {
  it('moves the capital when it is lost and ends a civ with its last settlement', () => {
    const { w, ctx, civ, village } = mixedCiv()
    const taker = createCiv(ctx, [oru(w)], { cause: 'The capital changed sides' })
    expect(civ.capitalId).toBe(2)
    expect(civ.population).toBe(140)
    transferSettlement(ctx, village, 0, 'It chose freedom')
    expect(village.civId).toBe(0)
    expect(village.mapId).not.toBe(civ.mapId)
    transferSettlement(ctx, teva(w), taker.id, 'It was conquered')
    expect(civ.endedTick).toBe(w.tick)
    expect(civ.endCause).toContain('conquered')
    expect(w.history.recent.some((e) => e.type === 'civ_merged' && e.civs.includes(civ.id) && e.civs.includes(taker.id))).toBe(true)
    // A settlement that dies is let go within a tick, and here its civ goes with it.
    oru(w).endedTick = teva(w).endedTick = w.tick
    oru(w).endCause = 'the river flooded'
    step(w)
    expect(oru(w).civId).toBe(0)
    expect(taker.endCause).toContain('river flooded')
    expectSound(w)
  })
  it('clears treaties, relations and tribute when a civ ends', () => {
    const w = bareWorld()
    const ctx = createContext(w)
    const a = createCiv(ctx, [oru(w)], { cause: 'test' }), b = createCiv(ctx, [teva(w)], { cause: 'test' })
    w.relations.create((id) => ({ id, a: a.id, b: b.id, opinion: 10, tension: 0, trust: 0, trade: 0, contactTick: 0, atWar: 0, rivalry: false, lastReason: '' }))
    const pact = w.treaties.create((id) => ({ id, kind: 'trade', members: [a.id, b.id], name: 'Accord', signedTick: 0, expiresTick: -1, endedTick: -1, terms: [], eventId: 0 }))
    b.overlordId = a.id
    endCiv(ctx, a, 'Its council never met again')
    expect(pact.endedTick).toBe(w.tick)
    expect(w.relations.size).toBe(0)
    expect(b.overlordId).toBe(0)
    expect(oru(w).civId).toBe(0)
    expect(w.maps.has(oru(w).mapId)).toBe(true)
    setOverlord(ctx, b, a.id, 'an ended civ cannot be an overlord')
    expect(b.overlordId).toBe(0)
  })
  it('takes food from a vassal and in time annexes one with similar customs', () => {
    const w = bareWorld({ size: 150 })
    const village = daughter(w, oru(w), 'Kes', 40)
    const ctx = createContext(w)
    const lord = createCiv(ctx, [oru(w)], { cause: 'test' }), vassal = createCiv(ctx, [village], { cause: 'test' })
    w.treaties.create((id) => ({ id, kind: 'vassalage', members: [lord.id, vassal.id], name: 'Submission', signedTick: w.tick - 160, expiresTick: -1, endedTick: -1, terms: [], eventId: 0 }))
    vassal.overlordId = lord.id
    village.stock[0] = 1000
    runVassals(ctx)
    expect(village.stock[0]).toBeCloseTo(950, 0)
    for (let y = 0; y < 400 && vassal.endedTick < 0; y++) { w.tick += 4; runVassals(createContext(w)) }
    expect(vassal.endedTick).toBeGreaterThan(0)
    expect(members(ctx, lord)).toHaveLength(2)
    expect(lord.population).toBe(150)
    expect(w.history.recent.find((e) => e.type === 'civ_merged')!.cause).toMatch(/years of tribute/)
    step(w)
    expectSound(w)
  })
})

describe('holding together', () => {
  it('counts bilingual people when it asks whether two places understand each other', () => {
    const { w, civ, village } = mixedCiv()
    // The village speaks the foreign tongue of Tevan; half of it still knows that of the capital, or nobody does.
    village.languageId = 2
    const measure = (): { ties: number; speech: number } => {
      const ctx = createContext(w)
      return { ties: tiesBetween(ctx, oru(w), village, tradeIndex(w))!.score, speech: cohesion(ctx, civ, village, 3).drags.find((d) => d.text === 'a different language')!.weight }
    }
    const strangers = measure()
    village.secondLanguage = { languageId: 1, share: 0.5 }
    const neighbours = measure()
    expect(neighbours.ties).toBeGreaterThan(strangers.ties + 0.1)
    expect(neighbours.speech).toBeCloseTo(strangers.speech / 2, 6)
  })

  it('hunger and unrest in a foreign province lead to secession that names them', () => {
    const { w, civ, village } = mixedCiv(200)
    // Good roads and mail, so that distance alone does not decide.
    for (const m of ['land_travel', 'communication'] as const) oru(w).mods[MODS.indexOf(m)] = 14
    const loyal = cohesion(createContext(w), civ, village, 3).value
    const t = teva(w)
    const calm = cohesion(createContext(w), civ, t, 3).value
    t.foodSecurity = 0.3
    t.unrest = 0.9
    const c = cohesion(createContext(w), civ, t, 3)
    expect(loyal).toBeGreaterThan(calm)
    expect(calm).toBeGreaterThan(c.value)
    let left = false
    for (let y = 0; y < 60 && !left; y++) {
      w.tick += 4
      const ctx = createContext(w)
      left = considerSecession(ctx, civ, members(ctx, civ), ctx.rng('test'))
    }
    expect(left).toBe(true)
    expect(t.civId).not.toBe(civ.id)
    expect(village.civId).toBe(civ.id)
    const split = w.history.recent.find((e) => e.type === 'civ_split')!
    expect(split.cause).toMatch(/hunger in Tevan|unrest in Tevan/)
    expect(w.civs.must(t.civId).parentId).toBe(civ.id)
    expectSound(w)
  })
  it('a disputed succession splits a civ between two centres', () => {
    const w = bareWorld({ size: 200 })
    const far = daughter(w, oru(w), 'Kes', 70, 3), near = daughter(w, oru(w), 'Lom', 20), beside = daughter(w, far, 'Mur', 20)
    const ctx = createContext(w)
    const heir = w.people.id[Array.from({ length: w.people.count }, (_, r) => r).find((r) => w.people.settlement[r] === oru(w).id && w.people.ageYears(r, w.tick) > 25)!]!
    const civ = createCiv(ctx, [oru(w), far, near, beside], { cause: 'test', leaderId: heir })
    const reign = (name: string, personId: number, fromTick: number, toTick: number): Civ['leaders'][number] => ({ personId, name, fromTick, toTick, how: '', end: '' })
    civ.leaders = [reign('Ana the Elder', 99_999, w.tick - 80, w.tick), reign('Tor', heir, w.tick, -1)]
    civ.leaderId = heir
    civ.government.succession = 'heir'
    civ.government.legitimacy = 0.05
    civ.crisis = 1
    let split = false
    for (let i = 0; i < 60 && !split; i++) split = considerPartition(ctx, civ, members(ctx, civ), new Rng(i))
    expect(split).toBe(true)
    expect(far.civId).toBe(beside.civId)
    expect(far.civId).not.toBe(civ.id)
    expect(near.civId).toBe(civ.id)
    expect(w.history.recent.find((e) => e.type === 'civ_split')!.cause).toContain('Ana the Elder')
    expectSound(w)
  })
  it('famine brings a civ down and the collapse points back to it, while a fed one lasts', () => {
    const run = (hungry: boolean): { w: World; civ: Civ; famine: number } => {
      const { w, civ } = mixedCiv()
      const famine = createContext(w).emit({ type: 'famine', importance: 2, title: 'Famine in Orun', description: 'The stores are empty.', cause: 'A dry year', settlements: [1], civs: [civ.id] })
      civ.foundedTick = 0
      civ.government.legitimacy = hungry ? 0.1 : 0.7
      for (const s of w.settlements) if (hungry) { s.foodSecurity = 0.1; s.hungerSeasons = 6; s.unrest = 0.8 }
      for (let y = 0; y < 15 && civ.endedTick < 0; y++) {
        w.tick++
        const ctx = createContext(w)
        considerCollapse(ctx, civ, members(ctx, civ), ctx.rng('test'))
      }
      return { w, civ, famine }
    }
    const bad = run(true), good = run(false)
    expect(good.civ.endedTick).toBe(-1)
    expect(bad.civ.endedTick).toBeGreaterThan(0)
    const end = bad.w.history.recent.find((e) => e.type === 'civ_collapsed')!
    expect(end.causes).toContain(bad.famine)
    expect(end.cause).toContain('famine')
    expect(bad.w.settlements.all().every((s) => s.civId === 0)).toBe(true)
  })
})

describe('the cost of size', () => {
  it('weakens the hold with distance and with the number of places', () => {
    const w = bareWorld({ size: 200 })
    const near = daughter(w, oru(w), 'Kes', 40), far = daughter(w, oru(w), 'Lom', 40, 4)
    const ctx = createContext(w)
    const civ = createCiv(ctx, [oru(w), near, far], { cause: 'test' })
    expect(cohesion(ctx, civ, near, 3).value).toBeGreaterThan(cohesion(ctx, civ, far, 3).value)
    expect(cohesion(ctx, civ, near, 3).value).toBeGreaterThan(cohesion(ctx, civ, near, 30).value)
    expect(cohesion(ctx, civ, far, 30).drags.some((d) => d.text.includes('ruling 30 settlements') && d.weight > 0.1)).toBe(true)
  })
  it('moves the seat of government to the city that has outgrown it', () => {
    const w = bareWorld({ size: 200 })
    const village = daughter(w, oru(w), 'Kes', 30)
    const ctx = createContext(w)
    const civ = createCiv(ctx, [village], { cause: 'test' })
    transferSettlement(ctx, oru(w), civ.id, 'test')
    for (let i = 0; i < 200 && civ.capitalId === village.id; i++) considerSeat(ctx, civ, members(ctx, civ), new Rng(i))
    expect(civ.capitalId).toBe(1)
    expect(w.history.recent.some((e) => e.type === 'territory' && e.title.includes('capital') && /30/.test(e.cause))).toBe(true)
  })
  it('lets a small people join a greater one of the same ways, and strangers stay apart', () => {
    const w = bareWorld({ size: 200 })
    const village = daughter(w, oru(w), 'Kes', 30)
    const ctx = createContext(w)
    const great = createCiv(ctx, [oru(w)], { cause: 'test' }), small = createCiv(ctx, [village], { cause: 'test' }), other = createCiv(ctx, [teva(w)], { cause: 'test' })
    for (const b of [small, other]) w.relations.create((id) => ({ id, a: great.id, b: b.id, opinion: 20, tension: 0, trust: 0, trade: 0, contactTick: 0, atWar: 0, rivalry: false, lastReason: '' }))
    for (let y = 0; y < 600 && small.endedTick < 0; y++) { w.tick += 4; mergePolities(createContext(w)) }
    expect(small.endedTick).toBeGreaterThan(0)
    expect(village.civId).toBe(great.id)
    expect(other.endedTick).toBe(-1)
    expect(small.endCause).toContain('30 people')
    expectSound(w)
  })
})

describe('kinds', () => {
  it('follow size, peoples, government and administration in both directions', () => {
    const { w, ctx, civ } = mixedCiv()
    const list = members(ctx, civ)
    civ.government.kind = 'monarchy'
    for (const s of list) s.population = 200
    expect(kindFor(civ, shapeOf(civ, list))).toBe('kingdom')
    for (const t of ['writing', 'law_codes'] as const) bitSet(civ.known, TECH_INDEX[t])
    expect(kindFor(civ, shapeOf(civ, list))).toBe('state')
    for (const s of list) s.population = 15
    expect(kindFor(civ, shapeOf(civ, list))).toBe('tribe')
    civ.government.kind = 'federation'
    expect(kindFor(civ, shapeOf(civ, list))).toBe('federation')
    w.tick = 401 - 1
    step(w)
    expect(civ.kind).toBe('league')
    expect(w.history.recent.some((e) => e.type === 'civ_transformed' && e.civs.includes(civ.id))).toBe(true)
  })
})

it('replays identically and stays sound for a century', () => {
  const run = (): World => {
    const w = bareWorld({ size: 200 })
    for (const [i, from] of [[1, oru(w)], [2, teva(w)], [3, oru(w)], [4, teva(w)]] as const) daughter(w, from, `V${i}`, 50, i > 2 ? 2 : 1)
    for (let i = 0; i < 400; i++) { step(w); if (i % 40 === 0) expectSound(w) }
    return w
  }
  const a = run(), b = run()
  expect(a.history.recent.map((e) => e.title)).toEqual(b.history.recent.map((e) => e.title))
  expect([...a.planet.owner]).toEqual([...b.planet.owner])
  expectSound(a)
})
