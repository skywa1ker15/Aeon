import { describe, expect, it } from 'vitest'
import { ACTIONS, BUILDINGS, DEATH_CAUSES, FLAG, GOALS, GOODS, N_SKILLS, OCCUPATIONS, SKILLS } from '../../src/sim/constants.ts'
import { createContext, recount } from '../../src/sim/engine.ts'
import { createCiv, endCiv } from '../../src/sim/systems/civilization.ts'
import { bringWord, contact, relationOf, signTreaty, treatyBetween, wordOf } from '../../src/sim/systems/diplomacy.ts'
import { foundSettlement } from '../../src/sim/systems/settlements.ts'
import { declareWar, endWar, warfareSystem } from '../../src/sim/systems/warfare.ts'
import { raid } from '../../src/sim/systems/warfare/raids.ts'
import { occupationSeason } from '../../src/sim/systems/warfare/siege.ts'
import { blockade, infiltrate } from '../../src/sim/systems/warfare/shadow.ts'
import { pairFacts, survey } from '../../src/sim/systems/diplomacy-survey.ts'
import { politicsSystem } from '../../src/sim/systems/politics.ts'
import { religionSystem } from '../../src/sim/systems/religion.ts'
import { canFight, defenders, fighterWorth, km, openTheatre } from '../../src/sim/systems/warfare/common.ts'
import type { Army, Civ, HistoricalEvent, Settlement, SimContext, War, World } from '../../src/sim/types.ts'
import type { WarGoal } from '../../src/sim/constants.ts'
import { bareWorld } from '../helpers.ts'

const FOOD = GOODS.indexOf('food'), WEAPONS = GOODS.indexOf('weapons'), LIVESTOCK = GOODS.indexOf('livestock'), TIN = GOODS.indexOf('tin'), WALL = BUILDINGS.indexOf('wall')
const died = (w: World, ...causes: (typeof DEATH_CAUSES)[number][]): number => causes.reduce((n, c) => n + w.ledger.deathsByCause[DEATH_CAUSES.indexOf(c)]!, 0)

/** One season of warfare alone: scheduled war events, then the system, then the engine's end-of-tick work. */
function season(w: World, before?: (ctx: SimContext) => void): SimContext {
  w.tick++
  const ctx = createContext(w)
  for (let e = w.queue.popDue(w.tick); e; e = w.queue.popDue(w.tick)) warfareSystem.handlers![e.kind]?.(ctx, e.payload)
  for (const s of w.settlements) s.stock[FOOD]! += s.population * 0.25
  before?.(ctx)
  warfareSystem.run!(ctx)
  w.people.sweep()
  recount(w)
  return ctx
}
interface Setup { w: World; a: Civ; d: Civ; home: Settlement; target: Settlement; war: War }
/** Two civs of one settlement each; `moved` adults of the second live with the first instead. */
function twoCivs(o: { seed?: string; size?: number; moved?: number; walls?: number; goal?: WarGoal; kind?: War['kind']; parent?: boolean } = {}): Setup {
  const w = bareWorld({ seed: o.seed ?? 'war', size: o.size ?? 160, techs: ['fire', 'stone_tools', 'hafting', 'bow'] })
  const [home, target] = [...w.settlements] as [Settlement, Settlement]
  let ctx = createContext(w)
  for (const r of ctx.residents(target.id).slice(-(o.moved ?? 60))) ctx.move(r, home.id)
  recount(w)
  ctx = createContext(w)
  for (const s of [home, target]) { s.stock[FOOD] = 1500; s.stock[WEAPONS] = 30 }
  target.buildings[WALL] = o.walls ?? 0
  const d = createCiv(ctx, [target], { cause: 'test' })
  const a = createCiv(ctx, [home], { cause: 'test', ...(o.parent ? { parentId: d.id } : {}) })
  const war = declareWar(ctx, a.id, d.id, o.goal ?? 'conquest', o.kind ?? 'interstate', 'A dispute over grazing land')!
  return { w, a, d, home, target, war }
}
const fightOn = (s: Setup, seasons = 80, check?: () => void): void => { for (let i = 0; i < seasons && s.war.endTick < 0; i++) { season(s.w); check?.() } }

