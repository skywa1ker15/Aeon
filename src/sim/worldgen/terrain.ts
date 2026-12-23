import { ROCKS } from '../constants.ts'
import { clamp, clamp01, exp, gaussian, lerp, smoothstep } from '../core/dmath.ts'
import { cellsWithin, getGrid, nearestCell, type Grid } from '../core/grid.ts'
import type { Rng } from '../core/rng.ts'
import { EntityTable } from '../core/table.ts'
import type { PhysicalRules, Planet } from '../types.ts'
import { placeDeposits } from './deposits.ts'
import { erode } from './erosion.ts'
import { ascending, blur, chord, components, quantile, spread } from './fields.ts'
import { maxLakeCells } from './hydro/shared.ts'
import { basinsOf } from './hydro/water.ts'
import { Noise } from './noise.ts'
import { makePlates, randomDirection, strength, traceBorders, type Plates } from './tectonics.ts'

export const MIN_ELEVATION = -9000
export const MAX_ELEVATION = 7500
/** Coastline drafts to try, how many of them to build in full, and how many while none has an enclosed sea. */
const DRAFTS = 12
const BUILDS = 3, BUILDS_FOR_A_SEA = 6

/** What the crust is made of and has been through. Every array is 0..1 per cell. Drives rocks and ore. */
export interface Geology {
  /** Continental crust, 1 on land and shelf, 0 on the ocean floor. */
  crust: Float32Array
  /** Magma above a sinking plate. */
  arc: Float32Array
  /** Crust thickened by colliding or long-dead collisions. */
  fold: Float32Array
  /** Crust being pulled apart. */
  rift: Float32Array
  /** Hotspot volcanism. */
  hot: Float32Array
  /** Subsiding ground that collects sediment. */
  basin: Float32Array
}

interface Vent { cell: number; vigor: number }
/** Plates and coastlines, before any mountains. */
interface Outline {
  plates: Plates
  /** Position of each cell when sorted from most to least continental, 0..1. Cells below the land share become land. */
  rank: Float32Array
  crust: Float32Array
  /** Share of the planet covered by continental shelf. */
  shelf: number
  score: number
  /** Stream for the relief that goes with this outline. */
  rng: Rng
}
interface Relief { height: Float32Array; geology: Geology; stress: Float32Array; vents: Vent[]; plates: Plates }

/** Allocates the planet and fills elevation, plate, stress, rock, seaLevel, volcanoes and deposits. Climate layers are left at zero for hydrology. */
export function generateTerrain(gridLevel: number, rng: Rng, rules: PhysicalRules): Planet {
  const g = getGrid(gridLevel)
  const n = g.count
  const landShare = rng.range(0.265, 0.435)
  const radiusKm = Math.round(rng.range(1000, 1400))
  const spacingKm = Math.sqrt((4 * Math.PI) / n) * radiusKm

  // Some rolls give one supercontinent or a drowned world. Bad coastlines are dropped before the costly relief is built
  // on them; if every draft is bad, the least bad one is used.
  let relief: Relief | undefined, spare: Outline | undefined, best = -1, builds = 0, hasSea = false
  const build = (o: Outline): void => {
    const r = shapeCrust(g, o, landShare, rules)
    erode(g, r.height, quantile(r.height, 1 - landShare), spacingKm)
    const sea = quantile(r.height, 1 - landShare)
    // Waters shut in by land teach sailors before the open ocean does, so a coastline without any counts for less.
    const enclosed = basinsOf(g, (c) => r.height[c]! <= sea).some((b) => !b.ocean && b.cells.length > maxLakeCells(g))
    const score = geographyScore(g, (c) => r.height[c]! > sea, 8) - (enclosed ? 0 : 0.25)
    if (score > best) { best = score; relief = r; hasSea = enclosed }
    builds++
  }
  for (let i = 0; i < DRAFTS && builds < (hasSea ? BUILDS : BUILDS_FOR_A_SEA) && best < 1; i++) {
    const o = drawOutline(g, rng.fork(`draft ${i}`), landShare)
    if (o.score === 1) build(o)
    else if (!spare || o.score > spare.score) spare = o
  }
  if (builds === 0) build(spare!)
  const { height, geology, stress, vents, plates } = relief!
  const elevation = settle(g, height, landShare)

  const p: Planet = {
    grid: g, radiusKm, elevation, seaLevel: 0, water: new Uint8Array(n), biome: new Uint8Array(n), plate: plates.id, rock: new Uint8Array(n),
    stress: Uint8Array.from(stress, (s) => Math.round(255 * clamp01(s))),
    river: new Float32Array(n), downstream: new Int32Array(n).fill(-1), tempMean: new Int16Array(n), tempSwing: new Int16Array(n), precip: new Uint16Array(n),
    temp: new Int16Array(n), rain: new Uint16Array(n), snow: new Uint8Array(n), moisture: new Float32Array(n), vegetation: new Float32Array(n), forest: new Float32Array(n),
    soil: new Float32Array(n), farmed: new Float32Array(n), pollution: new Float32Array(n), region: new Uint16Array(n), owner: new Uint32Array(n), settlementAt: new Uint32Array(n),
    regions: [], deposits: new EntityTable(), volcanoes: [], features: [],
  }
  classifyRock(p, geology, new Noise(rng.fork('rock')))
  const vr = rng.fork('eruptions')
  for (const v of vents) {
    if (elevation[v.cell]! <= 0) continue
    // Lively volcanoes last erupted within three centuries of the first people, quiet ones up to millennia before.
    p.volcanoes.push({ cell: v.cell, name: '', vigor: v.vigor, lastEruptionTick: -Math.round(vr.range(60, 1200) / (v.vigor * v.vigor)) })
  }
  placeDeposits(p, geology, rng.fork('deposits'))
  return p
}

