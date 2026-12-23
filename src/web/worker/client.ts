import type { GodCommand, Intervention, World } from '../../sim/types.ts'
/** Controls the private simulation running in a Web Worker. STUB: signatures are fixed. */
/** Copies the shown world into the worker and switches the store to sandbox mode. */
export async function startSandbox(): Promise<void> {}
/** Creates a brand-new world from a seed in the worker, reporting real progress to the store. */
export async function createSandboxWorld(_opts: { name: string; seed: string; config?: Partial<World['config']>; rules?: Partial<World['rules']> }): Promise<void> {}
/** years per real second; the worker streams new states and events into the store. */
export function play(_yearsPerSecond: number): void {}
export function pause(): void {}
/** Advances exactly this many years as fast as possible, then pauses. */
export async function runYears(_years: number): Promise<void> {}
/** Applies a god command to the sandbox copy and resolves with its recorded result. */
export async function applyLocal(_command: GodCommand): Promise<Intervention> { throw new Error('not built') }
export function stopSandbox(): void {}
