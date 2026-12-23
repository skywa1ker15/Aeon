import { describe, expect, it, vi } from 'vitest'
import { N_PERSONALITY, PERSONALITY, TECH_INDEX, TECH_WORDS } from '../../src/sim/constants.ts'
import { bitSet } from '../../src/sim/core/bitset.ts'
import { cellAngle } from '../../src/sim/core/grid.ts'
import { createContext } from '../../src/sim/engine.ts'
import { considerMarriage } from '../../src/sim/systems/diplomacy-pacts.ts'
import { reckoning, survey } from '../../src/sim/systems/diplomacy-survey.ts'
import { considerWar, motives } from '../../src/sim/systems/diplomacy-war.ts'
import { adjustOpinion, breakTreaty, bringWord, contact, diplomacySystem, followWars, relationOf, signTreaty, strengthOf, threatOf, treatyBetween } from '../../src/sim/systems/diplomacy.ts'
import { noteDeposit } from '../../src/sim/systems/exploration/maps.ts'
import type { Civ, SimContext, War, World } from '../../src/sim/types.ts'
import { bareWorld } from '../helpers.ts'

/** Fighting is another module's business: here a war is only its record and its declaration. */
vi.mock('../../src/sim/systems/warfare.ts', () => ({
  warfareSystem: { name: 'warfare' },
  declareWar: (ctx: SimContext, a: number, d: number, goal: War['goal'], kind: War['kind'], cause: string, causes: number[] = [], prize: War['prize'] = []): War => ctx.w.wars.create((id) => ({
    id, name: `War ${id}`, goal, kind, attackers: [a], defenders: [d], startTick: ctx.tick, endTick: -1, score: 0, casualties: { attackers: 0, defenders: 0, civilians: 0 }, battles: [], outcome: '',
    causeEventId: causes[0] ?? 0, eventId: ctx.emit({ type: 'war_declared', importance: 3, title: `War ${id}`, description: '', cause, causes, civs: [a, d] }), guerrilla: 0, prize,
  })),
  endWar: (ctx: SimContext, war: War, outcome: string): void => { war.endTick = ctx.tick; war.outcome = outcome },
}))

const setLeader = (w: World, civ: Civ, traits: Partial<Record<(typeof PERSONALITY)[number], number>>): void => {
  const row = w.people.row(civ.leaderId)
  PERSONALITY.forEach((k, i) => { w.people.personality[row * N_PERSONALITY + i] = traits[k] ?? 128 })
}
const WARLIKE = { aggression: 250, ambition: 240, risk_tolerance: 240, empathy: 20, caution: 30, cooperation: 30 }
const GENTLE = { aggression: 20, ambition: 60, risk_tolerance: 60, empathy: 230, caution: 170, cooperation: 235, sociability: 230 }