/**
 * Raises (or with a negative delta lowers) the ground around a cell: the full delta in the middle, fading smoothly to
 * nothing just outside `rings`. Returns the changed cells. The caller refreshes water and rivers.
 */
export function raiseTerrain(p: Planet, cell: number, rings: number, deltaMetres: number): number[] {
  const g = p.grid
  const steps = Math.max(0, Math.floor(rings))
  const cells = cellsWithin(g, cell, steps)
  // Measured rather than assumed: cells near the twelve pentagons are packed closer.
  let edge = 0
  for (const c of cells) edge = Math.max(edge, chord(g, c, cell))
  const reach = steps > 0 ? edge * (1 + 1 / steps) : 1
  const changed: number[] = []
  for (const c of cells) {
    const lift = deltaMetres * (1 - smoothstep(0, 1, chord(g, c, cell) / reach))
    const next = Math.round(clamp(p.elevation[c]! + lift, MIN_ELEVATION, MAX_ELEVATION))
    if (next === p.elevation[c]) continue
    p.elevation[c] = next
    changed.push(c)
  }
  return changed
}

/** Where continental crust lies: overlapping old cores carried by some plates, with ragged edges. */
function drawOutline(g: Grid, rng: Rng, landShare: number): Outline {
  const n = g.count
  const plates = makePlates(g, rng.fork('plates'), new Noise(rng.fork('warp')))
  const affinity = continents(g, plates, rng.fork('cores'), new Noise(rng.fork('coast')))
  const order = ascending(affinity)
  const shelf = rng.range(0.05, 0.1), slope = rng.range(0.05, 0.08)
  const rank = new Float32Array(n), crust = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const c = order[n - 1 - i]!
    rank[c] = i / n
    crust[c] = 1 - smoothstep(landShare + shelf, landShare + shelf + slope, i / n)
  }
  // Mountains and silt close shallow straits, so those count as land here.
  return { plates, rank, crust, shelf, rng, score: geographyScore(g, (c) => rank[c]! < landShare + 0.03, 0) }
}