describe('declaring war', () => {
  it('records sides, cause and a first army of residents', () => {
    const { w, a, d, home, war } = twoCivs()
    const event = w.history.pending.find((e) => e.id === war.eventId)!
    expect(event.type).toBe('war_declared')
    expect(event.cause).toContain('grazing land')
    expect([war.attackers, war.defenders]).toEqual([[a.id], [d.id]])
    const army = w.armies.find((x) => x.civId === a.id)!
    expect(army.soldiers.length).toBeGreaterThan(5)
    expect(home.stock[WEAPONS]!).toBeLessThan(30)
    for (const id of army.soldiers) {
      const r = w.people.row(id)
      expect(w.people.settlement[r]).toBe(home.id)
      expect(w.people.army[r]).toBe(army.id)
      expect(w.people.flags[r]! & FLAG.soldier).toBeTruthy()
    }
    expect(army.soldiers).toContain(army.commanderId)
    expect(declareWar(createContext(w), a.id, d.id, 'raid', 'interstate', 'again')).toBeNull()
  })
})

describe('a war of conquest by a much larger people', () => {
  const s = twoCivs({ moved: 80 })
  fightOn(s, 80, () => {
    for (const x of s.w.armies) for (const id of x.soldiers) expect(s.w.people.isAlive(id)).toBe(true)
  })
  const { w, war, a, d, target } = s
  it('counts as casualties exactly the people the ledger lost', () => {
    const c = war.casualties
    expect(war.battles.length).toBeGreaterThan(0)
    expect(c.attackers + c.defenders).toBeGreaterThan(0)
    expect(c.attackers + c.defenders).toBe(died(w, 'battle'))
    expect(c.civilians).toBe(died(w, 'massacre', 'execution'))
    const camp = war.campaignDeaths ?? [0, 0]
    expect(camp[0] + camp[1]).toBe(died(w, 'starvation', 'exposure', 'illness', 'drowning'))
    expect(w.ledger.founders - w.ledger.deaths).toBe(w.people.count)
  })
  it('really moves the settlement and ends the beaten state', () => {
    expect(war.endTick).toBeGreaterThan(0)
    expect(target.civId).toBe(a.id)
    expect(target.occupierId).toBe(0)
    expect(d.endedTick).toBeGreaterThan(0)
    expect(war.outcome).toContain(target.name)
  })
  it('chains declaration, battle, occupation and peace', () => {
    const all = new Map(w.history.pending.map((e) => [e.id, e]))
    const leadsBack = (e: HistoricalEvent | undefined, id: number): boolean => !!e && (e.id === id || e.causes.some((c) => leadsBack(all.get(c), id)))
    for (const type of ['battle', 'occupation', 'peace'] as const) expect(leadsBack(w.history.pending.find((e) => e.type === type), war.eventId)).toBe(true)
  })
  it('leaves most people alive and sends every soldier home', () => {
    expect(w.people.count).toBeGreaterThan(w.ledger.founders * 0.75)
    for (let i = 0; i < 16 && w.armies.size > 0; i++) season(w)
    expect(w.armies.size).toBe(0)
    for (let r = 0; r < w.people.count; r++) {
      expect(w.people.army[r]).toBe(0)
      expect(w.people.flags[r]! & FLAG.soldier).toBe(0)
    }
    expect(Math.max(...w.people.fame.subarray(0, w.people.count))).toBeGreaterThan(0.5)
  })
})

describe('an occupied town', () => {
  it('feeds the garrison that holds it', () => {
    const { w, a, target, war } = twoCivs({ moved: 80 })
    const army = w.armies.find((x) => x.civId === a.id)!
    for (const x of w.armies.all()) if (x.civId !== a.id) w.armies.remove(x.id)
    army.cell = target.cell
    army.supplies = 0
    target.occupierId = a.id
    target.stock[FOOD] = 1000
    occupationSeason(openTheatre(createContext(w)), war, target)
    expect(army.supplies).toBeCloseTo(0.75 * army.soldiers.length)
    expect(target.stock[FOOD]!).toBeCloseTo(1000 - army.supplies, 2)
    // An army that carries enough takes nothing.
    occupationSeason(openTheatre(createContext(w)), war, target)
    expect(target.stock[FOOD]!).toBeCloseTo(1000 - army.supplies, 2)
  })
})

