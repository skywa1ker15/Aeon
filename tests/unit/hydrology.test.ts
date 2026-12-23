import { describe, expect, it } from 'vitest'
import { BIOMES, WATER_LAKE, WATER_NONE, WATER_OCEAN, WATER_SEA } from '../../src/sim/constants.ts'
import { cellsWithin, eachNeighbor, nearestCell } from '../../src/sim/core/grid.ts'
import { Rng } from '../../src/sim/core/rng.ts'
import { DEFAULT_RULES } from '../../src/sim/defaults.ts'
import type { PhysicalRules, Planet, World } from '../../src/sim/types.ts'
import { assignBiomes, buildRegions, computeClimateNormals, refreshWater, reshapeAfterTerrainChange, routeRivers, soilAt } from '../../src/sim/worldgen/hydrology.ts'
import { barePlanet, bareWorld } from '../helpers.ts'

const DEG = 180 / Math.PI
/** Degrees north and east, with east to the right when north is up. */
const north = (p: Planet, c: number): number => p.grid.lat[c]! * DEG
const eastern = (p: Planet, c: number): number => -p.grid.lon[c]! * DEG
const cellAt = (p: Planet, lat: number, east: number): number => {
  const a = lat / DEG, b = -east / DEG
  return nearestCell(p.grid, Math.cos(a) * Math.cos(b), Math.sin(a), Math.cos(a) * Math.sin(b))
}
/** A dry, featureless planet shaped by a height function. */
function sculpt(height: (lat: number, east: number, c: number) => number, level = 5): Planet {
  const p = barePlanet(level)
  p.water.fill(0)
  p.regions = []
  for (let c = 0; c < p.grid.count; c++) p.elevation[c] = Math.round(height(north(p, c), eastern(p, c), c))
  return p
}
function develop(p: Planet, rules: PhysicalRules = DEFAULT_RULES): Planet {
  refreshWater(p)
  computeClimateNormals(p, rules, new Rng(7).fork('climate'))
  routeRivers(p)
  assignBiomes(p)
  buildRegions(p, new Rng(7).fork('regions'))
  return p
}
const bump = (d: number): number => Math.max(0, 1 - d * d)
/** Two gently domed continents: one across the equator with a bowl in its rainy east, one in the northern westerlies with a range along its west. */
const twoLands = (ridge: number, bowl = 0) => (lat: number, east: number): number => {
  const south = bump(Math.hypot((lat + 3) / 38, east / 48)), far = bump(Math.hypot((lat - 48) / 22, (east - 125) / 45))
  let h = Math.max(south, far) > 0 ? 30 + 900 * Math.max(south, far) : -3000
  if (south > 0) h += bowl * bump(Math.hypot((lat + 2) / 8, (east - 33) / 8))
  if (far > 0) h += ridge * bump((east - 92) / 8)
  return h
}
/** Land on the ocean side of the northern range, and behind it. */
const front = (p: Planet) => (c: number): boolean => p.water[c] === WATER_NONE && Math.abs(north(p, c) - 48) < 7 && eastern(p, c) > 82 && eastern(p, c) < 91
const lee = (p: Planet) => (c: number): boolean => p.water[c] === WATER_NONE && Math.abs(north(p, c) - 48) < 7 && eastern(p, c) > 101 && eastern(p, c) < 118
const mean = (p: Planet, layer: ArrayLike<number>, pick: (c: number) => boolean): number => {
  let sum = 0, n = 0
  for (let c = 0; c < p.grid.count; c++) if (pick(c)) { sum += layer[c]!; n++ }
  return sum / n
}
/** Follows the water; returns the last cell, or -2 if it runs in a circle. */
const outlet = (p: Planet, from: number): number => {
  let c = from
  for (let i = 0; i <= p.grid.count; i++) { if (p.downstream[c]! < 0) return c; c = p.downstream[c]! }
  return -2
}