/** Two civs of one town each. With `touching`, their land meets halfway. */
function twoCivs(o: { seed?: string; touching?: boolean } = {}): { w: World; a: Civ; b: Civ } {
  const w = bareWorld({ seed: o.seed })
  const civs = w.settlements.all().map((s) => {
    const row = Array.from({ length: w.people.count }, (_, r) => r).find((r) => w.people.settlement[r] === s.id && w.people.ageYears(r, w.tick) > 30)!
    const civ = w.civs.create((id) => ({
      id, name: s.name.slice(0, -1), demonym: s.name, kind: 'chiefdom', color: 0, foundedTick: 0, endedTick: -1, endCause: '', parentId: 0, overlordId: 0, capitalId: s.id, cultureId: s.cultureId, languageId: s.languageId,
      religionId: s.religionId, ideologyId: 0, government: { kind: 'chiefdom', sinceTick: 0, legitimacy: 0.6, corruption: 0.1, stability: 0.6, taxRate: 0, term: 0, nextContestTick: -1, succession: 'heir' },
      leaderId: w.people.id[row]!, leaders: [], laws: [], institutions: [], factions: [], treasury: 100, currency: null, population: s.population, area: 0, known: new Uint32Array(TECH_WORDS), mapId: s.mapId,
      militaryStrength: 0, soldiers: 0, warWeariness: 0, output: 0, growth: 0, crisis: 0, series: { tick: [], population: [], area: [], output: [], tech: [], stability: [] },
    }))
    s.civId = civ.id
    setLeader(w, civ, {})
    return civ
  })
  const [a, b] = civs as [Civ, Civ]
  if (o.touching) {
    const g = w.planet.grid, [x, y] = w.settlements.all().map((s) => s.cell) as [number, number]
    for (let c = 0; c < g.count; c++) {
      const dx = cellAngle(g, c, x), dy = cellAngle(g, c, y)
      if (Math.min(dx, dy) < 0.25 && w.planet.water[c] === 0) w.planet.owner[c] = dx < dy ? a.id : b.id
    }
  }
  return { w, a, b }
}
/** Runs only diplomacy, with its scheduled events. `each` sets the scene every season. */
function run(w: World, years: number, each: (ctx: SimContext) => void = () => {}): void {
  for (let i = 0; i < years * 4; i++) {
    w.tick++
    const ctx = createContext(w)
    each(ctx)
    for (let e = w.queue.popDue(w.tick); e; e = w.queue.popDue(w.tick)) diplomacySystem.handlers![e.kind]?.(ctx, e.payload)
    diplomacySystem.run!(ctx)
  }
}
const events = (w: World, type: string) => w.history.pending.filter((e) => e.type === type)

describe('relations', () => {
  it('begin once, are found in either order and disappear with the civ', () => {
    const { w, a, b } = twoCivs()
    const ctx = createContext(w)
    expect(relationOf(w, a.id, b.id)).toBeUndefined()
    const rel = contact(ctx, b.id, a.id, 'traders from Oru reached Teva')
    expect(contact(ctx, a.id, b.id, 'again')).toBe(rel)
    expect(relationOf(w, a.id, b.id)).toBe(rel)
    expect(relationOf(w, b.id, a.id)).toBe(rel)
    expect(events(w, 'contact')).toHaveLength(1)
    const bond = signTreaty(ctx, 'vassalage', [a.id, b.id], 0, ['Tribute each year'], 'Teva feared attack')
    expect(b.overlordId).toBe(a.id)
    a.endedTick = w.tick
    run(w, 1)
    expect(relationOf(w, a.id, b.id)).toBeUndefined()
    expect(bond.endedTick).toBeGreaterThan(0)
    expect(b.overlordId).toBe(0)
  })
  it('pass from a people to those who break away from it, without a second first contact', () => {
    const { w, a, b } = twoCivs()
    const ctx = createContext(w)
    contact(ctx, a.id, b.id, 'traders met').opinion = -40
    const c = w.civs.create((id) => ({ ...b, id, name: 'Ker', parentId: b.id }))
    expect(contact(ctx, a.id, c.id, 'hunters met').opinion).toBe(-20)
    expect(events(w, 'contact')).toHaveLength(1)
  })
  it('form where lands touch and not between strangers', () => {
    const near = twoCivs({ touching: true }), far = twoCivs()
    run(near.w, 1)
    run(far.w, 1)
    expect(events(near.w, 'contact')[0]!.cause).toContain('until they touched')
    expect(far.w.relations.size).toBe(0)
  })
  it('stay inside their ranges whatever happens', () => {
    const { w, a, b } = twoCivs({ touching: true })
    const ctx = createContext(w)
    for (let i = 0; i < 20; i++) adjustOpinion(ctx, a.id, b.id, -60, 80, `Insult ${i}`, i + 1)
    const rel = relationOf(w, a.id, b.id)!
    expect(rel.opinion).toBe(-100)
    expect(rel.tension).toBe(100)
    expect(rel.trust).toBe(0)
    expect(rel.memories!.length).toBeLessThanOrEqual(8)
    run(w, 60)
    expect(rel.opinion).toBeGreaterThan(-100)
  })
})