describe('sides', () => {
  it('gather allies by treaty and shut the trade between enemies until peace', () => {
    const w = bareWorld({ seed: 'allies', size: 120 })
    const [x, y] = [...w.settlements] as [Settlement, Settlement]
    const ctx = createContext(w)
    const z = foundSettlement(ctx, y, ctx.residents(y.id).slice(-50), w.planet.grid.neighbors[y.cell * 6]!, { mobile: false, cause: 'test' })
    recount(w)
    const [a, d, c] = [x, y, z].map((s) => createCiv(ctx, [s], { cause: 'test' })) as [Civ, Civ, Civ]
    signTreaty(ctx, 'alliance', [d.id, c.id], 50, [], 'fear of the same neighbour')
    relationOf(w, d.id, c.id)!.trust = 100
    const route = w.tradeRoutes.create((id) => ({ id, from: x.id, to: y.id, path: [], volume: 40, goods: [FOOD], openedTick: 0, closedTick: -1, bySea: false, blockedBy: 0 }))
    const war = declareWar(ctx, a.id, d.id, 'territory', 'interstate', 'test')!
    expect(war.defenders).toEqual([d.id, c.id])
    season(w)
    expect([a.id, d.id]).toContain(route.blockedBy)
    endWar(createContext(w), war, 'Enough')
    expect(route.blockedBy).toBe(0)
  })
})

describe('sieges', () => {
  it('surround a walled place, eat its stores and make its people want to leave', () => {
    const s = twoCivs({ moved: 90, walls: 3, seed: 'siege' })
    let hit: SimContext | undefined, stores = 0
    for (let i = 0; i < 40 && s.war.endTick < 0 && !hit; i++) {
      const before = s.target.stock[FOOD]!, sieged = s.target.besiegedBy
      const ctx = season(s.w)
      if (sieged) { hit = ctx; stores = before }
    }
    expect(hit).toBeDefined()
    expect(s.w.history.pending.some((e) => e.type === 'siege' && e.settlements.includes(s.target.id))).toBe(true)
    expect(s.target.stock[FOOD]!).toBeLessThan(stores + s.target.population * 0.25)
    expect(hit!.signals.pushFactors.get(s.target.id)!.danger).toBeGreaterThan(0)
    expect(hit!.signals.hardship.get(s.target.id)).toBeGreaterThan(0)
  })
})

describe('ending a war', () => {
  it('returns defeated rebels to the state they left, and frees a vassal that wins', () => {
    const lost = twoCivs({ goal: 'independence', kind: 'separatist', parent: true })
    lost.war.score = -60
    endWar(createContext(lost.w), lost.war, 'The rising failed')
    expect(lost.home.civId).toBe(lost.d.id)
    expect(lost.a.endedTick).toBe(lost.w.tick)
    expect(lost.w.armies.filter((x) => x.civId === lost.a.id)).toEqual([])

    const won = twoCivs({ goal: 'independence' })
    won.a.overlordId = won.d.id
    won.war.score = 60
    endWar(createContext(won.w), won.war, 'The overlord let go')
    expect([won.a.overlordId, won.a.endedTick]).toEqual([0, -1])
    expect(won.war.outcome).toContain('independent')
  })
  it('closes cleanly when a civ disappears, leaving nobody in a removed army', () => {
    const { w, d, war } = twoCivs()
    season(w)
    const ctx = createContext(w)
    endCiv(ctx, d, 'test')
    if (war.endTick < 0) season(w)
    season(w)
    expect(war.endTick).toBeGreaterThan(0)
    const ids = new Set(w.armies.all().map((x) => x.id))
    for (let r = 0; r < w.people.count; r++) if (w.people.army[r]) expect(ids.has(w.people.army[r]!)).toBe(true)
  })
  it('always happens, even between equals', () => {
    for (const seed of ['p', 'q', 'r']) {
      const s = twoCivs({ seed, moved: 0, goal: 'territory' })
      fightOn(s, 60)
      expect(s.war.endTick).toBeGreaterThan(0)
      expect(s.war.outcome.length).toBeGreaterThan(3)
    }
  })
})

