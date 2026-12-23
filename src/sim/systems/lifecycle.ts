/**
 * The human life course: birth, growth, courtship, parenthood, ageing and death.
 * People are born in lifecycle-spawn.ts and form ties in lifecycle-bonds.ts; this file runs their bodies.
 */
import { ACTIONS, FLAG, GOODS, MODS, N_NEEDS, N_PERSONALITY, N_SKILLS, N_TRAITS, NEEDS, OCCUPATIONS, PERSONALITY, TECH_INDEX, TRAITS, WATER_NONE } from '../constants.ts'
import type { DeathCause } from '../constants.ts'
import { bitHas } from '../core/bitset.ts'
import { clamp, clamp01, exp, lerp, rateToChance, smoothstep } from '../core/dmath.ts'
import { altitude } from '../core/geo.ts'
import type { Rng } from '../core/rng.ts'
import type { Settlement, SimContext, System, World } from '../types.ts'
import { dangerAt, gameAt } from './ecology.ts'
import { reach } from './economy/turn.ts'
import { isAloft } from './exploration/orbit.ts'
import { altitudeTolerance, burden, coldTolerance, famineResistance, gravityTolerance, heatTolerance, HOME_GRAVITY, infectionResistance, milkUse, suitedSkin, sunMismatch } from './genetics.ts'
import { courtship, desire, feud, findGuardian, guardianOf, loverOf, reviewMarriage } from './lifecycle-bonds.ts'
import type { Singles } from './lifecycle-bonds.ts'
import { spawnPerson } from './lifecycle-spawn.ts'

export { marry, separate } from './lifecycle-bonds.ts'
export { descentRule, spawnPerson } from './lifecycle-spawn.ts'
export type { Descent, SpawnOptions } from './lifecycle-spawn.ts'

/**
 * Calibration. Rates are yearly hazards for an average, well-fed person without medicine; specific diseases, hunger,
 * war and disasters come on top. What decides growth:
 *  - Death: about two in five children die before 15 until real medicine arrives; clean water helps, crowding harms.
 *  - Foragers bear 4 to 4.6 children: nursing lasts long, longer still on the trail, and a woman conceives less easily
 *    where many people live off the same wild land. In empty country they grow by about 0.4 percent a year, in full country not at all.
 *  - Farmers wean on porridge and bear about 5, and pay part of that back in dirtier, more crowded homes: 0.4 to 0.7 percent a year.
 *  - The transition: child deaths fall first, then schooled, prosperous couples who trust their children to live have fewer.
 */
