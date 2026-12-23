import { bitHas } from '../../../sim/core/bitset.ts'
import { hashInts, Rng } from '../../../sim/core/rng.ts'
import { TECH_INDEX } from '../../../sim/constants.ts'
import type { World } from '../../../sim/types.ts'
import type { Place, SettlementLayout, TerrainField } from '../types.ts'
import { smooth } from './floraMesh.ts'
import { CROP_PATCH, CROPS, PLANT } from './floraPlants.ts'
import { CLUMPS, clumpOf, TREE, TREES } from './floraTrees.ts'

/** Variant ids: trees, then clumps, then small plants. */
export const CLUMP_BASE = TREES.length
export const PLANT_BASE = CLUMP_BASE + CLUMPS.length

export const TREE_CHUNK = 96, CLUMP_CHUNK = 384, PLANT_CHUNK = 32
const TREE_STEP = 8, CLUMP_STEP = 32, PLANT_STEP = 1.6

/** Instance records split the way the GPU wants them: x y z scale · yaw variant hue state+crowding. */
export interface Batch { n: number; a: Float32Array; b: Float32Array }
export const EMPTY: Batch = { n: 0, a: new Float32Array(0), b: new Float32Array(0) }

// ───────── noise
const NOISE_N = 256
const noiseTable = (() => { const r = new Rng(9173); return Float32Array.from({ length: NOISE_N * NOISE_N }, () => r.next()) })()
/** Value noise 0..1, unit wavelength. */
export function noise2(x: number, z: number): number {
  const x0 = Math.floor(x), z0 = Math.floor(z), fx = x - x0, fz = z - z0, sx = fx * fx * (3 - 2 * fx), sz = fz * fz * (3 - 2 * fz), m = NOISE_N - 1
  const a = (z0 & m) * NOISE_N, b = ((z0 + 1) & m) * NOISE_N, i = x0 & m, j = (x0 + 1) & m, t = noiseTable
  return (t[a + i]! * (1 - sx) + t[a + j]! * sx) * (1 - sz) + (t[b + i]! * (1 - sx) + t[b + j]! * sx) * sz
}
const patchy = (seed: number, x: number, z: number, size: number): number => noise2(x / size + (seed & 255), z / size + ((seed >> 8) & 255)) * 0.68 + noise2(x / size * 2.7 + 31, z / size * 2.7 + 17) * 0.32

