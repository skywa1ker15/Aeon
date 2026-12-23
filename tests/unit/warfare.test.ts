import { describe, expect, it } from 'vitest'
import { BUILDINGS, DEATH_CAUSES, FLAG, GOODS } from '../../src/sim/constants.ts'
import { createContext, recount } from '../../src/sim/engine.ts'
import { createCiv, endCiv } from '../../src/sim/systems/civilization.ts'
import { relationOf, signTreaty, treatyBetween } from '../../src/sim/systems/diplomacy.ts'
import { foundSettlement } from '../../src/sim/systems/settlements.ts'
import { declareWar, endWar, warfareSystem } from '../../src/sim/systems/warfare.ts'
import { raid } from '../../src/sim/systems/warfare/raids.ts'
import { openTheatre } from '../../src/sim/systems/warfare/common.ts'
import type { Civ, HistoricalEvent, Settlement, SimContext, War, World } from '../../src/sim/types.ts'
import type { WarGoal } from '../../src/sim/constants.ts'
import { bareWorld } from '../helpers.ts'

const FOOD = GOODS.indexOf('food'), WEAPONS = GOODS.indexOf('weapons'), LIVESTOCK = GOODS.indexOf('livestock'), WALL = BUILDINGS.indexOf('wall')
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
