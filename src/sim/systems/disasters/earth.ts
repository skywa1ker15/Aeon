/** Hazards from below: earthquake, tsunami and volcanic eruption. */
import { clamp, clamp01, exp, pow, smoothstep } from '../../core/dmath.ts'
import { cellSizeKm, distanceKm, isLand } from '../../core/geo.ts'
import { cellsWithin, eachNeighbor } from '../../core/grid.ts'
import type { Rng } from '../../core/rng.ts'
import type { Hazard, Planet, SimContext, World } from '../../types.ts'
import { lowness, type Origin } from './climate.ts'
import { burden, landWithin, ringsFor, scour, strike, townsIn } from './impact.ts'
import { locate, nearestSettlement, percent } from './words.ts'
import { prevailingWind, stepToward } from './weather.ts'

type Volcano = Planet['volcanoes'][number]

// ───────── earthquakes
/** Severity 0..1 covers magnitudes 5 to 9. */
export const magnitude = (severity: number): number => 5 + 4 * severity

export function startEarthquake(ctx: SimContext, cell: number, severity: number, o: Origin, aftershock = false): Hazard {
  const { w } = ctx, p = w.planet
  const m = magnitude(severity), said = m.toFixed(1), km = cellSizeKm(p)
  const reach = pow(10, 0.42 * m - 1)
  const cells = cellsWithin(p.grid, cell, Math.min(16, Math.floor(reach / km)))
  const force = cells.map((c) => severity * (1 - (0.8 * distanceKm(p, c, cell)) / (reach + km)))
  // A strong break under the sea lifts the water above it.
  const wave = !isLand(p, cell) && m >= 7 ? wavePath(p, cell, severity) : null
  const h = strike(ctx, {
    kind: 'earthquake', cell, cells, force, severity, seasons: 3, ...o,
    title: (where) => `${aftershock ? 'Aftershock' : 'Earthquake'} of magnitude ${said} ${where}`,
    story: (where) => `The ground broke ${where} with magnitude ${said} and shook everything within about ${Math.max(5, Math.round(reach / 5) * 5)} km.`,
    huge: wave && townsIn(w, wave.cells).length > 0 ? 2 : 0, data: { magnitude: Math.round(m * 10) / 10 },
  })
  scour(p, cells, force, 0.03, 0.03, 0.01)
  if (wave) {
    startTsunami(ctx, cell, severity, {
      cause: `A magnitude ${said} earthquake under the sea pushed up the water above it`, causes: h.eventId > 0 ? [h.eventId] : o.causes, imposed: o.imposed,
    }, wave)
  }
  if (!aftershock && m >= 6.6 && h.tally!.people > 0) ctx.schedule(ctx.tick + 1, 'disaster:aftershock', { cell, severity: severity - 0.25, eventId: h.eventId })
  return h
}
export function aftershock(ctx: SimContext, payload: Record<string, unknown>): void {
  const cell = payload['cell'] as number, first = payload['eventId'] as number, severity = payload['severity'] as number
  const h = startEarthquake(ctx, cell, severity, { cause: 'The rock around the first break was still settling', causes: first > 0 ? [first] : [], imposed: false }, true)
  if (first > 0 && h.eventId !== first) ctx.consequence(first, `An aftershock of magnitude ${magnitude(severity).toFixed(1)} followed the next season`)
}
export function watchEarthquake(ctx: SimContext, cells: readonly number[], rate: number, rng: Rng): void {
  const p = ctx.w.planet
  let cell = cells[Math.floor(rng.next() * cells.length)]!
  const other = cells[Math.floor(rng.next() * cells.length)]!
  if (p.stress[other]! > p.stress[cell]!) cell = other
  const strain = p.stress[cell]! / 255
  if (strain < 0.15 || rng.next() >= strain * strain * Math.min(2.5, cells.length / 130) * 0.05 * ctx.w.rules.geologicalActivity * rate) return
  // Gutenberg-Richter: each step up in magnitude is ten times rarer, up to what this fault can hold.
  let m = 5.4
  while (m < 9 && rng.next() < 0.794) m += 0.1
  m = Math.min(m, 6.6 + 2.6 * strain)
  startEarthquake(ctx, cell, clamp((m - 5) / 4, 0.05, 1), {
    cause: `The fault below gave way under tectonic stress at ${percent(strain)} of the most this planet's crust can bear`, causes: [], imposed: false,
  })
}

