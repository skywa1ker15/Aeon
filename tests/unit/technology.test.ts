import { describe, expect, it } from 'vitest'
import { BUILDINGS, FLAG, GOODS, MEMORY_KINDS, MODS, N_MEMORIES, N_SKILLS, N_TECHS, OCCUPATIONS, SKILLS, TECH_INDEX, TECH_WORDS, TECHS } from '../../src/sim/constants.ts'
import type { Mod, Tech } from '../../src/sim/constants.ts'
import { bitClear, bitHas, bitSet } from '../../src/sim/core/bitset.ts'
import { createContext, recount } from '../../src/sim/engine.ts'
import type { Settlement, World } from '../../src/sim/types.ts'
import { discoveryRate, pressures, scarcity, survey } from '../../src/sim/systems/techrules.ts'
import type { Search } from '../../src/sim/systems/techrules.ts'
import { idleSkills, schooling } from '../../src/sim/systems/techlearn.ts'
import { grantTech, hasTech, literacyOf, refreshMods, removeTech, TECH_DEFS, techCount, technologySystem, techName } from '../../src/sim/systems/technology.ts'
import { bareWorld } from '../helpers.ts'

const defOf = (t: Tech) => TECH_DEFS[TECH_INDEX[t]]!
const mod = (s: Settlement, m: Mod): number => s.mods[MODS.indexOf(m)]!
/** Runs only the technology system. */
function run(w: World, years: number): void {
  for (let i = 0; i < years * 4; i++) { w.tick++; technologySystem.run!(createContext(w)); w.people.sweep(); recount(w) }
}
const calm = (w: World): World => { w.config.rates.discovery = 0; return w }
const know = (w: World, row: number, tech: Tech): boolean => bitHas(w.people.knowledge, TECH_INDEX[tech], row * TECH_WORDS)
const rowsOf = (w: World, s: Settlement): number[] => createContext(w).residents(s.id)
const BASICS: Tech[] = ['fire', 'stone_tools', 'hafting', 'cordage', 'shelter', 'herbal_lore']

describe('technology definitions', () => {
  it('cover every technology in order with real text, needs and effects', () => {
    expect(TECH_DEFS.map((d) => d.id)).toEqual([...TECHS])
    for (const d of TECH_DEFS) {
      expect(d.description).toMatch(/^[A-Z].{20,}\.$/)
      expect(d.origin, `${d.id}: invented numbers in the account of its origin`).not.toMatch(/\d/)
      expect(d.needs.length).toBeGreaterThan(0)
      for (const v of Object.values({ ...d.effects, ...d.absent })) expect(Number.isFinite(v)).toBe(true)
    }
    expect(new Set(TECH_DEFS.map((d) => d.name)).size).toBe(N_TECHS)
  })
  it('have prerequisites without cycles, and everything can be reached from nothing', () => {
    const state = new Map<Tech, 'open' | 'done'>()
    const visit = (t: Tech): void => {
      expect(state.get(t), `cycle through ${t}`).not.toBe('open')
      if (state.has(t)) return
      state.set(t, 'open')
      for (const group of defOf(t).requires) { expect(group.length).toBeGreaterThan(0); group.forEach(visit) }
      state.set(t, 'done')
    }
    TECHS.forEach(visit)
    const reached = new Set<Tech>()
    for (let grew = true; grew;) {
      grew = false
      for (const d of TECH_DEFS) if (!reached.has(d.id) && d.requires.every((g) => g.some((t) => reached.has(t)))) { reached.add(d.id); grew = true }
    }
    expect(reached.size).toBe(N_TECHS)
  })
  it('leave more than one road to most of them', () => {
    const later = TECH_DEFS.filter((d) => d.difficulty > 20)
    expect(later.filter((d) => d.requires.some((g) => g.length > 1)).length).toBeGreaterThan(later.length * 0.9)
    // A world without tin can still reach iron.
    const without = new Set<Tech>()
    for (let i = 0; i < 40; i++) for (const d of TECH_DEFS) if (d.id !== 'bronze' && d.requires.every((g) => g.some((t) => without.has(t)))) without.add(d.id)
    expect(without.size).toBe(N_TECHS - 1)
  })
})

