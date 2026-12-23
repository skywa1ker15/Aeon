import { describe, expect, it } from 'vitest'
import { FLAG, N_NEEDS, N_PERSONALITY, N_TRAITS, NEEDS, PERSONALITY, TECH_INDEX, TRAITS } from '../../src/sim/constants.ts'
import type { Law } from '../../src/sim/constants.ts'
import { bitSet } from '../../src/sim/core/bitset.ts'
import { Rng } from '../../src/sim/core/rng.ts'
import { createContext, recount } from '../../src/sim/engine.ts'
import { createReligion, religionSystem, religiousAffinity, religiousUnity, templesWanted } from '../../src/sim/systems/religion.ts'
import { preach, schism } from '../../src/sim/systems/religion/movements.ts'
import type { Civ, Settlement, World } from '../../src/sim/types.ts'
import { bareWorld } from '../helpers.ts'

const at = (w: World, i: number): Settlement => w.settlements.must(i)
const residents = (w: World, id: number): number[] => Array.from({ length: w.people.count }, (_, r) => r).filter((r) => !w.people.dead[r] && w.people.settlement[r] === id)
const followers = (w: World, id: number): number => Array.from({ length: w.people.count }, (_, r) => r).filter((r) => !w.people.dead[r] && w.people.religion[r] === id).length

/** Runs only the religion system for some years. Nobody ages, is born or dies. */
function years(w: World, n: number, each?: (ctx: ReturnType<typeof createContext>) => void): void {
  for (let i = 0; i < n * 4; i++) {
    w.tick++
    for (let r = 0; r < w.people.count; r++) w.people.bornTick[r]!++
    const ctx = createContext(w)
    each?.(ctx)
    religionSystem.run!(ctx)
  }
}
function civOf(w: World, s: Settlement, name: string, laws: Law[] = []): Civ {
  const c = w.civs.create((id) => ({
    id, name, demonym: name, kind: 'chiefdom', color: 0, foundedTick: 0, endedTick: -1, endCause: '', parentId: 0, overlordId: 0, capitalId: s.id, cultureId: s.cultureId, languageId: s.languageId, religionId: 0, ideologyId: 0,
    government: { kind: 'chiefdom', sinceTick: 0, legitimacy: 0.5, corruption: 0, stability: 0.6, taxRate: 0, term: 0, nextContestTick: -1, succession: 'elder' }, leaderId: 0, leaders: [], laws: laws.map((law) => ({ law, sinceTick: 0 })), institutions: [], factions: [],
    treasury: 0, currency: null, population: s.population, area: 1, known: new Uint32Array(4), mapId: s.mapId, militaryStrength: 0, soldiers: 0, warWeariness: 0, output: 0, growth: 0, crisis: 0, series: { tick: [], population: [], area: [], output: [], tech: [], stability: [] },
  }))
  s.civId = c.id
  return c
}
function gifted(w: World, row: number): number {
  w.people.traits[row * N_TRAITS + TRAITS.indexOf('creativity')] = 230
  w.people.personality[row * N_PERSONALITY + PERSONALITY.indexOf('empathy')] = 230
  return row
}