/** Mountain building, ocean floor and hotspots on a given outline, before erosion. */
function shapeCrust(g: Grid, outline: Outline, landShare: number, rules: PhysicalRules): Relief {
  const n = g.count, pos = g.pos
  const { plates, rank, crust, shelf, rng } = outline
  const spacing = Math.sqrt((4 * Math.PI) / n)
  const wide = (w: number): number => Math.max(w, spacing * 0.62) // features never fall between cells of a coarse grid
  const shape = new Noise(rng.fork('shape')), detail = new Noise(rng.fork('detail'))

  // 1. How the plates meet.
  const b = traceBorders(g, plates, crust)
  const closing = spread(g, b.cells.filter((c) => b.closing[c]! > 0.12), plates.id)
  const opening = spread(g, b.cells.filter((c) => b.closing[c]! < -0.12), plates.id)
  const border = spread(g, b.cells)

  // 2. Heights. Lower gravity lets mountains stand taller; a livelier interior builds them faster.
  const uplift = clamp(9.81 / Math.max(1, rules.gravity), 0.6, 1.35) * clamp(0.85 + 0.15 * rules.geologicalActivity, 0.7, 1.2)
  const height = new Float32Array(n), stress = new Float32Array(n)
  const geology: Geology = { crust, arc: new Float32Array(n), fold: new Float32Array(n), rift: new Float32Array(n), hot: new Float32Array(n), basin: new Float32Array(n) }
  for (let c = 0; c < n; c++) {
    const x = pos[c * 3]!, y = pos[c * 3 + 1]!, z = pos[c * 3 + 2]!
    const land = crust[c]!
    const wobble = detail.fbm(x, y, z, 5, 3)
    const crests = detail.ridged(x, y, z, 6.5, 4)
    const inland = 1 - smoothstep(0.55 * landShare, landShare, rank[c]!)

    // Ocean floor sinks as it cools and moves away from the ridge that made it.
    const age = opening.from[c]! < 0 ? 1 : clamp01(opening.dist[c]! / 0.85)
    let floor = -2700 - 2700 * Math.sqrt(age) + 420 * wobble + 500 * (1 - smoothstep(0, 0.14, opening.dist[c]!)) * (crests - 0.4)

    // Continental surface by rank: coastal plain, interior, shelf. This fixes the two-peaked height distribution.
    let ground: number
    let basin = 0, fold = 0, arc = 0, rift = 0
    if (rank[c]! < landShare) {
      const t = 1 - rank[c]! / landShare
      const hilly = smoothstep(-0.1, 0.35, shape.fbm(x + 5, y, z, 2.6, 3))
      const high = smoothstep(0.08, 0.34, shape.fbm(x, y + 7, z, 1.9, 3))
      basin = smoothstep(0.06, 0.3, shape.fbm(x, y, z + 9, 2.2, 3)) * (1 - 0.8 * high)
      // Dead mountain belts: long sinuous lines where a low-frequency field crosses zero.
      const line = shape.fbm(x + 3, y + 3, z, 1.3, 3) / wide(0.075)
      const old = exp(-line * line) * smoothstep(-0.05, 0.25, shape.fbm(x, y + 21, z, 1.5, 2))
      ground = 45 + 420 * t * (1 - 0.7 * basin) + (0.25 + 0.75 * smoothstep(0, 0.12, t)) * (170 * wobble + 620 * hilly * crests * crests)
        + inland * 800 * high * (0.8 + 0.4 * wobble) + 1600 * uplift * old * crests * smoothstep(0, 0.1, t)
      fold = 0.75 * old * smoothstep(0, 0.1, t)
      basin *= 1 - fold
    } else {
      const t = clamp01((rank[c]! - landShare) / shelf)
      ground = 45 - 230 * t * t + 90 * wobble
      basin = 0.35 + 0.4 * wobble
    }

    // Converging borders.
    const s = closing.from[c]!
    if (s >= 0) {
      const d = Math.max(0, closing.dist[c]! * (1 + 0.45 * wobble) + 0.012 * wobble)
      const power = Math.sqrt(strength(b.closing[s]!))
      const mine = b.own[s]!, theirs = b.far[s]!
      const gap = 0.55 + 0.45 * detail.fbm(x, y, z + 31, 4.2, 2) + 0.75 * (crests - 0.35)
      // Continent against continent: a broad range on both sides with a high plateau behind the riding one.
      const collide = mine * theirs * power
      if (collide > 0.02) {
        const w = b.rides[s] ? 0.085 : 0.055
        const belt = gaussian(d, 0.02, wide(w))
        const table = b.rides[s] ? smoothstep(0.05, 0.1, d) * (1 - smoothstep(0.17, 0.25, d)) : 0
        ground += uplift * collide * (5200 * belt * gap + 1700 * table)
        basin = Math.max(basin, 0.85 * collide * gaussian(d, b.rides[s] ? 0.29 : 0.19, 0.045))
        fold = Math.max(fold, collide * Math.max(belt, 0.5 * table))
      }
      if (b.rides[s]) {
        // Ocean floor sinks beneath this side: a coastal range or, at sea, a curved line of islands.
        const melt = (1 - theirs) * power * gaussian(d, 0.05, wide(0.03))
        arc = Math.max(arc, melt)
        ground += uplift * mine * (1 - theirs) * power * (4300 * gaussian(d, 0.045, wide(0.042)) * gap - 260 * gaussian(d, 0.15, 0.03))
        basin = Math.max(basin, 0.7 * mine * (1 - theirs) * power * gaussian(d, 0.15, 0.035))
        floor += (1 - mine) * melt * (1500 + 5200 * smoothstep(0.35, 0.95, gap))
      } else {
        // The sinking side bends down into a trench.
        const trench = (1 - mine) * power * gaussian(d, 0.008, wide(0.022))
        floor -= 3300 * trench
        ground -= 1500 * trench
      }
    }
    // Spreading borders on land open a rift valley between raised shoulders.
    const o = opening.from[c]!
    if (o >= 0 && land > 0.1) {
      const d = opening.dist[c]!
      const pull = Math.min(b.own[o]!, b.far[o]!) * strength(-b.closing[o]!)
      rift = pull * gaussian(d, 0, wide(0.03))
      ground += pull * (900 * gaussian(d, 0.055, wide(0.03)) * (0.6 + 0.8 * crests) - 1000 * gaussian(d, 0, wide(0.016)))
      basin = Math.max(basin, 0.6 * rift)
    }

    height[c] = lerp(floor, ground, land)
    geology.basin[c] = clamp01(basin)
    geology.fold[c] = clamp01(fold)
    geology.arc[c] = clamp01(arc)
    geology.rift[c] = clamp01(rift)

    const e = border.from[c]!
    const strain = Math.min(1, Math.max(b.closing[e]!, -0.5 * b.closing[e]!) + 0.75 * b.sliding[e]!)
    stress[c] = 0.02 + 0.03 * (wobble + 1) + 0.12 * fold + 0.93 * strain * exp(-border.dist[c]! / 0.085)
  }

  const activity = clamp(rules.geologicalActivity, 0, 2)
  const vents = [
    ...hotspots(g, plates, rng.fork('hotspots'), activity, height, geology, stress),
    ...chooseVents(g, rng.fork('vents'), Math.round(60 * activity), height, geology),
  ]
  blur(g, stress, 2)
  return { height, geology, stress, vents, plates }
}

