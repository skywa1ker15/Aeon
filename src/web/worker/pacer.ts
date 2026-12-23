import { TICKS_PER_YEAR } from '../../sim/constants.ts'

/** Turns real time into simulation steps and measures the speed really reached. Time is passed in, in milliseconds. */
export interface Pacer {
  start(yearsPerSecond: number, now: number): void
  /** Whole ticks owed at `now`. A slow machine falls behind instead of piling up more than half a second of debt. */
  due(now: number): number
  ran(ticks: number, now: number): void
  /** Milliseconds until the next tick is owed. */
  delay(): number
  /** Simulated years per real second over the last seconds, 0 before the first measurement. */
  measured(now: number): number
}
export function createPacer(): Pacer {
  let perMs = 0
  let last = 0
  let debt = 0
  let marks: { at: number; ticks: number }[] = []
  return {
    start(yearsPerSecond, now) {
      perMs = (yearsPerSecond * TICKS_PER_YEAR) / 1000
      last = now
      debt = 0
      marks = [{ at: now, ticks: 0 }]
    },
    due(now) {
      debt = Math.min(debt + (now - last) * perMs, Math.max(1, perMs * 500))
      last = now
      return Math.floor(debt + 1e-9)
    },
    ran(ticks, now) {
      debt = Math.max(0, debt - ticks)
      if (ticks > 0) marks.push({ at: now, ticks })
      // Two seconds, or three ticks when they are further apart than that.
      const since = now - Math.max(2000, perMs > 0 ? 3 / perMs : 0)
      while (marks.length > 2 && marks[1]!.at < since) marks.shift()
    },
    delay: () => (perMs > 0 ? Math.max(0, (1 - debt) / perMs) : Infinity),
    measured(now) {
      const span = now - (marks[0]?.at ?? now)
      if (marks.length < 2 || span <= 0) return 0
      let ticks = 0
      for (let i = 1; i < marks.length; i++) ticks += marks[i]!.ticks
      return ((ticks / span) * 1000) / TICKS_PER_YEAR
    },
  }
}
