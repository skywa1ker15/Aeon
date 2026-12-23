import type { World } from '../../sim/types.ts'
import type { SettlementLayout, TerrainField } from './types.ts'
/** Deterministic plan of a settlement from its real buildings, population, culture and terrain. STUB */
export function layoutSettlement(_world: World, settlementId: number, _field: TerrainField): SettlementLayout {
  return { settlementId, radius: 120, center: { x: 0, z: 0 }, buildings: [], roads: [], walls: null, fields: [], plazas: [{ x: 0, z: 0, r: 14 }] }
}
