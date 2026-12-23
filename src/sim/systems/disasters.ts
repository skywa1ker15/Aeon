/**
 * Natural hazards. Each region is judged against its own weather record, faults and fuel; when conditions are
 * dangerous enough a hazard may start. `disasters/impact.strike` then applies real losses and records the event.
 * Settled regions are looked at every season, empty ones in rotation with the rate scaled up to match. Weather that breaks out
 * in empty country stays there, because every settled region is judged by its own weather each season.
 */
import { HAZARD_KINDS, type HazardKind } from '../constants.ts'
import { clamp, rateToChance } from '../core/dmath.ts'
import { isLand } from '../core/geo.ts'
import type { Rng } from '../core/rng.ts'
import type { Hazard, Settlement, SimContext, System, World } from '../types.ts'
import {
  droughtSeverity, parch, startDrought, startExtreme, startFlood, startHurricane, startStorm, startWildfire, swelter,
  watchDrought, watchFlood, watchHurricane, watchStorm, watchTemperature, watchWildfire, type Origin, type Reach,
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

/** Kinds that cover whole country. A region gets one of a kind at a time, wherever it broke out, or the same weather would strike and be told twice. */
const BROAD: readonly HazardKind[] = ['drought', 'flood', 'storm', 'heatwave', 'coldwave', 'locusts', 'blight']
/** Which kinds each region is under: one bit per kind. */
type Busy = Uint16Array
const bits = (...kinds: readonly HazardKind[]): number => kinds.reduce((m, k) => m | (1 << HAZARD_KINDS.indexOf(k)), 0)
const BIT = Object.fromEntries(HAZARD_KINDS.map((k) => [k, bits(k)])) as Record<HazardKind, number>
const TEMPERATURE = bits('heatwave', 'coldwave'), PESTS = bits('locusts', 'blight')

/** Marks the regions a hazard holds: the settled ones where it reaches people, and the empty ones it covers. */
function claim(w: World, busy: Busy, settled: ReadonlyMap<number, unknown>, h: Hazard): void {
  if (!BROAD.includes(h.kind)) return
  const { region } = w.planet, bit = BIT[h.kind]
  busy[region[h.cell]!]! |= bit
  for (const t of townsIn(w, h.cells)) busy[region[t.s.cell]!]! |= bit
  // Regions have dozens of cells, so every eighth one finds them.
  for (let i = 0; i < h.cells.length; i += 8) { const r = region[h.cells[i]!]!; if (!settled.has(r)) busy[r]! |= bit }
}

/** The regions among `open` that no hazard of these kinds holds yet. */
const free = (busy: Busy, kinds: number, open: Reach): Reach => (r) => !(busy[r]! & kinds) && open(r)

/** What the season's weather may set off in a region. `at` is the cell it is judged by, `banks` gives the cells a flood could start from. */
function watchWeather(ctx: SimContext, wx: Weather, region: number, at: number, banks: () => readonly number[], busy: Busy, rate: number, rng: Rng, open: Reach): void {
  const held = busy[region]!
  if (!(held & BIT.drought)) watchDrought(ctx, wx, region, at, rate, rng, free(busy, BIT.drought, open))
  if (!(held & BIT.flood)) watchFlood(ctx, wx, region, banks, rate, rng, free(busy, BIT.flood, open))
  if (!(held & TEMPERATURE)) watchTemperature(ctx, wx, region, at, rate, rng, free(busy, TEMPERATURE, open))
  if (!(held & BIT.storm)) watchStorm(ctx, wx, region, at, rate, rng, free(busy, BIT.storm, open))
}

function run(ctx: SimContext): void {
  const { w, tick } = ctx, p = w.planet
  const wx = observe(w)
  const settled = townsByRegion(ctx)
  const busy: Busy = new Uint16Array(p.regions.length)
  // Rising severity, so the worst hazard is the last to claim a settlement's hardship.
  for (const h of [...w.hazards.all()].sort((a, b) => a.severity - b.severity || a.id - b.id)) {
    carry(ctx, h, wx)
    // The water of an earlier flood is gone; only its damage lasts.
    if (w.hazards.has(h.id) && (h.kind !== 'flood' || h.startTick === tick)) claim(w, busy, settled, h)
  }
  const hazards = w.config.rates.hazards
  if (hazards <= 0) return
  const rng = ctx.rng('disasters')
  let next = w.hazards.nextId
  const claimNew = (): void => { for (; next < w.hazards.nextId; next++) { const h = w.hazards.get(next); if (h) claim(w, busy, settled, h) } }
  const known = wx.record.seasons >= WARM_UP
  watchVolcanoes(ctx, rng, hazards)
  for (const [r, towns] of settled) {
    const { cells } = p.regions[r]!, rate = hazards * ctx.dt
    let settlers = 0
    for (const s of towns) settlers += s.population
    watchEarthquake(ctx, cells, rate, rng)
    watchWildfire(ctx, cells, settlers, rate, rng)
    if (known) {
      watchWeather(ctx, wx, r, towns[0]!.cell, () => towns.map((s) => s.cell), busy, rate, rng, () => true)
      if (!(busy[r]! & PESTS)) watchPests(ctx, wx, r, towns[0]!, rate, rng, free(busy, PESTS, () => true))
    }
    claimNew()
  }
  // One look at an empty region stands for the seasons it is passed over.
  const rate = hazards * ctx.dt * ROTATION
  const empty: Reach = (r) => !settled.has(r)
  for (let r = tick % ROTATION; r < p.regions.length; r += ROTATION) {
    const { cells, marine } = p.regions[r]!
    if (cells.length === 0 || settled.has(r)) continue
    watchEarthquake(ctx, cells, rate, rng)
    if (marine) watchHurricane(ctx, cells, rate, rng)
    else {
      watchWildfire(ctx, cells, 0, rate, rng)
      // Judged at the middle of the region and at its largest river.
      const middle = cells[cells.length >> 1]!
      if (known && isLand(p, middle)) watchWeather(ctx, wx, r, middle, () => [cells.reduce((a, c) => (p.river[c]! > p.river[a]! ? c : a))], busy, rate, rng, empty)
    }
    claimNew()
  }
}

export const disastersSystem: System = {
  name: 'disasters',
  run,
  handlers: { 'disaster:eruption': eruptAfterUnrest, 'disaster:aftershock': aftershock, 'disaster:ash': enrichAsh },
}