describe('a discovery', () => {
  it('belongs to a real person and changes what the place can do', () => {
    const w = bareWorld({ techs: BASICS })
    const ctx = createContext(w), s = w.settlements.get(1)!, p = w.people
    refreshMods(ctx, s)
    const before = mod(s, 'hunt'), inventor = rowsOf(w, s).find((r) => p.ageYears(r, w.tick) > 25)!, fame = p.fame[inventor]!
    const id = grantTech(ctx, s, 'bow', 'Long practice with bent saplings', p.id[inventor])
    const event = w.history.pending.find((e) => e.id === id)!
    expect(event.type).toBe('invention')
    expect(event.people).toEqual([p.id[inventor]])
    expect(event.title).toContain(p.fullName(inventor))
    expect(event.consequences.some((c) => /Hunters/.test(c))).toBe(true)
    expect(w.tech.first[TECH_INDEX.bow]).toMatchObject({ inventorId: p.id[inventor], inventorName: p.fullName(inventor), settlementId: s.id, eventId: id })
    expect(w.tech.log.at(-1)).toMatchObject({ tech: TECH_INDEX.bow, personId: p.id[inventor], eventId: id })
    expect(w.tech.holders[TECH_INDEX.bow]).toBe(1)
    expect(know(w, inventor, 'bow')).toBe(true)
    expect(p.flags[inventor]! & FLAG.inventor).toBeTruthy()
    expect(p.fame[inventor]!).toBeGreaterThan(fame)
    expect([...p.memKind.subarray(inventor * N_MEMORIES, (inventor + 1) * N_MEMORIES)]).toContain(MEMORY_KINDS.indexOf('discovery'))
    expect(mod(s, 'hunt')).toBeGreaterThan(before)
    expect(grantTech(ctx, s, 'bow', 'again')).toBe(0)
    // A second people that learns it from outside is an arrival, not an invention.
    const other = grantTech(ctx, w.settlements.get(2)!, 'bow', 'Shown by travellers')
    expect(w.history.pending.find((e) => e.id === other)).toMatchObject({ type: 'knowledge_spread', cause: 'Shown by travellers' })
    expect(w.tech.holders[TECH_INDEX.bow]).toBe(2)
  })
  it('only happens where the groundwork exists, and names person, cause and earlier finds', () => {
    const w = bareWorld({ size: 160, techs: BASICS })
    w.config.rates.discovery = 400
    const before = w.settlements.all().map((s) => s.known.slice())
    run(w, 40)
    const finds = w.history.pending.filter((e) => e.type === 'discovery' || e.type === 'invention')
    expect(finds.length).toBeGreaterThan(8)
    let linked = 0
    for (const e of finds) {
      const tech = e.data['tech'] as Tech, known = before[e.settlements[0]! - 1]!
      expect(defOf(tech).requires.every((g) => g.some((t) => bitHas(known, TECH_INDEX[t]))), `${tech} without groundwork`).toBe(true)
      bitSet(known, TECH_INDEX[tech])
      expect(w.people.row(e.people[0]!)).toBeGreaterThanOrEqual(0)
      expect(e.cause.length).toBeGreaterThan(20)
      expect(e.causes.every((id) => id < e.id)).toBe(true)
      if (e.causes.length) linked++
    }
    expect(linked).toBeGreaterThan(0)
    // Tin is nowhere on this planet, and nobody makes bronze.
    expect(w.tech.first[TECH_INDEX.bronze]).toBeNull()
    const counted = TECHS.map((_, t) => w.settlements.filter((s) => s.endedTick < 0 && bitHas(s.known, t)).length)
    expect([...w.tech.holders]).toEqual(counted)
  })
  it('comes sooner under hunger, in larger societies and with better research', () => {
    const w = bareWorld({ techs: BASICS }), ctx = createContext(w), s = w.settlements.get(1)!, v = survey(ctx, s)
    const at = { atWar: false, routes: 0, nearestKm: 400, coastal: false, civ: undefined }
    s.foodSecurity = 1.3
    const fed = pressures(w, s, v, at)[1]!
    s.foodSecurity = 0.4; s.hungerSeasons = 3
    const hungry = pressures(w, s, v, at)[1]!
    expect(hungry).toBeGreaterThan(fed + 0.4)
    const base: Search = { settled: true, effort: 40, readers: 0, research: 1, society: 60, contacts: 1, gravity: 9.81, rate: 1 }
    const farming = TECH_INDEX.agriculture
    expect(discoveryRate(farming, hungry, base)).toBeGreaterThan(1.8 * discoveryRate(farming, fed, base))
    expect(discoveryRate(farming, fed, { ...base, effort: 400 })).toBeGreaterThan(8 * discoveryRate(farming, fed, base))
    expect(discoveryRate(TECH_INDEX.printing, fed, { ...base, society: 900, research: 4 })).toBeGreaterThan(10 * discoveryRate(TECH_INDEX.printing, fed, base))
    const lettered = { ...base, readers: 20 }
    expect(discoveryRate(TECH_INDEX.flight, 0.3, { ...lettered, gravity: 15 })).toBeLessThan(discoveryRate(TECH_INDEX.flight, 0.3, lettered))
  })
  it('comes sooner where the good it would supply is scarce, and says which good that was', () => {
    const w = bareWorld({ techs: BASICS }), s = w.settlements.get(1)!, coal = TECH_INDEX.coal_mining, wood = GOODS.indexOf('wood')
    const base: Search = { settled: true, effort: 40, readers: 0, research: 1, society: 60, contacts: 1, gravity: 9.81, rate: 1 }
    expect(scarcity(s, coal)).toEqual({ good: -1, level: 0 })
    s.price[wood] = 6
    s.price[GOODS.indexOf('salt')] = 8
    expect(scarcity(s, coal).good).toBe(wood)
    expect(discoveryRate(coal, scarcity(s, coal).level, base)).toBeGreaterThan(2 * discoveryRate(coal, 0, base))
    expect(scarcity(s, TECH_INDEX.music).level).toBe(0)
    /** Finds in twenty years by people who can work out nearly anything, in a place where cloth is or is not to be had. */
    const finds = (price: number): string[] => {
      const x = bareWorld({ size: 60, techs: [...BASICS, 'basketry'] })
      x.config.rates.discovery = 40
      for (let i = 0; i < 80; i++) { for (const o of x.settlements) o.price.fill(1).fill(price, GOODS.indexOf('cloth'), GOODS.indexOf('cloth') + 1); run(x, 0.25) }
      return x.history.pending.filter((e) => e.type === 'invention' || e.type === 'discovery').map((e) => e.cause)
    }
    expect(finds(8).some((c) => c.startsWith('Cloth cost 8.0 times its usual worth in '))).toBe(true)
    expect(finds(1).some((c) => c.includes('usual worth'))).toBe(false)
  })
  it('gains less and less from numbers alone, and theory waits for people who read and have time', () => {
    const base: Search = { settled: true, effort: 600, readers: 0, research: 1, society: 1000, contacts: 4, gravity: 9.81, rate: 1 }
    const more = discoveryRate(TECH_INDEX.agriculture, 0.2, { ...base, effort: 4800, society: 8000 }) / discoveryRate(TECH_INDEX.agriculture, 0.2, base)
    expect(more).toBeGreaterThan(2)
    expect(more).toBeLessThan(4)
    expect(discoveryRate(TECH_INDEX.scientific_method, 1, base)).toBe(0)
    const few = discoveryRate(TECH_INDEX.scientific_method, 1, { ...base, readers: 30 }), many = discoveryRate(TECH_INDEX.scientific_method, 1, { ...base, readers: 300 })
    expect(few).toBeGreaterThan(0)
    expect(many).toBeCloseTo(few * 10, 12)
    // A wandering band can better its gear and its herding, but not build furnaces.
    const on = (t: Tech, settled: boolean): number => discoveryRate(TECH_INDEX[t], 0.2, { ...base, settled })
    expect(on('bow', false)).toBe(on('bow', true))
    expect(on('animal_husbandry', false)).toBe(on('animal_husbandry', true))
    expect(on('agriculture', false)).toBeLessThan(0.7 * on('agriculture', true))
    expect(on('iron_smelting', false)).toBeLessThan(0.2 * on('iron_smelting', true))
    // What hands can learn does not need readers.
    expect(discoveryRate(TECH_INDEX.pottery, 0.2, { ...base, readers: 300 })).toBe(discoveryRate(TECH_INDEX.pottery, 0.2, base))
  })
  it('counts readers who grow food only for the hours they can spare', () => {
    const w = bareWorld({ techs: BASICS }), p = w.people, s = w.settlements.get(1)!
    const of = (job: string): number => {
      for (const r of rowsOf(w, s)) { p.flags[r]! |= FLAG.literate; p.occupation[r] = OCCUPATIONS.indexOf(job as never) }
      return survey(createContext(w), s).readers
    }
    expect(of('farmer')).toBeCloseTo(of('priest') / 4, 5)
  })
})

