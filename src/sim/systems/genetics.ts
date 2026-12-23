import type { System } from '../types.ts'
/** STUB */
export const geneticsSystem: System = { name: 'genetics' }
import type { World } from '../types.ts'
import type { Rng } from '../core/rng.ts'
/** Allele-frequency profile of a founder population (length LOCI, 0..255 means). STUB */
export function founderProfile(_rng: Rng): Uint8Array { return new Uint8Array(64).fill(128) }
/** Draws a diploid genome from a profile. STUB */
export function founderGenome(_rng: Rng, _profile: Uint8Array): Uint8Array { return new Uint8Array(128).fill(128) }
/** Meiosis with crossover and mutation from two parents (living rows, or genome copies). STUB */
export function conceive(_rng: Rng, mother: Uint8Array, _father: Uint8Array, _mutationRate: number): Uint8Array { return mother.slice() }
/** Fills traits and genetic personality for a row from its genome. STUB */
export function express(_w: World, _row: number, _rng: Rng): void {}