describe('seas', () => {
  it('fills basins below sea level and separates enclosed seas from the ocean', () => {
    const p = sculpt((lat, east) => (Math.hypot((lat - 40) / 14, east / 14) < 1 ? -900 : Math.hypot((lat - 30) / 45, east / 50) < 1 ? 200 : -3000))
    refreshWater(p)
    expect(p.water[cellAt(p, 40, 0)]).toBe(WATER_SEA)
    expect(p.water[cellAt(p, -40, 180)]).toBe(WATER_OCEAN)
    expect(p.water[cellAt(p, 40, 25)]).toBe(WATER_NONE)
  })
  it('moves the shore with sea level, keeps lakes, and never floods a dry basin the sea cannot reach', () => {
    const p = develop(sculpt(twoLands(0, -420)))
    const lakes = Array.from(p.water.keys()).filter((c) => p.water[c] === WATER_LAKE)
    expect(lakes.length).toBeGreaterThan(0)
    expect(refreshWater(p)).toEqual([])
    const inland = cellAt(p, 12, 0)
    p.elevation[inland] = 5
    p.seaLevel = 120
    const drowned = refreshWater(p)
    expect(drowned.length).toBeGreaterThan(20)
    for (const c of drowned) { expect(p.water[c]).toBe(WATER_OCEAN); expect(p.river[c]).toBe(0); expect(BIOMES[p.biome[c]!]).toMatch(/shallow_sea|ocean|ice/) }
    for (const c of lakes) expect(p.water[c]).toBe(WATER_LAKE)
    expect(p.water[inland]).toBe(WATER_NONE)
    p.seaLevel = 0
    expect(refreshWater(p).sort((a, b) => a - b)).toEqual(drowned.sort((a, b) => a - b))
    for (const c of drowned) expect(p.water[outlet(p, c)]).toBe(WATER_OCEAN)
    for (const r of p.regions) for (const c of r.cells) expect(p.region[c]).toBe(r.index)
  })
})

describe('climate normals', () => {
  it('follows sunlight: warm equator, cold poles, no seasons without tilt, a hotter world under a brighter sun', () => {
    const p = develop(sculpt(twoLands(0)))
    const sea = (lo: number, hi: number) => (c: number) => p.water[c] !== WATER_NONE && Math.abs(north(p, c)) >= lo && Math.abs(north(p, c)) < hi
    const equator = mean(p, p.tempMean, sea(0, 10)) / 100, middle = mean(p, p.tempMean, sea(40, 50)) / 100, pole = mean(p, p.tempMean, sea(75, 91)) / 100
    expect(equator).toBeGreaterThan(23); expect(equator).toBeLessThan(32)
    expect(middle).toBeGreaterThan(4); expect(middle).toBeLessThan(16)
    expect(pole).toBeLessThan(-8)
    const inner = cellAt(p, 48, 125), open = cellAt(p, 48, -100)
    expect(p.tempSwing[inner]!).toBeGreaterThan(p.tempSwing[open]! * 1.7)
    const upright = develop(sculpt(twoLands(0)), { ...DEFAULT_RULES, axialTilt: 0 }), bright = develop(sculpt(twoLands(0)), { ...DEFAULT_RULES, solarConstant: 1.05 })
    expect(Math.max(...upright.tempSwing)).toBeLessThan(150)
    expect(mean(bright, bright.tempMean, () => true) - mean(p, p.tempMean, () => true)).toBeGreaterThan(300)
  })
  it('a range across the westerlies takes the rain from the land behind it', () => {
    const flat = develop(sculpt(twoLands(0))), high = develop(sculpt(twoLands(3800)))
    expect(mean(high, high.precip, front(high))).toBeGreaterThan(2 * mean(high, high.precip, lee(high)))
    expect(mean(high, high.precip, lee(high))).toBeLessThan(0.75 * mean(flat, flat.precip, lee(flat)))
    expect(mean(high, high.moisture, lee(high))).toBeLessThan(mean(flat, flat.moisture, lee(flat)))
    expect(mean(high, high.vegetation, lee(high))).toBeLessThan(mean(flat, flat.vegetation, lee(flat)))
  })
})

