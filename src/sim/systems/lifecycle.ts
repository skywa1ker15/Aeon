/**
 * The human life course: birth, growth, courtship, parenthood, ageing and death.
 * People are born in lifecycle-spawn.ts and form ties in lifecycle-bonds.ts; this file runs their bodies.
 */
import { ACTIONS, FLAG, MODS, N_NEEDS, N_PERSONALITY, N_SKILLS, N_TRAITS, NEEDS, OCCUPATIONS, PERSONALITY, TECH_INDEX, TRAITS } from '../constants.ts'
import type { DeathCause } from '../constants.ts'
import { bitHas } from '../core/bitset.ts'
import { clamp, clamp01, exp, lerp, rateToChance, smoothstep } from '../core/dmath.ts'
import type { Rng } from '../core/rng.ts'
import type { SimContext, System } from '../types.ts'
import { dangerAt } from './ecology.ts'
import { coldTolerance, famineResistance, heatTolerance, infectionResistance } from './genetics.ts'
import { courtship, feud, findGuardian, guardianOf, loverOf, reviewMarriage } from './lifecycle-bonds.ts'
import type { Singles } from './lifecycle-bonds.ts'
import { spawnPerson } from './lifecycle-spawn.ts'

export { marry, separate } from './lifecycle-bonds.ts'
export { descentRule, spawnPerson } from './lifecycle-spawn.ts'
export type { Descent, SpawnOptions } from './lifecycle-spawn.ts'

/**
 * Calibration. Rates are yearly hazards for an average, well-fed person without medicine; specific diseases, hunger,
 * war and disasters come on top. This system alone gives about 35 percent child mortality, a life expectancy at birth
 * near 38, 4.0 to 4.6 births per forager woman 3.5 years apart and 5 per farmer woman 2.75 years apart. In the whole
 * engine foragers then grow by 0.2 to 0.5 percent a year while they spread, early farmers by up to 0.9.
 */
export const TUNE = {
  // Death
  /** First year of life, by season. */
  infancy: [0.52, 0.21, 0.15, 0.12],
  /** Common childhood illness from age 1: start, decline per year, floor. */
  childhood: 0.058, childhoodDecline: 0.33, childhoodFloor: 0.0025,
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
  conception: 0.28,
  /** Share of that chance in a place whose food will not last the year, and with plenty in reach: empty land and good years bring more children. */
  scarce: 0.68, plenty: 0.92,
  /** Seasons for which breastfeeding holds back conception: foragers, and farmers with porridge and milk for weaning. */
  nursingForager: 9.5, nursingFarmer: 4.5,
  gestation: 3,
  /** Fecundity falls between these food need values. */
  leanFood: 60, fullFood: 190,
  /** Largest cut in births by couples who plan their family, reached between these numbers of children. Keeps modern births a little above replacement. */
  planning: 0.97, planFrom: 0.5, planTo: 3,
  /**
   * Workload governor. Above `crowdStart` x config.maxPopulation births fall, by `crowdCut` at `crowdFull` and beyond.
   * Nobody is removed: a crowded world simply has fewer children than deaths. Behaviour raises stress over the same range.
   */
  crowdStart: 0.8, crowdFull: 1.1, crowdCut: 0.96,
}

