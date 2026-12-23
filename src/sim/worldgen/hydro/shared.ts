/** Small tools shared by the water, climate, biome and region code. */
import { BIOMES, WATER_OCEAN, WATER_SEA, type Biome } from '../../constants.ts'
import { MAX_NEIGHBORS, type Grid } from '../../core/grid.ts'
import type { Planet } from '../../types.ts'

/** Biome name -> code. */
export const BIOME = Object.fromEntries(BIOMES.map((b, i) => [b, i])) as Record<Biome, number>

export const isSea = (code: number): boolean => code === WATER_OCEAN || code === WATER_SEA
/** Land, sea or lake, without the difference between ocean and sea. */
export const kindOf = (code: number): number => (code === WATER_SEA ? WATER_OCEAN : code)
/** Angle between neighbouring cell centres in radians. Natural lengths are given as angles, so every grid level gets the same map. */
export const spacingOf = (g: Grid): number => Math.sqrt((4 * Math.PI) / g.count)
/** A closed basin with more cells than this is a sea, not a lake. */
export const maxLakeCells = (g: Grid): number => Math.max(4, Math.round(g.count * 0.0025))

/** Steps to the nearest cell for which `source` holds; 32767 when there is none. */
export function ringsFrom(g: Grid, source: (c: number) => boolean): Int16Array {
  const out = new Int16Array(g.count).fill(32767)
  const queue = new Int32Array(g.count)
  let tail = 0
  for (let c = 0; c < g.count; c++) if (source(c)) { out[c] = 0; queue[tail++] = c }
  for (let head = 0; head < tail; head++) {
    const c = queue[head]!
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const n = g.neighbors[c * MAX_NEIGHBORS + k]!
      if (n < 0 || out[n]! <= out[c]! + 1) continue
      if (out[n] === 32767) queue[tail++] = n
      out[n] = out[c]! + 1
    }
  }
  return out
}

/** The cell of a group farthest from its edge: the natural place for a label. Ties go to the first. */
export function innermost(g: Grid, cells: readonly number[]): number {
  if (cells.length < 4) return cells[0]!
  const depth = new Map<number, number>()
  for (const c of cells) depth.set(c, -1)
  const queue: number[] = []
  for (const c of cells) for (let k = 0; k < MAX_NEIGHBORS; k++) {
    const n = g.neighbors[c * MAX_NEIGHBORS + k]!
    if (n >= 0 && !depth.has(n)) { depth.set(c, 0); queue.push(c); break }
  }
  for (let i = 0; i < queue.length; i++) for (let k = 0; k < MAX_NEIGHBORS; k++) {
    const n = g.neighbors[queue[i]! * MAX_NEIGHBORS + k]!
    if (depth.get(n) === -1) { depth.set(n, depth.get(queue[i]!)! + 1); queue.push(n) }
  }
  return queue.length > 0 ? queue.find((c) => depth.get(c) === depth.get(queue[queue.length - 1]!))! : cells[0]!
}

/** Mean temperature of a cell in degrees C. */
export const meanC = (p: Planet, c: number): number => p.tempMean[c]! / 100
/** Water the sun could evaporate in a year, mm (Turc). */
export const potentialEvaporation = (tempC: number): number => Math.max(60, 300 + 25 * tempC + 0.05 * tempC * tempC * tempC)
/** Rain that runs off instead of evaporating, mm per year (Turc-Pike). */
export function runoff(precip: number, tempC: number): number {
  const wet = precip / potentialEvaporation(tempC)
  return Math.max(0, precip - precip / Math.sqrt(0.9 + wet * wet))
}
/** Rain over evaporative demand: below 0.2 arid, above 0.7 humid. */
export const wetness = (p: Planet, c: number): number => p.precip[c]! / potentialEvaporation(meanC(p, c))
