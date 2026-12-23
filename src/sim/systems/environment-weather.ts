/** Turns the slow climate and coherent weather into this season's temperature, rain, snow, soil moisture and plant cover. */
import { BIOMES, TICKS_PER_YEAR, WATER_NONE } from '../constants.ts'
import { clamp, log2, sin } from '../core/dmath.ts'
import { hashInts, hashString, Rng } from '../core/rng.ts'
import type { PhysicalRules, SimContext, World } from '../types.ts'
import { Noise } from '../worldgen/noise.ts'
import { amplificationAt, climateGrid, spreadWeather, type ClimateGrid } from './environment-grid.ts'

/** Reference CO2, ppm: the level at which it adds no warming. */
export const CO2_REFERENCE = 280
/** Share of the half-yearly swing felt in northern spring, summer, autumn, winter. Seasons lag the sun a little. */
const SEASON_PHASE = [-0.15, 1, 0.15, -1] as const
/** Share of pollution left after a season, on land and in water: rain, currents and soil life clear about a seventh of it a year. */
const POLLUTION_KEPT = 0.963
/** Short-lived cooling per W/m2 of volcanic dimming, C. */
const AEROSOL_COOLING = 0.22
const RADIAN = 0.017453292519943295

/** The value a rule had when the climate normals were computed. Normals already contain it, so only later changes act on top. */
function originalRule(rules: PhysicalRules, rule: 'solarConstant' | 'axialTilt' | 'temperatureOffset' | 'rainfall'): number {
  return rules.overrides.find((o) => o.rule === rule)?.from ?? rules[rule]
}

export interface RuleForcing {
  /** Global warming caused by rule changes, C. */
  warming: number
  /** Multiplies the seasonal swing and rainfall. */
  swing: number
  rain: number
  /** Extra warming at the poles minus the equator, C, from a changed axial tilt. */
  tilt: number
}
const UNCHANGED: Readonly<RuleForcing> = { warming: 0, swing: 1, rain: 1, tilt: 0 }
/** How far changes to the physical rules have moved the climate from its normals. */
export function ruleForcing(rules: PhysicalRules): Readonly<RuleForcing> {
  if (rules.overrides.length === 0) return UNCHANGED
  const tilt = originalRule(rules, 'axialTilt')
  return {
    warming: rules.temperatureOffset - originalRule(rules, 'temperatureOffset') + 100 * (rules.solarConstant - originalRule(rules, 'solarConstant')),
    swing: sin(rules.axialTilt * RADIAN) / Math.max(0.02, sin(tilt * RADIAN)),
    rain: rules.rainfall / Math.max(0.01, originalRule(rules, 'rainfall')),
    tilt: 0.3 * (rules.axialTilt - tilt),
  }
}

/** Lasting global temperature change against the worldgen normals, C: climate anomaly plus rule changes. */
export const globalWarming = (w: World): number => w.climate.anomaly + ruleForcing(w.rules).warming

/** Warmer air carries more water. */
export const humidity = (warming: number): number => clamp(1 + 0.02 * warming, 0.5, 1.4)
/** Plant growth multiplier from the photosynthesis rule and CO2. */
export const fertilisation = (w: World): number => clamp(w.rules.photosynthesis * (1 + 0.15 * log2(Math.max(50, w.climate.co2) / CO2_REFERENCE)), 0, 2)

/** Expected temperature of a cell in a season (0 = northern spring) under the present climate, C, without that year's weather. */
export function seasonalTemperature(w: World, cell: number, season: number): number {
  const p = w.planet, f = ruleForcing(w.rules), y = p.grid.pos[cell * 3 + 1]!
  const swing = p.tempSwing[cell]! * f.swing * climateGrid(p.grid).hemisphere[cell]! * SEASON_PHASE[season & 3]!
  return (p.tempMean[cell]! + swing) / 100 + (w.climate.anomaly + f.warming) * amplificationAt(y) + f.tilt * (y * y - 1 / 3)
}
/** Expected rain of a cell in a season under the present climate, mm. */
export function seasonalRain(w: World, cell: number, season: number): number {
  const p = w.planet, f = ruleForcing(w.rules)
  return (p.precip[cell]! / TICKS_PER_YEAR) * f.rain * humidity(w.climate.anomaly + f.warming) * (1 + climateGrid(p.grid).wetSeason[cell]! * SEASON_PHASE[season & 3]!)
}
/** This season's rain against what is normal for the season: 1 = normal, 0.4 = severe drought. */
export function rainRatio(w: World, cell: number): number {
  return w.planet.rain[cell]! / Math.max(1, seasonalRain(w, cell, w.tick))
}

