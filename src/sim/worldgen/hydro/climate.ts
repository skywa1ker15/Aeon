/** Climate normals: sunlight, winds, currents, and the moisture the winds carry over land. */
import { WATER_NONE } from '../../constants.ts'
import { PI, acos, asin, clamp, cos, exp, gaussian, lerp, sin, smoothstep } from '../../core/dmath.ts'
import { MAX_NEIGHBORS, getGrid, type Grid } from '../../core/grid.ts'
import type { Rng } from '../../core/rng.ts'
import type { PhysicalRules, Planet } from '../../types.ts'
import { ascending, blur, components, spread } from '../fields.ts'
import { Noise } from '../noise.ts'
import { isSea, ringsFrom, spacingOf } from './shared.ts'

const DEG = 180 / PI
/** Millimetres a year from air that loses all its moisture over one radian. */
const RAINFALL = 3150
/** Watts per square metre at the top of the atmosphere under a sun like ours. */
const SUN = 1361
/** Cooling with height, C per km. */
const LAPSE = 6.2
/** Height over which the moisture in the air falls to a third, km. */
const VAPOUR_HEIGHT = 2.2

/** Mean daily sunlight in W/m2 at a latitude for one solar declination (radians). */
function sunlight(solar: number, lat: number, decl: number): number {
  const a = sin(lat) * sin(decl), b = cos(lat) * cos(decl)
  const half = b < 1e-9 ? (a > 0 ? PI : 0) : acos(clamp(-a / b, -1, 1))
  return Math.max(0, (solar / PI) * (half * a + b * sin(half)))
}

/**
 * Temperature by latitude at sea level from an energy balance: absorbed sunlight against heat radiated away and heat
 * carried between latitudes, with snow and ice reflecting more. `swing` is half the difference between midsummer and
 * midwinter sunlight. Both are indexed by degrees of latitude, 0..90.
 */
export function zonalClimate(rules: PhysicalRules): { mean: Float64Array; swing: Float64Array } {
  const solar = SUN * rules.solarConstant, tilt = rules.axialTilt / DEG
  const sun = new Float64Array(91), swing = new Float64Array(91), mean = new Float64Array(91).fill(15)
  for (let d = 0; d <= 90; d++) {
    const lat = d / DEG
    for (let k = 0; k < 24; k++) sun[d]! += sunlight(solar, lat, asin(sin(tilt) * sin(((k + 0.5) * PI) / 12))) / 24
    swing[d] = (sunlight(solar, lat, tilt) - sunlight(solar, lat, -tilt)) / 2
  }
  for (let round = 0; round < 60; round++) {
    let globe = 0, area = 0
    for (let d = 0; d <= 90; d++) { const a = cos(d / DEG); globe += a * mean[d]!; area += a }
    globe /= area
    for (let d = 0; d <= 90; d++) {
      const s = sin(d / DEG)
      const absorbed = sun[d]! * (0.718 - 0.13 * s * s * s * s - 0.19 * (1 - smoothstep(-22, 0, mean[d]!)))
      mean[d] = clamp((absorbed - 203 + 2.8 * globe) / (2.1 + 2.8), -120, 150)
    }
  }
  return { mean, swing }
}
const atLatitude = (table: Float64Array, degrees: number): number => {
  const i = Math.min(89, Math.floor(degrees))
  return lerp(table[i]!, table[i + 1]!, degrees - i)
}

/** Averages a field over about `reach` radians by blurring on coarser grids, whose cells are the first cells of finer ones. */
function smear(g: Grid, f: Float32Array, reach: number): void {
  if (reach < spacingOf(g) * 2.5 || g.level < 2) { blur(g, f, 3); return }
  blur(g, f, 1)
  const coarse = getGrid(g.level - 1)
  const low = f.slice(0, coarse.count)
  smear(coarse, low, reach)
  f.set(low)
  for (let c = coarse.count; c < g.count; c++) {
    let sum = 0, m = 0
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const n = g.neighbors[c * MAX_NEIGHBORS + k]!
      if (n >= 0 && n < coarse.count) { sum += low[n]!; m++ }
    }
    f[c] = sum / m
  }
}

/** Moisture that saturated air holds, relative to air at 27 C. */
const saturation = (tempC: number): number => exp(0.0625 * (Math.min(tempC, 60) - 27))

