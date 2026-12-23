/**
 * Decides what can be heard, from real world state only. No sound is made here.
 *   readPlace     slow facts of one cell; recomputed when the world or the focus changes
 *   composeScene  the hour of the day applied to those facts; cheap, runs twice a second
 */
import { ACTIONS, BIOMES, BUILDINGS, GOODS, TECH_INDEX, WATER_LAKE, WATER_NONE } from '../../sim/constants.ts'
import type { Building, HazardKind, Tech } from '../../sim/constants.ts'
import { bitHas } from '../../sim/core/bitset.ts'
import { cellAngle, eachNeighbor } from '../../sim/core/grid.ts'
import type { Settlement, Species, World } from '../../sim/types.ts'
import type { HeardWeather } from './bridge.ts'
import { clamp01, ramp } from './dsp.ts'

export type BedId =
  | 'wind' | 'howl' | 'leaves' | 'patter' | 'downpour' | 'sea' | 'lap' | 'brook' | 'river' | 'crickets' | 'cicadas' | 'swarm'
  | 'fire' | 'blaze' | 'murmur' | 'crowd' | 'factory' | 'traffic' | 'fray' | 'magma' | 'space'
/** Bursts per minute of each kind of single sound. */
export type VoiceId = 'thunder' | 'bird' | 'animal' | 'livestock' | 'dog' | 'maker' | 'walker' | 'bell' | 'horn' | 'whistle' | 'clash' | 'shout' | 'volley' | 'cannon' | 'impact' | 'tremor' | 'blast' | 'tone'
export interface Caller { species: Species; rate: number }
export interface Scene {
  level: 'silent' | 'globe' | 'surface'
  beds: Record<BedId, number>
  voices: Record<VoiceId, number>
  birds: Caller[]
  animals: Caller[]
  livestock: Species | null
  /** What the makers strike. */
  craft: 'stone' | 'wood' | 'metal'
  /** 0..1 share of living civilizations at war; opens a second colour in the globe pad. */
  tension: number
  /** Distance factor of a hazard that is not here but nearby: 0 here, 1 at the edge of hearing. */
  far: number
}

export interface Place {
  temp: number; snow: number; altitude: number; forest: number; vegetation: number
  rain: number; wind: number; storm: number
  sea: number; lake: number; river: number
  /** 0 spring .. 3 winter, for this hemisphere */
  season: number
  birds: Caller[]; animals: Caller[]; insects: number
  quake: number; eruption: number; wildfire: number; locusts: number; flood: number; tsunami: number; hazardFar: number
  town: Town | null
  war: { level: number; siege: boolean; guns: boolean; artillery: boolean } | null
}
interface Town {
  population: number; small: boolean; makers: number; craft: Scene['craft']; hearth: boolean; bell: boolean; horn: boolean
  factories: number; rail: boolean; motor: number; dogs: boolean; livestock: Species | null; herd: number
}

const building = (s: Settlement, ...kinds: Building[]): number => kinds.reduce((n, k) => n + (s.buildings[BUILDINGS.indexOf(k)] ?? 0), 0)
const knows = (s: Settlement, t: Tech): boolean => bitHas(s.known, TECH_INDEX[t])
const CRAFT = ACTIONS.indexOf('craft'), BUILD = ACTIONS.indexOf('build'), LIVESTOCK = GOODS.indexOf('livestock')
/** How far each hazard carries, km. */
const CARRY: Partial<Record<HazardKind, number>> = { eruption: 260, earthquake: 160, storm: 40, hurricane: 90, wildfire: 30, locusts: 20, flood: 25, tsunami: 40 }

function readTown(world: World, s: Settlement): Town {
  const p = world.people
  let makers = 0
  for (let r = 0; r < p.count; r++) if (p.settlement[r] === s.id && !p.dead[r] && (p.action[r] === CRAFT || p.action[r] === BUILD)) makers++
  const metal = building(s, 'forge') > 0 && (knows(s, 'copper_working') || knows(s, 'bronze') || knows(s, 'iron_smelting'))
  const temple = building(s, 'temple') > 0, cast = knows(s, 'bronze') || knows(s, 'iron_smelting')
  const urban = s.kind === 'city' || s.kind === 'metropolis' ? 1 : s.kind === 'town' ? 0.45 : 0
  const herd = s.stock[LIVESTOCK] ?? 0
  return {
    population: s.population, small: s.kind === 'band' || s.kind === 'camp' || s.kind === 'village', makers,
    craft: metal ? 'metal' : building(s, 'workshop', 'house', 'mill') > 0 || knows(s, 'hafting') ? 'wood' : 'stone',
    hearth: s.population > 0 && knows(s, 'fire'),
    // Casting a bell needs bronze or iron. Without them a temple, a wall or a palace is served by a horn.
    bell: temple && cast, horn: (temple && !cast) || building(s, 'wall', 'palace') > 0,
    factories: clamp01((building(s, 'factory') + building(s, 'power_plant')) / 6 + (building(s, 'factory', 'power_plant') > 0 ? 0.25 : 0)),
    rail: building(s, 'railway') > 0, motor: knows(s, 'automobile') ? urban : 0, dogs: knows(s, 'dog_taming'),
    livestock: herd > 0 ? world.species.find((x) => x.domesticatedTick >= 0 && x.extinctTick < 0 && !x.marine) ?? null : null, herd,
  }
}

