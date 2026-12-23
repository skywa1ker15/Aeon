import type { World } from '../../sim/types.ts'
import type { TerrainField } from './types.ts'
/** STUB: flat meadow. Real version interpolates planet cells and adds seeded detail, rivers and coasts. */
export function createTerrainField(_world: World, cell: number): TerrainField {
  return {
    cell, extent: 3000, seaY: -10, heightAt: () => 0, waterAt: () => -Infinity, normalAt: (_x, _z, out) => out.set(0, 1, 0),
    sample: () => ({ biome: 8, forest: 0.3, vegetation: 0.6, moisture: 0.5, snow: 0, farmed: 0, temp: 15, river: 0 }), walkable: () => true,
  }
}
