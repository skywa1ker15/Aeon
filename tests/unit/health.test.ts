import { describe, expect, it } from 'vitest'
import { BUILDINGS, GOODS, MODS, N_IMMUNITIES, OCCUPATIONS, TECH_INDEX } from '../../src/sim/constants.ts'
import { bitSet } from '../../src/sim/core/bitset.ts'
import { createContext, recount } from '../../src/sim/engine.ts'
import { createDisease, eradicateDisease, healthSystem, introduceDisease } from '../../src/sim/systems/health.ts'
import { vaccinate } from '../../src/sim/systems/health/campaigns.ts'
import { careAt, sanitationTarget } from '../../src/sim/systems/health/care.ts'
import { exposureOf } from '../../src/sim/systems/health/emergence.ts'
import type { DiseaseOptions } from '../../src/sim/systems/health/strain.ts'
import type { Disease, SimContext, World } from '../../src/sim/types.ts'
import { bareWorld } from '../helpers.ts'

const HEALER = OCCUPATIONS.indexOf('healer')
/** Runs the health system alone for some seasons; `each` sees the context before it is discarded. */
function seasons(w: World, n: number, each?: (ctx: SimContext) => void): void {
  for (let i = 0; i < n; i++) {
    w.tick++
    const ctx = createContext(w)
    healthSystem.run!(ctx)
    each?.(ctx)
    w.people.sweep()
    recount(w)
  }
}
/** A world where nothing jumps from nature by itself, with one disease seeded in the first settlement. */
function outbreak(o: { seed?: string; size?: number; disease?: DiseaseOptions; patients?: number; prepare?: (w: World) => void }): { w: World; d: Disease; eventId: number } {
  const w = bareWorld({ seed: o.seed ?? 'plague', size: o.size ?? 300 })
  w.species.all()[0]!.pop.fill(0)
  for (const s of w.settlements) { s.sanitation = 0.4; w.planet.temp[s.cell] = w.planet.tempMean[s.cell]! }
  o.prepare?.(w)
  const ctx = createContext(w)
  const d = createDisease(ctx, ctx.rng('test'), { transmission: 'air', contagion: 5, lethality: 0.2, duration: 1, immunity: 9999, ...o.disease })
  const eventId = introduceDisease(ctx, d, 1, o.patients ?? 4, 'a traveller arrived ill')
  return { w, d, eventId }
}
const deathsBy = (w: World, cause: string): number => w.history.pendingDead.filter((x) => x.cause === cause).length

