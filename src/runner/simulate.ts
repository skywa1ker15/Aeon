/** Moving a world forward: how far, within which limits, and whether the result may be saved. */
import type { AdvanceOptions, StepTimings } from '../sim/engine.ts'
import { TICKS_PER_YEAR } from '../sim/constants.ts'
import type { RunRecord } from '../sim/persist/layout.ts'
import type { World } from '../sim/types.ts'
import { count, CYCLE_MS, flushHistory, speed, takeSnapshot, yearOf, type OpenWorld, type Session } from './session.ts'
import { POLICIES } from './storage.ts'

/** Long advances write history and may take a snapshot every hundred years, which also bounds memory. */
const CHUNK_TICKS = 100 * TICKS_PER_YEAR
const REPORT_SECONDS = 5
/** A scheduled run at least this long after the last one always gets a full cycle: cron starts are rarely on time. */
const SCHEDULE_SLACK_MS = 2 * 3600_000

/** Ticks the real time since `clockAt` calls for. */
export function ticksDue(o: OpenWorld, now: Date, scheduled: boolean): number {
  const elapsed = now.getTime() - Date.parse(o.manifest.clockAt)
  const cycle = o.w.config.yearsPerCycle * TICKS_PER_YEAR
  const due = Math.max(0, Math.floor((elapsed / CYCLE_MS) * cycle + 1e-6))
  return scheduled && elapsed > SCHEDULE_SLACK_MS ? Math.max(due, Math.round(cycle)) : due
}

function snapshotDue(o: OpenWorld): boolean {
  const known = o.manifest.snapshots.filter((x) => !x.past)
  const last = known.filter((x) => x.kind === 'auto').at(-1) ?? known.at(-1)
  return o.w.tick - (last?.tick ?? -Infinity) >= o.w.config.yearsPerCycle * TICKS_PER_YEAR * POLICIES[o.manifest.storage.level].every
}
export const autoSnapshot = (s: Session, o: OpenWorld): void => { if (snapshotDue(o)) takeSnapshot(s, o, 'auto', `Year ${count(yearOf(o.w.tick))}`) }

/** Call it before the world changes; the returned function adds what happened since to the run record. */
export function tallier(w: World, run: RunRecord): (now?: World) => void {
  const { births, deaths } = w.ledger, events = w.history.nextEventId
  return (now = w) => {
    run.toTick = now.tick
    run.births += now.ledger.births - births
    run.deaths += now.ledger.deaths - deaths
    run.events += now.history.nextEventId - events
  }
}

// ───────────────────────── getting past a season the simulation cannot compute
/** How often chance may take another course within one stretch before the run gives up. */
const DETOURS = 4

/** A sound moment to go back to, with everything the engine has not handed over to the saved history yet. */
interface Mark { bytes: Uint8Array; watched: OpenWorld['watched'] }
const mark = (s: Session, o: OpenWorld): Mark => ({
  bytes: s.engine.encode(o.w), watched: o.watched.map((x) => ({ event: { ...x.event, consequences: [...x.event.consequences] }, written: x.written })),
})
function goBack(s: Session, o: OpenWorld, m: Mark): void {
  o.w = s.engine.decode(m.bytes)
  o.packed = null
  // The engine expects the lists of events to share their entries, and a file cannot say so.
  const { history: h } = o.w, recent = new Map(h.recent.map((e) => [e.id, e]))
  h.pending = h.pending.map((e) => recent.get(e.id) ?? e)
  o.watched = m.watched.map((x) => ({ event: recent.get(x.event.id) ?? x.event, written: x.written }))
}

/**
 * Advances one stretch, and gets past seasons that cannot be computed. The same state always gives the same years, so
 * trying again would fail at the same place for ever. When a system throws or the result does not add up, the world
 * goes back to the last sound moment and approaches the failing season by halves. From the season before it, chance
 * takes another course; if that does not help, from the start of the stretch. `World.meta.detour` keeps the new course,
 * so the saved world still replays exactly. Returns the error when there is no way through; the world then stands at
 * the last sound moment before it.
 */
