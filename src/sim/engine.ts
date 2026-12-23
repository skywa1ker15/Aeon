import { DT, TICKS_PER_YEAR } from './constants.ts'
import { hashInts, hashString, Rng } from './core/rng.ts'
import type { PeopleStore } from './core/people.ts'
import type { EntityTable } from './core/table.ts'
import { addConsequence, emitEvent, killPerson } from './history/log.ts'
import type { Civ, Settlement, SimContext, System, World } from './types.ts'
import { godSystem } from './god/system.ts'
import { behaviourSystem } from './systems/behaviour.ts'
import { chronicleSystem } from './systems/chronicle.ts'
import { civilizationSystem } from './systems/civilization.ts'
import { cultureSystem } from './systems/culture.ts'
import { diplomacySystem } from './systems/diplomacy.ts'
import { disastersSystem } from './systems/disasters.ts'
import { ecologySystem } from './systems/ecology.ts'
import { economySystem } from './systems/economy.ts'
import { environmentSystem } from './systems/environment.ts'
import { explorationSystem } from './systems/exploration.ts'
import { geneticsSystem } from './systems/genetics.ts'
import { healthSystem } from './systems/health.ts'
import { ideologySystem } from './systems/ideology.ts'
import { languageSystem } from './systems/language.ts'
import { lifecycleSystem } from './systems/lifecycle.ts'
import { politicsSystem } from './systems/politics.ts'
import { religionSystem } from './systems/religion.ts'
import { settlementsSystem } from './systems/settlements.ts'
import { technologySystem } from './systems/technology.ts'
import { warfareSystem } from './systems/warfare.ts'

/** Order matters: nature, then choices, then production, then bodies, then society. */
export const PIPELINE: readonly System[] = [
  environmentSystem, disastersSystem, ecologySystem,
  behaviourSystem, economySystem, healthSystem, lifecycleSystem,
  technologySystem, settlementsSystem, explorationSystem,
  civilizationSystem, politicsSystem, ideologySystem, cultureSystem, languageSystem, religionSystem,
  diplomacySystem, warfareSystem, geneticsSystem, chronicleSystem,
  godSystem,
]

const handlers = new Map<string, NonNullable<System['handlers']>[string]>()
const collectHandlers = (): void => {
  for (const s of PIPELINE) for (const [kind, fn] of Object.entries(s.handlers ?? {})) {
    if (handlers.has(kind)) throw new Error(`Two systems handle "${kind}"`)
    handlers.set(kind, fn)
  }
}

/**
 * The entries that have not ended, in order of creation. Long histories hold many ruins, so the answer is kept until
 * something is created or ends. What has ended never returns.
 */
function standing<T extends Settlement | Civ>(table: EntityTable<T>): () => T[] {
  let size = -1, next = -1, last: T[] = []
  return () => {
    let same = table.size === size && table.nextId === next
    for (let i = 0; same && i < last.length; i++) same = last[i]!.endedTick < 0
    if (!same) { size = table.size; next = table.nextId; last = table.filter((x) => x.endedTick < 0) }
    return last.slice()
  }
}

export function createContext(w: World): SimContext {
  const p = w.people, detour = w.meta.detour ?? 0
  /** Rows of everyone who has lived in a settlement this tick, and the ones there now, true until `changes` moves on. */
  interface Roll { all: number[]; here: number[]; changes: number }
  const rolls: (Roll | undefined)[] = []
  /** Rows the rolls cover. Children born since then are added when somebody asks next. */
  let indexed = 0
  // Births add rows; deaths and moves are entered in the ledger. None of the three ever falls, so an equal sum means an unchanged roll.
  const changes = (): number => p.count + w.ledger.deaths + w.ledger.moves
  const enter = (sid: number, row: number): void => {
    while (rolls.length <= sid) rolls.push(undefined)
    const roll = rolls[sid]
    if (roll) roll.all.push(row)
    else rolls[sid] = { all: [row], here: [], changes: -1 }
  }
  const index = (): void => {
    const { dead, settlement, count } = p, first = indexed === 0
    for (; indexed < count; indexed++) if (!dead[indexed]) enter(settlement[indexed]!, indexed)
    if (!first) return
    const now = changes()
    for (const roll of rolls) if (roll) { roll.here = roll.all.slice(); roll.changes = now }
  }
  const ctx: SimContext = {
    w, tick: w.tick, year: Math.floor(w.tick / TICKS_PER_YEAR), season: w.tick % TICKS_PER_YEAR, dt: DT,
    rng: (key) => new Rng(detour === 0 ? hashInts(w.meta.seedHash, hashString(key), w.tick) : hashInts(w.meta.seedHash, hashString(key), w.tick, detour)),
    emit: (e) => emitEvent(w, e),
    consequence: (id, text, minor) => addConsequence(w, id, text, minor),
    schedule: (tick, kind, payload = {}, priority = 100) => w.queue.push(Math.max(tick, w.tick), kind, payload, priority),
    residents(sid) {
      if (indexed < p.count) index()
      const roll = rolls[sid], now = changes()
      if (!roll) return []
      if (roll.changes !== now) {
        const { dead, settlement } = p, { all } = roll, here: number[] = []
        for (let i = 0; i < all.length; i++) { const r = all[i]!; if (dead[r] === 0 && settlement[r] === sid) here.push(r) }
        roll.here = here
        roll.changes = now
      }
      // Callers own what they get: they sort it, shuffle it, and kill or move people while walking through it.
      return roll.here.slice()
    },
    kill: (row, cause, opts) => killPerson(ctx, row, cause, opts),
    move(row, sid) {
      const from = p.settlement[row]!
      if (from === sid || p.dead[row]) return
      p.settlement[row] = sid
      w.ledger.moves++
      if (row < indexed && !rolls[sid]?.all.includes(row)) enter(sid, row)
    },
    settlements: standing(w.settlements),
    civs: standing(w.civs),
    signals: { hardship: new Map(), pushFactors: new Map() },
  }
  return ctx
}

