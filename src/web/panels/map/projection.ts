/**
 * Equal Earth projection (Šavrič, Patterson, Jenny 2018): equal-area with a natural outline.
 * Map units: x east, y north, equator half-width 2.7066, pole height 1.3173.
 *
 * The planet grid is right-handed with +Y north, so seen from outside, east is the direction
 * of decreasing `grid.lon`. Everything here uses east longitude, `-grid.lon`; otherwise the
 * map would be a mirror image of the globe.
 */
import type { Grid } from '../../../sim/core/grid.ts'

const A1 = 1.340264, A2 = -0.081106, A3 = 0.000893, A4 = 0.003796
const M = Math.sqrt(3) / 2
export const HALF_WIDTH = (Math.PI * 2) / (Math.sqrt(3) * A1)
export const HALF_HEIGHT = heightOf(Math.PI / 2)

/** Map y of a latitude. */
export function heightOf(lat: number): number {
  const t = Math.asin(M * Math.sin(lat)), t2 = t * t, t6 = t2 * t2 * t2
  return t * (A1 + A2 * t2 + t6 * (A3 + A4 * t2))
}
/** Map x per radian of longitude at a latitude. */
export function stretchOf(lat: number): number {
  const t = Math.asin(M * Math.sin(lat)), t2 = t * t, t6 = t2 * t2 * t2
  return Math.cos(t) / (M * (A1 + 3 * A2 * t2 + t6 * (7 * A3 + 9 * A4 * t2)))
}
/** Longitude wrapped to -pi..pi. */
export const wrap = (lon: number): number => lon - 2 * Math.PI * Math.round(lon / (2 * Math.PI))

/** Latitude and longitude (relative to the central meridian) of a map point, or null outside the planet. */
export function inverse(x: number, y: number): { lat: number; lon: number } | null {
  if (Math.abs(y) > HALF_HEIGHT) return null
  let t = y / A1
  for (let i = 0; i < 8; i++) {
    const t2 = t * t, t6 = t2 * t2 * t2
    const step = (t * (A1 + A2 * t2 + t6 * (A3 + A4 * t2)) - y) / (A1 + 3 * A2 * t2 + t6 * (7 * A3 + 9 * A4 * t2))
    t -= step
    if (Math.abs(step) < 1e-9) break
  }
  const lat = Math.asin(Math.max(-1, Math.min(1, Math.sin(t) / M)))
  const lon = x / stretchOf(lat)
  return Math.abs(lon) <= Math.PI ? { lat, lon } : null
}

/** Projection terms that do not depend on the central meridian: x = wrap(east - centre) * stretch, y = height. */
export interface CellProjection { east: Float32Array; stretch: Float32Array; height: Float32Array }
const cache = new WeakMap<Grid, CellProjection>()
export function projectGrid(g: Grid): CellProjection {
  const hit = cache.get(g)
  if (hit) return hit
  const p: CellProjection = { east: new Float32Array(g.count), stretch: new Float32Array(g.count), height: new Float32Array(g.count) }
  for (let c = 0; c < g.count; c++) {
    p.east[c] = -g.lon[c]!
    p.stretch[c] = stretchOf(g.lat[c]!)
    p.height[c] = heightOf(g.lat[c]!)
  }
  cache.set(g, p)
  return p
}

/** Central meridian whose opposite edge cuts through the least land, so continents stay whole. */
export function quietMeridian(g: Grid, land: (cell: number) => boolean): number {
  const bins = new Float32Array(72)
  for (let c = 0; c < g.count; c++) if (land(c)) bins[Math.floor(((-g.lon[c]! + 3 * Math.PI) % (2 * Math.PI)) / (Math.PI / 36)) % 72]!++
  let best = 36, least = Infinity
  for (let i = 0; i < 72; i++) {
    let sum = 0
    for (let k = -14; k <= 14; k++) sum += bins[(i + k + 72) % 72]! / (1 + k * k)
    if (sum < least) { least = sum; best = i }
  }
  return wrap(((best + 0.5) * Math.PI) / 36)
}

/** "12.4° N, 31.0° E" */
export function formatPlace(lat: number, east: number): string {
  const a = (lat * 180) / Math.PI, o = (wrap(east) * 180) / Math.PI
  const part = (v: number, plus: string, minus: string): string => (Math.abs(v) < 0.05 ? '0°' : `${Math.abs(v).toFixed(1)}° ${v > 0 ? plus : minus}`)
  return `${part(a, 'N', 'S')}, ${part(o, 'E', 'W')}`
}