const YEAR = 4, MAX_AGE = 130, CHILD_END = 14 * YEAR
const FOOD = NEEDS.indexOf('food'), WATER = NEEDS.indexOf('water'), WARMTH = NEEDS.indexOf('warmth')
const T_COGNITION = TRAITS.indexOf('cognition'), T_FERTILITY = TRAITS.indexOf('fertility'), T_LONGEVITY = TRAITS.indexOf('longevity'), T_IMMUNITY = TRAITS.indexOf('immunity')
const RISK_TOLERANCE = PERSONALITY.indexOf('risk_tolerance')
const M_MEDICINE = MODS.indexOf('medicine')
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
  /** Seasons of nursing before a woman conceives again, and the effect of the year's food prospects on conception. */
  nursing: number; prospects: number
  /** 0..1 how far medicine, city life and comfort make small families the choice. */
  planning: number
  /** Degrees C this season. */
  temperature: number
  /** 0..1 danger from wild animals. */
  wildlife: number
  hardship: number[]
}
function placeOf(ctx: SimContext, id: number): Place {
  const { w } = ctx
  const s = w.settlements.get(id)
  if (!s) return { care: 1, ageing: 1, injury: 1, healing: 1, nursing: TUNE.nursingForager, prospects: 1, planning: 0, temperature: 18, wildlife: 0, hardship: [] }
  const medicine = Math.max(0.5, s.mods[M_MEDICINE]!)
  const saved = clamp01((1 - 1 / medicine) / 0.75)
  const fromLand = s.labor[FARMER]! + s.labor[HERDER]!
  const fed = fromLand + s.labor[FORAGER]! + s.labor[HUNTER]! + s.labor[FISHER]!
  const weaning = clamp01((fed > 0 ? 0.8 * (fromLand / fed) : 0) + (s.mobile ? 0 : 0.15) + (bitHas(s.known, TECH_INDEX.pottery) ? 0.15 : 0))
  const city = s.kind === 'metropolis' || s.kind === 'city' ? 1 : s.kind === 'town' ? 0.5 : 0
  const hardship = ctx.signals.hardship.get(id)
  return {
    care: (1.65 - clamp01(s.sanitation)) / (medicine * Math.sqrt(medicine)),
    ageing: 1 / (1 + 0.9 * Math.max(0, medicine - 1)),
    injury: 1 / (0.5 + 0.5 * medicine),
    healing: Math.min(2, 0.7 + 0.3 * medicine),
    nursing: lerp(TUNE.nursingForager, TUNE.nursingFarmer, weaning),
    prospects: lerp(TUNE.scarce, TUNE.plenty, smoothstep(0.8, 1.8, s.foodSecurity)),
    planning: (0.2 + 0.8 * saved) * clamp01(0.4 * saved + 0.2 * city + 0.3 * clamp01(s.prosperity)),
    temperature: w.planet.temp[s.cell]! / 100,
    wildlife: dangerAt(w, s.cell),
    hardship: hardship ? [hardship] : [],
  }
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
  const care = place.care * frail
  risk[STARVATION] = TUNE.starvation * hunger * hunger * (1.05 - health) * weak
  risk[THIRST] = TUNE.thirst * thirst * thirst * thirst * weak * frail
  risk[EXPOSURE] = TUNE.exposure * cold * cold * weak * frail
  risk[HEAT] = TUNE.heat * heat * heat * (1 + 2 * thirst) * weak * frail
  risk[INFANCY] = 0
  if (years < 15) {
    const upkeep = (care * germs * (years < 8 ? careOf(ctx, row) : 1)) / infectionResistance(w, row)
    // Babies are born after this check, so the first season of life is the one that ends at age 1.
    if (age <= YEAR) risk[INFANCY] = TUNE.infancy[Math.max(0, age - 1)]! * upkeep
    risk[ILLNESS] = CHILD_RISK[years]! * upkeep
  } else risk[ILLNESS] = TUNE.background * care
  risk[OLD_AGE] = AGE_RISK[years]! * LONGEVITY[p.traits[row * N_TRAITS + T_LONGEVITY]!]! * place.ageing * frail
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
/** Age in seasons of each woman's youngest living child, or NOT_NURSING. A baby's death ends nursing, so the next comes sooner. */
function nursingAges(ctx: SimContext): Uint8Array {
  const p = ctx.w.people
  const out = new Uint8Array(p.count).fill(NOT_NURSING)
  for (let r = 0; r < p.count; r++) {
    const age = ctx.tick - p.bornTick[r]!
    if (age > 16 || p.dead[r]) continue
    const mother = p.row(p.mother[r]!)
    if (mother >= 0 && age < out[mother]!) out[mother] = age
  }
  return out
}

/** Chance that this woman conceives this season with this man. */
function conceptionChance(ctx: SimContext, place: Place, row: number, years: number, nursed: number, father: number): number {
  const p = ctx.w.people
  let chance = TUNE.conception * FECUNDITY[years]! * place.prospects
  if (nursed < place.nursing) {
    const weaned = Math.max(0, nursed - 1) / place.nursing
    chance *= weaned * weaned * weaned
  }
  chance *= smoothstep(TUNE.leanFood, TUNE.fullFood, p.needs[row * N_NEEDS + FOOD]!) * smoothstep(0.2, 0.7, p.health[row]!) * (1 - 0.3 * p.stress[row]!)
  chance *= 0.75 + p.traits[row * N_TRAITS + T_FERTILITY]! / 512
  // Couples who plan stop once they have the children they want.
  const planning = clamp01(place.planning * (p.flags[row]! & FLAG.literate ? 1.3 : 0.9))
  chance *= 1 - TUNE.planning * planning * smoothstep(TUNE.planFrom, TUNE.planTo, p.children[row]!)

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
  let access = room * ctx.w.config.rates.fertility
  if (father < 0) { father = loverOf(ctx, row); access *= 0.4 }
  if (father < 0 || p.dead[father] || p.sex[father] === p.sex[row] || !fertile(p.flags[father]!)) return
  if (!rng.chance(access * conceptionChance(ctx, place, row, years, nursed, father))) return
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
  const danger = place.care * (1 + 2.5 * Math.max(0, 0.75 - p.health[mother]!)) * w.config.rates.mortality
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
/** 0 while the world has room .. 1 when it holds as many people as the engine can carry. */
const crowding = (ctx: SimContext): number => smoothstep(TUNE.crowdStart, TUNE.crowdFull, ctx.w.people.count / Math.max(1, ctx.w.config.maxPopulation))

/** Everyday germs keep pace with their hosts, so inherited immunity helps a child only as far as it beats what is usual. */
const commonGerms = (ctx: SimContext): number => clamp(1 + (0.7 * ((ctx.w.genetics.traitMeans[T_IMMUNITY] || 128) - 128)) / 127, 0.7, 1.4)

function run(ctx: SimContext): void {
  const { w, tick } = ctx
  const p = w.people
  const rng = ctx.rng('lifecycle')
  const places: Place[] = []
  const singles: Singles = { women: [], men: [] }
  const nursed = nursingAges(ctx)
  const crowded = crowding(ctx)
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
      if (years < 50) motherhood(ctx, place, row, years, nursed[row]!, 1 - TUNE.crowdCut * crowded, rng, due)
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