describe('a rebellion', () => {
  it('brings its demands and a pardon when it wins, and returns the province', () => {
    const { w, a, d, home, war } = twoCivs({ goal: 'resources', kind: 'rebellion', parent: true })
    d.government.taxRate = 0.2
    d.treasury = 400
    war.score = 60
    endWar(createContext(w), war, 'The government gave in')
    expect(home.civId).toBe(d.id)
    expect(a.endedTick).toBe(w.tick)
    expect(d.government.taxRate).toBeCloseTo(0.1, 5)
    expect(home.treasury).toBeGreaterThan(10)
    expect(d.treasury + home.treasury).toBeCloseTo(400, 5)
  })
  it('hands many places back in one line of history', () => {
    const { w, a, d, home, target, war } = twoCivs({ goal: 'resources', kind: 'rebellion', parent: true, moved: 0 })
    const third = foundSettlement(createContext(w), home, createContext(w).residents(home.id).slice(0, 20), w.planet.grid.neighbors[home.cell * 6]!, { mobile: false, cause: 'test' })
    recount(w)
    expect(third.civId).toBe(a.id)
    war.score = -60
    endWar(createContext(w), war, 'The rebels gave up')
    expect([home.civId, third.civId, target.civId]).toEqual([d.id, d.id, d.id])
    const moves = w.history.pending.filter((e) => e.type === 'territory' && e.title.includes('passed'))
    expect(moves).toHaveLength(1)
    expect(moves[0]!.settlements).toEqual(expect.arrayContaining([home.id, third.id]))
  })
})

/** The free land cell nearest to that many km from one cell and as far as possible from another. */
function spot(w: World, from: number, away: number, awayFrom: number): number {
  let best = -1, least = Infinity
  for (let c = 0; c < w.planet.grid.count; c++) {
    if (w.planet.water[c] || w.planet.settlementAt[c]) continue
    const miss = Math.abs(km(w, from, c) - away) - 0.2 * km(w, awayFrom, c)
    if (miss < least) { least = miss; best = c }
  }
  return best
}
/** A daughter place of `people` residents of `from`, about that many km away on the side that faces away from the enemy. */
function settle(w: World, from: Settlement, enemy: Settlement, people: number, away: number): Settlement {
  const s = foundSettlement(createContext(w), from, createContext(w).residents(from.id).slice(0, people), spot(w, from.cell, away, enemy.cell), { mobile: false, cause: 'test' })
  recount(w)
  s.stock[FOOD] = 400
  return s
}
describe('a standing army', () => {
  /** A realm of four places, two of them far from the capital, attacked by its neighbour. `strength` = how well its army is kept. */
  const realm = (strength: number): { w: World; d: Civ; seat: Settlement; far: Settlement; war: War } => {
    const w = bareWorld({ seed: 'realm', size: 240, techs: ['fire', 'stone_tools', 'hafting', 'bow'] })
    const [x, seat] = [...w.settlements] as [Settlement, Settlement]
    const near = settle(w, seat, x, 40, 100), far = settle(w, seat, x, 60, 400), beyond = settle(w, far, x, 25, 100)
    const ctx = createContext(w)
    const a = createCiv(ctx, [x], { cause: 'test' }), d = createCiv(ctx, [seat, near, far, beyond], { cause: 'test' })
    d.capitalId = seat.id
    if (strength > 0) d.institutions.push({ kind: 'army', name: 'Standing Army', foundedTick: 0, settlementId: seat.id, strength })
    for (const s of w.settlements) s.stock[FOOD] = 1500
    return { w, d, seat, far, war: declareWar(ctx, a.id, d.id, 'territory', 'interstate', 'test')! }
  }
  const armiesOf = (r: { w: World; d: Civ }): Army[] => r.w.armies.filter((x) => x.civId === r.d.id)
  it('drills its people, holds their spirits up and counts for more strength', () => {
    const levy = realm(0), drilled = realm(0.4)
    for (const r of [levy, drilled]) season(r.w)
    const [x, y] = [armiesOf(levy)[0]!, armiesOf(drilled)[0]!]
    expect(y.training).toBeGreaterThan(x.training + 0.05)
    expect(y.morale).toBeGreaterThan(x.morale + 0.03)
    for (const r of [levy, drilled]) for (let i = 0; i < 4; i++) season(r.w)
    expect(drilled.d.militaryStrength).toBeGreaterThan(levy.d.militaryStrength)
  })
  it('that is well kept leads a second army from the far end of the country, out of the same people', () => {
    const one = realm(0.4), two = realm(0.9)
    for (const r of [one, two]) { expect(km(r.w, r.seat.cell, r.far.cell)).toBeGreaterThan(250); season(r.w) }
    expect(armiesOf(one)).toHaveLength(1)
    const pair = armiesOf(two)
    expect(pair).toHaveLength(2)
    expect(new Set(pair.map((x) => x.homeId)).size).toBe(2)
    expect(pair.every((x) => x.commanderId > 0 && x.soldiers.length >= 4)).toBe(true)
    expect(pair[0]!.commanderId).not.toBe(pair[1]!.commanderId)
    const called = [...pair.flatMap((x) => x.soldiers)]
    expect(new Set(called).size).toBe(called.length)
    expect(called.length).toBeLessThan(armiesOf(one)[0]!.soldiers.length * 1.5)
    // Each place serves in the army that gathers nearer to it.
    const p = two.w.people
    for (const x of pair) for (const id of x.soldiers) {
      const s = two.w.settlements.must(p.settlement[p.row(id)]!), home = two.w.settlements.must(x.homeId), other = two.w.settlements.must(pair.find((y) => y !== x)!.homeId)
      expect(km(two.w, home.cell, s.cell)).toBeLessThanOrEqual(km(two.w, other.cell, s.cell))
    }
  })
  it('leaves an invader to the army that is nearer and strong enough, so the other is free', () => {
    const { w, d, war } = realm(0.9)
    season(w)
    const [first, second] = armiesOf({ w, d }) as [Army, Army]
    const invader = w.armies.find((x) => x.civId === war.attackers[0])!
    for (const x of [first, second]) { x.state = 'mustering'; x.path = []; x.cell = w.settlements.must(x.homeId).cell }
    // A handful of raiders two cells from the first army's town.
    invader.soldiers.length = 5
    Object.assign(invader, { cell: spot(w, first.cell, 200, second.cell), path: [], state: 'mustering', raised: 5, morale: 0.6 })
    const post = second.cell
    season(w)
    expect(first.cell).not.toBe(w.settlements.must(first.homeId).cell)
    expect([second.cell, second.state]).toEqual([post, 'mustering'])
  })
})