function readWar(world: World, cell: number, s: Settlement | null): Place['war'] {
  const near = new Set([cell])
  eachNeighbor(world.planet.grid, cell, (n) => near.add(n))
  let level = 0, siege = false, guns = false, artillery = false
  for (const w of world.wars) {
    if (w.endTick >= 0) continue
    let here = 0
    if (s && s.besiegedBy === w.id) { here = 0.75; siege = true }
    for (const b of w.battles) if (world.tick - b.tick <= 1 && near.has(b.cell)) here = Math.max(here, b.cell === cell ? 1 : 0.5)
    for (const a of world.armies) if (a.warId === w.id && a.state === 'besieging' && near.has(a.cell)) { here = Math.max(here, a.cell === cell ? 0.75 : 0.4); siege = true }
    if (here <= 0) continue
    level = Math.max(level, here)
    for (const id of [...w.attackers, ...w.defenders]) {
      const known = world.civs.get(id)?.known
      if (!known) continue
      guns ||= bitHas(known, TECH_INDEX.firearms)
      artillery ||= bitHas(known, TECH_INDEX.artillery) || bitHas(known, TECH_INDEX.gunpowder)
    }
  }
  return level > 0 ? { level, siege, guns, artillery } : null
}

export function readPlace(world: World, cell: number): Place {
  const p = world.planet, g = p.grid
  let salt = 0, fresh = 0, around = 0
  const regions = new Set([p.region[cell]!])
  eachNeighbor(g, cell, (n) => {
    around++
    if (p.water[n] === WATER_NONE) return
    if (p.water[n] === WATER_LAKE) fresh++
    else salt++
    regions.add(p.region[n]!)
  })
  const here = p.water[cell]!, temp = p.temp[cell]! / 100
  const altitude = Math.max(0, p.elevation[cell]! - p.seaLevel)

  const hazard = (kind: HazardKind): { level: number; far: number } => {
    let best = { level: 0, far: 0 }
    for (const h of world.hazards) {
      if (h.kind !== kind || h.startTick > world.tick || h.endTick < world.tick) continue
      const reach = CARRY[kind] ?? 0
      const far = h.cells.includes(cell) ? 0 : (cellAngle(g, cell, h.cell) * p.radiusKm) / reach
      const v = far < 1 ? (0.35 + 0.65 * h.severity) * (1 - far) ** 0.7 : 0
      if (v > best.level) best = { level: v, far }
    }
    return best
  }
  const storm = Math.max(hazard('storm').level, hazard('hurricane').level), quake = hazard('earthquake'), eruption = hazard('eruption')

  const birds: Caller[] = [], animals: Caller[] = []
  let insects = 0
  const biome = BIOMES[p.biome[cell]!]
  for (const sp of world.species) {
    if (sp.extinctTick >= 0) continue
    let density = 0
    for (const r of regions) density = Math.max(density, (sp.pop[r] ?? 0) / Math.max(1, p.regions[r]?.cells.length ?? 1))
    if (density <= 0) continue
    const fits = sp.marine || !biome || sp.biomes.includes(biome) ? 1 : 0.35
    // A few animals per cell are heard now and then, thousands often.
    const rate = fits * ramp(0, 1, density) * (1 + 1.6 * Math.log10(1 + density))
    if (sp.guild === 'insect') insects = Math.max(insects, fits * clamp01(0.4 + 0.12 * Math.log10(1 + density)))
    else if (sp.guild === 'bird') birds.push({ species: sp, rate: rate * 3 })
    else if (sp.look.bodyPlan !== 'insect' && sp.look.bodyPlan !== 'fish') animals.push({ species: sp, rate: rate * 0.45 })
  }

  const id = p.settlementAt[cell]!, s = id ? world.settlements.get(id) ?? null : null, alive = s && s.endedTick < 0 ? s : null
  const snowCover = p.snow[cell]! / 255
  return {
    temp, snow: snowCover, altitude, forest: p.forest[cell]!, vegetation: p.vegetation[cell]!,
    // A usual temperate season (about 200 mm) is a light rain at most; 700 mm is a monsoon.
    rain: temp > 0.5 ? clamp01(ramp(170, 700, p.rain[cell]!) + storm * 0.7) : 0,
    wind: clamp01(0.24 + 0.4 * ramp(600, 3200, altitude) + 0.16 * (salt > 0 ? 1 : 0) + 0.14 * (1 - p.forest[cell]!) + 0.6 * storm), storm,
    sea: here !== WATER_NONE && here !== WATER_LAKE ? 1 : salt > 0 ? 0.35 + 0.65 * (salt / Math.max(1, around)) : 0,
    lake: here === WATER_LAKE ? 1 : fresh > 0 ? 0.4 + 0.6 * (fresh / Math.max(1, around)) : 0,
    river: p.river[cell]!,
    season: ((world.tick % 4) + (g.lat[cell]! < 0 ? 2 : 0)) % 4,
    birds, animals, insects, quake: quake.level, eruption: eruption.level, wildfire: hazard('wildfire').level, locusts: hazard('locusts').level, flood: hazard('flood').level, tsunami: hazard('tsunami').level, hazardFar: Math.max(quake.level > 0 ? quake.far : 0, eruption.level > 0 ? eruption.far : 0),
    town: alive && alive.population > 0 ? readTown(world, alive) : null, war: readWar(world, cell, alive),
  }
}

