import { hashInts } from '../../../sim/core/rng.ts'
import type { World } from '../../../sim/types.ts'
import { carveDrainage } from './terrainErosion.ts'
import { buildGeography, geographyKey, macroAt, MACRO_N, MACRO_STEP, projectCells, SPAN, type Geography, type NearCell } from './terrainMacro.ts'
import { clamp, makeNoise, makePatchNoise, mix, smooth, type Noise2 } from './terrainNoise.ts'
import { buildRivers, SEG, type Rivers } from './terrainRivers.ts'

/** Three nested square height maps, LEVEL_N samples across, far to near. Level l covers half-size STEPS[l] * LEVEL_N / 2. */
export const LEVEL_N = 1024
export const STEPS = [40, 10, 2.5] as const
export const LEVELS = STEPS.length
export const HALF = STEPS.map((s) => (s * LEVEL_N) / 2) as [number, number, number]
const TILE = 64, TILES = LEVEL_N / TILE, SUB = TILE + 1
/** "No water here" in the water channel. */
export const DRY = -10000
/** Rounds the crest of each ridge octave to what 40 m samples can carry. */
const ROUND = [0.004, 0.015, 0.05, 0.14]
const VALLEY_STEP = 80, VALLEY_N = (SPAN * 2) / VALLEY_STEP
const DRAIN_STEP = 160, DRAIN_N = (SPAN * 2) / DRAIN_STEP

/** Scratch for one tile, shared because tiles are built one at a time. */
const up = new Float32Array(SUB * SUB), ground = new Float32Array(SUB * SUB), shoreS = new Float32Array(SUB * SUB), still = new Float32Array(SUB * SUB)
const macro = { base: new Float32Array(SUB * SUB), ridge: new Float32Array(SUB * SUB), hill: new Float32Array(SUB * SUB), dune: new Float32Array(SUB * SUB), relief: new Float32Array(SUB * SUB) }
const chanD = new Float32Array(TILE * TILE), chanY = new Float32Array(TILE * TILE), chanW = new Float32Array(TILE * TILE), chanS = new Int32Array(TILE * TILE)
const cols = new Float32Array(SUB + 8)

/** Catmull-Rom enlargement: fills SUB x SUB samples whose first sits at source position (x0, z0), `ratio` samples per source step. */
function enlarge(src: Float32Array, off: number, n: number, stride: number, x0: number, z0: number, ratio: number, out: Float32Array): void {
  const ix0 = Math.floor(x0) - 1, width = Math.floor(x0 + (SUB - 1) / ratio) + 3 - ix0
  for (let j = 0; j < SUB; j++) {
    const sz = z0 + j / ratio, iz = Math.floor(sz), t = sz - iz, t2 = t * t, t3 = t2 * t
    const a = -0.5 * t3 + t2 - 0.5 * t, b = 1.5 * t3 - 2.5 * t2 + 1, c = -1.5 * t3 + 2 * t2 + 0.5 * t, d = 0.5 * t3 - 0.5 * t2
    const r0 = clamp(iz - 1, 0, n - 1) * n, r1 = clamp(iz, 0, n - 1) * n, r2 = clamp(iz + 1, 0, n - 1) * n, r3 = clamp(iz + 2, 0, n - 1) * n
    for (let i = 0; i < width; i++) {
      const x = clamp(ix0 + i, 0, n - 1)
      cols[i] = a * src[(r0 + x) * stride + off]! + b * src[(r1 + x) * stride + off]! + c * src[(r2 + x) * stride + off]! + d * src[(r3 + x) * stride + off]!
    }
    for (let i = 0, o = j * SUB; i < SUB; i++, o++) {
      const sx = x0 + i / ratio, k = Math.floor(sx), u = sx - k, u2 = u * u, u3 = u2 * u, m = k - 1 - ix0
      out[o] = (-0.5 * u3 + u2 - 0.5 * u) * cols[m]! + (1.5 * u3 - 2.5 * u2 + 1) * cols[m + 1]! + (-1.5 * u3 + 2 * u2 + 0.5 * u) * cols[m + 2]! + (0.5 * u3 - 0.5 * u2) * cols[m + 3]!
    }
  }
}

