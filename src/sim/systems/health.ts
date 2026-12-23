import type { System } from '../types.ts'
/** STUB */
export const healthSystem: System = { name: 'health' }
import type { Disease, SimContext } from '../types.ts'
import type { Rng } from '../core/rng.ts'
/** Creates a disease with rolled or given parameters. STUB */
export function createDisease(_ctx: SimContext, _rng: Rng, _opts: Partial<Pick<Disease, 'name' | 'transmission' | 'contagion' | 'lethality' | 'duration' | 'immunity' | 'reservoirSpecies' | 'parentId'>> = {}): Disease { throw new Error('not built') }
/** Infects `count` residents. Returns the event id. STUB */
export function introduceDisease(_ctx: SimContext, _disease: Disease, _settlementId: number, _count: number, _cause: string, _causes: number[] = []): number { return 0 }
/** Ends a disease everywhere (god mode, eradication). STUB */
export function eradicateDisease(_ctx: SimContext, _disease: Disease, _cause: string): void {}
