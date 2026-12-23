import type { Settlement, World } from '../../sim/types.ts'
import type { PlacedBuilding, SettlementLayout, TerrainField } from './types.ts'
import { BUILDINGS, TECH_INDEX, type Building, type Tech } from '../../sim/constants.ts'
import { bitHas } from '../../sim/core/bitset.ts'
import { hashInts, Rng } from '../../sim/core/rng.ts'
import { armySignature, pitchCamps, type Camp, type Front } from './surface/armyCamp.ts'

/**
 * How a place is planned.
 *
 * A ground plan (centre, main roads, ring roads, side streets, lots) is drawn once per settlement from its id and
 * its terrain, at the largest size it can ever reach. Each building kind has its own fixed queue of lots, sorted by
 * age (nearest the centre first), and `settlement.buildings` only decides how far along each queue is filled. So a
 * place grows outward and nothing already standing moves.
 *
 * Conventions: metres; `rot` turns local +Z (the front door) to world (sin rot, cos rot); `y` is the ground at the
 * middle of the footprint; dwellings upgrade in place, inner lots first (houses inside, huts outside).
 *
 * One building is placed per real one, except the kinds that are lines: `road` (paving), `wall` (`walls`),
 * `aqueduct` (`aqueducts`). At most MAX_DWELLINGS dwellings and MAX_PER_KIND of any other kind are shown.
 */
export const MAX_DWELLINGS = 640
export const MAX_PER_KIND = 48

export const KIND = Object.fromEntries(BUILDINGS.map((b, i) => [b, i])) as Record<Building, number>

/** Small things around the buildings. They follow from technology and work that exist here, never from invented counts. */
export const FIXTURES = ['tent', 'campfire', 'stall', 'cart', 'boat', 'fence', 'lamp', 'haystack', 'woodpile', 'train', 'plane', 'rack', 'pier'] as const
export type FixtureType = (typeof FIXTURES)[number]
export interface Fixture { type: FixtureType; x: number; z: number; y: number; rot: number; size: number; seed: number; /** Belongs to the camp of this army, not to the settlement. */ army?: number }

export interface SettlementPlan extends SettlementLayout {
  /** Bearing of the prevailing wind's target, unit vector (east, south). Industry stands on this side. */
  downwind: { x: number; z: number }
  fixtures: Fixture[]
  /** Fenced grazing plots; their sheds are the `pasture` buildings. */
  paddocks: { x: number; z: number; w: number; d: number; rot: number }[]
  rails: number[][]
  aqueducts: number[][]
  runways: { x: number; z: number; w: number; d: number; rot: number }[]
  /** Road index -> true when it is a main road. */
  mainRoads: boolean[]
  /** Nearest open water, when there is some within reach. */
  shore: { x: number; z: number; nx: number; nz: number } | null
  /** Armies camped here, and the line where they fought within the last season. */
  camps?: Camp[]
  front?: Front | null
}

const TAU = Math.PI * 2
/** Typical footprint and height in metres. */
export const SIZE: Record<Building, readonly [number, number, number]> = {
  hearth: [2.4, 2.4, 0.6], hut: [5, 5, 3.6], house: [8, 6.4, 5.6], apartment: [18, 13, 14], well: [2.4, 2.4, 2.8], granary: [6, 6, 5.5], farm: [13, 8, 7], pasture: [7, 4.6, 3.2],
  workshop: [9, 7, 5], forge: [9, 7, 5.6], mine: [13, 12, 9], mill: [8, 8, 13], market: [22, 15, 5], port: [20, 10, 7], shrine: [5, 5, 4.5], temple: [22, 17, 13], hall: [20, 10, 8.5], palace: [40, 32, 14],
  barracks: [25, 11, 6.5], wall: [0, 0, 0], school: [20, 11, 7.5], library: [20, 13, 10], hospital: [25, 14, 9], aqueduct: [0, 0, 0], monument: [6, 6, 11], road: [0, 0, 0], factory: [44, 26, 13],
  power_plant: [48, 34, 34], railway: [24, 9, 7], laboratory: [24, 17, 11], airfield: [30, 24, 11], spaceport: [44, 44, 62],
}
/** Kinds that stand apart from the town and do not define its size. */
const OUTLYING: readonly Building[] = ['farm', 'pasture', 'port', 'mine', 'mill', 'factory', 'power_plant', 'railway', 'airfield', 'spaceport']
const LINEAR: readonly Building[] = ['road', 'wall', 'aqueduct']

interface Lot { x: number; z: number; rot: number; age: number; street: number; at: number }
interface Street { points: number[]; width: number; main: boolean }
interface GroundPlan {
  cx: number; cz: number; green: number; seed: number
  downwind: { x: number; z: number }
  streets: Street[]
  /** Dwelling lots, craft lots by kind, civic lots by kind, all in order of age. */
  homes: Lot[]
  by: Partial<Record<Building, Lot[]>>
  rings: { r: number; street: number[]; points: number[]; gates: { x: number; z: number }[] }[]
  rail: number[]
  aqueducts: number[][]
  shore: SettlementPlan['shore']
  runways: SettlementPlan['runways']
  waterPath: number[]
  mosaic: { x: number; z: number; rot: number }[]
  /** Plots clear of every street and lot the town could ever fill, nearest first. */
  spare: { x: number; z: number; rot: number }[]
}

/** Distance of the railway and the works behind it from the centre. */
const WORKS_AT = 352
/** Rings with room for a town wall outside them. */
const WALL_RINGS = [1, 3, 5] as const
const GRID = 640, CELL = 2, SIDE = (GRID * 2) / CELL
/** 2 m occupancy raster around the centre. */
class Occupancy {
  readonly bits = new Uint8Array(SIDE * SIDE)
  private cx: number
  private cz: number
  constructor(cx: number, cz: number) { this.cx = cx; this.cz = cz }
  private index(x: number, z: number): number {
    const i = Math.floor((x - this.cx + GRID) / CELL), j = Math.floor((z - this.cz + GRID) / CELL)
    return i < 0 || j < 0 || i >= SIDE || j >= SIDE ? -1 : j * SIDE + i
  }
  /** Runs over a rotated rectangle; returns false as soon as a cell is taken (test) or marks them all. */
  rect(x: number, z: number, w: number, d: number, rot: number, mark: boolean): boolean {
    const c = Math.cos(rot), s = Math.sin(rot)
    const nu = Math.max(1, Math.ceil(w / 1.8)), nv = Math.max(1, Math.ceil(d / 1.8))
    for (let a = 0; a <= nu; a++) for (let b = 0; b <= nv; b++) {
      const u = (a / nu - 0.5) * w, v = (b / nv - 0.5) * d
      const k = this.index(x + u * c + v * s, z - u * s + v * c)
      if (k < 0) continue
      if (mark) this.bits[k] = 1
      else if (this.bits[k]) return false
    }
    return true
  }
  disc(x: number, z: number, r: number): void {
    for (let a = -r; a <= r; a += 1.6) for (let b = -r; b <= r; b += 1.6) if (a * a + b * b <= r * r) {
      const k = this.index(x + a, z + b)
      if (k >= 0) this.bits[k] = 1
    }
  }
  line(p: readonly number[], r: number): void {
    for (let i = 2; i < p.length; i += 2) {
      const dx = p[i]! - p[i - 2]!, dz = p[i + 1]! - p[i - 1]!, n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 3))
      for (let k = 0; k <= n; k++) this.disc(p[i - 2]! + (dx * k) / n, p[i - 1]! + (dz * k) / n, r)
    }
  }
}