/**
 * The shape of the land around one cell. Tiles are computed on first use, each level adding finer relief to the one above,
 * so asking for a height near the origin costs little and the far country can be filled in over later frames.
 */
export class TerrainCore {
  readonly key: number
  readonly cells: NearCell[]
  readonly geo: Geography
  readonly rivers: Rivers
  readonly patch: Uint8Array
  /** Height and water level (or DRY) per sample, all levels one after another. */
  readonly data = new Float32Array(LEVELS * LEVEL_N * LEVEL_N * 2)
  /** Direction and strength of the current in rivers, x and z per sample, -127..127. Zero in still water. */
  readonly flow = new Int8Array(LEVELS * LEVEL_N * LEVEL_N * 2)
  private readonly ready = new Uint8Array(LEVELS * TILES * TILES)
  private readonly noise: Noise2
  private readonly warp: Noise2
  private readonly cliffs: number
  private readonly wind: { x: number; z: number }
  private readonly valley: Float32Array
  private readonly drained: Float32Array

  constructor(world: World, cell: number, key: number, cells: NearCell[]) {
    this.key = key
    this.cells = cells
    const seed = hashInts(world.meta.seedHash, cell, 401)
    this.noise = makeNoise(seed)
    this.warp = makeNoise(seed + 1)
    this.patch = makePatchNoise(hashInts(world.meta.seedHash, 402))
    this.geo = buildGeography(world, cells)
    this.rivers = buildRivers(world, cells, this.geo, this.warp)
    this.valley = this.carveValleys()
    this.drained = this.drain(seed)
    this.cliffs = (seed % 1000) / 1000
    const a = ((seed >>> 10) % 628) / 100
    this.wind = { x: Math.cos(a), z: Math.sin(a) }
  }

  /** Branching valleys and divides of the high country, on a 160 m grid. */
  private drain(seed: number): Float32Array {
    const n = DRAIN_N, { geo, noise, valley } = this
    const slope = new Float32Array(n * n), base = new Float32Array(n * n), fixed = new Uint8Array(n * n), start = new Float32Array(n * n)
    for (let j = 0, k = 0; j < n; j++) {
      const z = j * DRAIN_STEP - SPAN
      for (let i = 0; i < n; i++, k++) {
        const x = i * DRAIN_STEP - SPAN, r = Math.sqrt(x * x + z * z), v = (j * 2 * VALLEY_N + i * 2) * 2
        const s = (macroAt(geo.ridge, x, z) * 0.62 + macroAt(geo.hill, x, z) * 0.7) / 900 * (0.8 + 0.8 * noise(x / 4300 + 70, z / 4300))
        slope[k] = Math.max(0.004, s) * smooth(250, 2100, r)
        base[k] = macroAt(geo.base, x, z) * geo.calm(r)
        const edge = Math.min(i, j, n - 1 - i, n - 1 - j)
        if (r < 560 || valley[v]! > 0.8 || macroAt(geo.land, x, z) < 0.04) fixed[k] = 1
        else start[k] = slope[k]! * (520 + 420 * noise(x / 1700, z / 1700) + 160 * noise(x / 560, z / 560 + 3))
        if (edge === 0) { fixed[k] = 1; start[k] = slope[k]! * 420 }
      }
    }
    return carveDrainage(n, DRAIN_STEP, slope, base, fixed, start, seed)
  }