describe('createReligion', () => {
  it('builds gods, stories and holy ground from what is there and what was recorded', () => {
    const w = bareWorld()
    const s = at(w, 1)
    for (let i = 0; i < 2; i++) createContext(w).emit({ type: 'flood', importance: 3, title: `The Neru rose over ${s.name}`, description: 'Water stood in the huts.', cause: 'Heavy rain', cell: s.cell, settlements: [s.id] })
    const r = createReligion(w, new Rng(3), { cultureId: 1, languageId: 1, cell: s.cell, kind: 'polytheism' })
    expect(r.deities.length).toBeGreaterThanOrEqual(4)
    expect(r.deities.every((d) => d.name && d.domain)).toBe(true)
    // No river, sea or volcano exists around this camp, and the only animal is the plains deer.
    expect(r.deities.some((d) => /river|the sea|lake|fire under|wolf/.test(d.domain))).toBe(false)
    expect(r.myths.some((m) => m.includes(`The Neru rose over ${s.name}`) && m.includes('year 100'))).toBe(true)
    expect(r.sacredCells.length).toBeGreaterThan(0)
    expect(r.sacredCells.every((c) => w.planet.water[c.cell] === 0 && c.name && c.why)).toBe(true)
    expect(r.rituals.length).toBe(3)
    expect(r.tenets.length).toBeGreaterThanOrEqual(4)
    expect(r.name).not.toBe(w.religions.must(1).name)
  })

  it('is deterministic, and varied across seeds', () => {
    const make = (seed: number) => {
      const w = bareWorld()
      return createReligion(w, new Rng(seed), { cultureId: 1, languageId: 1, cell: at(w, 1).cell, kind: 'animism' })
    }
    expect(make(5)).toEqual(make(5))
    const w = bareWorld()
    // Before a camp stands on the cell the people's own name marks the branch.
    const empty = at(w, 1).cell + 40
    for (let i = 0; i < 12; i++) expect(createReligion(w, new Rng(i), { cultureId: 1, languageId: 1, cell: empty, parentId: 1 }).name).not.toContain('camp')
    const all = Array.from({ length: 120 }, (_, i) => createReligion(w, new Rng(i), { cultureId: 1, languageId: 1, cell: at(w, 1).cell }))
    expect(new Set(all.map((r) => r.creation)).size).toBeGreaterThan(110)
    expect(new Set(all.map((r) => r.name)).size).toBe(120)
    expect(new Set(all.map((r) => r.kind)).size).toBeGreaterThan(2)
    expect(all.flatMap((r) => [r.creation, ...r.myths, ...r.rituals, ...r.tenets]).filter((t) => /undefined|NaN|\{|\}|%|STUB/.test(t))).toEqual([])
  })
})

describe('religiousAffinity', () => {
  it('is symmetric, bounded, warm between tolerant relatives and cold between zealous strangers', () => {
    const w = bareWorld()
    const base = { cultureId: 1, languageId: 1, cell: at(w, 1).cell }
    const kind = createReligion(w, new Rng(1), { ...base, kind: 'nature', temper: { zeal: 0.3, tolerance: 0.8, hierarchy: 0.2 } })
    const heir = createReligion(w, new Rng(2), { ...base, parentId: kind.id })
    const harsh = createReligion(w, new Rng(3), { ...base, kind: 'monotheism', temper: { zeal: 0.9, tolerance: 0.1, hierarchy: 0.7 } })
    const rival = createReligion(w, new Rng(4), { ...base, kind: 'dualism', temper: { zeal: 0.9, tolerance: 0.1, hierarchy: 0.7 } })
    expect(religiousAffinity(w, kind.id, kind.id)).toBe(1)
    expect(religiousAffinity(w, kind.id, heir.id)).toBeGreaterThan(0.4)
    expect(religiousAffinity(w, harsh.id, rival.id)).toBeLessThan(-0.5)
    for (const a of w.religions) for (const b of w.religions) {
      const v = religiousAffinity(w, a.id, b.id)
      expect(v).toBe(religiousAffinity(w, b.id, a.id))
      expect(Math.abs(v)).toBeLessThanOrEqual(1)
    }
  })
})

