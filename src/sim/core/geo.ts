/** Small shared spatial helpers over a Planet. */
import { WATER_NONE } from '../constants.ts'
import { cellAngle, eachNeighbor } from './grid.ts'
import type { Planet } from '../types.ts'

export const isLand = (p: Planet, cell: number): boolean => p.water[cell] === WATER_NONE
export const distanceKm = (p: Planet, a: number, b: number): number => cellAngle(p.grid, a, b) * p.radiusKm
/** Distance between adjacent cell centres. */
export const cellSizeKm = (p: Planet): number => Math.sqrt((4 * Math.PI * p.radiusKm * p.radiusKm) / p.grid.count)
export const cellAreaKm2 = (p: Planet): number => (4 * Math.PI * p.radiusKm * p.radiusKm) / p.grid.count
/** Height above current sea level in metres. */
export const altitude = (p: Planet, cell: number): number => p.elevation[cell]! - p.seaLevel
export function isCoastal(p: Planet, cell: number): boolean {
  if (!isLand(p, cell)) return false
  let coast = false
  eachNeighbor(p.grid, cell, (n) => { if (p.water[n] === 1 || p.water[n] === 2) coast = true })
  return coast
}
/** Standing next to a lake, sea or on a river. */
export function hasFreshWater(p: Planet, cell: number): boolean {
  if (p.river[cell]! > 0.5) return true
  let near = false
  eachNeighbor(p.grid, cell, (n) => { if (p.water[n] === 3) near = true })
  return near
}
/** 0 flat .. 1 alpine: height difference to neighbours over 1500 m. */
export function ruggedness(p: Planet, cell: number): number {
  let d = 0
  eachNeighbor(p.grid, cell, (n) => { d = Math.max(d, Math.abs(p.elevation[n]! - p.elevation[cell]!)) })
  return Math.min(1, d / 1500)
}
