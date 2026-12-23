import { describe, expect, it } from 'vitest'
import { BUILDINGS, CULTURE_AXES, FLAG, GOODS, N_PERSONALITY, OCCUPATIONS, PERSONALITY, TECH_INDEX } from '../../src/sim/constants.ts'
import type { GovernmentKind, Tech } from '../../src/sim/constants.ts'
import { bitSet } from '../../src/sim/core/bitset.ts'
import { createContext } from '../../src/sim/engine.ts'
import { createIdeology, ideologicalAffinity, ideologySystem } from '../../src/sim/systems/ideology.ts'
import { changeGovernment, defaultGovernment, hasLaw, holdElection, installLeader, politicsSystem, warAppetite } from '../../src/sim/systems/politics.ts'
import { rallyClaimant } from '../../src/sim/systems/politics/factions.ts'
import { passLaw } from '../../src/sim/systems/politics/laws.ts'
import { characterOf } from '../../src/sim/systems/politics/leaders.ts'
import { surveyPolity } from '../../src/sim/systems/politics/polity.ts'
import { reserveOf, spendTreasury } from '../../src/sim/systems/politics/rule.ts'
import { relieveHunger, spendSurplus } from '../../src/sim/systems/politics/works.ts'
import { auditStocks } from '../../src/sim/systems/economy.ts'
import type { Civ, SimContext, World } from '../../src/sim/types.ts'
import { bareWorld } from '../helpers.ts'

/** A civ over both test settlements, built by hand so that only politics is under test. */
function realm(w: World, kind: GovernmentKind = 'chiefdom', techs: Tech[] = []): Civ {
  const list = [...w.settlements]
  const known = Uint32Array.from(list[0]!.known)
  for (const t of techs) { bitSet(known, TECH_INDEX[t]); for (const s of list) bitSet(s.known, TECH_INDEX[t]) }
  const s = list[0]!
  const ctx = createContext(w)
  const civ = w.civs.create((id) => ({
    id, name: 'Oruland', demonym: 'Oru', kind: 'chiefdom', color: 0x884422, foundedTick: w.tick, endedTick: -1, endCause: '', parentId: 0, overlordId: 0, capitalId: s.id, cultureId: s.cultureId, languageId: s.languageId,
    religionId: s.religionId, ideologyId: 0, government: defaultGovernment(ctx, { cultureId: s.cultureId, population: 100 }), leaderId: 0, leaders: [], laws: [], institutions: [], factions: [], treasury: 0, currency: null,
    population: list.reduce((n, x) => n + x.population, 0), area: 10, known, mapId: s.mapId, militaryStrength: 0, soldiers: 0, warWeariness: 0, output: 0, growth: 0, crisis: 0, series: { tick: [], population: [], area: [], output: [], tech: [], stability: [] },
  }))
  for (const x of list) x.civId = civ.id
  if (civ.government.kind !== kind) changeGovernment(ctx, civ, kind, 'test setup')
  installLeader(ctx, civ, 0, '')
  return civ
}
/** Runs only the systems under test, with scheduled events, as the engine would. */
function run(w: World, ticks: number, before?: (ctx: SimContext) => void): void {
  for (let i = 0; i < ticks; i++) {
    w.tick++
    const ctx = createContext(w)
    for (let e = w.queue.popDue(w.tick); e; e = w.queue.popDue(w.tick)) politicsSystem.handlers![e.kind]?.(ctx, e.payload)
    before?.(ctx)
    politicsSystem.run!(ctx)
    ideologySystem.run!(ctx)
    w.people.sweep()
  }
}
const setCulture = (w: World, values: Partial<Record<(typeof CULTURE_AXES)[number], number>>): void => {
  for (const c of w.cultures) for (const [a, v] of Object.entries(values)) c.axes[CULTURE_AXES.indexOf(a as (typeof CULTURE_AXES)[number])] = v
}
const events = (w: World, type: string) => w.history.pending.filter((e) => e.type === type)

