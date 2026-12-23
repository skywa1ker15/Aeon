import type { System } from '../types.ts'
/** STUB */
export const explorationSystem: System = { name: 'exploration' }
import type { KnowledgeMap, SimContext, World } from '../types.ts'
/** STUB */
export function createMap(w: World): KnowledgeMap {
  return w.maps.create((id) => ({ id, cells: new Uint32Array(Math.ceil(w.planet.grid.count / 32)), count: 0 }))
}
/** Marks cells within `rings` of `cell` as known; returns how many were new. STUB */
export function reveal(_w: World, _mapId: number, _cell: number, _rings: number): number { return 0 }
/** Copies everything one map knows into another. STUB */
export function shareMap(_ctx: SimContext, _fromMapId: number, _toMapId: number): number { return 0 }
export const knows = (w: World, mapId: number, cell: number): boolean => {
  const m = w.maps.get(mapId)
  return !!m && (m.cells[cell >>> 5]! & (1 << (cell & 31))) !== 0
}