describe('spies', () => {
  /** Sends one until one comes home; returns the word brought. */
  const send = (s: Setup): number => {
    const rel = relationOf(s.w, s.a.id, s.d.id) ?? contact(createContext(s.w), s.a.id, s.d.id, 'test')
    for (let i = 0; i < 40 && !wordOf(rel, s.a.id, s.w.tick); i++) { s.w.tick++; const ctx = createContext(s.w); infiltrate(openTheatre(ctx), ctx.rng('test'), rel, s.a, s.d) }
    return rel.intel!.find((x) => x.by === s.a.id)!.eventId
  }
  it('come home with a count of the fighters and walls they saw, which goes stale', () => {
    const s = twoCivs({ walls: 2, seed: 'spies' })
    s.d.soldiers = 17
    const id = send(s), event = s.w.history.pending.find((e) => e.id === id)!
    expect(event.type).toBe('espionage')
    expect(event.description).toContain('17 people under arms, and walls around Tevan')
    const rel = relationOf(s.w, s.a.id, s.d.id)!
    expect(wordOf(rel, s.a.id, s.w.tick)).toBe(1)
    expect(wordOf(rel, s.d.id, s.w.tick)).toBe(0)
    expect(wordOf(rel, s.a.id, s.w.tick + 24)).toBeCloseTo(0.5)
    expect(wordOf(rel, s.a.id, s.w.tick + 60)).toBe(0)
  })
  it('let their side come on the enemy unawares more often', () => {
    const ambushes = (informed: boolean): number => {
      let n = 0
      for (let k = 0; k < 60; k++) {
        const s = twoCivs({ seed: `ambush${k}`, size: 60, moved: 10 })
        const rel = relationOf(s.w, s.a.id, s.d.id) ?? contact(createContext(s.w), s.a.id, s.d.id, 'test')
        if (informed) bringWord(rel, s.a.id, s.w.tick + 1, 0)
        const x = s.w.armies.find((y) => y.civId === s.a.id)!
        Object.assign(x, { cell: s.target.cell, state: 'marching', path: [], targetCell: s.target.cell })
        season(s.w)
        n += s.w.history.pending.filter((e) => e.type === 'battle' && e.description.includes('came as a surprise')).length
      }
      return n
    }
    expect(ambushes(true)).toBeGreaterThan(ambushes(false))
  })
})