describe('governments', () => {
  it('start from culture and size', () => {
    const w = bareWorld()
    const ctx = createContext(w)
    const cultureId = w.settlements.must(1).cultureId
    setCulture(w, { hierarchy: 0.1, kinship: 0.8 })
    expect(defaultGovernment(ctx, { cultureId, population: 70 }).kind).toBe('tribal_council')
    setCulture(w, { hierarchy: 0.95, kinship: 0.5 })
    expect(defaultGovernment(ctx, { cultureId, population: 200 }).kind).toBe('chiefdom')
    expect(defaultGovernment(ctx, { cultureId, population: 3000 }).kind).toBe('monarchy')
  })

  it('record a change of form with its cause and new succession rule', () => {
    const w = bareWorld()
    const civ = realm(w, 'monarchy')
    const id = changeGovernment(createContext(w), civ, 'republic', 'Families refused another king')
    const e = w.history.pending.find((x) => x.id === id)!
    expect(e.type).toBe('government_change')
    expect(e.cause).toBe('Families refused another king')
    expect(civ.government.succession).toBe('election')
    expect(civ.government.nextContestTick).toBeGreaterThan(w.tick)
  })
})

describe('succession', () => {
  it('passes a crown to the eldest adult child and links the death', () => {
    const w = bareWorld({ size: 80 })
    const p = w.people
    const civ = realm(w, 'monarchy')
    const ctx = createContext(w)
    // Pick a parent and give them two grown children.
    const adults = ctx.residents(1).filter((r) => p.ageYears(r, w.tick) > 40)
    const parent = adults[0]!, [younger, elder] = ctx.residents(1).filter((r) => p.ageYears(r, w.tick) >= 17 && p.ageYears(r, w.tick) < 25).sort((a, b) => p.bornTick[b]! - p.bornTick[a]!) as [number, number]
    installLeader(ctx, civ, p.id[parent]!, 'test')
    p.mother[younger] = p.id[parent]!; p.mother[elder] = p.id[parent]!
    p.bornTick[elder] = p.bornTick[younger]! - 12
    for (let r = 0; r < p.count; r++) if (r !== younger && r !== elder && (p.mother[r] === p.id[parent] || p.father[r] === p.id[parent])) { p.mother[r] = 0; p.father[r] = 0 }
    const heir = p.id[elder]!, parentId = p.id[parent]!
    run(w, 1, (c) => c.kill(w.people.row(parentId), 'illness'))
    expect(civ.leaderId).toBe(heir)
    const change = events(w, 'leader_change').at(-1)!
    const death = w.history.pending.find((e) => e.type === 'death' && e.people[0] === parentId)!
    expect(change.causes).toContain(death.id)
    expect(civ.leaders.at(-2)!.end).toContain('illness')
    expect(p.flags[p.row(heir)]! & FLAG.leader).toBeTruthy()
  })

  it('counts one real vote per entitled adult and holds the next contest on time', () => {
    const w = bareWorld({ size: 90 })
    const civ = realm(w, 'democracy', ['philosophy', 'writing'])
    const adults = [...w.settlements].flatMap((s) => createContext(w).residents(s.id)).filter((r) => w.people.ageYears(r, w.tick) >= 16)
    const ballot = holdElection(createContext(w), civ)!
    expect(ballot.turnout).toBe(adults.length)
    expect(ballot.votes).toBeGreaterThanOrEqual(ballot.runnerUpVotes)
    expect(w.people.isAlive(w.people.id[ballot.winner]!)).toBe(true)
    const due = civ.government.nextContestTick
    run(w, due - w.tick + 1)
    if (civ.government.kind === 'democracy') expect(civ.government.nextContestTick).toBe(due + civ.government.term)
  })
})

