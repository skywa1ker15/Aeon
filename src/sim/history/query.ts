import { N_SKILLS, OCCUPATIONS, SKILLS } from '../constants.ts'
import { bitCount } from '../core/bitset.ts'
import type { EventType } from '../constants.ts'
import type { HistoricalEvent, PersonRecord, World } from '../types.ts'
import { lifeOf, writeChapter } from './narrative.ts'
import type { Paragraph } from './narrative.ts'
import { capital, num, span, spaced, yearOf } from './phrases.ts'

export type HistoryScope = { kind: 'planet' } | { kind: 'person' | 'family' | 'settlement' | 'civ' | 'region'; id: number }
export interface Chapter { title: string; fromTick: number; toTick: number; paragraphs: Paragraph[] }

/** Event ids rise with time, so id order is time order. Copies of one event (from a block and from `recent`) are merged. */
function ordered(events: readonly HistoricalEvent[]): HistoricalEvent[] {
  let sorted = true
  for (let i = 1; i < events.length && sorted; i++) sorted = events[i]!.id > events[i - 1]!.id
  return sorted ? [...events] : [...events].sort((a, b) => a.id - b.id).filter((e, i, all) => i === 0 || e.id !== all[i - 1]!.id)
}

/**
 * Blood relatives of a person: generation 0 is the person, negative numbers are ancestors, positive ones
 * descendants. Works from the parent columns of the living and the records of the dead that were passed.
 */
export function familyOf(w: World, personId: number, records: readonly PersonRecord[] = []): Map<number, number> {
  const parents = new Map<number, [number, number]>()
  for (const r of [...records, ...w.history.pendingDead]) parents.set(r.id, [r.mother, r.father])
  const p = w.people
  for (let r = 0; r < p.count; r++) parents.set(p.id[r]!, [p.mother[r]!, p.father[r]!])
  const children = new Map<number, number[]>()
  for (const [id, pair] of parents) for (const x of pair) if (x > 0) { const list = children.get(x); if (list) list.push(id); else children.set(x, [id]) }
  const out = new Map<number, number>([[personId, 0]])
  const walk = (next: (id: number) => readonly number[], step: number): void => {
    let front = [personId]
    for (let g = step; front.length > 0; g += step) front = front.flatMap(next).filter((id) => id > 0 && !out.has(id) && out.set(id, g))
  }
  walk((id) => parents.get(id) ?? [], -1)
  walk((id) => children.get(id) ?? [], 1)
  return out
}

/** The civ and every people it came from, each with the last tick of the shared story. */
function lineage(w: World, civId: number): Map<number, number> {
  const out = new Map<number, number>([[civId, Infinity]])
  for (let c = w.civs.get(civId); c && c.parentId > 0 && !out.has(c.parentId); c = w.civs.get(c.parentId)) out.set(c.parentId, c.foundedTick)
  return out
}

/** Events in scope, oldest first. `events` is whatever has been loaded; `records` widens the family scope to the dead. */
export function eventsFor(w: World, events: HistoricalEvent[], scope: HistoryScope, records: readonly PersonRecord[] = []): HistoricalEvent[] {
  const all = ordered(events)
  switch (scope.kind) {
    case 'planet': return all
    case 'person': return all.filter((e) => e.people.includes(scope.id))
    case 'family': { const kin = familyOf(w, scope.id, records); return all.filter((e) => e.people.some((id) => kin.has(id))) }
    case 'settlement': return all.filter((e) => e.settlements.includes(scope.id))
    case 'civ': { const line = lineage(w, scope.id); return all.filter((e) => e.civs.some((id) => e.tick <= (line.get(id) ?? -1))) }
    case 'region': {
      const { region } = w.planet
      return all.filter((e) => (e.cell >= 0 ? region[e.cell] === scope.id : e.settlements.some((id) => { const s = w.settlements.get(id); return s !== undefined && region[s.cell] === scope.id })))
    }
  }
}

// ───────────────────────── chronicle

