/** Follow-up of owner commands while the world runs: imposed weather ends on time, and what grows out of a command or a changed rule is linked to it. */
import type { EventType, HazardKind } from '../constants.ts'
import type { HistoricalEvent, SimContext, System, World } from '../types.ts'
import { moved } from './rules.ts'
import { endImposedWeather } from './weather.ts'

/** Outcomes that a command prepares the ground for, how long it can be held responsible (years), and the parameter that says who. */
const EXPECTED: Record<string, { types: readonly EventType[]; years: number; about: 'civ' | 'settlement' }> = {
  trigger_revolution: { types: ['revolution', 'rebellion', 'coup', 'assassination', 'government_change'], years: 4, about: 'civ' },
  trigger_famine: { types: ['famine', 'migration', 'settlement_abandoned'], years: 3, about: 'settlement' },
}
const LONGEST = Math.max(...Object.values(EXPECTED).map((x) => x.years)) * 4

type Happening = EventType | HazardKind
/**
 * What a rule or rate makes more likely while it stands above (`up`) or below (`down`) its original value. Only what the
 * systems really derive from it is listed. The global temperature answers for its own events in environment-climate.ts.
 */
const HARSH: readonly Happening[] = ['drought', 'flood', 'wildfire', 'storm', 'hurricane', 'eruption', 'earthquake', 'heatwave', 'coldwave', 'blight']
const RULED: Record<string, { up?: readonly Happening[]; down?: readonly Happening[] }> = {
  rainfall: { up: ['flood'], down: ['drought', 'wildfire', 'famine'] },
  temperatureOffset: { up: ['heatwave', 'drought', 'wildfire'], down: ['coldwave', 'famine'] },
  solarConstant: { up: ['heatwave', 'drought', 'wildfire'], down: ['coldwave', 'famine'] },
  axialTilt: { up: ['heatwave', 'coldwave'] },
  photosynthesis: { down: ['famine'] },
  geologicalActivity: { up: ['eruption', 'earthquake'] },
  'rates.hazards': { up: HARSH },
  'rates.disease': { up: ['disease_emerged', 'epidemic', 'pandemic'] },
  'rates.conflict': { up: ['war_declared', 'raid', 'rebellion', 'revolution', 'coup', 'assassination', 'espionage', 'civ_split'] },
  'rates.migration': { up: ['migration'] },
  'rates.culturalDrift': { up: ['culture_split', 'language_split', 'religion_founded', 'religion_schism', 'religious_movement'] },
  'rates.mutation': { up: ['disease_emerged', 'species_emerged'] },
  'rates.discovery': { up: ['discovery', 'invention', 'exploration'] },
  'rates.ecology': { up: ['species_emerged'] },
  'rates.mortality': { up: ['bottleneck'] },
  'rates.fertility': { down: ['bottleneck'] },
}
interface Sway { types: readonly Happening[]; eventId: number }
/** The changed rules that push something now, each with the command that last set it. */
function swayed(w: World): Sway[] {
  if (w.rules.overrides.length === 0) return []
  return moved(w).flatMap(({ rule, now, original }): Sway[] => {
    const types = RULED[rule]?.[now > original ? 'up' : 'down']
    const by = types && w.rules.overrides.findLast((o) => o.rule === rule)!.interventionId
    const eventId = by ? w.interventions.find((i) => i.id === by)?.eventId ?? 0 : 0
    return types && eventId > 0 ? [{ types, eventId }] : []
  })
}
/** Heat and cold share one event type; the hazard behind it tells them apart. */
const happeningOf = (w: World, e: HistoricalEvent): Happening => (e.type === 'temperature_extreme' ? w.hazards.find((h) => h.eventId === e.id)?.kind ?? e.type : e.type)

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
    const fits = e.type === 'famine' ? x.rain < 1 && e.causes.length === 0 : e.type === 'drought' || e.type === 'wildfire' ? x.rain < 1 || x.warmer > 0 : e.type === 'flood' ? x.rain > 1 : e.type === 'temperature_extreme' && x.warmer !== 0
    if (fits) return x.eventId
  }
  return 0
}

/** Does an event follow from `cause`, directly or through the events before it? */
function follows(w: World, e: HistoricalEvent, cause: number, depth = 4): boolean {
  if (e.causes.includes(cause)) return true
  if (depth === 0) return false
  return e.causes.some((id) => { const before = id > cause ? w.history.recent.findLast((x) => x.id === id) : undefined; return before !== undefined && follows(w, before, cause, depth - 1) })
}

/** Adds the command as a cause of the events it led to this season, unless they already go back to it. */
function linkConsequences(ctx: SimContext): void {
  const { w } = ctx, commands = lately(w), rules = swayed(w), { recent } = w.history
  if (commands.length === 0 && rules.length === 0 && !w.climate.imposed?.length) return
  const link = (e: HistoricalEvent, cause: number): void => {
    if (cause <= 0 || cause >= e.id || e.causes.includes(cause)) return
    e.causes.push(cause)
    ctx.consequence(cause, e.title, e.importance < 2)
  }
  // Oldest first: what an event sets off within the season is then seen to follow from it.
  let first = recent.length
  while (first > 0 && recent[first - 1]!.tick >= w.tick - 1) first--
  for (const e of recent.slice(first)) {
    if (e.type === 'intervention') continue
    const unexplained = e.causes.length === 0
    link(e, weatherMade(w, e))
    for (const c of commands) if (c.rule.types.includes(e.type) && (c.rule.about === 'civ' ? e.civs : e.settlements).includes(c.id)) link(e, c.eventId)
    if (rules.length === 0) continue
    const what = happeningOf(w, e)
    // A famine that a siege, a drought or a plague explains is theirs; the rule is behind the ones without such an event.
    for (const r of rules) if (r.types.includes(what) && (what !== 'famine' || unexplained) && !follows(w, e, r.eventId)) link(e, r.eventId)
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
