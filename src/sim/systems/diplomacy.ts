import type { System } from '../types.ts'
/** STUB */
export const diplomacySystem: System = { name: 'diplomacy' }
import type { Relation, SimContext, Treaty, World } from '../types.ts'
/** Relation between two civs, order-independent; undefined before first contact. */
export function relationOf(w: World, a: number, b: number): Relation | undefined {
  const lo = Math.min(a, b), hi = Math.max(a, b)
  return w.relations.find((r) => r.a === lo && r.b === hi)
}
/** Gets or creates the relation, emitting first contact. STUB */
export function contact(_ctx: SimContext, _a: number, _b: number, _how: string): Relation { throw new Error('not built') }
/** STUB */
export function adjustOpinion(_ctx: SimContext, _a: number, _b: number, _opinion: number, _tension: number, _reason: string): void {}
/** STUB */
export function signTreaty(_ctx: SimContext, _kind: Treaty['kind'], _memberIds: number[], _years: number, _terms: string[], _cause: string, _causes: number[] = []): Treaty { throw new Error('not built') }
/** Active treaty of a kind between two civs. */
export const treatyBetween = (w: World, a: number, b: number, kind: Treaty['kind']): Treaty | undefined =>
  w.treaties.find((t) => t.kind === kind && t.endedTick < 0 && t.members.includes(a) && t.members.includes(b))