describe('movements', () => {
  it('a famine gives a gifted person a following, and the new faith points back to it', () => {
    const w = bareWorld({ size: 120 })
    const s = at(w, 1)
    const ctx = createContext(w)
    const famine = ctx.emit({ type: 'famine', importance: 3, title: `Hunger in ${s.name}`, description: 'The stores were empty.', cause: 'Two dry years', cell: s.cell, settlements: [s.id] })
    ctx.signals.hardship.set(s.id, famine)
    const rows = residents(w, s.id)
    const prophet = gifted(w, rows.find((r) => w.people.ageYears(r, w.tick) >= 25 && w.people.ageYears(r, w.tick) < 60)!)
    const r = preach(ctx, s, prophet, rows, 0.9)!
    const e = w.history.recent.findLast((x) => x.type === 'religion_founded' || x.type === 'religion_schism')!
    expect(e.causes).toContain(famine)
    expect(e.cause).toContain(`Hunger in ${s.name}`)
    expect(e.people[0]).toBe(w.people.id[prophet])
    expect(r.founderId).toBe(w.people.id[prophet])
    expect(r.adherents).toBe(followers(w, r.id))
    expect(r.adherents).toBeGreaterThan(4)
    expect(w.people.flags[prophet]! & FLAG.clergy).toBeTruthy()
    expect(w.history.recent.find((x) => x.id === famine)!.consequences.join()).toContain(r.name)
  })

  it('a faith whose believers are at war with its seat splits, led by a real believer', () => {
    const w = bareWorld({ size: 150 })
    const [a, b] = [at(w, 1), at(w, 2)]
    const third = w.settlements.create((id) => ({ ...structuredClone(b), id, name: 'Miran', cell: b.cell + 1 }))
    const p = w.people
    for (let r = 0; r < p.count; r++) { p.religion[r] = 1; if (p.settlement[r] === b.id && r % 2) p.settlement[r] = third.id }
    recount(w)
    for (const s of w.settlements) s.religionId = 1
    const [north, south] = [civOf(w, a, 'North'), civOf(w, b, 'South')]
    third.civId = south.id
    const warEvent = createContext(w).emit({ type: 'war_declared', importance: 3, title: 'North attacked South', description: 'x', cause: 'A stolen herd', civs: [1, 2] })
    const war = w.wars.create((id) => ({ id, name: 'the Herd War', goal: 'raid', kind: 'interstate', attackers: [north.id], defenders: [south.id], startTick: w.tick, endTick: -1, score: 0, casualties: { attackers: 0, defenders: 0, civilians: 0 }, battles: [], outcome: '', causeEventId: 0, eventId: warEvent, guerrilla: 0 }))
    w.relations.create((id) => ({ id, a: 1, b: 2, opinion: -60, tension: 90, trust: 0, trade: 0, contactTick: 0, atWar: war.id, rivalry: true, lastReason: '' }))
    const old = w.religions.must(1)
    Object.assign(old, { seatId: a.id, adherents: 300, tolerance: 0.1, hierarchy: 0.8 })
    let split = null
    for (let i = 0; i < 4000 && !split; i++) { w.tick++; split = schism(createContext(w), old, [a, b, third]) }
    expect(split).not.toBeNull()
    expect(split!.parentId).toBe(old.id)
    expect(p.isAlive(split!.leaderId)).toBe(true)
    expect(residents(w, a.id).every((r) => p.religion[r] === old.id)).toBe(true)
    expect(split!.adherents).toBe(followers(w, split!.id))
    const e = w.history.recent.findLast((x) => x.type === 'religion_schism')!
    expect(e.causes).toContain(warEvent)
    expect(e.cause).toContain('the Herd War')
  })
})

