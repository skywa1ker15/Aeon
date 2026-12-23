import type { System } from '../types.ts'
/** STUB */
export const languageSystem: System = { name: 'language' }
import type { Language, World } from '../types.ts'
import type { Rng } from '../core/rng.ts'
/** New language: random phonology, or a daughter with sound changes. STUB */
export function createLanguage(_w: World, _rng: Rng, _opts: { parentId?: number } = {}): Language { throw new Error('not built') }
/** Word for a concept, coined and stored on first use. STUB */
export function word(_w: World, _languageId: number, concept: string): string { return concept }
/** STUB */
export function personName(_w: World, _languageId: number, _rng: Rng, _sex: 0 | 1): string { return 'Ana' }
export function familyName(_w: World, _languageId: number, _rng: Rng): string { return 'Tarun' }
/** kind examples: settlement, river, mountains, sea, people, star, god. STUB */
export function placeName(_w: World, _languageId: number, _rng: Rng, _kind: string): string { return 'Orun' }
/** 0 same .. 1 unrelated. STUB */
export function languageDistance(_w: World, a: number, b: number): number { return a === b ? 0 : 1 }