describe('knowledge', () => {
  it('passes from adults to children', () => {
    const w = calm(bareWorld({ techs: BASICS })), p = w.people, s = w.settlements.get(1)!
    const young = rowsOf(w, s).filter((r) => p.ageYears(r, w.tick) < 9)
    for (const r of young) p.knowledge.fill(0, r * TECH_WORDS, (r + 1) * TECH_WORDS)
    expect(young.length).toBeGreaterThan(5)
    run(w, 14)
    expect(young.filter((r) => know(w, r, 'fire')).length).toBeGreaterThan(young.length * 0.8)
  })
  it('dies with its last holders when nothing was written, and the loss says where', () => {
    const w = calm(bareWorld({ techs: [...BASICS, 'pottery'] })), p = w.people
    run(w, 1)
    expect(w.tech.holders[TECH_INDEX.pottery]).toBe(2)
    for (let r = 0; r < p.count; r++) bitClear(p.knowledge, TECH_INDEX.pottery, r * TECH_WORDS)
    run(w, 1)
    expect(w.tech.holders[TECH_INDEX.pottery]).toBe(0)
    const loss = w.history.pending.filter((e) => e.type === 'knowledge_lost')
    // One people loses it first, then the other, and with them the world.
    expect(loss.map((e) => e.title)).toEqual([expect.stringMatching(/^The \w+ people lost pottery$/), 'The last knowledge of pottery was lost'])
    expect(loss[1]!.importance).toBeGreaterThan(loss[0]!.importance)
    expect(w.tech.log).toHaveLength(1)
    expect(w.tech.log.at(-1)).toMatchObject({ tech: TECH_INDEX.pottery, personId: 0, eventId: loss[1]!.id })
    expect(w.tech.log.at(-1)!.how).toMatch(/lost/)
    // Someone may find it again, and history knows that it is not new.
    const again = grantTech(createContext(w), w.settlements.get(2)!, 'pottery', 'A clay-lined pit was fired by chance')
    expect(w.history.pending.find((e) => e.id === again)!.title).toContain('rediscovered')
    expect(w.tech.first[TECH_INDEX.pottery]!.inventorId).toBe(0)
  })
  it('of large societies falls out of use when few people are left, while simple skills stay', () => {
    const known = new Uint32Array(TECH_WORDS), all: Tech[] = ['pottery', 'agriculture', 'granaries', 'printing', 'steam_engine', 'writing']
    for (const t of all) bitSet(known, TECH_INDEX[t])
    const years = (t: Tech, society: number): number => { const rng = createContext(bareWorld({ techs: BASICS })).rng('idle'); let n = 0; for (let i = 0; i < 400; i++) { const idle = idleSkills(known, society, rng); if (idle && bitHas(idle, TECH_INDEX[t])) n++ } return n / 400 }
    expect(idleSkills(known, 5000, createContext(bareWorld({ techs: BASICS })).rng('idle'))).toBeNull()
    for (const t of ['pottery', 'agriculture', 'granaries', 'writing'] as const) expect(years(t, 120), t).toBe(0)
    expect(years('steam_engine', 120)).toBeGreaterThan(years('printing', 120))
    expect(years('printing', 120)).toBeGreaterThan(0.5)
  })
  it('survives in writing and can be brought back by a reader', () => {
    const w = calm(bareWorld({ techs: [...BASICS, 'tally_marks', 'cave_art', 'agriculture', 'writing', 'calendar'] })), p = w.people, s = w.settlements.get(1)!
    for (let r = 0; r < p.count; r++) { p.flags[r]! |= FLAG.literate; p.skills[r * N_SKILLS + SKILLS.indexOf('scholarship')] = 200 }
    run(w, 1)
    expect(literacyOf(createContext(w), s)).toBe(1)
    expect(mod(s, 'literacy')).toBe(1)
    for (let r = 0; r < p.count; r++) bitClear(p.knowledge, TECH_INDEX.calendar, r * TECH_WORDS)
    for (const x of w.settlements) x.recorded.fill(0)
    bitSet(s.recorded, TECH_INDEX.calendar)
    run(w, 30)
    const loss = w.history.pending.find((e) => e.type === 'knowledge_lost')!
    expect(loss.description).toContain('A written account of it survives in Orun')
    expect(hasTech(s, 'calendar')).toBe(true)
    const back = w.tech.log.find((e) => e.tech === TECH_INDEX.calendar && e.personId > 0)!
    expect(back.how).toBe('rediscovered from old writings')
  })
  it('travels along a trade route but not to a distant stranger', () => {
    const build = (route: boolean): World => {
      const w = calm(bareWorld({ techs: BASICS }))
      if (route) w.tradeRoutes.create((id) => ({ id, from: 1, to: 2, path: [], volume: 80, goods: [], openedTick: 0, closedTick: -1, bySea: false, blockedBy: 0 }))
      grantTech(createContext(w), w.settlements.get(1)!, 'bow', 'Made for the test')
      run(w, 60)
      return w
    }
    const linked = build(true), apart = build(false)
    expect(hasTech(linked.settlements.get(2)!, 'bow')).toBe(true)
    expect(linked.history.pending.find((e) => e.type === 'knowledge_spread')).toMatchObject({ settlements: [2, 1], cause: 'Trade between Orun and Tevan' })
    expect(hasTech(apart.settlements.get(2)!, 'bow')).toBe(false)
  })
  it('can be taken away', () => {
    const w = bareWorld({ techs: BASICS }), s = w.settlements.get(1)!, ctx = createContext(w)
    refreshMods(ctx, s)
    const warm = mod(s, 'warmth')
    removeTech(ctx, s, 'fire', 'Taken by the owner')
    expect(hasTech(s, 'fire')).toBe(false)
    expect(rowsOf(w, s).some((r) => know(w, r, 'fire'))).toBe(false)
    expect(mod(s, 'warmth')).toBeLessThan(warm)
    expect(w.history.pending.at(-1)).toMatchObject({ type: 'knowledge_lost', cause: 'Taken by the owner' })
  })
})