/** Rise over run across a footprint of half-size r. */
const slopeAt = (f: TerrainField, x: number, z: number, r = 6): number =>
  Math.hypot(f.heightAt(x + r, z) - f.heightAt(x - r, z), f.heightAt(x, z + r) - f.heightAt(x, z - r)) / (2 * r)
const isWater = (f: TerrainField, x: number, z: number): boolean => f.waterAt(x, z) > -1e6

/**
 * The terrain as a surveyor's 8 m lattice, filled on demand. Planning asks for tens of thousands of heights and the
 * real field is costly; a point counts as wet when any lattice corner around it is.
 */
function surveyed(f: TerrainField): TerrainField {
  const step = 8, half = 128, n = half * 2 + 1, height = new Float32Array(n * n).fill(NaN), wet = new Uint8Array(n * n)
  const corner = (i: number, j: number): number => {
    const k = j * n + i
    if (Number.isNaN(height[k]!)) height[k] = f.heightAt((i - half) * step, (j - half) * step)
    return k
  }
  /** 1 dry, 2 wet. */
  const water = (i: number, j: number): boolean => { const k = j * n + i; return (wet[k] ||= isWater(f, (i - half) * step, (j - half) * step) ? 2 : 1) === 2 }
  const outside = (x: number, z: number): boolean => Math.max(Math.abs(x), Math.abs(z)) >= (half - 1) * step
  const anyWet = (x: number, z: number): boolean => { const i = Math.floor(x / step) + half, j = Math.floor(z / step) + half; return water(i, j) || water(i + 1, j) || water(i, j + 1) || water(i + 1, j + 1) }
  const steep = (x: number, z: number): boolean => {
    const i = Math.floor(x / step) + half, j = Math.floor(z / step) + half, a = height[corner(i, j)]!, b = height[corner(i + 1, j)]!, c = height[corner(i, j + 1)]!, d = height[corner(i + 1, j + 1)]!
    return Math.max(a, b, c, d) - Math.min(a, b, c, d) > step * 0.62
  }
  return {
    ...f,
    heightAt(x, z) {
      if (outside(x, z)) return f.heightAt(x, z)
      const u = x / step + half, v = z / step + half, i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j
      const h00 = height[corner(i, j)]!, h10 = height[corner(i + 1, j)]!, h01 = height[corner(i, j + 1)]!, h11 = height[corner(i + 1, j + 1)]!
      return (h00 + (h10 - h00) * a) * (1 - b) + (h01 + (h11 - h01) * a) * b
    },
    waterAt: (x, z) => (outside(x, z) ? f.waterAt(x, z) : anyWet(x, z) ? 0 : -Infinity),
    walkable: (x, z) => (outside(x, z) ? f.walkable(x, z) : !steep(x, z) && !anyWet(x, z)),
  }
}
const standable = (f: TerrainField, x: number, z: number, w: number, d: number, rot: number, maxSlope: number): boolean => {
  const c = Math.cos(rot), s = Math.sin(rot)
  if (!f.walkable(x, z)) return false
  let lo = Infinity, hi = -Infinity
  for (const [a, b] of CORNERS) {
    const px = x + (a * w * c + b * d * s) / 2, pz = z + (-a * w * s + b * d * c) / 2
    if (isWater(f, px, pz)) return false
    const h = f.heightAt(px, pz)
    lo = Math.min(lo, h); hi = Math.max(hi, h)
  }
  return (hi - lo) / Math.hypot(w, d) <= maxSlope
}
const CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const

/** Flat, dry ground close to water but not in it, and as near the middle of the cell as that allows. */
function chooseCentre(f: TerrainField): { x: number; z: number } {
  const wet: number[] = []
  for (let x = -1000; x <= 1000; x += 80) for (let z = -1000; z <= 1000; z += 80) if (isWater(f, x, z)) wet.push(x, z)
  let best = { x: 0, z: 0 }, top = -Infinity
  for (let x = -300; x <= 300; x += 30) for (let z = -300; z <= 300; z += 30) {
    const r = Math.hypot(x, z)
    if (r > 310 || !f.walkable(x, z)) continue
    const h = f.heightAt(x, z)
    let rough = 0
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * TAU, d = k % 2 ? 90 : 42
      const px = x + Math.cos(a) * d, pz = z + Math.sin(a) * d
      rough += isWater(f, px, pz) ? 0.5 : Math.min(0.5, Math.abs(f.heightAt(px, pz) - h) / d)
    }
    let near = 2000
    for (let i = 0; i < wet.length; i += 2) near = Math.min(near, Math.hypot(wet[i]! - x, wet[i + 1]! - z))
    const water = near < 90 ? -0.8 : near < 420 ? 0.3 - Math.abs(near - 170) / 1500 : 0
    const score = water - rough * 0.9 - r / 240
    if (score > top) { top = score; best = { x, z } }
  }
  return best
}

/** Nearest shore, walking outward on 36 bearings, refined to half a metre. */
function findShore(f: TerrainField, cx: number, cz: number): SettlementPlan['shore'] {
  let best = 900, bx = 0, bz = 0
  for (let k = 0; k < 36; k++) {
    const dx = Math.cos((k / 36) * TAU), dz = Math.sin((k / 36) * TAU)
    for (let r = 20; r < best; r += 15) if (isWater(f, cx + dx * r, cz + dz * r)) {
      let lo = r - 15, hi = r
      while (hi - lo > 0.5) { const m = (lo + hi) / 2; if (isWater(f, cx + dx * m, cz + dz * m)) hi = m; else lo = m }
      if (lo < best) { best = lo; bx = dx; bz = dz }
      break
    }
  }
  return best >= 900 ? null : { x: cx + bx * best, z: cz + bz * best, nx: bx, nz: bz }
}

/** A road that prefers level ground and never enters water. */
function grow(f: TerrainField, x: number, z: number, heading: number, length: number, step: number, bend: number): number[] {
  const p = [x, z]
  let a = heading
  for (let d = 0; d < length; d += step) {
    const h = f.heightAt(x, z)
    let bestCost = Infinity, ba = a
    for (let k = -2; k <= 2; k++) {
      const t = a + k * bend
      const nx = x + Math.cos(t) * step, nz = z + Math.sin(t) * step
      if (!f.walkable(nx, nz) || isWater(f, nx, nz)) continue
      const turn = Math.atan2(Math.sin(t - heading), Math.cos(t - heading))
      const cost = (Math.abs(f.heightAt(nx, nz) - h) / step) * 9 + Math.abs(k) * 0.12 + Math.abs(turn) * 0.7
      if (cost < bestCost) { bestCost = cost; ba = t }
    }
    if (bestCost === Infinity) break
    a = ba
    x += Math.cos(a) * step; z += Math.sin(a) * step
    p.push(x, z)
  }
  return p
}

const along = (p: readonly number[]): number => {
  let n = 0
  for (let i = 2; i < p.length; i += 2) n += Math.hypot(p[i]! - p[i - 2]!, p[i + 1]! - p[i - 1]!)
  return n
}
/** The first `length` metres of a polyline. */
const clip = (p: readonly number[], length: number): number[] => {
  const out = [p[0]!, p[1]!]
  for (let i = 2; i < p.length; i += 2) {
    const d = Math.hypot(p[i]! - p[i - 2]!, p[i + 1]! - p[i - 1]!)
    if (d >= length) { const t = length / d; out.push(p[i - 2]! + (p[i]! - p[i - 2]!) * t, p[i - 1]! + (p[i + 1]! - p[i - 1]!) * t); break }
    out.push(p[i]!, p[i + 1]!)
    length -= d
  }
  return out
}

