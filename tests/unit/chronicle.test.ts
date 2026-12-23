import { describe, expect, it } from 'vitest'
import { DEATH_CAUSES, FLAG, GOVERNMENTS, TECH_INDEX, TECH_WORDS } from '../../src/sim/constants.ts'
import { bitSet } from '../../src/sim/core/bitset.ts'
import { createContext } from '../../src/sim/engine.ts'
import { emitEvent } from '../../src/sim/history/log.ts'
import { civSummary, personBiography } from '../../src/sim/history/narrative.ts'
import { causalChain, chronicle, compare, eventsFor, familyOf } from '../../src/sim/history/query.ts'
import { chronicleSystem, lifeExpectancy, MAX_LANDMARKS, thinLandmarks, thinStats } from '../../src/sim/systems/chronicle.ts'
import type { Civ, EmitInput, SimContext, World } from '../../src/sim/types.ts'
import { bareWorld } from '../helpers.ts'

/** Runs only the chronicle, with `each` acting as the rest of the world. Nobody ages out or is born unless `each` does it. */
function years(w: World, n: number, each: (ctx: SimContext, year: number) => void = () => {}): void {
  for (let i = 0; i < n * 4; i++) {
    w.tick++
    const ctx = createContext(w)
    if (i % 4 === 3) each(ctx, (i + 1) / 4)
    chronicleSystem.run!(ctx)
    w.people.sweep()
  }
}
const add = (w: World, settlementId: number, ageYears: number): number => {
  const r = w.people.add()
  w.people.settlement[r] = settlementId; w.people.birthSettlement[r] = settlementId; w.people.bornTick[r] = w.tick - ageYears * 4; w.people.given[r] = 'Neka'
  w.ledger.births++
  return r
}
const at = (w: World, year: number, e: Partial<EmitInput> & Pick<EmitInput, 'type' | 'title'>): number => {
  w.tick = year * 4
  return emitEvent(w, { importance: 2, description: `${e.title}.`, cause: 'Test conditions', settlements: [1], ...e })
}
function civ(w: World, name: string, settlementId: number, extra: Partial<Civ> = {}): Civ {
  const c = w.civs.create((id) => ({
    id, name, demonym: name, kind: 'chiefdom', color: 0, foundedTick: w.tick, endedTick: -1, endCause: '', parentId: 0, overlordId: 0, capitalId: settlementId, cultureId: 1, languageId: 1, religionId: 1, ideologyId: 0,
    government: { kind: GOVERNMENTS[1]!, sinceTick: w.tick, legitimacy: 0.7, corruption: 0, stability: 0.8, taxRate: 0.1, term: 0, nextContestTick: 0, succession: 'heir' }, leaderId: 0, leaders: [], laws: [], institutions: [], factions: [], treasury: 0, currency: null,
    population: 60, area: 1200, known: new Uint32Array(TECH_WORDS), mapId: 0, militaryStrength: 0, soldiers: 0, warWeariness: 0, output: 240, growth: 0, crisis: 0, series: { tick: [], population: [], area: [], output: [], tech: [], stability: [] }, ...extra,
  }))
  if (c.endedTick < 0) w.settlements.must(settlementId).civId = c.id
  return c
}

