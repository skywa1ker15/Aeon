import type { System } from '../types.ts'
/** STUB */
export const ideologySystem: System = { name: 'ideology' }
import type { Ideology, World } from '../types.ts'
import type { Rng } from '../core/rng.ts'
/** STUB */
export function createIdeology(_w: World, _rng: Rng, _opts: { languageId: number; axes: number[]; founderId?: number; parentId?: number; summary: string }): Ideology { throw new Error('not built') }
/** -1 opposed .. 1 same. STUB */
export function ideologicalAffinity(_w: World, a: number, b: number): number { return a === b ? 1 : 0 }