/** Events that can close one chapter and open the next. */
const TURNING = new Set<EventType>([
  'genesis', 'settlement_founded', 'settlement_destroyed', 'settlement_abandoned', 'civ_founded', 'civ_split', 'civ_merged', 'civ_collapsed', 'civ_transformed', 'government_change', 'revolution', 'rebellion', 'coup',
  'war_declared', 'peace', 'occupation', 'pandemic', 'epidemic', 'famine', 'eruption', 'climate_shift', 'religion_founded', 'invention', 'migration', 'bottleneck', 'leader_change', 'intervention',
])
interface Part { title: string; fromTick: number; toTick: number; events: HistoricalEvent[]; opening?: Paragraph }

function byEras(w: World, events: readonly HistoricalEvent[]): Part[] {
  const { eras } = w.history
  const parts: Part[] = eras.map((x, i) => {
    const end = eras[i + 1]?.fromTick ?? Infinity
    const inside = events.filter((e) => e.tick >= (i === 0 ? -1 : x.fromTick) && e.tick < end)
    const start = events.find((e) => e.type === 'era' && e.data['era'] === x.name)
    return { title: x.name, fromTick: x.fromTick, toTick: x.toTick, events: inside, opening: { text: x.why, eventIds: start ? [start.id] : [] } }
  })
  return parts.filter((x) => x.events.length > 0)
}
/** Cuts at the events that changed most, keeping chapters long enough to be worth reading. */
function byTurningPoints(events: readonly HistoricalEvent[]): Part[] {
  const first = events[0]!, last = events[events.length - 1]!
  const least = Math.max(100, (last.tick - first.tick) / 16)
  const parts: Part[] = []
  let open: Part | null = null
  for (const e of events) {
    const turning: boolean = TURNING.has(e.type) && e.importance >= 2
    const cut: boolean = open !== null && turning && ((open.events.length >= 4 && e.tick - open.fromTick >= least) || (e.importance >= 4 && open.events.length >= 3 && e.tick - open.fromTick >= least / 3))
    if (!open || cut) {
      open = { title: turning ? e.title : '', fromTick: e.tick, toTick: e.tick, events: [] }
      parts.push(open)
    }
    open.events.push(e)
    open.toTick = e.tick
  }
  for (const x of parts) if (!x.title) x.title = capital(span(x.fromTick, x.toTick))
  return parts
}

/**
 * Structured chronicle: chapters of consecutive years with prose built only from the events given. The
 * planet is told era by era; places, peoples and persons are told from one turning point to the next.
 */
export function chronicle(w: World, events: HistoricalEvent[], scope: HistoryScope, records: readonly PersonRecord[] = []): Chapter[] {
  const own = eventsFor(w, events, scope, records)
  if (own.length === 0) return []
  const known = new Map(ordered(events).map((e) => [e.id, e]))
  const parts = scope.kind === 'planet' && w.history.eras.length > 0 ? byEras(w, own) : byTurningPoints(own)
  const intimate = scope.kind === 'person' || scope.kind === 'family'
  return parts.map(({ title, fromTick, toTick, events: inside, opening }) => ({ title, fromTick, toTick, paragraphs: writeChapter(w, inside, known, { opening, intimate, maxEvents: Math.min(30, 12 + Math.floor((toTick - fromTick) / 100)) }) }))
}

// ───────────────────────── comparison

type Value = number | string | null
const GROUPS: [string, readonly EventType[]][] = [
  ['Wars begun', ['war_declared']], ['Battles, sieges and raids', ['battle', 'siege', 'raid']], ['Famines', ['famine']], ['Epidemics', ['epidemic', 'pandemic']],
  ['Natural disasters', ['drought', 'flood', 'wildfire', 'storm', 'hurricane', 'eruption', 'earthquake', 'temperature_extreme', 'tsunami', 'blight']],
  ['Discoveries and inventions', ['discovery', 'invention', 'medicine', 'writing']], ['Settlements founded', ['settlement_founded']], ['Settlements lost', ['settlement_abandoned', 'settlement_destroyed']],
  ['Changes of leader or government', ['leader_change', 'government_change', 'coup', 'revolution']], ['Works of art and festivals', ['art', 'festival', 'monument']],
]
const pct = (x: number): string => `${Math.round(x * 100)}%`
const last = (xs: readonly number[]): number | null => xs[xs.length - 1] ?? null