describe('ore', () => {
  it('is a reason for war only when it is on the map of those who want it', () => {
    const { w, a, b } = twoCivs({ touching: true }), ctx = createContext(w)
    bitSet(a.known, TECH_INDEX.copper_working)
    const d = w.planet.deposits.create((id) => ({ id, cell: w.settlements.must(b.capitalId).cell, kind: 'copper', initial: 900, remaining: 900, discovered: true }))
    const wants = (): boolean => {
      const sv = survey(ctx)
      return motives(ctx, sv, a, b, contact(ctx, a.id, b.id, 'traders met'), [...sv.pairs.values()][0]!).some((m) => m.text.includes('no copper of its own'))
    }
    w.maps.must(b.mapId).ores = [d.id]
    expect(wants()).toBe(false)
    w.maps.must(a.mapId).ores = [d.id]
    expect(wants()).toBe(true)
  })
})

describe('hunger', () => {
  it('raises tension with a neighbour and is named, with its event, when war follows', () => {
    const calm = twoCivs({ touching: true }), dry = twoCivs({ touching: true })
    let famine = 0
    for (const x of [calm, dry]) for (const c of [x.a, x.b]) setLeader(x.w, c, GENTLE)
    // Before such gentle leaders have settled the quarrel by treaty.
    run(calm.w, 4)
    run(dry.w, 4, (ctx) => {
      const s = dry.w.settlements.get(dry.a.capitalId)!
      s.foodSecurity = 0.4
      famine ||= ctx.emit({ type: 'famine', importance: 2, title: 'Hunger in Orun', description: '', cause: 'The harvest failed', settlements: [s.id] })
      ctx.signals.hardship.set(s.id, famine)
    })
    const rc = relationOf(calm.w, calm.a.id, calm.b.id)!, rd = relationOf(dry.w, dry.a.id, dry.b.id)!
    expect(rd.tension).toBeGreaterThan(rc.tension + 5)
    expect(rd.memories!.some((m) => m.kind === 'hunger' && m.eventId === famine)).toBe(true)

    const ctx = createContext(dry.w), sv = survey(ctx)
    const why = motives(ctx, sv, dry.a, dry.b, rd, [...sv.pairs.values()][0]!)
    expect(why[0]!.goal).toBe('resources')
    expect(why[0]!.text).toContain('Orun')
    expect(why[0]!.causes).toContain(famine)

    setLeader(dry.w, dry.a, WARLIKE)
    dry.b.warWeariness = 0.9
    run(dry.w, 60, (c) => {
      dry.w.settlements.get(dry.a.capitalId)!.foodSecurity = 0.4
      c.signals.hardship.set(dry.a.capitalId, famine)
      rd.tension = 90
      for (const t of dry.w.treaties) t.endedTick = Math.max(t.endedTick, 0)
    })
    const war = events(dry.w, 'war_declared')[0]!
    expect(war.cause).toMatch(/hunger in Orun/i)
    expect(war.causes).toContain(famine)
  })
})