  /** Wide, smooth valleys: weight and floor height on an 80 m grid. */
  private carveValleys(): Float32Array {
    const n = VALLEY_N, out = new Float32Array(n * n * 2), sum = new Float32Array(n * n), { segs, count } = this.rivers
    let skip = 0
    for (let i = 0; i < count; i++) {
      const o = i * SEG, x0 = segs[o]!, z0 = segs[o + 1]!, len = Math.hypot(segs[o + 4]! - x0, segs[o + 5]! - z0)
      // Near the origin segments are short; every fourth is dense enough for an 80 m grid.
      if (len < 40 && skip++ % 4 !== 0) continue
      const hw = segs[o + 3]!, y = segs[o + 2]!, r = 110 + 150 * Math.min(1, hw / 3) + hw * 9, r2 = r * r
      const i0 = Math.max(0, Math.ceil((x0 - r + SPAN) / VALLEY_STEP)), i1 = Math.min(n - 1, Math.floor((x0 + r + SPAN) / VALLEY_STEP))
      const j0 = Math.max(0, Math.ceil((z0 - r + SPAN) / VALLEY_STEP)), j1 = Math.min(n - 1, Math.floor((z0 + r + SPAN) / VALLEY_STEP))
      for (let j = j0; j <= j1; j++) for (let k = i0; k <= i1; k++) {
        const dx = k * VALLEY_STEP - SPAN - x0, dz = j * VALLEY_STEP - SPAN - z0, d2 = dx * dx + dz * dz
        if (d2 >= r2) continue
        const q = 1 - d2 / r2, w = q * q * q * q * q, at = j * n + k
        sum[at]! += w
        out[at * 2 + 1]! += w * y
        if (q > out[at * 2]!) out[at * 2] = q
      }
    }
    for (let k = 0; k < sum.length; k++) if (sum[k]! > 0) { out[k * 2 + 1]! /= sum[k]!; out[k * 2] = out[k * 2]! ** 1.5 }
    return out
  }

  /** Makes sure the samples (i0..i1, j0..j1) of a level exist. */
  private need(l: number, i0: number, j0: number, i1: number, j1: number): void {
    const m = TILES - 1
    for (let tz = clamp(j0 >> 6, 0, m); tz <= clamp(j1 >> 6, 0, m); tz++) for (let tx = clamp(i0 >> 6, 0, m); tx <= clamp(i1 >> 6, 0, m); tx++) this.tile(l, tx, tz)
  }

  /** Builds one tile unless it exists. Returns true when it had to be built. */
  tile(l: number, tx: number, tz: number): boolean {
    const slot = l * TILES * TILES + tz * TILES + tx
    if (this.ready[slot]) return false
    const step = STEPS[l]!, i0 = tx * TILE, j0 = tz * TILE, wx = (i0 - LEVEL_N / 2) * step, wz = (j0 - LEVEL_N / 2) * step
    const ratio = MACRO_STEP / step, mx = (wx + SPAN) / MACRO_STEP, mz = (wz + SPAN) / MACRO_STEP
    if (l > 0) {
      const x = LEVEL_N / 2 - LEVEL_N / 8 + i0 / 4, z = LEVEL_N / 2 - LEVEL_N / 8 + j0 / 4
      this.need(l - 1, x - 1, z - 1, x + 18, z + 18)
      enlarge(this.data, (l - 1) * LEVEL_N * LEVEL_N * 2, LEVEL_N, 2, x, z, 4, up)
    }
    const { geo } = this
    enlarge(geo.land, 0, MACRO_N, 1, mx, mz, ratio, shoreS)
    enlarge(geo.water, 0, MACRO_N, 1, mx, mz, ratio, still)
    enlarge(geo.ridge, 0, MACRO_N, 1, mx, mz, ratio, macro.ridge)
    enlarge(geo.hill, 0, MACRO_N, 1, mx, mz, ratio, macro.hill)
    enlarge(geo.dune, 0, MACRO_N, 1, mx, mz, ratio, macro.dune)
    if (l === 0) { enlarge(this.drained, 0, DRAIN_N, 1, (wx + SPAN) / DRAIN_STEP, (wz + SPAN) / DRAIN_STEP, DRAIN_STEP / step, macro.relief); enlarge(geo.base, 0, MACRO_N, 1, mx, mz, ratio, macro.base); this.relief(wx, wz) } else this.refine(l, wx, wz, i0, j0)
    this.channels(l, wx, wz)
    const data = this.data, base = l * LEVEL_N * LEVEL_N
    for (let j = 0; j < TILE; j++) for (let i = 0; i < TILE; i++) {
      const o = (base + (j0 + j) * LEVEL_N + i0 + i) * 2, k = j * SUB + i, c = j * TILE + i
      const pool = shoreS[k]! < 0.42 ? still[k]! : DRY, run = chanD[c]! < Infinity ? chanY[c]! : DRY
      data[o] = ground[k]!
      if (run > DRY) {
        const { segs } = this.rivers, q = chanS[c]!, dx = segs[q + 4]! - segs[q]!, dz = segs[q + 5]! - segs[q + 1]!, l0 = Math.hypot(dx, dz) || 1
        const force = (127 * (0.35 + 0.65 * smooth(0.001, 0.03, (segs[q + 2]! - segs[q + 6]!) / l0))) / l0
        this.flow[o] = dx * force; this.flow[o + 1] = dz * force
      }
      data[o + 1] = Math.max(run, pool > ground[k]! || shoreS[k]! < 0.3 ? pool : DRY)
    }
    this.ready[slot] = 1
    return true
  }

