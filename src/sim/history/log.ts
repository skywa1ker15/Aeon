import type { EmitInput, HistoricalEvent, PersonRecord, SimContext, World } from '../types.ts'
import { DEATH_CAUSES, FLAG, N_MEMORIES, N_PERSONALITY, N_RELATIONS, N_SKILLS, N_TRAITS, TECH_WORDS } from '../constants.ts'
import type { DeathCause } from '../constants.ts'

export const RECENT_LIMIT = 400
/** Every dedup key is kept at least this long, whatever its span. */
export const KEY_YEARS = 50

/** Lines an event can hold, and how many of them may be minor, so that a run of small news never keeps the outcome out. */
const MAX_CONSEQUENCES = 12, MAX_MINOR = 6

/** Where an event lies when its emitter names no cell: the first place in it, the seat of the first people, or the home of the first person. */
function cellOf(w: World, e: EmitInput): number {
  if (e.cell !== undefined && e.cell >= 0) return e.cell
  const place = (id: number | undefined): number | undefined => (id ? w.settlements.get(id)?.cell : undefined)
  for (const id of e.settlements ?? []) { const at = place(id); if (at !== undefined) return at }
  for (const id of e.civs ?? []) { const at = place(w.civs.get(id)?.capitalId); if (at !== undefined) return at }
  for (const id of e.people ?? []) { const row = w.people.row(id), at = row >= 0 ? place(w.people.settlement[row]) : undefined; if (at !== undefined) return at }
  return -1
}

/** Events are kept in the order they were numbered, so one is found by halving. */
function eventById(list: readonly HistoricalEvent[], id: number): HistoricalEvent | undefined {
  let lo = 0, hi = list.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, x = list[mid]!
    if (x.id === id) return x
    if (x.id < id) lo = mid + 1
    else hi = mid - 1
  }
  return undefined
}

/** Id of the recent event that last used a dedup key, or 0. `tick` is when the key was last set. */
function keyHolder(recent: readonly HistoricalEvent[], key: string, tick: number): number {
  let lo = 0, hi = recent.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (recent[mid]!.tick <= tick) lo = mid + 1; else hi = mid }
  for (let i = lo - 1; i >= 0 && recent[i]!.tick === tick; i--) if (recent[i]!.data['key'] === key) return recent[i]!.id
  // Some keys are set without an event of their own: then an older one may still hold it.
  return recent.findLast((r) => r.data['key'] === key)?.id ?? 0
}

export function emitEvent(w: World, e: EmitInput): number {
  if (!e.cause) throw new Error(`Event "${e.title}" has no cause`)
  const h = w.history
  if (e.key) {
    const seen = h.keys[e.key]
    if (seen !== undefined && w.tick - seen < (e.keyYears ?? 1) * 4) {
      return keyHolder(h.recent, e.key, seen)
    }
    h.keys[e.key] = w.tick
    if ((e.keyYears ?? 1) > KEY_YEARS) (h.keysUntil ??= {})[e.key] = w.tick + e.keyYears! * 4
  }
  const event: HistoricalEvent = {
    id: h.nextEventId++, tick: w.tick, type: e.type, importance: e.importance, title: e.title, description: e.description,
    cell: cellOf(w, e), people: (e.people ?? []).filter((x) => x > 0), settlements: (e.settlements ?? []).filter((x) => x > 0),
    civs: [...new Set(e.civs ?? [])].filter((x) => x > 0), cause: e.cause,
    causes: [...new Set(e.causes ?? [])].filter((x) => x > 0 && x < h.nextEventId - 1), consequences: [...(e.consequences ?? [])], data: { ...(e.data ?? {}) },
  }
  if (e.key) event.data['key'] = e.key
  h.pending.push(event)
  if (event.importance >= 1) {
    h.recent.push(event)
    if (h.recent.length > RECENT_LIMIT * 1.25) h.recent = h.recent.slice(-RECENT_LIMIT)
  }
  if (event.importance >= 4) h.landmarks.push({ id: event.id, tick: event.tick, type: event.type, importance: event.importance, title: event.title, cell: event.cell, civs: event.civs })
  return event.id
}

/** `recent` shares objects with `pending`, so a consequence added in the same run reaches the saved block. Minor lines leave room for the ones that matter. */
export function addConsequence(w: World, eventId: number, text: string, minor = false): void {
  const e = eventById(w.history.recent, eventId) ?? eventById(w.history.pending, eventId)
  if (e && !e.consequences.includes(text) && e.consequences.length < (minor ? MAX_MINOR : MAX_CONSEQUENCES)) e.consequences.push(text)
}

const REMEMBERED = FLAG.leader | FLAG.noble | FLAG.founder | FLAG.commander | FLAG.inventor | FLAG.godMade
/** Known beyond their village, or holding a role that history refers to: their records are never shortened. */
export const isRemembered = (p: { fame: number; flags: number }): boolean => p.fame >= 1 || (p.flags & REMEMBERED) !== 0
/** Bonds kept on the record of someone remembered. */
const KEPT_TIES = 3

