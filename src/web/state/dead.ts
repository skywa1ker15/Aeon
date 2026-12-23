import { useCallback, useEffect, useMemo, useReducer, useState } from 'react'
import { deadNames, readDead, unreadDead } from './archive.ts'
import { errorText } from './blocks.ts'
import type { DeadName } from './localArchive.ts'
import { useStore } from './store.ts'

export type { DeadName } from './localArchive.ts'
/** Registry files read without asking. One holds about 4,000 people. */
const FEW_FILES = 6

export interface Dead { list: readonly DeadName[]; /** Files with more names that are not read yet. */ unread: number; busy: boolean; error: string; read: () => void }
const NOBODY: readonly DeadName[] = []
/** Everyone who has died in the shown world. Their names are read when first `wanted`; many files only on request. */
export function useDead(wanted: boolean): Dead {
  const world = useStore((s) => s.world), rev = useStore((s) => s.rev), mode = useStore((s) => s.mode)
  const [version, bump] = useReducer((n: number) => n + 1, 0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const list = useMemo(() => (wanted ? deadNames() : NOBODY), [wanted, world, rev, mode, version])
  const unread = useMemo(() => (wanted ? unreadDead().length : 0), [wanted, world, rev, mode, version])
  const read = useCallback((): void => {
    setBusy(true)
    setError('')
    readDead(bump).catch((e: unknown) => setError(errorText(e))).finally(() => { setBusy(false); bump() })
  }, [])
  useEffect(() => { if (unread > 0 && unread <= FEW_FILES && !busy && !error) read() }, [unread, busy, error, read])
  return { list, unread, busy, error, read }
}
