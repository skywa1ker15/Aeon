import { describe, expect, it } from 'vitest'
import { BUILDINGS, DEATH_CAUSES, MEMORY_KINDS, N_MEMORIES, N_TRAITS, TECH_INDEX, TRAITS } from '../../src/sim/constants.ts'
import type { DeathCause, HazardKind } from '../../src/sim/constants.ts'
import { HAZARD_KINDS } from '../../src/sim/constants.ts'
import { bitSet } from '../../src/sim/core/bitset.ts'
import { cellsWithin } from '../../src/sim/core/grid.ts'
import { Rng, hashInts, hashString } from '../../src/sim/core/rng.ts'
import { emitEvent, addConsequence, killPerson } from '../../src/sim/history/log.ts'
import { disastersSystem, triggerHazard } from '../../src/sim/systems/disasters.ts'
import { riverFlow, riverShare } from '../../src/sim/systems/environment-weather.ts'
import { hasWater } from '../../src/sim/systems/disasters/impact.ts'
import { waterSecurity } from '../../src/sim/systems/settlements-buildings.ts'
import type { HistoricalEvent, Settlement, SimContext, World } from '../../src/sim/types.ts'
import { bareWorld } from '../helpers.ts'

/** A context without the engine, so these tests load no other system. */
function context(w: World): SimContext {
  const p = w.people
  const ctx: SimContext = {
    w, tick: w.tick, year: Math.floor(w.tick / 4), season: w.tick % 4, dt: 0.25,
    rng: (key) => new Rng(hashInts(w.meta.seedHash, hashString(key), w.tick)),
    emit: (e) => emitEvent(w, e),
    consequence: (id, text) => addConsequence(w, id, text),
    schedule: (tick, kind, payload = {}, priority = 100) => { w.queue.push(Math.max(tick, w.tick), kind, payload, priority) },
    residents: (sid) => { const out: number[] = []; for (let r = 0; r < p.count; r++) if (!p.dead[r] && p.settlement[r] === sid) out.push(r); return out },
    kill: (row, cause, opts) => killPerson(ctx, row, cause, opts),
    move: (row, sid) => { p.settlement[row] = sid },
    settlements: () => w.settlements.filter((s) => s.endedTick < 0),
    civs: () => [],
    signals: { hardship: new Map(), pushFactors: new Map() },
  }
  return ctx
}
/** One season of nothing but scheduled disasters and the disaster system. */
function season(w: World, weather?: (w: World) => void): SimContext {
  w.tick++
  const ctx = context(w)
  weather?.(w)
  for (let e = w.queue.popDue(w.tick); e; e = w.queue.popDue(w.tick)) disastersSystem.handlers![e.kind]!(ctx, e.payload)
  disastersSystem.run!(ctx)
  w.people.sweep()
  for (const s of w.settlements) s.population = ctx.residents(s.id).length
  return ctx
}
const quiet = (o: Parameters<typeof bareWorld>[0] = {}): World => { const w = bareWorld(o); w.config.rates.hazards = 0; return w }
const died = (w: World, cause: DeathCause): number => w.ledger.deathsByCause[DEATH_CAUSES.indexOf(cause)]!
const event = (w: World, id: number): HistoricalEvent => w.history.pending.find((e) => e.id === id)!
const first = (w: World): Settlement => w.settlements.must(1)
const strikeAll = (w: World, kind: HazardKind, severity = 1): number => triggerHazard(context(w), kind, first(w).cell, severity, `Test ${kind}`)

describe('triggerHazard', () => {
  it('records every kind anywhere with an event, a hazard and finite state', () => {
    for (const kind of HAZARD_KINDS) {
      const w = quiet({ level: 4 })
      w.planet.farmed.fill(0.3)
      const land = first(w).cell, sea = w.planet.regions[1]!.cells[40]!
      for (const cell of [land, sea]) {
        const id = triggerHazard(context(w), kind, cell, 0.7, `Test ${kind}`)
        const h = w.hazards.all().findLast((x) => x.kind === kind)!
        expect(id).toBeGreaterThan(0)
        expect(h.eventId).toBe(id)
        expect(h.cells.length).toBeGreaterThan(0)
        expect(event(w, id).cause).toBe(`Test ${kind}`)
      }
      for (let i = 0; i < 16; i++) season(w)
      expect(w.hazards.size).toBe(0)
      for (const layer of [w.planet.soil, w.planet.forest, w.planet.vegetation, w.planet.moisture]) expect(layer.every((v) => v >= 0 && v <= 1)).toBe(true)
      expect(w.ledger.founders - w.ledger.deaths).toBe(w.people.count)
    }
  })
  it('rejects a cell that does not exist', () => { expect(() => triggerHazard(context(quiet()), 'flood', -1, 1, 'x')).toThrow(/does not exist/) })
})