// ───────── which plants grow where
type Mix = readonly (readonly [kind: number, weight: number, small: number, large: number])[]
const T = TREE
/** Per biome: trees inside woods, scattered plants outside, and how dense those are. */
const TREES_BY_BIOME: Record<number, { woods: Mix; open: Mix; scatter: number }> = {
  4: { woods: [[T.BIRCH, 1, 0.16, 0.32], [T.SHRUB, 2, 0.3, 0.7]], open: [[T.SHRUB, 1, 0.22, 0.5], [T.SCRUB, 2, 0.3, 0.7]], scatter: 0.07 },
  5: { woods: [[T.SPRUCE, 4, 0.5, 1.12], [T.SPRUCE2, 3, 0.4, 1.1], [T.PINE, 1.6, 0.7, 1.05], [T.BIRCH, 1.5, 0.6, 1.05]], open: [[T.SHRUB, 2, 0.4, 0.8], [T.SPRUCE2, 1, 0.25, 0.8], [T.BIRCH2, 1, 0.5, 0.9]], scatter: 0.05 },
  6: { woods: [[T.OAK, 2.4, 0.55, 1.05], [T.OAK2, 2, 0.6, 1.05], [T.BEECH, 2.4, 0.5, 1.1], [T.MAPLE, 1.8, 0.5, 1.05], [T.BIRCH, 1, 0.6, 1.05], [T.PINE2, 0.5, 0.7, 1.05], [T.SHRUB, 1.1, 0.6, 1.2]], open: [[T.SHRUB, 4, 0.5, 1.15], [T.OAK, 1, 0.7, 1.05], [T.BIRCH2, 0.6, 0.6, 1]], scatter: 0.045 },
  7: { woods: [[T.SPRUCE, 4, 0.8, 1.6], [T.SPRUCE2, 2, 0.6, 1.5], [T.PINE, 1, 0.9, 1.4], [T.MAPLE, 1.6, 0.6, 1.1], [T.SHRUB, 0.8, 0.7, 1.3]], open: [[T.SHRUB, 3, 0.6, 1.3], [T.MAPLE, 1, 0.6, 1]], scatter: 0.08 },
  8: { woods: [[T.OAK, 2, 0.6, 1], [T.MAPLE, 1, 0.6, 1], [T.BIRCH2, 1, 0.6, 1], [T.SHRUB, 1.5, 0.6, 1.2]], open: [[T.SHRUB, 5, 0.45, 1], [T.OAK, 1, 0.7, 1]], scatter: 0.016 },
  9: { woods: [[T.PINE2, 2, 0.45, 0.8], [T.OAK, 1, 0.35, 0.6], [T.SHRUB, 2, 0.7, 1.4]], open: [[T.SCRUB, 5, 0.6, 1.5], [T.SHRUB, 2, 0.5, 1.1], [T.OAK, 0.25, 0.3, 0.5], [T.SNAG, 0.08, 0.3, 0.5]], scatter: 0.42 },
  10: { woods: [[T.ACACIA, 3, 0.75, 1.25], [T.ACACIA2, 3, 0.7, 1.2], [T.SHRUB, 1, 0.7, 1.4]], open: [[T.ACACIA2, 1.4, 0.7, 1.15], [T.ACACIA, 1, 0.8, 1.2], [T.SCRUB, 4, 0.7, 1.6], [T.SNAG, 0.1, 0.35, 0.6]], scatter: 0.07 },
  11: { woods: [[T.EMERGENT, 1, 0.7, 0.95], [T.JUNGLE, 4, 0.7, 1.25], [T.JUNGLE2, 4, 0.55, 1.2], [T.PALM, 1.3, 0.7, 1.2], [T.PALM2, 1, 0.7, 1.2]], open: [[T.JUNGLE2, 2, 0.4, 0.9], [T.PALM2, 1.5, 0.6, 1.1], [T.SHRUB, 3, 0.7, 1.5]], scatter: 0.12 },
  12: { woods: [[T.PALM, 2, 0.75, 1.1], [T.PALM2, 2, 0.7, 1.1], [T.ACACIA2, 1, 0.5, 0.9]], open: [[T.SCRUB, 5, 0.4, 1.1], [T.CACTUS, 1.3, 0.7, 1.15], [T.CACTUS2, 1.3, 0.6, 1.1]], scatter: 0.12 },
  13: { woods: [[T.BIRCH, 2, 0.6, 1], [T.BIRCH2, 2, 0.6, 1], [T.MAPLE, 1, 0.5, 0.9], [T.SHRUB, 2, 0.7, 1.4], [T.SNAG2, 0.3, 0.6, 1]], open: [[T.SHRUB, 3, 0.6, 1.3], [T.BIRCH, 1, 0.4, 0.8]], scatter: 0.07 },
  14: { woods: [[T.SPRUCE2, 3, 0.35, 0.85], [T.PINE2, 2, 0.35, 0.8], [T.SHRUB, 1, 0.4, 0.8]], open: [[T.SCRUB, 3, 0.4, 0.9], [T.SPRUCE2, 1, 0.2, 0.5]], scatter: 0.05 },
}
const P = PLANT
type Under = readonly (readonly [kind: number, woods: number, open: number, small: number, large: number])[]
/** Undergrowth: chance per 1.6 m candidate inside woods and in the open. */
const PLANTS_BY_BIOME: Record<number, Under> = {
  4: [[P.HEATH, 0.35, 0.3, 0.5, 1.1], [P.TUSSOCK, 0.1, 0.1, 0.4, 0.7], [P.WHITE, 0.02, 0.05, 0.5, 0.8]],
  5: [[P.FERN, 0.12, 0, 0.7, 1.2], [P.HEATH, 0.22, 0.16, 0.7, 1.3], [P.TUSSOCK, 0.04, 0.12, 0.5, 0.9], [P.WHITE, 0.02, 0.05, 0.6, 1], [P.LOG, 0.004, 0, 0.7, 1.3]],
  6: [[P.FERN, 0.2, 0, 0.7, 1.35], [P.VIOLET, 0.09, 0.03, 0.6, 1], [P.WHITE, 0.05, 0.05, 0.7, 1.1], [P.YELLOW, 0.01, 0.06, 0.7, 1.1], [P.RED, 0, 0.02, 0.7, 1.1], [P.TUSSOCK, 0.02, 0.07, 0.5, 0.9], [P.LOG, 0.004, 0, 0.8, 1.4]],
  7: [[P.FERN, 0.42, 0.06, 0.9, 1.8], [P.HERB, 0.03, 0.02, 0.5, 0.9], [P.TUSSOCK, 0.02, 0.1, 0.6, 1], [P.WHITE, 0.03, 0.04, 0.7, 1.1], [P.LOG, 0.008, 0, 1, 1.9]],
  8: [[P.TUSSOCK, 0.08, 0.15, 0.5, 1.05], [P.YELLOW, 0.03, 0.045, 0.7, 1.2], [P.WHITE, 0.03, 0.04, 0.7, 1.2], [P.RED, 0, 0.025, 0.7, 1.2], [P.VIOLET, 0.03, 0.03, 0.7, 1.2]],
  9: [[P.HEATH, 0.15, 0.17, 0.7, 1.5], [P.TUSSOCK, 0.1, 0.13, 0.6, 1], [P.YELLOW, 0.02, 0.03, 0.7, 1.1], [P.VIOLET, 0.01, 0.02, 0.7, 1.1], [P.AGAVE, 0, 0.004, 0.6, 1.2]],
  10: [[P.TUSSOCK, 0.2, 0.32, 0.8, 1.5], [P.AGAVE, 0.005, 0.003, 0.7, 1.4], [P.RED, 0, 0.008, 0.7, 1]],
  11: [[P.HERB, 0.2, 0.06, 0.6, 1.4], [P.FERN, 0.22, 0.04, 0.9, 1.8], [P.RED, 0.01, 0.01, 0.8, 1.2], [P.LOG, 0.006, 0, 1, 2], [P.TUSSOCK, 0, 0.12, 0.8, 1.4]],
  12: [[P.HEATH, 0.04, 0.022, 0.5, 1.2], [P.AGAVE, 0.05, 0.01, 0.6, 1.3], [P.TUSSOCK, 0.16, 0.014, 0.5, 0.9]],
  13: [[P.TUSSOCK, 0.18, 0.26, 0.8, 1.4], [P.FERN, 0.12, 0, 0.8, 1.4], [P.YELLOW, 0.02, 0.05, 0.8, 1.2], [P.REEDS, 0.02, 0.05, 0.6, 0.9], [P.LOG, 0.004, 0, 0.8, 1.4]],
  14: [[P.HEATH, 0.18, 0.12, 0.5, 1.1], [P.TUSSOCK, 0.08, 0.09, 0.4, 0.8], [P.VIOLET, 0.02, 0.05, 0.5, 0.8], [P.WHITE, 0.02, 0.05, 0.5, 0.8]],
}
/** Grass per biome: cover in the open, cover in woods, blade height in metres. */
export const GRASS_BY_BIOME: Record<number, readonly [number, number, number]> = {
  4: [0.5, 0.35, 0.16], 5: [0.7, 0.28, 0.26], 6: [0.95, 0.34, 0.34], 7: [0.9, 0.35, 0.36], 8: [1, 0.6, 0.46], 9: [0.45, 0.35, 0.3], 10: [0.8, 0.7, 0.62], 11: [0.8, 0.22, 0.42], 12: [0.03, 0.3, 0.22], 13: [1, 0.7, 0.55], 14: [0.5, 0.3, 0.2],
}

