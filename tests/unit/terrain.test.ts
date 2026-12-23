import { describe, expect, it } from 'vitest'
import { DEPOSIT_KINDS, ROCKS, WATER_OCEAN, WATER_SEA, type DepositKind } from '../../src/sim/constants.ts'
import { cellsWithin, getGrid } from '../../src/sim/core/grid.ts'
import { hashString, Rng } from '../../src/sim/core/rng.ts'
import { DEFAULT_RULES } from '../../src/sim/defaults.ts'
import type { PhysicalRules, Planet } from '../../src/sim/types.ts'
import { erode } from '../../src/sim/worldgen/erosion.ts'
import { chord, components } from '../../src/sim/worldgen/fields.ts'
import { floodSeas } from '../../src/sim/worldgen/hydro/water.ts'
import { Noise } from '../../src/sim/worldgen/noise.ts'
import { traceBorders } from '../../src/sim/worldgen/tectonics.ts'
import { generateTerrain, MAX_ELEVATION, MIN_ELEVATION, raiseTerrain } from '../../src/sim/worldgen/terrain.ts'
import { barePlanet } from '../helpers.ts'

const make = (seed: string, level = 4, rules: Partial<PhysicalRules> = {}): Planet => generateTerrain(level, new Rng(hashString(seed)), { ...DEFAULT_RULES, ...rules })
const worlds = Array.from({ length: 20 }, (_, i) => make(`terrain ${i}`))
const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length
const landOf = (p: Planet): number[] => Array.from(p.elevation.keys()).filter((c) => p.elevation[c]! > 0)
const cellsOf = (kind: DepositKind): { p: Planet; cell: number }[] => worlds.flatMap((p) => p.deposits.filter((d) => d.kind === kind).map((d) => ({ p, cell: d.cell })))
/** Share of a list of places whose rock is one of `rocks`. */
const onRock = (places: { p: Planet; cell: number }[], rocks: (typeof ROCKS)[number][]): number => mean(places.map(({ p, cell }) => (rocks.includes(ROCKS[p.rock[cell]!]!) ? 1 : 0)))
const allLand = worlds.flatMap((p) => landOf(p).map((cell) => ({ p, cell })))

describe('noise', () => {
  it('is seeded, bounded, centred and smooth', () => {
    const a = new Noise(new Rng(1)), b = new Noise(new Rng(1)), other = new Noise(new Rng(2))
    const r = new Rng(3)
    const values: number[] = []
    let differs = 0
    for (let i = 0; i < 4000; i++) {
      const x = r.range(-1, 1), y = r.range(-1, 1), z = r.range(-1, 1)
      const v = a.fbm(x, y, z, 3, 5), ridge = a.ridged(x, y, z, 3, 4)
      expect(v).toBe(b.fbm(x, y, z, 3, 5))
      expect(Math.abs(v)).toBeLessThanOrEqual(1)
      expect(ridge >= 0 && ridge <= 1).toBe(true)
      expect(Math.abs(a.at(x + 1e-4, y, z) - a.at(x, y, z))).toBeLessThan(1e-3)
      if (Math.abs(v - other.fbm(x, y, z, 3, 5)) > 0.01) differs++
      values.push(v)
    }
    expect(Math.abs(mean(values))).toBeLessThan(0.05)
    expect(differs).toBeGreaterThan(3500)
  })
})

