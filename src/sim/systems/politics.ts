import type { System } from '../types.ts'
/** STUB */
export const politicsSystem: System = { name: 'politics' }
import type { Civ, Government, SimContext } from '../types.ts'
/** Starting government for a new civ from culture and size. STUB */
export function defaultGovernment(ctx: SimContext, _civ: { cultureId: number; population: number }): Government {
  return { kind: 'tribal_council', sinceTick: ctx.tick, legitimacy: 0.6, corruption: 0.1, stability: 0.6, taxRate: 0, term: 0, nextContestTick: -1, succession: 'elder' }
}
/** Puts a living person in charge, closing the previous reign, with event. personId 0 = choose by the succession rule. STUB */
export function installLeader(_ctx: SimContext, _civ: Civ, _personId: number, _how: string, _causes: number[] = []): void {}
/** Changes the form of government with event. STUB */
export function changeGovernment(_ctx: SimContext, _civ: Civ, _kind: Government['kind'], _cause: string, _causes: number[] = []): void {}