describe('disputed rule', () => {
  it('ends in a real civil war when the rejected claimant holds another town', () => {
    const w = bareWorld({ seed: 'claim', size: 120 })
    const p = w.people
    const civ = realm(w, 'monarchy')
    const ctx = createContext(w)
    const ruler = ctx.residents(1).find((r) => p.ageYears(r, w.tick) > 30)!, claimant = ctx.residents(2).find((r) => p.ageYears(r, w.tick) > 30)!
    installLeader(ctx, civ, p.id[ruler]!, 'test')
    civ.leaders.at(-1)!.fromTick -= 60
    rallyClaimant(ctx, civ, claimant)
    const claimantId = p.id[claimant]!
    for (let r = 0; r < p.count; r++) if (p.settlement[r] === 2) p.relate(r, claimantId, 'ally', 90)
    for (let i = 0; i < 240 && w.civs.size < 2; i++) run(w, 1, () => {
      civ.government.legitimacy = 0.1
      civ.government.stability = 0.6
      for (const s of w.settlements) s.unrest = 0.8
    })
    const war = [...w.wars].find((x) => x.kind === 'civil')
    const rising = events(w, 'rebellion').find((e) => e.title.startsWith('Civil war'))
    expect(rising).toBeDefined()
    expect(war).toBeDefined()
    expect(war!.defenders).toContain(civ.id)
    const rebels = w.civs.must(war!.attackers[0]!)
    expect(rebels.parentId).toBe(civ.id)
    expect(rebels.government.kind).toBe(civ.government.kind)
    expect(rebels.leaders[0]!.personId).toBe(claimantId)
    expect(events(w, 'civ_split')[0]!.causes).toContain(rising!.id)
  })
})

describe('risings', () => {
  it('become a rebellion war when a hungry, overtaxed province has had enough', () => {
    const w = bareWorld({ seed: 'rising', size: 120 })
    const civ = realm(w, 'monarchy')
    const famine = createContext(w).emit({ type: 'famine', importance: 2, title: 'Famine in Tevan', description: 'Stores ran out.', cause: 'No rain fell' })
    const province = w.settlements.get(2)!
    for (let i = 0; i < 400 && w.wars.size === 0; i++) run(w, 1, (ctx) => {
      civ.government.legitimacy = 0.6
      civ.government.stability = 0.6
      Object.assign(province, { unrest: 0.8, foodSecurity: 0.5 })
      ctx.signals.hardship.set(province.id, famine)
    })
    const war = w.wars.all()[0]!
    expect([war.kind, war.goal]).toEqual(['rebellion', 'resources'])
    expect(war.defenders).toContain(civ.id)
    expect(province.civId).toBe(war.attackers[0])
    const rose = events(w, 'rebellion').at(-1)!
    expect(rose.causes).toContain(famine)
    expect(rose.cause).toContain('50%')
    expect(events(w, 'war_declared')[0]!.causes).toContain(rose.id)
  })
  it('become a revolution war when the movement is led from outside the capital', () => {
    const w = bareWorld({ seed: 'provinces', size: 120 }), p = w.people
    const civ = realm(w, 'monarchy')
    const ctx = createContext(w)
    installLeader(ctx, civ, p.id[ctx.residents(1).find((r) => p.ageYears(r, w.tick) > 30)!]!, 'test')
    const head = ctx.residents(2).find((r) => p.ageYears(r, w.tick) > 30)!
    civ.factions.push({ id: w.tick, name: 'The League', ideologyId: 0, leaderId: p.id[head]!, support: 0.4, aim: 'share out land and wealth', radical: 0.8 })
    for (let r = 0; r < p.count; r++) if (p.settlement[r] === 2) p.relate(r, p.id[head]!, 'ally', 90)
    for (let i = 0; i < 400 && w.wars.size === 0; i++) run(w, 1, () => {
      civ.government.legitimacy = 0.1
      civ.government.stability = 0.6
      for (const f of civ.factions) f.radical = Math.max(f.radical, 0.8)
      for (const s of w.settlements) s.unrest = 0.4
    })
    const war = w.wars.all()[0]!
    expect([war.kind, war.goal]).toEqual(['revolution', 'revolution'])
    expect(w.civs.must(war.attackers[0]!).parentId).toBe(civ.id)
  })
})