/** Fills tempMean, tempSwing and precip from latitude, height, winds, currents and rain shadow. */
export function computeClimateNormals(p: Planet, rules: PhysicalRules, rng: Rng): void {
  const g = p.grid, n = g.count, pos = g.pos
  const ds = spacingOf(g)
  const noise = new Noise(rng)
  const zonal = zonalClimate(rules)
  const sea = new Uint8Array(n)
  for (let c = 0; c < n; c++) sea[c] = isSea(p.water[c]!) ? 1 : 0

  const height = new Float32Array(n), warmth = new Float32Array(n), sunSwing = new Float32Array(n), east = new Float32Array(n * 3)
  const landness = new Float32Array(n)
  for (let c = 0; c < n; c++) {
    height[c] = sea[c] ? 0 : Math.max(0, p.elevation[c]! - p.seaLevel) / 1000
    landness[c] = p.water[c] === WATER_NONE ? 1 : 0
    const degrees = Math.abs(g.lat[c]!) * DEG
    warmth[c] = atLatitude(zonal.mean, degrees)
    sunSwing[c] = atLatitude(zonal.swing, degrees)
    // East is the way the planet turns: to the right with north up. At the poles any direction will do.
    const x = pos[c * 3]!, z = pos[c * 3 + 2]!, r = Math.sqrt(x * x + z * z)
    east[c * 3] = r > 1e-6 ? z / r : 1
    east[c * 3 + 2] = r > 1e-6 ? -x / r : 0
  }
  smear(g, landness, 0.2)
  const current = coastalCurrents(p, sea, east)
  const coast = ringsFrom(g, (c) => sea[c] === 1)

  // Two half-years: winds and rain belts follow the sun north, then south.
  const byLongitude = ascending(g.lon)
  const tiltPull = clamp(rules.axialTilt / 23.5, 0, 1.8)
  const maritime = new Float32Array(n), drift = new Float32Array(n), rain = new Float32Array(n)
  const weights = new Float32Array(n * MAX_NEIGHBORS)
  const mild = new Float32Array(n), carried = new Float32Array(n), vapour = new Float32Array(n), belt = new Float32Array(n), fall = new Float32Array(n), room = new Float32Array(n)
  /** One pass over all cells against the longitude order or along it; both together carry a field right round a wind belt. */
  const sweep = (step: (c: number) => void, times: number): void => {
    for (let t = 0; t < times; t++) {
      for (let i = 0; i < n; i++) step(byLongitude[i]!)
      for (let i = n - 1; i >= 0; i--) step(byLongitude[i]!)
    }
  }
  const upwind = (f: Float32Array, c: number): number => {
    let sum = 0
    for (let k = 0, at = c * MAX_NEIGHBORS; k < MAX_NEIGHBORS; k++, at++) if (weights[at]! > 0) sum += weights[at]! * f[g.neighbors[at]!]!
    return sum
  }
  const keepSea = exp(-ds / 0.05), keepLand = exp(-ds / 0.17), refill = 1 - exp(-ds / 0.1)

  for (const half of [1, -1]) {
    windField(p, east, landness, half * tiltPull, weights, belt, noise)
    // How much sea is still in the air (1 = pure sea air) and the warmth of the current it crossed.
    mild.fill(0.5)
    carried.fill(0)
    sweep((c) => {
      const m = upwind(mild, c), a = upwind(carried, c)
      if (sea[c]) {
        mild[c] = 1 - (1 - m) * keepSea
        carried[c] = current[c]! + (a - current[c]!) * keepSea
      } else {
        const block = keepLand * exp(-height[c]! / 5)
        mild[c] = m * block
        carried[c] = a * block
      }
    }, 2)
    for (let c = 0; c < n; c++) {
      // Sea breezes soften even the lee shore.
      if (!sea[c]) mild[c] = Math.max(mild[c]!, 0.75 * exp((-coast[c]! * ds) / 0.05))
      const season = half * (g.lat[c]! >= 0 ? 1 : -1)
      const t = warmth[c]! + carried[c]! + season * sunSwing[c]! * response(mild[c]!, g.lat[c]!) + rules.temperatureOffset
      // The towering clouds of the tropical rain belt lift moisture over higher ground than winds alone.
      room[c] = saturation(t) * exp(-height[c]! / (VAPOUR_HEIGHT + 1.3 * smoothstep(1.05, 1.45, belt[c]!)))
      vapour[c] = sea[c] ? 0.8 * room[c]! : 0.3 * room[c]!
    }
    sweep((c) => {
      const q = upwind(vapour, c)
      const rh = Math.min(1, q / room[c]!)
      const front = q * rh * Math.min(0.5, (belt[c]! * ds) / 0.75)
      if (sea[c]) {
        vapour[c] = q - front + (0.82 * room[c]! - q + front) * refill
        fall[c] = front
        return
      }
      const lifted = 0.4 * Math.max(0, q - 0.86 * room[c]!)
      const wet = front + lifted
      // Plants and soil give part of the rain back to the wind; sinking subtropical air thins what is left.
      const sink = Math.min(0.5, (ds / 0.3) * (1 - smoothstep(0.15, 0.6, belt[c]!)))
      // Air converging on the tropical rain belt from both sides keeps even the deep interior moist.
      const gather = Math.min(1, 9 * ds) * smoothstep(0.35, 1.1, belt[c]!) * Math.max(0, 0.46 * room[c]! - q)
      vapour[c] = (q - wet + wet * 0.68 * smoothstep(0, 0.6, room[c]!)) * (1 - sink) + gather
      fall[c] = front + 0.6 * lifted
    }, 3)
    for (let c = 0; c < n; c++) {
      maritime[c]! += mild[c]! / 2
      drift[c]! += carried[c]! / 2
      const mm = (RAINFALL * fall[c]!) / ds
      rain[c]! += (4200 * (1 - exp(-mm / 4200))) / 2
    }
  }
  blur(g, rain, 1, 0.55)

  for (let c = 0; c < n; c++) {
    const x = pos[c * 3]!, y = pos[c * 3 + 1]!, z = pos[c * 3 + 2]!
    const inland = 1 - maritime[c]!, degrees = Math.abs(g.lat[c]!) * DEG
    // Far from the sea, high latitudes are colder over the year and the subtropics hotter.
    const interior = sea[c] ? 0 : inland * (2.2 * gaussian(degrees, 22, 12) - 4 * smoothstep(38, 68, degrees))
    const t = warmth[c]! + rules.temperatureOffset + drift[c]! + interior - LAPSE * height[c]! + (1.2 + 3 * smoothstep(45, 75, degrees)) * noise.fbm(x, y, z, 3.1, 2)
    p.tempMean[c] = Math.round(100 * clamp(t, -120, 150))
    p.tempSwing[c] = Math.round(100 * Math.min(90, 0.6 + Math.abs(sunSwing[c]!) * response(maritime[c]!, g.lat[c]!)))
    p.precip[c] = Math.round(clamp(rain[c]! * rules.rainfall * (1 + 0.28 * noise.fbm(x, y + 5, z, 4.3, 3)), 0, 12000))
  }
}