/** Swaps the seasonal averages for the weather being drawn at this moment. Height and coast still add wind. */
export function withWeather(p: Place, w: HeardWeather | null): Place {
  return w ? { ...p, rain: w.rain, storm: w.storm, wind: clamp01(p.wind * 0.45 + w.wind * 0.65) } : p
}

/** Calls per minute of all species together: more life is heard as more calls, but never as a din. */
const filling = (most: number, scale: number, from: Caller[]): number => most * (1 - Math.exp(-from.reduce((n, c) => n + c.rate, 0) / scale))
const bump = (h: number, at: number, width: number): number => { const d = Math.abs(((h - at + 36) % 24) - 12) / width; return Math.exp(-d * d) }

export function emptyScene(): Scene {
  return {
    level: 'silent', birds: [], animals: [], livestock: null, craft: 'stone', tension: 0, far: 0,
    beds: { wind: 0, howl: 0, leaves: 0, patter: 0, downpour: 0, sea: 0, lap: 0, brook: 0, river: 0, crickets: 0, cicadas: 0, swarm: 0, fire: 0, blaze: 0, murmur: 0, crowd: 0, factory: 0, traffic: 0, fray: 0, magma: 0, space: 0 },
    voices: { thunder: 0, bird: 0, animal: 0, livestock: 0, dog: 0, maker: 0, walker: 0, bell: 0, horn: 0, whistle: 0, clash: 0, shout: 0, volley: 0, cannon: 0, impact: 0, tremor: 0, blast: 0, tone: 0 },
  }
}

export function globeScene(world: World): Scene {
  const s = emptyScene()
  s.level = 'globe'
  s.beds.space = 1
  s.voices.tone = 4
  const fighting = new Set<number>()
  for (const w of world.wars) if (w.endTick < 0) for (const id of [...w.attackers, ...w.defenders]) fighting.add(id)
  let living = 0, atWar = 0
  for (const c of world.civs) if (c.endedTick < 0) { living++; if (fighting.has(c.id)) atWar++ }
  s.tension = living ? atWar / living : 0
  return s
}