// ───────── ground taken by people
export const NO_TREE = 1, NO_GRASS = 2, IN_FIELD = 4, GRAZED = 8
interface Rect { x: number; z: number; w: number; d: number; rot: number }
/** The planner publishes more than the shared interface; use it when present. */
type Extras = Partial<{ paddocks: Rect[]; runways: Rect[]; rails: number[][]; aqueducts: number[][]; fixtures: { x: number; z: number; type: string }[]; camps: { x: number; z: number; r: number }[]; front: { x: number; z: number } | null }>
export class GroundMask {
  private readonly flags: Uint8Array
  private readonly n: number
  private readonly half: number
  private readonly step: number
  private readonly cx: number
  private readonly cz: number
  constructor(layout: SettlementLayout, extent: number) {
    const x = layout as SettlementLayout & Extras, { center: c } = layout
    let r = layout.radius
    const reach = (px: number, pz: number, m: number): void => { r = Math.max(r, Math.max(Math.abs(px - c.x), Math.abs(pz - c.z)) + m) }
    for (const b of layout.buildings) reach(b.x, b.z, b.w + b.d)
    for (const f of [...layout.fields, ...(x.paddocks ?? []), ...(x.runways ?? [])]) reach(f.x, f.z, Math.max(f.w, f.d))
    // Soldiers cut the trees of their camp and trample its grass; where they fought, the field is open.
    const camps = x.camps ?? [], front = x.front ? [{ x: x.front.x, z: x.front.z }] : []
    for (const p of camps) reach(p.x, p.z, p.r + 10)
    for (const p of front) reach(p.x, p.z, 34)
    for (const road of layout.roads) for (let i = 0; i < road.points.length; i += 2) reach(road.points[i]!, road.points[i + 1]!, road.width + 8)
    this.half = Math.min(extent, r + 12); this.cx = c.x; this.cz = c.z
    this.step = this.half > 1400 ? 3 : this.half > 700 ? 2 : 1.25
    this.n = Math.ceil((this.half * 2) / this.step)
    this.flags = new Uint8Array(this.n * this.n)
    for (const f of layout.fields) { this.rect(f, 3.5, NO_TREE); this.rect(f, 0.3, IN_FIELD | NO_GRASS) }
    for (const f of x.paddocks ?? []) { this.rect(f, 2, NO_TREE); this.rect(f, 0, GRAZED) }
    for (const f of x.runways ?? []) { this.rect(f, 30, NO_TREE); this.rect(f, 0.5, NO_GRASS) }
    for (const b of layout.buildings) { this.rect(b, 4.5, NO_TREE); this.rect(b, 0.5, NO_GRASS) }
    for (const p of layout.plazas) { this.line([p.x, p.z, p.x, p.z], p.r + 3, NO_TREE); this.line([p.x, p.z, p.x, p.z], p.r * 0.92, NO_GRASS) }
    for (const p of camps) { this.line([p.x, p.z, p.x, p.z], p.r + 7, NO_TREE); this.line([p.x, p.z, p.x, p.z], p.r * 0.8, NO_GRASS) }
    for (const p of front) this.line([p.x, p.z, p.x, p.z], 30, NO_TREE)
    for (const road of layout.roads) { this.line(road.points, road.width / 2 + 2.6, NO_TREE); this.line(road.points, road.width / 2 + 0.1, NO_GRASS) }
    for (const p of [...(x.rails ?? []), ...(x.aqueducts ?? [])]) { this.line(p, 6, NO_TREE); this.line(p, 2, NO_GRASS) }
    if (layout.walls) { this.line(layout.walls.points, 5, NO_TREE); this.line(layout.walls.points, 1.5, NO_GRASS) }
    for (const f of x.fixtures ?? []) { this.line([f.x, f.z, f.x, f.z], 2.6, NO_TREE); this.line([f.x, f.z, f.x, f.z], f.type === 'fence' ? 0.3 : 0.9, NO_GRASS) }
  }
  at(x: number, z: number): number {
    const i = Math.floor((x - this.cx + this.half) / this.step), j = Math.floor((z - this.cz + this.half) / this.step)
    return i < 0 || j < 0 || i >= this.n || j >= this.n ? 0 : this.flags[j * this.n + i]!
  }
  private each(x0: number, z0: number, x1: number, z1: number, flag: number, inside: (x: number, z: number) => boolean): void {
    const { n, step, half, cx, cz } = this, lo = (v: number, c: number): number => Math.max(0, Math.floor((v - c + half) / step)), hi = (v: number, c: number): number => Math.min(n - 1, Math.ceil((v - c + half) / step))
    for (let j = lo(z0, cz); j <= hi(z1, cz); j++) for (let i = lo(x0, cx); i <= hi(x1, cx); i++) if (inside((i + 0.5) * step - half + cx, (j + 0.5) * step - half + cz)) this.flags[j * n + i]! |= flag
  }
  private rect(r: Rect, pad: number, flag: number): void {
    const c = Math.cos(r.rot), s = Math.sin(r.rot), w = r.w / 2 + pad, d = r.d / 2 + pad, q = Math.hypot(w, d)
    this.each(r.x - q, r.z - q, r.x + q, r.z + q, flag, (x, z) => { const dx = x - r.x, dz = z - r.z; return Math.abs(dx * c - dz * s) <= w && Math.abs(dx * s + dz * c) <= d })
  }
  private line(p: readonly number[], w: number, flag: number): void {
    for (let i = 0; i + 3 < p.length; i += 2) {
      const ax = p[i]!, az = p[i + 1]!, bx = p[i + 2]! - ax, bz = p[i + 3]! - az, l2 = bx * bx + bz * bz || 1
      this.each(Math.min(ax, ax + bx) - w, Math.min(az, az + bz) - w, Math.max(ax, ax + bx) + w, Math.max(az, az + bz) + w, flag, (x, z) => {
        const t = Math.max(0, Math.min(1, ((x - ax) * bx + (z - az) * bz) / l2))
        return (x - ax - bx * t) ** 2 + (z - az - bz * t) ** 2 <= w * w
      })
    }
  }
}