export const TUNE = {
  // Death
  /** First year of life, by season. */
  infancy: [0.46, 0.185, 0.13, 0.105],
  /** Common childhood illness from age 1: start, decline per year, floor. */
  childhood: 0.045, childhoodDecline: 0.33, childhoodFloor: 0.0025,
  /** Risk of infants, children and mothers in a place without any sanitation, and how much of it clean living removes. */
  filth: 1.5, cleanliness: 0.8,
  /** The same risk after a lean year (people eat enough to work but the weakest do not recover) and after a rich one. Bad years show first in children's graves. */
  lean: 1.35, rich: 0.92,
  /** Added to it by the chests of a hard winter (15 below zero), and by the fevers and fluxes of a hot, wet season. An average people feels this much; `burden` spreads it over bodies by what they inherit. */
  winter: 0.5, wetHeat: 0.3,
  /** Share of childhood illness after weaning that milk prevents where every head has an animal, for those who can digest it. */
  milk: 0.35,
  /**
   * How much medicine prevents early deaths, by the cube of what the `medicine` modifier adds to folk care, and deaths of old age, by the square.
   * Herbs, surgery and inoculation (up to 1.9) save about one child in ten, germ theory (2.9) more than half, vaccines and antibiotics (4 to 7) nearly all.
   */
  cure: 0.2, longLife: 0.08,
  /** Everyday illness of adults that is not one of the named diseases. */
  background: 0.007,
  /** Gompertz ageing: hazard at age 0 and its growth per year of age. */
  ageing: 1.6e-4, ageingGrowth: 0.087,
  /** Effect of the longevity trait on ageing: hazard ratio between the average and the extreme is exp(this). */
  longevity: 0.9,
  accident: 0.0022,
  /** Attacks by animals on someone out in the open where the wildlife is as dangerous as it gets. */
  wildlife: 0.0025,
  /** Per birth. */
  maternal: 0.011, stillbirth: 0.03, twins: 0.012,
  /** Need values (0..255) below which people begin to suffer. */
  hungry: 110, thirsty: 90, chilled: 90,
  /** Yearly hazards at complete deprivation. Hunger kills slowly at first: the figure is for a body with no reserves (health 0) left. */
  starvation: 6, thirst: 6, exposure: 2.4, heat: 0.6,
  /** Season mean temperatures (C) at which cold and heat matter. */
  coldBelow: 14, heatAbove: 33,
  /** Height (m) at which thin air begins to tell and at which it is at its worst, and what it adds there to illness and infancy. */
  thinAirFrom: 1500, thinAirFull: 5000, thinAir: 0.8,
  /** Added to illness, infancy and ageing by twice the pull bodies are made for. */
  heavy: 0.5,
  /** Added to childhood illness by a skin wholly unsuited to the sun of the place. */
  sun: 0.1,
  /** Health lost per season at complete deprivation: hunger, thirst, cold, heat. */
  harm: [0.13, 0.3, 0.16, 0.12],
  /** Share of lost health regained per season. */
  recovery: 0.22,
  /** Risk multiplier for a child whose mother is gone but has kin, and for one with nobody. */
  motherless: 1.5, alone: 2.6,

  // Birth
  /** Fertility rises from the first age to 20, falls from the second and ends at the third. */
  menarche: 15, decline: 21, menopause: 42,
  /** Chance per season that a healthy woman of 21 with a partner conceives a child she will carry to term. */
  conception: 0.266,
  /** Share of that chance in a place whose food will not last the year; the rest comes with food for a year and a half. */
  scarce: 0.7,
  /** People that a cell of lush, warm country feeds for long from the wild, and that each person-season of game and of fish within reach adds. */
  wildLand: 36, wildGame: 0.05, wildWater: 0.2,
  /** How much less easily a forager conceives where the land within a few days' walk just feeds the people on it: 1 / (1 + this), against 1 with the land to herself. */
  shared: 1,
  /** Seasons for which breastfeeding holds back conception: foragers in camp, what carrying a child on the trail adds, and farmers with porridge and milk for weaning. */
  nursingForager: 9.5, nursingTrail: 3, nursingFarmer: 6.3,
  gestation: 3,
  /** Fecundity falls between these food need values. */
  leanFood: 60, fullFood: 190,
  /** Children wanted by couples who leave it to nature and by those who plan all they can, and the largest cut in conceptions once they have them. Modern families end up near two. */
  wantedMost: 7, wantedLeast: 1.8, planning: 0.985,
  /**
   * Workload governor. Above `crowdStart` x config.maxPopulation homes and land for new families run short: births fall by
   * the factor exp(-crowdSteep x excess), somewhat more where people already live close together and less in empty country.
   * Nobody is removed. The slope is gentle on purpose, because births answer today's numbers but change them for a lifetime:
   * a steep one makes the population swing. For the same reason births in a crowded world follow the homes there are and
   * not the number of young women (`settled` is that number, weighted by fertility, per head of a population at rest), so a
   * large generation is not followed by another. Behaviour raises stress over the same range.
   */
  crowdStart: 0.75, crowdSteep: 4, settled: 0.1,
}

const YEAR = 4, MAX_AGE = 130, CHILD_END = 14 * YEAR
const FOOD = NEEDS.indexOf('food'), WATER = NEEDS.indexOf('water'), WARMTH = NEEDS.indexOf('warmth')
const T_COGNITION = TRAITS.indexOf('cognition'), T_FERTILITY = TRAITS.indexOf('fertility'), T_LONGEVITY = TRAITS.indexOf('longevity'), T_IMMUNITY = TRAITS.indexOf('immunity')
const RISK_TOLERANCE = PERSONALITY.indexOf('risk_tolerance')
const LIVESTOCK = GOODS.indexOf('livestock')
const M_MEDICINE = MODS.indexOf('medicine'), M_LITERACY = MODS.indexOf('literacy')
const [FORAGER, HUNTER, FISHER, FARMER, HERDER] = (['forager', 'hunter', 'fisher', 'farmer', 'herder'] as const).map((o) => OCCUPATIONS.indexOf(o)) as [number, number, number, number, number]