/** Refreshes cached settlement and civ populations from the people themselves. */
export function recount(w: World): void {
  const n = headcount(w.people, w.settlements.nextId), places = w.settlements.all(), civs = w.civs.all()
  // -1 = no settlement. Such a civ keeps its last number until civilization.ts dissolves it.
  const members = new Int32Array(w.civs.nextId).fill(-1)
  for (let i = 0; i < places.length; i++) {
    const s = places[i]!
    s.population = s.endedTick < 0 ? (n[s.id] ?? 0) : 0
    if (s.population > s.peakPopulation) s.peakPopulation = s.population
    if (s.endedTick < 0 && s.civId > 0) members[s.civId] = Math.max(0, members[s.civId]!) + s.population
  }
  for (let i = 0; i < civs.length; i++) if (civs[i]!.endedTick < 0 && members[civs[i]!.id]! >= 0) civs[i]!.population = members[civs[i]!.id]!
}
/** Living people per settlement id. */
function headcount({ dead, settlement, count }: PeopleStore, ids: number): Int32Array {
  const n = new Int32Array(ids)
  for (let r = 0; r < count; r++) if (!dead[r]) n[settlement[r]!]!++
  return n
}

export interface StepTimings { [system: string]: number }

/** What long-lived records measure in fractions, though many of them start as 0 or 1. */
const OF_SETTLEMENTS = ['treasury', 'inequality', 'housing', 'sanitation', 'unrest', 'prosperity', 'foodSecurity', 'waterSecurity'] as const
const OF_CIVS = ['treasury', 'militaryStrength', 'warWeariness', 'output', 'growth', 'crisis'] as const
const OF_RELATIONS = ['opinion', 'tension', 'trust', 'trade'] as const
const OF_ARMIES = ['supplies', 'training', 'equipment', 'morale'] as const
const OF_WARS = ['score', 'guerrilla'] as const
function expectFractions(w: World): void {
  w.settlements.expectFractions(OF_SETTLEMENTS)
  w.civs.expectFractions(OF_CIVS)
  w.relations.expectFractions(OF_RELATIONS)
  w.armies.expectFractions(OF_ARMIES)
  w.wars.expectFractions(OF_WARS)
}

/** Advances the world by one season. `now` is an injected clock for profiling only. */
export function stepTick(w: World, timings?: StepTimings, now?: () => number): void {
  if (handlers.size === 0) collectHandlers()
  expectFractions(w)
  w.tick++
  const ctx = createContext(w)
  // Scheduled events first, in strict chronological order.
  for (let e = w.queue.popDue(w.tick); e; e = w.queue.popDue(w.tick)) {
    const fn = handlers.get(e.kind)
    if (!fn) throw new Error(`No handler for scheduled event "${e.kind}"`)
    fn(ctx, e.payload)
  }
  for (const s of PIPELINE) {
    if (!s.run || w.tick % (s.every ?? 1) !== (s.offset ?? 0)) continue
    const t0 = now?.() ?? 0
    s.run(ctx)
    if (timings && now) timings[s.name] = (timings[s.name] ?? 0) + now() - t0
  }
  w.people.sweep()
  recount(w)
}

export interface AdvanceOptions {
  /** Called after every tick; return false to stop early (time budget, cancellation). */
  onTick?: (w: World) => boolean | void
  timings?: StepTimings
  now?: () => number
}
/** Runs up to `ticks` seasons and returns how many completed. */
export function advance(w: World, ticks: number, o: AdvanceOptions = {}): number {
  for (let i = 0; i < ticks; i++) {
    stepTick(w, o.timings, o.now)
    if (o.onTick?.(w) === false) return i + 1
  }
  return ticks
}

export const yearOf = (tick: number): number => Math.floor(tick / TICKS_PER_YEAR)