describe('a war for ore', () => {
  /** Tevan, its capital, has a larger village close to the enemy and a small one beyond it where tin is dug. */
  const tinWar = (prize: boolean): { w: World; a: Civ; d: Civ; home: Settlement; near: Settlement; mine: Settlement; war: War } => {
    const w = bareWorld({ seed: 'tin', size: 240, techs: ['fire', 'stone_tools', 'hafting', 'bow'] })
    const [home, seat] = [...w.settlements] as [Settlement, Settlement]
    const near = settle(w, seat, home, 60, 100), mine = settle(w, seat, home, 30, 450)
    w.planet.deposits.create((id) => ({ id, cell: mine.cell, kind: 'tin', initial: 900, remaining: 900, discovered: true }))
    mine.stock[TIN] = 50
    const ctx = createContext(w)
    const a = createCiv(ctx, [home], { cause: 'test' }), d = createCiv(ctx, [seat, near, mine], { cause: 'test' })
    d.capitalId = seat.id
    return { w, a, d, home, near, mine, war: declareWar(ctx, a.id, d.id, 'resources', 'interstate', 'test', [], prize ? ['tin'] : [])! }
  }
  it('says so when it is declared and sends the army to the place that has it', () => {
    const plain = tinWar(false), ore = tinWar(true)
    expect(ore.w.history.pending.find((e) => e.id === ore.war.eventId)!.description).toContain(`wants the tin of ${ore.d.name}`)
    const target = (x: ReturnType<typeof tinWar>): number => {
      // Nobody stands in the way of the march.
      for (const s of [x.near, x.mine]) s.mods.fill(1)
      x.war.defenders.forEach((id) => { x.w.civs.must(id).warWeariness = 1 })
      const army = x.w.armies.find((y) => y.civId === x.a.id)!
      Object.assign(army, { morale: 1, training: 1, equipment: 1 })
      season(x.w)
      return army.targetCell
    }
    expect(target(ore)).toBe(ore.mine.cell)
    expect(target(plain)).not.toBe(plain.mine.cell)
  })
  it('ends with the deposit and a share of the stored ore in the hands of the winner', () => {
    const { w, a, d, home, near, mine, war } = tinWar(true)
    war.score = 60
    near.occupierId = a.id
    const before = home.stock[TIN]!
    endWar(createContext(w), war, 'Terms were asked for')
    expect(mine.civId).toBe(a.id)
    expect(d.endedTick).toBe(-1)
    expect(home.stock[TIN]! - before).toBeCloseTo(50 * 0.48, 1)
    expect(war.outcome).toMatch(/pays 24 tin/)
  })
  it('gives the defenders no claim to ore when they win', () => {
    const { w, a, home, war } = tinWar(true)
    war.score = -60
    home.stock[TIN] = 40
    endWar(createContext(w), war, 'The attack had failed')
    expect(war.outcome).not.toContain('tin')
    expect(home.stock[TIN]).toBe(40)
    expect(home.civId).toBe(a.id)
  })
})

