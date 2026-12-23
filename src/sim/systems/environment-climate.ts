/** The slow planetary balance: tropical oscillation, CO2, global temperature, ice and sea level, and the thresholds they pass. */
import { DT, GOODS, MODS, TECH_INDEX, type EventType, type Tech } from '../constants.ts'
import { clamp, exp, log2, sin, TAU } from '../core/dmath.ts'
import { hashInts, hashString } from '../core/rng.ts'
import type { ClimateState, SimContext, World } from '../types.ts'
import { CO2_REFERENCE, globalWarming, ruleForcing } from './environment-weather.ts'

const COAL = GOODS.indexOf('coal'), OIL = GOODS.indexOf('oil'), M_POLLUTION = MODS.indexOf('pollution')
/** Years for the ocean to take up a CO2 excess, and for air temperature to follow its forcing. */
const OCEAN_UPTAKE_YEARS = 110, WARMING_YEARS = 40
/** Ice sheets melt faster than they grow. */
const MELT_YEARS = 900, GROWTH_YEARS = 2400
/** Metres of sea level held by today's ice, and thermal expansion of the ocean per degree. */
const ICE_METRES = 70, EXPANSION_METRES = 0.4
/** Quiet volcanoes and rock weathering cancel at normal geological activity, ppm a year. */
const OUTGASSING = 0.15
/**
 * Emissions in ppm. A few thousand people stand for a whole industrial world, so their footprint is set to match it:
 * 9,000 people burning one unit of coal each a season add about 2 ppm a year, like Earth's industry around 2000.
 */
const PPM_PER_COAL = 5.5e-5, PPM_PER_OIL = 4.5e-5, PPM_PER_WORKSHOP_SEASON = 1.2e-5
/**
 * Planet-wide dense forest holds as much carbon as about 3,600 ppm of an Earth-like air column (15 kg against 4.2 g per
 * square metre and ppm). Soils and surface water take up about two thirds of any release within a few years.
 */
const FOREST_PPM = 1200
/** ppm released when one cell loses its whole forest. */
export const forestPpm = (w: World): number => FOREST_PPM / w.planet.grid.count

export type Dynamics = NonNullable<ClimateState['dynamics']>
export function dynamicsOf(w: World): Dynamics {
  return (w.climate.dynamics ??= {
    oscillationRate: 0, coastLevel: w.planet.seaLevel, stage: stageAt(globalWarming(w), 0, true),
    forest: totalForest(w), volcanoes: 0, clearing: 0, burning: 0,
  })
}
function totalForest(w: World): number {
  const { forest } = w.planet
  let sum = 0
  for (let c = 0; c < forest.length; c++) sum += forest[c]!
  return sum
}

/** Warming of the natural cycle now, C: one long wave of `cycleAmplitude`, with two smaller ones that wander over centuries. */
export function naturalCycle(w: World): number {
  const phase = (key: string): number => hashInts(w.meta.seedHash, hashString(key)) / 4294967296
  const years = w.tick * DT, { cycleAmplitude, cyclePhase } = w.climate
  return cycleAmplitude * sin(TAU * cyclePhase) + 0.22 * sin(TAU * (years / 930 + phase('long wander'))) + 0.16 * sin(TAU * (years / 347 + phase('short wander')))
}
/** Sets the CO2 level from outside. How far it moved is booked as a share of its own, so that the warming it brings is never taken for a natural one. */
export function imposeCo2(w: World, ppm: number): void {
  const d = dynamicsOf(w)
  d.imposed = (d.imposed ?? 0) + ppm - w.climate.co2
  w.climate.co2 = ppm
}
/** Ice volume (1 = at worldgen) that a lasting temperature change would settle at. */
export const settledIce = (warming: number): number => (warming < 0 ? 1 - 0.3 * warming : 1 / (1 + 0.25 * warming))

export function runClimate(ctx: SimContext): void {
  const { w, dt } = ctx, { climate, planet } = w, d = dynamicsOf(w)

  // El Nino like oscillation: a lightly damped spring with a period near 4.5 years, kicked by random winds.
  d.oscillationRate += -0.122 * climate.oscillation - 0.12 * d.oscillationRate + ctx.rng('oscillation').normal(0, 0.075)
  climate.oscillation = clamp(climate.oscillation + d.oscillationRate, -1, 1)

  updateCarbon(ctx, d)

  // Volcanic haze settles out within a year or two.
  climate.aerosol = climate.aerosol > 0.01 ? climate.aerosol * exp(-dt / 1.1) : 0
  climate.cyclePhase = (climate.cyclePhase + dt / (2400 + 1400 * climate.cycleAmplitude)) % 1

  const before = climate.anomaly
  const forcing = greenhouse(w) + naturalCycle(w) - 0.7 * (climate.iceVolume - 1)
  climate.anomaly += ((forcing - climate.anomaly) * dt) / WARMING_YEARS

  const goal = settledIce(globalWarming(w)), ice = climate.iceVolume
  climate.iceVolume = Math.max(0, ice + ((goal - ice) * dt) / (goal < ice ? MELT_YEARS : GROWTH_YEARS))
  planet.seaLevel += ICE_METRES * (ice - climate.iceVolume) + EXPANSION_METRES * (climate.anomaly - before)

  announceStage(ctx, d)
}