// ───────── tables by age, built once from the constants above
const byAge = (fn: (years: number) => number): Float32Array => Float32Array.from({ length: MAX_AGE + 1 }, (_, y) => fn(y))
const CHILD_RISK = byAge((y) => (y < 1 || y >= 15 ? 0 : TUNE.childhood * exp(-TUNE.childhoodDecline * (y - 1)) + TUNE.childhoodFloor))
const AGE_RISK = byAge((y) => TUNE.ageing * exp(TUNE.ageingGrowth * y))
const LONGEVITY = Float32Array.from({ length: 256 }, (_, t) => exp((-TUNE.longevity * (t - 128)) / 127))
/** Best health a body can hold at each age. */
const HEALTH_CAP = byAge((y) => (y < 40 ? 1 : Math.max(0.35, 1 - 0.012 * (y - 40))))
/** Fertility by age of the mother, 1 = peak. */
const FECUNDITY = byAge((y) => (y < TUNE.menarche || y >= TUNE.menopause ? 0 : smoothstep(TUNE.menarche - 1, 20, y) * (1 - smoothstep(TUNE.decline, TUNE.menopause, y))))

interface Work { /** Accident risk against everyday life. */ risk: number; /** 0..1 time spent among wild animals. */ outdoors: number; cause: DeathCause; detail: string }
const EVERYDAY: Work = { risk: 1, outdoors: 0, cause: 'accident', detail: 'an accident' }
/** What each occupation of the day risks, by action code. */
const WORK: Work[] = ACTIONS.map((a) => {
  switch (a) {
    case 'hunt': return { risk: 2, outdoors: 1, cause: 'hunting accident', detail: 'a hunting accident' }
    case 'mine': return { risk: 4, outdoors: 0, cause: 'accident', detail: 'an accident in the mine' }
    case 'build': return { risk: 1.8, outdoors: 0, cause: 'accident', detail: 'an accident while building' }
    case 'fish': return { risk: 1.8, outdoors: 0.1, cause: 'drowning', detail: 'drowning while fishing' }
    case 'sail': return { risk: 5, outdoors: 0, cause: 'drowning', detail: 'drowning at sea' }
    case 'explore': case 'migrate': return { risk: 2, outdoors: 0.7, cause: 'accident', detail: 'an accident on the way through open country' }
    case 'forage': case 'herd': return { risk: 1.1, outdoors: 0.4, cause: 'accident', detail: a === 'herd' ? 'an accident while herding' : 'an accident while foraging' }
    default: return EVERYDAY
  }
})

/** What a place means for the bodies of its residents this season. */
interface Place {
  /** Multipliers on infant, child and maternal risk, on ageing, and on dying of an injury. */
  care: number; ageing: number; injury: number
  healing: number
  /** Seasons of nursing before a woman conceives again, and the effect of stores, harvest and shared land on conception. */
  nursing: number; prospects: number
  /** 0.7 in empty country, 1 among 150 people, up to 1.4 in the thick of a city: how strongly a full world is felt here. */
  closeness: number
  /** 0..1 how far medicine, city life and comfort make small families the choice. */
  planning: number
  /** Degrees C this season. */
  temperature: number
  /** 0..1 danger from wild animals. */
  wildlife: number
  /** What thin air and a heavy pull add to the risks of an unadapted body, and the skin tone that suits the sun here. */
  thinAir: number; heavy: number; skin: number
  /** What a hard winter, a hot season and lean fare add to the risks of an average body, and 0..1 how much milk there is. */
  winter: number; swelter: number; lean: number; milk: number
  hardship: number[]
}
const NOWHERE: Place = { care: 1, ageing: 1, injury: 1, healing: 1, nursing: TUNE.nursingForager, prospects: 1, closeness: 1, planning: 0, temperature: 18, wildlife: 0, thinAir: 0, heavy: 0, skin: 128, winter: 0, swelter: 0, lean: 0, milk: 0, hardship: [] }