  /** Level 0: mountains, hills, dunes, coasts and valleys at 40 m. */
  private relief(wx: number, wz: number): void {
    const { noise, warp, geo, wind, valley } = this, step = STEPS[0]
    for (let j = 0; j < TILE; j++) for (let i = 0; i < TILE; i++) {
      const k = j * SUB + i, x = wx + i * step, z = wz + j * step, r = Math.sqrt(x * x + z * z)
      const calm = geo.calm(r), soft = 0.05 + 0.95 * smooth(230, 1700, r)
      let s = shoreS[k]!
      const wl = still[k]!, hills = Math.max(0, macro.hill[k]!), dunes = macro.dune[k]!, ridges = Math.max(0, macro.ridge[k]!)
      if (s < 0.9) s += (noise(x / 1900, z / 1900) * 0.2 + noise(x / 610 + 9, z / 610) * 0.09 + noise(x / 215, z / 215 + 5) * 0.035) * smooth(160, 800, r) * (1 - Math.abs(s) * 0.6)
      let h = macro.base[k]! * calm
      if (s > -0.05) {
        const high = Math.max(0, macro.relief[k]!)
        h += high
        if (high > 6 && ridges > 3) {
          // Spurs and gullies too small for the drainage grid, stronger the higher the ground stands above its valley.
          let f = 1 / 1050, a = 1, sum = 0, w = 1
          for (let o = 0; o < 4; o++) {
            const n = noise((x + z * 0.35) * f + o * 17.3, (z - x * 0.35) * f - o * 9.1), t = 1 - Math.sqrt(n * n + ROUND[o]!)
            sum += (t * t - 0.42) * a * w
            w = clamp(t * t * 1.6, 0.15, 1)
            a *= 0.5; f *= 2.05
          }
          h += sum * Math.min(high * 0.42, 130) * Math.min(1, ridges / 150)
        }
        if (hills > 0.5) h += (noise(x / 1250 + 3, z / 1250) * 0.9 + noise(x / 530, z / 530 + 11) * 0.5 + noise(x / 230 + 23, z / 230) * 0.17) * hills * soft
        if (dunes > 0.5) {
          const along = x * wind.x + z * wind.z, across = z * wind.x - x * wind.z
          const w = (along + noise(across / 520, along / 900) * 150) / 235, t = w - Math.floor(w)
          const crest = t < 0.72 ? smooth(0, 0.72, t) : 1 - smooth(0.72, 1, t)
          h += crest * dunes * (0.05 + 0.95 * smooth(170, 800, r)) * (0.35 + 0.65 * smooth(-0.5, 0.6, noise(along / 1400, across / 1100 + 7)))
        }
        // Shallow relief everywhere, so even the settled plain is not a billiard table.
        h += noise(x / 340 - 4, z / 340) * 1.1 * smooth(60, 420, r)
      }
      const vk = this.valleyAt(x, z)
      if (vk > 0 && s > -0.1) {
        const floor = this.vFloor, run = 1 - vk
        h = mix(h, floor + 1.7 + run * 5, vk * vk * (3 - 2 * vk))
      }
      if (s < 0.62 && wl > DRY / 2) {
        // Distance to the shore, about: the land field falls from inland to open water over some kilometres.
        const d = s * 1750, cliff = smooth(0.05, 0.75, noise(x / 1500 + 50, z / 1500) + this.cliffs - 0.35)
        if (d > 0) {
          const over = Math.max(1.6, h - wl), rise = smooth(12, mix(950, clamp(over * 1.2, 170, 800), cliff), d)
          h = mix(wl + Math.min(d * 0.05, 2.6) + over * rise, h, smooth(0.45, 0.62, s))
        } else h = wl - Math.min(-d * 0.05, 9) - smooth(150, 1500, -d) * 70
      }
      shoreS[k] = s
      ground[k] = h
    }
  }