describe('drought', () => {
  it('holds back rain and soil water, explains the hardship each season, and ends with a consequence', () => {
    const w = quiet()
    const s = first(w), p = w.planet
    const id = strikeAll(w, 'drought')
    expect(p.rain[s.cell]!).toBeLessThan(60)
    const wet = (x: World): void => { x.planet.rain.fill(210); x.planet.moisture.fill(0.55) }
    const ctx = season(w, wet)
    expect(p.moisture[s.cell]!).toBeLessThan(0.2)
    expect(ctx.signals.hardship.get(s.id)).toBe(id)
    expect(ctx.signals.pushFactors.get(s.id)!.hunger).toBeGreaterThan(0.2)
    for (let i = 0; i < 14; i++) season(w, wet)
    expect(w.hazards.size).toBe(0)
    expect(p.moisture[s.cell]!).toBeCloseTo(0.55)
    expect(event(w, id).consequences.some((c) => c.startsWith('Rain returned'))).toBe(true)
  })
  it('starts by itself from a persistent rain deficit, never from normal rain', () => {
    const w = bareWorld()
    w.config.rates.hazards = 0
    // Eight ordinary years teach the record what is normal here.
    for (let i = 0; i < 32; i++) season(w)
    w.config.rates.hazards = 40
    const dry = (x: World): void => { x.planet.rain.fill(85); x.planet.moisture.fill(0.12) }
    for (let i = 0; i < 12; i++) season(w)
    expect(w.history.pending.some((e) => e.type === 'drought')).toBe(false)
    for (let i = 0; i < 5; i++) season(w, dry)
    const e = w.history.pending.find((x) => x.type === 'drought')!
    expect(e.cause).toMatch(/Rain was \d\d percent below the 30-year normal for \d seasons running/)
    expect(w.hazards.find((h) => h.kind === 'drought')).toBeDefined()
    const wet = (x: World): void => { x.planet.rain.fill(230); x.planet.moisture.fill(0.6) }
    w.config.rates.hazards = 0
    for (let i = 0; i < 4; i++) season(w, wet)
    expect(w.hazards.find((h) => h.kind === 'drought')).toBeUndefined()
  })
})

/** Cuts a second land region, with its own deer, out of the one the test planet has. */
function carve(w: World, inside: (cell: number) => boolean): void {
  const p = w.planet, all = p.regions[0]!, cells = all.cells.filter(inside)
  all.cells = all.cells.filter((c) => !inside(c))
  all.neighbors.push(2)
  p.regions.push({ index: 2, cells, neighbors: [0], biome: 'temperate_forest', marine: false, habitat: 1 })
  for (const c of cells) p.region[c] = 2
  for (const s of w.species) s.pop = Float32Array.from([40000, 0, 40000])
}

