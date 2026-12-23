import { describe, expect, it } from 'vitest'
import { BIOMES, GOODS, TECH_INDEX, WATER_NONE } from '../../src/sim/constants.ts'
import { createContext } from '../../src/sim/engine.ts'
import { environmentSystem, globalWarming, naturalCycle, potentialBiome, rainRatio, seasonalRain, seasonalTemperature } from '../../src/sim/systems/environment.ts'
import type { SimContext, World } from '../../src/sim/types.ts'
import { bareWorld } from '../helpers.ts'

/** Runs only the environment, `each` before every season. */
function run(w: World, years: number, each?: (w: World) => void): SimContext {
  let ctx = createContext(w)
  for (let i = 0; i < years * 4; i++) {
    each?.(w)
    w.tick++
    ctx = createContext(w)
    environmentSystem.run!(ctx)
  }
  return ctx
}
const world = (seed = 'test'): World => { const w = bareWorld({ seed }); w.climate.cycleAmplitude = 0; return w }
const landOf = (w: World): number[] => [...w.planet.water.keys()].filter((c) => w.planet.water[c] === WATER_NONE)
const mean = (cells: number[], layer: ArrayLike<number>): number => cells.reduce((s, c) => s + layer[c]!, 0) / cells.length
const sine = (w: World, c: number): number => w.planet.grid.pos[c * 3 + 1]!
const seaside = (w: World): number => landOf(w).find((c) => [0, 1, 2, 3, 4, 5].some((k) => { const n = w.planet.grid.neighbors[c * 6 + k]!; return n >= 0 && w.planet.water[n] !== WATER_NONE }))!

describe('seasons and weather', () => {
  it('swings with the season, mirrored between the hemispheres, with snow in cold winters', () => {
    const w = world(), all = [...w.planet.water.keys()]
    const north = all.filter((c) => sine(w, c) > 0.7), south = all.filter((c) => sine(w, c) < -0.7), polar = landOf(w).filter((c) => sine(w, c) > 0.9)
    run(w, 1)
    const of = <T extends { season: number }>(rows: T[], season: number): T => rows.find((r) => r.season === season)!
    const bySeason = [0, 1, 2, 3].map(() => {
      const ctx = run(w, 0.25)
      return { season: ctx.season, north: mean(north, w.planet.temp) / 100, south: mean(south, w.planet.temp) / 100, snow: mean(polar, w.planet.snow) }
    })
    const summer = of(bySeason, 1), winter = of(bySeason, 3)
    expect(summer.north - winter.north).toBeGreaterThan(12)
    expect(winter.south - summer.south).toBeGreaterThan(12)
    expect(winter.snow).toBeGreaterThan(summer.snow + 60)
    expect(seasonalTemperature(w, north[0]!, 1)).toBeGreaterThan(seasonalTemperature(w, north[0]!, 3))
  })

  it('keeps every layer in range, is reproducible, and averages out to the normals', () => {
    const a = world('repeat'), b = world('repeat'), land = landOf(a)
    let ratio = 0
    run(a, 60, (w) => { if (w.tick > 401) for (const c of land) ratio += rainRatio(w, c) / land.length })
    run(b, 60)
    for (const layer of ['temp', 'rain', 'snow', 'moisture', 'vegetation', 'forest', 'soil'] as const) expect(a.planet[layer]).toEqual(b.planet[layer])
    expect(a.climate).toEqual(b.climate)
    expect(ratio / 239).toBeGreaterThan(0.85)
    expect(ratio / 239).toBeLessThan(1.15)
    for (const c of land) for (const layer of ['moisture', 'vegetation', 'forest', 'soil'] as const) {
      expect(a.planet[layer][c]).toBeGreaterThanOrEqual(0)
      expect(a.planet[layer][c]).toBeLessThanOrEqual(1)
    }
  })

  it('makes weather that neighbours share and that drains or fills the soil', () => {
    const w = world(), g = w.planet.grid, land = landOf(w)
    let near = 0, far = 0, wetGain = 0, dryGain = 0
    for (let i = 0; i < 80; i++) {
      const before = w.planet.moisture.slice()
      run(w, 0.25)
      const r = new Map(land.map((c) => [c, rainRatio(w, c)]))
      const ranked = [...land].sort((a, b) => r.get(a)! - r.get(b)!), k = Math.floor(land.length / 5)
      const gain = Float32Array.from(before, (m, c) => w.planet.moisture[c]! - m)
      dryGain += mean(ranked.slice(0, k), gain)
      wetGain += mean(ranked.slice(-k), gain)
      land.forEach((c, j) => {
        const n = g.neighbors[c * 6]!, o = land[(j + (land.length >> 1)) % land.length]!
        if (r.has(n)) near += Math.abs(r.get(c)! - r.get(n)!)
        far += Math.abs(r.get(c)! - r.get(o)!)
      })
    }
    expect(near).toBeLessThan(far * 0.5)
    expect(wetGain).toBeGreaterThan(dryGain)
  })

  it('rains on the sea as it does on land: with the season, and near normal over the years', () => {
    const w = world(), p = w.planet, sea = [...p.water.keys()].filter((c) => p.water[c] !== WATER_NONE)
    // Winter rain belt of the south, where summers are dry.
    const belt = sea.filter((c) => sine(w, c) < -0.5 && sine(w, c) > -0.65), bySeason = [0, 0, 0, 0]
    let ratio = 0
    run(w, 25, (x) => {
      if (x.tick === 400) return
      bySeason[x.tick % 4]! += mean(belt, p.rain)
      for (const c of sea) ratio += rainRatio(x, c) / sea.length
    })
    expect(ratio / 99).toBeGreaterThan(0.85)
    expect(ratio / 99).toBeLessThan(1.15)
    expect(bySeason[1]!).toBeGreaterThan(bySeason[3]! * 1.2)
  })

  it('applies rule changes on top of the normals, and volcanic haze only until it settles', () => {
    const plain = world(), hot = world(), hazy = world(), c = landOf(plain)[50]!
    hot.rules.temperatureOffset = 5
    hot.rules.rainfall = 0.5
    hot.rules.overrides.push({ rule: 'temperatureOffset', from: 0, to: 5, tick: 400, interventionId: 0 }, { rule: 'rainfall', from: 1, to: 0.5, tick: 400, interventionId: 0 })
    hazy.climate.aerosol = 10
    for (const w of [plain, hot, hazy]) run(w, 1)
    expect(globalWarming(hot) - globalWarming(plain)).toBeCloseTo(5, 1)
    expect(seasonalRain(hot, c, 1) / seasonalRain(plain, c, 1)).toBeCloseTo(0.55, 2)
    expect(mean(landOf(plain), hot.planet.temp) - mean(landOf(plain), plain.planet.temp)).toBeGreaterThan(350)
    expect(mean(landOf(plain), plain.planet.temp) - mean(landOf(plain), hazy.planet.temp)).toBeGreaterThan(50)
    run(hazy, 8)
    expect(hazy.climate.aerosol).toBe(0)
  })

  it('survives a dark, frozen, plantless planet without losing its numbers', () => {
    const w = world(), land = landOf(w)
    Object.assign(w.rules, { solarConstant: 0.7, axialTilt: 80, rainfall: 0.1, photosynthesis: 0 })
    w.rules.overrides.push({ rule: 'solarConstant', from: 1, to: 0.7, tick: 400, interventionId: 0 }, { rule: 'axialTilt', from: 23.5, to: 80, tick: 400, interventionId: 0 })
    run(w, 100)
    for (const layer of ['temp', 'rain', 'moisture', 'vegetation', 'forest', 'soil'] as const) expect(land.every((c) => Number.isFinite(w.planet[layer][c]!))).toBe(true)
    expect([w.climate.co2, w.climate.anomaly, w.climate.iceVolume, w.planet.seaLevel].every(Number.isFinite)).toBe(true)
    expect(mean(land, w.planet.vegetation)).toBeLessThan(0.01)
    expect(mean(land, w.planet.forest)).toBeLessThan(0.05)
  })
})