describe('raids', () => {
  it('move real food and herds, and name the hunger behind them', () => {
    const w = bareWorld({ seed: 'raid', size: 80 })
    const [s, x] = [...w.settlements] as [Settlement, Settlement]
    s.stock[FOOD] = 0; x.stock[FOOD] = 400; x.stock[LIVESTOCK] = 60
    const ctx = createContext(w)
    const famine = ctx.emit({ type: 'famine', importance: 1, title: 'Hunger', description: 'Hunger', cause: 'drought' })
    let id = 0
    for (let i = 0; i < 12 && s.stock[FOOD] === 0; i++) { w.tick++; id = raid(openTheatre(createContext(w)), s, x, 'Food ran out', [famine], 1) }
    const event = w.history.pending.find((e) => e.id === id)!
    expect(event.causes).toContain(famine)
    const taken = 400 - x.stock[FOOD]!
    expect(taken).toBeGreaterThan(0)
    expect(s.stock[FOOD]!).toBeCloseTo(taken, 2)
    expect(s.stock[LIVESTOCK]!).toBeCloseTo(60 - x.stock[LIVESTOCK]!, 2)
  })
  it('that keep coming between two states end in a declared raiding war with a truce at its end', () => {
    const w = bareWorld({ seed: 'feud', size: 120, techs: ['fire', 'stone_tools', 'hafting', 'bow'] })
    const [s, x] = [...w.settlements] as [Settlement, Settlement]
    const ctx = createContext(w)
    recount(w)
    const a = createCiv(ctx, [s], { cause: 'test' }), b = createCiv(ctx, [x], { cause: 'test' })
    for (let i = 0; i < 40 && w.wars.size === 0; i++) {
      w.tick++
      for (const o of [s, x]) o.stock[FOOD] = 400
      raid(openTheatre(createContext(w)), s, x, 'Food ran out', [], 0.6)
    }
    const war = w.wars.all()[0]!
    expect([war.kind, war.goal, war.attackers[0], war.defenders[0]]).toEqual(['raid', 'raid', b.id, a.id])
    const declared = w.history.pending.find((e) => e.id === war.eventId)!
    expect(declared.causes.length).toBeGreaterThanOrEqual(3)
    for (let i = 0; i < 16 && war.endTick < 0; i++) season(w)
    expect(war.endTick).toBeGreaterThan(0)
    expect(treatyBetween(w, a.id, b.id, 'peace')).toBeDefined()
  })
  it('are common in hungry years and rare in good ones', () => {
    const raidsWhen = (foodSecurity: number): number => {
      let n = 0
      for (let k = 0; k < 6; k++) {
        const w = bareWorld({ seed: `raids${k}`, size: 60, level: 5 })
        const [s, x] = [...w.settlements] as [Settlement, Settlement]
        // Close neighbours, one of them short of food.
        w.planet.settlementAt[x.cell] = 0
        x.cell = w.planet.grid.neighbors[s.cell * 6]!
        w.planet.settlementAt[x.cell] = x.id
        for (let i = 0; i < 60; i++) season(w, () => { s.foodSecurity = foodSecurity; x.foodSecurity = 1; x.stock[FOOD] = 300 })
        n += w.history.pending.filter((e) => e.type === 'raid').length
      }
      return n
    }
    expect(raidsWhen(0.2)).toBeGreaterThan(raidsWhen(1) + 3)
  })
})

describe('what a war was fought for', () => {
  /** A won war over two peoples of their own faith and creed, ended on the spot. */
  const decide = (goal: WarGoal, before: (s: Setup, ctx: SimContext) => void = () => {}): Setup => {
    const s = twoCivs({ goal, moved: 60 }), ctx = createContext(s.w)
    before(s, ctx)
    s.war.score = 60
    endWar(ctx, s.war, 'The loser asked for terms', 'attackers')
    return s
  }
  it('a victorious faith becomes the official faith of the loser, and its people begin to follow', () => {
    const { w, a, d, war, target } = decide('religion')
    expect(a.religionId).not.toBe(target.religionId)
    expect(d.religionId).toBe(a.religionId)
    expect(d.laws.some((l) => l.law === 'state_religion')).toBe(true)
    expect(war.outcome).toContain('as the faith of the state')
    const event = w.history.pending.find((e) => e.type === 'conversion' && e.title.includes('was made to adopt'))!
    expect(w.history.pending.find((e) => e.id === event.causes[0])!.type).toBe('peace')
    const followers = (): number => { const p = w.people; let n = 0; for (let r = 0; r < p.count; r++) if (!p.dead[r] && p.settlement[r] === target.id && p.religion[r] === a.religionId) n++; return n }
    const start = followers()
    for (let i = 0; i < 40; i++) { w.tick++; religionSystem.run!(createContext(w)) }
    // The terms hold although most people still pray as before.
    expect(d.religionId).toBe(a.religionId)
    expect(followers()).toBeGreaterThan(start + 3)
  })
  it('a victorious creed rules the loser even where both had the same form of government', () => {
    const idea = (w: World, axis: number): number => w.ideologies.create((id) => ({ id, name: `Creed ${id}`, foundedTick: 0, endedTick: -1, parentId: 0, axes: Float32Array.from({ length: 7 }, () => axis), founderId: 0, summary: 'A way to live.', adherents: 10 })).id
    const { w, a, d, war } = decide('ideology', (s) => { s.a.ideologyId = idea(s.w, 0.8); s.d.ideologyId = idea(s.w, -0.8); s.d.government.kind = s.a.government.kind })
    expect(d.ideologyId).toBe(a.ideologyId)
    expect(war.outcome).toContain('is to be ruled by')
    expect(w.history.pending.some((e) => e.type === 'ideology' && e.civs.includes(d.id))).toBe(true)
    // Its own government keeps to the terms, although none of its people hold that belief.
    const imposed = d.ideologyId
    for (let i = 0; i < 8; i++) { w.tick++; politicsSystem.run!(createContext(w)) }
    expect(d.ideologyId).toBe(imposed)
  })
  it('a won trade war ends the embargo and opens the markets', () => {
    const { w, a, d, war } = decide('trade', (s, ctx) => { signTreaty(ctx, 'embargo', [s.d.id, s.a.id], 8, [], 'a grudge') })
    expect(treatyBetween(w, a.id, d.id, 'embargo')).toBeUndefined()
    expect(treatyBetween(w, a.id, d.id, 'trade')).toBeDefined()
    expect(war.outcome).toContain('may cross and sell freely')
  })
})

