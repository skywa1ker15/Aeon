/** Hazards of water, heat and wind: drought, flood, heatwave, coldwave, storm, hurricane, wildfire. */
import { clamp, clamp01, smoothstep } from '../../core/dmath.ts'
import { altitude, cellAreaKm2, cellSizeKm, isCoastal, isLand } from '../../core/geo.ts'
import { cellsWithin, eachNeighbor } from '../../core/grid.ts'
import type { Rng } from '../../core/rng.ts'
import type { Hazard, Planet, SimContext } from '../../types.ts'
import { soilAt } from '../../worldgen/hydrology.ts'
import { riverFlow } from '../environment-weather.ts'
import { landWithin, scour, strike } from './impact.ts'
import { degrees, percent, plural } from './words.ts'
import { along, flammability, localSeason, prevailingWind, rainDeficit, recordRain, stepToward, warmth, wetness, type Weather } from './weather.ts'

/** What starts a hazard: a natural condition, or a hand from outside. */
export interface Origin {
  cause: string
  causes: readonly number[]
  imposed: boolean
  /** Regions it may reach; all of them when absent. */
  open?: Reach
}
export type Reach = (region: number) => boolean
/** The same limit as a test on cells. Each region is judged once. */
export function reachable(p: Planet, open?: Reach): ((cell: number) => boolean) | undefined {
  if (!open) return undefined
  const known = new Map<number, boolean>()
  return (c) => {
    const r = p.region[c]!
    let yes = known.get(r)
    if (yes === undefined) known.set(r, yes = open(r))
    return yes
  }
}

/** Area of some cells in square kilometres, rounded to hundreds. */
const area = (p: Planet, cells: number): number => Math.round((cells * cellAreaKm2(p)) / 100) * 100
const nearestLand = (p: Planet, cell: number): number => (isLand(p, cell) ? cell : cellsWithin(p.grid, cell, 14).find((c) => isLand(p, c)) ?? cell)

// ───────── drought
export const droughtSeverity = (deficit: number, seasons: number): number => clamp01(0.2 + 1.15 * (deficit - 0.18) + 0.05 * (seasons - 2))

export function startDrought(ctx: SimContext, at: number, severity: number, o: Origin): Hazard {
  const p = ctx.w.planet, cell = nearestLand(p, at)
  const cells = landWithin(p, cell, 180 + 260 * severity, 16, reachable(p, o.open))
  const h = strike(ctx, {
    kind: 'drought', cell, cells, force: severity, severity, seasons: o.imposed ? 4 + Math.round(6 * severity) : 2, ...o,
    title: (where) => `Drought ${where}`,
    story: (where) => `The rains failed ${where} and about ${area(p, cells.length)} square kilometres dried out.`,
  })
  parch(ctx, h)
  return h
}
/** Share of the ground that wind and running water can carry off: fields, and land with less than half a cover of plants. */
const exposed = (p: Planet, c: number): number => clamp01(p.farmed[c]! + 1 - 2 * p.vegetation[c]!)
/** Seasonal toll of a drought on the land. An imposed one also holds back rain and soil water, since the weather itself is not dry. */
export function parch(ctx: SimContext, h: Hazard): void {
  const p = ctx.w.planet, sev = h.severity
  for (const c of h.cells) {
    if (h.tally!.imposed) {
      p.rain[c] = Math.min(p.rain[c]!, Math.round((p.precip[c]! / 4) * (1 - 0.8 * sev)))
      p.moisture[c] = Math.min(p.moisture[c]!, 0.45 * (1 - 0.8 * sev))
    }
    p.soil[c]! *= 1 - 0.003 * sev * exposed(p, c)
    p.vegetation[c]! *= 1 - 0.07 * sev
  }
  // Rivers are fed by the rain on record, so what is held back has to be missing there too.
  if (h.tally!.imposed) recordRain(ctx.w, new Set(h.cells.map((c) => p.region[c]!)))
}
export function watchDrought(ctx: SimContext, wx: Weather, region: number, town: number, rate: number, rng: Rng, open: Reach): void {
  const run = wx.record.dry[region]!
  if (run < 2) return
  const span = Math.min(4, run), lack = rainDeficit(wx, region, span)
  const moisture = ctx.w.planet.moisture[town]!
  // Three things together: how much rain is missing, for how long, and how little water the soil still holds.
  const chance = smoothstep(0.36, 0.66, lack) * (run >= 3 ? 1 : 0.4) * clamp01(1.3 - 1.8 * moisture) * 1.6
  if (chance <= 0 || rng.next() >= chance * rate) return
  startDrought(ctx, town, droughtSeverity(lack, run), {
    cause: `Rain was ${percent(lack)} below the 30-year normal for ${plural(span, 'season')} running, and soil moisture had fallen to ${percent(moisture)}`, causes: [], imposed: false,
    open: (r) => r === region || (rainDeficit(wx, r, span) > 0.25 && open(r)),
  })
}

