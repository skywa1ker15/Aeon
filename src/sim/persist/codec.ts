import { PeopleStore } from '../core/people.ts'
import { EventQueue } from '../core/queue.ts'
import { EntityTable } from '../core/table.ts'
import type { World } from '../types.ts'
import { decodeContainer, encodeContainer, GridRef } from './container.ts'
import { SaveError } from './error.ts'
import { fillDefaults, migrate } from './migrate.ts'

export { SaveError }
export const WORLD_MAGIC = 'AEON'

/** Structural binary container: JSON header plus typed-array segments, versioned and checksummed. Uncompressed. */
export function encodeWorld(w: World): Uint8Array {
  return encodeContainer(WORLD_MAGIC, { ...w, planet: { ...w.planet, grid: new GridRef(w.planet.grid.level) } })
}

/** Verifies checksum and schema version, migrates old versions, rebuilds tables. Throws SaveError. */
export function decodeWorld(bytes: Uint8Array): World {
  const w = decodeContainer(WORLD_MAGIC, bytes, 'an AEON world') as World
  if (typeof w !== 'object' || w === null || typeof w.meta !== 'object' || w.meta === null) throw new SaveError('The file holds no world.')
  migrate(w)
  checkShape(w)
  return fillDefaults(w)
}

const TABLES = [
  'hazards', 'species', 'settlements', 'civs', 'cultures', 'languages', 'religions', 'ideologies', 'diseases', 'maps', 'relations',
  'treaties', 'wars', 'armies', 'tradeRoutes', 'caravans',
] as const satisfies readonly (keyof World)[]
const RECORDS = [
  'config', 'rules', 'scenario', 'planet', 'climate', 'tech', 'genetics', 'economy', 'history', 'stats', 'ledger', 'interventions',
] as const satisfies readonly (keyof World)[]

/** Planet arrays with one value per cell. */
export const CELL_LAYERS = [
  'elevation', 'water', 'biome', 'plate', 'rock', 'stress', 'river', 'downstream', 'tempMean', 'tempSwing', 'precip', 'temp', 'rain', 'snow',
  'moisture', 'vegetation', 'forest', 'soil', 'farmed', 'pollution', 'region', 'owner', 'settlementAt',
] as const satisfies readonly (keyof World['planet'])[]

/** The parts every system assumes. Finer consistency is validateWorld's job. */
function checkShape(w: World): void {
  const need = (ok: boolean, what: string): void => { if (!ok) throw new SaveError(`The world is incomplete: ${what}.`) }
  need(Number.isInteger(w.tick) && w.tick >= 0, 'it has no valid date')
  for (const k of TABLES) need(w[k] instanceof EntityTable, `"${k}" is missing`)
  for (const k of RECORDS) need(typeof w[k] === 'object' && w[k] !== null, `"${k}" is missing`)
  need(w.people instanceof PeopleStore, 'its people are missing')
  need(w.queue instanceof EventQueue, 'its schedule is missing')
  const n = w.planet.grid?.count
  need(n > 0, 'its planet has no grid')
  for (const k of CELL_LAYERS) need(w.planet[k]?.length === n, `planet layer "${k}" does not cover the ${n} cells`)
}
