/** The slow migration of biomes when the climate leaves its normals. */
import { BIOMES, WATER_NONE, type Biome } from '../constants.ts'
import type { Planet, SimContext, World } from '../types.ts'
import { biomeAt } from '../worldgen/hydrology.ts'
import { climateDrivers, ruleChange } from './environment-climate.ts'
import { amplificationAt, climateGrid } from './environment-grid.ts'
import { globalWarming, humidity, ruleForcing } from './environment-weather.ts'

/** Every land cell is looked at once in this many ticks (64 years): biomes move over generations, not seasons. */
const REVIEW_TICKS = 256

/** Classifies cells under the present climate instead of the normals. */
function presentClimate(w: World): (cell: number, warmer?: number, wetter?: number) => number {
  const p = w.planet, f = ruleForcing(w.rules), warming = globalWarming(w), rain = f.rain * humidity(warming)
  const { precip, tempSwing } = climateGrid(p.grid)
  // The same planet with changed rain and seasons; the two borrowed layers are filled in for the cell being asked about.
  const view: Planet = { ...p, precip, tempSwing }
  return (c, warmer = 0, wetter = 1) => {
    const y = p.grid.pos[c * 3 + 1]!
    precip[c] = p.precip[c]! * rain * wetter
    tempSwing[c] = p.tempSwing[c]! * f.swing
    return biomeAt(view, c, warming * amplificationAt(y) + f.tilt * (y * y - 1 / 3) + warmer)
  }
}
/** The biome a cell's present climate supports in the long run. */
export const potentialBiome = (w: World, cell: number): Biome => BIOMES[presentClimate(w)(cell)]!

/** Reviews one slice of the land. Standing vegetation resists, so a cell changes only when the climate is clearly past the border. */
export function migrateBiomes(ctx: SimContext): void {
  const { w } = ctx, p = w.planet, touched = new Set<number>(), supports = presentClimate(w)
  for (let c = ctx.tick % REVIEW_TICKS; c < p.water.length; c += REVIEW_TICKS) {
    if (p.water[c] !== WATER_NONE) continue
    const now = p.biome[c]!, next = supports(c)
    if (next === now || supports(c, 0.5) === now || supports(c, -0.5) === now || supports(c, 0, 1.08) === now || supports(c, 0, 0.92) === now) continue
    p.biome[c] = next
    touched.add(p.region[c]!)
  }
  for (const r of touched) reviewRegion(ctx, r)
}

const NAMES: Record<Biome, string> = {
  ocean: 'open sea', shallow_sea: 'shallow sea', lake: 'lake', ice: 'ice', tundra: 'tundra', boreal_forest: 'northern conifer forest', temperate_forest: 'broadleaf forest',
  temperate_rainforest: 'rainforest', grassland: 'grassland', shrubland: 'dry shrubland', savanna: 'savanna', tropical_forest: 'tropical forest', desert: 'desert', wetland: 'wetland', alpine: 'alpine meadow',
}

/** Renames a region once another biome covers most of it, and tells the people who live there. */
function reviewRegion(ctx: SimContext, index: number): void {
  const { w } = ctx, p = w.planet, region = p.regions[index]
  if (!region || region.marine) return
  const count = new Uint16Array(BIOMES.length)
  let land = 0
  for (const c of region.cells) if (p.water[c] === WATER_NONE) { count[p.biome[c]!]!++; land++ }
  let top = 0
  for (let b = 1; b < count.length; b++) if (count[b]! > count[top]!) top = b
  const next = BIOMES[top]!, old = region.biome
  if (next === old || count[top]! < 0.5 * land || count[BIOMES.indexOf(old)]! > 0.3 * land) return
  region.biome = next
  if (land * 4000 < p.water.length) return // islets and lake shores: a change, but no news
  const homes = ctx.settlements().filter((s) => p.region[s.cell] === index).sort((a, b) => b.population - a.population)
  const cell = homes[0]?.cell ?? region.cells[0]!, degrees = Math.round(p.grid.lat[cell]! * 57.29578)
  const where = homes[0] ? `around ${homes[0].name}` : `in empty country at ${Math.abs(degrees)} degrees ${degrees < 0 ? 'south' : 'north'}`
  const warming = globalWarming(w), drivers = climateDrivers(w, warming < 0 ? -1 : 1)
  const global = w.history.landmarks.findLast((l) => l.type === 'climate_shift')
  // Changed rain or seasons move biomes just as warmth does, and only the owner can change those.
  const f = ruleForcing(w.rules), set = [f.rain !== 1 ? `gets ${Math.round(100 * f.rain)} percent of its natural rain` : '', f.swing !== 1 ? `has seasons ${f.swing.toFixed(1)} times their natural strength` : ''].filter(Boolean).join(' and ')
  ctx.emit({
    type: 'climate_shift', importance: homes.length ? 3 : 1, title: `${NAMES[old][0]!.toUpperCase()}${NAMES[old].slice(1)} gives way to ${NAMES[next]} ${where}`,
    description: `The ${NAMES[old]} ${where} has turned into ${NAMES[next]}. It now covers ${count[top]} of the region's ${land} land cells.`,
    cause: `The global climate is ${Math.abs(warming).toFixed(1)} °C ${warming < 0 ? 'colder' : 'warmer'} than normal${drivers[0] ? `. ${drivers[0].cause}` : ''}${set ? `. By the owner's rules the planet ${set}` : ''}`,
    causes: [...(global ? [global.id] : (drivers[0]?.causes ?? [])), ...(set ? ruleChange(w, ['rainfall', 'axialTilt']) : [])], cell, settlements: homes.slice(0, 6).map((s) => s.id), civs: homes.slice(0, 6).map((s) => s.civId),
    consequences: ['Animals and plants of the old landscape lose their habitat here'], data: { from: old, to: next, region: index }, key: `biome:${index}:${next}`, keyYears: 200,
  })
}