describe('rivers', () => {
  const normal = (x: World): void => { x.planet.rain.fill(212); x.planet.moisture.fill(0.55) }
  const riverTown = (): World => {
    const w = quiet({ size: 500 }), near = new Set(cellsWithin(w.planet.grid, first(w).cell, 3))
    carve(w, (c) => near.has(c))
    w.planet.regions[2]!.neighbors = []
    w.planet.river[first(w).cell] = 3
    for (let i = 0; i < 24; i++) season(w, normal)
    return w
  }
  it('run low after dry years, fail the people on their banks, and rise again with the rain', () => {
    const w = riverTown(), s = first(w)
    expect(riverFlow(w, s.cell)).toBeCloseTo(3, 0)
    expect(hasWater(w, s)).toBe(true)
    expect(waterSecurity(w, s)).toBe(2)
    for (let i = 0; i < 6; i++) season(w, (x) => { x.planet.rain.fill(100); x.planet.moisture.fill(0.12) })
    expect(riverFlow(w, s.cell)).toBeLessThan(1)
    expect(hasWater(w, s)).toBe(false)
    expect(waterSecurity(w, s)).toBeLessThan(1)
    for (let i = 0; i < 6; i++) season(w, normal)
    expect(riverFlow(w, s.cell)).toBeGreaterThan(2.5)
    // The normal discharge is what the map was routed with, and stays.
    expect(w.planet.river[s.cell]).toBe(3)
  })
  it('fall under a drought and under weather that the owner imposes', () => {
    const w = riverTown(), s = first(w)
    strikeAll(w, 'drought')
    for (let i = 0; i < 6; i++) season(w, normal)
    expect(riverShare(w, s.cell)).toBeLessThan(0.6)
    // A regime sits inside the normals of its cells; the river still knows how much rain is natural.
    const u = riverTown(), p = u.planet, n = p.grid.count
    p.precip.fill(340)
    u.climate.imposed = [{ cells: Uint32Array.from({ length: n }, (_, c) => c), rain: 0.4, warmer: 0, sinceTick: u.tick, untilTick: u.tick + 400, eventId: 1, place: 'everywhere', rainAdded: new Int32Array(n).fill(-510), tempAdded: new Int16Array(n) }]
    for (let i = 0; i < 6; i++) season(u, (x) => { x.planet.rain.fill(85) })
    expect(riverShare(u, first(u).cell)).toBeLessThan(0.3)
  })
})

describe('one event for one spell of weather', () => {
  /** Two regions side by side on the northern land, with the border between the two settlements, or with both of them in the western one. */
  function split(empty: boolean): World {
    const w = bareWorld({ size: 80 }), p = w.planet, g = p.grid, [a, b] = [first(w), w.settlements.must(2)]
    const border = empty ? g.lon[b.cell]! + 0.25 : (g.lon[a.cell]! + g.lon[b.cell]!) / 2
    carve(w, (c) => g.lon[c]! >= border)
    w.config.rates.hazards = 0
    for (let i = 0; i < 32; i++) season(w, (x) => { x.planet.rain.fill(212); x.planet.moisture.fill(0.55) })
    w.config.rates.hazards = 1000
    return w
  }
  const WEATHER: Record<string, (w: World) => void> = {
    heat: (x) => { for (let c = 0; c < x.planet.temp.length; c++) x.planet.temp[c] = x.planet.tempMean[c]! + 3000 },
    rain: (x) => { x.planet.rain.fill(420); x.planet.moisture.fill(0.8) },
    dry: (x) => { x.planet.rain.fill(70); x.planet.moisture.fill(0.1) },
  }
  it('never strikes a settlement twice in a season when two regions share the weather', () => {
    for (const [name, weather] of Object.entries(WEATHER)) {
      const w = split(false), p = w.planet
      for (const s of w.settlements) p.river[s.cell] = 20
      const seen = new Set<string>()
      for (let i = 0; i < 6; i++) season(w, (x) => {
        weather(x)
        for (const h of x.hazards) seen.add(h.kind)
      })
      const struck = w.history.pending.filter((e) => ['drought', 'flood', 'temperature_extreme', 'storm'].includes(e.type))
      expect(struck.length, name).toBeGreaterThan(0)
      const hits = struck.flatMap((e) => e.settlements.map((id) => `${e.tick} ${e.type} ${id}`))
      expect(new Set(hits).size, name).toBe(hits.length)
      expect(seen.has({ heat: 'heatwave', rain: 'flood', dry: 'drought' }[name]!), name).toBe(true)
    }
  })
  it('breaks out in empty country too, changes the land there, and stays out of settled regions and of history', () => {
    const w = split(true), p = w.planet, town = first(w).cell
    // The land away from people: a river cell of the empty region.
    const far = p.regions[2]!.cells[p.regions[2]!.cells.length >> 1]!
    p.river[far] = 30
    const kinds = new Set<string>(), soil = p.soil[far]!, animals = w.species.must(1).pop[2]!
    for (const weather of [WEATHER['dry']!, WEATHER['heat']!, WEATHER['rain']!]) for (let i = 0; i < 12; i++) {
      // People on the settled side would add events of their own.
      season(w, weather)
      for (const h of w.hazards) if (p.region[h.cell] === 2 && ['drought', 'heatwave', 'flood'].includes(h.kind)) {
        kinds.add(h.kind)
        expect(h.eventId).toBe(0)
        expect(h.cells.every((c) => p.region[c] === 2)).toBe(true)
        expect(h.cells).not.toContain(town)
      }
    }
    expect([...kinds].sort()).toEqual(['drought', 'flood', 'heatwave'])
    expect(p.soil[far]!).toBeGreaterThan(soil)
    expect(w.species.must(1).pop[2]!).toBeLessThan(animals)
  })
})