describe('leaders', () => {
  it('fight when warlike and keep the peace when gentle', () => {
    const wars = (temper: typeof WARLIKE | typeof GENTLE): number => ['a', 'b', 'c'].reduce((n, seed) => {
      const { w, a, b } = twoCivs({ seed, touching: true })
      setLeader(w, a, temper); setLeader(w, b, temper)
      b.crisis = 0.6
      run(w, 80)
      return n + w.wars.size
    }, 0)
    expect(wars(GENTLE)).toBe(0)
    expect(wars(WARLIKE)).toBeGreaterThan(0)
  })
  it('agree on trade when each side has what the other lacks', () => {
    const { w, a, b } = twoCivs({ touching: true })
    setLeader(w, a, GENTLE); setLeader(w, b, GENTLE)
    const [s, t] = w.settlements.all() as [(ReturnType<typeof w.settlements.must>), (ReturnType<typeof w.settlements.must>)]
    for (const [mine, theirs, good] of [[s, t, 6], [s, t, 7], [t, s, 17], [t, s, 16]] as const) { mine.stock[good] = 100; mine.price[good] = 0.5; theirs.price[good] = 3 }
    run(w, 40)
    const accord = w.treaties.find((x) => x.kind === 'trade')!
    expect(accord.name).toMatch(/^Trade Accord of (Orun|Tevan)$/)
    expect(accord.terms.join()).toMatch(/salt|copper|cloth|pottery/)
    const e = w.history.pending.find((x) => x.id === accord.eventId)!
    expect(e.people.sort()).toEqual([a.leaderId, b.leaderId].sort())
    expect(e.cause).toMatch(/cost less/)
  })
  it('tie ruling families through a real couple', () => {
    const { w, a, b } = twoCivs()
    const p = w.people, ctx = createContext(w)
    const rel = contact(ctx, a.id, b.id, 'traders met')
    rel.opinion = 40; rel.trust = 50
    // One unmarried child of each leader, of opposite sex and full age.
    const child = (civ: Civ, sex: 0 | 1): number => {
      const r = ctx.residents(civ.capitalId).find((x) => p.sex[x] === sex && p.id[x] !== civ.leaderId)!
      const mate = p.row(p.spouse[r]!)
      if (mate >= 0) p.spouse[mate] = 0
      p.spouse[r] = 0; p.bornTick[r] = w.tick - 80; p.mother[r] = p.father[r] = civ.leaderId
      return r
    }
    const x = child(a, 0), y = child(b, 1)
    for (const id of [a.leaderId, b.leaderId]) if (!p.spouse[p.row(id)]) p.spouse[p.row(id)] = 999999
    const before = rel.opinion
    expect(considerMarriage(ctx, survey(ctx), a)).toBe(true)
    expect(p.spouse[x]).toBe(p.id[y])
    expect(p.settlement[x]).toBe(p.settlement[y])
    expect(rel.opinion).toBeGreaterThan(before)
    expect(considerMarriage(ctx, survey(ctx), a)).toBe(false)
  })
})

describe('treaties', () => {
  it('lapse at the end of their term unless both sides still want them', () => {
    const { w, a, b } = twoCivs()
    a.leaderId = b.leaderId = 0
    const ctx = createContext(w)
    const wanted = signTreaty(ctx, 'border', [a.id, b.id], 5, ['The border stays'], 'Quarrels over land')
    const unwanted = signTreaty(ctx, 'embargo', [a.id, b.id], 5, ['No goods may pass'], 'An insult')
    const rel = relationOf(w, a.id, b.id)!
    rel.trust = 60
    expect(treatyBetween(w, b.id, a.id, 'embargo')).toBe(unwanted)
    run(w, 6)
    expect(treatyBetween(w, a.id, b.id, 'embargo')).toBeUndefined()
    // The day it lapses is a line on the event of its signing.
    expect(events(w, 'embargo').find((e) => e.id === unwanted.eventId)!.consequences.some((x) => x.includes('ran out'))).toBe(true)
    expect(wanted.endedTick).toBe(-1)
    expect(wanted.expiresTick).toBeGreaterThan(w.tick)
  })
  it('cost the breaker the trust of the partner and of everyone who hears of it', () => {
    const { w, a, b } = twoCivs()
    const c = w.civs.create((id) => ({ ...a, id, name: 'Ker', overlordId: 0 }))
    const ctx = createContext(w)
    const seen = contact(ctx, a.id, c.id, 'traders met'), other = contact(ctx, b.id, c.id, 'traders met')
    seen.trust = other.trust = 50
    const pact = signTreaty(ctx, 'non_aggression', [a.id, b.id], 20, ['No attacks'], 'Both feared a war')
    const rel = relationOf(w, a.id, b.id)!
    rel.trust = 60
    const id = breakTreaty(ctx, pact, a.id, 'Oru wanted the land')
    expect(rel.trust).toBeLessThan(30)
    expect(seen.trust).toBeLessThan(50)
    expect(other.trust).toBe(50)
    expect(rel.memories!.find((m) => m.kind === 'breach')).toMatchObject({ against: a.id, eventId: id })
  })
  it('are broken by war, which is remembered after it ends', () => {
    const { w, a, b } = twoCivs()
    const ctx = createContext(w)
    const pact = signTreaty(ctx, 'non_aggression', [a.id, b.id], 20, ['No attacks'], 'Both feared a war')
    const rel = relationOf(w, a.id, b.id)!
    const eventId = ctx.emit({ type: 'war_declared', importance: 3, title: 'War', description: '', cause: 'Land' })
    const war = w.wars.create((id) => ({ id, name: 'Oru War', goal: 'territory', kind: 'interstate', attackers: [a.id], defenders: [b.id], startTick: w.tick, endTick: -1, score: 0, casualties: { attackers: 0, defenders: 0, civilians: 0 }, battles: [], outcome: '', causeEventId: 0, eventId, guerrilla: 0 }))
    followWars(ctx)
    expect(rel.atWar).toBe(war.id)
    expect(pact.endedTick).toBe(w.tick)
    war.casualties.defenders = 9
    war.endTick = w.tick
    followWars(ctx)
    expect(rel.atWar).toBe(0)
    expect(rel.memories!.find((m) => m.kind === 'war')).toMatchObject({ against: a.id, eventId, reason: 'the Oru War left 9 dead' })
  })
})

