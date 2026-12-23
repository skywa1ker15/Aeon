import { describe, expect, it } from 'vitest'
import { BIOMES, TECH_INDEX, type Biome } from '../../src/sim/constants.ts'
import { bitSet } from '../../src/sim/core/bitset.ts'
import { hashInts, hashString, Rng } from '../../src/sim/core/rng.ts'
import { EntityTable } from '../../src/sim/core/table.ts'
import { emitEvent, addConsequence } from '../../src/sim/history/log.ts'
import { createSpecies, dangerAt, ecologySystem, gameAt, harvestGame, seedWildlife } from '../../src/sim/systems/ecology.ts'
import { STREAM, SWING, TEMP } from '../../src/sim/systems/ecology/regions.ts'
import { observe } from '../../src/sim/systems/disasters/weather.ts'
import { environmentSystem } from '../../src/sim/systems/environment.ts'
import type { SimContext, Species, World } from '../../src/sim/types.ts'
import { bareWorld } from '../helpers.ts'

/** Vegetation and forest per habitat of the test planet. */
const GREEN: Partial<Record<Biome, [number, number]>> = {
  tundra: [0.25, 0], boreal_forest: [0.5, 0.75], temperate_forest: [0.7, 0.7], grassland: [0.6, 0.05], shrubland: [0.4, 0.1], savanna: [0.55, 0.15], tropical_forest: [0.9, 0.9],
}
/** Two continents with climate belts, cut into regions of up to 30 cells, and wildlife. */
function wildWorld(seed = 'wild'): World {
  const w = bareWorld({ seed, size: 20 })
  const p = w.planet, g = p.grid
  w.species = new EntityTable()
  p.features = []
  for (let c = 0; c < g.count; c++) {
    const x = g.pos[c * 3]!, y = g.pos[c * 3 + 1]!, lat = Math.abs(y) * 90
    const land = (x > 0.35 && Math.abs(y) < 0.93) || (x < -0.55 && Math.abs(y) < 0.8)
    const biome: Biome = !land ? (Math.abs(x) < 0.5 && Math.abs(y) < 0.9 && x > 0 ? 'shallow_sea' : 'ocean')
      : lat > 70 ? 'tundra' : lat > 55 ? 'boreal_forest' : lat > 35 ? (g.pos[c * 3 + 2]! > 0 ? 'temperate_forest' : 'grassland') : lat > 22 ? 'shrubland' : lat > 10 ? 'savanna' : 'tropical_forest'
    p.water[c] = land ? 0 : 1
    p.elevation[c] = land ? 200 : -900
    p.biome[c] = BIOMES.indexOf(biome)
    p.tempMean[c] = p.temp[c] = Math.round((28 - 0.42 * lat) * 100)
    p.tempSwing[c] = Math.round((land ? 2 + 0.16 * lat : 2 + 0.04 * lat) * 100)
    p.vegetation[c] = GREEN[biome]?.[0] ?? 0
    p.forest[c] = GREEN[biome]?.[1] ?? 0
    p.river[c] = land && c % 6 === 0 ? 4 : 0
  }
  p.regions = []
  p.region.fill(0xffff)
  for (let start = 0; start < g.count; start++) {
    if (p.region[start] !== 0xffff) continue
    const index = p.regions.length, cells = [start]
    p.region[start] = index
    for (let k = 0; k < cells.length; k++) for (let j = 0; j < 6; j++) {
      const n = g.neighbors[cells[k]! * 6 + j]!
      if (n < 0 || cells.length >= 30 || p.region[n] !== 0xffff || p.biome[n] !== p.biome[start]) continue
      p.region[n] = index
      cells.push(n)
    }
    p.regions.push({ index, cells, neighbors: [], biome: BIOMES[p.biome[start]!]!, marine: p.water[start] !== 0, habitat: 1 })
  }
  for (const r of p.regions) {
    const near = new Set<number>()
    for (const c of r.cells) for (let j = 0; j < 6; j++) { const n = g.neighbors[c * 6 + j]!; if (n >= 0 && p.region[n] !== r.index) near.add(p.region[n]!) }
    r.neighbors = [...near].sort((a, b) => a - b)
  }
  seedWildlife(w, new Rng(w.meta.seedHash))
  return w
}