// ───────── the site

interface Fire { seed: number; cover: number }
/** Everything about a place that decides what grows where. */
export class Site {
  readonly field: TerrainField
  readonly layout: SettlementLayout | null
  readonly mask: GroundMask | null
  readonly seed: number
  /** Biome of the cell itself, used where the terrain reports a water biome on dry ground. */
  readonly biome: number
  /** Radius people keep open around their homes, 0 in the wild. */
  readonly clearing: number
  readonly centre: { x: number; z: number }
  fires: Fire[] = []
  /** 0..1 damage to crops from drought, blight or locusts now under way here. */
  wilt = 0
  /** Real forest cover of the cell before clearing. */
  readonly forest: number
  /** The real terrain already groups forest into woods; a flat stand-in needs clumping here. */
  private readonly clumped: boolean
  /** Someone here owns stone axes. */
  readonly feltTrees: boolean

  constructor(place: Place) {
    const { world, cell, field, layout } = place, p = world.planet, extra = field as TerrainField & Partial<{ clearing: number; forestAt: unknown }>
    this.field = field
    this.layout = layout
    this.mask = layout ? new GroundMask(layout, field.extent) : null
    this.seed = hashInts(world.meta.seedHash, cell, 733)
    this.biome = TREES_BY_BIOME[p.biome[cell]!] ? p.biome[cell]! : 8
    this.centre = layout?.center ?? { x: 0, z: 0 }
    this.clearing = layout ? Math.max(extra.clearing ?? 0, Math.min(layout.radius, 60)) : 0
    this.forest = p.forest[cell]!
    this.clumped = typeof extra.forestAt === 'function'
    const s = world.settlements.get(place.settlementId)
    this.feltTrees = !!s && bitHas(s.known, TECH_INDEX.stone_tools)
    this.observe(place)
  }
  /** Reads hazards again. Returns true when burnt ground changed. */
  observe({ world, cell, settlementId }: Place): boolean {
    const before = this.fires.map((f) => f.seed + Math.round(f.cover * 8)).join()
    this.fires = fires(world, cell, settlementId)
    this.wilt = wilt(world, cell)
    return before !== this.fires.map((f) => f.seed + Math.round(f.cover * 8)).join()
  }
  /** Woods 0..1 from the sampled cover. */
  woods(cover: number, x: number, z: number): number {
    if (this.clumped) return cover
    const n = patchy(this.seed, x, z, 150)
    return smooth(n - 0.14, n + 0.14, cover * 1.05) * (this.clearing > 0 ? smooth(this.clearing * 0.8, this.clearing * 1.5 + 20, Math.hypot(x - this.centre.x, z - this.centre.z)) : 1)
  }
  burnt(x: number, z: number, roll: number): boolean {
    for (const f of this.fires) if (patchy(f.seed, x, z, 210) < f.cover && roll < 0.86) return true
    return false
  }
}
/** Wildfires that burn here now, or burned here within the last dozen years according to the event log. */
function fires(world: World, cell: number, settlementId: number): Fire[] {
  const out: Fire[] = [], seen = new Set<number>()
  for (const h of world.hazards.all()) if (h.kind === 'wildfire' && h.startTick <= world.tick && (h.cell === cell || h.cells.includes(cell))) {
    seen.add(h.eventId)
    out.push({ seed: hashInts(h.id, 77), cover: 0.3 + 0.45 * h.severity })
  }
  for (const e of world.history.recent) {
    const years = (world.tick - e.tick) / 4
    if (e.type !== 'wildfire' || years > 12 || seen.has(e.id) || (e.cell !== cell && !(settlementId > 0 && e.settlements.includes(settlementId)))) continue
    const severity = Number(e.data['severity'] ?? 0.4)
    out.push({ seed: hashInts(e.id, 78), cover: (0.3 + 0.4 * (Number.isFinite(severity) ? severity : 0.4)) * (1 - years / 14) })
  }
  return out
}
function wilt(world: World, cell: number): number {
  let w = 0
  for (const h of world.hazards.all()) if ((h.kind === 'blight' || h.kind === 'locusts' || h.kind === 'drought') && h.startTick <= world.tick && (h.cell === cell || h.cells.includes(cell))) w = Math.max(w, h.severity)
  return w
}

