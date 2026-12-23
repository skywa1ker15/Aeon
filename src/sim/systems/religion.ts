import type { System } from '../types.ts'
/** STUB */
export const religionSystem: System = { name: 'religion' }
import type { Religion, World } from '../types.ts'
import type { Rng } from '../core/rng.ts'
/** STUB */
export function createReligion(_w: World, _rng: Rng, _opts: { cultureId: number; languageId: number; cell: number; kind?: Religion['kind']; parentId?: number; founderId?: number }): Religion { throw new Error('not built') }
/** -1 hostile .. 1 same faith, from tolerance and ancestry. STUB */
export function religiousAffinity(_w: World, a: number, b: number): number { return a === b ? 1 : 0 }
