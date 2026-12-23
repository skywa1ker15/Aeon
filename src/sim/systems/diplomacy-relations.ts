/** The relation table: lookup, first contact, and the memories two peoples keep about each other. */
import { clamp, clamp01 } from '../core/dmath.ts'
import type { EntityTable } from '../core/table.ts'
import type { Civ, Relation, SimContext, Treaty, World } from '../types.ts'

export type RelationMemory = NonNullable<Relation['memories']>[number]

/** Memories fade to nothing over this many ticks (60 years). */
const MEMORY_TICKS = 240
const MAX_MEMORIES = 8

/** Order-independent key of a civ pair. */
export const pairKey = (a: number, b: number): number => (a < b ? a * 0x400000 + b : b * 0x400000 + a)

/** Lookup tables derived from the saved tables and rebuilt whenever those gain or lose a row. */
interface Index<T> { nextId: number; size: number; map: Map<number, T> }
const relationIndex = new WeakMap<EntityTable<Relation>, Index<Relation>>()
const treatyIndex = new WeakMap<EntityTable<Treaty>, Index<Treaty[]>>()

/** Relation between two civs, order-independent; undefined before first contact. */
export function relationOf(w: World, a: number, b: number): Relation | undefined {
  const table = w.relations
  let ix = relationIndex.get(table)
  if (!ix || ix.nextId !== table.nextId || ix.size !== table.size) {
    ix = { nextId: table.nextId, size: table.size, map: new Map(table.all().map((r) => [pairKey(r.a, r.b), r])) }
    relationIndex.set(table, ix)
  }
  return ix.map.get(pairKey(a, b))
}

const NONE: readonly Treaty[] = []
/** Treaties that were active when the index was built; callers still check endedTick. */
function pacts(w: World, a: number, b: number): readonly Treaty[] {
  const table = w.treaties
  let ix = treatyIndex.get(table)
  if (!ix || ix.nextId !== table.nextId || ix.size !== table.size) {
    ix = { nextId: table.nextId, size: table.size, map: new Map() }
    for (const t of table) {
      if (t.endedTick >= 0) continue
      for (let i = 0; i < t.members.length; i++) for (let j = i + 1; j < t.members.length; j++) {
        const key = pairKey(t.members[i]!, t.members[j]!)
        const list = ix.map.get(key)
        if (list) list.push(t)
        else ix.map.set(key, [t])
      }
    }
    treatyIndex.set(table, ix)
  }
  return ix.map.get(pairKey(a, b)) ?? NONE
}
/** Active treaty of a kind between two civs. */
export const treatyBetween = (w: World, a: number, b: number, kind: Treaty['kind']): Treaty | undefined =>
  pacts(w, a, b).find((t) => t.kind === kind && t.endedTick < 0)
/** Every active treaty that binds both civs. */
export const treatiesBetween = (w: World, a: number, b: number): Treaty[] => pacts(w, a, b).filter((t) => t.endedTick < 0)

/** Relations of one civ, in table order. */
export const relationsOf = (w: World, civId: number): Relation[] => w.relations.filter((r) => r.a === civId || r.b === civId)
export const otherIn = (r: Relation, civId: number): number => (r.a === civId ? r.b : r.a)

export const sentence = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)
const capitalCell = (w: World, civ: Civ): number => w.settlements.get(civ.capitalId)?.cell ?? -1

/**
 * Gets or creates the relation, emitting first contact. `how` is a phrase such as "traders from Oru reached Teva".
 * A civ that broke away from one already in touch takes over half of the old feeling, and no first contact is recorded.
 */
export function contact(ctx: SimContext, a: number, b: number, how: string, causes: number[] = []): Relation {
  const { w } = ctx
  const known = relationOf(w, a, b)
  if (known) return known
  const lo = w.civs.get(Math.min(a, b)), hi = w.civs.get(Math.max(a, b))
  if (!lo || !hi || lo === hi) throw new Error(`contact needs two different civs, got ${a} and ${b}`)
  const old = (lo.parentId && relationOf(w, lo.parentId, hi.id)) || (hi.parentId && relationOf(w, hi.parentId, lo.id)) || undefined
  const reason = old ? `${lo.name} and ${hi.name} had known each other since year ${Math.floor(old.contactTick / 4)}` : how || 'their people met'
  const rel = w.relations.create((id) => ({
    id, a: lo.id, b: hi.id, opinion: (old?.opinion ?? 0) / 2, tension: old ? 5 + old.tension / 2 : 10, trust: old ? 10 + old.trust / 2 : 20, trade: 0,
    contactTick: old?.contactTick ?? ctx.tick, atWar: 0, rivalry: false, lastReason: reason,
  }))
  if (old) return rel
  ctx.emit({
    type: 'contact', importance: Math.min(lo.population, hi.population) >= 150 ? 2 : 1, title: `${lo.name} and ${hi.name} met`,
    description: `${lo.name} (${lo.population} people) and ${hi.name} (${hi.population} people) now know of each other. How: ${reason}.`,
    cause: sentence(reason), causes, cell: capitalCell(w, lo), civs: [lo.id, hi.id], people: [lo.leaderId, hi.leaderId],
    consequences: ['Trade, treaties and disputes between them became possible'],
  })
  return rel
}