/** Continental affinity: a sum of rounded cores on the plates that carry continents, roughened by noise. */
function continents(g: Grid, plates: Plates, rng: Rng, noise: Noise): Float32Array {
  const area = new Float32Array(plates.count)
  for (const i of plates.id) area[i]!++
  const members: number[][] = Array.from({ length: plates.count }, () => [])
  for (let c = 0; c < g.count; c++) members[plates.id[c]!]!.push(c)
  const cores: { cell: number; reach: number; weight: number }[] = []
  const put = (cell: number, reach: number, weight: number): void => { cores.push({ cell, reach, weight }) }
  for (let i = 0; i < plates.count; i++) {
    const own = members[i]!
    if (own.length === 0) continue
    const share = area[i]! / g.count
    if (!plates.continental[i]) {
      // Splinters such as Madagascar or New Zealand.
      if (rng.chance(0.45)) put(rng.pick(own), rng.range(0.07, 0.15), rng.range(0.6, 0.9))
      continue
    }
    const count = 1 + Math.min(3, Math.floor(share * rng.range(8, 26)))
    for (let k = 0; k < count; k++) {
      // The candidate farthest from existing cores, so continents separate more often than they pile up.
      let best = rng.pick(own), gap = -1
      for (let t = 0; t < 5; t++) {
        const cell = rng.pick(own)
        let d = 9
        for (const o of cores) d = Math.min(d, chord(g, cell, o.cell) - o.reach * 0.7)
        if (d > gap) { gap = d; best = cell }
      }
      put(best, Math.sqrt(share) * rng.range(0.55, 1.05) + 0.1, rng.range(0.8, 1.1))
    }
  }
  const f = new Float32Array(g.count)
  for (let c = 0; c < g.count; c++) {
    let sum = 0
    for (const o of cores) {
      const d = chord(g, c, o.cell) / o.reach
      if (d < 2.6) sum += o.weight * exp(-d * d)
    }
    const x = g.pos[c * 3]!, y = g.pos[c * 3 + 1]!, z = g.pos[c * 3 + 2]!
    f[c] = Math.min(sum, 0.9 + 0.15 * sum) + 0.95 * noise.fbm(x, y, z, 2.1, 7, 0.56)
  }
  return f
}

