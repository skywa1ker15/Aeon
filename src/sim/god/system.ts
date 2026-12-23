/** Follow-up of owner commands while the world runs: imposed weather ends on time, and what grows out of a command is linked to it. */
import type { EventType } from '../constants.ts'
import type { HistoricalEvent, SimContext, System, World } from '../types.ts'
import { endImposedWeather } from './weather.ts'

/** Outcomes that a command prepares the ground for, how long it can be held responsible (years), and the parameter that says who. */
const EXPECTED: Record<string, { types: readonly EventType[]; years: number; about: 'civ' | 'settlement' }> = {
  trigger_revolution: { types: ['revolution', 'rebellion', 'coup', 'assassination', 'government_change'], years: 4, about: 'civ' },
  trigger_famine: { types: ['famine', 'migration', 'settlement_abandoned'], years: 3, about: 'settlement' },
}
const LONGEST = Math.max(...Object.values(EXPECTED).map((x) => x.years)) * 4

/** The commands recent enough to still have consequences. */
function lately(w: World): { rule: (typeof EXPECTED)[string]; id: number; eventId: number; sinceTick: number }[] {
  const out = []
  for (let i = w.interventions.length - 1; i >= 0; i--) {
    const x = w.interventions[i]!, rule = EXPECTED[x.command.kind]
    if (w.tick - x.tick > LONGEST) break
    if (x.ok && rule && w.tick - x.tick <= rule.years * 4) out.push({ rule, id: x.command.params[rule.about] as number, eventId: x.eventId, sinceTick: x.tick })
  }
  return out
}

/** Did the imposed weather bring this about? */
function weatherMade(w: World, e: HistoricalEvent): number {
  for (const x of w.climate.imposed ?? []) {
    if (x.eventId >= e.id || !x.cells.includes(e.cell)) continue
    const fits = e.type === 'drought' || e.type === 'wildfire' ? x.rain < 1 || x.warmer > 0 : e.type === 'flood' ? x.rain > 1 : e.type === 'temperature_extreme' && x.warmer !== 0
    if (fits) return x.eventId
  }
  return 0
}

/** Adds the command as a cause of the events it led to this season, unless they already go back to it. */
function linkConsequences(ctx: SimContext): void {
  const { w } = ctx, commands = lately(w), { recent } = w.history
  if (commands.length === 0 && !w.climate.imposed?.length) return
  const link = (e: HistoricalEvent, cause: number): void => {
    if (cause <= 0 || cause >= e.id || e.causes.includes(cause)) return
    e.causes.push(cause)
    ctx.consequence(cause, e.title)
  }
  for (let i = recent.length - 1; i >= 0 && recent[i]!.tick >= w.tick - 1; i--) {
    const e = recent[i]!
    if (e.type === 'intervention') continue
    link(e, weatherMade(w, e))
    for (const c of commands) if (c.rule.types.includes(e.type) && (c.rule.about === 'civ' ? e.civs : e.settlements).includes(c.id)) link(e, c.eventId)
  }
}

/** Belongs at the end of the pipeline, after everything that can go wrong this season has been recorded. */
export const godSystem: System = {
  name: 'god',
  run(ctx) {
    linkConsequences(ctx)
    endImposedWeather(ctx)
  },
}