  private vFloor = 0
  private valleyAt(x: number, z: number): number {
    const fx = clamp((x + SPAN) / VALLEY_STEP, 0, VALLEY_N - 1.001), fz = clamp((z + SPAN) / VALLEY_STEP, 0, VALLEY_N - 1.001)
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, a = (j * VALLEY_N + i) * 2, b = a + VALLEY_N * 2, V = this.valley
    const w0 = V[a]! * (1 - u) * (1 - v), w1 = V[a + 2]! * u * (1 - v), w2 = V[b]! * (1 - u) * v, w3 = V[b + 2]! * u * v, w = w0 + w1 + w2 + w3
    if (w <= 1e-4) return 0
    this.vFloor = (V[a + 1]! * w0 + V[a + 3]! * w1 + V[b + 1]! * w2 + V[b + 3]! * w3) / w
    return w
  }

  /** Levels 1 and 2: crags on steep ground, soft bumps elsewhere, fading out toward the edge of the level. */
  private refine(l: number, wx: number, wz: number, i0: number, j0: number): void {
    const { noise } = this, step = STEPS[l]!, f0 = l === 1 ? 1 / 88 : 1 / 21, amp = l === 1 ? 1 : 0.27
    for (let j = 0; j < TILE; j++) for (let i = 0; i < TILE; i++) {
      const k = j * SUB + i, h = up[k]!, x = wx + i * step, z = wz + j * step
      const gx = (up[k + 1]! - h) / step, gz = (up[k + SUB]! - h) / step, slope = Math.sqrt(gx * gx + gz * gz)
      const gi = i0 + i, gj = j0 + j, edge = Math.min(gi, gj, LEVEL_N - 1 - gi, LEVEL_N - 1 - gj)
      const rock = smooth(0.3, 0.85, slope) * Math.min(1, macro.ridge[k]! / 60), r = Math.sqrt(x * x + z * z)
      const wet = still[k]! > h ? 0.3 : 1
      const soft = (0.1 + 0.9 * smooth(150, 900, r)) * (0.25 + Math.min(1, macro.hill[k]! / 26)) * wet
      const a = noise(x * f0, z * f0), b = noise(x * f0 * 2.07 + 5, z * f0 * 2.07)
      let d = (a * 1.15 + b * 0.5) * soft * (1 - rock)
      if (rock > 0) d += ((1 - Math.abs(a)) * 6.5 + (1 - Math.abs(b)) * 3.2 + noise(x * f0 * 4.2, z * f0 * 4.2 + 8) * 1.2 - 4.6) * rock
      ground[k] = h + d * amp * Math.min(1, edge / 14)
    }
  }