// ───────── flood
/** How far fresh silt lifts the soil of a valley above its natural state, which already holds the silt of ordinary floods. */
const SILT = 0.1
/** The river reach around a cell with the low ground beside it. */
function floodplain(p: Planet, cell: number, severity: number, open: (cell: number) => boolean = () => true): { cells: number[]; force: number[] } {
  const main = strongestRiver(p, cell), start = open(main) ? main : cell
  const reach = [start]
  const wider = Math.ceil((60 + 140 * severity) / cellSizeKm(p))
  for (let c = p.downstream[start]!, n = 0; c >= 0 && n < wider && isLand(p, c) && open(c) && !reach.includes(c); c = p.downstream[c]!, n++) reach.push(c)
  for (let c = start, n = 0; n < Math.ceil(wider / 2); n++) {
    let up = -1
    eachNeighbor(p.grid, c, (x) => { if (p.downstream[x] === c && open(x) && !reach.includes(x) && (up < 0 || p.river[x]! > p.river[up]!)) up = x })
    if (up < 0) break
    reach.push(up)
    c = up
  }
  const cells = [...reach], force = reach.map(() => severity)
  for (const c of reach) {
    eachNeighbor(p.grid, c, (n) => {
      if (!isLand(p, n) || !open(n) || cells.includes(n) || p.elevation[n]! > p.elevation[c]! + 10 + 40 * severity) return
      cells.push(n)
      force.push(severity * 0.6)
    })
  }
  if (!cells.includes(cell)) { cells.push(cell); force.push(severity * 0.6) }
  return { cells, force }
}
function strongestRiver(p: Planet, cell: number): number {
  let best = cell
  eachNeighbor(p.grid, cell, (n) => { if (isLand(p, n) && p.river[n]! > p.river[best]! * 1.5) best = n })
  return best
}
export function startFlood(ctx: SimContext, at: number, severity: number, o: Origin): Hazard {
  const p = ctx.w.planet, cell = nearestLand(p, at)
  const { cells, force } = floodplain(p, cell, severity, reachable(p, o.open))
  const river = p.river[strongestRiver(p, cell)]! > 1
  const h = strike(ctx, {
    kind: 'flood', cell, cells, force, severity, seasons: 2, ...o,
    title: (where) => `Flood ${where}`,
    story: (where) => (river ? `The river rose over its banks ${where} and covered the low ground beside it.` : `Water collected faster than the ground could take it ${where}.`),
  })
  scour(p, cells, force, 0.05, 0.2, 0)
  // Rivers leave silt behind, up to little more than the valley holds by nature; bare runoff only carries soil away.
  cells.forEach((c, i) => {
    if (!isLand(p, c)) return
    const soil = p.soil[c]!, f = force[i]!
    p.soil[c] = river ? Math.max(soil, Math.min(soil + 0.05 * f, soilAt(p, c) + SILT, 1)) : Math.max(0, soil - 0.03 * f * exposed(p, c))
  })
  if (river && h.eventId > 0 && severity > 0.4) ctx.consequence(h.eventId, 'The river left fresh silt on the flooded fields')
  return h
}
export function watchFlood(ctx: SimContext, wx: Weather, region: number, banks: () => readonly number[], rate: number, rng: Rng, open: Reach): void {
  const { w } = ctx, p = w.planet
  const wet = wetness(wx, region), thaw = wx.melt[region]!
  const water = clamp01(smoothstep(1.15, 1.8, wet) + 0.7 * smoothstep(0.1, 0.6, thaw) * smoothstep(0.7, 1.4, wet))
  if (water <= 0) return
  let cell = -1, risk = 0
  for (const c of banks()) {
    const r = smoothstep(0.5, 15, riverFlow(w, strongestRiver(p, c))) * (0.4 + 0.6 * p.moisture[c]!)
    if (r > risk) { risk = r; cell = c }
  }
  if (cell < 0 || rng.next() >= water * risk * 0.24 * rate) return
  const size = Math.round(riverFlow(w, strongestRiver(p, cell)))
  const rain = wet > 1.05 ? `Rain ran ${percent(wet - 1)} above normal for the season` : ''
  const snow = thaw > 0.1 ? `${percent(thaw)} of the snow cover upstream melted at once` : ''
  startFlood(ctx, cell, clamp(0.15 + 0.5 * water + 0.3 * risk * rng.next(), 0.1, 1), {
    cause: `${[rain, snow].filter(Boolean).join(' while ') || 'The ground was already full of water'}, swelling a river of discharge ${size}`, causes: [], imposed: false, open,
  })
}

