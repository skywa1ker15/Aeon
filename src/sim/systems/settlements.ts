import type { System } from '../types.ts'
/** STUB */
export const settlementsSystem: System = { name: 'settlements' }
import type { SimContext, Settlement, World } from '../types.ts'
import { N_BUILDINGS, N_GOODS, N_MODS, N_OCCUPATIONS, TECH_WORDS } from '../constants.ts'
/** Creates an empty settlement record with sane defaults and marks the cell. No event: callers use foundSettlement. */
export function newSettlement(w: World, opts: { name: string; cell: number; mobile: boolean; cultureId: number; languageId: number; religionId: number; parentId?: number; founderId?: number; civId?: number; mapId: number }): Settlement {
  const s = w.settlements.create((id) => ({
    id, name: opts.name, kind: opts.mobile ? 'band' : 'camp', cell: opts.cell, mobile: opts.mobile, destCell: -1,
    foundedTick: w.tick, endedTick: -1, endCause: '', founderId: opts.founderId ?? 0, parentId: opts.parentId ?? 0, civId: opts.civId ?? 0, occupierId: 0, besiegedBy: 0,
    cultureId: opts.cultureId, languageId: opts.languageId, religionId: opts.religionId, population: 0, peakPopulation: 0,
    known: new Uint32Array(TECH_WORDS), recorded: new Uint32Array(TECH_WORDS), mods: new Float32Array(N_MODS).fill(1), buildings: new Uint16Array(N_BUILDINGS),
    stock: new Float32Array(N_GOODS), price: new Float32Array(N_GOODS).fill(1), produced: new Float32Array(N_GOODS), consumed: new Float32Array(N_GOODS), labor: new Float32Array(N_OCCUPATIONS),
    treasury: 0, inequality: 0, housing: 0.5, sanitation: 0.5, unrest: 0, prosperity: 0.4, foodSecurity: 1, waterSecurity: 1, mapId: opts.mapId, hungerSeasons: 0,
    series: { tick: [], population: [], prosperity: [] },
  }))
  w.planet.settlementAt[opts.cell] = s.id
  return s
}
/** Founds a settlement with people from an existing one, with event and consequences. STUB */
export function foundSettlement(_ctx: SimContext, _from: Settlement, _rows: number[], _cell: number, _opts: { mobile: boolean; cause: string; causes?: number[]; civId?: number }): Settlement { throw new Error('not built') }
/** Ends a settlement. Remaining residents must already be moved or dead. STUB */
export function endSettlement(_ctx: SimContext, _s: Settlement, _cause: string, _causes: number[] = [], _destroyed = false): void {}
/** Suitability 0..1 of a cell for permanent living given technology: water, food, climate, slope, safety. STUB */
export function siteScore(_w: World, _cell: number, _known: Uint32Array): number { return 0 }