// ───────── tsunami
interface Wave { cells: number[]; force: number[] }
/** Low coast that a wave from this cell reaches over open water, weaker with distance and height. */
function wavePath(p: Planet, from: number, severity: number): Wave {
  const rings = Math.max(1, ringsFor(p, 150 + 600 * severity, 28))
  const sea = (c: number): boolean => p.water[c] === 1 || p.water[c] === 2
  const cells: number[] = [], force: number[] = []
  const seen = new Set([from])
  let front = [from]
  for (let ring = 0; ring <= rings && front.length > 0; ring++) {
    const next: number[] = []
    for (const c of front) {
      eachNeighbor(p.grid, c, (n) => {
        if (seen.has(n)) return
        seen.add(n)
        if (sea(n)) { next.push(n); return }
        const f = severity * (1 - (0.75 * ring) / (rings + 1)) * lowness(p, n)
        if (f > 0.05 && isLand(p, n)) { cells.push(n); force.push(f) }
      })
    }
    front = next
  }
  return { cells, force }
}
export function startTsunami(ctx: SimContext, at: number, severity: number, o: Origin, wave?: Wave): Hazard {
  const p = ctx.w.planet
  const source = isLand(p, at) ? cellsWithin(p.grid, at, 12).find((c) => p.water[c] === 1 || p.water[c] === 2) ?? at : at
  const { cells, force } = wave ?? wavePath(p, source, severity)
  if (cells.length === 0) { cells.push(at); force.push(severity * 0.3) }
  const height = Math.round(2 + 22 * severity * severity)
  const h = strike(ctx, {
    kind: 'tsunami', cell: at, cells, force, severity, seasons: 3, ...o,
    title: (where) => `Tsunami ${where}`,
    story: (where) => `Waves up to ${height} metres high ran inland over the low coast ${where}.`,
    data: { waveMetres: height },
  })
  scour(p, cells, force, 0.3, 0.5, 0.08)
  return h
}

// ───────── volcanoes
const volcanoName = (v: Volcano): string => v.name || 'the volcano'

/** 0 just after an eruption, rising to 1 as the chamber fills; lively volcanoes refill within centuries. */
export const recharge = (v: Volcano, tick: number): number => 1 - exp((-Math.max(0, tick - v.lastEruptionTick) / 4) * (v.vigor / 320))
/** Whether the volcano behind an eruption record is only stirring so far. */
export const isUnrest = (w: World, h: Hazard): boolean => {
  const v = w.planet.volcanoes.find((x) => x.cell === h.cell)
  return h.kind === 'eruption' && v !== undefined && v.lastEruptionTick < h.startTick
}

export function watchVolcanoes(ctx: SimContext, rng: Rng, hazards: number): void {
  const { w } = ctx, rate = (hazards * w.rules.geologicalActivity * ctx.dt) / 260
  if (rate <= 0) return
  for (const v of w.planet.volcanoes) {
    const full = recharge(v, ctx.tick)
    if (rng.next() >= v.vigor * v.vigor * full * rate) continue
    if (w.hazards.find((h) => h.kind === 'eruption' && h.cell === v.cell)) continue
    const severity = clamp(v.vigor * (0.25 + 0.5 * full) * rng.range(0.6, 1.4), 0.08, 1)
    const years = Math.floor((ctx.tick - v.lastEruptionTick) / 4)
    const cause = `Magma had been collecting for ${years} years since the last eruption and reached the surface`
    const near = nearestSettlement(w, v.cell)
    if (!near || near.km > 160) { startEruption(ctx, v.cell, severity, { cause, causes: [], imposed: false }); continue }
    // People close by see the mountain wake up a season or more before it breaks.
    const cells = landWithin(w.planet, v.cell, 160, 8)
    const id = ctx.emit({
      type: 'eruption', importance: 1, title: `Tremors and smoke at ${v.name || `the volcano ${locate(w, v.cell, undefined)}`}`,
      description: `The ground trembled and gas rose from ${volcanoName(v)}, ${Math.round(near.km)} km from ${near.s.name}. Its last eruption was ${years} years earlier.`,
      cause: `Magma was rising after ${years} quiet years`, cell: v.cell, settlements: [near.s.id], civs: [near.s.civId], data: { quietYears: years },
    })
    const h = w.hazards.create((hid) => ({
      id: hid, kind: 'eruption', cell: v.cell, cells, startTick: ctx.tick, endTick: ctx.tick + 6, severity: 0.1, eventId: id, name: `Unrest at ${volcanoName(v)}`,
      tally: { imposed: false, deaths: 0, homes: 0, food: 0, people: 0 },
    }))
    for (const t of townsIn(w, cells)) burden(ctx, h, t.s, 0.6)
    ctx.schedule(ctx.tick + rng.int(1, 3), 'disaster:eruption', { cell: v.cell, severity, cause, hazardId: h.id, eventId: id })
  }
}
/** Scheduled end of a period of unrest. */
export function eruptAfterUnrest(ctx: SimContext, payload: Record<string, unknown>): void {
  const unrest = ctx.w.hazards.get(payload['hazardId'] as number), warning = payload['eventId'] as number
  if (!unrest) return
  const pending = isUnrest(ctx.w, unrest)
  ctx.w.hazards.remove(unrest.id)
  // It may have been set off early from outside.
  if (!pending) return
  startEruption(ctx, payload['cell'] as number, payload['severity'] as number, { cause: payload['cause'] as string, causes: warning > 0 ? [warning] : [], imposed: false }, 0.6)
}