describe('yearly statistics', () => {
  it('samples the living world and counts each birth and death once', () => {
    const w = bareWorld()
    w.people.flags[3]! |= FLAG.literate; w.people.bornTick[3] = 0
    years(w, 3, (ctx, y) => { if (y === 1) { add(w, 1, 0); add(w, 1, 0); ctx.kill(0, 'accident') } if (y === 3) ctx.kill(1, 'illness') })
    const s = w.stats
    expect(s.tick).toEqual([404, 408, 412])
    expect(s.population).toEqual([121, 121, 120])
    expect(s.births).toEqual([2, 0, 0])
    expect(s.deaths).toEqual([1, 0, 1])
    expect(s.techs.at(-1)).toBe(4)
    expect(s.forest.at(-1)).toBeCloseTo(0.35, 3)
    expect(s.literacy.at(-1)).toBeGreaterThan(0)
    for (const xs of Object.values(s)) if (Array.isArray(xs)) expect(xs.length).toBe(3)
  })
  it('thins to half without losing births or deaths', () => {
    const w = bareWorld()
    years(w, 1)
    const s = w.stats
    for (const xs of Object.values(s)) if (Array.isArray(xs)) xs.length = 0
    for (let y = 1; y <= 1501; y++) for (const [k, xs] of Object.entries(s)) if (Array.isArray(xs)) xs.push(k === 'tick' ? y * 4 : k === 'births' ? 3 : 1)
    thinStats(s)
    expect(s.step).toBe(2)
    expect(s.tick.length).toBe(750)
    expect(s.tick[0]).toBe(8)
    expect(s.births.every((n) => n === 6)).toBe(true)
    // The birth total of the dropped last year returns with the next sample.
    w.ledger.births = 1501 * 3; w.ledger.deaths = 1501; w.tick = 1501 * 4
    years(w, 1)
    expect(s.births.reduce((a, b) => a + b, 0)).toBe(4503)
  })
  it('keeps settlement and civ series short and ending in the present', () => {
    const w = bareWorld({ size: 6 })
    civ(w, 'Tarv', 1)
    years(w, 1100)
    const x = w.settlements.must(1).series, y = w.civs.must(1).series
    expect(x.tick.length).toBeLessThanOrEqual(200)
    expect(x.tick.at(-1)).toBe(w.tick)
    expect(new Set(Object.values(y).map((v) => v.length)).size).toBe(1)
    expect(x.tick.every((t, i) => i === 0 || t > x.tick[i - 1]!)).toBe(true)
  })
  it('turns deaths in childhood into a shorter life expectancy', () => {
    const run = (infants: boolean): number => {
      const w = bareWorld()
      years(w, 20, (ctx) => {
        add(w, 1, 0); add(w, 1, 0)
        const p = w.people, rows = ctx.residents(1).filter((r) => (p.ageYears(r, w.tick) < 1) === infants).sort((a, b) => p.bornTick[a]! - p.bornTick[b]!)
        if (rows[0] !== undefined) ctx.kill(rows[0], infants ? 'infancy' : 'old age')
      })
      return w.stats.lifeExpectancy.at(-1)!
    }
    const harsh = run(true), mild = run(false)
    expect(harsh).toBeGreaterThan(0)
    expect(mild).toBeGreaterThan(harsh + 10)
    expect(lifeExpectancy([1], [5])).toBe(0)
  })
})

describe('eras', () => {
  it('names an age after the disease that emptied the villages, and never before 60 years', () => {
    const w = bareWorld({ size: 90 })
    const first = at(w, 100, { type: 'disease_emerged', title: 'Orun fever appears' })
    const d = w.diseases.create((id) => ({ id, name: 'Orun fever', parentId: 0, emergedTick: w.tick, extinctTick: -1, reservoirSpecies: 0, transmission: 'air', contagion: 2, lethality: 0.2, duration: 1, immunity: 40, symptoms: 'fever', cases: 0, totalCases: 0, totalDeaths: 0, eventId: first }))
    years(w, 90, (ctx, y) => { if (y > 70 && y <= 85) for (const r of ctx.residents(1).slice(0, 4)) { ctx.kill(r, 'illness'); d.totalDeaths++ } })
    const { eras } = w.history
    expect(eras.map((e) => e.name)).toEqual(['The Time of the Two Bands', 'The Orun Fever Plague'])
    expect(eras[1]!.fromTick - eras[0]!.fromTick).toBeGreaterThanOrEqual(240)
    expect(eras[1]!.fromTick).toBe(eras[0]!.toTick)
    expect(eras[1]!.why).toMatch(/Orun fever killed \d+ people/)
    const e = w.history.recent.find((x) => x.type === 'era')!
    expect(e.causes).toEqual([first])
    expect(DEATH_CAUSES).toContain('illness')
  })
  it('starts an iron age only when iron has spread', () => {
    const w = bareWorld()
    years(w, 70)
    expect(w.history.eras.some((e) => e.name === 'The Iron Age')).toBe(false)
    for (const s of w.settlements) bitSet(s.known, TECH_INDEX.iron_smelting)
    years(w, 10)
    expect(w.history.eras.at(-1)!.name).toBe('The Iron Age')
    expect(w.history.eras.at(-1)!.why).toContain('100 percent')
  })
})

describe('upkeep', () => {
  it('forgets old keys and thins landmarks but keeps every world-changing one', () => {
    const w = bareWorld({ size: 6 })
    w.history.keys = { old: w.tick - 220, fresh: w.tick - 100 }
    const feast = (keyYears: number, key: string): number => emitEvent(w, { type: 'festival', importance: 1, title: key, description: key, cause: 'plenty', key, keyYears })
    feast(80, 'long'); feast(12, 'short')
    years(w, 1)
    expect(Object.keys(w.history.keys).sort()).toEqual(['fresh', 'long', 'short'])
    // A key outlives the general limit when its own span is longer, and only then.
    years(w, 60)
    expect(Object.keys(w.history.keys)).toEqual(['long'])
    const events = w.history.nextEventId
    feast(80, 'long')
    expect(w.history.nextEventId).toBe(events)
    years(w, 21)
    expect(w.history.keys).toEqual({})
    expect(w.history.keysUntil).toEqual({})
    w.history.recent.length = 0
    for (let i = 0; i < 3300; i++) w.history.landmarks.push({ id: i + 1, tick: i, type: 'battle', importance: i % 10 === 0 ? 5 : 4, title: `Battle ${i}`, cell: 0, civs: [] })
    thinLandmarks(w.history)
    const kept = w.history.landmarks
    expect(kept.length).toBeLessThanOrEqual(MAX_LANDMARKS)
    expect(kept.filter((x) => x.importance === 5).length).toBe(330)
    expect(kept.filter((x) => x.tick > 1700).length).toBe(1599)
  })
})