// ───────── chunk builders

const CAP = 4096
const wa = new Float32Array(CAP * 4), wb = new Float32Array(CAP * 4)
let wn = 0
function put(x: number, y: number, z: number, scale: number, yaw: number, variant: number, hue: number, state: number, crowd: number): void {
  if (wn >= CAP) return
  const o = wn++ * 4
  wa[o] = x; wa[o + 1] = y; wa[o + 2] = z; wa[o + 3] = scale
  wb[o] = yaw; wb[o + 1] = variant; wb[o + 2] = hue; wb[o + 3] = state + Math.max(0, Math.min(1, crowd)) * 0.98
}
const take = (): Batch => { const b = { n: wn, a: wa.slice(0, wn * 4), b: wb.slice(0, wn * 4) }; wn = 0; return b }

/** Coarse ground samples of a chunk; terrain.sample is the expensive call, so plants interpolate between these. */
const NODES = 7
const lat = { forest: new Float32Array(NODES * NODES), veg: new Float32Array(NODES * NODES), moist: new Float32Array(NODES * NODES), biome: new Uint8Array(NODES * NODES), river: new Float32Array(NODES * NODES), wet: false }
function lattice(site: Site, x0: number, z0: number, size: number, n: number): void {
  const step = size / (n - 1)
  lat.wet = false
  for (let j = 0, k = 0; j < n; j++) for (let i = 0; i < n; i++, k++) {
    const x = x0 + i * step, z = z0 + j * step, s = site.field.sample(x, z)
    lat.forest[k] = site.woods(s.forest, x, z); lat.veg[k] = s.vegetation; lat.moist[k] = s.moisture; lat.river[k] = s.river
    lat.biome[k] = TREES_BY_BIOME[s.biome] ? s.biome : s.biome === 3 ? 3 : site.biome
    if (!lat.wet && (s.river > 0 || site.field.waterAt(x, z) > -1e4)) lat.wet = true
  }
}
function lerpAt(a: Float32Array, n: number, u: number, v: number): number {
  const x = u * (n - 1), z = v * (n - 1), i = Math.min(n - 2, x | 0), j = Math.min(n - 2, z | 0), fx = x - i, fz = z - j, k = j * n + i
  return (a[k]! * (1 - fx) + a[k + 1]! * fx) * (1 - fz) + (a[k + n]! * (1 - fx) + a[k + n + 1]! * fx) * fz
}
const near = (n: number, u: number, v: number): number => Math.round(v * (n - 1)) * n + Math.round(u * (n - 1))