describe('land', () => {
  it('clearing a region releases carbon and dries it a little, and the trees return over decades', () => {
    const wild = world(), cleared = world()
    run(wild, 40)
    run(cleared, 40)
    const patch = landOf(cleared).filter((c) => cleared.planet.grid.pos[c * 3]! > 0.6 && Math.abs(sine(cleared, c)) < 0.6)
    for (const c of patch) cleared.planet.forest[c] = 0
    let rainWild = 0, rainCleared = 0
    for (let i = 0; i < 12; i++) {
      run(wild, 0.25)
      run(cleared, 0.25)
      rainWild += mean(patch, wild.planet.rain)
      rainCleared += mean(patch, cleared.planet.rain)
    }
    expect(rainCleared / rainWild).toBeLessThan(0.97)
    expect(rainCleared / rainWild).toBeGreaterThan(0.75)
    expect(cleared.climate.co2).toBeGreaterThan(wild.climate.co2 + 5)
    expect(cleared.climate.dynamics!.clearing).toBeGreaterThan(5)
    expect(mean(patch, cleared.planet.forest)).toBeLessThan(mean(patch, wild.planet.forest) * 0.3)
    run(wild, 60)
    run(cleared, 60)
    expect(mean(patch, cleared.planet.forest)).toBeGreaterThan(mean(patch, wild.planet.forest) * 0.75)
  })

  it('washes ploughed slopes away, spares level ground, and lets pollution fade after it hurt the plants', () => {
    const w = world(), land = landOf(w), steep = land[300]!, flat = land[600]!, foul = land[700]!, clean = world()
    for (let k = 0; k < 6; k++) w.planet.elevation[w.planet.grid.neighbors[steep * 6 + k]!] = 1500
    for (let k = 0; k < 6; k++) w.planet.elevation[w.planet.grid.neighbors[flat * 6 + k]!] = w.planet.elevation[flat]!
    w.planet.farmed[steep] = w.planet.farmed[flat] = 0.9
    const sea = w.planet.water.indexOf(1)
    w.planet.pollution[foul] = w.planet.pollution[sea] = 1
    const [s0, f0] = [w.planet.soil[steep]!, w.planet.soil[flat]!]
    run(w, 10)
    run(clean, 10)
    expect(w.planet.vegetation[foul]).toBeLessThan(clean.planet.vegetation[foul]! * 0.85)
    run(w, 70)
    expect(w.planet.soil[steep]! / s0).toBeLessThan(0.6)
    expect(w.planet.soil[flat]! / f0).toBeGreaterThan(0.9)
    expect(w.planet.pollution[foul]).toBeLessThan(0.06)
    expect(w.planet.pollution[sea]).toBeCloseTo(w.planet.pollution[foul]!)
  })
})