const greenhouse = (w: World, sensitivity = w.rules.climateSensitivity): number => sensitivity * log2(Math.max(50, w.climate.co2) / CO2_REFERENCE)

/** Sources against sinks. Forest growth is booked by growForest as it happens; what others cut or burnt is found once a year. */
function updateCarbon(ctx: SimContext, d: Dynamics): void {
  const { w, dt } = ctx, { climate } = w
  const volcanoes = (OUTGASSING * w.rules.geologicalActivity + 0.04 * climate.aerosol) * dt
  let burning = 0
  for (const s of w.settlements) {
    if (s.endedTick >= 0) continue
    burning += s.consumed[COAL]! * PPM_PER_COAL + s.consumed[OIL]! * PPM_PER_OIL + s.population * Math.max(0, s.mods[M_POLLUTION]!) * PPM_PER_WORKSHOP_SEASON
  }
  let clearing = 0
  if (ctx.season === 0) {
    const forest = totalForest(w)
    clearing = (d.forest - forest) * forestPpm(w)
    d.forest = forest
  }
  const share = dt / OCEAN_UPTAKE_YEARS
  const settled = CO2_REFERENCE + 9 * naturalCycle(w)
  climate.co2 = Math.max(50, climate.co2 + volcanoes - OUTGASSING * dt + burning + clearing - (climate.co2 - settled) * share)
  // The sinks draw on every source alike, so each keeps its own fading share of today's excess.
  d.volcanoes += volcanoes - OUTGASSING * dt - d.volcanoes * share
  d.burning += burning - d.burning * share
  if (d.imposed) {
    // What growing forests have drawn from an imposed excess is gone from it too: the share never exceeds what is left in the air.
    const left = climate.co2 - CO2_REFERENCE - d.volcanoes - d.burning - d.clearing, faded = d.imposed * (1 - share)
    d.imposed = faded > 0 ? clamp(faded, 0, Math.max(0, left)) : clamp(faded, Math.min(0, left), 0)
  }
  d.clearing = Math.max(0, d.clearing + clearing - d.clearing * share)
}

// ───────── thresholds
/** -1 = glacial, 0 = normal, 1.. = that many degrees of warming passed. Each stage must be left clearly before it can be entered again. */
function stageAt(warming: number, now: number, glacialIce: boolean): number {
  if (now < 0) return warming > -1.5 ? Math.max(0, Math.floor(warming)) : -1
  if (warming < -2.5 && glacialIce) return -1
  const reached = Math.max(0, Math.floor(warming))
  return reached > now ? reached : clamp(Math.floor(warming + 0.6), 0, now)
}

export const signed = (x: number, digits = 1): string => `${x < 0 ? '-' : '+'}${Math.abs(x).toFixed(digits)}`
const techEvent = (w: World, ...techs: Tech[]): number[] => techs.map((t) => w.tech.first[TECH_INDEX[t]]?.eventId ?? 0).filter((id) => id > 0).slice(0, 2)
const recentEvent = (w: World, type: EventType): number[] => {
  const e = w.history.recent.findLast((r) => r.type === type && r.importance >= 2)
  return e ? [e.id] : []
}
/** The last announced global climate change. */
export const lastShift = (w: World): number[] => {
  const e = w.history.landmarks.findLast((l) => l.type === 'climate_shift')
  return e ? [e.id] : []
}
/** The value a rule had before the owner first changed it. */
const originalOf = (w: World, rule: 'climateSensitivity' | 'geologicalActivity'): number => w.rules.overrides.find((x) => x.rule === rule)?.from ?? w.rules[rule]
/** The owner's last change of any of these rules. */
export const ruleChange = (w: World, rules: readonly string[]): number[] => {
  const o = w.rules.overrides.findLast((x) => rules.includes(x.rule))
  const id = o ? (w.interventions.find((i) => i.id === o.interventionId)?.eventId ?? 0) : 0
  return id ? [id] : []
}