describe('strength and threat', () => {
  it('fall with hunger and weariness, and danger grows with tension', () => {
    const { w, a, b } = twoCivs({ touching: true })
    bitSet(a.known, TECH_INDEX.writing)
    const ctx = createContext(w)
    const fresh = strengthOf(ctx, a)
    expect(fresh).toBeGreaterThan(0)
    expect(threatOf(ctx, a, b)).toBe(0)
    a.warWeariness = 0.8
    w.settlements.get(a.capitalId)!.foodSecurity = 0.3
    expect(strengthOf(ctx, a)).toBeLessThan(fresh * 0.6)
    const rel = contact(ctx, a.id, b.id, 'hunters met')
    const quiet = threatOf(ctx, a, b)
    rel.tension = 90
    expect(threatOf(ctx, a, b)).toBeGreaterThan(quiet)
    expect(threatOf(ctx, a)).toBe(threatOf(ctx, a, b))
  })
})

describe('what leaders know of each other', () => {
  it('is a guess that traders narrow and a spy nearly settles, until the report is old', () => {
    const { w, a, b } = twoCivs()
    const rel = contact(createContext(w), a.id, b.id, 'traders met')
    /** Mean error of a's judgement of b over many years. */
    const error = (): number => {
      const from = w.tick
      let sum = 0
      for (let i = 0; i < 400; i++) { w.tick++; if (rel.intel) rel.intel[0]!.tick += 1; sum += Math.abs(Math.log(reckoning(createContext(w), rel, a.id))) }
      w.tick = from
      return sum / 400
    }
    const blind = error()
    rel.trade = 80
    const trading = error()
    rel.trade = 0
    bringWord(rel, a.id, w.tick, 0)
    const told = error()
    expect(blind).toBeGreaterThan(0.2)
    expect(trading).toBeLessThan(blind * 0.8)
    expect(told).toBeLessThan(blind * 0.3)
    rel.intel![0]!.tick = w.tick - 60
    expect(error()).toBeCloseTo(blind, 5)
  })
  it('decides wars: some are begun because the other side was thought weak, others on a spy\'s report', () => {
    const { w, a, b } = twoCivs({ touching: true })
    setLeader(w, a, WARLIKE); setLeader(w, b, GENTLE)
    const rel = contact(createContext(w), a.id, b.id, 'hunters met')
    const report = createContext(w).emit({ type: 'espionage', importance: 1, title: 'A count', description: '', cause: 'Distrust' })
    let misjudged = 0, informed = 0
    for (let i = 0; i < 400; i++) {
      w.tick++
      Object.assign(rel, { tension: 95, intel: i < 200 ? undefined : [{ by: a.id, tick: w.tick, eventId: report }] })
      const ctx = createContext(w), guess = reckoning(ctx, rel, a.id), war = considerWar(ctx, survey(ctx), a)
      if (!war) continue
      const cause = w.history.pending.find((e) => e.id === war.eventId)!
      expect(cause.cause.includes('weaker than it was')).toBe(guess < 0.8)
      if (guess < 0.8) misjudged++
      if (i >= 200) { expect(cause.causes).toContain(report); expect(cause.cause).toContain('a spy had reported'); informed++ }
      war.endTick = -1000
      w.wars.remove(war.id)
      rel.atWar = 0; rel.memories = []
    }
    expect(misjudged).toBeGreaterThan(0)
    expect(informed).toBeGreaterThan(0)
  })
  it('a people without tin goes to war for tin, by name', () => {
    const { w, a, b } = twoCivs({ touching: true })
    setLeader(w, a, WARLIKE); setLeader(w, b, GENTLE)
    b.warWeariness = 0.9
    bitSet(a.known, TECH_INDEX.bronze)
    const seat = w.settlements.must(b.capitalId)
    noteDeposit(w, a.mapId, w.planet.deposits.create((id) => ({ id, cell: seat.cell, kind: 'tin', initial: 900, remaining: 900, discovered: true })))
    const rel = contact(createContext(w), a.id, b.id, 'hunters met')
    let war: War | null = null
    for (let i = 0; i < 200 && !war; i++) {
      w.tick++
      Object.assign(rel, { tension: 95, memories: [] })
      const ctx = createContext(w), sv = survey(ctx)
      const why = motives(ctx, sv, a, b, rel, [...sv.pairs.values()][0]!)
      expect(why.find((m) => m.goal === 'resources')!.prize).toEqual(['tin'])
      war = considerWar(ctx, sv, a)
    }
    expect(war!.prize).toEqual(war!.goal === 'resources' ? ['tin'] : [])
  })
})