/** The parts of the engine's context that ecology uses, so that no other system is loaded. */
function context(w: World): SimContext {
  return {
    w, tick: w.tick, year: Math.floor(w.tick / 4), season: w.tick % 4, dt: 0.25,
    rng: (key: string) => new Rng(hashInts(w.meta.seedHash, hashString(key), w.tick)),
    emit: (e: Parameters<typeof emitEvent>[1]) => emitEvent(w, e),
    consequence: (id: number, text: string) => addConsequence(w, id, text),
    settlements: () => w.settlements.filter((s) => s.endedTick < 0),
    residents: (id: number) => Array.from({ length: w.people.count }, (_, r) => r).filter((r) => w.people.settlement[r] === id),
    signals: { hardship: new Map(), pushFactors: new Map() },
  } as unknown as SimContext
}
function run(w: World, years: number, each?: (ctx: SimContext) => void): void {
  for (let k = 0; k < years * 4; k++) {
    w.tick++
    const ctx = context(w)
    ecologySystem.run!(ctx)
    each?.(ctx)
  }
}
const total = (s: Species): number => s.pop.reduce((a, b) => a + b, 0)
const living = (w: World): Species[] => w.species.filter((s) => s.extinctTick < 0)
const biomass = (w: World, guilds: string[], region: number): number => living(w).filter((s) => guilds.includes(s.guild)).reduce((a, s) => a + s.pop[region]! * s.bodyMassKg, 0)
/** The land region with the most large plant eaters. */
const richest = (w: World): number => w.planet.regions.filter((r) => !r.marine && r.cells.length >= 20).map((r) => r.index)
  .reduce((a, b) => (biomass(w, ['grazer', 'browser'], b) > biomass(w, ['grazer', 'browser'], a) ? b : a))

