import type { PersonRecord } from '../types.ts'

/**
 * A people block is a list of records. Records without inner detail (traits, personality, skills, memories) are written
 * column by column instead, which takes about 17 bytes per person after compression instead of 30 and loses nothing.
 */
export interface PackedPeople { v: 1; columns: Record<string, unknown[]>; rest: PersonRecord[] }

const INNER = ['traits', 'personality', 'skills', 'memories'] as const
const PLAIN = ['given', 'family', 'sex', 'cause', 'children', 'birthSettlement', 'settlement', 'civ', 'culture', 'language', 'religion', 'occupation', 'fame', 'flags'] as const
/** Stored as the difference to the entry before. */
const STEPS = ['id', 'born', 'deathEvent'] as const
/** Stored as the distance to the person's own id; 0 = not known. */
const KIN = ['mother', 'father', 'spouse'] as const
const KEYS = new Set<string>([...INNER, ...PLAIN, ...STEPS, ...KIN, 'died'])

/** Only a record that comes back exactly as it was may go into the columns. */
const fits = (p: PersonRecord): boolean =>
  INNER.every((k) => p[k].length === 0) && KIN.every((k) => p[k] !== p.id) && Object.keys(p).length === KEYS.size && Object.keys(p).every((k) => KEYS.has(k))

export function packPeople(items: readonly PersonRecord[]): readonly PersonRecord[] | PackedPeople {
  const bare = items.filter(fits)
  if (bare.length < 2) return items
  const columns: PackedPeople['columns'] = { life: bare.map((p) => p.died - p.born) }
  for (const k of PLAIN) columns[k] = bare.map((p) => p[k])
  for (const k of STEPS) columns[k] = bare.map((p, i) => p[k] - (bare[i - 1]?.[k] ?? 0))
  for (const k of KIN) columns[k] = bare.map((p) => (p[k] === 0 ? 0 : p.id - p[k]))
  return { v: 1, columns, rest: items.filter((p) => !fits(p)) }
}

/** Accepts both forms and returns the records in the order of their ids. Throws when the content is neither. */
export function unpackPeople(data: unknown): PersonRecord[] {
  if (Array.isArray(data)) return data as PersonRecord[]
  const { v, columns, rest } = (data ?? {}) as Partial<PackedPeople>
  if (v !== 1 || !columns || !Array.isArray(rest)) throw new Error('it is not a list of people')
  const n = columns['id']?.length ?? 0
  for (const k of ['life', ...PLAIN, ...STEPS, ...KIN]) if (columns[k]?.length !== n) throw new Error(`its column "${k}" does not have ${n} entries`)
  const at = (k: string, i: number): number => columns[k]![i] as number
  const step = { id: 0, born: 0, deathEvent: 0 }
  const out: PersonRecord[] = []
  for (let i = 0; i < n; i++) {
    for (const k of STEPS) step[k] += at(k, i)
    const { id, born } = step
    const kin = (k: (typeof KIN)[number]): number => (at(k, i) === 0 ? 0 : id - at(k, i))
    const plain = Object.fromEntries(PLAIN.map((k) => [k, columns[k]![i]])) as Pick<PersonRecord, (typeof PLAIN)[number]>
    out.push({ ...plain, ...step, died: born + at('life', i), mother: kin('mother'), father: kin('father'), spouse: kin('spouse'), traits: [], personality: [], skills: [], memories: [] })
  }
  return [...out, ...rest].sort((a, b) => a.id - b.id)
}
