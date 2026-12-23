/** Moving a world forward: how far, within which limits, and whether the result may be saved. */
import type { StepTimings } from '../sim/engine.ts'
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
  const last = o.manifest.snapshots.filter((x) => x.kind === 'auto').at(-1) ?? o.manifest.snapshots.at(-1)
  return o.w.tick - (last?.tick ?? -Infinity) >= o.w.config.yearsPerCycle * TICKS_PER_YEAR * POLICIES[o.manifest.storage.level].every
}
export const autoSnapshot = (s: Session, o: OpenWorld): void => { if (snapshotDue(o)) takeSnapshot(s, o, 'auto', `Year ${count(yearOf(o.w.tick))}`) }

/** Call it before the world changes; the returned function adds what happened since to the run record. */
export function tallier(w: World, run: RunRecord): () => void {
  const { births, deaths } = w.ledger, events = w.history.nextEventId
  return () => {
    run.toTick = w.tick
    run.births += w.ledger.births - births
    run.deaths += w.ledger.deaths - deaths
    run.events += w.history.nextEventId - events
  }
}

/** Runs up to `ticks` seasons or `seconds` of computing, adds to the run record and returns the ticks completed. */
export function advanceWorld(s: Session, o: OpenWorld, ticks: number, seconds: number, run: RunRecord): number {
  const { w } = o
  const from = w.tick
  const tally = tallier(w, run)
  const timings: StepTimings = {}
  const start = performance.now()
  const elapsed = (): number => (performance.now() - start) / 1000
  let reported = 0
  const report = (): void => {
    const done = w.tick - from
    reported = elapsed()
    s.log(`Year ${count(yearOf(w.tick))}: ${count(w.people.count)} people, ${Math.floor((done / ticks) * 100)} percent done, ${speed(done, reported)}`)
  }
  let done = 0
  while (done < ticks && elapsed() < seconds) {
    if (done > 0) autoSnapshot(s, o)
    o.packed = null
    done += s.engine.advance(w, Math.min(CHUNK_TICKS, ticks - done), {
      timings, now: () => performance.now(),
      onTick: () => {
        if (elapsed() - reported >= REPORT_SECONDS) report()
        return elapsed() < seconds
      },
    })
    flushHistory(s, o)
  }
  report()
  tally()
  run.simSeconds = round(run.simSeconds + elapsed())
  const total = (run.timings ??= {})
  for (const [system, ms] of Object.entries(timings)) total[system] = round((total[system] ?? 0) + ms / 1000)
  return done
}
const round = (seconds: number): number => Math.round(seconds * 1000) / 1000

/** Findings that mean the state is broken at its root: people out of thin air, reused ids, impossible numbers, dangling homes. */
const CRITICAL = /\bNaN\b|\bInfinity\b|\bundefined\b|\bledger\b|share the id|never issued|its own entry|Planet layer|not on the planet|In [^,]+, event \d+ (?:follows|is dated)|lives in settlement \d+, which does not exist|recorded as dead .* but is alive/
export const isCritical = (problem: string): boolean => CRITICAL.test(problem)

/** Throws when the world must not be saved; otherwise adds what was found to the run's problems. */
export function checkWorld(s: Session, o: OpenWorld): void {
  const problems = s.engine.validate(o.w)
  const critical = problems.filter(isCritical)
  if (critical.length > 0) throw new Error(`The world failed its consistency check at year ${count(yearOf(o.w.tick))} and was not saved: ${critical.slice(0, 5).join(' ')}${critical.length > 5 ? ` (${critical.length - 5} more)` : ''}`)
  s.problems.push(...problems)
}