/** Four independent numbers 0..1 for a grid point. */
const h4 = [0, 0, 0, 0] as [number, number, number, number]
function dice(seed: number, i: number, j: number): void {
  let h = hashInts(seed, i, j)
  for (let k = 0; k < 4; k++) { h4[k] = h / 4294967296; h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) + 0x9e3779b9 >>> 0; h = (h ^ (h >>> 13)) >>> 0 }
}
function choose(mix: Mix, roll: number): Mix[number] {
  let sum = 0
  for (const m of mix) sum += m[1]
  let r = roll * sum
  for (const m of mix) { r -= m[1]; if (r < 0) return m }
  return mix[mix.length - 1]!
}

/** Single trees and bushes of one chunk; `extras` holds the stumps and logs that belong to them. */
export function buildTreeChunk(site: Site, cx: number, cz: number): { trees: Batch; extras: Batch } {
  const x0 = cx * TREE_CHUNK, z0 = cz * TREE_CHUNK, n = TREE_CHUNK / TREE_STEP, stumps: number[] = []
  lattice(site, x0, z0, TREE_CHUNK, NODES)
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const gi = cx * n + i, gj = cz * n + j
    dice(site.seed, gi, gj)
    const [r0, r1, r2, r3] = h4, x = (gi + 0.5 + (r2 - 0.5) * 0.95) * TREE_STEP, z = (gj + 0.5 + (r3 - 0.5) * 0.95) * TREE_STEP
    const u = (x - x0) / TREE_CHUNK, v = (z - z0) / TREE_CHUNK, uc = Math.max(0, Math.min(1, u)), vc = Math.max(0, Math.min(1, v))
    const biome = lat.biome[near(NODES, uc, vc)]!, set = TREES_BY_BIOME[biome]
    if (!set) continue
    let woods = lerpAt(lat.forest, NODES, uc, vc)
    const veg = lerpAt(lat.veg, NODES, uc, vc), d = site.clearing > 0 ? Math.hypot(x - site.centre.x, z - site.centre.z) : Infinity
    if (biome === 12) woods = Math.max(woods, smooth(0.5, 0.75, lerpAt(lat.moist, NODES, uc, vc)) * 0.4)
    const pWood = Math.min(0.97, woods * 1.25), pOpen = set.scatter * (0.3 + 0.9 * veg) * (d < site.clearing ? 0.3 : 1)
    const inWood = r0 < pWood, inOpen = !inWood && r0 < pWood + pOpen * (1 - pWood)
    if (!inWood && !inOpen) {
      // Felled ground around the homes of people who have axes.
      if (site.feltTrees && d < site.clearing * 2 + 60) {
        const ring = smooth(site.clearing * 0.5, site.clearing * 0.85, d) * (1 - smooth(site.clearing * 1.35, site.clearing * 1.8 + 40, d))
        if (r1 < ring * site.forest * 0.5 && ((site.mask?.at(x, z) ?? 0) & (NO_TREE | NO_GRASS)) === 0 && site.field.waterAt(x, z) < -1e4) stumps.push(x, z, r2, r3)
      }
      continue
    }
    if (site.mask && site.mask.at(x, z) & NO_TREE) continue
    if (lat.wet && site.field.waterAt(x, z) > -1e4) continue
    let [kind, , lo, hi] = choose(inWood ? set.woods : set.open, r1)
    const size = hashInts(gi, gj, 5) / 4294967296, hue = hashInts(gi, gj, 6) / 4294967296, fate = hashInts(gi, gj, 7) / 4294967296
    // Palms need water within reach of their roots.
    if (biome === 12 && (kind === TREE.PALM || kind === TREE.PALM2) && lerpAt(lat.moist, NODES, uc, vc) < 0.3) { if (size > 0.45) continue; kind = TREE.ACACIA2; hi = lo }
    let state = 0, scale = lo + (hi - lo) * Math.pow(size, inWood ? 0.75 : 1)
    if (site.fires.length && site.burnt(x, z, fate)) { state = 2; if (fate < 0.3) { kind = TREE.SNAG + (size > 0.5 ? 1 : 0); scale = 0.6 + size * 0.5 } }
    else if (inWood && fate < 0.012) { if (fate < 0.007 && biome !== 12) { kind = TREE.SNAG + (size > 0.5 ? 1 : 0); scale = 0.5 + size * 0.6 } else state = 1 }
    put(x, site.field.heightAt(x, z) - 0.05, z, scale, r3 * 6.283 + size, kind, hue, state, inWood ? woods : 0)
  }
  const trees = take()
  for (let k = 0; k < stumps.length; k += 4) put(stumps[k]!, site.field.heightAt(stumps[k]!, stumps[k + 1]!), stumps[k + 1]!, 0.75 + stumps[k + 2]! * 0.75, stumps[k + 3]! * 6.28, PLANT_BASE + PLANT.STUMP, stumps[k + 2]!, 0, 0)
  return { trees, extras: take() }
}