describe('harm to people', () => {
  it('kills by the right cause, linked to the event, and leaves memories with survivors', () => {
    const w = quiet({ size: 400 })
    const s = first(w)
    s.buildings[BUILDINGS.indexOf('house')] = 80
    bitSet(s.known, TECH_INDEX.masonry)
    const stress = w.people.stress[0]!
    const id = strikeAll(w, 'earthquake')
    const dead = died(w, 'earthquake')
    expect(dead).toBeGreaterThan(5)
    expect(dead).toBeLessThan(200)
    expect(event(w, id).data['deaths']).toBe(w.history.pending.filter((e) => e.type === 'death' && e.causes.includes(id)).length)
    expect(s.buildings[BUILDINGS.indexOf('house')]!).toBeLessThan(60)
    const p = w.people
    const row = context(w).residents(s.id).find((r) => p.memKind.subarray(r * N_MEMORIES, (r + 1) * N_MEMORIES).includes(MEMORY_KINDS.indexOf('disaster')))!
    expect(row).toBeDefined()
    expect(p.stress[row]!).toBeGreaterThan(stress)
  })
  it('spares people whose genes and techniques suit the cold', () => {
    const deaths = (adapt: number, techs: (keyof typeof TECH_INDEX)[]): number => {
      const w = quiet({ size: 1500, techs: ['stone_tools', ...techs] })
      for (let r = 0; r < w.people.count; r++) w.people.traits[r * N_TRAITS + TRAITS.indexOf('cold_adapt')] = adapt
      strikeAll(w, 'coldwave')
      return died(w, 'exposure')
    }
    const bare = deaths(60, [])
    expect(bare).toBeGreaterThan(20)
    expect(deaths(220, [])).toBeLessThan(bare * 0.7)
    expect(deaths(60, ['fire', 'sewn_clothing', 'weaving'])).toBeLessThan(bare * 0.7)
  })
  it('makes heavy houses deadlier than huts in an earthquake and walls useful in a flood', () => {
    const run = (kind: HazardKind, cause: DeathCause, building: 'hut' | 'house' | 'wall', techs: (keyof typeof TECH_INDEX)[]): number => {
      const w = quiet({ size: 1500, techs })
      first(w).buildings[BUILDINGS.indexOf(building)] = 200
      strikeAll(w, kind)
      return died(w, cause)
    }
    expect(run('earthquake', 'earthquake', 'house', ['masonry'])).toBeGreaterThan(2 * run('earthquake', 'earthquake', 'hut', ['masonry']))
    expect(run('flood', 'flood', 'wall', ['fire'])).toBeLessThan(run('flood', 'flood', 'hut', ['fire']))
  })
})