/** Water in the rivers around a cell over the last year against normal: 1 = normal, 0 = dry beds. The first year of a world counts as normal. */
export const riverShare = (w: World, cell: number): number => w.climate.record?.flow?.[w.planet.region[cell]!] ?? 1
/** Discharge of the river in a cell as it runs now, in the units of planet.river, which holds the normal discharge. */
export const riverFlow = (w: World, cell: number): number => w.planet.river[cell]! * riverShare(w, cell)

/** Typical tree cover (0..1) of each biome in balance, in BIOMES order. Cells differ a little, see hydrology.forestAt. */
export const FOREST_COVER = Float32Array.from([0, 0, 0, 0, 0.03, 0.72, 0.75, 0.95, 0.05, 0.1, 0.16, 0.92, 0, 0.35, 0.08])
if (FOREST_COVER.length !== BIOMES.length) throw new Error('FOREST_COVER must cover every biome')
const WETLAND = BIOMES.indexOf('wetland')

/** Forest loss per coarse area: cleared land gives back less water to the air, so its region rains a little less. */
function measureClearing(w: World, cg: ClimateGrid): void {
  const { water, forest, biome } = w.planet, { covered, missing, owner } = cg
  covered.fill(0)
  missing.fill(0)
  for (let c = 0; c < cg.sample; c++) {
    if (water[c] !== WATER_NONE) continue
    const o = owner[c]!, gap = FOREST_COVER[biome[c]!]! - forest[c]!
    covered[o]!++
    if (gap > 0) missing[o]! += gap
  }
}

/** Fills the smooth fields: temperature departure (0.01 C), rain multiplier, and weather spell (about -2..2, negative = dry). */
function weatherFields(ctx: SimContext, cg: ClimateGrid): void {
  const { w, tick } = ctx, { climate } = w, pos = w.planet.grid.pos
  const f = ruleForcing(w.rules)
  const { weather, covered, missing, tropical, amplification } = cg
  const warming = climate.anomaly + f.warming, brief = 0.1 * climate.oscillation - AEROSOL_COOLING * climate.aerosol
  const rain = f.rain * humidity(warming) * (1 - 0.01 * Math.min(20, climate.aerosol))
  measureClearing(w, cg)
  // The planet drifts through fixed noise volumes: slowly for spells that last a year or two, fast for single seasons.
  const noise = new Noise(new Rng(hashInts(w.meta.seedHash, hashString('weather'))))
  const slow = tick * 0.071, fast = tick * 0.83
  for (let c = 0; c < cg.coarse; c++) {
    const x = pos[c * 3]!, y = pos[c * 3 + 1]!, z = pos[c * 3 + 2]!
    const long = noise.at(x * 1.7 + slow, y * 1.7 + slow * 0.9, z * 1.7 - slow * 1.1)
    const short = noise.at(x * 2.9 - fast, y * 2.9 + fast * 0.7 + 40, z * 2.9 + fast * 0.8)
    const heat = noise.at(x * 1.9 + fast * 0.55, y * 1.9 + 90, z * 1.9 + fast * 0.6)
    const pull = climate.oscillation * tropical[c]!
    // Dry spells are also a little warmer.
    weather[c * 3] = 100 * (warming * amplification[c]! + brief + f.tilt * (y * y - 1 / 3) + 0.8 * pull + (1.2 + 2 * Math.abs(y)) * heat - 0.5 * long)
    weather[c * 3 + 1] = rain * (1 - 0.35 * pull) * (covered[c]! > 0 ? 1 - (0.16 * missing[c]!) / covered[c]! : 1)
    weather[c * 3 + 2] = 2.6 * long + 2.3 * short
  }
  spreadWeather(cg)
}

/** How fast plants grow at a seasonal temperature, 0..1: nothing below 2 C, full from 15 C. */
const growthAt = (t: number): number => (t <= 2 ? 0 : t < 15 ? (t - 2) / 13 : 1)
/** Water the sun could evaporate in a year, mm (Turc). Written out here because it runs twice per land cell and season. */
const evaporation = (t: number): number => (t > -9 ? 300 + 25 * t + 0.05 * t * t * t : 60)

