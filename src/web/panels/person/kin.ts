import { useEffect, useMemo, useReducer, useRef } from 'react'
import { MEMORY_KINDS } from '../../../sim/constants.ts'
import type { MemoryKind } from '../../../sim/constants.ts'
import type { PersonRecord, World } from '../../../sim/types.ts'
import { useStore } from '../../state/store.ts'
import { findChildren, findPerson } from '../../state/data.ts'
import { fromRecord, kinIndex, localSubject } from './model.ts'
import type { Subject } from './model.ts'

/**
 * Finds people and their children wherever they are kept: in the world itself, or in the archive of
 * the dead, which is read on demand. A reader answers at once with what is known, notes what it had
 * to leave open, and the hook fetches exactly that and renders again.
 */
export interface Reader {
  /** undefined = still being read, null = no record found. */
  subject(id: number): Subject | null | undefined
  /** Children known so far, oldest first. */
  children(id: number): number[]
  /** Records read from the archive so far, for texts that name relatives. */
  records(): PersonRecord[]
  readonly pending: boolean
}
const people = new Map<number, PersonRecord>()
const offspring = new Map<number, number[]>()
/** World and mode the two maps belong to: a private copy may let the same people die at another time. */
let scope = ''
/** Questions the archive could not answer. Asked again when a newer world arrives. */
const unknown = new WeakMap<World, Set<string>>()

export function useKin(w: World, rev: number): Reader {
  const [version, bump] = useReducer((n: number) => n + 1, 0)
  const want = useRef({ people: new Set<number>(), children: new Set<number>() })
  const running = useRef(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const at = `${w.meta.id}:${useStore((s) => s.mode)}`
  const reader = useMemo<Reader>(() => {
    if (scope !== at) { scope = at; people.clear(); offspring.clear() }
    const index = kinIndex(w)
    let gaps = unknown.get(w)
    if (!gaps) unknown.set(w, (gaps = new Set()))
    const missing = gaps
    const cache = new Map<number, Subject | null | undefined>()
    let pending = false
    const subject = (id: number): Subject | null | undefined => {
      if (id <= 0) return null
      if (cache.has(id)) return cache.get(id)
      let s: Subject | null | undefined = localSubject(w, id)
      if (!s) {
        const r = people.get(id)
        // In a replay, nobody born later exists yet.
        s = r ? (r.born <= w.tick ? fromRecord(r) : null) : missing.has(`p${id}`) ? null : undefined
        if (s === undefined) { want.current.people.add(id); pending = true }
      }
      cache.set(id, s)
      return s
    }
    return {
      subject,
      children(id) {
        const here = index.children.get(id) ?? []
        const all = [...new Set([...here, ...(offspring.get(id) ?? [])])]
        const s = subject(id)
        if (s && all.length < s.children && !missing.has(`c${id}`)) { want.current.children.add(id); pending = true }
        const born = new Map(all.map((c) => [c, subject(c)?.born ?? 0]))
        return all.sort((a, b) => born.get(a)! - born.get(b)! || a - b)
      },
      records: () => [...people.values()],
      get pending() { return pending },
    }
    // `version` rises when the archive has answered.
  }, [w, rev, at, version])

  useEffect(() => {
    const ids = [...want.current.people], parents = [...want.current.children]
    if (running.current || ids.length + parents.length === 0) return
    want.current.people.clear()
    want.current.children.clear()
    running.current = true
    const gaps = unknown.get(w)!
    void Promise.all([
      ...ids.map(async (id) => { const r = await findPerson(id).catch(() => null); if (scope !== at) return; if (r) people.set(id, r); else gaps.add(`p${id}`) }),
      ...parents.map(async (id) => { const c = await findChildren(id).catch(() => null); if (scope !== at) return; if (c) offspring.set(id, c); gaps.add(`c${id}`) }),
    ]).then(() => { running.current = false; if (mounted.current) bump() })
  })
  return reader
}

export interface Family {
  centre: Subject
  mother: number
  father: number
  /** Mother's mother, mother's father, father's mother, father's father. 0 = not recorded. */
  grandparents: [number, number, number, number]
  siblings: { id: number; half: boolean }[]
  /** Present partner first, then those remembered from earlier marriages, then others who share a child with the centre. */
  partners: { id: number; bond: 'spouse' | 'late' | 'former' | 'parent' }[]
  children: { id: number; children: number[] }[]
}
export function familyOf(k: Reader, id: number): Family | null {
  const c = k.subject(id)
  if (!c) return null
  const m = k.subject(c.mother), f = k.subject(c.father)
  const seen = new Set<number>([id])
  const siblings: Family['siblings'] = []
  for (const parent of [c.mother, c.father]) {
    if (parent === 0) continue
    for (const x of k.children(parent)) {
      if (seen.has(x)) continue
      seen.add(x)
      const s = k.subject(x)
      siblings.push({ id: x, half: !!s && !(s.mother === c.mother && s.father === c.father) })
    }
  }
  const born = (x: number): number => k.subject(x)?.born ?? 0
  siblings.sort((a, b) => born(a.id) - born(b.id) || a.id - b.id)
  const children = k.children(id).map((x) => ({ id: x, children: k.children(x) }))
  const partners: Family['partners'] = c.spouse ? [{ id: c.spouse, bond: 'spouse' }] : []
  // A marriage that ended leaves no trace in the spouse field, only in the memories of whoever lived on.
  const recalled = (kind: MemoryKind): number[] => c.memories.filter((x) => x.kind === MEMORY_KINDS.indexOf(kind) && x.ref > 0).sort((a, b) => b.tick - a.tick).map((x) => x.ref)
  const widowed = recalled('death_of_spouse')
  const add = (x: number, married: boolean): void => {
    if (x <= 0 || partners.some((q) => q.id === x)) return
    // A record keeps whom someone was married to on the day they died.
    const s = k.subject(x), late = widowed.includes(x) || (!!s && s.died >= 0 && s.spouse === id)
    partners.push({ id: x, bond: late ? 'late' : married ? 'former' : 'parent' })
  }
  for (const x of [...widowed, ...recalled('parting'), ...recalled('marriage')]) add(x, true)
  for (const { id: x } of children) { const s = k.subject(x); if (s) add(s.mother === id ? s.father : s.mother, false) }
  return { centre: c, mother: c.mother, father: c.father, grandparents: [m?.mother ?? 0, m?.father ?? 0, f?.mother ?? 0, f?.father ?? 0], siblings, partners, children }
}

/** Walks down the family. Stops asking the archive after `limit` people, and then says so. */
export function descendants(k: Reader, id: number, limit = 600): { living: number; dead: number; complete: boolean } {
  const seen = new Set<number>([id])
  let queue = [id], living = 0, dead = 0, complete = true
  while (queue.length > 0) {
    const next: number[] = []
    for (const p of queue) {
      if (seen.size > limit) { complete = false; break }
      const kids = k.children(p)
      if (kids.length < (k.subject(p)?.children ?? 0)) complete = false
      for (const c of kids) {
        if (seen.has(c)) continue
        seen.add(c)
        next.push(c)
        const s = k.subject(c)
        if (s && s.died < 0) living++
        else dead++
      }
    }
    queue = next
  }
  return { living, dead, complete }
}