  /** Cuts river beds along the traced channels and leaves the water level in chanY. */
  private channels(l: number, wx: number, wz: number): void {
    const { segs } = this.rivers, step = STEPS[l]!, size = TILE * step
    chanD.fill(Infinity)
    this.rivers.near(wx - 160, wz - 160, wx + size + 160, wz + size + 160, (o) => {
      const x0 = segs[o]!, z0 = segs[o + 1]!, y0 = segs[o + 2]!, w0 = segs[o + 3]!, dx = segs[o + 4]! - x0, dz = segs[o + 5]! - z0, dy = segs[o + 6]! - y0, dw = segs[o + 7]! - w0
      // From far away brooks vanish; wider rivers keep at least a sample of width.
      if (l === 0 && w0 < 7) return
      const reach = Math.max(w0, w0 + dw) * 1.6 + 22 + step * 2
      const a0 = Math.max(0, Math.ceil((Math.min(x0, x0 + dx) - reach - wx) / step)), a1 = Math.min(TILE - 1, Math.floor((Math.max(x0, x0 + dx) + reach - wx) / step))
      const b0 = Math.max(0, Math.ceil((Math.min(z0, z0 + dz) - reach - wz) / step)), b1 = Math.min(TILE - 1, Math.floor((Math.max(z0, z0 + dz) + reach - wz) / step))
      const inv = 1 / Math.max(1e-6, dx * dx + dz * dz)
      for (let j = b0; j <= b1; j++) for (let i = a0; i <= a1; i++) {
        const px = wx + i * step - x0, pz = wz + j * step - z0, t = clamp((px * dx + pz * dz) * inv, 0, 1)
        const ex = px - dx * t, ez = pz - dz * t, hw = w0 + dw * t, d = Math.sqrt(ex * ex + ez * ez) - hw
        const k = j * TILE + i
        if (d < reach - hw && d < chanD[k]!) { chanD[k] = d; chanY[k] = y0 + dy * t; chanW[k] = hw; chanS[k] = o }
      }
    })
    for (let j = 0; j < TILE; j++) for (let i = 0; i < TILE; i++) {
      const c = j * TILE + i, d = chanD[c]!
      if (d === Infinity) continue
      const k = j * SUB + i, hw = chanW[c]!, y = (chanY[c] = Math.min(chanY[c]!, ground[k]! + 3)), wide = Math.max(hw, step * (l === 0 ? 1.05 : 0.75)), e = d + hw - wide
      // Water lies in the bed alone, not over every hollow beside it.
      if (e > 10 + step) chanD[c] = Infinity
      const inside = shoreS[k]! < 0.42 && still[k]! > ground[k]! + 0.4
      if (e < 0) {
        const t = 1 + e / wide, deep = Math.min(5.5, 0.55 + 0.11 * wide)
        ground[k] = Math.min(ground[k]!, y - deep * (1 - t * t))
      } else if (!inside) {
        // Bank: a low lip, then back to the lie of the land. Never below the water, or the river would leak.
        const lip = y + Math.min(e * 0.34, 1.3), w = 1 - smooth(3, 16 + hw * 0.6, e)
        ground[k] = Math.max(mix(ground[k]!, lip, w), e < 14 + step ? y + Math.min(e * 0.2, 0.6) : -Infinity)
      }
      if (inside) chanD[c] = Infinity
    }
  }

  /** True when every tile of every level exists. */
  finished(): boolean { return this.ready.every((r) => r === 1) }

  /** Tile coordinates of a level, middle first. */
  static spiral(): [number, number][] {
    const mid = (TILES - 1) / 2, out: [number, number][] = []
    for (let tz = 0; tz < TILES; tz++) for (let tx = 0; tx < TILES; tx++) out.push([tx, tz])
    const far = (t: [number, number]): number => Math.max(Math.abs(t[0] - mid), Math.abs(t[1] - mid))
    return out.sort((a, b) => far(a) - far(b))
  }

  /** Stand-in for a far tile that is not built yet: the large shapes only. It stays "missing", so exact heights are still computed on demand. */
  sketch(tx: number, tz: number): void {
    if (this.ready[tz * TILES + tx]) return
    const step = STEPS[0], i0 = tx * TILE, j0 = tz * TILE, wx = i0 * step - SPAN, wz = j0 * step - SPAN
    for (let j = 0; j < TILE; j++) for (let i = 0; i < TILE; i++) {
      const x = wx + i * step, z = wz + j * step, land = macroAt(this.geo.land, x, z), wl = macroAt(this.geo.water, x, z), o = ((j0 + j) * LEVEL_N + i0 + i) * 2
      const pool = land < 0.3 && wl > DRY / 2
      this.data[o] = land < 0 && pool ? wl + land * 60 : macroAt(this.geo.base, x, z) + this.drained[Math.min(DRAIN_N - 1, (j0 + j) >> 2) * DRAIN_N + Math.min(DRAIN_N - 1, (i0 + i) >> 2)]!
      this.data[o + 1] = pool ? wl : DRY
    }
  }