describe('climate', () => {
  it('coal burning raises CO2 and warmth past a threshold, recorded with its cause and the invention behind it', () => {
    const w = world(), natural = world()
    const invention = createContext(w).emit({ type: 'invention', importance: 3, title: 'Coal mining', description: 'Seams were opened.', cause: 'Wood ran short' })
    w.tech.first[TECH_INDEX.coal_mining] = { tick: w.tick, inventorId: 0, inventorName: '', settlementId: 1, civId: 0, how: '', eventId: invention }
    run(w, 90, () => { for (const s of w.settlements) s.consumed[GOODS.indexOf('coal')] = 6000 })
    run(natural, 90)
    expect(w.climate.co2).toBeGreaterThan(natural.climate.co2 + 80)
    expect(globalWarming(w)).toBeGreaterThan(globalWarming(natural) + 0.8)
    const e = w.history.landmarks.find((l) => l.type === 'climate_shift')!
    const full = w.history.recent.find((x) => x.id === e.id)!
    expect(full.title).toBe('The planet is 1 °C warmer than normal')
    expect(full.cause).toContain('Coal, oil and industry')
    expect(full.causes).toContain(invention)
    expect(w.history.recent.filter((x) => x.title === full.title)).toHaveLength(1)
    expect(natural.history.landmarks).toHaveLength(0)
  })

  it('melting ice raises the sea, moves the coast, and tells the drowned settlement to leave', () => {
    const w = world(), s = w.settlements.must(1), p = w.planet
    run(w, 1)
    p.settlementAt[s.cell] = 0
    s.cell = seaside(w)
    p.elevation[s.cell] = 1
    p.settlementAt[s.cell] = s.id
    w.climate.anomaly = 4
    p.seaLevel = 0.95
    const ice = w.climate.iceVolume
    const ctx = run(w, 20, () => { w.climate.co2 = 900 })
    expect(w.climate.iceVolume).toBeLessThan(ice)
    expect(p.seaLevel).toBeGreaterThan(1)
    expect(p.water[s.cell]).not.toBe(WATER_NONE)
    const flood = w.history.recent.filter((e) => e.type === 'flood')
    expect(flood).toHaveLength(1)
    expect(flood[0]!.settlements).toEqual([s.id])
    expect(ctx.signals.pushFactors.get(s.id)!.danger).toBeGreaterThan(0)
    expect(ctx.signals.hardship.get(s.id)).toBe(flood[0]!.id)
    expect(ctx.signals.pushFactors.has(2)).toBe(false)
  })

  it('a deep cold phase starts a glacial age: ice grows, the sea falls, and cold biomes spread', () => {
    const w = world(), land = landOf(w), warm = BIOMES.indexOf('temperate_forest')
    run(w, 70)
    const count = (): number => land.filter((c) => ['ice', 'tundra', 'boreal_forest', 'alpine'].includes(BIOMES[w.planet.biome[c]!]!)).length
    const before = count(), sea = w.planet.seaLevel
    w.climate.cycleAmplitude = 5
    w.climate.cyclePhase = 0.72
    run(w, 250)
    expect(naturalCycle(w)).toBeLessThan(-4)
    expect(w.climate.iceVolume).toBeGreaterThan(1.05)
    expect(w.planet.seaLevel).toBeLessThan(sea - 3)
    const onset = w.history.recent.filter((e) => e.title === 'A glacial age begins')
    expect(onset).toHaveLength(1)
    expect(onset[0]!.cause).toContain('natural climate cycle')
    expect(count()).toBeGreaterThan(before * 1.15)
    expect(land.filter((c) => w.planet.biome[c] === warm).every((c) => seasonalTemperature(w, c, 1) > 5)).toBe(true)
    expect(BIOMES).toContain(potentialBiome(w, land[0]!))
  })
})
