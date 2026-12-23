/**
 * Natural hazards. Each region is judged against its own weather record, faults and fuel; when conditions are
 * dangerous enough a hazard may start. `disasters/impact.strike` then applies real losses and records the event.
 * Settled regions are looked at every season, empty ones in rotation with the rate scaled up to match.
 */
import type { HazardKind } from '../constants.ts'
import { clamp, rateToChance } from '../core/dmath.ts'
import type { Rng } from '../core/rng.ts'
import type { Hazard, Settlement, SimContext, System } from '../types.ts'
import {
  droughtSeverity, parch, startDrought, startExtreme, startFlood, startHurricane, startStorm, startWildfire, swelter,
  watchDrought, watchFlood, watchHurricane, watchStorm, watchTemperature, watchWildfire, type Origin,
} from './disasters/climate.ts'
import { aftershock, ashfall, enrichAsh, eruptAfterUnrest, isUnrest, startEarthquake, startEruption, startTsunami, watchEarthquake, watchVolcanoes } from './disasters/earth.ts'
import { burden, cull, KINDS, townsIn, wear } from './disasters/impact.ts'
import { devour, moveSwarm, startPest, watchPests } from './disasters/pests.ts'
import { observe, rainDeficit, WARM_UP, type Weather } from './disasters/weather.ts'
import { people, plural, when } from './disasters/words.ts'

/** Shares no factor with the four seasons, so an empty region is seen in each of them over the years. */
const ROTATION = 11

const START: Readonly<Record<HazardKind, (ctx: SimContext, cell: number, severity: number, o: Origin) => Hazard>> = {
  drought: (ctx, cell, severity, o) => startDrought(ctx, cell, severity, o),
  flood: startFlood,
  wildfire: startWildfire,
  storm: startStorm,
  hurricane: startHurricane,
  eruption: (ctx, cell, severity, o) => startEruption(ctx, cell, severity, o),
  earthquake: (ctx, cell, severity, o) => startEarthquake(ctx, cell, severity, o),
  heatwave: (ctx, cell, severity, o) => startExtreme(ctx, 'heatwave', cell, severity, o),
  coldwave: (ctx, cell, severity, o) => startExtreme(ctx, 'coldwave', cell, severity, o),
  tsunami: (ctx, cell, severity, o) => startTsunami(ctx, cell, severity, o),
  locusts: (ctx, cell, severity, o) => startPest(ctx, 'locusts', cell, severity, o),
  blight: (ctx, cell, severity, o) => startPest(ctx, 'blight', cell, severity, o),
}

/** Starts a hazard now, with real effects on cells, settlements and wildlife. Returns the event id. Weather and fire aimed at the sea fall on the nearest shore. */
export function triggerHazard(ctx: SimContext, kind: HazardKind, cell: number, severity: number, cause: string, causes: number[] = []): number {
  if (!(cell >= 0 && cell < ctx.w.planet.grid.count)) throw new Error(`Hazard aimed at cell ${cell}, which does not exist`)
  return START[kind](ctx, cell, clamp(severity, 0.05, 1), { cause, causes, imposed: true }).eventId
}

/** Applies one more season of an active hazard, or ends it when its time or its cause is over. */
function carry(ctx: SimContext, h: Hazard, wx: Weather): void {
  const { w, tick } = ctx
  if (h.startTick === tick) {
    // Started earlier this season by a command or a scheduled event: only the weather it imposes has to be renewed.
    if (h.kind === 'drought') parch(ctx, h)
    else swelter(ctx, h)
    return
  }
  if (h.kind === 'drought' && !h.tally!.imposed) {
    // A natural drought lasts as long as the rain stays away.
    const region = w.planet.region[h.cell]!, run = wx.record.dry[region]!
    if (run === 0 && tick - h.startTick >= 2 && rainDeficit(wx, region, 2) < 0.15) return finish(ctx, h)
    h.severity = 0.5 * h.severity + 0.5 * droughtSeverity(rainDeficit(wx, region, 4), run)
    h.endTick = tick + 2
  } else if (tick >= h.endTick) return finish(ctx, h)
  switch (h.kind) {
    case 'drought':
      parch(ctx, h)
      cull(w, h.cells, KINDS.drought.wildlife * h.severity)
      return wear(ctx, h, h.severity)
    case 'heatwave': case 'coldwave':
      swelter(ctx, h)
      return wear(ctx, h, h.severity * 0.7)
    case 'locusts': case 'blight':
      if (h.kind === 'locusts') moveSwarm(ctx, h)
      devour(ctx, h)
      return wear(ctx, h, h.severity)
    case 'eruption':
      if (!isUnrest(w, h)) { ashfall(ctx, h); return wear(ctx, h, h.severity * 0.5) }
      for (const t of townsIn(w, h.cells)) burden(ctx, h, t.s, 0.6)
      return
    default: {
      // Aftermath: nothing new breaks, but the damage still explains why life is hard.
      const left = (h.endTick - tick) / (h.endTick - h.startTick)
      for (const t of townsIn(w, h.cells)) burden(ctx, h, t.s, h.severity * left)
    }
  }
}