/** Everyone living within about two days' walk of a settlement. */
function neighbourhood(w: World, s: Settlement): number {
  let people = 0
  for (const c of reach(w.planet.grid, s.cell, 2)) {
    const id = w.planet.settlementAt[c]!
    if (id) people += w.settlements.get(id)?.population ?? 0
  }
  return Math.max(people, s.population)
}
/** How many foragers the land and water within the same distance feed for long. */
function wildFare(w: World, s: Settlement): number {
  const p = w.planet
  let feeds = TUNE.wildGame * gameAt(w, s.cell, false) + TUNE.wildWater * gameAt(w, s.cell, true)
  for (const c of reach(p.grid, s.cell, 2)) if (p.water[c] === WATER_NONE) feeds += TUNE.wildLand * p.vegetation[c]! * clamp(0.35 + p.tempMean[c]! / 2200, 0.2, 1) * (1 - p.farmed[c]!)
  return Math.max(1, feeds)
}

function placeOf(ctx: SimContext, id: number): Place {
  const { w } = ctx
  const s = w.settlements.get(id)
  if (!s) return NOWHERE
  const medicine = Math.max(0.5, s.mods[M_MEDICINE]!), skill = Math.max(0, medicine - 1)
  const saved = 1 - 1 / (1 + TUNE.cure * skill * skill * skill)
  const fromLand = s.labor[FARMER]! + s.labor[HERDER]!
  const fed = fromLand + s.labor[FORAGER]! + s.labor[HUNTER]! + s.labor[FISHER]!
  const tilled = fed > 0 ? fromLand / fed : 0
  const weaning = clamp01(0.8 * tilled + (s.mobile ? 0 : 0.15) + (bitHas(s.known, TECH_INDEX.pottery) ? 0.15 : 0))
  const trail = !s.mobile ? 0 : s.destCell >= 0 ? 1 : clamp01(1 - (ctx.tick - (s.arrivedTick ?? s.foundedTick)) / 6)
  const city = s.kind === 'metropolis' || s.kind === 'city' ? 1 : s.kind === 'town' ? 0.5 : 0
  const around = neighbourhood(w, s)
  // Fields feed farmers wherever they are; only what is hunted and gathered has to be shared with the neighbours.
  const shared = tilled < 0.9 ? TUNE.shared * (1 - tilled) * (around / wildFare(w, s)) : 0
  // Raising children costs more where they go to school, live in towns and are expected to do well.
  const upbringing = 0.45 * clamp01(s.mods[M_LITERACY]!) + 0.3 * clamp01(s.prosperity) + 0.25 * city
  const temperature = w.planet.temp[s.cell]! / 100
  const diet = lerp(TUNE.lean, TUNE.rich, smoothstep(0.75, 1.4, s.foodSecurity))
  const hardship = ctx.signals.hardship.get(id)
  return {
    care: ((TUNE.filth - TUNE.cleanliness * clamp01(s.sanitation)) * TUNE.rich * (1 - saved)) / Math.min(1, medicine),
    ageing: 1 / (1 + TUNE.longLife * skill * skill),
    injury: 1 / (0.5 + 0.5 * medicine),
    healing: Math.min(2, 0.7 + 0.3 * medicine),
    nursing: lerp(TUNE.nursingForager + TUNE.nursingTrail * trail, TUNE.nursingFarmer, weaning),
    prospects: lerp(TUNE.scarce, 1, smoothstep(0.7, 1.6, s.foodSecurity)) / (1 + shared),
    closeness: 0.7 + (0.7 * around) / (around + 200),
    planning: (0.25 + 0.75 * saved) * clamp01(0.5 * saved + 0.5 * upbringing),
    temperature,
    wildlife: dangerAt(w, s.cell),
    thinAir: TUNE.thinAir * smoothstep(TUNE.thinAirFrom, TUNE.thinAirFull, altitude(w.planet, s.cell)), heavy: TUNE.heavy * Math.max(0, w.rules.gravity / HOME_GRAVITY - 1), skin: suitedSkin(w.planet.grid.lat[s.cell]!),
    winter: TUNE.winter * clamp01((8 - temperature) / 23),
    // Dry heat wears people down too, but only from about 28 degrees.
    swelter: TUNE.wetHeat * Math.max(clamp01((temperature - 18) / 10) * clamp01((w.planet.moisture[s.cell]! - 0.25) / 0.4), smoothstep(28, 38, temperature)),
    lean: diet / TUNE.rich - 1, milk: Math.min(1, s.stock[LIVESTOCK]! / Math.max(1, s.population)),
    hardship: hardship ? [hardship] : [],
  }
}