describe('a blockade', () => {
  it('is held against whoever shut the roads by neutrals who lose their trade', () => {
    const w = bareWorld({ seed: 'roads', size: 160 }), ctx = createContext(w)
    const [x, y] = [...w.settlements] as [Settlement, Settlement]
    const z = foundSettlement(ctx, y, ctx.residents(y.id).slice(-50), w.planet.grid.neighbors[y.cell * 6]!, { mobile: false, cause: 'test' })
    recount(w)
    const [a, d, n] = [x, y, z].map((s) => createCiv(ctx, [s], { cause: 'test' })) as [Civ, Civ, Civ]
    const route = w.tradeRoutes.create((id) => ({ id, from: y.id, to: z.id, path: [], volume: 40, goods: [FOOD], openedTick: 0, closedTick: -1, bySea: false, blockedBy: 0 }))
    const war = declareWar(ctx, a.id, d.id, 'territory', 'interstate', 'test')!
    const army = w.armies.find((q) => q.civId === a.id)!
    // The besiegers stand around the partner of the neutral.
    Object.assign(army, { cell: y.cell, state: 'besieging', path: [] })
    y.besiegedBy = war.id
    const t = openTheatre(createContext(w))
    blockade(t, war)
    expect(route.blockedBy).toBe(a.id)
    const rel = relationOf(w, n.id, a.id)!
    expect(rel.opinion).toBeLessThan(0)
    expect(rel.memories!.some((m) => m.against === a.id && m.reason.includes('cut the trade'))).toBe(true)
    const f = pairFacts(survey(createContext(w)), w, n.id, a.id)
    expect(f.blocked[a.id < n.id ? 0 : 1]).toBe(1)
    const cold = rel.opinion
    route.blockedBy = 0
    blockade(t, war)
    expect(rel.opinion).toBe(cold)
  })
})

describe('defenders', () => {
  it('are the able, the trained and those who chose to guard their kin, not the eldest, and nobody who fled', () => {
    const w = bareWorld({ seed: 'guard', size: 160 }), p = w.people, rows = createContext(w).residents(1)
    const age = (list: number[]): number => list.reduce((n, r) => n + p.ageYears(r, w.tick), 0) / list.length
    const fit = rows.filter((r) => canFight(w, r, 58)), soldier = fit.at(-1)!, keeper = fit.at(-2)!, runner = fit[0]!
    p.occupation[soldier] = OCCUPATIONS.indexOf('soldier')
    p.goal[keeper] = GOALS.indexOf('protect_kin'); p.action[keeper] = ACTIONS.indexOf('train')
    for (const r of [soldier, keeper]) p.skills[r * N_SKILLS + SKILLS.indexOf('fighting')] = 160
    p.skills[runner * N_SKILLS + SKILLS.indexOf('fighting')] = 255
    p.action[runner] = ACTIONS.indexOf('flee')
    const up = defenders(w, rows, 12)
    expect(up).toHaveLength(12)
    expect(up).toEqual(expect.arrayContaining([soldier, keeper]))
    expect(up).not.toContain(runner)
    expect(age(up)).toBeLessThan(age([...fit].sort((x, y) => p.bornTick[x]! - p.bornTick[y]!).slice(0, 12)))
    const worth = (list: number[]): number => list.reduce((n, r) => n + fighterWorth(w, r), 0) / list.length
    expect(worth(up)).toBeGreaterThan(worth(fit))
  })
})