describe('health: diseases', () => {
  it('rolls valid, uniquely named diseases and lets strains inherit from their parent', () => {
    const w = bareWorld(), ctx = createContext(w), rng = ctx.rng('make')
    for (let i = 0; i < 60; i++) {
      const d = createDisease(ctx, rng, {}, 'Orun')
      expect(d.contagion).toBeGreaterThan(0)
      expect(d.lethality).toBeGreaterThan(0)
      expect(d.lethality).toBeLessThan(0.6)
      expect(d.duration).toBeGreaterThanOrEqual(1)
      expect(d.symptoms).not.toBe('')
    }
    expect(new Set(w.diseases.all().map((d) => d.name)).size).toBe(60)
    const deadly = w.diseases.filter((d) => d.lethality > 0.1 && d.duration < 12).length
    expect(deadly).toBeLessThan(25)
    const parent = createDisease(ctx, rng, { transmission: 'water', lethality: 0.1 }), child = createDisease(ctx, rng, { parentId: parent.id })
    expect(child.parentId).toBe(parent.id)
    expect(child.transmission).toBe('water')
    expect(child.symptoms).toBe(parent.symptoms)
    expect(child.name).not.toBe(parent.name)
  })

  it('infects real residents and records the cause of its arrival', () => {
    const { w, d, eventId } = outbreak({ patients: 7 })
    const p = w.people, sick = Array.from({ length: p.count }, (_, r) => r).filter((r) => p.infection[r] === d.id)
    expect(sick.length).toBe(7)
    expect(sick.every((r) => p.settlement[r] === 1 && p.infectedTick[r] === w.tick)).toBe(true)
    const e = w.history.recent.find((x) => x.id === eventId)!
    expect(e.type).toBe('disease_emerged')
    expect(e.cause).toBe('a traveller arrived ill')
    expect(d.eventId).toBe(eventId)
  })

  it('turns a seeded infection into an epidemic whose counts match the people', () => {
    const { w, d, eventId } = outbreak({})
    let pushed = 0, hardship = 0
    seasons(w, 12, (ctx) => {
      pushed = Math.max(pushed, ctx.signals.pushFactors.get(1)?.danger ?? 0)
      hardship ||= ctx.signals.hardship.get(1) ?? 0
    })
    const strike = w.history.recent.find((e) => e.type === 'epidemic' && e.settlements[0] === 1)!
    expect(strike.causes).toContain(eventId)
    expect(hardship).toBe(strike.id)
    expect(pushed).toBeGreaterThan(0.1)
    expect(d.totalCases).toBeGreaterThan(100)
    expect(d.totalDeaths).toBe(deathsBy(w, 'illness'))
    expect(w.ledger.deaths).toBe(d.totalDeaths + deathsBy(w, 'hereditary illness'))
    const mortality = d.totalDeaths / 300
    expect(mortality).toBeGreaterThan(0.05)
    expect(mortality).toBeLessThan(0.35)
    // Everyone who caught it is now dead, immune, or still ill.
    let immune = 0
    for (let i = 0; i < w.people.count * N_IMMUNITIES; i++) if (w.people.immune[i] === d.id) immune++
    expect(immune + d.totalDeaths + d.cases).toBe(d.totalCases)
    expect(strike.consequences.length).toBeGreaterThan(0)
    expect(w.history.recent.every((e) => e.cause.length > 0)).toBe(true)
  })

  it('fades out in small bands that a town of the same sort would lose many people in', () => {
    const attack = (size: number): number => {
      let share = 0
      for (let k = 0; k < 10; k++) {
        const { w, d } = outbreak({ seed: `band${k}`, size, patients: 1, disease: { contagion: 3.5, lethality: 0.02 }, prepare: (x) => { for (const s of x.settlements) s.mobile = size < 40 } })
        seasons(w, 16)
        expect(d.cases === 0 || size > 40).toBe(true)
        share += d.totalCases / size / 10
      }
      return share
    }
    const band = attack(24), town = attack(400)
    expect(band).toBeLessThan(0.35)
    expect(town).toBeGreaterThan(band + 0.2)
  })

  it('travels along an open trade route and remembers where it came from', () => {
    const route = (w: World): void => { w.tradeRoutes.create((id) => ({ id, from: 1, to: 2, path: [], volume: 200, goods: [], openedTick: 0, closedTick: -1, bySea: false, blockedBy: 0 })) }
    let alone = 0, linked = 0
    for (let k = 0; k < 6; k++) for (const open of [false, true]) {
      const { w, d } = outbreak({ seed: `road${k}`, size: 200, prepare: open ? route : undefined })
      let from = -1
      seasons(w, 10, () => { const o = d.outbreaks!.find((x) => x.settlementId === 2); if (o && from < 0) from = o.fromId })
      if (from < 0) continue
      expect(from).toBe(1)
      if (open) linked++
      else alone++
    }
    expect(alone).toBe(0)
    expect(linked).toBeGreaterThanOrEqual(2)
  })

  it('is deterministic', () => {
    const run = (): string => {
      const { w } = outbreak({ seed: 'same', size: 150 })
      seasons(w, 20)
      return JSON.stringify([w.history.pending, w.diseases.all(), [...w.people.infection.subarray(0, w.people.count)]])
    }
    expect(run()).toBe(run())
  })
})

