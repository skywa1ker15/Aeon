import type { System } from '../types.ts'
/** STUB */
export const civilizationSystem: System = { name: 'civilization' }
import type { Civ, SimContext, Settlement } from '../types.ts'
/** Creates a civ from one or more settlements with event, colour, government (politics.defaultGovernment), merged map. STUB */
export function createCiv(_ctx: SimContext, _members: Settlement[], _opts: { name?: string; kind?: Civ['kind']; parentId?: number; leaderId?: number; cause: string; causes?: number[] }): Civ { throw new Error('not built') }
/** Ends a civ; member settlements become independent unless already transferred. STUB */
export function endCiv(_ctx: SimContext, _civ: Civ, _cause: string, _causes: number[] = [], _absorbedBy = 0): void {}
/** Moves a settlement between civs (0 = independent) with all bookkeeping: capital, territory flag, maps. STUB */
export function transferSettlement(_ctx: SimContext, _s: Settlement, _toCivId: number, _cause: string, _causes: number[] = []): void {}
/** The only writer of planet.owner. Influence spreads from settlements over terrain. STUB */
export function recomputeTerritory(_ctx: SimContext): void {}
/** Living member settlements. */
export const members = (ctx: SimContext, civ: Civ): Settlement[] => ctx.settlements().filter((s) => s.civId === civ.id)
