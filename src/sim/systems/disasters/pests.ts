/** Locusts and crop blight: hazards that people make possible by farming one crop over wide ground. */
import { clamp, clamp01, gaussian, smoothstep } from '../../core/dmath.ts'
import { isLand } from '../../core/geo.ts'
import { eachNeighbor } from '../../core/grid.ts'
import type { Rng } from '../../core/rng.ts'
import { BIOMES } from '../../constants.ts'
import type { Hazard, Planet, Settlement, SimContext } from '../../types.ts'
import { hasTech } from '../technology.ts'
import { reachable, type Origin, type Reach } from './climate.ts'
import { exposure, landWithin, scour, spoil, strike, townsIn } from './impact.ts'
import { degrees, percent } from './words.ts'
import { prevailingWind, rainDeficit, stepToward, wetness, type Weather } from './weather.ts'

const OPEN = new Set(['grassland', 'shrubland', 'savanna', 'desert'].map((b) => (BIOMES as readonly string[]).indexOf(b)))

/** Share of the land in reach that is under crops. */
function cropland(p: Planet, cell: number): number {
  let sum = p.farmed[cell]!, n = 1
  eachNeighbor(p.grid, cell, (c) => { if (isLand(p, c)) { sum += p.farmed[c]!; n++ } })
  return Math.max(p.farmed[cell]!, sum / n)
}
export function startPest(ctx: SimContext, kind: 'locusts' | 'blight', cell: number, severity: number, o: Origin): Hazard {
  const p = ctx.w.planet, swarm = kind === 'locusts'
  const cells = landWithin(p, cell, swarm ? 60 + 120 * severity : 40 + 90 * severity, 8, reachable(p, o.open))
  const h = strike(ctx, {
    kind, cell, cells, force: severity, severity, seasons: swarm ? 2 : 2 + Math.round(2 * severity), ...o,
    title: (where) => `${swarm ? 'Locusts' : 'Crop blight'} ${where}`,
    story: (where) => (swarm ? `Swarms of locusts settled ${where} and stripped fields and pasture.` : `Rot spread from field to field ${where} and spoiled the standing crop.`),
  })
  devour(ctx, h)
  return h
}
/** One season of feeding. Economy reads the affected cells and takes the loss off the harvest; here the wild plants and the stores go. */
export function devour(ctx: SimContext, h: Hazard): void {
  const p = ctx.w.planet
  if (h.kind === 'locusts') scour(p, h.cells, h.severity, 0.05, 0.45, 0)
  else for (const c of h.cells) p.vegetation[c]! *= 1 - 0.3 * h.severity * p.farmed[c]!
  for (const { s } of townsIn(ctx.w, h.cells)) spoil(ctx, h, s, 0.06 * h.severity * exposure(ctx.w, s, h.kind))
}
/** Swarms move on with the wind each season and thin out. */
export function moveSwarm(ctx: SimContext, h: Hazard): void {
  const p = ctx.w.planet
  let c = h.cell
  for (let i = 0; i < 3; i++) {
    const next = stepToward(p, c, prevailingWind(p, c))
    if (!isLand(p, next)) break
    c = next
  }
  h.cell = c
  h.severity *= 0.8
  h.cells = landWithin(p, c, 60 + 120 * h.severity, 8)
}

/** Share of the country under crops from which pests find enough to spread, and at which nothing slows them. Fields cover a few percent of the land around a farming village. */
const SOME = 0.01, MUCH = 0.15

export function watchPests(ctx: SimContext, wx: Weather, region: number, town: Settlement, rate: number, rng: Rng, reach: Reach): void {
  const p = ctx.w.planet, crops = cropland(p, town.cell)
  if (crops < SOME) return
  const temp = p.temp[town.cell]! / 100, moisture = p.moisture[town.cell]!, spread = smoothstep(SOME, MUCH, crops)
  // Most outbreaks stay small; now and then one runs through every field.
  const force = (kind: number): number => { const luck = rng.next(); return clamp01(0.2 + 0.3 * kind + 0.65 * luck * luck) }
  // Locusts breed when rain returns to warm open country after a dry year.
  const lack = rainDeficit(wx, region, 4), open = OPEN.has(p.biome[town.cell]!) ? 1 : 0.3
  const swarm = spread * open * smoothstep(17, 25, temp) * (0.2 + 0.8 * smoothstep(0.08, 0.3, lack)) * smoothstep(0.8, 1.15, wetness(wx, region))
  if (swarm > 0 && rng.next() < swarm * 0.03 * rate) {
    startPest(ctx, 'locusts', town.cell, force(swarm), {
      cause: `Rain came back to warm open country (${degrees(temp)}) after ${lack > 0.02 ? `a year ${percent(lack)} short of normal` : 'an ordinary year'}, with crops on ${percent(crops)} of the land`, causes: [], imposed: false, open: reach,
    })
    return
  }
  // Blight needs damp, mild weather and the same crop year after year.
  const mono = hasTech(town, 'crop_rotation') ? 0.4 : 1
  const rot = spread * mono * smoothstep(0.45, 0.8, moisture) * gaussian(temp, 17, 6)
  if (rot > 0 && rng.next() < rot * 0.05 * rate) {
    startPest(ctx, 'blight', town.cell, force(rot), {
      cause: `Damp, mild weather (${degrees(temp)}, soil moisture ${percent(moisture)}) over fields that grew ${mono === 1 ? 'the same crop year after year' : 'too few kinds of crop'} on ${percent(crops)} of the land`, causes: [], imposed: false, open: reach,
    })
  }
}
