import type { System } from '../types.ts'
/** STUB */
export const warfareSystem: System = { name: 'warfare' }
import type { SimContext, War } from '../types.ts'
import type { WarGoal } from '../constants.ts'
/** Starts a real war state with armies to follow. Allies join through treaties. STUB */
export function declareWar(_ctx: SimContext, _attackerId: number, _defenderId: number, _goal: WarGoal, _kind: War['kind'], _cause: string, _causes: number[] = []): War | null { return null }
/** Ends a war and applies the settlement: transfers, reparations, treaties, returning armies. STUB */
export function endWar(_ctx: SimContext, _war: War, _outcome: string): void {}