describe('rule', () => {
  it('loses legitimacy to hunger and unrest, and a radical movement then overthrows it with a linked cause', () => {
    const calm = bareWorld({ seed: 'rule', size: 120 }), harsh = bareWorld({ seed: 'rule', size: 120 })
    const a = realm(calm, 'monarchy'), b = realm(harsh, 'monarchy')
    const famine = createContext(harsh).emit({ type: 'famine', importance: 3, title: 'Famine in Orun', description: 'Stores ran out.', cause: 'No rain fell' })
    run(calm, 40)
    const start = b.government.legitimacy
    let lowest = 1
    run(harsh, 400, (ctx) => {
      lowest = Math.min(lowest, b.government.legitimacy)
      for (const s of harsh.settlements) { s.foodSecurity = 0.45; s.unrest = 0.85; s.inequality = 0.6; ctx.signals.hardship.set(s.id, famine) }
      for (let r = 0; r < harsh.people.count; r++) harsh.people.stress[r] = Math.max(harsh.people.stress[r]!, 0.6)
    })
    expect(a.government.legitimacy).toBeGreaterThan(0.4)
    expect(lowest).toBeLessThan(start - 0.2)
    const fall = [...events(harsh, 'revolution'), ...events(harsh, 'coup'), ...events(harsh, 'rebellion'), ...events(harsh, 'government_change')].filter((e) => e.tick > 400)
    expect(fall.length).toBeGreaterThan(0)
    expect(fall.some((e) => e.causes.includes(famine) && /45%/.test(e.cause))).toBe(true)
    expect(b.leaders.length).toBeGreaterThan(a.leaders.length)
  })

  it('moves treasury money into real purses without creating any', () => {
    const w = bareWorld()
    const civ = realm(w)
    const ctx = createContext(w)
    civ.treasury = 100
    civ.laws.push({ law: 'welfare', sinceTick: 0 })
    const rows = Array.from({ length: w.people.count }, (_, r) => r)
    rows.slice(40, 46).forEach((r) => { w.people.occupation[r] = 11 })
    const total = (): number => civ.treasury + rows.reduce((n, r) => n + w.people.wealth[r]!, 0)
    const before = total()
    expect(spendTreasury(ctx, surveyPolity(ctx, civ)!, characterOf(w, civ.leaderId))).toBe(1)
    expect(civ.treasury).toBeLessThan(100)
    expect(total()).toBeCloseTo(before, 2)
  })

  it('puts idle money to work without creating any, and hastens the building it pays for', () => {
    const w = bareWorld({ size: 120 }), civ = realm(w), ctx = createContext(w), p = w.people
    const s = w.settlements.get(civ.capitalId)!
    s.works = { building: BUILDINGS.indexOf('temple'), labor: 1 }
    ctx.residents(s.id).filter((r) => p.ageYears(r, w.tick) > 18).slice(0, 12).forEach((r) => { p.occupation[r] = OCCUPATIONS.indexOf('laborer') })
    civ.treasury = 2000
    const total = (): number => civ.treasury + w.settlements.all().reduce((n, x) => n + x.treasury, 0) + Array.from({ length: p.count }, (_, r) => p.wealth[r]!).reduce((a, b) => a + b, 0)
    const before = total(), polity = surveyPolity(ctx, civ)!
    const spent = spendSurplus(ctx, polity, characterOf(w, civ.leaderId))
    expect(spent).toBeCloseTo(0.3 * (2000 - reserveOf(polity)), 5)
    expect(total()).toBeCloseTo(before, 1)
    expect(s.works.labor).toBeGreaterThan(5)
  })
  it('buys food where there is plenty and sends it to the hungry place, out of the treasury', () => {
    const w = bareWorld({ size: 60, level: 6 }), civ = realm(w), FOOD = GOODS.indexOf('food')
    const full = w.settlements.get(1)!, empty = w.settlements.get(2)!
    w.planet.settlementAt[empty.cell] = 0
    empty.cell = w.planet.grid.neighbors[full.cell * 6]!
    w.planet.settlementAt[empty.cell] = empty.id
    Object.assign(empty, { foodSecurity: 0.3, hungerSeasons: 2 })
    full.stock[FOOD] = 600; empty.stock[FOOD] = 0
    civ.treasury = 500
    const money = civ.treasury + full.treasury
    relieveHunger(createContext(w))
    expect(empty.stock[FOOD]!).toBeGreaterThan(20)
    expect(full.stock[FOOD]!).toBeLessThan(600 - empty.stock[FOOD]! + 1e-3)
    expect(civ.treasury + full.treasury).toBeCloseTo(money, 5)
    expect(auditStocks(w)).toEqual([])
  })
  it('shares out land wealth without changing the total', () => {
    const w = bareWorld()
    const civ = realm(w)
    const ctx = createContext(w)
    w.people.wealth[30] = 400
    const sum = (): number => w.people.wealth.subarray(0, w.people.count).reduce((n, x) => n + x, 0)
    const before = sum()
    const id = passLaw(ctx, surveyPolity(ctx, civ)!, 'land_reform', 'One family owned everything')
    expect(hasLaw(civ, 'land_reform')).toBe(true)
    expect(w.people.wealth[30]).toBeLessThan(300)
    expect(sum()).toBeCloseTo(before, 1)
    expect(w.history.pending.find((e) => e.id === id)!.consequences[0]).toMatch(/Moved \d+ units/)
  })

  it('is more warlike under an aggressive leader of a martial people', () => {
    const w = bareWorld()
    const civ = realm(w)
    const at = w.people.row(civ.leaderId) * N_PERSONALITY
    const set = (aggression: number, caution: number, martial: number): number => {
      w.people.personality[at + PERSONALITY.indexOf('aggression')] = aggression
      w.people.personality[at + PERSONALITY.indexOf('caution')] = caution
      setCulture(w, { martial })
      return warAppetite(createContext(w), civ)
    }
    const fierce = set(250, 20, 0.95), mild = set(10, 240, 0.05)
    expect(fierce).toBeGreaterThan(mild + 0.3)
    for (const x of [fierce, mild]) { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(1) }
  })
})