/** The season's weather everywhere, and the fast answer of soil moisture and plants to it. Over water only temperature, rain and pollution are kept. */
export function runWeather(ctx: SimContext): void {
  const { w } = ctx, p = w.planet, cg = climateGrid(p.grid)
  weatherFields(ctx, cg)
  const { weather, links, hemisphere, wetSeason } = cg
  const { tempMean, tempSwing, precip, temp, rain, snow, water, river, moisture, vegetation, forest, soil, pollution, farmed, biome, region } = p
  const flows = w.climate.record?.flow, grazed = new Float32Array(p.regions.length)
  for (let r = 0; r < grazed.length; r++) grazed[r] = p.regions[r]!.grazed ?? 0
  const phase = SEASON_PHASE[ctx.season]!, tilt = ruleForcing(w.rules).swing
  const fert = fertilisation(w), regrowth = Math.min(1, 0.35 * w.config.rates.ecology)
  for (let c = 0; c < temp.length; c++) {
    const a = links[c * 2]! * 3, b = links[c * 2 + 1]! * 3
    const swing = tempSwing[c]! * hemisphere[c]! * tilt
    const annual = tempMean[c]! + (weather[a]! + weather[b]!) * 0.5
    const t100 = annual + swing * phase
    temp[c] = t100
    const normal = precip[c]!
    // Dry places have the least reliable rain.
    const luck = 1 + (normal < 850 ? 0.54 - 0.00035 * normal : 0.2425) * (weather[a + 2]! + weather[b + 2]!) * 0.5
    const mm = normal * 0.125 * (1 + wetSeason[c]! * phase) * (weather[a + 1]! + weather[b + 1]!) * (luck > 0.05 ? luck : 0.05)
    rain[c] = mm
    if (water[c] !== WATER_NONE) {
      const dirt = pollution[c]!
      if (dirt > 0) pollution[c] = dirt > 0.001 ? dirt * POLLUTION_KEPT : 0
      continue
    }

    // Snow lies from about 1 C down and is complete by -7 C if enough falls.
    const t = t100 * 0.01, old = snow[c]!
    let lying = 0, cold = 0
    if (t < 1) {
      cold = t < -7 ? 1 : (1 - t) * 0.125
      const fresh = 255 * cold * (mm < 25 ? mm * 0.04 : 1), kept = old * cold * 0.8
      snow[c] = lying = fresh > kept ? fresh : kept
    } else if (old > 0) snow[c] = 0
    const melt = old > lying ? (old - lying) * 0.2 : 0

    // Soil moisture settles where supply meets the demand of the air; deep soil lags half a season behind it. Rivers and
    // marshes hold water through dry spells.
    const mean = annual * 0.01
    const x = (4.6 * (mm * (1 - 0.7 * cold) + melt)) / evaporation((t + mean) * 0.5), held = x * (1 + x * (0.5 + x * 0.1667))
    let ground = held / (1 + held)
    if (river[c]! > 1) {
      const flow = river[c]! * (flows?.[region[c]!] ?? 1)
      ground += (1 - ground) * (flow < 60 ? 0.008 * flow : 0.48)
    }
    if (biome[c] === WETLAND) ground = 0.7 + 0.3 * ground
    const m = moisture[c]! + 0.5 * (ground - moisture[c]!)
    moisture[c] = m

    // Plants close in on what warmth and the water they can breathe out allow. They wither faster than they recover.
    const warmest = mean + (swing < 0 ? -swing : swing) * 0.01, breath = m * (300 + evaporation(mean))
    const byWater = (1.88 * breath) / (breath + 1611), byWarmth = mean > 0 ? 0.376 + 0.0275 * mean : 0.376 / (1 - 0.085 * mean)
    let goal = (byWater < byWarmth ? byWater : byWarmth) * (0.8 + 0.4 * soil[c]!) * (1 - 0.55 * farmed[c]!) * fert
    if (warmest < 4) goal *= warmest * 0.25
    else if (warmest > 35) goal *= (50 - warmest) / 15
    const dirt = pollution[c]!
    if (dirt > 0) {
      goal *= 1 - 0.6 * (dirt < 1 ? dirt : 1)
      pollution[c] = dirt > 0.001 ? dirt * POLLUTION_KEPT : 0
    }
    // Wild herds keep open country cropped, but most leaves of a closed forest hang out of their reach.
    goal *= 1 - (grazed[region[c]!] ?? 0) * (1 - 0.6 * forest[c]!)
    goal = goal > 1 ? 1 : goal > 0 ? goal : 0
    const v = vegetation[c]!
    vegetation[c] = v + (goal - v) * (v < goal ? regrowth * growthAt(t) : 0.22)
  }
}