describe('generateTerrain', () => {
  it('gives the same planet for the same seed', () => {
    expect(make('terrain 3')).toEqual(worlds[3])
  })

  it('gives clearly different planets for different seeds', () => {
    for (let i = 1; i < worlds.length; i++) {
      const a = worlds[i - 1]!.elevation, b = worlds[i]!.elevation
      let differs = 0
      for (let c = 0; c < a.length; c++) if (a[c]! > 0 !== b[c]! > 0) differs++
      expect(differs / a.length).toBeGreaterThan(0.2)
    }
  })

  it('keeps land share, heights and geography in range over 20 seeds', () => {
    const shares = worlds.map((p) => {
      const land = landOf(p)
      const sizes = components(p.grid, (c) => p.elevation[c]! > 0).map((x) => x.length).sort((a, b) => b - a)
      expect(sizes[0]! / land.length).toBeLessThan(0.75)
      expect(sizes.filter((s) => s > 0.01 * p.grid.count).length).toBeGreaterThanOrEqual(2)
      expect(sizes.length).toBeGreaterThanOrEqual(6)
      expect(p.elevation.every((e) => e !== 0 && e >= MIN_ELEVATION && e <= MAX_ELEVATION)).toBe(true)
      // Most land is low and most sea floor is deep.
      const heights = land.map((c) => p.elevation[c]!).sort((a, b) => a - b)
      const floor = Array.from(p.elevation).filter((e) => e < 0).sort((a, b) => a - b)
      expect(heights[heights.length >> 1]).toBeLessThan(1000)
      expect(heights.at(-1)).toBeGreaterThan(2500)
      expect(floor[floor.length >> 1]).toBeLessThan(-3000)
      expect(floor.filter((e) => e > -250).length / p.grid.count).toBeGreaterThan(0.02)
      expect(p.radiusKm >= 1000 && p.radiusKm <= 1400 && p.seaLevel === 0).toBe(true)
      return land.length / p.grid.count
    })
    expect(Math.min(...shares)).toBeGreaterThanOrEqual(0.25)
    expect(Math.max(...shares)).toBeLessThanOrEqual(0.45)
    expect(Math.max(...shares) - Math.min(...shares)).toBeGreaterThan(0.08)
  })

  it('shuts in at least one sea between its coasts, also where the first coastline had only oceans', () => {
    // The first good draft of each of these has open ocean on every side.
    for (const seed of ['s1', 's6', 's11', 's24', 's29']) {
      const p = make(seed, 5)
      floodSeas(p)
      expect(p.water.filter((x) => x === WATER_SEA).length / p.grid.count, seed).toBeGreaterThan(0.0025)
      expect(p.water.filter((x) => x === WATER_OCEAN).length / p.grid.count, seed).toBeGreaterThan(0.2)
    }
  }, 20_000)

  it('has 9 to 20 connected plates whose borders carry the stress and the mountains', () => {
    for (const p of worlds) {
      const plates = new Set(p.plate).size
      expect(plates >= 9 && plates <= 20).toBe(true)
      expect(components(p.grid, () => true, (a, b) => p.plate[a] === p.plate[b]).length).toBe(plates)
    }
    const strained = allLand.filter(({ p, cell }) => p.stress[cell]! > 110), quiet = allLand.filter(({ p, cell }) => p.stress[cell]! < 40)
    const height = (xs: typeof allLand): number => mean(xs.map(({ p, cell }) => p.elevation[cell]!))
    expect(height(strained)).toBeGreaterThan(1.3 * height(quiet))
  })

  it('works at the production grid within its time budget', () => {
    getGrid(6)
    // CPU time, so that other work on the machine does not count.
    const start = process.cpuUsage()
    const p = make('terrain 0', 6)
    const spent = process.cpuUsage(start)
    expect((spent.user + spent.system) / 1000).toBeLessThan(2500)
    const share = landOf(p).length / p.grid.count
    expect(share >= 0.25 && share <= 0.45).toBe(true)
    expect(components(p.grid, (c) => p.elevation[c]! > 0).length).toBeGreaterThan(20)
  }, 20_000)

  it('answers to physical rules: a dead interior has no volcanoes, weak gravity taller peaks', () => {
    for (const p of worlds) {
      expect(p.volcanoes.length).toBeGreaterThan(5)
      for (const v of p.volcanoes) expect(p.elevation[v.cell]! > 0 && v.name === '' && v.vigor > 0 && v.vigor <= 1 && v.lastEruptionTick < 0).toBe(true)
    }
    expect(make('terrain 1', 4, { geologicalActivity: 0 }).volcanoes).toEqual([])
    const upland = (gravity: number): number => mean(['a', 'b', 'c'].map((s) => { const p = make(s, 4, { gravity }); return mean(landOf(p).map((c) => p.elevation[c]!)) }))
    expect(upland(6)).toBeGreaterThan(1.1 * upland(15))
  })
})

describe('tectonics and erosion', () => {
  it('turns plate motion into closing borders ahead of a plate and opening ones behind it', () => {
    const g = getGrid(4)
    // Two halves split at x = 0. The x > 0 half turns about the north pole, so it closes in on one side and leaves on the other.
    const id = Uint8Array.from({ length: g.count }, (_, c) => (g.pos[c * 3]! > 0 ? 1 : 0))
    const spin = new Float64Array([0, 0, 0, 0, 0.8, 0])
    const b = traceBorders(g, { count: 2, id, spin, continental: [true, false], density: [0, 0.5] }, Float32Array.from(id, (i) => 1 - i))
    const near = b.cells.filter((c) => Math.abs(g.pos[c * 3 + 1]!) < 0.4)
    const front = near.filter((c) => g.pos[c * 3 + 2]! < 0), back = near.filter((c) => g.pos[c * 3 + 2]! > 0)
    const speeds = [mean(front.map((c) => b.closing[c]!)), mean(back.map((c) => b.closing[c]!))]
    expect(Math.min(...speeds)).toBeLessThan(-0.4)
    expect(Math.max(...speeds)).toBeGreaterThan(0.4)
    // The continental side always rides over the ocean floor.
    for (const c of b.cells) expect(b.rides[c]).toBe(id[c] === 0 ? 1 : 0)
  })

  it('wears a lone spike down and spreads the debris below it', () => {
    const g = getGrid(4)
    const height = new Float32Array(g.count).fill(-3000)
    const peak = 700
    for (const c of cellsWithin(g, peak, 3)) height[c] = 400 - 500 * chord(g, c, peak)
    height[peak] = 7000
    const foot = cellsWithin(g, peak, 1).slice(1)
    const before = mean(foot.map((c) => height[c]!))
    erode(g, height, 0, 85)
    expect(height[peak]).toBeLessThan(6000)
    expect(height[peak]).toBeGreaterThan(1000)
    expect(mean(foot.map((c) => height[c]!))).toBeGreaterThan(before)
  })
})