/** What pushes the global temperature in the given direction, strongest first. */
export function climateDrivers(w: World, direction: 1 | -1): { warming: number; cause: string; causes: number[] }[] {
  const { co2, dynamics: d } = w.climate, { climateSensitivity } = w.rules, sensitivity = originalOf(w, 'climateSensitivity')
  // What the CO2 is worth at the planet's own sensitivity; the owner answers for the difference.
  const doublings = greenhouse(w, 1), gas = sensitivity * doublings, stretched = (climateSensitivity - sensitivity) * doublings
  const perPpm = Math.abs(co2 - CO2_REFERENCE) > 0.5 ? gas / (co2 - CO2_REFERENCE) : 0
  const burning = (d?.burning ?? 0) * perPpm, clearing = (d?.clearing ?? 0) * perPpm, volcanoes = (d?.volcanoes ?? 0) * perPpm, imposed = (d?.imposed ?? 0) * perPpm
  const set = imposed ? w.interventions.findLast((i) => i.ok && i.command.kind === 'set_co2') : undefined
  const stirred = w.rules.geologicalActivity > originalOf(w, 'geologicalActivity')
  const cycle = naturalCycle(w), level = `CO2 stands at ${Math.round(co2)} ppm`
  return [
    { warming: burning, cause: `Coal, oil and industry have added ${Math.round(d?.burning ?? 0)} ppm of CO2; ${level}`, causes: techEvent(w, 'coal_mining', 'steam_engine', 'factories', 'oil_refining') },
    { warming: clearing, cause: `Cleared and burnt forests have released ${Math.round(d?.clearing ?? 0)} ppm of CO2; ${level}`, causes: techEvent(w, 'agriculture') },
    { warming: volcanoes, cause: `Volcanic gas has added ${Math.round(d?.volcanoes ?? 0)} ppm of CO2${stirred ? ', more than before the owner raised geological activity' : ''}; ${level}`, causes: [...recentEvent(w, 'eruption'), ...(stirred ? ruleChange(w, ['geologicalActivity']) : [])] },
    { warming: imposed, cause: `The owner set CO2 to ${Math.round(Number(set?.command.params['ppm'] ?? co2))} ppm, which still ${(d?.imposed ?? 0) < 0 ? 'takes away' : 'adds'} ${Math.round(Math.abs(d?.imposed ?? 0))} ppm; ${level}`, causes: set?.eventId ? [set.eventId] : [] },
    { warming: stretched, cause: `The owner set climate sensitivity to ${climateSensitivity} °C per doubling of CO2 instead of ${sensitivity}, worth ${signed(stretched)} °C; ${level}`, causes: ruleChange(w, ['climateSensitivity']) },
    { warming: gas - burning - clearing - volcanoes - imposed, cause: `The natural CO2 level is ${co2 < CO2_REFERENCE ? 'low' : 'high'}: ${level}`, causes: [] },
    { warming: cycle, cause: `The planet's slow natural climate cycle is in a ${cycle < 0 ? 'cold' : 'warm'} phase worth ${signed(cycle)} °C`, causes: [] },
    { warming: ruleForcing(w.rules).warming, cause: `The owner's changes to sunlight and temperature are worth ${signed(ruleForcing(w.rules).warming)} °C`, causes: ruleChange(w, ['temperatureOffset', 'solarConstant']) },
  ].filter((x) => x.warming * direction > 0.15).sort((a, b) => direction * (b.warming - a.warming))
}

function announceStage(ctx: SimContext, d: Dynamics): void {
  const { w } = ctx, warming = globalWarming(w), stage = stageAt(warming, d.stage, w.climate.iceVolume > 1.1)
  if (stage === d.stage) return
  const from = d.stage
  d.stage = stage
  // Falling back from a warm stage is the end of an excess, not a threshold of its own.
  if (stage >= 0 && stage < from) return
  const drivers = climateDrivers(w, stage < 0 ? -1 : 1).filter((x, i, all) => i < 2 && Math.abs(x.warming) > 0.3 * Math.abs(all[0]!.warming))
  const { co2, iceVolume } = w.climate, sea = w.planet.seaLevel, ice = settledIce(warming)
  const facts = `CO2 is ${Math.round(co2)} ppm, land ice stands at ${Math.round(iceVolume * 100)} percent of its normal volume and the sea at ${signed(sea)} m.`
  const [title, description] =
    stage < 0 ? ['A glacial age begins', `The planet is ${Math.abs(warming).toFixed(1)} °C colder than normal and its ice sheets are growing. ${facts}`]
    : from < 0 ? ['The glacial age ends', `Global temperature has climbed back to ${signed(warming)} °C against normal. ${facts}`]
    : [`The planet is ${stage} °C warmer than normal`, `Global temperature has passed ${stage} °C above the long-term normal. ${facts}`]
  ctx.emit({
    type: 'climate_shift', importance: stage < 0 || from < 0 || stage >= 3 ? 5 : 4, title, description,
    cause: from >= 0 && drivers.length > 0 ? drivers.map((x) => x.cause).join('. ')
      : `The slow natural climate cycle now stands at ${signed(naturalCycle(w))} °C and CO2 at ${Math.round(co2)} ppm is worth ${signed(greenhouse(w))} °C`,
    causes: [...drivers.flatMap((x) => x.causes), ...lastShift(w)],
    consequences: [`If this lasts, land ice will settle near ${Math.round(ice * 100)} percent of its normal volume and the sea near ${signed(sea + ICE_METRES * (iceVolume - ice))} m`],
    data: { warming: Math.round(warming * 100) / 100, co2: Math.round(co2), seaLevel: Math.round(sea * 10) / 10, stage },
  })
}