/** What the season and the year's food add to this body's risk of falling ill, as a factor. The same winter, heat or lean year spares those whose genes suit it and weighs several times more on others. */
function hardshipOf(w: World, place: Place, row: number): number {
  const season = 1 + (place.winter > 0 ? place.winter * burden(coldTolerance(w, row)) : 0) + (place.swelter > 0 ? place.swelter * burden(heatTolerance(w, row)) : 0)
  return place.lean > 0 ? season * (1 + place.lean * burden(famineResistance(w, row))) : season
}

const lack = (need: number, enough: number): number => (need >= enough ? 0 : 1 - need / enough)

// ───────── bodies
/** Risk multiplier for a small child from who is there to look after it. */
function careOf(ctx: SimContext, row: number): number {
  const p = ctx.w.people
  const mother = p.row(p.mother[row]!)
  if (mother >= 0 && !p.dead[mother] && p.settlement[mother] === p.settlement[row]) return 1
  return guardianOf(ctx, row) >= 0 ? TUNE.motherless : TUNE.alone
}

/** Order of the entries in the risk buffer. */
const DANGERS = ['starvation', 'thirst', 'exposure', 'heat', 'infancy', 'illness', 'old age', 'accident'] as const
const STARVATION = 0, THIRST = 1, EXPOSURE = 2, HEAT = 3, INFANCY = 4, ILLNESS = 5, OLD_AGE = 6, ACCIDENT = 7

/** One season in one body: health moves, then a single roll decides whether any danger kills. Returns false on death. */
function live(ctx: SimContext, place: Place, row: number, age: number, germs: number, rng: Rng, risk: Float64Array): boolean {
  const { w } = ctx
  const p = w.people
  const years = Math.min(MAX_AGE, age >> 2)
  const need = row * N_NEEDS
  let hunger = lack(p.needs[need + FOOD]!, TUNE.hungry), cold = 0, heat = 0
  const thirst = lack(p.needs[need + WATER]!, TUNE.thirsty)
  if (hunger > 0) hunger /= famineResistance(w, row)
  if (place.temperature < TUNE.coldBelow) {
    cold = lack(p.needs[need + WARMTH]!, TUNE.chilled)
    if (cold > 0) cold /= coldTolerance(w, row)
  } else if (place.temperature > TUNE.heatAbove) heat = clamp01((place.temperature - TUNE.heatAbove) / 12) / heatTolerance(w, row)

  const weak = years < 3 || years >= 65 ? 1.7 : 1
  const cap = HEALTH_CAP[years]!
  let health = p.health[row]!
  if (health <= 0) health = 0
  else if (health > cap) health += (cap - health) * 0.2
  else if (p.infection[row] === 0) health += (cap - health) * TUNE.recovery * place.healing * (1 - Math.min(1, hunger + thirst))
  health = clamp01(health - weak * (hunger * TUNE.harm[0]! + thirst * TUNE.harm[1]! + cold * TUNE.harm[2]! + heat * TUNE.harm[3]!))
  p.health[row] = health

  const frail = 1 + 2.5 * Math.max(0, 0.75 - health)
  let load = 1
  if (place.thinAir > 0) load += place.thinAir * burden(altitudeTolerance(w, row))
  if (place.heavy > 0) load += place.heavy / gravityTolerance(w, row)
  const care = place.care * frail * load * hardshipOf(w, place, row)
  risk[STARVATION] = TUNE.starvation * hunger * hunger * (1.05 - health) * weak
  risk[THIRST] = TUNE.thirst * thirst * thirst * thirst * weak * frail
  risk[EXPOSURE] = TUNE.exposure * cold * cold * weak * frail
  risk[HEAT] = TUNE.heat * heat * heat * (1 + 2 * thirst) * weak * frail
  risk[INFANCY] = 0
  if (years < 15) {
    const upkeep = (care * germs * (years < 8 ? careOf(ctx, row) : 1)) / infectionResistance(w, row)
    // Babies are born after this check, so the first season of life is the one that ends at age 1.
    if (age <= YEAR) risk[INFANCY] = TUNE.infancy[Math.max(0, age - 1)]! * upkeep
    const milk = place.milk > 0 && years >= 2 ? 1 - TUNE.milk * place.milk * milkUse(w, row) : 1
    risk[ILLNESS] = CHILD_RISK[years]! * upkeep * milk * (1 + TUNE.sun * sunMismatch(w, row, place.skin))
  } else risk[ILLNESS] = TUNE.background * care
  risk[OLD_AGE] = AGE_RISK[years]! * LONGEVITY[p.traits[row * N_TRAITS + T_LONGEVITY]!]! * place.ageing * frail * (1 + 0.5 * (load - 1))
  const work = WORK[p.action[row]!] ?? EVERYDAY
  const recklessness = 0.5 + p.personality[row * N_PERSONALITY + RISK_TOLERANCE]! / 255
  const animals = TUNE.wildlife * work.outdoors * place.wildlife * recklessness * place.injury
  risk[ACCIDENT] = TUNE.accident * work.risk * place.injury * recklessness * (w.rules.gravity / 9.81) * (years > 60 ? 1.6 : 1) + animals

  let total = 0
  for (let k = 0; k < risk.length; k++) total += risk[k]!
  total *= w.config.rates.mortality
  const roll = rng.next()
  // The chance never exceeds rate x dt, so the exponential is needed only for the few who are in danger.
  if (health > 0 && (roll >= total * ctx.dt || roll >= rateToChance(total, ctx.dt))) return true

  if (health <= 0 && p.infection[row] !== 0) { ctx.kill(row, 'illness', { causes: place.hardship }); return false }
  const danger = rng.weighted(risk)
  if (danger <= HEAT) ctx.kill(row, DANGERS[danger]!, { causes: place.hardship })
  else if (danger === ACCIDENT) {
    if (rng.chance(animals / risk[ACCIDENT]!)) ctx.kill(row, work.cause === 'hunting accident' ? work.cause : 'accident', { detail: 'attacked by a wild animal' })
    else ctx.kill(row, work.cause, { detail: work.detail })
  } else if (danger === INFANCY) ctx.kill(row, 'infancy', { detail: 'weakness in the first year of life' })
  else if (danger === OLD_AGE && years >= 55) ctx.kill(row, 'old age')
  else ctx.kill(row, 'illness', { detail: years < 15 ? 'a childhood illness' : years < 55 ? 'a sudden illness' : 'an illness' })
  return false
}