export function composeScene(p: Place, hour: number): Scene {
  const s = emptyScene(), b = s.beds, v = s.voices
  s.level = 'surface'
  const h = ((hour % 24) + 24) % 24
  const day = ramp(5.2, 7.5, h) * (1 - ramp(18.5, 21, h)), night = 1 - day, evening = ramp(17, 19, h) * (1 - ramp(21.5, 23.8, h))
  const dry = 1 - 0.85 * p.rain, open = 1 - 0.55 * p.snow

  // Air
  b.wind = p.wind * (0.8 + 0.2 * day)
  b.howl = ramp(0.45, 1, p.wind)
  b.leaves = clamp01(Math.max(p.forest, p.vegetation * 0.45) * (0.25 + 0.9 * p.wind)) * open * (p.temp > -2 ? 1 : 0.4)
  b.patter = ramp(0, 0.12, p.rain) * clamp01(0.25 + p.rain)
  b.downpour = ramp(0.25, 1, p.rain)
  v.thunder = p.storm > 0.05 ? 1.5 + 4.5 * p.storm : 0

  // Water
  b.sea = p.sea * (0.75 + 0.25 * p.wind)
  b.lap = p.lake
  // Discharge spans a stream (1) to a great river (100 and more).
  b.brook = p.river > 0.3 && p.temp > -6 ? (0.45 + 0.25 * ramp(0.3, 6, p.river)) * (1 - 0.7 * ramp(20, 100, p.river)) : 0
  // A river out of its banks roars like a great one, and a tsunami brings the sea inland.
  b.river = Math.max(ramp(8, 120, p.river), 0.95 * p.flood, 0.5 * p.tsunami)
  b.sea = Math.max(b.sea, p.tsunami)

  // Creatures: birds sing at dawn and dusk and in spring, hunters call at night, insects need warmth.
  const chorus = (0.05 + 0.5 * day + 1.7 * bump(h, 6.3, 1.4) + 0.8 * bump(h, 18.8, 1)) * [1.35, 1, 0.55, 0.3][p.season]! * dry
  s.birds = p.birds.map((c) => ({ species: c.species, rate: c.rate * (c.species.marine ? 0.15 + 0.85 * day : chorus) }))
  s.animals = p.animals.map((c) => ({ species: c.species, rate: c.rate * (c.species.guild === 'predator' || c.species.guild === 'apex' ? 0.12 + 0.88 * night : 0.2 + 0.6 * day + 0.6 * bump(h, 19, 1.6)) * dry }))
  v.bird = filling(26, 45, s.birds)
  v.animal = filling(3.5, 14, s.animals)
  b.crickets = p.insects * night * ramp(11, 20, p.temp) * dry
  b.cicadas = p.insects * ramp(9, 12, h) * (1 - ramp(17, 19.5, h)) * ramp(20, 29, p.temp) * (0.35 + 0.65 * p.vegetation) * dry
  b.swarm = p.locusts * (0.3 + 0.7 * day)

  // People
  const t = p.town
  if (t) {
    const size = clamp01(Math.log10(t.population + 1) / 3.6), awake = 0.05 + 0.75 * day + 0.6 * evening, work = ramp(6.5, 8, h) * (1 - ramp(17, 18.5, h))
    b.murmur = clamp01(size ** 1.2 * awake) * (1 - 0.4 * p.rain)
    b.crowd = ramp(400, 4000, t.population) * clamp01(awake)
    b.fire = t.hearth ? (t.small ? 0.7 : 0.2) * (0.25 + 0.75 * Math.max(night * 0.8, evening)) * (1 - 0.7 * p.rain) : 0
    v.walker = Math.min(13, 1 + t.population / 14) * awake
    v.maker = t.makers > 0 ? Math.min(15, 1.5 + t.makers * 0.7) * work : 0
    v.dog = t.dogs ? 0.7 + 0.5 * evening : 0
    v.livestock = t.livestock ? Math.min(3.5, 0.8 + t.herd / 60) * (0.15 + 0.85 * day) : 0
    v.bell = t.bell ? 0.4 * day : 0
    v.horn = t.horn ? 0.25 * day : 0
    v.whistle = t.rail ? 0.7 * (0.3 + 0.7 * day) : 0
    b.factory = t.factories * (0.35 + 0.65 * day)
    b.traffic = t.motor * (0.3 + 0.7 * Math.max(day, evening))
    s.livestock = t.livestock
    s.craft = t.craft
  }

  // Violence, of people and of the ground
  if (p.war) {
    const heat = p.war.level * (0.3 + 0.7 * day)
    b.fray = heat
    // A town under attack falls silent: no craft, no talk in the street.
    b.murmur *= 1 - 0.7 * p.war.level
    b.crowd *= 1 - 0.7 * p.war.level
    v.maker *= 1 - 0.8 * p.war.level
    v.walker *= 1 - 0.6 * p.war.level
    v.clash = p.war.guns ? 5 * heat : 24 * heat
    v.shout = 8 * heat
    v.volley = p.war.guns ? 14 * heat : 0
    v.cannon = p.war.artillery ? 7 * heat : 0
    v.impact = p.war.siege && !p.war.artillery ? 4 * heat : 0
  }
  b.blaze = p.wildfire
  b.magma = p.eruption
  v.blast = 5 * p.eruption
  v.tremor = p.quake > 0 ? 1.4 + 1.6 * p.quake : 0
  s.far = p.hazardFar
  return s
}