describe('deposits', () => {
  it('gives every planet every resource, hidden and on reachable ground', () => {
    for (const p of worlds) {
      const count = Object.fromEntries(DEPOSIT_KINDS.map((k) => [k, p.deposits.filter((d) => d.kind === k).length])) as Record<DepositKind, number>
      for (const k of DEPOSIT_KINDS) expect(count[k]).toBeGreaterThan(0)
      expect(Math.min(count.stone, count.clay)).toBeGreaterThan(1.5 * count.copper)
      expect(Math.max(count.tin, count.uranium, count.rare_earth)).toBeLessThan(count.iron / 2)
      for (const d of p.deposits) {
        expect(p.elevation[d.cell]!).toBeGreaterThan(d.kind === 'oil' ? -301 : 0)
        expect(d.initial >= 100 && d.remaining === d.initial && !d.discovered).toBe(true)
      }
      expect(new Set(p.deposits.all().map((d) => `${d.kind} ${d.cell}`)).size).toBe(p.deposits.size)
    }
  })

  it('follows the rock: arcs give copper and gold, chalk gives flint, basins give coal and salt', () => {
    const hard: (typeof ROCKS)[number][] = ['igneous', 'metamorphic', 'volcanic']
    const usual = onRock(allLand, hard)
    for (const kind of ['copper', 'gold'] as const) expect(onRock(cellsOf(kind), hard)).toBeGreaterThan(1.5 * usual)
    expect(onRock(cellsOf('flint'), ['limestone'])).toBeGreaterThan(0.6)
    for (const kind of ['coal', 'salt', 'oil'] as const) expect(onRock(cellsOf(kind), ['sedimentary', 'limestone'])).toBeGreaterThan(0.95)
  })

  it('makes tin clustered and riches uneven', () => {
    /** How much of the world's supply sites lie close to an average site. */
    const company = (kind: DepositKind): number => mean(worlds.flatMap((p) => {
      const at = p.deposits.filter((d) => d.kind === kind).map((d) => d.cell)
      return at.map((c) => at.filter((o) => chord(p.grid, c, o) < 0.35).length / at.length)
    }))
    expect(company('tin')).toBeGreaterThan(0.35)
    expect(company('tin')).toBeGreaterThan(3 * company('iron'))
    const sizes = worlds.flatMap((p) => p.deposits.filter((d) => d.kind === 'copper').map((d) => d.initial)).sort((a, b) => b - a)
    const total = sizes.reduce((a, b) => a + b, 0)
    expect(sizes.slice(0, Math.ceil(sizes.length / 10)).reduce((a, b) => a + b, 0) / total).toBeGreaterThan(0.3)
  })
})

describe('raiseTerrain', () => {
  it('lifts a smooth dome out of the sea and leaves the rest alone', () => {
    const p = barePlanet()
    const g = p.grid
    const cell = Array.from(p.elevation.keys()).find((c) => g.pos[c * 3 + 1]! < -0.7)!
    const before = p.elevation.slice()
    const changed = raiseTerrain(p, cell, 3, 4000)
    expect(p.elevation[cell]).toBe(before[cell]! + 4000)
    const rise = (ring: number): number => mean(cellsWithin(g, cell, ring).slice(ring ? cellsWithin(g, cell, ring - 1).length : 0).map((c) => p.elevation[c]! - before[c]!))
    expect(rise(1)).toBeLessThan(rise(0))
    expect(rise(2)).toBeLessThan(rise(1))
    expect(rise(3)).toBeLessThan(rise(2))
    expect(rise(3)).toBeGreaterThan(0)
    expect(rise(3)).toBeLessThan(1200)
    expect(new Set(changed)).toEqual(new Set(Array.from(before.keys()).filter((c) => p.elevation[c] !== before[c])))
  })

  it('digs as well and stays within the allowed heights', () => {
    const p = barePlanet()
    const cell = Array.from(p.elevation.keys()).find((c) => p.elevation[c]! > 0)!
    raiseTerrain(p, cell, 1, -1000)
    expect(p.elevation[cell]).toBeLessThan(0)
    raiseTerrain(p, cell, 1, 99_999)
    expect(p.elevation[cell]).toBe(MAX_ELEVATION)
    raiseTerrain(p, cell, 0, -99_999)
    expect(p.elevation[cell]).toBe(MIN_ELEVATION)
  })
})