/** Degrees of seasonal swing per W/m2 of sunlight: small in sea air, large deep inside a continent, held down by snow near the poles. */
function response(mild: number, lat: number): number {
  const a = Math.abs(lat)
  return lerp(0.092 + 0.028 * smoothstep(0.7, 1.05, a) - 0.045 * smoothstep(1.1, 1.4, a), 0.032, mild)
}

/**
 * Surface winds of one half-year as weights of the neighbours each cell's air comes from, and how strongly the air rises
 * there (1 = the tropical rain belt). `pull` is the seasonal shift: positive when the sun stands in the north.
 */
function windField(p: Planet, east: Float32Array, landness: Float32Array, pull: number, weights: Float32Array, belt: Float32Array, noise: Noise): void {
  const g = p.grid, pos = g.pos
  const ds = spacingOf(g)
  for (let c = 0; c < g.count; c++) {
    const x = pos[c * 3]!, y = pos[c * 3 + 1]!, z = pos[c * 3 + 2]!
    const ex = east[c * 3]!, ez = east[c * 3 + 2]!
    // North is the direction completing the frame: position x east.
    const nx = y * ez, ny = z * ex - x * ez, nz = -y * ex
    const lat = g.lat[c]! * DEG
    // The rain belt follows the sun, and farther over hot land than over sea.
    const reach = 5.5 * (1 + 0.8 * landness[c]!) * (1 - smoothstep(35, 65, Math.abs(lat)) * 0.4)
    const theta = lat - pull * reach + 8 * noise.fbm(x + 2, y, z, 2.4, 2)
    const a = Math.min(90, Math.abs(theta))
    let u = -sin((a / 30) * PI)
    if (a < 15) u = Math.min(u, -0.45)
    let v = 0.45 * -sin((a / 30) * PI) * (theta >= 0 ? 1 : -1)
    // Monsoon: summer heat draws sea air inland, winter cold pushes it back out.
    let wx = 0, wy = 0, wz = 0, near = 0
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const o = g.neighbors[c * MAX_NEIGHBORS + k]!
      if (o < 0) continue
      const d = landness[o]! - landness[c]!
      wx += d * (pos[o * 3]! - x); wy += d * (pos[o * 3 + 1]! - y); wz += d * (pos[o * 3 + 2]! - z)
      near++
    }
    const heat = pull * (lat >= 0 ? 1 : -1) * smoothstep(3, 12, Math.abs(lat)) * (1 - smoothstep(35, 55, Math.abs(lat))) * (0.55 / (ds * ds)) * (2 / near)
    u += heat * (wx * ex + wz * ez)
    v += heat * (wx * nx + wy * ny + wz * nz)
    const fx = u * ex + v * nx, fy = v * ny, fz = u * ez + v * nz
    const speed = Math.sqrt(fx * fx + fy * fy + fz * fz) + 1e-6
    let total = 0
    // Near the thermal equator thunderstorms mix the air in every direction.
    const stir = 0.02 + 0.06 * (1 - smoothstep(6, 16, a))
    const at = c * MAX_NEIGHBORS
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const o = g.neighbors[at + k]!
      weights[at + k] = 0
      if (o < 0) continue
      const dx = x - pos[o * 3]!, dy = y - pos[o * 3 + 1]!, dz = z - pos[o * 3 + 2]!
      const along = (dx * fx + dy * fy + dz * fz) / (speed * Math.sqrt(dx * dx + dy * dy + dz * dz))
      const w = stir + (along > 0 ? along * along : 0)
      weights[at + k] = w
      total += w
    }
    for (let k = 0; k < MAX_NEIGHBORS; k++) weights[at + k]! /= total

    const summer = pull * (lat >= 0 ? 1 : -1)
    const storms = 1.05 * gaussian(a, 50, 12) * (1 - 0.12 * summer) + 0.35 * gaussian(a, 72, 12)
    belt[c] = 0.05 + 1.5 * gaussian(theta, 0, 9.5) + storms + 0.3 * Math.max(0, summer) * landness[c]! * smoothstep(28, 45, Math.abs(lat))
  }
}

