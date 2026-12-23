import type { PersonRecord, World } from '../../sim/types.ts'

/** Where the dead are looked up: the archive of the world on screen. */
export interface Registry {
  person(id: number): Promise<PersonRecord | null>
  children(id: number): Promise<number[]>
}
export interface FamilyRecords {
  /** Dead ancestors and descendants. The living need no record. */
  records: PersonRecord[]
  /** Birth of the earliest relative found. */
  since: number
  /** More descendants exist than were read. */
  capped: boolean
  /** The archive no longer holds some of the relatives it should. */
  gaps: boolean
}

/** Rounds of parents that are looked up. */
const GENERATIONS_UP = 6
/** Descendants read at most. A founder of an old world has very many. */
export const FAMILY_LIMIT = 600

/** Children in the archive, among the living, and among the dead that the world has yet to hand over. */
async function childrenOf(w: World, id: number, archive: Registry): Promise<Set<number>> {
  const kids = new Set(await archive.children(id).catch((): number[] => []))
  for (const r of w.history.pendingDead) if (r.mother === id || r.father === id) kids.add(r.id)
  return kids
}

/** Who carries the family on: the eldest living child, or when there is none the eldest of the nearest later generation. */
export async function heirOf(w: World, id: number, archive: Registry, limit = FAMILY_LIMIT): Promise<{ id: number; generation: number } | null> {
  const p = w.people, seen = new Set([id])
  let front = [id]
  for (let generation = 1; front.length > 0 && seen.size <= limit; generation++) {
    const next: number[] = []
    for (const who of front) for (const kid of await childrenOf(w, who, archive)) if (!seen.has(kid)) { seen.add(kid); next.push(kid) }
    const born = (x: number): number => p.bornTick[p.row(x)]!
    const heir = next.filter((x) => p.isAlive(x)).sort((a, b) => born(a) - born(b) || a - b)[0]
    if (heir) return { id: heir, generation }
    front = next
  }
  return null
}

/** Collects the records of someone's dead parents, grandparents and so on, then of all dead descendants, so that no chain of kinship breaks at a grave. */
export async function readFamily(w: World, id: number, archive: Registry, limit = FAMILY_LIMIT): Promise<FamilyRecords> {
  const p = w.people
  const records = new Map<number, PersonRecord>()
  const pending = new Map(w.history.pendingDead.map((r) => [r.id, r]))
  let since = w.tick, gaps = false
  /** Parents, birth and number of children of anyone, dead or alive. The records of the dead are kept on the way. */
  const look = async (who: number): Promise<{ mother: number; father: number; born: number; children: number } | null> => {
    const row = p.row(who)
    if (row >= 0) return { mother: p.mother[row]!, father: p.father[row]!, born: p.bornTick[row]!, children: p.children[row]! }
    const r = pending.get(who) ?? await archive.person(who).catch(() => null)
    if (r) records.set(who, r)
    else gaps = true
    return r
  }
  const seen = new Set<number>()
  let front = [id]
  for (let depth = 0; depth < GENERATIONS_UP && front.length > 0; depth++) {
    const next: number[] = []
    for (const who of front) {
      if (who <= 0 || seen.has(who)) continue
      seen.add(who)
      const x = await look(who)
      if (!x) continue
      since = Math.min(since, x.born)
      next.push(x.mother, x.father)
    }
    front = next
  }
  const down = new Set([id])
  let capped = false
  front = [id]
  while (front.length > 0 && !capped) {
    const next: number[] = []
    for (const who of front) {
      const x = await look(who)
      if (!x || x.children === 0) continue
      const kids = await childrenOf(w, who, archive)
      if (kids.size < x.children) gaps = true
      for (const kid of kids) {
        if (down.has(kid)) continue
        if (down.size > limit) { capped = true; break }
        down.add(kid)
        next.push(kid)
      }
      if (capped) break
    }
    // The last generation taken on needs its records too, even when nobody below it is read.
    if (capped) for (const kid of next) await look(kid)
    front = next
  }
  return { records: [...records.values()], since: Math.max(0, since), capped, gaps }
}