/** drought -> famine -> migration, an unrelated festival, a raid caused by the migration. */
function story(): { w: World; ids: Record<'drought' | 'famine' | 'migration' | 'festival' | 'raid', number> } {
  const w = bareWorld()
  const cell = w.settlements.must(1).cell
  const drought = at(w, 412, { type: 'drought', title: 'Drought at Orun', importance: 3, cell, description: 'The rains failed around Orun. Rainfall was 41 percent below normal for three seasons.', cause: 'Dry air from the south held all year', consequences: ['the well at Orun ran dry'] })
  const famine = at(w, 413, { type: 'famine', title: 'Famine at Orun', importance: 3, cell, description: 'The stores of Orun ran out and 14 people starved.', cause: 'Harvests failed', causes: [drought], people: [w.people.id[2]!] })
  const migration = at(w, 415, { type: 'migration', title: 'Families leave Orun', description: '23 people left Orun for Tevan.', cause: 'Hunger', causes: [famine, drought], settlements: [1, 2], data: { people: 23 } })
  const festival = at(w, 440, { type: 'festival', title: 'Tevan holds a feast', importance: 2, description: 'Tevan held its first harvest feast.', cause: 'Stores were full for the first time in ten years', settlements: [2] })
  const raid = at(w, 441, { type: 'raid', title: 'Raid on Tevan', description: 'Raiders took 60 baskets of grain from Tevan.', cause: 'Old quarrels over the newcomers', causes: [migration], settlements: [2] })
  return { w, ids: { drought, famine, migration, festival, raid } }
}

describe('queries', () => {
  it('finds events by place, people, region, forebears and family', () => {
    const { w, ids } = story()
    const all = w.history.pending
    const idsFor = (scope: Parameters<typeof eventsFor>[2], records = w.history.pendingDead): number[] => eventsFor(w, all, scope, records).map((e) => e.id)
    expect(idsFor({ kind: 'settlement', id: 2 })).toEqual([ids.migration, ids.festival, ids.raid])
    expect(eventsFor(w, [...all, ...w.history.recent].reverse(), { kind: 'planet' })).toEqual(all)
    expect(idsFor({ kind: 'region', id: 0 })).toEqual(all.map((e) => e.id))
    expect(idsFor({ kind: 'region', id: 1 })).toEqual([])
    const p = w.people, child = add(w, 1, 1), mother = p.id[2]!
    p.mother[child] = 9000
    const records = [{ ...{ id: 9000, given: 'Oma', family: '', mother, father: 0 } }] as unknown as World['history']['pendingDead']
    expect(familyOf(w, p.id[child]!, records).get(mother)).toBe(-2)
    expect(familyOf(w, mother, records).get(p.id[child]!)).toBe(2)
    expect(idsFor({ kind: 'family', id: p.id[child]! }, records)).toEqual([ids.famine])
    w.tick = 500 * 4
    const old = civ(w, 'Tarv', 1), young = civ(w, 'Nev', 2, { parentId: old.id, foundedTick: 520 * 4 })
    const early = at(w, 510, { type: 'law', title: 'Tarv writes a law', civs: [old.id] }), late = at(w, 530, { type: 'law', title: 'Tarv changes a law', civs: [old.id] })
    expect(eventsFor(w, all, { kind: 'civ', id: young.id }).map((e) => e.id)).toEqual([early])
    expect(eventsFor(w, all, { kind: 'civ', id: old.id }).map((e) => e.id)).toEqual([early, late])
  })
  it('walks causes and effects four links deep without repeats', () => {
    const { w, ids } = story()
    const chain = causalChain(w.history.pending, ids.migration)
    expect(chain.causes.map((e) => e.id)).toEqual([ids.drought, ids.famine])
    expect(chain.effects.map((e) => e.id)).toEqual([ids.raid])
    let last = ids.raid
    for (let i = 0; i < 6; i++) last = at(w, 450 + i, { type: 'raid', title: `Raid ${i}`, causes: [last] })
    expect(causalChain(w.history.pending, last).causes.length).toBe(4)
    expect(causalChain(w.history.pending, 999)).toEqual({ causes: [], effects: [] })
  })
  it('compares two scopes by the same measures', () => {
    const { w } = story()
    const rows = compare(w, w.history.pending, { kind: 'settlement', id: 1 }, { kind: 'settlement', id: 2 })
    const row = (label: string): unknown => rows.find((r) => r.label === label)
    expect(row('Population')).toEqual({ label: 'Population', a: 60, b: 60 })
    expect(row('Famines')).toEqual({ label: 'Famines', a: 1, b: 0 })
    expect(new Set(rows.map((r) => r.label)).size).toBe(rows.length)
    civ(w, 'Tarv', 1)
    const mixed = compare(w, w.history.pending, { kind: 'civ', id: 1 }, { kind: 'settlement', id: 2 }).map((r) => r.label)
    expect(mixed).toContain('Technologies practised')
    expect(mixed).not.toContain('Government')
  })
})