/** One year of growing up: a child takes after the parent it follows, less so when hungry. Genetics stunts its height. */
function learnFromParent(ctx: SimContext, row: number): void {
  const p = ctx.w.people
  const mother = p.row(p.mother[row]!), father = p.row(p.father[row]!)
  const [first, second] = p.sex[row] === 0 ? [mother, father] : [father, mother]
  const teacher = first >= 0 && !p.dead[first] ? first : second >= 0 && !p.dead[second] ? second : guardianOf(ctx, row)
  if (teacher < 0) return
  const share = 0.07 * (0.6 + (0.8 * p.traits[row * N_TRAITS + T_COGNITION]!) / 255) * Math.min(1, p.needs[row * N_NEEDS + FOOD]! / TUNE.fullFood)
  for (let k = 0; k < N_SKILLS; k++) {
    const gap = p.skills[teacher * N_SKILLS + k]! - p.skills[row * N_SKILLS + k]!
    if (gap > 4) p.skills[row * N_SKILLS + k]! += Math.max(1, Math.round(gap * share))
  }
}

// ───────── parenthood
const NOT_NURSING = 255
interface Mothers {
  /** Age in seasons of each woman's youngest living child, or NOT_NURSING. A baby's death ends nursing, so the next comes sooner. */
  nursed: Uint8Array
  /** Women of childbearing age, each counted by her fertility. */
  fertile: number
}
function countMothers(ctx: SimContext): Mothers {
  const p = ctx.w.people
  const nursed = new Uint8Array(p.count).fill(NOT_NURSING)
  let fertile = 0
  for (let r = 0; r < p.count; r++) {
    if (p.dead[r]) continue
    const age = ctx.tick - p.bornTick[r]!
    if (age > 16) {
      if (p.sex[r] === 0 && age < TUNE.menopause * YEAR) fertile += FECUNDITY[age >> 2]!
      continue
    }
    const mother = p.row(p.mother[r]!)
    if (mother >= 0 && age < nursed[mother]!) nursed[mother] = age
  }
  return { nursed, fertile }
}