function advanceSoundly(s: Session, o: OpenWorld, ticks: number, options: AdvanceOptions, timeUp: () => boolean): Error | null {
  const goal = o.w.tick + ticks, start = mark(s, o), detour = o.w.meta.detour ?? 0
  let safe = start, closest = start, wall = Infinity, tried = 0
  let why: Error | null = null
  while (o.w.tick < goal && !timeUp()) {
    const at = o.w.tick
    if (at + 1 === wall) {
      if (tried === 0) closest = safe
      if (tried === DETOURS) {
        goBack(s, o, closest)
        return why
      }
      if (tried % 2 === 1) goBack(s, o, start)
      const text = `The simulation failed in year ${count(yearOf(wall))} (${why!.message}). Chance takes another course from year ${count(yearOf(o.w.tick))}`
      s.log(`::warning::${text}`)
      s.problems.push(text)
      o.w.meta.detour = detour + ++tried
      safe = mark(s, o)
      wall = Infinity
      continue
    }
    const to = wall === Infinity ? goal : at + ((wall - at) >> 1)
    try {
      s.engine.advance(o.w, to - at, options)
      const fault = faultOf(o.w, s.engine.validate(o.w))
      if (fault) throw fault
    } catch (e) {
      why = e as Error
      wall = Math.max(at + 1, Math.min(to, o.w.tick))
      goBack(s, o, safe)
      continue
    }
    if (o.w.tick < goal) safe = mark(s, o)
  }
  return null
}

/** Runs up to `ticks` seasons or `seconds` of computing, adds to the run record and returns the ticks completed. */
export function advanceWorld(s: Session, o: OpenWorld, ticks: number, seconds: number, run: RunRecord): number {
  const from = o.w.tick
  const tally = tallier(o.w, run)
  const timings: StepTimings = {}
  const start = performance.now()
  const elapsed = (): number => (performance.now() - start) / 1000
  let reported = 0
  const report = (): void => {
    const done = o.w.tick - from
    reported = elapsed()
    s.log(`Year ${count(yearOf(o.w.tick))}: ${count(o.w.people.count)} people, ${Math.floor((done / ticks) * 100)} percent done, ${speed(done, reported)}`)
  }
  let done = 0
  while (done < ticks && elapsed() < seconds) {
    if (done > 0) autoSnapshot(s, o)
    o.packed = null
    const stuck = advanceSoundly(s, o, Math.min(CHUNK_TICKS, ticks - done), {
      timings, now: () => performance.now(),
      onTick: () => {
        if (elapsed() - reported >= REPORT_SECONDS) report()
        return elapsed() < seconds
      },
    }, () => elapsed() >= seconds)
    done = o.w.tick - from
    if (stuck && done === 0) throw stuck
    flushHistory(s, o)
    if (!stuck) continue
    s.stuck = true
    s.problems.push(`No way past year ${count(yearOf(o.w.tick))} was found; the world waits there`)
    break
  }
  report()
  tally(o.w)
  run.simSeconds = round(run.simSeconds + elapsed())
  const total = (run.timings ??= {})
  for (const [system, ms] of Object.entries(timings)) total[system] = round((total[system] ?? 0) + ms / 1000)
  return done
}
const round = (seconds: number): number => Math.round(seconds * 1000) / 1000

/** Findings that mean the state is broken at its root: people out of thin air, reused ids, impossible numbers, dangling homes. */
const CRITICAL = /\bNaN\b|\bInfinity\b|\bundefined\b|\bledger\b|share the id|never issued|its own entry|Planet layer|not on the planet|In [^,]+, event \d+ (?:follows|is dated)|lives in settlement \d+, which does not exist|recorded as dead .* but is alive/
export const isCritical = (problem: string): boolean => CRITICAL.test(problem)

function faultOf(w: World, problems: readonly string[]): Error | null {
  const critical = problems.filter(isCritical)
  if (critical.length === 0) return null
  return new Error(`The world failed its consistency check at year ${count(yearOf(w.tick))} and was not saved: ${critical.slice(0, 5).join(' ')}${critical.length > 5 ? ` (${critical.length - 5} more)` : ''}`)
}
/** Throws when the world must not be saved; otherwise adds what was found to the run's problems. */
export function checkWorld(s: Session, o: OpenWorld): void {
  const problems = s.engine.validate(o.w)
  const fault = faultOf(o.w, problems)
  if (fault) throw fault
  s.problems.push(...problems)
}
