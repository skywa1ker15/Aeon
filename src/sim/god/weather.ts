/**
 * Regional weather set by the owner for a number of years. It is written straight into the climate normals
 * (yearly rain and mean temperature), which every season's weather is drawn from, and taken out again when it ends.
 */
import { TICKS_PER_YEAR } from '../constants.ts'
import { clamp } from '../core/dmath.ts'
import type { ImposedWeather, SimContext, World } from '../types.ts'
import { plural } from './power.ts'

/** Highest value of the precip layer. */
const MAX_RAIN = 65535, MAX_TEMP = 32767

function lift(w: World, x: ImposedWeather): void {
  const p = w.planet
  x.cells.forEach((c, i) => {
    p.precip[c] = clamp(p.precip[c]! - x.rainAdded[i]!, 0, MAX_RAIN)
    p.tempMean[c] = clamp(p.tempMean[c]! - x.tempAdded[i]!, -MAX_TEMP, MAX_TEMP)
  })
}
function lay(w: World, x: ImposedWeather): void {
  const p = w.planet
  x.cells.forEach((c, i) => {
    const rain = p.precip[c]!, temp = p.tempMean[c]!
    p.precip[c] = clamp(Math.round(rain * x.rain), 0, MAX_RAIN)
    p.tempMean[c] = clamp(Math.round(temp + x.warmer * 100), -MAX_TEMP, MAX_TEMP)
    x.rainAdded[i] = p.precip[c]! - rain
    x.tempAdded[i] = p.tempMean[c]! - temp
  })
}

/** Starts a regime over some cells. `rain` multiplies normal rainfall, `warmer` adds degrees C. */
export function imposeWeather(w: World, o: Omit<ImposedWeather, 'sinceTick' | 'rainAdded' | 'tempAdded'>): void {
  const x: ImposedWeather = { ...o, sinceTick: w.tick, rainAdded: new Int32Array(o.cells.length), tempAdded: new Int16Array(o.cells.length) }
  lay(w, x)
  ;(w.climate.imposed ??= []).push(x)
}

/** Runs `fn` with the natural normals in place, for work that recomputes them, then puts the regimes back. */
export function withoutImposedWeather<T>(w: World, fn: () => T): T {
  const active = w.climate.imposed ?? []
  for (const x of [...active].reverse()) lift(w, x)
  try { return fn() } finally { for (const x of active) lay(w, x) }
}

/** Ends the regimes whose time is up and records it. */
export function endImposedWeather(ctx: SimContext): void {
  const { w } = ctx
  const active = w.climate.imposed
  if (!active || active.length === 0 || !active.some((x) => x.untilTick <= w.tick)) return
  // Newest first, so that overlapping regimes come off in the reverse order of their arrival.
  for (const x of [...active].reverse()) lift(w, x)
  const over = active.filter((x) => x.untilTick <= w.tick)
  w.climate.imposed = active.filter((x) => x.untilTick > w.tick)
  for (const x of w.climate.imposed) lay(w, x)
  for (const x of over) ctx.emit({
    type: 'climate_shift', importance: 2, title: `The old weather returned ${x.place}`, cell: x.cells[0]!, causes: [x.eventId], cause: 'The time set by the owner of the world for the changed weather was over',
    description: `Rain and temperature ${x.place} went back to what the land and the seas give it, ${plural(Math.round((x.untilTick - x.sinceTick) / TICKS_PER_YEAR), 'year')} after they were changed.`,
  })
}