describe('ideologies', () => {
  it('have symmetric affinity and distinct names', () => {
    const w = bareWorld()
    const rng = createContext(w).rng('x')
    const make = (axes: number[]) => createIdeology(w, rng, { languageId: 1, axes, summary: 's' })
    const a = make([1, -0.8, 0.5, 0.6, 0.2, 0.1, 0]), b = make([-1, 0.8, -0.5, -0.6, 0.1, 0, 0]), c = make([0.9, -0.7, 0.5, 0.6, 0.2, 0.1, 0])
    expect(new Set([a.name, b.name, c.name]).size).toBe(3)
    expect(ideologicalAffinity(w, a.id, b.id)).toBe(ideologicalAffinity(w, b.id, a.id))
    expect(ideologicalAffinity(w, a.id, c.id)).toBeGreaterThan(0.8)
    expect(ideologicalAffinity(w, a.id, b.id)).toBeLessThan(0)
    expect(ideologicalAffinity(w, a.id, 0)).toBe(0)
  })

  it('take names long enough to say, and never one that turns into a bad word', () => {
    const w = bareWorld()
    const name = (words: Record<string, string>): string => { w.languages.must(1).lexicon = words; return createIdeology(w, createContext(w).rng('x'), { languageId: 1, axes: [1, -0.8, 0.5, 0, 0, 0, 0], summary: 's' }).name }
    expect(name({ order: 'torake', noble: 'kano', ancestor: 'nerota' })).toBe('Torakism')
    expect(name({ order: 'nia', noble: 'kareno', ancestor: 'nerota' })).toBe('Karenism')
    expect(name({ order: 'nazu', noble: 'ano', ancestor: 'nerota' })).toBe('Nerotism')
    expect(name({ order: 'nia', noble: 'eo', ancestor: 'uta', peace: 'ra', reason: 'ti', common: 'ke', work: 'no', faith: 'ti', trade: 'ke', forest: 'no', conquest: 'ra' }).length).toBeGreaterThan(6)
  })

  it('are forgotten at the place where their last followers lived', () => {
    const w = bareWorld()
    const i = createIdeology(w, createContext(w).rng('x'), { languageId: 1, axes: [1, 0, 0, 0, 0, 0, 0], summary: 's' })
    const p = w.people, rows = Array.from({ length: p.count }, (_, r) => r).filter((r) => p.settlement[r] === 2).slice(0, 3)
    const census = (): void => { while (w.tick % 4 !== 3) w.tick++; const ctx = createContext(w); ideologySystem.run!(ctx); w.tick++ }
    for (const r of rows) p.ideology[r] = i.id
    census()
    p.ideology.fill(0)
    census()
    const end = events(w, 'ideology').find((e) => e.title === `${i.name} was forgotten`)!
    expect(end.settlements).toEqual([2])
    expect(end.cell).toBe(w.settlements.must(2).cell)
  })

  it('emerge from philosophy and upheaval, spread to real people and give factions their creed', () => {
    const w = bareWorld({ seed: 'ideas', size: 150 })
    const civ = realm(w, 'autocracy', ['writing', 'law_codes', 'philosophy', 'printing'])
    w.config.rates.culturalDrift = 4
    run(w, 600, () => { for (const s of w.settlements) { s.inequality = 0.55; s.unrest = 0.4 } })
    const founded = events(w, 'ideology').filter((e) => e.title.includes('taught'))
    expect(founded.length).toBeGreaterThan(0)
    expect(founded[0]!.cause.length).toBeGreaterThan(10)
    // Counts are taken every fourth season.
    run(w, 3 - (w.tick % 4) || 4)
    for (const i of w.ideologies) {
      let n = 0
      for (let r = 0; r < w.people.count; r++) if (w.people.ideology[r] === i.id) n++
      expect(i.adherents).toBe(n)
      if (i.endedTick >= 0) expect(n).toBe(0)
    }
    expect(events(w, 'faction').length).toBeGreaterThan(0)
    for (const f of civ.factions) { expect(w.people.isAlive(f.leaderId)).toBe(true); expect(f.support).toBeGreaterThanOrEqual(0); expect(f.support).toBeLessThanOrEqual(1) }
  })
})

