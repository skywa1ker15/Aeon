import type { System } from '../types.ts'
/** STUB */
export const cultureSystem: System = { name: 'culture' }
import type { Culture, World } from '../types.ts'
import type { Rng } from '../core/rng.ts'
/** New culture, random or drifting from a parent, grounded in the biome around `cell`. STUB */
export function createCulture(_w: World, _rng: Rng, _opts: { name: string; cell: number; parentId?: number }): Culture { throw new Error('not built') }
/** 0 identical .. 1 alien. STUB */
export function cultureDistance(_w: World, a: number, b: number): number { return a === b ? 0 : 0.5 }
