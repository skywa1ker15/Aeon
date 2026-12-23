import type { CommandEnvelope, CommandSpec, GodCommand, Intervention, SimContext, World } from '../types.ts'
/** Every intervention AEON supports. The UI builds its forms from this list. STUB */
export const COMMANDS: CommandSpec[] = []
export type Validation = { ok: true; command: GodCommand } | { ok: false; error: string }
/** Checks kind, types, ranges and that referenced entities exist. Unknown params are rejected. STUB */
export function validateCommand(_w: World, _input: unknown): Validation { return { ok: false, error: 'not built' } }
/** Parses and validates a whole submission. STUB */
export function parseEnvelope(_w: World, _json: string): { ok: true; envelope: CommandEnvelope } | { ok: false; errors: string[] } { return { ok: false, errors: ['not built'] } }
/** Applies a validated engine command, records an Intervention and an 'intervention' event. STUB */
export function applyCommand(_ctx: SimContext, _command: GodCommand, _by: string): Intervention { throw new Error('not built') }
