/**
 * Fixed per-grid climate geometry. Weather is smooth over hundreds of kilometres, so its fields are evaluated on
 * the coarse vertices of the geodesic grid and spread to every cell by halving edges, which costs a few additions per
 * cell. That works because the first 10*4^L+2 cells of a finer grid are exactly the level-L grid.
 */
import { cos, gaussian, smoothstep } from '../core/dmath.ts'
import { getGrid, MAX_NEIGHBORS, type Grid } from '../core/grid.ts'

const COARSE_LEVEL = 3
const SAMPLE_LEVEL = 5
const countAt = (level: number): number => 10 * 4 ** level + 2

export interface ClimateGrid {
  /** Coarse vertices; they are cells 0..coarse-1 of the full grid. */
  coarse: number
  /** Cells 0..sample-1 are an even sample of the planet; `owner` gives the coarse vertex each belongs to. */
  sample: number
  owner: Uint16Array
  /** The two cells whose midpoint is cell c, at c*2 (coarse vertices name themselves twice). */
  parents: Uint16Array
  /** Same for reading a field that was only spread over the sample: sample cells name themselves twice. */
  links: Uint16Array
  /** Per cell: +1 north, -1 south, fading to 0 across the equator. */
  hemisphere: Float32Array
  /** Per cell: how much rain follows local summer (negative = wet winters), hemisphere sign included. */
  wetSeason: Float32Array
  /** Per coarse vertex: local share of a global temperature change; its planetary mean is 1. */
  amplification: Float32Array
  /** Per coarse vertex: strength and sign of the tropical oscillation. */
  tropical: Float32Array
  /** Work buffers, fully rewritten before every read, so nothing carries over between ticks. `weather` holds three
   * numbers per sample cell: temperature departure (0.01 C), rain multiplier, weather spell. */
  weather: Float32Array
  covered: Float32Array
  missing: Float32Array
  precip: Uint16Array
  tempSwing: Int16Array
}

/** Poles warm and cool about twice as much as the equator. `y` is the sine of the latitude. */
export const amplificationAt = (y: number): number => 0.7 + 0.9 * y * y

const cache = new Map<number, ClimateGrid>()

export function climateGrid(g: Grid): ClimateGrid {
  const hit = cache.get(g.level)
  if (hit) return hit
  const n = g.count, y = (c: number): number => g.pos[c * 3 + 1]!
  const coarse = Math.min(n, countAt(COARSE_LEVEL)), sample = Math.min(n, countAt(SAMPLE_LEVEL))

  const parents = new Uint16Array(n * 2)
  for (let c = 0; c < coarse; c++) parents[c * 2] = parents[c * 2 + 1] = c
  for (let level = COARSE_LEVEL + 1; level <= g.level; level++) {
    const { neighbors } = getGrid(level)
    for (let c = countAt(level - 1); c < countAt(level); c++) {
      for (let k = 0, found = 0; k < MAX_NEIGHBORS; k++) {
        const o = neighbors[c * MAX_NEIGHBORS + k]!
        if (o >= 0 && o < countAt(level - 1)) parents[c * 2 + found++] = o
      }
    }
  }
  const links = parents.slice()
  for (let c = 0; c < sample; c++) links[c * 2] = links[c * 2 + 1] = c
  const owner = new Uint16Array(sample)
  const closeness = (a: number, b: number): number => g.pos[a * 3]! * g.pos[b * 3]! + y(a) * y(b) + g.pos[a * 3 + 2]! * g.pos[b * 3 + 2]!
  for (let c = 0; c < sample; c++) {
    if (c < coarse) { owner[c] = c; continue }
    const a = owner[parents[c * 2]!]!, b = owner[parents[c * 2 + 1]!]!
    owner[c] = closeness(c, a) >= closeness(c, b) ? a : b
  }

  const hemisphere = new Float32Array(n), wetSeason = new Float32Array(n)
  for (let c = 0; c < n; c++) {
    const side = Math.max(-1, Math.min(1, y(c) * 9)), lat = Math.abs(g.lat[c]!)
    hemisphere[c] = side
    // Monsoon belt near 15 degrees, winter rain near 36, summer rain towards the poles.
    wetSeason[c] = side * (0.6 * gaussian(lat, 0.26, 0.14) - 0.32 * gaussian(lat, 0.63, 0.1) + 0.25 * smoothstep(0.8, 1.1, lat))
  }
  const amplification = new Float32Array(coarse), tropical = new Float32Array(coarse)
  for (let c = 0; c < coarse; c++) {
    amplification[c] = amplificationAt(y(c))
    tropical[c] = gaussian(g.lat[c]!, 0, 0.32) * cos(g.lon[c]!)
  }
  const made: ClimateGrid = {
    coarse, sample, owner, parents, links, hemisphere, wetSeason, amplification, tropical,
    weather: new Float32Array(sample * 3), covered: new Float32Array(coarse), missing: new Float32Array(coarse),
    precip: new Uint16Array(n), tempSwing: new Int16Array(n),
  }
  cache.set(g.level, made)
  return made
}

/** Spreads the weather from the coarse vertices over the sample cells by linear interpolation. */
export function spreadWeather(cg: ClimateGrid): void {
  const { parents, weather: f } = cg
  for (let c = cg.coarse; c < cg.sample; c++) {
    const a = parents[c * 2]! * 3, b = parents[c * 2 + 1]! * 3, at = c * 3
    f[at] = (f[a]! + f[b]!) * 0.5
    f[at + 1] = (f[a + 1]! + f[b + 1]!) * 0.5
    f[at + 2] = (f[a + 2]! + f[b + 2]!) * 0.5
  }
}