const reversed = (p: readonly number[]): number[] => { const out: number[] = []; for (let i = p.length - 2; i >= 0; i -= 2) out.push(p[i]!, p[i + 1]!); return out }

/** Who gets which lot. Small lots: every fifth is kept for crafts. Large lots: the civic order of building. */
const CRAFT: readonly Building[] = ['granary', 'workshop', 'shrine', 'workshop', 'forge', 'granary', 'workshop', 'monument', 'forge', 'granary', 'workshop', 'shrine']
const CIVIC: readonly Building[] = ['hall', 'temple', 'market', 'barracks', 'school', 'apartment', 'library', 'hospital', 'market', 'apartment', 'temple', 'laboratory', 'apartment', 'school', 'apartment', 'hospital', 'apartment', 'hall']

function drawGroundPlan(world: World, s: Settlement, exact: TerrainField): GroundPlan {
  const f = surveyed(exact)
  const seed = hashInts(world.meta.seedHash, s.id, 0x5e77)
  const rng = new Rng(seed)
  const { x: cx, z: cz } = chooseCentre(f)
  const occ = new Occupancy(cx, cz)
  const green = 15
  const culture = world.cultures.get(s.cultureId)
  // Trade winds blow west, mid-latitude winds blow east.
  const lat = Math.abs(world.planet.grid.lat[f.cell] ?? 0.7)
  const blows = (lat < 0.52 || lat > 1.05 ? Math.PI : 0) + rng.range(-0.5, 0.5)
  // Industry goes downwind, or as near to that as dry land allows.
  let wind = blows, land = -1
  for (const turn of [0, 0.5, -0.5, 1, -1, 1.6, -1.6, 2.3, -2.3, Math.PI]) {
    const a = blows + turn
    let dry = 0
    for (let t = -300; t <= 300; t += 60) for (const r of [WORKS_AT - 10, WORKS_AT + 50, WORKS_AT + 110]) if (f.walkable(cx + Math.cos(a) * r - Math.sin(a) * t, cz + Math.sin(a) * r + Math.cos(a) * t)) dry++
    if (dry > land + 6) { land = dry; wind = a }
  }
  const downwind = { x: Math.cos(wind), z: Math.sin(wind) }
  const shore = findShore(exact, cx, cz)
  const streets: Street[] = []
  occ.disc(cx, cz, green)

  const arms = rng.int(4, 5), a0 = rng.range(0, TAU)
  const armDirs: number[] = []
  for (let k = 0; k < arms; k++) {
    const a = a0 + ((k + rng.range(-0.18, 0.18)) / arms) * TAU
    armDirs.push(a)
    streets.push({ points: grow(f, cx + Math.cos(a) * green * 0.8, cz + Math.sin(a) * green * 0.8, a, 470, 9, 0.1), width: 4.6, main: true })
  }
  // Ordered, hierarchical cultures plan squarer towns.
  const square = 2 + (culture?.axes[1] ?? 0.5) * 3 + rng.range(-0.4, 0.8)
  const wob = [rng.range(0, TAU), rng.range(0, TAU), rng.range(0.03, 0.09), rng.range(0.02, 0.06)]
  const shape = (a: number): number => {
    const q = a - a0
    const box = (Math.abs(Math.cos(q)) ** square + Math.abs(Math.sin(q)) ** square) ** (-1 / square)
    return (0.93 * box) * (1 + wob[2]! * Math.sin(2 * a + wob[0]!) + wob[3]! * Math.sin(3 * a + wob[1]!))
  }
  const rings: GroundPlan['rings'] = []
  const RADII = [62, 110, 158, 208, 262, 320]
  const ringR: Float64Array[] = []
  for (const R of RADII) {
    const n = Math.round((TAU * R) / 9)
    const rr = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU
      let r = R * shape(a)
      while (r > 20 && !(f.walkable(cx + Math.cos(a) * r, cz + Math.sin(a) * r) && f.walkable(cx + Math.cos(a) * (r + 8), cz + Math.sin(a) * (r + 8)))) r -= 6
      rr[i] = r
    }
    // Ease the notches that water leaves, so the road bends instead of jumping.
    for (let pass = 0; pass < 6; pass++) for (let i = 0; i < n; i++) rr[i] = Math.min(rr[i]!, (rr[(i + n - 1) % n]! + rr[(i + 1) % n]!) / 2 + 3)
    ringR.push(rr)
    const ids: number[] = [], loop: number[] = [], gates: { x: number; z: number }[] = []
    // Cut the ring where main roads cross it, so every part starts on one.
    const cuts = new Set<number>([0])
    for (let k = 0; k < arms; k++) {
      const p = streets[k]!.points
      const beyond = (j: number): [number, number] => { const dx = p[j]! - cx, dz = p[j + 1]! - cz, q = Math.floor(((Math.atan2(dz, dx) / TAU + 1) % 1) * n) % n; return [Math.hypot(dx, dz) - rr[q]!, q] }
      for (let i = 2, cut = false; i < p.length; i += 2) {
        const [d0] = beyond(i - 2), [d1, q] = beyond(i)
        if (!cut && d0 < 0 && d1 >= 0) { cuts.add(q); cut = true }
        if (d0 < 5.5 && d1 >= 5.5) { gates.push({ x: (p[i]! + p[i - 2]!) / 2, z: (p[i + 1]! + p[i - 1]!) / 2 }); break }
      }
    }
    if (cuts.size > 1) cuts.delete(0)
    let run: number[] = []
    const close = (): void => { if (run.length > 6) { ids.push(streets.length); streets.push({ points: run, width: 3.8, main: false }) } run = [] }
    const first = Math.min(...cuts)
    for (let j = 0; j <= n; j++) {
      const i = (first + j) % n, a = (i / n) * TAU, r = rr[i]!, x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r
      if (r < R * 0.4) { close(); continue }
      run.push(x, z)
      if (cuts.has(i) || j === n) { close(); run.push(x, z) }
    }
    for (let i = 0; i < n; i++) { const a = (i / n) * TAU; loop.push(cx + Math.cos(a) * (rr[i]! + 5.5), cz + Math.sin(a) * (rr[i]! + 5.5)) }
    rings.push({ r: R, street: ids, points: loop, gates })
  }
  for (const t of streets) occ.line(t.points, t.width / 2 + 1)
  // Corridor for a town wall outside the rings that may carry one.
  for (const i of WALL_RINGS) occ.line([...rings[i]!.points, rings[i]!.points[0]!, rings[i]!.points[1]!], 3)
  const by: GroundPlan['by'] = {}
  const give = (k: Building, l: Lot): void => { (by[k] ??= []).push(l) }
  // Lots along the streets.
  const cand = (w: number, d: number, setback: number, jitter: number, keep: (x: number, z: number, r: number, street: Street) => boolean): Lot[] => {
    const out: Lot[] = []
    streets.forEach((t, si) => {
      for (const side of [-1, 1]) {
        let need = rng.range(1, w * 0.7), walked = 0
        for (let i = 2; i < t.points.length; i += 2) {
          const x0 = t.points[i - 2]!, z0 = t.points[i - 1]!, dx = t.points[i]! - x0, dz = t.points[i + 1]! - z0, len = Math.hypot(dx, dz)
          if (len < 0.01) continue
          while (need <= len) {
            const u = need / len, back2 = t.width / 2 + setback + d / 2 + rng.range(0, jitter)
            const nx = (-dz / len) * side, nz = (dx / len) * side
            const x = x0 + dx * u + nx * back2, z = z0 + dz * u + nz * back2, r = Math.hypot(x - cx, z - cz)
            const age = r * (t.main ? 0.74 : 1) + rng.range(0, 14)
            if (keep(x, z, r, t)) out.push({ x, z, rot: Math.atan2(-nx, -nz) + rng.range(-0.06, 0.06), age, street: si, at: walked + need })
            need += w + rng.range(0, jitter)
          }
          need -= len; walked += len
        }
      }
    })
    return out.sort((a, b) => a.age - b.age)
  }
  const accept = (list: Lot[], w: number, d: number, maxSlope: number, limit: (n: number, l: Lot) => boolean): Lot[] => {
    const out: Lot[] = []
    for (const l of list) {
      if (!limit(out.length, l) || !occ.rect(l.x, l.z, w - 1.6, d - 1.6, l.rot, false) || !standable(f, l.x, l.z, w, d, l.rot, maxSlope)) continue
      occ.rect(l.x, l.z, w - 1, d - 1, l.rot, true)
      out.push(l)
    }
    return out
  }
  // Palace grounds come first: side streets go around them.
  for (const l of accept(cand(44, 34, 4, 2, (_x, _z, r) => r > 50 && r < 170), 41, 32, 0.24, (n) => n < 2)) give('palace', l)
  const radiusAt = (k: number, a: number): number => { const rr = ringR[k]!; return rr[Math.floor((((a / TAU) % 1) + 1) % 1 * rr.length)]! }
  for (let k = 0; k < RADII.length - 1; k++) {
    const n = Math.round((TAU * (RADII[k]! + RADII[k + 1]!) * 0.5) / 41), off = rng.range(0, 1)
    for (let i = 0; i < n; i++) {
      const a = ((i + off + rng.range(-0.15, 0.15)) / n) * TAU
      const r0 = radiusAt(k, a), r1 = radiusAt(k + 1, a)
      if (r1 - r0 < 24) continue
      const mid = (r0 + r1) / 2, mx = cx + Math.cos(a) * mid, mz = cz + Math.sin(a) * mid
      const nearArm = streets.slice(0, arms).some((t) => { for (let j = 0; j < t.points.length; j += 2) if (Math.hypot(t.points[j]! - mx, t.points[j + 1]! - mz) < 19) return true; return false })
      if (nearArm) continue
      const p: number[] = [], skew = rng.range(-0.05, 0.05), steps = Math.ceil((r1 - r0) / 9)
      for (let j = 0; j <= steps; j++) {
        const t = j / steps, b = a + skew * Math.sin(t * Math.PI), r = r0 + (r1 - r0) * t
        const x = cx + Math.cos(b) * r, z = cz + Math.sin(b) * r
        if (!f.walkable(x, z) || isWater(f, x, z) || (j > 0 && j < steps && !occ.rect(x, z, 3, 3, 0, false) && Math.min(r - r0, r1 - r) > 9)) break
        p.push(x, z)
      }
      if (p.length > 6) { streets.push({ points: p, width: 3, main: false }); occ.line(p, 2.5) }
    }
  }

  // Railway: a long tangent on the downwind side.
  const tx = -downwind.z, tz = downwind.x
  const sx = cx + downwind.x * WORKS_AT, sz = cz + downwind.z * WORKS_AT
  const heading = Math.atan2(tz, tx)
  const back = grow(f, sx, sz, heading + Math.PI, 800, 20, 0.03), fwd = grow(f, sx, sz, heading, 800, 20, 0.03)
  const rail: number[] = []
  for (let i = back.length - 2; i >= 2; i -= 2) rail.push(back[i]!, back[i + 1]!)
  rail.push(...fwd)
  occ.line(rail, 7)

  const sectorOf = (x: number, z: number): number => { const dx = x - cx, dz = z - cz, r = Math.hypot(dx, dz) || 1; return (dx * downwind.x + dz * downwind.z) / r }

  // Industry beyond the railway, downwind.
  const works: Lot[] = []
  for (let row = 0; row < 5; row++) for (let col = -4; col <= 4; col++) {
    const x = sx + downwind.x * (36 + row * 48) + tx * col * 60, z = sz + downwind.z * (36 + row * 48) + tz * col * 60
    const rot = Math.atan2(-downwind.x, -downwind.z)
    if (standable(f, x, z, 46, 32, rot, 0.22)) works.push({ x, z, rot, age: row * 48 + Math.abs(col) * 40, street: -1, at: 0 })
  }
  works.sort((a, b) => a.age - b.age).forEach((l, i) => { give(i % 4 === 2 ? 'power_plant' : 'factory', l); occ.rect(l.x, l.z, 50, 36, l.rot, true) })
  // Stations stand on the town side of the track.
  for (let i = 0; i < rail.length - 2; i += 2) {
    const mid = back.length - 2, off = (i - mid) / 2
    if (Math.abs(off) % 7 !== 0) continue
    const a = Math.atan2(rail[i + 3]! - rail[i + 1]!, rail[i + 2]! - rail[i]!)
    let nx = Math.sin(a), nz = -Math.cos(a)
    if (nx * downwind.x + nz * downwind.z > 0) { nx = -nx; nz = -nz }
    const x = rail[i]! + nx * 9.5, z = rail[i + 1]! + nz * 9.5, rot = Math.atan2(nx, nz)
    if (standable(f, x, z, 26, 10, rot, 0.25)) { give('railway', { x, z, rot, age: Math.abs(off), street: -1, at: 0 }); occ.rect(x, z, 28, 12, rot, true) }
  }
  by.railway?.sort((a, b) => a.age - b.age)

  // The upwind quarter of large blocks and the civic lots, then homes.
  const civic = accept(cand(26, 18, 3.5, 4, (_x, _z, r) => r > 26 && r < 330), 24, 17, 0.28, (n, l) => n < 0.6 + (l.age / 22) ** 1.2 || (l.age > 140 && sectorOf(l.x, l.z) < -0.4))
  civic.forEach((l, i) => give(l.age > 140 && sectorOf(l.x, l.z) < -0.4 ? 'apartment' : CIVIC[i % CIVIC.length]!, l))
  by.apartment?.sort((a, b) => a.age - b.age)
  const homes: Lot[] = []
  const around: Lot[] = []
  // The first homes face the green.
  for (let k = 0; k < 40; k++) {
    const a = a0 + 0.3 + (k / 40) * TAU, r = green + 5 + rng.range(0, 1.4)
    if (armDirs.some((b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) < 0.27)) continue
    const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r
    around.push({ x, z, rot: Math.atan2(cx - x, cz - z) + rng.range(-0.1, 0.1), age: rng.range(0, 6), street: -1, at: 0 })
  }
  homes.push(...accept(around, 9.4, 7.4, 0.4, () => true))
  const small = accept(cand(9.5, 7.8, 1.6, 1, (_x, _z, r) => r > 24 && r < 345), 9.4, 7.8, 0.42, (n) => n < MAX_DWELLINGS * 1.4)
  small.forEach((l, i) => { if (i % 5 === 3) give(CRAFT[((i - 3) / 5) % CRAFT.length]!, l); else homes.push(l) })
  // Wells on the green, then at street corners.
  give('well', { x: cx + Math.cos(a0 + 0.55) * 8.5, z: cz + Math.sin(a0 + 0.55) * 8.5, rot: rng.range(0, TAU), age: 0, street: -1, at: 0 })
  for (const l of accept(cand(34, 3, 0.6, 6, (_x, _z, r) => r > 30 && r < 330), 3, 3, 0.4, (n) => n < 40)) give('well', l)

  // Ports follow the real shoreline.
  if (shore) {
    const a = Math.atan2(shore.nz, shore.nx), px = -Math.sin(a), pz = Math.cos(a)
    for (let i = 0; i < 24; i++) {
      const off = (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 27
      const bx = shore.x + px * off - shore.nx * 60, bz = shore.z + pz * off - shore.nz * 60
      let r = 0
      while (r < 130 && !isWater(exact, bx + shore.nx * r, bz + shore.nz * r)) r += 1
      if (r === 0 || r >= 130) continue
      const x = bx + shore.nx * (r - 8.5), z = bz + shore.nz * (r - 8.5), rot = Math.atan2(shore.nx, shore.nz)
      if (!occ.rect(x, z, 20, 9, rot, false)) continue
      occ.rect(x, z, 22, 14, rot, true)
      give('port', { x, z, rot, age: Math.abs(off), street: -1, at: r })
    }
  }
  // Mills: on the water when there is some near, otherwise on the most exposed ground. Mines: on the steepest walkable ground.
  const sites: { x: number; z: number; h: number; sl: number; water: number }[] = []
  for (let k = 0; k < 130; k++) {
    const a = k * 2.39996, r = 95 + k * 2.6
    const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r
    if (sectorOf(x, z) > 0.8 || !occ.rect(x, z, 13, 12, 0, false) || !standable(f, x, z, 13, 12, 0, 0.5)) continue
    let water = Infinity
    for (let q = 0; q < 8; q++) for (let d = 10; d <= 22; d += 6) if (isWater(f, x + Math.cos((q / 8) * TAU) * d, z + Math.sin((q / 8) * TAU) * d)) water = Math.min(water, d)
    sites.push({ x, z, h: f.heightAt(x, z), sl: slopeAt(f, x, z, 9), water })
  }
  const take = (k: Building, n: number, score: (q: (typeof sites)[number]) => number, face: (q: (typeof sites)[number]) => number): void => {
    for (const q of [...sites].sort((a, b) => score(b) - score(a))) {
      if (n === 0) break
      if (!occ.rect(q.x, q.z, 13, 12, 0, false)) continue
      occ.rect(q.x, q.z, 20, 20, 0, true)
      give(k, { x: q.x, z: q.z, rot: face(q), age: 0, street: -1, at: 0 })
      n--
    }
  }
  const toCentre = (q: { x: number; z: number }): number => Math.atan2(cx - q.x, cz - q.z)
  take('mill', 12, (q) => (q.water < Infinity ? 40 - q.water : q.h) - Math.hypot(q.x - cx, q.z - cz) * 0.03, toCentre)
  take('mine', 12, (q) => q.sl * 60 + Math.hypot(q.x - cx, q.z - cz) * 0.01, (q) => Math.atan2(f.heightAt(q.x - 8, q.z) - f.heightAt(q.x + 8, q.z), f.heightAt(q.x, q.z - 8) - f.heightAt(q.x, q.z + 8)))

  // The two flattest long strips outside town.
  const strips: { x: number; z: number; rot: number; cost: number }[] = []
  for (let k = 0; k < 24; k++) {
    const a = (k / 24) * TAU, x = cx + Math.cos(a) * 560, z = cz + Math.sin(a) * 560
    if (Math.cos(a - wind) > 0.45) continue
    let cost = 0
    const h = f.heightAt(x, z)
    for (let t = -230; t <= 230; t += 46) { const px = x - Math.sin(a) * t, pz = z + Math.cos(a) * t; cost += isWater(f, px, pz) ? 99 : Math.abs(f.heightAt(px, pz) - h) }
    strips.push({ x, z, rot: -a, cost })
  }
  strips.sort((a, b) => a.cost - b.cost)
  const runways: GroundPlan['runways'] = []
  const strip = strips[0]
  if (strip && strip.cost < 500) {
    runways.push({ x: strip.x, z: strip.z, w: 26, d: 480, rot: strip.rot })
    const ix = -Math.cos(strip.rot), iz = Math.sin(strip.rot)
    for (let i = 0; i < 6; i++) { const t = (i - 1) * 42; give('airfield', { x: strip.x + ix * 44 + iz * -t, z: strip.z + iz * 44 + ix * t, rot: Math.atan2(-ix, -iz), age: i, street: -1, at: 0 }) }
    const far = strips.find((q) => Math.hypot(q.x - strip.x, q.z - strip.z) > 520 && q.cost < 700)
    if (far) for (let i = 0; i < 3; i++) give('spaceport', { x: cx + (far.x - cx) * (1.25 + i * 0.2), z: cz + (far.z - cz) * (1.25 + i * 0.2), rot: Math.atan2(cx - far.x, cz - far.z), age: i, street: -1, at: 0 })
  }

  // Aqueducts run in from the highest ground around.
  const aqueducts: number[][] = []
  const heads = Array.from({ length: 24 }, (_, k) => { const a = (k / 24) * TAU; return { a, h: f.heightAt(cx + Math.cos(a) * 420, cz + Math.sin(a) * 420) } }).filter((q) => Math.cos(q.a - wind) < 0.6).sort((a, b) => b.h - a.h)
  for (const q of heads) {
    if (aqueducts.length >= 2) break
    if (aqueducts.length === 1 && Math.abs(Math.sin((q.a - heads[0]!.a) / 2)) < 0.4) continue
    aqueducts.push([cx + Math.cos(q.a) * 150, cz + Math.sin(q.a) * 150, cx + Math.cos(q.a) * 430, cz + Math.sin(q.a) * 430])
  }

  // Field mosaic: one bearing per district so neighbouring plots line up.
  const mosaic: GroundPlan['mosaic'] = []
  const fa = rng.range(0, Math.PI), order: { x: number; z: number; rot: number; age: number }[] = []
  for (let i = -11; i <= 11; i++) for (let j = -15; j <= 15; j++) {
    const shift = (j & 1) * 13, u = i * 45 + shift, v = j * 31
    const x = cx + u * Math.cos(fa) + v * Math.sin(fa), z = cz - u * Math.sin(fa) + v * Math.cos(fa), r = Math.hypot(x - cx, z - cz)
    if (r < 46 || r > 480) continue
    order.push({ x, z, rot: fa, age: r + rng.range(0, 40) })
  }
  for (const q of order.sort((a, b) => a.age - b.age)) if (standable(f, q.x, q.z, 40, 27, q.rot, 0.2)) mosaic.push({ x: q.x, z: q.z, rot: q.rot })
  const spare = mosaic.filter((q, i) => i % 6 === 5 && occ.rect(q.x, q.z, 30, 24, q.rot, false))

  const waterPath = shore ? grow(f, cx + shore.nx * green, cz + shore.nz * green, Math.atan2(shore.nz, shore.nx), Math.hypot(shore.x - cx, shore.z - cz) - green, 7, 0.1) : []
  return { cx, cz, green, seed, downwind, streets, homes, by, rings, rail, aqueducts, shore, runways, waterPath, mosaic, spare }
}