describe('health: conditions and medicine', () => {
  it('makes fouled water, not clean water, spread a water-borne disease', () => {
    const cases = (sanitation: number): number => {
      const { w, d } = outbreak({ disease: { transmission: 'water', contagion: 3, lethality: 0.01 }, prepare: (x) => { for (const s of x.settlements) s.sanitation = sanitation } })
      seasons(w, 3, () => { for (const s of w.settlements) s.sanitation = sanitation })
      return d.totalCases
    }
    expect(cases(0.15)).toBeGreaterThan(cases(0.9) * 3)
  })

  it('derives sanitation from crowding, wells, aqueducts and law', () => {
    const w = bareWorld({ size: 60 }), s = w.settlements.must(1)
    const small = sanitationTarget(w, s)
    s.population = 900
    const crowded = sanitationTarget(w, s)
    expect(crowded).toBeLessThan(small)
    s.buildings[BUILDINGS.indexOf('well')] = 8
    s.buildings[BUILDINGS.indexOf('aqueduct')] = 2
    const plumbed = sanitationTarget(w, s)
    expect(plumbed).toBeGreaterThan(crowded + 0.15)
    s.mods[MODS.indexOf('sanitation')] = 2
    expect(sanitationTarget(w, s)).toBeGreaterThan(plumbed)
  })

  it('keeps even a well-drained city short of clean until people know about germs', () => {
    const w = bareWorld({ techs: ['fire', 'sanitation', 'aqueducts', 'pottery', 'masonry'] }), s = w.settlements.must(1)
    s.population = 1500
    s.housing = 1
    s.buildings[BUILDINGS.indexOf('well')] = 20
    s.buildings[BUILDINGS.indexOf('aqueduct')] = 3
    s.buildings[BUILDINGS.indexOf('hospital')] = 3
    s.mods[MODS.indexOf('sanitation')] = 2.3
    const drained = sanitationTarget(w, s)
    bitSet(s.known, TECH_INDEX.germ_theory)
    expect(drained).toBeGreaterThan(0.45)
    expect(drained).toBeLessThan(0.8)
    expect(sanitationTarget(w, s)).toBeGreaterThan(Math.max(0.8, drained + 0.1))
  })

  it('kills more of the hungry, and fewer where healers have medicine', () => {
    const deaths = (prepare: (w: World) => void): number => {
      const { w, d } = outbreak({ patients: 120, disease: { contagion: 0.02, lethality: 0.35 }, prepare })
      seasons(w, 2)
      return d.totalDeaths
    }
    const usual = deaths(() => {}), hungry = deaths((w) => { w.people.needs.fill(20) })
    const treated = deaths((w) => { const s = w.settlements.must(1); s.labor[HEALER] = 12; s.mods[MODS.indexOf('medicine')] = 3; for (const t of ['herbal_lore', 'germ_theory', 'antibiotics'] as const) bitSet(s.known, TECH_INDEX[t]) })
    expect(hungry).toBeGreaterThan(usual * 1.2)
    expect(treated).toBeLessThan(usual * 0.6)
    const w = bareWorld(), s = w.settlements.must(1)
    bitSet(s.known, TECH_INDEX.antibiotics)
    s.labor[HEALER] = 5
    const care = careAt(createContext(w), s, 10)
    expect(care.water).toBeLessThan(care.vector)
  })

  it('vaccination makes people immune and stops the next outbreak', () => {
    const { w, d } = outbreak({ patients: 1, disease: { lethality: 0.05 } })
    const s = w.settlements.must(1)
    bitSet(s.known, TECH_INDEX.vaccines)
    s.labor[HEALER] = 10
    const ctx = createContext(w)
    vaccinate(ctx, s, ctx.residents(1), [d])
    expect(d.vaccinated).toBe(299)
    expect(w.history.recent.some((e) => e.type === 'medicine' && e.causes.includes(d.eventId))).toBe(true)
    seasons(w, 6)
    expect(d.totalCases).toBeLessThan(45)
    expect(d.cases).toBe(0)
  })

  it('eradication cures every patient and ends the disease for good', () => {
    const { w, d } = outbreak({ patients: 30 })
    seasons(w, 1)
    const ctx = createContext(w)
    eradicateDisease(ctx, d, 'the owner removed it')
    expect(d.extinctTick).toBe(w.tick)
    expect([...w.people.infection.subarray(0, w.people.count)].every((x) => x === 0)).toBe(true)
    expect(w.history.recent.at(-1)!.type).toBe('disease_ended')
    const total = d.totalCases
    seasons(w, 8)
    expect(d.totalCases).toBe(total)
  })

  it('ends where it was last seen, and closes the account of the whole wave', () => {
    const link = (w: World): void => { w.tradeRoutes.create((id) => ({ id, from: 1, to: 2, path: [], volume: 900, goods: [], openedTick: 0, closedTick: -1, bySea: false, blockedBy: 0 })) }
    let told = 0
    for (let k = 0; k < 6; k++) {
      const { w, d } = outbreak({ seed: `wave${k}`, size: 200, prepare: link })
      d.reservoirSpecies = 0
      let reached = 0
      seasons(w, 60, () => { reached = Math.max(reached, d.wave?.reached ?? 0) })
      expect(d.extinctTick).toBeGreaterThan(0)
      const end = w.history.recent.findLast((e) => e.type === 'disease_ended')!
      const last = w.settlements.must(d.places!.at(-1)!)
      expect(end.settlements[0]).toBe(last.id)
      expect(end.cell).toBe(last.cell)
      const sums = w.history.recent.flatMap((e) => e.consequences).filter((c) => c.startsWith('In all '))
      if (reached < 2) { expect(sums).toEqual([]); continue }
      told++
      expect(sums).toContain(`In all ${d.totalCases} people fell ill in ${reached} outbreaks and ${d.totalDeaths} died.`)
    }
    expect(told).toBeGreaterThan(1)
  })

  it('lets infections jump from real herds, and only to people who live with them', () => {
    const w = bareWorld({ size: 200, seed: 'herds' }), deer = w.species.all()[0]!
    const wild = exposureOf(w, w.settlements.must(1))
    expect(wild.rates[0]).toBe(0)
    deer.domesticatedTick = 0
    w.settlements.must(1).stock[GOODS.indexOf('livestock')] = 200
    expect(exposureOf(w, w.settlements.must(1)).rates[0]).toBeGreaterThan(0)
    expect(exposureOf(w, w.settlements.must(2)).rates[0]).toBe(0)
    w.config.rates.disease = 25
    for (let i = 0; i < 80 && !w.diseases.find((d) => d.reservoirSpecies === deer.id); i++) seasons(w, 1)
    const d = w.diseases.find((x) => x.reservoirSpecies === deer.id)!
    const e = w.history.pending.find((x) => x.id === d.eventId)!
    expect(e.type).toBe('disease_emerged')
    expect(e.cause).toContain('plains deer')
    expect(e.settlements).toEqual([1])
  })
})
