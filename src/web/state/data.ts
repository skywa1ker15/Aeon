import type { HistoricalEvent, PersonRecord } from '../../sim/types.ts'
import type { SnapshotInfo } from '../../sim/persist/layout.ts'
/**
 * Reads published data from `./data/` and browser storage. All functions update the store
 * themselves where noted. STUB: signatures are fixed.
 */
/** Loads index, manifest, current world, highlights and the newest event blocks into the store. Sets status 'empty' when nothing is published. */
export async function loadLive(_worldId?: string): Promise<void> {}
/** Re-checks the manifest; reloads when a newer sequence was published. */
export async function refreshLive(): Promise<boolean> { return false }
/** Shows a historical snapshot in replay mode. The live world is untouched. */
export async function openSnapshot(_info: SnapshotInfo): Promise<void> {}
/** Returns from replay or sandbox to the published world. */
export async function returnToLive(): Promise<void> {}
/** Event blocks covering a tick range, loaded on demand and added to the store. */
export async function loadEvents(_fromTick: number, _toTick: number): Promise<HistoricalEvent[]> { return [] }
/** A dead person's permanent record, or null. */
export async function findPerson(_id: number): Promise<PersonRecord | null> { return null }
/** Children of a person among living and dead (searches loaded and needed blocks). */
export async function findChildren(_id: number): Promise<number[]> { return [] }
// Browser saves (IndexedDB)
export interface LocalSave { key: string; name: string; worldName: string; seed: string; tick: number; population: number; bytes: number; savedAt: string }
export async function listSaves(): Promise<LocalSave[]> { return [] }
export async function saveLocal(_name: string): Promise<void> {}
export async function loadSave(_key: string): Promise<void> {}
export async function deleteSave(_key: string): Promise<void> {}
/** Complete world as a .aeon.gz bundle (world, loaded history, version data). */
export async function exportBundle(): Promise<Blob> { return new Blob() }
/** Opens a bundle or .aeon.gz as a sandbox after full validation. */
export async function importBundle(_file: File): Promise<void> {}
