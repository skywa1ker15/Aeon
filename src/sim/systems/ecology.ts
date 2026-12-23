import type { System } from '../types.ts'
/** STUB */
export const ecologySystem: System = { name: 'ecology' }
import type { SimContext, Species, World } from '../types.ts'
import type { Rng } from '../core/rng.ts'
/** Creates the starting food web and region populations. STUB */
export function seedWildlife(_w: World, _rng: Rng): void {}
/** Edible wild meat and fish available around a cell this season, in person-seasons of food. STUB */
export function gameAt(_w: World, _cell: number, _marine: boolean): number { return 0 }
/** Removes hunted animals worth `amount` person-seasons and returns what was really taken. STUB */
export function harvestGame(_ctx: SimContext, _cell: number, _marine: boolean, _amount: number): number { return 0 }
/** Adds a species (god mode, speciation). STUB */
export function createSpecies(_w: World, _rng: Rng, _opts: { guild?: Species['guild']; regionIndex: number; count: number; parentId?: number; name?: string }): Species { throw new Error('not built') }