// ───────── heat and cold
export function startExtreme(ctx: SimContext, kind: 'heatwave' | 'coldwave', at: number, severity: number, o: Origin): Hazard {
  const p = ctx.w.planet, cell = nearestLand(p, at), hot = kind === 'heatwave'
  const cells = landWithin(p, cell, 140 + 220 * severity, 14, reachable(p, o.open))
  const h = strike(ctx, {
    kind, cell, cells, force: severity, severity, seasons: o.imposed ? 2 : 1, ...o,
    title: (where) => `${hot ? 'Heatwave' : 'Severe cold'} ${where}`,
    story: (where) => (hot ? `Extreme heat lasted for weeks ${where}.` : `The cold ${where} went far below what people there were used to.`),
  })
  swelter(ctx, h)
  scour(p, cells, severity, 0.01, hot ? 0.08 : 0.12, 0)
  return h
}
/** An imposed wave shifts the season's temperature. Natural ones are already in it. */
export function swelter(ctx: SimContext, h: Hazard): void {
  if (!h.tally!.imposed || (h.kind !== 'heatwave' && h.kind !== 'coldwave')) return
  const p = ctx.w.planet, shift = Math.round(400 + 700 * h.severity)
  for (const c of h.cells) {
    p.temp[c] = h.kind === 'heatwave'
      ? Math.max(p.temp[c]!, Math.min(p.temp[c]! + shift, p.tempMean[c]! + Math.abs(p.tempSwing[c]!) + shift))
      : Math.min(p.temp[c]!, Math.max(p.temp[c]! - shift, p.tempMean[c]! - Math.abs(p.tempSwing[c]!) - shift))
  }
}
export function watchTemperature(ctx: SimContext, wx: Weather, region: number, town: number, rate: number, rng: Rng, open: Reach): void {
  const { degrees: off, swings } = warmth(wx, region)
  if (Math.abs(swings) < 1.5 || Math.abs(off) < 1.1) return
  const p = ctx.w.planet, now = p.temp[town]! / 100
  // A mild winter is no heatwave: the season itself has to be hard to bear.
  const danger = off > 0 ? smoothstep(23, 36, now) : smoothstep(4, -22, now)
  const odd = smoothstep(1.5, 2.8, Math.abs(swings))
  if (danger * odd <= 0 || rng.next() >= danger * odd * 2.2 * rate) return
  startExtreme(ctx, off > 0 ? 'heatwave' : 'coldwave', town, clamp(0.2 + 0.45 * odd + 0.35 * danger, 0, 1), {
    cause: `The season averaged ${degrees(now)}, which is ${degrees(Math.abs(off))} ${off > 0 ? 'warmer' : 'colder'} than the 30-year normal`, causes: [], imposed: false, open,
  })
}