describe('invariants', () => {
  const century = (seed: string): World => {
    const w = bareWorld({ seed, size: 140 })
    realm(w, 'chiefdom', ['agriculture', 'writing', 'law_codes'])
    run(w, 400, () => { for (const s of w.settlements) { s.unrest = 0.3; s.inequality = 0.4 } })
    return w
  }
  it('keep one open reign by a living member, bounded gauges and unique laws', () => {
    for (const seed of ['a', 'b', 'c']) {
      const w = century(seed)
      for (const civ of w.civs) {
        if (civ.endedTick >= 0) continue
        const g = civ.government
        for (const x of [g.legitimacy, g.corruption, g.stability, g.taxRate, civ.crisis]) { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(1) }
        expect(civ.leaders.filter((l) => l.toTick < 0).length).toBe(civ.leaderId ? 1 : 0)
        if (civ.leaderId) expect(w.people.isAlive(civ.leaderId)).toBe(true)
        expect(new Set(civ.laws.map((l) => l.law)).size).toBe(civ.laws.length)
        expect(hasLaw(civ, 'written_law') && hasLaw(civ, 'customary_law')).toBe(false)
      }
      for (const e of w.history.pending) { expect(e.cause.length).toBeGreaterThan(3); expect(`${e.title} ${e.description} ${e.cause}`).not.toMatch(/undefined|NaN|\[object/) }
    }
  })
  it('replay identically from the same seed', () => {
    const facts = (w: World): string => JSON.stringify(w.history.pending.map((e) => [e.tick, e.title, e.cause, e.causes]))
    expect(facts(century('same'))).toBe(facts(century('same')))
  })
})