const cache = new WeakMap<TerrainField, Map<number, { ground: GroundPlan | null; sig: string; plan: SettlementPlan }>>()

/** Technologies that change what stands around the buildings. */
const SHAPING: readonly Tech[] = ['fire', 'shelter', 'wheel', 'rafts', 'sail', 'shipbuilding', 'steam_engine', 'combustion_engine', 'electricity', 'agriculture', 'food_drying', 'masonry', 'arch', 'brickmaking', 'concrete', 'steel', 'automobile', 'flight', 'roads']

/** Full plan with everything the building renderer needs. Returns the same object while nothing relevant changed. Id 0 is open country, where only armies camp. */
export function planSettlement(world: World, settlementId: number, field: TerrainField): SettlementPlan {
  let perField = cache.get(field)
  if (!perField) cache.set(field, (perField = new Map()))
  const s = world.settlements.get(settlementId), armies = armySignature(world, field.cell)
  if (!s) {
    const old = perField.get(settlementId), sig = `${armies}`
    if (old?.sig === sig) return old.plan
    const plan = encamp(world, field, emptyPlan(settlementId))
    perField.set(settlementId, { ground: null, sig, plan })
    return plan
  }
  const sig = [
    s.buildings.join(), s.kind, s.mobile, s.endedTick >= 0, Math.ceil(s.population / 6), Math.round(s.prosperity * 8), Math.round(s.inequality * 8),
    Math.round((world.planet.farmed[s.cell] ?? 0) * 20), SHAPING.map((t) => (bitHas(s.known, TECH_INDEX[t]) ? 1 : 0)).join(''), armies,
  ].join('|')
  const old = perField.get(settlementId)
  if (old?.sig === sig) return old.plan
  const ground = old?.ground ?? drawGroundPlan(world, s, field)
  const plan = armies ? encamp(world, field, settle(world, s, field, ground)) : settle(world, s, field, ground)
  perField.set(settlementId, { ground, sig, plan })
  return plan
}