/** Current state of one scope under fixed labels. Two scopes are compared on the labels they share. */
function state(w: World, scope: HistoryScope, records: readonly PersonRecord[]): Map<string, Value> {
  const m = new Map<string, Value>()
  const living = w.settlements.filter((s) => s.endedTick < 0)
  switch (scope.kind) {
    case 'planet': {
      m.set('Population', w.people.count).set('Largest population', w.stats.population.length > 0 ? Math.max(...w.stats.population) : null).set('Settlements', living.length)
        .set('Technologies practised', last(w.stats.techs)).set('Years of history', yearOf(w.tick))
      break
    }
    case 'civ': {
      const c = w.civs.get(scope.id)
      if (!c) break
      const own = living.filter((s) => s.civId === c.id), end = c.endedTick < 0 ? w.tick : c.endedTick
      m.set('Population', c.endedTick < 0 ? c.population : 0).set('Largest population', Math.max(c.population, ...c.series.population)).set('Settlements', own.length).set('Technologies practised', bitCount(c.known))
        .set('Years of history', yearOf(end - c.foundedTick)).set('Government', spaced(c.government.kind)).set('Area', num(c.area)).set('Yearly output', Math.round(c.output)).set('Output per person', c.population > 0 ? Math.round((c.output / c.population) * 100) / 100 : null)
        .set('Soldiers', c.soldiers).set('Stability', pct(c.government.stability)).set('Leaders so far', c.leaders.length + (c.leadersForgotten ?? 0))
      break
    }
    case 'settlement': {
      const s = w.settlements.get(scope.id)
      if (!s) break
      m.set('Population', s.population).set('Largest population', s.peakPopulation).set('Settlements', s.endedTick < 0 ? 1 : 0).set('Technologies practised', bitCount(s.known)).set('Years of history', yearOf((s.endedTick < 0 ? w.tick : s.endedTick) - s.foundedTick))
        .set('Rank', s.kind).set('Food security', Math.round(s.foodSecurity * 100) / 100).set('Prosperity', pct(s.prosperity)).set('Unrest', pct(s.unrest)).set('Inequality', Math.round(s.inequality * 100) / 100)
      break
    }
    case 'region': {
      const r = w.planet.regions[scope.id]
      if (!r) break
      const own = living.filter((s) => w.planet.region[s.cell] === scope.id), mean = (xs: ArrayLike<number>): number => r.cells.reduce((n, c) => n + xs[c]!, 0) / Math.max(1, r.cells.length)
      m.set('Population', own.reduce((n, s) => n + s.population, 0)).set('Settlements', own.length).set('Cells', r.cells.length).set('Landscape', spaced(r.biome)).set('Habitat health', pct(r.habitat))
        .set('Mean temperature, C', Math.round(mean(w.planet.tempMean) / 10) / 10).set('Yearly rain, mm', Math.round(mean(w.planet.precip))).set('Forest cover', pct(mean(w.planet.forest))).set('Farmed land', pct(mean(w.planet.farmed)))
      break
    }
    case 'person': {
      const row = w.people.row(scope.id), who = row >= 0 ? row : [...w.history.pendingDead, ...records].find((r) => r.id === scope.id)
      if (who === undefined) break
      const l = lifeOf(w, who), best = Array.from({ length: N_SKILLS }, (_, i) => i).reduce((a, b) => (l.skills[b]! > l.skills[a]! ? b : a))
      // The record of someone long dead may keep only the outline of the life.
      const skilled = l.skills.length > best
      m.set(l.died < 0 ? 'Age' : 'Age at death', yearOf((l.died < 0 ? w.tick : l.died) - l.born)).set('Born in year', yearOf(l.born)).set('Children', l.children).set('Occupation', spaced(OCCUPATIONS[l.occupation] ?? 'none'))
        .set('Best skill', skilled ? `${SKILLS[best]!} (${l.skills[best]!})` : null).set('Fame', Math.round(l.fame * 10) / 10)
      break
    }
    case 'family': {
      const kin = familyOf(w, scope.id, records), gens = [...kin.values()]
      m.set('Relatives known', kin.size - 1).set('Living relatives', [...kin.keys()].filter((id) => id !== scope.id && w.people.isAlive(id)).length).set('Generations', Math.max(...gens) - Math.min(...gens) + 1)
    }
  }
  return m
}
/** The years a scope existed, from its founding or birth to its end or to now. */
function lifetime(w: World, scope: HistoryScope, records: readonly PersonRecord[]): { from: number; to: number } {
  const span = (from: number, to: number): { from: number; to: number } => ({ from, to: to < 0 ? w.tick : to })
  if (scope.kind === 'civ' || scope.kind === 'settlement') { const x = (scope.kind === 'civ' ? w.civs : w.settlements).get(scope.id); if (x) return span(x.foundedTick, x.endedTick) }
  if (scope.kind === 'person') {
    const row = w.people.row(scope.id), who = row >= 0 ? row : [...w.history.pendingDead, ...records].find((r) => r.id === scope.id)
    if (who !== undefined) { const l = lifeOf(w, who); return span(Math.max(0, l.born), l.died) }
  }
  return { from: 0, to: w.tick }
}
/** What the loaded events say about one scope between two ticks of its own life. The rate makes scopes of different length comparable. */
function record(events: readonly HistoricalEvent[], from: number, to: number): Map<string, Value> {
  const m = new Map<string, Value>()
  const centuries = Math.max(1, to - from) / 400
  m.set('Events on record', events.length).set('Major events', events.filter((e) => e.importance >= 3).length)
  if (centuries >= 0.25) m.set('Notable events per century', Math.round((events.filter((e) => e.importance >= 2).length / centuries) * 10) / 10)
  for (const [label, types] of GROUPS) m.set(label, events.filter((e) => types.includes(e.type)).length)
  return m
}