/** How far from the vent ash falls thick enough to matter, km. */
export const ashReach = (severity: number): number => 50 + 300 * severity * severity
export function startEruption(ctx: SimContext, at: number, severity: number, o: Origin, caught = 1): Hazard {
  const { w } = ctx, p = w.planet
  let v = p.volcanoes.find((x) => x.cell === at) ?? p.volcanoes.find((x) => distanceKm(p, x.cell, at) < 1.6 * cellSizeKm(p))
  if (!v) p.volcanoes.push(v = { cell: at, name: '', vigor: Math.max(0.3, severity), lastEruptionTick: ctx.tick })
  const from = v.cell, km = cellSizeKm(p)
  // Ash drifts with the wind, so its centre lies downwind of the vent.
  const reach = ashReach(severity)
  let middle = from
  for (let i = 0; i < Math.round((reach * 0.35) / km); i++) middle = stepToward(p, middle, prevailingWind(p, middle))
  const cells = cellsWithin(p.grid, middle, Math.max(1, ringsFor(p, reach, 14)))
  if (!cells.includes(from)) cells.push(from)
  const lavaKm = (12 + 30 * severity)
  const force = cells.map((c) => {
    const d = distanceKm(p, c, from)
    const fall = Math.max(0, 1 - distanceKm(p, c, middle) / (reach + km))
    return c === from || d <= lavaKm ? severity : 0.55 * severity * fall * fall
  })
  const dimming = 6 * severity * severity * severity
  const name = volcanoName(v)
  const h = strike(ctx, {
    kind: 'eruption', cell: from, cells, force, severity, seasons: 2 + Math.round(6 * severity), caught, ...o,
    title: (where) => (v.name ? `Eruption of ${v.name}` : `Volcanic eruption ${where}`),
    story: (where) => `${name[0]!.toUpperCase()}${name.slice(1)} ${where} threw out lava and ash. Ash fell up to ${Math.round(reach)} km away.`,
    huge: severity >= 0.95 ? 4 : severity >= 0.8 ? 3 : severity >= 0.65 ? 2 : 0, data: { ashKm: Math.round(reach), dimming: Math.round(dimming * 10) / 10 },
  })
  v.lastEruptionTick = ctx.tick
  w.climate.aerosol += dimming
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i]!
    if (!isLand(p, c)) continue
    if (force[i] === severity) { p.forest[c] = 0; p.vegetation[c] = 0; p.soil[c]! *= 0.15; p.farmed[c] = 0 }
    else { p.forest[c]! *= 1 - 0.4 * force[i]!; p.vegetation[c]! *= 1 - 0.8 * force[i]! }
  }
  ctx.schedule(ctx.tick + 10, 'disaster:ash', { cells: cells.filter((c) => isLand(p, c)), gain: 0.05 + 0.12 * severity, eventId: h.eventId })
  if (h.eventId > 0 && dimming >= 1) ctx.consequence(h.eventId, `Ash in the high air dimmed sunlight by ${dimming.toFixed(1)} watts per square metre`)
  return h
}
/** Two and a half years on, weathered ash has turned into good soil. */
export function enrichAsh(ctx: SimContext, payload: Record<string, unknown>): void {
  const p = ctx.w.planet, gain = payload['gain'] as number, id = payload['eventId'] as number
  for (const c of payload['cells'] as number[]) if (p.water[c] === 0) p.soil[c] = clamp01(p.soil[c]! + gain)
  if (id > 0) ctx.consequence(id, `Weathered ash made the soil more fertile from year ${ctx.year}`)
}
/** Ash keeps falling and smothers plants while the eruption goes on. */
export function ashfall(ctx: SimContext, h: Hazard): void {
  const p = ctx.w.planet, thin = smoothstep(0.1, 1, h.severity) * 0.2
  for (const c of h.cells) p.vegetation[c]! *= 1 - thin
}
