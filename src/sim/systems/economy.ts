import type { System } from '../types.ts'
/** STUB */
export const economySystem: System = { name: 'economy' }
import type { Good } from '../constants.ts'
import type { SimContext, Settlement } from '../types.ts'
/** Takes up to `amount` from a settlement's stock; returns the amount taken and records consumption. STUB */
export function takeStock(_ctx: SimContext, _s: Settlement, _good: Good, _amount: number): number { return 0 }
/** Adds produced or captured goods. STUB */
export function addStock(_ctx: SimContext, _s: Settlement, _good: Good, _amount: number): void {}
