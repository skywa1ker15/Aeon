import { DT, TICKS_PER_YEAR } from './constants.ts'
import { hashInts, hashString, Rng } from './core/rng.ts'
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

export function createContext(w: World): SimContext {
  let rowsBySettlement: Map<number, number[]> | null = null
  /** Rows the index covers. Children born since then are added when somebody asks next. */
  let indexed = 0
  const p = w.people
  const index = (): Map<number, number[]> => {
    const m = (rowsBySettlement ??= new Map<number, number[]>())
    for (; indexed < p.count; indexed++) {
      if (p.dead[indexed]) continue
      const sid = p.settlement[indexed]!
      const list = m.get(sid)
      if (list) list.push(indexed)
      else m.set(sid, [indexed])
    }
    return m
  }
  const ctx: SimContext = {
    w, tick: w.tick, year: Math.floor(w.tick / TICKS_PER_YEAR), season: w.tick % TICKS_PER_YEAR, dt: DT,
    rng: (key) => new Rng(hashInts(w.meta.seedHash, hashString(key), w.tick)),
    emit: (e) => emitEvent(w, e),
    consequence: (id, text) => addConsequence(w, id, text),
    schedule: (tick, kind, payload = {}, priority = 100) => w.queue.push(Math.max(tick, w.tick), kind, payload, priority),
    residents(sid) {
      const list = index().get(sid)
      if (!list) return []
      return list.filter((r) => p.dead[r] === 0 && p.settlement[r] === sid)
    },
    kill: (row, cause, opts) => killPerson(ctx, row, cause, opts),
    move(row, sid) {
      const from = p.settlement[row]!
      if (from === sid || p.dead[row]) return
      p.settlement[row] = sid
      w.ledger.moves++
      if (row >= indexed) return
      const list = rowsBySettlement?.get(sid)
      if (list) { if (!list.includes(row)) list.push(row) } else rowsBySettlement?.set(sid, [row])
    },
    settlements: () => w.settlements.filter((s: Settlement) => s.endedTick < 0),
    civs: () => w.civs.filter((c: Civ) => c.endedTick < 0),
    signals: { hardship: new Map(), pushFactors: new Map() },
  }
  return ctx
}

/** Refreshes cached settlement populations from the people themselves. */
export function recount(w: World): void {
  const n = new Map<number, number>()
  const p = w.people
  for (let r = 0; r < p.count; r++) if (!p.dead[r]) n.set(p.settlement[r]!, (n.get(p.settlement[r]!) ?? 0) + 1)
  for (const s of w.settlements) {
    s.population = s.endedTick < 0 ? (n.get(s.id) ?? 0) : 0
    if (s.population > s.peakPopulation) s.peakPopulation = s.population
  }
}

export interface StepTimings { [system: string]: number }

/** Advances the world by one season. `now` is an injected clock for profiling only. */
export function stepTick(w: World, timings?: StepTimings, now?: () => number): void {
  if (handlers.size === 0) collectHandlers()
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