describe('schooling', () => {
  it('reaches few children while hands are needed for food, and most once machines work', () => {
    const w = bareWorld({ techs: [...BASICS, 'writing', 'schooling'] }), s = w.settlements.get(1)!, pop = s.population
    bitSet(s.known, TECH_INDEX.schooling); s.buildings[BUILDINGS.indexOf('school')] = 5
    const at = (tied: number, industry: number): number => { s.mods[MODS.indexOf('industry')] = industry; return schooling(s, undefined, { literate: pop, adults: 100, tied }) }
    expect(at(80, 0)).toBeLessThan(0.05)
    expect(at(50, 0)).toBeGreaterThan(at(80, 0))
    expect(at(30, 0.8)).toBeGreaterThan(0.6)
  })
})

describe('settlement mods', () => {
  it('gain from electronics as far as people have any', () => {
    const w = bareWorld({ techs: ['fire', 'electronics'] }), ctx = createContext(w), s = w.settlements.get(1)!, devices = GOODS.indexOf('electronics')
    const news = (stock: number): [number, number] => { s.stock[devices] = stock; refreshMods(ctx, s); return [mod(s, 'research'), mod(s, 'communication')] }
    const [none, some, all] = [news(0), news(0.2 * s.population), news(5 * s.population)]
    for (const i of [0, 1] as const) { expect(some[i]).toBeGreaterThan(none[i]); expect(all[i]).toBeGreaterThan(some[i]) }
    expect(all[0] / none[0]).toBeCloseTo(1.15)
  })
  it('start neutral and follow technology and buildings', () => {
    const w = bareWorld({ techs: ['fire', 'stone_tools', 'shelter'] }), ctx = createContext(w), s = w.settlements.get(1)!
    refreshMods(ctx, s)
    MODS.forEach((m, k) => expect(s.mods[k], m).toBeCloseTo(['sea_travel', 'literacy', 'industry', 'pollution'].includes(m) ? 0 : 1, 5))
    for (const t of ['rafts', 'sail', 'shipbuilding', 'steam_engine', 'factories', 'coal_mining'] as const) bitSet(s.known, TECH_INDEX[t])
    refreshMods(ctx, s)
    const idle = mod(s, 'industry')
    expect(mod(s, 'sea_travel')).toBeGreaterThan(1)
    s.buildings[BUILDINGS.indexOf('factory')] = 1
    refreshMods(ctx, s)
    expect(mod(s, 'industry')).toBeGreaterThan(idle)
    expect(mod(s, 'pollution')).toBeGreaterThan(0)
    for (const t of TECHS) bitSet(s.known, TECH_INDEX[t])
    refreshMods(ctx, s)
    expect(mod(s, 'sea_travel')).toBeLessThanOrEqual(3)
    expect(mod(s, 'industry')).toBeLessThanOrEqual(1)
    expect(techCount(s.known)).toBe(N_TECHS)
    expect(techName('bow')).toBe('Bow and arrow')
    expect(techName(TECH_INDEX.bow)).toBe('Bow and arrow')
  })
})

it('gives the same history for the same world', () => {
  const [a, b] = [0, 1].map(() => { const w = bareWorld({ seed: 'same', techs: BASICS }); w.config.rates.discovery = 60; run(w, 30); return w })
  expect(a!.tech.log).toEqual(b!.tech.log)
  expect(a!.tech.log.length).toBeGreaterThan(0)
  expect(a!.people.knowledge).toEqual(b!.people.knowledge)
})