// ───────── storms
export function startStorm(ctx: SimContext, cell: number, severity: number, o: Origin): Hazard {
  const p = ctx.w.planet
  const cells = cellsWithin(p.grid, cell, Math.min(8, Math.round((50 + 130 * severity) / cellSizeKm(p))), reachable(p, o.open))
  const snow = p.temp[cell]! < 0
  const h = strike(ctx, {
    kind: 'storm', cell, cells, force: severity, severity, seasons: 1, ...o,
    title: (where) => `${snow ? 'Blizzard' : 'Storm'} ${where}`,
    story: (where) => (snow ? `Driving snow and high wind lasted for days ${where}.` : `Gales and heavy rain broke trees and roofs ${where}.`),
  })
  scour(p, cells, severity, 0.05, 0.04, 0)
  return h
}
export function watchStorm(ctx: SimContext, wx: Weather, region: number, town: number, rate: number, rng: Rng, open: Reach): void {
  const p = ctx.w.planet, wet = wetness(wx, region)
  const rough = [0.45, 0.2, 0.9, 1][localSeason(p, town, ctx.season)]!
  const belt = smoothstep(0.3, 0.8, Math.abs(p.grid.lat[town]!))
  const drive = rough * (0.25 + 0.75 * belt) * smoothstep(0.95, 1.7, wet) * (isCoastal(p, town) ? 1 : 0.4)
  if (drive <= 0 || rng.next() >= drive * 0.05 * rate) return
  const luck = rng.next()
  startStorm(ctx, town, clamp(0.15 + 0.4 * drive + 0.45 * luck * luck, 0, 1), {
    cause: `Rain ${percent(Math.max(0, wet - 1))} above normal came in on ${belt > 0.5 ? 'strong westerly winds' : 'unsettled winds'} during the ${['spring', 'summer', 'autumn', 'winter'][localSeason(p, town, ctx.season)]}`, causes: [], imposed: false, open,
  })
}

/** Follows a hurricane from its birthplace: west and poleward, then curving east. Warm sea feeds it, land and cool water drain it. */
export function hurricaneTrack(p: Planet, from: number, start: number, rng: Rng): { cells: number[]; force: number[]; peak: number; landfall: number } {
  const km = cellSizeKm(p), felt = new Map<number, number>()
  const add = (c: number, f: number): void => { if ((felt.get(c) ?? 0) < f) felt.set(c, f) }
  let c = from, power = start, peak = start, landfall = -1
  // Upper winds shear most storms apart before they reach what the sea could feed.
  const drift = rng.range(-0.25, 0.25), calm = rng.range(0.4, 1)
  for (let step = 0; step * km < 3200 && power > 0.15; step++) {
    const land = isLand(p, c)
    if (land && landfall < 0) landfall = c
    add(c, power)
    eachNeighbor(p.grid, c, (n) => { if (isLand(p, n)) add(n, power * 0.55) })
    const lat = p.grid.lat[c]!, pole = lat >= 0 ? 1 : -1, a = Math.abs(lat)
    const next = stepToward(p, c, a < 0.42 ? [-1, pole * (0.35 + drift + rng.range(-0.3, 0.3))] : [0.7, pole * (0.75 + rng.range(-0.3, 0.3))])
    const potential = calm * clamp01((p.temp[c]! / 100 - 24) / 8)
    power += (km / 22) * (land ? -0.075 : clamp(0.1 * (potential - power), -0.05, 0.02))
    peak = Math.max(peak, power)
    if (next === c) break
    c = next
  }
  return { cells: [...felt.keys()], force: [...felt.values()], peak, landfall }
}
export function startHurricane(ctx: SimContext, cell: number, severity: number, o: Origin): Hazard {
  const p = ctx.w.planet
  const t = hurricaneTrack(p, cell, severity, ctx.rng(`hurricane ${cell}`))
  const wind = Math.round(90 + 190 * t.peak)
  const h = strike(ctx, {
    kind: 'hurricane', cell: t.landfall >= 0 ? t.landfall : cell, cells: t.cells, force: t.force, severity: o.imposed ? Math.max(severity, t.peak) : t.peak, seasons: 1, ...o,
    title: (where) => `Hurricane ${where}`,
    story: (where) => `A hurricane with winds near ${wind} km/h ${t.landfall >= 0 ? 'came ashore' : 'brushed the coast'} ${where}.`,
    data: { windKmh: wind, trackCells: t.cells.length },
  })
  scour(p, t.cells, t.force, 0.22, 0.2, 0.02)
  return h
}
export function watchHurricane(ctx: SimContext, cells: readonly number[], rate: number, rng: Rng): void {
  const p = ctx.w.planet, cell = cells[Math.floor(rng.next() * cells.length)]!
  const warm = p.temp[cell]! / 100, lat = Math.abs(p.grid.lat[cell]!)
  if (warm < 26 || lat < 0.07 || lat > 0.55) return
  const season = [0.1, 0.7, 1, 0.1][localSeason(p, cell, ctx.season)]!
  const basin = Math.min(2, (cells.length * cellAreaKm2(p)) / 60000)
  if (rng.next() >= smoothstep(26, 30, warm) * season * basin * 0.2 * rate) return
  startHurricane(ctx, cell, clamp(0.25 + 0.3 * smoothstep(26, 30, warm), 0, 1), {
    cause: `The sea had warmed to ${degrees(warm)}, enough to feed a rotating storm`, causes: [], imposed: false,
  })
}

