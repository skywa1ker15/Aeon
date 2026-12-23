import type { World } from '../../sim/types.ts'
import type { TerrainField } from './types.ts'
import { WATER_LAKE, WATER_NONE } from '../../sim/constants.ts'
import { armiesAt } from './surface/armyCamp.ts'
import { coreFor, DRY, type TerrainCore } from './surface/terrainCore.ts'
import { buildEcology, ECO, ECO_N, macroAt, V_SCALE, type NearCell } from './surface/terrainMacro.ts'
import { clamp, patchAt, smooth } from './surface/terrainNoise.ts'

/** Half-size of the area that layers fill with detail. The ground itself reaches out to 20 km. */
const EXTENT = 3000
/** Steepest ground a house or a person can stand on (rise over run). */
const MAX_SLOPE = 0.55

/** What the terrain layer needs beyond the shared interface. */
export interface StageField extends TerrainField {
  core: TerrainCore
  eco: Float32Array
  /** People keep the ground around their homes clear of trees, out to this radius. */
  clearing: number
  /** Forest cover 0..1 at a point on dry land, clumped into woods and glades. */
  forestAt(x: number, z: number): number
}

/** Terrain around a cell, interpolated from the planet's real cells and refined with seeded detail. */
export function createTerrainField(world: World, cell: number): StageField {
  const core = coreFor(world, cell), { geo } = core
  const eco = buildEcology(world, core.cells, geo.datum), p = world.planet
  const s = world.settlements.get(p.settlementAt[cell]!)
  // Whoever lives or camps here fells the trees around them.
  const people = (s && s.endedTick < 0 ? s.population : 0) + armiesAt(world, cell).reduce((n, a) => n + a.soldiers.length, 0)
  const clearing = people > 0 ? 26 + Math.sqrt(people) * 5.5 : 0
  const at = (x: number, z: number, c: number): number => macroAt(eco, x, z, ECO_N, c)
  const heightAt = (x: number, z: number): number => core.heightAt(x, z)
  const waterAt = (x: number, z: number): number => {
    const w = core.levelAt(x, z)
    return w > DRY / 2 && w > core.heightAt(x, z) + 0.02 ? w : -Infinity
  }
  const slopeAt = (x: number, z: number): number => Math.hypot(heightAt(x + 2, z) - heightAt(x - 2, z), heightAt(x, z + 2) - heightAt(x, z - 2)) / 4
  /** Degrees lost with height above the cell's average ground. */
  const lapse = (x: number, z: number): number => ((heightAt(x, z) - at(x, z, ECO.ground)) / V_SCALE) * 0.0065
  // The same steps in the same order as the ground shader; change both together.
  const forestAt = (x: number, z: number): number => {
    const glade = patchAt(core.patch, 1, x / 517, z / 517), n = patchAt(core.patch, 0, x / 2048, z / 2048) * 0.6 + glade * 0.4, u = clamp((n - 0.5) * 1.7 + 0.5, 0, 1)
    const cover = smooth(u - 0.15, u + 0.15, at(x, z, ECO.forest) * 1.12 - 0.05)
    return cover * smooth(-3, 0.5, at(x, z, ECO.mean) - lapse(x, z)) * (clearing > 0 ? smooth(clearing, clearing * 1.7 + 25, Math.hypot(x, z) / (0.6 + 0.8 * glade)) : 1)
  }
  const nearest = (x: number, z: number, wet: boolean): number => {
    let best: NearCell | null = null, bd = Infinity
    // Cells are listed ring by ring, so near the origin the first two rings are enough.
    const n = Math.hypot(x, z) < 4500 ? Math.min(19, core.cells.length) : core.cells.length
    for (let i = 0; i < n; i++) {
      const c = core.cells[i]!
      if (p.water[c.cell] !== WATER_NONE !== wet) continue
      const d = (c.x - x) ** 2 + (c.z - z) ** 2
      if (d < bd) { bd = d; best = c }
    }
    return best?.cell ?? cell
  }
  return {
    cell, extent: EXTENT, seaY: geo.seaY, core, eco, clearing, heightAt, waterAt, forestAt,
    normalAt: (x, z, out) => out.set(heightAt(x - 1.5, z) - heightAt(x + 1.5, z), 3, heightAt(x, z - 1.5) - heightAt(x, z + 1.5)).normalize(),
    sample(x, z) {
      const water = waterAt(x, z), river = core.riverAt(x, z, 2)
      // Standing water belongs to a sea or lake cell; a river still runs through its land biome.
      const open = water > -Infinity && river === 0 || core.landAt(x, z) < 0, c = nearest(x, z, open)
      const biome = open && p.water[c] !== WATER_LAKE && p.biome[c]! > 2 ? 1 : p.biome[c]!
      const dry = water === -Infinity ? 1 : 0, steep = 1 - smooth(0.6, 1.1, slopeAt(x, z)), high = lapse(x, z)
      return {
        biome, river, forest: dry * steep * forestAt(x, z), vegetation: dry * steep * at(x, z, ECO.vegetation), moisture: at(x, z, ECO.moisture),
        snow: clamp(at(x, z, ECO.snow) + smooth(0, 9, -(at(x, z, ECO.temp) - high)) * smooth(2, 6, high), 0, 1), farmed: dry * at(x, z, ECO.farmed), temp: at(x, z, ECO.temp) - high,
      }
    },
    walkable: (x, z) => Math.abs(x) <= EXTENT && Math.abs(z) <= EXTENT && waterAt(x, z) === -Infinity && slopeAt(x, z) < MAX_SLOPE,
  }
}