describe('religionSystem', () => {
  it('spreads along a trade route, and nowhere without one', () => {
    const run = (trade: boolean): number => {
      const w = bareWorld({ size: 100 })
      Object.assign(w.religions.must(2), { kind: 'monotheism', zeal: 0.8 })
      if (trade) w.tradeRoutes.create((id) => ({ id, from: 1, to: 2, path: [], volume: 400, goods: [], openedTick: 0, closedTick: -1, bySea: false, blockedBy: 0 }))
      w.config.rates.migration = 0 // no missionaries
      years(w, 60)
      return residents(w, 1).filter((r) => w.people.religion[r] === 2).length
    }
    expect(run(false)).toBe(0)
    expect(run(true)).toBeGreaterThan(5)
  })

  it('gives believers belonging and calm, more so with priests and a temple', () => {
    const w = bareWorld()
    const p = w.people
    p.stress.fill(0.5)
    for (let i = 0; i < p.count; i++) p.needs[i * N_NEEDS + NEEDS.indexOf('belonging')] = 100
    at(w, 1).buildings[15] = 1
    years(w, 1)
    const mean = (id: number, f: (r: number) => number): number => { const rs = residents(w, id); return rs.reduce((a, r) => a + f(r), 0) / rs.length }
    const belonging = (r: number): number => p.needs[r * N_NEEDS + NEEDS.indexOf('belonging')]!
    expect(mean(2, belonging)).toBeGreaterThan(100)
    expect(mean(1, belonging)).toBeGreaterThan(mean(2, belonging))
    expect(mean(1, (r) => p.stress[r]!)).toBeLessThan(mean(2, (r) => p.stress[r]!))
    expect(residents(w, 1).filter((r) => p.flags[r]! & FLAG.clergy).length).toBe(1)
  })

  it('science and literacy lead people away from belief; without them nobody leaves', () => {
    const run = (science: boolean): number => {
      const w = bareWorld({ size: 100 })
      for (const s of w.settlements) if (science) { s.prosperity = 0.9; for (const t of ['scientific_method', 'evolutionary_biology', 'germ_theory', 'printing'] as const) bitSet(s.known, TECH_INDEX[t]) }
      if (science) for (let r = 0; r < w.people.count; r++) w.people.flags[r]! |= FLAG.literate
      years(w, 80)
      return followers(w, 0)
    }
    expect(run(false)).toBe(0)
    expect(run(true)).toBeGreaterThan(20)
  })

  it('a state religion follows the majority and unity supports the government', () => {
    const w = bareWorld()
    const lawful = civOf(w, at(w, 1), 'Oruland', ['state_religion'])
    lawful.religionId = 2
    years(w, 1)
    expect(lawful.religionId).toBe(1)
    const e = w.history.recent.findLast((x) => x.type === 'conversion')!
    expect(e.civs).toEqual([lawful.id])
    expect(lawful.government.legitimacy).toBeGreaterThan(0.5)
    const ctx = createContext(w)
    expect(religiousUnity(ctx, lawful)).toBe(1)
    residents(w, 1).forEach((r, i) => { if (i % 2) w.people.religion[r] = 2 })
    expect(religiousUnity(createContext(w), lawful)).toBeLessThan(0.8)
    expect(templesWanted(w, at(w, 1))).toBeGreaterThan(0)
  })

  it('a faith speaks for a state only while enough of its people hold it, unless the law says so', () => {
    const w = bareWorld({ size: 100 })
    const free = civOf(w, at(w, 1), 'Oruland'), lawful = civOf(w, at(w, 2), 'Tevaland', ['state_religion'])
    free.religionId = 1; lawful.religionId = 2
    w.config.rates.culturalDrift = 0
    // Children would take after their mothers and blur the shares set below.
    w.people.mother.fill(0); w.people.father.fill(0)
    years(w, 1)
    expect([free.religionId, lawful.religionId]).toEqual([1, 2])
    // Three in four stop believing, in both states.
    for (const id of [1, 2]) residents(w, id).forEach((r, i) => { if (i % 4) w.people.religion[r] = 0 })
    years(w, 1)
    expect([free.religionId, lawful.religionId]).toEqual([0, 2])
    const e = w.history.recent.findLast((x) => x.title === 'Oruland no longer has a common faith')!
    expect(e.description).toContain('25%')
    expect(e.cause).toContain('75% of its people')
    // A third is still too few to come back; two in five are enough.
    residents(w, 1).forEach((r, i) => { w.people.religion[r] = i % 5 < 2 ? 1 : 0 })
    years(w, 1)
    expect(free.religionId).toBe(1)
  })

  it('followers visit holy ground in reach, bring food to those who live beside it, and come home calmer', () => {
    const run = (km: 'near' | 'far' | 'enemy'): { visitors: number; stress: number; host: number; spent: number } => {
      const w = bareWorld({ size: 100, level: 5 })
      w.config.rates.culturalDrift = 0
      const [home, host] = [at(w, 1), at(w, 2)], r = w.religions.must(1)
      // The host lives on the holy cell, two cells away or beyond any walk.
      const next = w.planet.grid.neighbors[home.cell * 6]!, two = w.planet.grid.neighbors[next * 6]!
      if (km !== 'far') host.cell = two
      r.sacredCells = [{ cell: host.cell, name: 'Oru Ford', why: 'x' }]
      civOf(w, home, 'Oruland'); const other = civOf(w, host, 'Tevaland')
      w.planet.owner[host.cell] = other.id
      w.relations.create((id) => ({ id, a: 1, b: 2, opinion: 0, tension: 0, trust: 0, trade: 0, contactTick: 0, atWar: km === 'enemy' ? 9 : 0, rivalry: false, lastReason: '' }))
      w.people.stress.fill(0.6)
      home.stock[0] = host.stock[0] = 500
      years(w, 2)
      const rs = residents(w, 1)
      return { visitors: r.sacredCells[0]!.visitors ?? 0, stress: rs.reduce((n, x) => n + w.people.stress[x]!, 0) / rs.length, host: host.stock[0]!, spent: 500 - home.stock[0]! }
    }
    const near = run('near'), far = run('far'), enemy = run('enemy')
    expect(near.visitors).toBeGreaterThan(15)
    expect(near.visitors).toBeLessThan(90)
    expect(near.stress).toBeLessThan(far.stress - 0.01)
    expect(near.host).toBeGreaterThan(502)
    expect(near.host - 500).toBeCloseTo(near.spent, 3)
    for (const x of [far, enemy]) expect(x).toMatchObject({ visitors: 0, host: 500, spent: 0 })
  })

  it('a governing body appoints more priests, moves wealth to the poor and food to the hungry; without one none of it happens', () => {
    const run = (institution: string): { w: World; clergy: number; poorest: number; food: number } => {
      const w = bareWorld({ size: 160 })
      const p = w.people, r = w.religions.must(1)
      w.config.rates.culturalDrift = 0
      p.religion.fill(1, 0, p.count)
      Object.assign(r, { institution, hierarchy: 0.3, zeal: 0.4, seatId: 1, sacredCells: [] })
      const [full, hungry] = [at(w, 1), at(w, 2)]
      hungry.religionId = 1
      full.buildings[15] = 1
      Object.assign(full, { foodSecurity: 1.1 }); Object.assign(hungry, { foodSecurity: 0.5 })
      full.stock[0] = 2000; hungry.stock[0] = 0
      const rows = residents(w, 1)
      rows.forEach((x, i) => { p.wealth[x] = i % 5 === 0 ? 10 : 0.5 })
      const before = rows.reduce((n, x) => n + p.wealth[x]!, 0)
      const food = full.stock[0] + hungry.stock[0]
      years(w, 8)
      expect(rows.reduce((n, x) => n + p.wealth[x]!, 0)).toBeCloseTo(before, 2)
      // What left one store reached the other, less what was used up on the way.
      expect(full.stock[0] + hungry.stock[0] + w.economy.spoiled[0]!).toBeCloseTo(food, 1)
      return { w, clergy: rows.filter((x) => p.flags[x]! & FLAG.clergy).length, poorest: Math.min(...rows.filter((x) => p.ageYears(x, w.tick) > 30).map((x) => p.wealth[x]!)), food: hungry.stock[0] }
    }
    const none = run(''), body = run('Synod of Orun')
    expect(none).toMatchObject({ clergy: 1, food: 0, poorest: 0.5 })
    expect(body.clergy).toBeGreaterThan(none.clergy)
    expect(body.poorest).toBeGreaterThan(0.55)
    expect(body.food).toBeGreaterThan(100)
    const e = body.w.history.recent.find((x) => x.title === 'The Synod of Orun sent food to Tevan')!
    expect(e.cause).toContain('50% of the food it needed')
    // When hardly anyone is left to keep it the body is given up, and that is recorded.
    const { w } = body
    for (let i = 20; i < w.people.count; i++) w.people.religion[i] = 0
    years(w, 2)
    expect(w.religions.must(1).institution).toBe('')
    expect(w.history.recent.some((x) => x.title === 'The Synod of Orun was given up')).toBe(true)
  })

  it('a ban on a minority faith gives people reasons to leave that settlements still see next season', () => {
    const w = bareWorld({ size: 60 })
    const s = at(w, 1), c = civOf(w, s, 'Oruland', ['state_religion'])
    c.religionId = 1
    const state = w.religions.must(1), other = w.religions.must(2)
    state.zeal = 0.9; state.tolerance = 0.05; state.kind = 'monotheism'; other.kind = 'animism'; other.parentId = 0; state.parentId = 0
    residents(w, 1).forEach((r, i) => { w.people.religion[r] = i % 3 === 0 ? 2 : 1 })
    w.config.rates.culturalDrift = 0
    w.config.rates.conflict = 60
    let law = 0
    years(w, 3, (ctx) => { law ||= ctx.w.history.recent.find((e) => e.title.startsWith('Oruland restricted'))?.id ?? 0 })
    expect(law).toBeGreaterThan(0)
    const due = w.queue.peek()!
    expect(due.kind).toBe('religion:oppression')
    w.tick = due.tick
    const ctx = createContext(w)
    religionSystem.handlers!['religion:oppression']!(ctx, due.payload)
    const push = ctx.signals.pushFactors.get(1)!
    expect(push.oppression).toBeGreaterThan(0.2)
    expect(push.eventId).toBe(law)
  })

  it('records the end of a faith nobody holds any more', () => {
    const w = bareWorld()
    years(w, 1)
    for (let r = 0; r < w.people.count; r++) w.people.religion[r] = 1
    years(w, 2)
    const gone = w.religions.must(2)
    expect(gone.endedTick).toBeGreaterThan(0)
    expect(gone.adherents).toBe(0)
    expect(at(w, 2).religionId).toBe(1)
    expect(w.history.recent.some((e) => e.type === 'religion_ended' && e.data['religionId'] === 2 && e.cause.length > 10)).toBe(true)
  })

  it('stays consistent and repeatable over centuries of trouble', () => {
    const run = (): World => {
      const w = bareWorld({ size: 150, seed: 'long', techs: ['fire', 'agriculture', 'writing'] })
      w.config.rates.culturalDrift = 8
      w.tradeRoutes.create((id) => ({ id, from: 1, to: 2, path: [], volume: 60, goods: [], openedTick: 0, closedTick: -1, bySea: false, blockedBy: 0 }))
      years(w, 300, (ctx) => {
        if (ctx.tick % 200 !== 1) return
        const s = at(w, 1 + ((ctx.tick / 200) & 1))
        ctx.signals.hardship.set(s.id, ctx.emit({ type: 'drought', importance: 3, title: `Dry year at ${s.name}`, description: 'x', cause: 'No rain', cell: s.cell, settlements: [s.id] }))
        s.hungerSeasons = s.hungerSeasons ? 0 : 6
      })
      return w
    }
    const w = run()
    let total = followers(w, 0)
    for (const r of w.religions) {
      expect(r.adherents).toBe(followers(w, r.id))
      expect(r.endedTick >= 0).toBe(r.adherents === 0)
      for (const v of [r.zeal, r.tolerance, r.hierarchy]) expect(v >= 0 && v <= 1).toBe(true)
      if (r.leaderId) expect(w.people.religion[w.people.row(r.leaderId)]).toBe(r.id)
      total += r.adherents
    }
    expect(total).toBe(w.people.count)
    const own = w.history.pending.filter((e) => e.type !== 'drought')
    expect(w.religions.size).toBeGreaterThan(2)
    expect(own.length / 300).toBeLessThan(0.5)
    expect(own.every((e) => e.cause && !/undefined|NaN/.test(`${e.title}${e.description}${e.cause}`))).toBe(true)
    const again = run()
    expect(again.religions.all()).toEqual(w.religions.all())
    expect(again.history.nextEventId).toBe(w.history.nextEventId)
  })
})
