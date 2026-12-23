import type { EmitInput, HistoricalEvent, PersonRecord, SimContext, World } from '../types.ts'
import { DEATH_CAUSES, N_MEMORIES, N_PERSONALITY, N_SKILLS, N_TRAITS } from '../constants.ts'
import type { DeathCause } from '../constants.ts'

export const RECENT_LIMIT = 400
/** Every dedup key is kept at least this long, whatever its span. */
export const KEY_YEARS = 50

export function emitEvent(w: World, e: EmitInput): number {
  if (!e.cause) throw new Error(`Event "${e.title}" has no cause`)
  const h = w.history
  if (e.key) {
    const seen = h.keys[e.key]
    if (seen !== undefined && w.tick - seen < (e.keyYears ?? 1) * 4) {
      return h.recent.findLast((r) => r.data['key'] === e.key)?.id ?? 0
    }
    h.keys[e.key] = w.tick
    if ((e.keyYears ?? 1) > KEY_YEARS) (h.keysUntil ??= {})[e.key] = w.tick + e.keyYears! * 4
  }
  const event: HistoricalEvent = {
    id: h.nextEventId++, tick: w.tick, type: e.type, importance: e.importance, title: e.title, description: e.description,
    cell: e.cell ?? -1, people: (e.people ?? []).filter((x) => x > 0), settlements: (e.settlements ?? []).filter((x) => x > 0),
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

/** `recent` shares objects with `pending`, so a consequence added in the same run reaches the saved block. */
export function addConsequence(w: World, eventId: number, text: string): void {
  const e = w.history.recent.findLast((r) => r.id === eventId) ?? w.history.pending.findLast((r) => r.id === eventId)
  if (e && !e.consequences.includes(text) && e.consequences.length < 12) e.consequences.push(text)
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
    traits: [...p.traits.subarray(row * N_TRAITS, (row + 1) * N_TRAITS)], personality: [...p.personality.subarray(row * N_PERSONALITY, (row + 1) * N_PERSONALITY)],
    skills: [...p.skills.subarray(row * N_SKILLS, (row + 1) * N_SKILLS)], memories, deathEvent,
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
