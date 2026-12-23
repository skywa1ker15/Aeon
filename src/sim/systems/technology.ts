import type { System } from '../types.ts'
/** STUB */
export const technologySystem: System = { name: 'technology' }
import type { SimContext, Settlement, Civ } from '../types.ts'
import type { Tech } from '../constants.ts'
import { TECH_INDEX } from '../constants.ts'
import { bitHas } from '../core/bitset.ts'
export interface TechDef {
  id: Tech
  name: string
  domain: 'survival' | 'food' | 'materials' | 'construction' | 'transport' | 'knowledge' | 'society' | 'military' | 'medicine' | 'energy' | 'science' | 'industry' | 'information' | 'space'
  description: string
  /** Every group needs one member known: [[a, b], [c]] = (a or b) and c. */
  requires: Tech[][]
  /** 1 easy .. 100 very hard */
  difficulty: number
}
/** Same order as TECHS. STUB */
export const TECH_DEFS: TechDef[] = []
/** True when a settlement or civ practises a technology. */
export const hasTech = (x: { known: Uint32Array }, tech: Tech): boolean => bitHas(x.known, TECH_INDEX[tech])
/** Records a discovery or arrival of a technology with event, inventor and knowledge changes. STUB */
export function grantTech(_ctx: SimContext, _s: Settlement, _tech: Tech, _how: string, _inventorId = 0, _causes: number[] = []): number { return 0 }
/** Removes a technology from everyone in a settlement (loss, god mode). STUB */
export function removeTech(_ctx: SimContext, _s: Settlement, _tech: Tech, _cause: string): void {}
/** Recomputes settlement.mods from known techs, buildings and laws. STUB */
export function refreshMods(_ctx: SimContext, _s: Settlement, _civ?: Civ): void {}