/** Chance that this woman conceives this season with this man. `room` is what the workload governor leaves of it. */
function conceptionChance(ctx: SimContext, place: Place, row: number, years: number, nursed: number, father: number, room: number): number {
  const p = ctx.w.people
  let chance = room * TUNE.conception * FECUNDITY[years]! * place.prospects
  if (nursed < place.nursing) {
    const weaned = Math.max(0, nursed - 1) / place.nursing
    chance *= weaned * weaned * weaned
  }
  chance *= smoothstep(TUNE.leanFood, TUNE.fullFood, p.needs[row * N_NEEDS + FOOD]!) * smoothstep(0.2, 0.7, p.health[row]!) * (1 - 0.3 * p.stress[row]!)
  chance *= 0.75 + p.traits[row * N_TRAITS + T_FERTILITY]! / 512
  // Couples who plan stop once they have the children they want.
  const planning = clamp01(place.planning * (p.flags[row]! & FLAG.literate ? 1.15 : 0.8))
  if (planning > 0) {
    // Where homes are short they settle for fewer; a mere delay would hardly change how many they have.
    const wanted = lerp(TUNE.wantedMost, TUNE.wantedLeast, planning) * (0.4 + 0.6 * Math.min(1.2, room))
    chance *= 1 - TUNE.planning * Math.min(1, 2 * planning) * smoothstep(wanted - 1, wanted + 0.3, p.children[row]!)
  }

  chance *= desire(ctx.w, row, father)
  const his = Math.min(MAX_AGE, (ctx.tick - p.bornTick[father]!) >> 2)
  chance *= clamp01(1 - (his - 50) / 40) * smoothstep(0.1, 0.5, p.health[father]!)
  if (p.army[father] !== 0) chance *= 0.3
  else if (p.settlement[father] !== p.settlement[row]) chance *= 0.1
  return chance
}

const fertile = (flags: number): boolean => (flags & FLAG.sterile) === 0

/** Pregnancy, loss and conception for one woman of childbearing age. Women due this season are added to `due`. */
function motherhood(ctx: SimContext, place: Place, row: number, years: number, nursed: number, room: number, rng: Rng, due: number[]): void {
  const p = ctx.w.people
  if (p.dueTick[row]! >= 0) {
    if (p.dueTick[row]! <= ctx.tick) due.push(row)
    else if (p.health[row]! < 0.3 || p.needs[row * N_NEEDS + FOOD]! < TUNE.leanFood / 2) {
      if (rng.chance(0.3)) { p.dueTick[row] = -1; p.unbornFather[row] = 0 }
    }
    return
  }
  if (FECUNDITY[years] === 0 || !fertile(p.flags[row]!)) return
  let father = p.row(p.spouse[row]!)
  let access = ctx.w.config.rates.fertility
  if (father < 0) { father = loverOf(ctx, row); access *= 0.65 }
  if (father < 0 || p.dead[father] || p.sex[father] === p.sex[row] || !fertile(p.flags[father]!) || isAloft(ctx.w, p.id[row]!) || isAloft(ctx.w, p.id[father]!)) return
  if (!rng.chance(access * conceptionChance(ctx, place, row, years, nursed, father, room))) return
  p.dueTick[row] = ctx.tick + TUNE.gestation
  p.unbornFather[row] = p.id[father]!
}

const ORDINALS = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'] as const