/** Groups of trees for the horizon. */
export function buildClumpChunk(site: Site, cx: number, cz: number): Batch {
  const x0 = cx * CLUMP_CHUNK, z0 = cz * CLUMP_CHUNK, n = CLUMP_CHUNK / CLUMP_STEP
  lattice(site, x0, z0, CLUMP_CHUNK, NODES)
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const gi = cx * n + i, gj = cz * n + j
    dice(site.seed + 1, gi, gj)
    const [r0, r1, r2, r3] = h4, x = (gi + 0.5 + (r2 - 0.5) * 0.9) * CLUMP_STEP, z = (gj + 0.5 + (r3 - 0.5) * 0.9) * CLUMP_STEP
    const u = Math.max(0, Math.min(1, (x - x0) / CLUMP_CHUNK)), v = Math.max(0, Math.min(1, (z - z0) / CLUMP_CHUNK)), set = TREES_BY_BIOME[lat.biome[near(NODES, u, v)]!]
    if (!set) continue
    const woods = lerpAt(lat.forest, NODES, u, v)
    if (r0 > woods * 1.1) continue
    const biome = lat.biome[near(NODES, u, v)]!, [kind, , lo, hi] = choose(set.woods, r1)
    let c = clumpOf(kind)
    // Birches stand among other trees except in the north, so whole groups of them are rare.
    if (c === 1 && biome !== 5 && r3 > 0.25) c = 0
    if (c < 0 || (lat.wet && site.field.waterAt(x, z) > -1e4) || (site.mask && site.mask.at(x, z) & (NO_TREE | NO_GRASS))) continue
    const state = site.fires.length && site.burnt(x, z, r1) ? 2 : 0
    put(x, site.field.heightAt(x, z) - 1.2, z, Math.pow((lo + hi) * 0.5, 0.6) * (0.9 + 0.3 * r2), 0, CLUMP_BASE + c, r3, state, 0.9)
  }
  return take()
}