/** Plumes that stay put while a plate drifts over them: a live volcano and a trail of older, lower, finally drowned ones. */
function hotspots(g: Grid, plates: Plates, rng: Rng, activity: number, height: Float32Array, geology: Geology, stress: Float32Array): Vent[] {
  const spacing = Math.sqrt((4 * Math.PI) / g.count)
  const vents: Vent[] = []
  for (let i = Math.round(rng.int(5, 10) * activity); i > 0; i--) {
    let [x, y, z] = randomDirection(rng)
    let cell = nearestCell(g, x, y, z)
    const plate = plates.id[cell]!
    const sx = plates.spin[plate * 3]!, sy = plates.spin[plate * 3 + 1]!, sz = plates.spin[plate * 3 + 2]!
    const links = rng.int(4, 10), step = rng.range(0.055, 0.085), top = rng.range(900, 3400)
    for (let k = 0; k < links; k++) {
      const age = k / links
      const atSea = geology.crust[cell]! < 0.5
      const peak = atSea ? top * (1 - age) - 2600 * age * age + rng.range(-300, 300) : height[cell]! + (k === 0 ? 1500 : 500 * (1 - age))
      const reach = Math.max(rng.range(0.03, 0.055) * (1 - 0.4 * age), spacing * 0.95)
      for (const c of cellsWithin(g, cell, Math.ceil(reach / spacing) + 1)) {
        const d = chord(g, c, cell) / reach
        const cone = exp(-1.4 * d * d)
        if (peak > height[c]!) height[c]! += (peak - height[c]!) * cone
        geology.hot[c] = Math.max(geology.hot[c]!, cone * (1 - 0.6 * age))
        stress[c] = Math.max(stress[c]!, 0.45 * cone * (1 - age))
      }
      if (k === 0 || (k === 1 && rng.chance(0.4))) vents.push({ cell, vigor: rng.range(0.55, 1) * (k === 0 ? 1 : 0.5) })
      // Older links have been carried along with the plate.
      let vx = sy * z - sz * y, vy = sz * x - sx * z, vz = sx * y - sy * x
      const v = Math.sqrt(vx * vx + vy * vy + vz * vz)
      if (v < 0.05) break
      vx /= v; vy /= v; vz /= v
      x += vx * step; y += vy * step; z += vz * step
      const l = Math.sqrt(x * x + y * y + z * z)
      x /= l; y /= l; z /= l
      cell = nearestCell(g, x, y, z, cell)
      if (plates.id[cell] !== plate) break
    }
  }
  return vents
}