describe('rivers and lakes', () => {
  it('leads every drop to a sea, a lake or a dry end, gathering water on the way', () => {
    const p = develop(sculpt((lat, east, c) => twoLands(2500, -420)(lat, east) + ((c * 7919) % 97)))
    let rivers = 0
    for (let c = 0; c < p.grid.count; c++) {
      if (p.water[c] !== WATER_NONE) { expect(p.river[c]).toBe(0); continue }
      expect(outlet(p, c)).toBeGreaterThanOrEqual(0)
      let up = 0
      eachNeighbor(p.grid, c, (n) => { if (p.downstream[n] === c) up += p.river[n]! })
      if (p.river[c] === 0) continue // a stream may die in the desert
      expect(p.river[c]!).toBeGreaterThanOrEqual(up * 0.45)
      rivers++
    }
    expect(rivers).toBeGreaterThan(100)
    expect(Math.max(...p.river)).toBeGreaterThan(20)
  })
  it('keeps a full lake in a wet basin, a shrunken one without outlet in a dry one, and no rivers without rain', () => {
    const bowl = (rain: number): Planet => {
      const p = sculpt(twoLands(0, -420))
      refreshWater(p)
      computeClimateNormals(p, DEFAULT_RULES, new Rng(7))
      p.precip.fill(rain)
      routeRivers(p)
      return p
    }
    const count = (p: Planet): number => p.water.filter((x) => x === WATER_LAKE).length
    const wet = bowl(2600), dry = bowl(900), none = bowl(0)
    expect(count(wet)).toBeGreaterThan(count(dry))
    expect(count(dry)).toBeGreaterThan(0)
    const bottom = cellAt(wet, -2, 33)
    expect(wet.water[bottom]).toBe(WATER_LAKE)
    expect(wet.water[outlet(wet, bottom)]).toBe(WATER_OCEAN)
    expect(dry.water[outlet(dry, bottom)]).toBe(WATER_LAKE)
    expect(count(none)).toBe(0)
    expect(Math.max(...none.river)).toBe(0)
  })
})

describe('living country', () => {
  const p = develop(sculpt((lat, east, c) => twoLands(3000, -420)(lat, east) + ((c * 31) % 23)))
  it('gives every cell a biome of its own medium and layers within bounds', () => {
    const kinds = new Set<string>()
    for (let c = 0; c < p.grid.count; c++) {
      const b = BIOMES[p.biome[c]!]!
      kinds.add(b)
      if (p.water[c] === WATER_NONE) expect(['ocean', 'shallow_sea', 'lake']).not.toContain(b)
      else expect(['ocean', 'shallow_sea', 'lake', 'ice']).toContain(b)
      for (const x of [p.moisture[c]!, p.soil[c]!, p.vegetation[c]!, p.forest[c]!]) { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(1) }
    }
    expect(kinds.size).toBeGreaterThan(8)
    // Volcanic ground and river silt are more fertile than bare igneous rock.
    const q = develop(sculpt(twoLands(0)))
    const c = Array.from(q.river.keys()).filter((x) => q.water[x] === WATER_NONE).sort((a, b) => q.river[b]! - q.river[a]!)[0]!
    q.rock[c] = 1
    const silted = soilAt(q, c)
    q.river[c] = 0
    const plain = soilAt(q, c)
    q.rock[c] = 3
    expect(silted).toBeGreaterThan(plain + 0.1)
    expect(soilAt(q, c)).toBeGreaterThan(plain + 0.1)
  })
  it('divides the planet into contiguous regions of one medium that know their neighbours', () => {
    const seen = new Uint8Array(p.grid.count)
    for (const r of p.regions) {
      const inside = new Set(r.cells)
      expect(cellsWithin(p.grid, r.cells[0]!, r.cells.length, (c) => inside.has(c)).length).toBe(r.cells.length)
      for (const c of r.cells) { seen[c]!++; expect(p.region[c]).toBe(r.index); expect(p.water[c] !== WATER_NONE).toBe(r.marine) }
      for (const n of r.neighbors) expect(p.regions[n]!.neighbors).toContain(r.index)
    }
    expect(seen.every((x) => x === 1)).toBe(true)
    const typical = p.regions.map((r) => r.cells.length).sort((a, b) => a - b)[p.regions.length >> 1]!
    expect(typical).toBeGreaterThan(15)
    expect(typical).toBeLessThan(75)
  })
  it('lists unnamed places that match the map', () => {
    const kinds = new Set(p.features.map((f) => f.kind))
    for (const k of ['continent', 'ocean', 'lake', 'river', 'mountains', 'peak'] as const) expect(kinds).toContain(k)
    for (const f of p.features) { expect(f.name).toBe(''); expect(f.size).toBeGreaterThan(0) }
    const peak = p.features.find((f) => f.kind === 'peak')!
    expect(peak.size).toBe(Math.max(...p.elevation))
  })
})

