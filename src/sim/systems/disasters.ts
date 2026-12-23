import type { System } from '../types.ts'
/** STUB */
export const disastersSystem: System = { name: 'disasters' }
import type { HazardKind } from '../constants.ts'
import type { SimContext } from '../types.ts'
/** Starts a hazard now, with real effects on cells, settlements and wildlife. Returns the event id. STUB */
export function triggerHazard(_ctx: SimContext, _kind: HazardKind, _cell: number, _severity: number, _cause: string, _causes: number[] = []): number { return 0 }