describe('ecology', () => {
  it('lets people tame the kinds that live around them once they know how, and says who did it', () => {
    const w = wildWorld('tame')
    const region = richest(w), cell = w.planet.regions[region]!.cells[0]!
    const s = w.settlements.must(1)
    w.planet.settlementAt[s.cell] = 0
    s.cell = cell
    w.planet.settlementAt[cell] = s.id
    const herds = w.species.filter((x) => x.domesticable && x.guild !== 'predator' && x.pop[region]! > 10)
    expect(herds.length).toBeGreaterThan(0)
    const tamed = (): Species[] => w.species.filter((x) => x.domesticatedTick >= 0)
    run(w, 3)
    expect(tamed()).toEqual([])
    bitSet(s.known, TECH_INDEX.animal_husbandry)
    run(w, 2)
    expect(tamed()).toHaveLength(1)
    const [x] = tamed(), e = w.history.pending.find((o) => o.type === 'domestication')!
    expect(herds.map((o) => o.id)).toContain(x!.id)
    expect(e.data['species']).toBe(x!.id)
    expect(e.title).toContain(w.people.fullName(w.people.row(e.people[0]!)))
    expect(e.settlements).toEqual([s.id])
    // Further kinds take generations, and wolves are not herd animals.
    expect(x!.guild).not.toBe('predator')
  })
  it('starts with a complete, named and linked food web on every seed', () => {
    for (const seed of ['one', 'two', 'three']) {
      const w = wildWorld(seed), all = w.species.all()
      expect(all.length).toBeGreaterThanOrEqual(26)
      expect(all.length).toBeLessThanOrEqual(40)
      expect(new Set(all.map((s) => s.name)).size).toBe(all.length)
      const guilds = new Set(all.map((s) => s.guild))
      for (const g of ['grazer', 'browser', 'omnivore', 'predator', 'apex', 'scavenger', 'decomposer', 'small_mammal', 'bird', 'fish', 'plankton', 'insect']) expect(guilds, `${seed} ${g}`).toContain(g)
      expect(all.filter((s) => s.domesticable && s.guild !== 'predator').length).toBeGreaterThanOrEqual(2)
      for (const s of all) {
        expect(total(s)).toBeGreaterThan(0)
        expect(s.tempMax).toBeGreaterThan(s.tempMin)
        if (['predator', 'apex', 'scavenger', 'sea_mammal'].includes(s.guild)) expect(s.prey.length, s.name).toBeGreaterThan(0)
        for (const id of s.prey) {
          const prey = w.species.must(id)
          expect(prey.marine).toBe(s.marine)
          expect(prey.biomes.some((b) => s.biomes.includes(b))).toBe(true)
        }
        for (const r of w.planet.regions) if (r.marine !== s.marine) expect(s.pop[r.index]).toBe(0)
      }
      // Heavier animals breed more slowly.
      const deer = all.filter((s) => s.guild === 'grazer' || s.guild === 'browser').sort((a, b) => a.bodyMassKg - b.bodyMassKg)
      expect(deer[0]!.growth).toBeGreaterThan(deer.at(-1)!.growth)
    }
  })

  it('stays stable, finite and deterministic over centuries without people', () => {
    const w = wildWorld(), twin = wildWorld()
    const before = w.species.all().map(total)
    run(w, 250)
    run(twin, 250)
    w.species.all().forEach((s, i) => {
      for (const n of s.pop) expect(Number.isFinite(n) && n >= 0).toBe(true)
      expect(total(s)).toBeLessThan(before[i]! * 4)
      expect(twin.species.all()[i]!.pop).toEqual(s.pop)
    })
    expect(w.species.filter((s) => s.extinctTick >= 0).length).toBeLessThanOrEqual(1)
    for (const r of w.planet.regions) expect(r.habitat).toBeGreaterThan(0.95)
  })

  it('takes real animals for the food it hands out, and never more than there is', () => {
    const w = wildWorld()
    const cell = w.planet.regions[richest(w)]!.cells[0]!
    const there = gameAt(w, cell, false)
    expect(there).toBeGreaterThan(50)
    const kg = (): number => living(w).reduce((a, s) => a + total(s) * s.bodyMassKg * (s.marine || s.guild === 'insect' || s.guild === 'decomposer' ? 0 : 1), 0)
    const before = kg()
    const got = harvestGame(context(w), cell, false, 30)
    expect(got).toBeCloseTo(30, 5)
    // 40 kg of meat per person-season, half of each carcass edible.
    expect(before - kg()).toBeGreaterThan(30 * 80 * 0.9)
    expect(before - kg()).toBeLessThan(30 * 80 * 1.1)
    expect(harvestGame(context(w), cell, false, 1e9)).toBeLessThanOrEqual(there)
    const coast = w.planet.regions.find((r) => r.biome === 'shallow_sea' && r.cells.length >= 20)!.cells[5]!
    expect(gameAt(w, coast, true)).toBeGreaterThan(20)
    const offshore = w.planet.regions.filter((r) => r.biome === 'ocean').flatMap((r) => r.cells).find((c) => [...w.planet.grid.neighbors.slice(c * 6, c * 6 + 6)].every((n) => n < 0 || w.planet.water[n] === 1))!
    expect(gameAt(w, offshore, false)).toBe(0)
  })

  it('lets sustained overhunting exterminate big slow species while quick breeders survive, and says why', () => {
    const w = wildWorld()
    const giant = living(w).filter((s) => s.guild === 'grazer' || s.guild === 'browser').reduce((a, b) => (b.bodyMassKg > a.bodyMassKg ? b : a))
    const hunted = w.planet.regions.filter((r) => giant.pop[r.index]! > 0)
    const quick = living(w).filter((s) => s.guild === 'small_mammal')
    run(w, 160, (ctx) => { for (const r of w.planet.regions) if (!r.marine) for (let k = 0; k < r.cells.length; k += 5) harvestGame(ctx, r.cells[k]!, false, 1e6) })
    expect(hunted.length).toBeGreaterThan(0)
    expect(total(giant)).toBe(0)
    expect(giant.extinctTick).toBeGreaterThan(0)
    const event = w.history.pending.find((e) => e.type === 'species_extinct' && e.data['species'] === giant.id)!
    expect(event.cause).toContain('people killed')
    expect(quick.some((s) => s.extinctTick < 0 && total(s) > 1000)).toBe(true)
  })

  it('turns farmland into lost habitat, and gives it back when the fields are left', () => {
    const w = wildWorld()
    const r = richest(w), region = w.planet.regions[r]!
    w.settlements.all()[0]!.cell = region.cells[0]!
    const before = biomass(w, ['grazer', 'browser'], r)
    for (const c of region.cells) { w.planet.farmed[c] = 0.8; w.planet.forest[c]! *= 0.2 }
    run(w, 40)
    expect(region.habitat).toBeLessThan(0.45)
    expect(biomass(w, ['grazer', 'browser'], r)).toBeLessThan(before * 0.6)
    const lost = w.history.pending.find((e) => e.type === 'habitat_loss')!
    expect(lost.cause).toMatch(/fields now cover \d+ percent/)
    expect(lost.settlements).toContain(w.settlements.all()[0]!.id)
    for (const c of region.cells) { w.planet.farmed[c] = 0; w.planet.forest[c]! *= 5 }
    run(w, 80)
    const back = w.history.pending.find((e) => e.type === 'ecosystem_recovery')!
    expect(back.causes).toEqual([lost.id])
    expect(lost.consequences.length).toBe(1)
    expect(biomass(w, ['grazer', 'browser'], r)).toBeGreaterThan(before * 0.6)
  })

  it('loses a sea to the waste that rivers carry into it, and names the pollution as the cause', () => {
    const w = wildWorld(), p = w.planet
    const bay = p.regions.filter((r) => r.marine && r.cells.length >= 20)[0]!
    // A few filthy river mouths decide it, wherever in the sea they lie.
    run(w, 4, () => { for (const c of bay.cells) p.pollution[c] = 0 })
    expect(bay.habitat).toBeGreaterThan(0.95)
    run(w, 30, () => { bay.cells.forEach((c, i) => { p.pollution[c] = i % 10 < 7 ? 1 : 0 }) })
    expect(bay.habitat).toBeLessThan(0.5)
    const lost = w.history.pending.find((e) => e.type === 'habitat_loss' && e.data['region'] === bay.index)!
    expect(lost.cause).toMatch(/pollution fouls the water at 70 percent/)
  })

  it('passes a drought up the food web: less green, fewer grazers, then fewer hunters', () => {
    const w = wildWorld(), calm = wildWorld()
    const r = richest(w)
    // The whole continent dries, so nothing can wander in from greener country.
    for (let c = 0; c < w.planet.grid.count; c++) w.planet.vegetation[c]! *= 0.35
    run(w, 25)
    run(calm, 25)
    expect(biomass(w, ['grazer'], r)).toBeLessThan(biomass(calm, ['grazer'], r) * 0.75)
    expect(biomass(w, ['predator', 'apex'], r)).toBeLessThan(biomass(calm, ['predator', 'apex'], r) * 0.85)
  })

  it('passes the number of herds down to the plants: too many strip the land, and without hunters they thin it', () => {
    const plants = (edit: (s: Species) => void): [soon: number, later: number] => {
      const w = wildWorld('graze'), p = w.planet
      w.climate.cycleAmplitude = 0
      const step = (years: number): void => { for (let k = 0; k < years * 4; k++) { w.tick++; environmentSystem.run!(context(w)); ecologySystem.run!(context(w)) } }
      const open = p.regions.filter((r) => ['grassland', 'savanna', 'shrubland'].includes(r.biome)).flatMap((r) => r.cells)
      const green = (): number => open.reduce((a, c) => a + p.vegetation[c]!, 0) / open.length
      step(3)
      for (const s of living(w)) edit(s)
      step(3)
      const soon = green()
      step(30)
      return [soon, green()]
    }
    const herds = ['grazer', 'browser'], usual = plants(() => {})
    const crowded = plants((s) => { if (herds.includes(s.guild)) s.pop = s.pop.map((n) => n * 5) })
    const none = plants((s) => { if (herds.includes(s.guild)) s.pop.fill(0) })
    const unhunted = plants((s) => { if (s.guild === 'predator' || s.guild === 'apex') s.pop.fill(0) })
    expect(crowded[0]).toBeLessThan(usual[0] * 0.85)
    // Starving herds shrink, and the land recovers.
    expect(crowded[1]).toBeGreaterThan(usual[1] * 0.95)
    expect(none[1]).toBeGreaterThan(usual[1] * 1.01)
    expect(unhunted[1]).toBeLessThan(usual[1])
  })

  it('judges wild country by the seasons and rivers it has now, not by those it was made with', () => {
    const w = wildWorld()
    run(w, 1)
    const r = w.planet.regions[richest(w)]!, swing = r.eco![SWING]!, streams = r.eco![STREAM]!
    expect(streams).toBeGreaterThan(0.1)
    w.rules.overrides.push({ rule: 'axialTilt', from: w.rules.axialTilt, to: 60, tick: w.tick, interventionId: 0 })
    w.rules.axialTilt = 60
    observe(w).record.flow!.fill(0.05)
    run(w, 2)
    expect(r.eco![SWING]!).toBeGreaterThan(swing * 1.8)
    expect(r.eco![STREAM]!).toBeLessThan(streams * 0.5)
  })

  it('pushes cold country species toward extinction when the planet warms', () => {
    const w = wildWorld()
    const p = w.planet
    const coldest = living(w).filter((s) => !s.marine && s.bodyMassKg > 1).reduce((a, b) => (b.tempMax < a.tempMax ? b : a))
    const before = total(coldest)
    for (let c = 0; c < p.grid.count; c++) p.temp[c]! += 1800
    run(w, 200)
    expect(total(coldest)).toBeLessThan(before * 0.2)
    const gone = w.history.pending.filter((e) => e.type === 'species_extinct')
    expect(gone.length).toBeGreaterThan(0)
    expect(gone.some((e) => /seasons moved outside|prey/.test(e.cause))).toBe(true)
  })

  it('moves travelling herds out of hard winters and back again', () => {
    const w = wildWorld(), p = w.planet
    const winter = (r: number): number => p.regions[r]!.eco![TEMP]! - p.regions[r]!.eco![SWING]!
    const herd = living(w).find((s) => s.guild === 'grazer')!
    Object.assign(herd, { mobility: 0.95, biomes: ['grassland', 'shrubland', 'boreal_forest', 'temperate_forest'] })
    const range = p.regions.filter((r) => herd.biomes.includes(r.biome)).map((r) => r.index)
    const coldest = range.reduce((a, b) => (winter(b) < winter(a) ? b : a))
    herd.tempMin = winter(coldest) - 3
    herd.tempMax = 45
    for (const r of range) herd.pop[r] = 5000
    const normal = p.temp.slice(), seen = [0, 0, 0, 0]
    run(w, 6, (ctx) => {
      seen[ctx.season]! += herd.pop[coldest]!
      // Next season's weather: season 3 is winter, season 1 summer.
      const next = (ctx.season + 1) % 4
      for (let c = 0; c < p.grid.count; c++) p.temp[c] = normal[c]! + (next === 3 ? -1 : next === 1 ? 1 : 0) * p.tempSwing[c]!
    })
    expect(seen[3]!).toBeGreaterThan(0)
    expect(seen[3]!).toBeLessThan(seen[1]! * 0.85)
  })

  it('makes a new species of a long-isolated population without adding animals', () => {
    const w = wildWorld()
    run(w, 10)
    const apart = living(w).filter((s) => s.isolated)
    expect(apart.length).toBeGreaterThan(0)
    // Let the separation be 60,000 years old, and lineages change quickly.
    for (const s of apart) s.isolated!.sinceTick -= 240_000
    w.config.rates.mutation = 60
    const sizes = new Map<number, number>()
    let child: Species | undefined, sum = 0
    run(w, 10, () => {
      if (!child) {
        child = w.species.find((s) => s.parentId > 0)
        if (child) sum = total(child) + total(w.species.must(child.parentId))
        else for (const s of apart) sizes.set(s.id, total(s))
      }
    })
    const parent = w.species.must(child!.parentId)
    // One season's ordinary change aside, parent and child share the animals there were.
    expect(sum / sizes.get(parent.id)!).toBeCloseTo(1, 1)
    expect(total(child!)).toBeGreaterThan(100)
    const event = w.history.pending.find((e) => e.type === 'species_emerged' && e.data['species'] === child!.id)!
    expect(event.cause).toContain('years of isolation')
    expect(event.description).toContain(parent.name)
  })

  it('adds species on request where they can live, wired into the food web', () => {
    const w = wildWorld()
    const sea = w.planet.regions.find((r) => r.marine)!
    const hunter = createSpecies(w, new Rng(9), { guild: 'apex', regionIndex: sea.index, count: 500, name: 'Red terror' })
    expect(hunter.name).toBe('Red terror')
    expect(total(hunter)).toBe(500)
    expect(w.planet.regions[hunter.pop.findIndex((n) => n > 0)]!.marine).toBe(false)
    expect(hunter.prey.length).toBeGreaterThan(0)
    const wolf = living(w).find((s) => s.guild === 'predator' && s.prey.some((id) => w.species.must(id).guild === 'grazer'))!
    const prey = w.species.must(wolf.prey.find((id) => w.species.must(id).guild === 'grazer')!)
    const cousin = createSpecies(w, new Rng(10), { regionIndex: prey.pop.indexOf(Math.max(...prey.pop)), count: 900, parentId: prey.id })
    expect(cousin.parentId).toBe(prey.id)
    expect(cousin.guild).toBe('grazer')
    expect(wolf.prey).toContain(cousin.id)
  })

  it('rates wild country with hunters as dangerous and water or empty land as safe', () => {
    const w = wildWorld()
    const r = richest(w), cell = w.planet.regions[r]!.cells[0]!
    const risk = dangerAt(w, cell)
    expect(risk).toBeGreaterThan(0)
    expect(risk).toBeLessThan(1)
    for (const s of living(w)) if (s.guild === 'predator' || s.guild === 'apex') s.pop[r]! *= 4
    expect(dangerAt(w, cell)).toBeGreaterThan(risk)
    for (const s of living(w)) s.pop[r] = 0
    expect(dangerAt(w, cell)).toBe(0)
    expect(dangerAt(w, w.planet.regions.find((x) => x.marine)!.cells[0]!)).toBe(0)
  })
})