// ───────── wildfire
export function startWildfire(ctx: SimContext, at: number, severity: number, o: Origin): Hazard {
  const p = ctx.w.planet, first = nearestLand(p, at), rng = ctx.rng(`wildfire ${first}`)
  const wind = prevailingWind(p, first), limit = Math.max(1, Math.round((3000 + 42000 * severity) / cellAreaKm2(p)))
  const cells = [first], force = [severity]
  const seen = new Set(cells)
  for (let i = 0; i < cells.length && cells.length < limit; i++) {
    const c = cells[i]!
    eachNeighbor(p.grid, c, (n) => {
      if (cells.length >= limit || seen.has(n)) return
      const burns = o.imposed ? Math.max(flammability(p, n), 0.45 * severity * Math.min(1, p.vegetation[n]! + p.forest[n]!)) : flammability(p, n)
      // Fire runs with the wind, and wide rivers stop most of it.
      if (!isLand(p, n) || rng.next() >= burns * 2 * (1 + 0.6 * along(p, c, n, wind)) * (p.river[n]! > 20 ? 0.35 : 1)) return
      seen.add(n)
      cells.push(n)
      force.push(clamp01(severity * (0.7 + 0.6 * burns)))
    })
  }
  const km2 = area(p, cells.length)
  const h = strike(ctx, {
    kind: 'wildfire', cell: first, cells, force, severity, seasons: 1, ...o,
    title: (where) => `Wildfire ${where}`,
    story: (where) => `Fire spread through dry woods and grass ${where} and burned about ${km2} square kilometres.`,
    data: { burnedKm2: km2 },
  })
  scour(p, cells, force, 0.85, 0.75, 0.03)
  return h
}
export function watchWildfire(ctx: SimContext, cells: readonly number[], settlers: number, rate: number, rng: Rng): void {
  const p = ctx.w.planet
  let cell = -1, burns = 0
  for (let k = 0; k < 3; k++) {
    const c = cells[Math.floor(rng.next() * cells.length)]!, f = flammability(p, c)
    if (f > burns) { burns = f; cell = c }
  }
  if (burns < 0.03) return
  const lightning = 0.12 * smoothstep(12, 30, p.temp[cell]! / 100), hearths = 0.1 * Math.min(1, settlers / 150)
  if (rng.next() >= smoothstep(0.03, 0.3, burns) * (lightning + hearths) * rate) return
  const human = rng.next() * (lightning + hearths) < hearths
  startWildfire(ctx, cell, clamp(0.25 + 1.8 * burns, 0, 1), {
    cause: `${human ? 'A cooking or clearing fire escaped' : 'Lightning struck'} in ${percent(p.forest[cell]!)} forest cover with soil moisture at ${percent(p.moisture[cell]!)} and ${degrees(p.temp[cell]! / 100)} heat`, causes: [], imposed: false,
  })
}

/** Ground low enough for the sea to reach, 0..1. */
export const lowness = (p: Planet, cell: number): number => clamp01(1 - altitude(p, cell) / 160)