/** Sea temperature anomaly, C. Gyres bring warm water up the western side of oceans and cold water down the eastern side, the other way round near the poles. */
function coastalCurrents(p: Planet, sea: Uint8Array, east: Float32Array): Float32Array {
  const g = p.grid, pos = g.pos
  const out = new Float32Array(g.count)
  const shores: number[] = []
  // Only landmasses large enough to turn a current count.
  for (const land of components(g, (c) => sea[c] === 0)) if (land.length > g.count * 0.008) shores.push(...land)
  if (shores.length === 0) return out
  const near = spread(g, shores)
  for (let c = 0; c < g.count; c++) {
    if (!sea[c] || near.dist[c]! > 0.5) continue
    const s = near.from[c]!
    const x = pos[s * 3]! - pos[c * 3]!, y = pos[s * 3 + 1]! - pos[c * 3 + 1]!, z = pos[s * 3 + 2]! - pos[c * 3 + 2]!
    const landEast = (x * east[c * 3]! + z * east[c * 3 + 2]!) / Math.sqrt(x * x + y * y + z * z)
    const lat = Math.abs(g.lat[c]!) * DEG
    out[c] = -landEast * (5 * gaussian(lat, 24, 10) - 5.5 * gaussian(lat, 57, 11)) * exp(-near.dist[c]! / 0.14)
  }
  return out
}