function finish(ctx: SimContext, h: Hazard): void {
  const { deaths, food } = h.tally!
  const seasons = plural(ctx.tick - h.startTick, 'season'), date = when(ctx.w, h.cell)
  const toll = [deaths > 0 ? `${people(deaths)} had died of it` : '', food >= 1 ? `stores for ${plural(Math.round(food), 'person-season')} were gone` : ''].filter(Boolean).join(' and ')
  const line = h.kind === 'drought' ? `Rain returned in the ${date} after ${seasons} of drought`
    : h.kind === 'eruption' && !isUnrest(ctx.w, h) ? `The ashfall stopped in the ${date} after ${seasons}`
    : h.kind === 'locusts' ? `The swarms were gone by the ${date}`
    : h.kind === 'blight' ? `The blight had burned out by the ${date}` : ''
  if (line && h.eventId > 0) ctx.consequence(h.eventId, toll ? `${line}; ${toll}` : line)
  ctx.w.hazards.remove(h.id)
}

/** The largest settlement of each settled region first, the others after it. */
function townsByRegion(ctx: SimContext): Map<number, Settlement[]> {
  const out = new Map<number, Settlement[]>()
  for (const s of ctx.settlements()) {
    if (s.population === 0) continue
    const r = ctx.w.planet.region[s.cell]!, list = out.get(r)
    if (!list) out.set(r, [s])
    else if (s.population > list[0]!.population) list.unshift(s)
    else list.push(s)
  }
  return out
}

function watchTowns(ctx: SimContext, wx: Weather, region: number, towns: readonly Settlement[], busy: ReadonlySet<string>, rate: number, rng: Rng): void {
  const main = towns[0]!
  if (!busy.has(`drought ${region}`)) watchDrought(ctx, wx, region, main.cell, rate, rng)
  watchFlood(ctx, wx, region, towns.map((s) => s.cell), rate, rng)
  watchTemperature(ctx, wx, region, main.cell, rate, rng)
  watchStorm(ctx, wx, region, main.cell, rate, rng)
  if (!busy.has(`locusts ${region}`) && !busy.has(`blight ${region}`)) watchPests(ctx, wx, region, main, rate, rng)
}

function run(ctx: SimContext): void {
  const { w, tick } = ctx, p = w.planet
  const wx = observe(w)
  const busy = new Set<string>()
  // Rising severity, so the worst hazard is the last to claim a settlement's hardship.
  for (const h of [...w.hazards.all()].sort((a, b) => a.severity - b.severity || a.id - b.id)) {
    carry(ctx, h, wx)
    if (!w.hazards.has(h.id)) continue
    busy.add(`${h.kind} ${p.region[h.cell]!}`)
    if (KINDS[h.kind].wide) for (const t of townsIn(w, h.cells)) busy.add(`${h.kind} ${p.region[t.s.cell]!}`)
  }
  const hazards = w.config.rates.hazards
  if (hazards <= 0) return
  const rng = ctx.rng('disasters')
  const settled = townsByRegion(ctx)
  const known = wx.record.seasons >= WARM_UP
  watchVolcanoes(ctx, rng, hazards)
  for (const [r, towns] of settled) {
    const { cells } = p.regions[r]!, rate = hazards * ctx.dt
    let settlers = 0
    for (const s of towns) settlers += s.population
    watchEarthquake(ctx, cells, rate, rng)
    watchWildfire(ctx, cells, settlers, rate, rng)
    if (known) watchTowns(ctx, wx, r, towns, busy, rate, rng)
  }
  // One look at an empty region stands for the seasons it is passed over.
  const rate = hazards * ctx.dt * ROTATION
  for (let r = tick % ROTATION; r < p.regions.length; r += ROTATION) {
    const { cells, marine } = p.regions[r]!
    if (cells.length === 0 || settled.has(r)) continue
    watchEarthquake(ctx, cells, rate, rng)
    if (marine) watchHurricane(ctx, cells, rate, rng)
    else watchWildfire(ctx, cells, 0, rate, rng)
  }
}

export const disastersSystem: System = {
  name: 'disasters',
  run,
  handlers: { 'disaster:eruption': eruptAfterUnrest, 'disaster:aftershock': aftershock, 'disaster:ash': enrichAsh },
}
