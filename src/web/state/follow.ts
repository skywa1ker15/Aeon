/**
 * Whom the visitor follows in each shared world. Kept in this browser, because the shared world only moves on every
 * few hours: following someone across time means coming back later.
 */
import { readPref, writePref } from '../shell/prefs.ts'
import type { World } from '../../sim/types.ts'
import type { Selection } from './store.ts'

/** Serves where the browser keeps nothing. */
const kept = new Map<string, string>()
const key = (worldId: string): string => `follow.${worldId}`

export function rememberFollow(worldId: string, who: Selection | null): void {
  const text = who ? `${who.kind}:${who.id}` : ''
  kept.set(worldId, text)
  writePref(key(worldId), text)
}
/** Someone who has died or a people that has ended is still returned, so that the visitor hears of it. */
export function recallFollow(w: World): Selection | null {
  const [, kind, digits] = /^(person|settlement|civ):(\d{1,10})$/.exec(kept.get(w.meta.id) ?? readPref(key(w.meta.id)) ?? '') ?? []
  const id = Number(digits)
  if (kind === 'person') return id > 0 && id < w.people.nextId ? { kind, id } : null
  if (kind === 'settlement') return w.settlements.has(id) ? { kind, id } : null
  return kind === 'civ' && w.civs.has(id) ? { kind, id } : null
}