describe('chronicle', () => {
  it('links effects to causes in prose taken from the events', () => {
    const { w, ids } = story()
    const chapters = chronicle(w, w.history.pending, { kind: 'planet' })
    const text = chapters.flatMap((c) => c.paragraphs.map((p) => p.text)).join('\n')
    expect(text).toContain('41 percent below normal')
    expect(text).toMatch(/(as a result|because of this|as a consequence), the stores of Orun ran out/i)
    expect(text).toContain('23 people left Orun for Tevan')
    expect(text).not.toMatch(/undefined|NaN|\.\.|,,| {2}/)
    const cited = chapters.flatMap((c) => c.paragraphs.flatMap((p) => p.eventIds))
    expect(new Set(cited)).toEqual(new Set(Object.values(ids)))
    expect(chronicle(w, w.history.pending, { kind: 'planet' })).toEqual(chapters)
    // Told from Tevan, the famine lies outside the scope but is still named as the reason.
    const tevan = chronicle(w, w.history.pending, { kind: 'settlement', id: 2 }).flatMap((c) => c.paragraphs.map((p) => p.text)).join(' ')
    expect(tevan).toMatch(/the (famine|drought) at Orun in year 41[23]/)
    expect(tevan).not.toContain('Rainfall was 41 percent')
  })
  it('makes one chapter per era and counts what it does not tell', () => {
    const { w } = story()
    w.history.eras = [{ name: 'The Dry Years', fromTick: 400 * 4, toTick: 430 * 4, why: 'Rain failed.' }, { name: 'The Quiet Age', fromTick: 430 * 4, toTick: 445 * 4, why: 'Little happened.' }]
    for (let i = 0; i < 70; i++) at(w, 442, { type: 'birth', title: `Child ${i} was born`, importance: 0 })
    const chapters = chronicle(w, w.history.pending, { kind: 'planet' })
    expect(chapters.map((c) => c.title)).toEqual(['The Dry Years', 'The Quiet Age'])
    expect(chapters[1]!.paragraphs.at(-1)!.text).toBe('Also on record for year 442: 70 births.')
  })
})

describe('profiles', () => {
  it('writes a life from the state and the record', () => {
    const { w } = story()
    const p = w.people
    const row = Array.from({ length: p.count }, (_, r) => r).find((r) => p.children[r]! > 0 && p.sex[r] === 0)!
    p.skills.fill(20, row * 16, row * 16 + 16); p.skills[row * 16 + 10] = 210
    p.remember(row, 'death_of_child', -90, w.tick - 40, 0)
    const text = personBiography(w, row, w.history.pending)
    expect(text).toContain(`${p.fullName(row)} was born in year ${Math.floor(p.bornTick[row]! / 4)} at Orun`)
    expect(text).toContain('healing (210 of 255)')
    expect(text).toContain('the death of a child')
    const id = p.id[row]!
    createContext(w).kill(row, 'illness')
    const record = w.history.pendingDead.find((r) => r.id === id)!
    p.sweep()
    expect(personBiography(w, record, w.history.pending)).toMatch(/She died at Orun in year 441, aged \d+\. The cause was illness\./)
  })
  it('sums up a people', () => {
    const w = bareWorld()
    const c = civ(w, 'Tarv', 1)
    expect(civSummary(w, c)).toContain('Tarv is a chiefdom of the Tarv people, founded in year 100. It counts 60 people in 1 settlement, with its capital at Orun.')
    c.endedTick = w.tick + 400; c.endCause = 'Its last village was abandoned'
    expect(civSummary(w, c)).toContain('It ended in year 200: Its last village was abandoned.')
  })
})
