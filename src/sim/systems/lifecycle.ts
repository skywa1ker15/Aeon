import type { System } from '../types.ts'
/** STUB */
export const lifecycleSystem: System = { name: 'lifecycle' }
import type { SimContext, World } from '../types.ts'
import type { Rng } from '../core/rng.ts'
export interface SpawnOptions {
  settlementId: number
  sex?: 0 | 1
  ageYears: number
  mother?: number
  father?: number
  /** Genome bytes; omitted = drawn from residents of the settlement or founders. */
  genome?: Uint8Array
  given?: string
  family?: string
  culture?: number
  language?: number
  religion?: number
  /** Ledger bucket. */
  as: 'founder' | 'birth' | 'created'
}
/** The only way a person enters the world: fills every column, updates the ledger, returns the row. STUB */
export function spawnPerson(_w: World, _rng: Rng, _opts: SpawnOptions): number { throw new Error('not built') }
/** Marries two living adults, updating both and emitting the event. STUB */
export function marry(_ctx: SimContext, _rowA: number, _rowB: number): void {}