/** What only remembered people keep: their strongest bonds, political idea, standing and learning. */
function innerLife(w: World, row: number): Pick<PersonRecord, 'ties' | 'ideology' | 'status' | 'known'> {
  const p = w.people
  const ties: [number, number, number][] = []
  for (let i = row * N_RELATIONS; i < (row + 1) * N_RELATIONS; i++) if (p.relId[i]) ties.push([p.relId[i]!, p.relKind[i]!, p.relAffinity[i]!])
  ties.sort((a, b) => Math.abs(b[2]) - Math.abs(a[2]) || a[0] - b[0])
  return { ties: ties.slice(0, KEPT_TIES), ideology: p.ideology[row]!, status: Math.round(p.status[row]! * 100) / 100, known: part(p.knowledge, row, TECH_WORDS) }
}

/** One person's share of a strided column as a plain list. */
function part(column: Uint8Array | Uint32Array, row: number, width: number): number[] {
  const out: number[] = []
  for (let i = row * width, end = i + width; i < end; i++) out.push(column[i]!)
  return out
}

export function personRecord(w: World, row: number, cause: DeathCause | string, deathEvent: number): PersonRecord {
  const p = w.people
  const s = w.settlements.get(p.settlement[row]!)
  const memories: PersonRecord['memories'] = []
  for (let i = 0; i < N_MEMORIES; i++) {
    const at = row * N_MEMORIES + i
    if (p.memKind[at]) memories.push([p.memKind[at]!, p.memValence[at]!, p.memTick[at]!, p.memRef[at]!])
  }
  return {
    id: p.id[row]!, given: p.given[row]!, family: p.family[row]!, sex: p.sex[row] === 1 ? 1 : 0, born: p.bornTick[row]!, died: w.tick, cause,
    mother: p.mother[row]!, father: p.father[row]!, spouse: p.spouse[row]!, children: p.children[row]!,
    birthSettlement: p.birthSettlement[row]!, settlement: p.settlement[row]!, civ: s?.civId ?? 0, culture: p.culture[row]!, language: p.language[row]!, religion: p.religion[row]!,
    occupation: p.occupation[row]!, fame: Math.round(p.fame[row]! * 100) / 100, flags: p.flags[row]!,
    traits: part(p.traits, row, N_TRAITS), personality: part(p.personality, row, N_PERSONALITY), skills: part(p.skills, row, N_SKILLS), memories, deathEvent,
    ...(isRemembered({ fame: p.fame[row]!, flags: p.flags[row]! }) && innerLife(w, row)),
  }
}

export function killPerson(ctx: SimContext, row: number, cause: DeathCause, opts: { causes?: number[]; killerId?: number; detail?: string } = {}): void {
  const { w } = ctx
  const p = w.people
  if (p.dead[row]) return
  const id = p.id[row]!
  const age = p.ageYears(row, w.tick)
  const s = w.settlements.get(p.settlement[row]!)
  const fame = p.fame[row]!
  const importance = fame >= 20 ? 3 : fame >= 8 ? 2 : fame >= 3 ? 1 : 0
  const where = s ? ` in ${s.name}` : ''
  const eventId = emitEvent(w, {
    type: 'death', importance, title: `${p.fullName(row)} died`,
    description: `${p.fullName(row)} died${where} aged ${Math.floor(age)}. Cause: ${opts.detail ?? cause}.`,
    cause: opts.detail ?? cause, causes: opts.causes ?? [], cell: s?.cell ?? -1, people: opts.killerId ? [id, opts.killerId] : [id], settlements: s ? [s.id] : [], civs: s?.civId ? [s.civId] : [],
  })
  p.dead[row] = 1
  w.ledger.deaths++
  const ci = DEATH_CAUSES.indexOf(cause)
  w.ledger.deathsByCause[ci] = (w.ledger.deathsByCause[ci] ?? 0) + 1
  w.history.pendingDead.push(personRecord(w, row, cause, eventId))
  // Grief and widowhood
  const spouse = p.row(p.spouse[row]!)
  if (spouse >= 0 && !p.dead[spouse]) {
    if (p.spouse[spouse] === id) p.spouse[spouse] = 0
    p.remember(spouse, 'death_of_spouse', -80, w.tick, id)
    p.stress[spouse] = Math.min(1, p.stress[spouse]! + 0.35)
  }
  for (const parent of [p.mother[row]!, p.father[row]!]) {
    const r = p.row(parent)
    if (r >= 0 && !p.dead[r]) { p.remember(r, 'death_of_child', -90, w.tick, id); p.stress[r] = Math.min(1, p.stress[r]! + 0.3) }
  }
  if (p.children[row]! > 0) {
    // A native search through one column finds the children of a parent in a few microseconds.
    const parents = p.sex[row] === 1 ? p.father : p.mother
    for (let r = parents.indexOf(id); r >= 0 && r < p.count; r = parents.indexOf(id, r + 1)) {
      if (p.dead[r]) continue
      const grown = p.ageYears(r, w.tick) >= 14
      p.remember(r, 'death_of_parent', grown ? -60 : -85, w.tick, id)
      p.stress[r] = Math.min(1, p.stress[r]! + (grown ? 0.15 : 0.3))
    }
  }
}