/** Volcanoes along arcs and rifts: strongest magma first, spaced apart, each building its own cone. */
function chooseVents(g: Grid, rng: Rng, most: number, height: Float32Array, geology: Geology): Vent[] {
  const pull = new Float32Array(g.count)
  for (let c = 0; c < g.count; c++) {
    const magma = Math.max(geology.arc[c]!, 0.75 * geology.rift[c]!)
    pull[c] = magma > 0.25 && height[c]! > -900 ? magma * rng.range(0.4, 1) : 0
  }
  const order = ascending(pull)
  const gap = Math.max(0.075, Math.sqrt((4 * Math.PI) / g.count) * 1.5)
  const vents: Vent[] = []
  for (let i = g.count - 1; i >= 0 && vents.length < most; i--) {
    const cell = order[i]!
    if (pull[cell] === 0) break
    if (vents.some((v) => chord(g, v.cell, cell) < gap)) continue
    const vigor = clamp(pull[cell]! * rng.range(0.6, 1.2), 0.15, 1)
    vents.push({ cell, vigor })
    height[cell]! += 350 + 1100 * vigor
  }
  return vents
}

/** 1 for a good world map: at least three continents, enough islands and, counting double, no supercontinent. */
function geographyScore(g: Grid, isLand: (c: number) => boolean, islandsWanted: number): number {
  const sizes = components(g, isLand).map((x) => x.length)
  const continents = sizes.filter((s) => s > 0.012 * g.count).length
  const biggest = Math.max(...sizes) / sizes.reduce((a, b) => a + b, 0)
  const islands = sizes.length - continents
  return (Math.min(3, continents) / 3 + 2 * Math.min(1, (1 - biggest) / 0.32) + (islands < islandsWanted ? islands / islandsWanted : 1)) / 4
}

/** Shifts heights so that the chosen share stands above sea level 0, eases extremes into range and fills puddles. */
function settle(g: Grid, height: Float32Array, landShare: number): Int16Array {
  const sea = quantile(height, 1 - landShare)
  const out = new Int16Array(g.count)
  for (let c = 0; c < g.count; c++) {
    let h = height[c]! - sea
    // Rain and rivers flatten uplands far more than the highest crests: most land is low, little of it is high.
    if (h > 0) h *= lerp(0.6, 1, Math.min(1, h / 5000))
    if (h > 5000) h = 5000 + 2500 * (1 - exp(-(h - 5000) / 2500))
    if (h < -6000) h = -6000 - 3000 * (1 - exp((h + 6000) / 3000))
    // No cell sits exactly at sea level, so "above" and "below" always agree everywhere.
    out[c] = h > 0 ? Math.max(1, Math.round(h)) : Math.min(-1, Math.round(h))
  }
  // Tiny pockets below sea level inside a continent are noise, not seas.
  for (const pocket of components(g, (c) => out[c]! < 0)) {
    if (pocket.length > Math.max(2, g.count / 3000)) continue
    for (const c of pocket) out[c] = Math.min(60, 2 - Math.round(out[c]! / 20))
  }
  return out
}

function classifyRock(p: Planet, geo: Geology, noise: Noise): void {
  const g = p.grid
  const [sedimentary, igneous, metamorphic, volcanic, limestone, oceanic] = ROCKS.map((_, i) => i) as [number, number, number, number, number, number]
  for (let c = 0; c < g.count; c++) {
    const x = g.pos[c * 3]!, y = g.pos[c * 3 + 1]!, z = g.pos[c * 3 + 2]!
    const grain = noise.fbm(x, y, z, 9, 3)
    const shield = noise.fbm(x, y + 13, z, 2, 3) - 0.5 * geo.basin[c]!
    const lava = Math.max(geo.hot[c]!, 0.95 * geo.rift[c]!, geo.arc[c]! * (0.75 + 0.9 * grain))
    if (geo.crust[c]! < 0.45) p.rock[c] = Math.max(geo.hot[c]!, geo.arc[c]!) > 0.4 && p.elevation[c]! > -1500 ? volcanic : oceanic
    else if (lava > 0.5) p.rock[c] = volcanic
    else if (geo.arc[c]! > 0.3) p.rock[c] = igneous
    else if (geo.fold[c]! > 0.46) p.rock[c] = grain > 0.12 ? igneous : metamorphic
    else if (shield > 0.17) p.rock[c] = grain > 0 ? igneous : metamorphic
    // Limestone grows in warm shallow seas, now or long ago.
    else if (noise.fbm(x + 29, y, z, 4, 3) + 0.12 * (1 - Math.abs(y) * 1.6) > 0.13) p.rock[c] = limestone
    else p.rock[c] = sedimentary
  }
}