describe('the land', () => {
  it('spreads blight through the few percent of land that villages farm, mostly weakly and sometimes badly', () => {
    const outbreaks = (farmed: number): number[] => {
      const w = bareWorld(), force = new Map<number, number>()
      w.config.rates.hazards = 5
      // Damp, mild country with ordinary rain; nothing but pests can start here.
      season(w)
      for (let i = 0; i < 1600; i++) {
        season(w, () => { w.planet.temp.fill(1700); w.planet.moisture.fill(0.75); w.planet.farmed.fill(farmed); w.planet.forest.fill(0) })
        for (const h of w.hazards) if (h.kind === 'blight' && !force.has(h.id)) force.set(h.id, h.severity)
      }
      return [...force.values()]
    }
    const seen = outbreaks(0.05)
    expect(seen.length).toBeGreaterThan(5)
    expect(seen.filter((x) => x < 0.5).length).toBeGreaterThan(seen.length / 2)
    expect(Math.max(...seen)).toBeGreaterThan(0.6)
    expect(outbreaks(0)).toEqual([])
  })
  it('burns dry forest but not wet forest, and kills wildlife', () => {
    const burnt = (moisture: number): { cells: number; forest: number; deer: number } => {
      const w = bareWorld()
      w.planet.moisture.fill(moisture); w.planet.forest.fill(0.8); w.planet.temp.fill(2800); w.planet.stress.fill(0)
      w.config.rates.hazards = 60
      for (let i = 0; i < 4; i++) season(w)
      return { cells: w.planet.forest.filter((f) => f < 0.5).length, forest: w.planet.forest[first(w).cell]!, deer: w.species.must(1).pop[0]! }
    }
    const dry = burnt(0.08), wet = burnt(0.7)
    expect(dry.cells).toBeGreaterThan(3)
    expect(wet.cells).toBe(0)
    expect(dry.deer).toBeLessThan(wet.deer)
  })
  it('feeds an eruption chain: warning, eruption, dimmed sun, dead ground, then richer soil', () => {
    const w = bareWorld({ size: 80 })
    const p = w.planet, s = first(w)
    const vent = p.grid.neighbors[s.cell * 6]!
    p.volcanoes.push({ cell: vent, name: '', vigor: 1, lastEruptionTick: -40000 })
    w.rules.geologicalActivity = 4000
    season(w)
    w.config.rates.hazards = 0
    const warning = w.history.pending.find((e) => e.title.startsWith('Tremors and smoke'))!
    expect(warning).toBeDefined()
    expect(p.volcanoes[0]!.lastEruptionTick).toBe(-40000)
    const soil = p.soil.slice()
    for (let i = 0; i < 3; i++) season(w)
    const e = w.history.pending.find((x) => x.type === 'eruption' && x.causes.includes(warning.id))!
    expect(e.cause).toMatch(/\d+ years since the last eruption/)
    expect(w.climate.aerosol).toBeGreaterThan(0)
    expect(p.volcanoes[0]!.lastEruptionTick).toBe(e.tick)
    expect(p.forest[vent]).toBe(0)
    expect(p.soil[vent]!).toBeLessThan(soil[vent]! * 0.3)
    for (let i = 0; i < 12; i++) season(w)
    expect(p.grid.neighbors.subarray(vent * 6, vent * 6 + 6).some((c) => c >= 0 && p.soil[c]! > soil[c]!)).toBe(true)
  })
  it('lets warm sea drive a hurricane ashore, and cold sea let it die', () => {
    const reach = (temp: number): number => {
      const w = quiet()
      const p = w.planet
      // An ocean with land to its west: the trade winds carry the storm that way.
      const g = p.grid
      let from = 0, best = 9
      for (let c = 0; c < g.count; c++) {
        const land = g.lon[c]! < 0.3 && g.lon[c]! > -0.8 && g.lat[c]! > 0
        p.water[c] = land ? 0 : 1
        p.temp[c] = temp
        const d = Math.abs(g.lat[c]! - 0.2) + Math.abs(g.lon[c]! - 0.9)
        if (d < best) { best = d; from = c }
      }
      triggerHazard(context(w), 'hurricane', from, 0.4, 'Test')
      return w.hazards.all()[0]!.cells.filter((c) => p.water[c] === 0).length
    }
    expect(reach(3000)).toBeGreaterThan(reach(1500))
  })
  it('turns a strong offshore earthquake into a tsunami caused by it', () => {
    const w = quiet()
    const p = w.planet, s = first(w)
    p.elevation.fill(10)
    p.water.fill(1)
    p.water[s.cell] = 0
    const id = triggerHazard(context(w), 'earthquake', p.grid.neighbors[s.cell * 6]!, 0.9, 'Test break')
    const wave = w.history.pending.find((e) => e.type === 'tsunami')!
    expect(wave.causes).toContain(id)
    expect(wave.settlements).toContain(s.id)
    expect(died(w, 'drowning')).toBeGreaterThan(0)
  })
})

it('gives the same history for the same world', () => {
  const play = (): string => {
    const w = bareWorld({ seed: 'twice', size: 100 })
    w.config.rates.hazards = 30
    w.planet.stress.fill(160)
    for (let i = 0; i < 60; i++) season(w, (x) => { x.planet.rain.fill(i % 9 > 5 ? 90 : 220); x.planet.temp.fill(1500 + (i % 7) * 200) })
    return w.history.pending.map((e) => `${e.tick} ${e.title} ${e.description}`).join('\n') + w.people.count
  }
  const a = play()
  expect(a.length).toBeGreaterThan(200)
  expect(play()).toBe(a)
})