/** Adds the tents and fires of armies in the cell. In open country the camps are all there is, so they set the middle and the size. */
function encamp(world: World, field: TerrainField, plan: SettlementPlan): SettlementPlan {
  const town = plan.settlementId > 0 ? { x: plan.center.x, z: plan.center.z, r: plan.radius, gates: plan.walls?.gates ?? [] } : null
  const { camps, front, fixtures } = pitchCamps(world, field.cell, field, town)
  Object.assign(plan, { camps, front })
  plan.fixtures.push(...fixtures)
  if (town || camps.length === 0) return plan
  plan.center = { x: camps.reduce((n, c) => n + c.x, 0) / camps.length, z: camps.reduce((n, c) => n + c.z, 0) / camps.length }
  plan.radius = Math.max(...camps.map((c) => Math.hypot(c.x - plan.center.x, c.z - plan.center.z) + c.r + 6))
  return plan
}

/** Deterministic plan of a settlement from its real buildings, population, culture and terrain. */
export function layoutSettlement(world: World, settlementId: number, field: TerrainField): SettlementLayout {
  return planSettlement(world, settlementId, field)
}

const emptyPlan = (settlementId: number): SettlementPlan => ({
  settlementId, radius: 60, center: { x: 0, z: 0 }, buildings: [], roads: [], walls: null, fields: [], plazas: [], downwind: { x: 1, z: 0 }, fixtures: [], paddocks: [], rails: [], aqueducts: [], runways: [], mainRoads: [], shore: null,
})