  /** Bilinear height (channel 0). About 20 ns once the tile exists. */
  heightAt(x: number, z: number): number {
    const a = Math.max(Math.abs(x), Math.abs(z)), l = a < HALF[2] - 4 ? 2 : a < HALF[1] - 16 ? 1 : 0, s = STEPS[l]!
    let fx = x / s + LEVEL_N / 2, fz = z / s + LEVEL_N / 2
    if (l === 0) { fx = clamp(fx, 0, LEVEL_N - 1.001); fz = clamp(fz, 0, LEVEL_N - 1.001) }
    const i = fx | 0, j = fz | 0, u = fx - i, v = fz - j
    this.touch(l, i, j)
    const o = ((l * LEVEL_N + j) * LEVEL_N + i) * 2, q = o + LEVEL_N * 2, d = this.data
    const p = d[o]! + (d[o + 2]! - d[o]!) * u
    return p + (d[q]! + (d[q + 2]! - d[q]!) * u - p) * v
  }
  private touch(l: number, i: number, j: number): void {
    const t = l * TILES * TILES, a = i >> 6, b = j >> 6, c = (i + 1) >> 6, e = (j + 1) >> 6, r = this.ready
    if (r[t + b * TILES + a] && r[t + e * TILES + c] && r[t + b * TILES + c] && r[t + e * TILES + a]) return
    this.need(l, i, j, i + 1, j + 1)
  }

  /** Water level at a point, whether or not the ground there is lower. DRY without water. */
  levelAt(x: number, z: number): number {
    const a = Math.max(Math.abs(x), Math.abs(z)), l = a < HALF[2] - 4 ? 2 : a < HALF[1] - 16 ? 1 : 0, s = STEPS[l]!
    const fx = clamp(x / s + LEVEL_N / 2, 0, LEVEL_N - 1.001), fz = clamp(z / s + LEVEL_N / 2, 0, LEVEL_N - 1.001), i = fx | 0, j = fz | 0, u = fx - i, v = fz - j
    this.touch(l, i, j)
    const o = ((l * LEVEL_N + j) * LEVEL_N + i) * 2 + 1, q = o + LEVEL_N * 2, d = this.data
    const c0 = d[o]!, c1 = d[o + 2]!, c2 = d[q]!, c3 = d[q + 2]!
    if (Math.min(c0, c1, c2, c3) > DRY / 2) { const p = c0 + (c1 - c0) * u; return p + (c2 + (c3 - c2) * u - p) * v }
    return v < 0.5 ? (u < 0.5 ? c0 : c1) : u < 0.5 ? c2 : c3
  }

  /** Discharge of a channel within `reach` metres of its bank, else 0. */
  riverAt(x: number, z: number, reach: number): number {
    const { segs } = this.rivers
    let best = 0
    this.rivers.near(x, z, x, z, (o) => {
      const dx = segs[o + 4]! - segs[o]!, dz = segs[o + 5]! - segs[o + 1]!, t = clamp(((x - segs[o]!) * dx + (z - segs[o + 1]!) * dz) / (dx * dx + dz * dz || 1), 0, 1)
      if (Math.hypot(x - segs[o]! - dx * t, z - segs[o + 1]! - dz * t) < segs[o + 3]! + reach) best = Math.max(best, segs[o + 8]!)
    })
    return best
  }

  /** Land field without shore noise: positive on land, negative over open water. */
  landAt(x: number, z: number): number { return macroAt(this.geo.land, x, z) }
}

// The last few places stay in memory: going back to one, or a new snapshot of the same one, costs nothing.
const kept: TerrainCore[] = []
export function coreFor(world: World, cell: number): TerrainCore {
  const cells = projectCells(world, cell), key = geographyKey(world, cells), i = kept.findIndex((c) => c.key === key)
  const core = i >= 0 ? kept.splice(i, 1)[0]! : new TerrainCore(world, cell, key, cells)
  kept.unshift(core)
  kept.length = Math.min(kept.length, 2)
  return core
}