describe('reshaping a living world', () => {
  const inhabited = (): World => {
    const w = bareWorld({ level: 5 })
    const p = w.planet
    for (let c = 0; c < p.grid.count; c++) p.elevation[c] = Math.round(twoLands(0)(north(p, c), eastern(p, c)))
    p.water.fill(0)
    p.regions = []
    refreshWater(p)
    const root = new Rng(w.meta.seedHash)
    computeClimateNormals(p, w.rules, root.fork('climate'))
    routeRivers(p)
    assignBiomes(p)
    buildRegions(p, root.fork('regions'))
    for (const s of w.species) s.pop = Float32Array.from(p.regions, (r) => (r.marine ? 0 : 100 + r.index))
    return w
  }
  it('changes nothing when nothing changed', () => {
    const w = inhabited(), p = w.planet, before = structuredClone({ biome: p.biome, precip: p.precip, temp: p.tempMean, river: p.river, water: p.water, soil: p.soil, region: p.region })
    expect(reshapeAfterTerrainChange(w)).toEqual({ flooded: [], exposed: [] })
    expect({ biome: p.biome, precip: p.precip, temp: p.tempMean, river: p.river, water: p.water, soil: p.soil, region: p.region }).toEqual(before)
  })
  it('new mountains dry the land behind them while farms, homes, wildlife and names stay', () => {
    const w = inhabited(), p = w.planet
    const land = p.features.find((f) => f.kind === 'continent')!, home = cellAt(p, -20, -20)
    land.name = 'Anuk'
    p.farmed[home] = 0.7
    p.settlementAt[home] = 1
    const pop = w.species.get(1)!.pop.slice(), regions = p.regions.length
    const before = mean(p, p.precip, lee(p))
    for (let c = 0; c < p.grid.count; c++) if (p.water[c] === WATER_NONE) p.elevation[c]! += Math.round(3800 * bump((eastern(p, c) - 92) / 8))
    reshapeAfterTerrainChange(w)
    expect(mean(p, p.precip, lee(p))).toBeLessThan(0.75 * before)
    expect(p.farmed[home]).toBeCloseTo(0.7)
    expect(p.settlementAt[home]).toBe(1)
    expect(p.regions.length).toBe(regions)
    expect(w.species.get(1)!.pop).toEqual(pop)
    expect(p.features.filter((f) => f.name === 'Anuk').map((f) => f.kind)).toEqual(['continent'])
    expect(p.features.some((f) => f.kind === 'mountains')).toBe(true)
  })
  it('gives land raised in mid-ocean its own region and reports ground that sank', () => {
    const w = inhabited(), p = w.planet
    const rise = cellsWithin(p.grid, cellAt(p, -10, -120), 3), sink = cellsWithin(p.grid, cellAt(p, -10, 20), 2)
    for (const c of rise) p.elevation[c] = 300
    const passage = cellsWithin(p.grid, cellAt(p, -10, 30), 4).concat(cellsWithin(p.grid, cellAt(p, -10, 42), 4))
    for (const c of [...sink, ...passage]) p.elevation[c] = -500
    const { flooded, exposed } = reshapeAfterTerrainChange(w)
    expect(new Set(exposed)).toEqual(new Set(rise))
    for (const c of sink) expect(flooded).toContain(c)
    const isle = p.regions[p.region[rise[0]!]!]!
    expect(isle.marine).toBe(false)
    expect(isle.cells.length).toBe(rise.length)
    for (const s of w.species) expect(s.pop.length).toBe(p.regions.length)
    for (const r of p.regions) { expect(r.cells.length).toBeGreaterThan(0); for (const n of r.neighbors) expect(p.regions[n]!.neighbors).toContain(r.index) }
  })
})