describe('isolation', () => {
  it('sets in a generation after the last tie broke, names the reason, wears old feelings down and ends with new contact', () => {
    const { w, a, b } = twoCivs({ touching: true })
    run(w, 1)
    expect(a.touch).toMatchObject({ how: 'border', civId: b.id })
    const held = w.planet.owner.slice()
    // Their lands draw apart, and nobody travels.
    for (let c = 0; c < held.length; c++) if (w.settlements.must(b.capitalId).cell !== c && held[c] === b.id) w.planet.owner[c] = 0
    const rel = relationOf(w, a.id, b.id)!
    run(w, 18, () => { rel.atWar = 0; rel.memories = [] })
    expect(a.isolated).toBeUndefined()
    rel.trust = 90
    run(w, 6)
    expect(a.isolated!.cause).toMatch(/its land no longer touched that of/)
    const lost = events(w, 'contact').find((e) => e.id === a.isolated!.eventId)!
    expect([lost.title.includes('cut off'), lost.civs[0]]).toEqual([true, a.id])
    const trust = rel.trust
    run(w, 15)
    expect(rel.trust).toBeLessThan(trust)
    expect(events(w, 'contact').filter((e) => e.title.includes('cut off') && e.civs[0] === a.id)).toHaveLength(1)
    w.planet.owner.set(held)
    run(w, 1)
    expect(a.isolated).toBeUndefined()
    const found = events(w, 'contact').find((e) => e.title.includes('in touch') && e.civs[0] === a.id)!
    expect(found.causes).toEqual([lost.id])
  })
  it('comes to a people whose last neighbour has fallen, but not to one that never met another', () => {
    const { w, a, b } = twoCivs({ touching: true }), alone = twoCivs()
    run(w, 1)
    run(alone.w, 30)
    expect(alone.a.isolated).toBeUndefined()
    b.endedTick = w.tick
    const fall = createContext(w).emit({ type: 'civ_collapsed', importance: 3, title: 'The end', description: '', cause: 'Famine', civs: [b.id] })
    run(w, 22)
    expect(a.isolated!.cause).toContain('had come to an end')
    expect(events(w, 'contact').at(-1)!.causes).toEqual([fall])
  })
})

it('gives the same history for the same world', () => {
  const history = (): string => { const { w } = twoCivs({ touching: true }); run(w, 60); return JSON.stringify([w.history.pending, w.relations.all(), w.treaties.all()]) }
  expect(history()).toBe(history())
})