function settle(world: World, s: Settlement, f: TerrainField, g: GroundPlan): SettlementPlan {
  const knows = (t: Tech): boolean => bitHas(s.known, TECH_INDEX[t])
  const count = (k: Building): number => s.buildings[KIND[k]] ?? 0
  const { cx, cz } = g
  const plan: SettlementPlan = { ...emptyPlan(s.id), center: { x: cx, z: cz }, downwind: g.downwind, shore: g.shore, buildings: [], fixtures: [], roads: [], fields: [], plazas: [{ x: cx, z: cz, r: g.green }], paddocks: [], rails: [], aqueducts: [], runways: [], mainRoads: [] }
  const used = new Occupancy(cx, cz)
  used.disc(cx, cz, g.green + 2)
  /** Metres of each street in use, from its start and from its end. */
  const reach = new Float64Array(g.streets.length), tail = new Float64Array(g.streets.length), lengths = g.streets.map((t) => along(t.points))
  let core = g.green + 6
  const homesAt: number[] = []
  const seedOf = (kind: number, i: number): number => hashInts(g.seed, kind, i)
  const unit = (seed: number): number => ((seed >>> 8) & 0xffff) / 65536

  const place = (kind: Building, l: Lot, i: number, width?: number, height?: number): void => {
    const [w0, d0, h0] = SIZE[kind], seed = seedOf(KIND[kind], i), v = unit(seed)
    const w = (width ?? w0) * (0.92 + v * 0.16), d = d0 * (width ? width / w0 : 1) * (0.92 + unit(hashInts(seed, 1)) * 0.16)
    const r = Math.hypot(l.x - cx, l.z - cz)
    // Prosperity lifts everyone; inequality spreads homes apart, richer toward the centre.
    const wealth = Math.max(0, Math.min(1, s.prosperity * 0.8 + (unit(hashInts(seed, 2)) - 0.5) * (0.35 + s.inequality) + (0.12 - Math.min(0.25, r / 1200))))
    plan.buildings.push({ kind: KIND[kind], x: l.x, z: l.z, y: f.heightAt(l.x, l.z), rot: l.rot, w, d, h: (height ?? h0) * (0.94 + v * 0.12), seed, wealth })
    used.rect(l.x, l.z, w + 5, d + 5, l.rot, true)
    if (l.street >= 0) {
      const len = lengths[l.street]!
      if (g.streets[l.street]!.main || l.at < len / 2) reach[l.street] = Math.max(reach[l.street]!, l.at + w * 0.7)
      else tail[l.street] = Math.max(tail[l.street]!, len - l.at + w * 0.7)
    }
    if (kind === 'hut' || kind === 'house' || kind === 'apartment') homesAt.push(r)
    if (r < 400 && !OUTLYING.includes(kind)) core = Math.max(core, r + Math.max(w, d) / 2 + 4)
  }
  const fixture = (type: FixtureType, x: number, z: number, rot: number, size = 1): void => {
    plan.fixtures.push({ type, x, z, y: f.heightAt(x, z), rot, size, seed: seedOf(1000 + FIXTURES.indexOf(type), plan.fixtures.length) })
  }

  let spare = 0
  const fill = (kind: Building, n: number, height?: (i: number, outside: boolean) => number): void => {
    const lots = g.by[kind] ?? []
    for (let i = 0; i < Math.min(n, lots.length); i++) place(kind, lots[i]!, i, undefined, height?.(i, false))
    // A town with more of a kind than its queue holds builds on the plots kept free among the fields.
    for (let i = lots.length; i < n && spare < g.spare.length; spare++) {
      const m = g.spare[spare]!, [w, d] = SIZE[kind]
      if (used.rect(m.x, m.z, w, d, m.rot, false)) { place(kind, { ...m, age: 0, street: -1, at: 0 }, i, undefined, height?.(i, true)); i++ }
    }
  }

  // ── dwellings
  let hut = count('hut'), house = count('house'), flats = count('apartment')
  // The abandoned keep their counts while the state does; once cleared, the remains follow the largest population.
  if (s.endedTick >= 0 && hut + house + flats === 0) hut = Math.min(60, Math.ceil(s.peakPopulation / 6))
  const cap = Math.min(1, MAX_DWELLINGS / Math.max(1, hut + house + flats))
  hut = Math.round(hut * cap); house = Math.round(house * cap); flats = Math.round(flats * cap)
  const roaming = s.mobile || s.kind === 'band'
  const circles = roaming ? hut + house : 0
  // People who know shelter but own no dwelling sleep in what they carry: one tent for about six.
  const tents = hut + house + flats === 0 && s.endedTick < 0 && knows('shelter') ? Math.ceil(s.population / 6) : 0
  const hearths: { x: number; z: number }[] = []
  if (circles + tents > 0) {
    let left = circles + tents, n = 0
    for (let c = 0; left > 0 && c < 60; c++) {
      const a = c * 2.39996 + unit(g.seed) * TAU, r = c === 0 ? 0 : 17 + 14.5 * Math.sqrt(c), hx = cx + Math.cos(a) * r * 1.15, hz = cz + Math.sin(a) * r * 1.15
      if (c > 0 && !standable(f, hx, hz, 22, 22, 0, 0.3)) continue
      const size = Math.min(left, 5 + (seedOf(7, c) % 3)), open = unit(seedOf(8, c)) * TAU
      hearths.push({ x: hx, z: hz })
      if (c > 0) plan.plazas.push({ x: hx, z: hz, r: 5 })
      for (let i = 0; i < size; i++) {
        // An open side is left in the circle.
        const b = open + ((i + 0.6) / (size + 0.8)) * TAU, rr = 8 + unit(seedOf(9, c * 16 + i)) * 1.8
        const x = hx + Math.cos(b) * rr, z = hz + Math.sin(b) * rr
        if (!f.walkable(x, z)) continue
        const rot = Math.atan2(hx - x, hz - z) + (unit(seedOf(10, c * 16 + i)) - 0.5) * 0.4
        if (n < circles) place(n < house ? 'house' : 'hut', { x, z, rot, age: 0, street: -1, at: 0 }, n)
        else { fixture('tent', x, z, rot, 0.85 + unit(seedOf(11, n)) * 0.35); used.disc(x, z, 4); core = Math.max(core, Math.hypot(x - cx, z - cz) + 5) }
        n++
      }
      left -= size
    }
  }
  if (!roaming) {
    const storeys = s.kind === 'metropolis' || s.kind === 'city' ? 2 : s.kind === 'town' ? 1.2 : 0.5
    for (let i = 0; i < Math.min(hut + house, g.homes.length); i++) {
      if (i >= house) { place('hut', g.homes[i]!, i); continue }
      const u = unit(seedOf(3, i))
      const floors = 1 + (knows('masonry') || knows('brickmaking') ? Math.min(2, Math.floor(u * (storeys + 0.6) + (storeys > 1 && Math.hypot(g.homes[i]!.x - cx, g.homes[i]!.z - cz) < 120 ? 0.6 : 0))) : 0)
      place('house', g.homes[i]!, i, 6.6 + unit(seedOf(4, i)) * 2.6, 3 + floors * 2.7)
    }
  }

  // ── everything else, each kind along its own queue of lots
  for (const kind of BUILDINGS) {
    if (LINEAR.includes(kind) || kind === 'hut' || kind === 'house' || kind === 'apartment' || kind === 'farm' || kind === 'pasture') continue
    const n = Math.min(MAX_PER_KIND, count(kind))
    if (kind === 'hearth') {
      // Shared fires: the green first, then the other circles, then between the homes.
      for (let i = 0; i < n; i++) {
        const h = hearths[i] ?? (i === 0 ? { x: cx, z: cz } : null), home = g.homes[(i * 5) % Math.max(1, Math.min(g.homes.length, hut + house))]
        if (h) place('hearth', { ...h, rot: 0, age: 0, street: -1, at: 0 }, i)
        else if (home) place('hearth', { x: home.x + Math.sin(home.rot) * 6.4, z: home.z + Math.cos(home.rot) * 6.4, rot: 0, age: 0, street: -1, at: 0 }, i)
      }
      continue
    }
    fill(kind, n)
  }
  if (!roaming) {
    const floors = knows('steel') && knows('electricity') ? (s.kind === 'metropolis' ? 14 : 9) : knows('steel') || knows('concrete') ? 5 : 3
    fill('apartment', flats, (i, outside) => Math.max(3, Math.round((outside ? Math.min(5, floors) : floors) * (0.55 + unit(seedOf(5, i)) * 0.75))) * 3 + 1.5)
  }
  if (count('hearth') === 0 && s.population > 0 && knows('fire')) for (const h of hearths.length ? hearths.slice(0, 12) : [{ x: cx, z: cz }]) fixture('campfire', h.x, h.z, 0)

  // ── streets that someone uses, plus the main roads leading out
  const paved = count('road') > 0
  const permanent = !roaming && hut + house + flats > 0
  g.streets.forEach((t, i) => {
    if (!permanent) return
    const scale = (paved ? 1 : 0.72) * (s.kind === 'camp' ? 0.5 : s.kind === 'village' ? 0.7 : 1)
    const lay = (p: number[]): void => {
      if (p.length < 4 || along(p) < 6) return
      plan.roads.push({ points: p, width: t.width * scale })
      plan.mainRoads.push(t.main)
      used.line(p, t.width / 2 + 2)
    }
    if (t.main) lay(clip(t.points, Math.max(reach[i]! + 6, s.kind === 'village' || s.kind === 'camp' ? core * 0.9 : core + 90)))
    else if (reach[i]! + tail[i]! > lengths[i]! * 0.8) lay(t.points)
    else {
      if (reach[i]! > 0) lay(clip(t.points, reach[i]! + 3))
      if (tail[i]! > 0) lay(clip(reversed(t.points), tail[i]! + 3))
    }
  })
  // The path people wear to the water, and between the fires of a camp.
  if (g.waterPath.length >= 4 && s.population + s.peakPopulation > 0) { plan.roads.push({ points: g.waterPath, width: permanent ? 1.6 : 1 }); plan.mainRoads.push(false); used.line(g.waterPath, 3) }
  for (let i = 1; i < hearths.length; i++) { plan.roads.push({ points: grow(f, cx, cz, Math.atan2(hearths[i]!.z - cz, hearths[i]!.x - cx), Math.hypot(hearths[i]!.x - cx, hearths[i]!.z - cz), 4, 0.12), width: 0.8 }); plan.mainRoads.push(false) }

  // ── walls stand on a ring road, so later growth passes them by
  if (count('wall') > 0) {
    const lived = homesAt.sort((a, b) => a - b)[Math.floor(homesAt.length * 0.85)] ?? core
    const ring = g.rings[WALL_RINGS.find((k) => g.rings[k]!.r >= lived * 0.92) ?? WALL_RINGS[2]]!
    plan.walls = { points: ring.points, height: knows('masonry') || knows('brickmaking') ? 5.5 + Math.min(3, count('wall') * 0.4) : 3.6, gates: ring.gates }
    used.line([...ring.points, ring.points[0]!, ring.points[1]!], 4)
  }
  if (count('railway') > 0 && g.rail.length >= 4) {
    plan.rails.push(g.rail)
    used.line(g.rail, 7)
    const st = g.by.railway?.[0]
    if (st) { const a = st.rot, dx = -Math.sin(a), dz = -Math.cos(a); for (let i = 0; i < 4; i++) fixture('train', st.x + dx * 9.5 + dz * -(i - 1.5) * 13.2, st.z + dz * 9.5 + dx * (i - 1.5) * 13.2, a + (i === 0 ? -Math.PI / 2 : Math.PI / 2), i === 0 ? 1 : 0) }
  }
  if (count('aqueduct') > 0) { plan.aqueducts.push(...g.aqueducts.slice(0, count('aqueduct'))); for (const a of plan.aqueducts) used.line(a, 5) }
  if (count('airfield') > 0) {
    plan.runways.push(...g.runways)
    for (const r of g.runways) { used.rect(r.x, r.z, r.w + 60, r.d, r.rot, true); if (knows('flight')) for (let i = 0; i < Math.min(5, count('airfield') * 2); i++) fixture('plane', r.x - Math.cos(r.rot) * 22 + Math.sin(r.rot) * (i * 24 - 100), r.z + Math.sin(r.rot) * 22 + Math.cos(r.rot) * (i * 24 - 100), r.rot + 1.2) }
  }

  // ── farmland, outside whatever is built
  const farms = Math.min(MAX_PER_KIND, count('farm')), pens = Math.min(MAX_PER_KIND, count('pasture'))
  const fieldCount = s.endedTick >= 0 ? 0 : Math.min(56, Math.max(farms * 2, knows('agriculture') ? Math.round((world.planet.farmed[s.cell] ?? 0) * 40) : 0))
  let farmed = 0, yards = 0, folds = 0
  for (let slot = 0; slot < g.mosaic.length; slot++) {
    const m = g.mosaic[slot]!
    if (farmed >= fieldCount && yards >= farms && folds >= pens) break
    if (!used.rect(m.x, m.z, 42, 28, m.rot, false)) continue
    const role = slot % 6
    const c = Math.cos(m.rot), n = Math.sin(m.rot)
    if (role === 5) continue
    if (role === 1 && yards < farms) {
      place('farm', { x: m.x, z: m.z, rot: m.rot + (seedOf(12, slot) & 1 ? 0 : Math.PI), age: 0, street: -1, at: 0 }, slot)
      yards++
      if (knows('agriculture')) fixture('haystack', m.x + 12 * c, m.z - 12 * n, 0, 0.9)
      if (knows('wheel')) fixture('cart', m.x - 11 * c + 5 * n, m.z + 11 * n + 5 * c, m.rot + 0.7)
      continue
    }
    if (role === 4 && folds < pens) {
      place('pasture', { x: m.x - 13 * c - 6 * n, z: m.z + 13 * n - 6 * c, rot: m.rot, age: 0, street: -1, at: 0 }, slot)
      folds++
      plan.paddocks.push({ x: m.x, z: m.z, w: 40, d: 26, rot: m.rot })
      used.rect(m.x, m.z, 42, 28, m.rot, true)
      for (const [ax, az, len, turn] of [[0, -13, 40, 0], [0, 13, 40, 0], [-20, 0, 26, Math.PI / 2], [20, 0, 26, Math.PI / 2]] as const) for (let q = 1.5; q < len; q += 3) {
        const u = turn ? ax : q - len / 2, v = turn ? q - len / 2 : az
        if (!turn && az > 0 && Math.abs(u) < 2) continue
        fixture('fence', m.x + u * c + v * n, m.z - u * n + v * c, m.rot + turn)
      }
      continue
    }
    if (farmed < fieldCount) { plan.fields.push({ x: m.x, z: m.z, w: 41, d: 27, rot: m.rot, crop: seedOf(13, slot) % 4 }); used.rect(m.x, m.z, 41, 27, m.rot, true); farmed++ }
  }

  // ── working clutter
  if (s.endedTick < 0) {
    const stalls = Math.min(14, count('market') * 7)
    for (let i = 0; i < stalls; i++) { const a = (i / Math.max(8, stalls)) * TAU + 0.2, r = g.green - 3.4; fixture('stall', cx + Math.cos(a) * r, cz + Math.sin(a) * r, Math.atan2(-Math.cos(a), -Math.sin(a))) }
    if (knows('wheel')) for (let i = 0; i < Math.min(10, count('market') * 2 + count('workshop')); i++) { const b = plan.buildings.find((q, k) => k >= i * 5 && q.kind !== KIND.hearth && q.kind !== KIND.well); if (b) fixture('cart', b.x + Math.cos(b.rot) * (b.w / 2 + 1.8), b.z - Math.sin(b.rot) * (b.w / 2 + 1.8), b.rot + 0.4 * i) }
    if (knows('fire')) plan.buildings.forEach((b, i) => { if ((b.kind === KIND.hut || b.kind === KIND.house) && b.seed % 5 < 2 && i < 260) fixture('woodpile', b.x - Math.cos(b.rot) * (b.w / 2 + 0.7), b.z + Math.sin(b.rot) * (b.w / 2 + 0.7), b.rot + Math.PI / 2) })
    if (knows('food_drying') || tents) for (const h of hearths.slice(0, 8)) fixture('rack', h.x + 3.6, h.z + 1.6, unit(seedOf(14, Math.round(h.x))) * 3)
    if (knows('electricity')) plan.roads.forEach((r) => { if (r.width < 2 || plan.fixtures.length > 900) return; for (let k = 2; k < r.points.length - 2 && k < 90; k += 6) { const dx = r.points[k + 2]! - r.points[k]!, dz = r.points[k + 3]! - r.points[k + 1]!, l = Math.hypot(dx, dz) || 1; const side = k % 12 ? 1 : -1; fixture('lamp', r.points[k]! - (dz / l) * side * (r.width / 2 + 0.7), r.points[k + 1]! + (dx / l) * side * (r.width / 2 + 0.7), Math.atan2(dz * side, -dx * side)) } })
    // Boats lie where the port is, or on the nearest shore once people build them.
    const ports = plan.buildings.filter((b) => b.kind === KIND.port)
    for (const p of ports) {
      fixture('pier', p.x + Math.sin(p.rot) * 9.5, p.z + Math.cos(p.rot) * 9.5, p.rot)
      for (let i = 0; i < 3; i++) boat(p.x + Math.sin(p.rot) * (17 + i * 6) + Math.cos(p.rot) * (i % 2 ? 5 : -5.5), p.z + Math.cos(p.rot) * (17 + i * 6) - Math.sin(p.rot) * (i % 2 ? 5 : -5.5), p.rot + (i % 2 ? 0.05 : Math.PI), i)
    }
    if (ports.length === 0 && g.shore && knows('rafts')) for (let i = 0; i < Math.min(3, Math.ceil(s.population / 40)); i++) boat(g.shore.x + g.shore.nx * (4 + i) - g.shore.nz * (i * 5 - 4), g.shore.z + g.shore.nz * (4 + i) + g.shore.nx * (i * 5 - 4), Math.atan2(g.shore.nx, g.shore.nz) + i * 0.3, i)
  }
  function boat(x: number, z: number, rot: number, i: number): void {
    const wy = f.waterAt(x, z)
    if (wy > f.heightAt(x, z)) plan.fixtures.push({ type: 'boat', x, z, y: wy, rot, size: 1, seed: seedOf(15, i + Math.round(x)) })
  }
  plan.radius = core + 6
  return plan
}

/** A point just outside the front door. */
export const doorOf = (b: PlacedBuilding): { x: number; z: number } => ({ x: b.x + Math.sin(b.rot) * (b.d / 2 + 0.6), z: b.z + Math.cos(b.rot) * (b.d / 2 + 0.6) })
