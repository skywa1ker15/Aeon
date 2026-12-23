import type { World } from '../types.ts'
/** Structural binary container: JSON header plus typed-array segments, versioned and checksummed. Uncompressed. STUB */
export function encodeWorld(_w: World): Uint8Array { throw new Error('not built') }
/** Verifies checksum and schema version, migrates old versions, rebuilds tables. Throws SaveError. STUB */
export function decodeWorld(_bytes: Uint8Array): World { throw new Error('not built') }
export class SaveError extends Error {}