/** Share of a memory still felt, 1 fresh .. 0 gone. */
export const vividness = (m: RelationMemory, tick: number): number => Math.max(0, 1 - (tick - m.tick) / MEMORY_TICKS)

/** Stores a memory. The same reason and event refreshes the earlier one; when full, the faintest goes. */
export function rememberBetween(ctx: SimContext, rel: Relation, m: Omit<RelationMemory, 'tick'>): void {
  const list = (rel.memories ??= [])
  const same = list.find((x) => x.kind === m.kind && x.reason === m.reason && x.against === m.against && x.eventId === m.eventId)
  if (same) {
    same.opinion = clamp(same.opinion * vividness(same, ctx.tick) + m.opinion * 0.5, -60, 60)
    same.tick = ctx.tick
    return
  }
  list.push({ tick: ctx.tick, ...m })
  if (list.length <= MAX_MEMORIES) return
  let faintest = 0, least = Infinity
  for (let i = 0; i < list.length - 1; i++) {
    if (list[i]!.kind === 'war' && rel.atWar) continue
    // An event link is worth keeping: it is what a later war can point back to.
    const force = (Math.abs(list[i]!.opinion) + (list[i]!.eventId ? 6 : 0)) * vividness(list[i]!, ctx.tick)
    if (force < least) { least = force; faintest = i }
  }
  list.splice(faintest, 1)
}

/** Ticks (12 years) until a spy's count of the other side's forces is worth nothing. */
const WORD_TICKS = 48
/** 1 a spy has just come home .. 0 no word, or word too old to go by: how well one side knows the forces of the other. */
export const wordOf = (rel: Relation | undefined, by: number, tick: number): number => {
  const word = rel?.intel?.find((x) => x.by === by)
  return word ? clamp01(1 - (tick - word.tick) / WORD_TICKS) : 0
}
/** A spy of `by` has come home from the other side of the relation. `eventId` is the event that tells of it. */
export function bringWord(rel: Relation, by: number, tick: number, eventId: number): void {
  rel.intel = [...(rel.intel ?? []).filter((x) => x.by !== by), { by, tick, eventId }]
}

/** Drops memories nobody alive would hold any more. */
export function forget(rel: Relation, tick: number): void {
  if (rel.memories?.some((m) => vividness(m, tick) === 0)) rel.memories = rel.memories.filter((m) => vividness(m, tick) > 0)
}

/** Moves the numbers without leaving a memory. */
export function shift(rel: Relation, opinion: number, tension: number, trust: number): void {
  rel.opinion = clamp(rel.opinion + opinion, -100, 100)
  rel.tension = clamp(rel.tension + tension, 0, 100)
  rel.trust = clamp(rel.trust + trust, 0, 100)
}

/**
 * An incident between two civs changes how they see each other and is remembered.
 * `eventId` links the event behind it and `against` names the civ blamed, if one is.
 */
export function adjustOpinion(ctx: SimContext, a: number, b: number, opinion: number, tension: number, reason: string, eventId = 0, against = 0): void {
  const { w } = ctx
  const alive = (id: number): boolean => (w.civs.get(id)?.endedTick ?? 0) < 0
  if (a === b || !alive(a) || !alive(b)) return
  const rel = relationOf(w, a, b) ?? contact(ctx, a, b, reason, eventId ? [eventId] : [])
  shift(rel, opinion, tension, opinion * 0.3)
  rel.lastReason = reason
  // Everyday friction moves the mood and is forgotten; what is worth telling stays.
  if (Math.abs(opinion) >= 6 || eventId) rememberBetween(ctx, rel, { kind: 'incident', opinion, reason, eventId, against })
}