/** A birth: usually one child, sometimes twins, sometimes none who live; the mother may die of it. */
function deliver(ctx: SimContext, place: Place, mother: number, rng: Rng): void {
  const { w } = ctx
  const p = w.people
  const fatherId = p.unbornFather[mother]!, motherId = p.id[mother]!
  p.dueTick[mother] = -1
  p.unbornFather[mother] = 0
  const years = p.ageYears(mother, ctx.tick)
  const danger = place.care * hardshipOf(w, place, mother) * (1 + 2.5 * Math.max(0, 0.75 - p.health[mother]!)) * w.config.rates.mortality
  const motherDies = rng.chance(Math.min(0.5, TUNE.maternal * danger * (years < 18 || years > 37 ? 1.7 : 1)))
  const children = rng.chance(TUNE.twins) ? 2 : 1
  const father = p.row(fatherId)
  const fatherLives = father >= 0 && !p.dead[father]
  const herName = p.fullName(mother)
  const hisName = father >= 0 ? p.fullName(father) : ''
  const s = w.settlements.must(p.settlement[mother]!)
  let firstBirth = 0
  for (let i = 0; i < children; i++) {
    if (rng.chance(Math.min(0.5, TUNE.stillbirth * danger))) continue
    const child = spawnPerson(w, rng, { settlementId: s.id, ageYears: 0, mother: motherId, father: fatherId, as: 'birth' })
    const id = p.id[child]!
    p.remember(mother, 'birth_of_child', 60, ctx.tick, id)
    if (fatherLives) p.remember(father, 'birth_of_child', 55, ctx.tick, id)
    const nth = ORDINALS[p.children[mother]!]
    const event = ctx.emit({
      type: 'birth', importance: 0, title: `${p.fullName(child)} was born`,
      description: `${p.fullName(child)} was born in ${s.name}${nth ? `, the ${nth} child of ${herName}` : `, a child of ${herName}`}${hisName ? `. The father is ${hisName}` : ''}${hisName && !fatherLives ? ', who died this season' : ''}.`,
      cause: hisName ? `${herName} and ${hisName} conceived a child three seasons earlier.` : `${herName} was expecting the child of a man who died before the birth.`,
      cell: s.cell, people: [id, motherId, fatherId], settlements: [s.id], civs: [s.civId], consequences: motherDies ? [`${herName} did not survive the birth.`] : [],
    })
    firstBirth ||= event
  }
  if (motherDies) ctx.kill(mother, 'childbirth', { causes: firstBirth ? [firstBirth, ...place.hardship] : place.hardship })
}

// ───────── the season
/** The workload governor: how far the world is past the point where room runs short, and births per fertile woman against a population at rest. */
function crowding(ctx: SimContext, fertile: number): { excess: number; turn: number } {
  const n = ctx.w.people.count
  const excess = Math.max(0, n / Math.max(1, ctx.w.config.maxPopulation) - TUNE.crowdStart)
  return { excess, turn: lerp(1, clamp((TUNE.settled * n) / Math.max(1, fertile), 0.5, 2), Math.min(1, excess / 0.15)) }
}

/** Everyday germs keep pace with their hosts, so inherited immunity helps a child only as far as it beats what is usual. */
const commonGerms = (ctx: SimContext): number => clamp(1 + (0.7 * ((ctx.w.genetics.traitMeans[T_IMMUNITY] || 128) - 128)) / 127, 0.7, 1.4)

function run(ctx: SimContext): void {
  const { w, tick } = ctx
  const p = w.people
  const rng = ctx.rng('lifecycle')
  const places: Place[] = []
  const singles: Singles = { women: [], men: [] }
  const { nursed, fertile } = countMothers(ctx)
  const { excess, turn } = crowding(ctx, fertile)
  const germs = commonGerms(ctx)
  const risk = new Float64Array(DANGERS.length)
  const due: number[] = []
  const n = p.count

  for (let row = 0; row < n; row++) {
    if (p.dead[row]) continue
    const home = p.settlement[row]!
    const place = (places[home] ??= placeOf(ctx, home))
    const age = Math.max(0, tick - p.bornTick[row]!)
    if (!live(ctx, place, row, age, germs, rng, risk)) continue
    const birthday = age % YEAR === 0
    if (age < CHILD_END) {
      if (birthday && age >= 5 * YEAR) learnFromParent(ctx, row)
      if ((birthday || age < 2 * YEAR) && careOf(ctx, row) === TUNE.alone) findGuardian(ctx, row)
      continue
    }
    const years = age >> 2
    if (p.sex[row] === 0) {
      if (years < 50) motherhood(ctx, place, row, years, nursed[row]!, excess > 0 ? turn * exp(-TUNE.crowdSteep * place.closeness * excess) : 1, rng, due)
      if (birthday && p.spouse[row] !== 0) reviewMarriage(ctx, rng, row)
    }
    if (birthday) feud(ctx, rng, row)
    if (p.spouse[row] === 0) ((p.sex[row] === 0 ? singles.women : singles.men)[home] ??= []).push(row)
  }
  // Births come after the sweep over bodies because a new person may reallocate the columns.
  for (const row of due) if (!p.dead[row]) deliver(ctx, (places[p.settlement[row]!] ??= placeOf(ctx, p.settlement[row]!)), row, rng)
  courtship(ctx, rng, singles, (id) => places[id]?.planning ?? 0)
}

export const lifecycleSystem: System = { name: 'lifecycle', run }