/** Ferns, flowers, reeds, tussocks and heath of one chunk. */
export function buildPlantChunk(site: Site, cx: number, cz: number): Batch {
  const x0 = cx * PLANT_CHUNK, z0 = cz * PLANT_CHUNK, n = PLANT_CHUNK / PLANT_STEP, N = 5, f = site.field
  lattice(site, x0, z0, PLANT_CHUNK, N)
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const gi = cx * n + i, gj = cz * n + j
    dice(site.seed + 2, gi, gj)
    const [r0, r1, r2, r3] = h4, x = (gi + r2) * PLANT_STEP, z = (gj + r3) * PLANT_STEP, u = (x - x0) / PLANT_CHUNK, v = (z - z0) / PLANT_CHUNK
    const biome = lat.biome[near(N, u, v)]!, set = PLANTS_BY_BIOME[biome]
    if (!set) continue
    const flags = site.mask?.at(x, z) ?? 0
    if (flags & (NO_GRASS | IN_FIELD)) continue
    const woods = lerpAt(lat.forest, N, u, v), veg = lerpAt(lat.veg, N, u, v), size = hashInts(gi, gj, 9) / 4294967296, grazed = flags & GRAZED ? 0.15 : 1
    if (lat.wet) {
      // Reeds stand in the shallows and just above them.
      const y = f.heightAt(x, z), w = f.waterAt(x, z), wet = w > -1e4
      const edge = wet ? w - y < 0.55 : f.waterAt(x + 2.5, z) > -1e4 || f.waterAt(x - 2.5, z) > -1e4 || f.waterAt(x, z + 2.5) > -1e4 || f.waterAt(x, z - 2.5) > -1e4
      if (edge && biome !== 3 && lerpAt(lat.moist, N, u, v) > 0.22 && r0 < 0.72 * smooth(0.4, 0.62, patchy(site.seed + 5, x, z, 26))) { put(x, y - 0.05, z, 0.6 + size * 0.55, r1 * 6.28, PLANT_BASE + PLANT.REEDS, size, 0, 0); continue }
      if (wet) continue
    }
    // Flowers gather in drifts of one kind; everything else thins and thickens with the soil.
    const drift = patchy(site.seed + 3, x, z, 19), thick = 0.35 + 1.3 * patchy(site.seed + 4, x, z, 34)
    let roll = r0, burnt = false
    for (const [kind, inWoods, inOpen, lo, hi] of set) {
      const flower = kind >= PLANT.WHITE && kind <= PLANT.RED
      let p = (inWoods * woods + inOpen * (1 - woods)) * (0.25 + veg) * grazed
      if (flower) p *= 4.2 * smooth(0.62, 0.8, 1 - Math.abs(drift - (0.2 + (kind - PLANT.WHITE) * 0.2)) * 3.4)
      else p *= thick
      if (roll >= p) { roll -= p; continue }
      burnt = site.fires.length > 0 && site.burnt(x, z, r1)
      if (!burnt || kind === PLANT.LOG) put(x, f.heightAt(x, z) - 0.02, z, lo + (hi - lo) * size, r1 * 6.28, PLANT_BASE + kind, r3, burnt ? 2 : 0, 0)
      break
    }
  }
  return take()
}

/** Planted rows of one field. */
export function buildField(site: Site, i: number): Batch {
  const q = site.layout!.fields[i]!, c = Math.cos(q.rot), s = Math.sin(q.rot), nx = Math.floor((q.w - 1) / CROP_PATCH), nz = Math.floor((q.d - 1) / CROP_PATCH)
  const kind = PLANT_BASE + CROPS[((q.crop % CROPS.length) + CROPS.length) % CROPS.length]!
  // One tone per field: neighbours differ, patches within a field never do.
  const shade = hashInts(site.seed, i, 3) / 4294967296
  for (let b = 0; b < nz; b++) for (let a = 0; a < nx; a++) {
    const u = (a - (nx - 1) / 2) * CROP_PATCH, v = (b - (nz - 1) / 2) * CROP_PATCH, x = q.x + u * c + v * s, z = q.z - u * s + v * c
    if (site.field.waterAt(x, z) > -1e4) continue
    put(x, site.field.heightAt(x, z) - 0.03, z, 1, q.rot, kind, shade, 0, 0)
  }
  return take()
}