/**
 * Same measurements for two scopes: their present state, then what the given events record of each during its own
 * lifetime, or the part of it between the two ticks. The past a people shares with the one it split from is not counted as its own.
 */
export function compare(
  w: World, events: HistoricalEvent[], a: HistoryScope, b: HistoryScope, o: { records?: readonly PersonRecord[]; fromTick?: number; toTick?: number } = {},
): { label: string; a: number | string; b: number | string }[] {
  const records = o.records ?? []
  const all = ordered(events)
  const own = (scope: HistoryScope): Map<string, Value> => {
    const life = lifetime(w, scope, records), from = Math.max(life.from, o.fromTick ?? 0), to = Math.min(life.to, o.toTick ?? w.tick)
    return record(eventsFor(w, all, scope, records).filter((e) => e.tick >= from && e.tick <= to && (scope.kind !== 'civ' || e.civs.includes(scope.id))), from, to)
  }
  const out: { label: string; a: number | string; b: number | string }[] = []
  const join = (x: Map<string, Value>, y: Map<string, Value>, skipZero: boolean): void => {
    for (const [label, va] of x) {
      const vb = y.get(label)
      if (va === null || vb === null || vb === undefined || (skipZero && va === 0 && vb === 0)) continue
      out.push({ label, a: va, b: vb })
    }
  }
  join(state(w, a, records), state(w, b, records), false)
  join(own(a), own(b), true)
  return out
}

// ───────────────────────── causes

/** Causes and effects around one event, up to `depth` links away in both directions, oldest first and without repeats. */
export function causalChain(events: HistoricalEvent[], id: number, depth = 4): { causes: HistoricalEvent[]; effects: HistoricalEvent[] } {
  const byId = new Map(events.map((e) => [e.id, e]))
  const results = new Map<number, number[]>()
  for (const e of byId.values()) for (const c of e.causes) { const xs = results.get(c); if (xs) xs.push(e.id); else results.set(c, [e.id]) }
  const walk = (next: (id: number) => readonly number[]): HistoricalEvent[] => {
    const seen = new Set([id])
    let front = [id]
    for (let level = 0; level < depth && front.length > 0; level++) front = front.flatMap(next).filter((x) => !seen.has(x) && byId.has(x) && seen.add(x))
    seen.delete(id)
    return [...seen].map((x) => byId.get(x)!).sort((a, b) => a.id - b.id)
  }
  return { causes: walk((x) => byId.get(x)?.causes ?? []), effects: walk((x) => results.get(x) ?? []) }
}
