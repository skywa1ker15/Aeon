/** People changing homes: families and single adults looking for a better life, and groups fleeing trouble. */
import { MODS, N_PERSONALITY, N_RELATIONS, PERSONALITY, SETTLEMENT_KINDS } from '../constants.ts'
import { clamp, clamp01, rateToChance } from '../core/dmath.ts'
import { cellSizeKm } from '../core/geo.ts'
import type { Rng } from '../core/rng.ts'
import type { Settlement, SimContext, World } from '../types.ts'
import { addStock, takeStock } from './economy.ts'
import { knows } from './exploration.ts'
import { cultureDistance } from './culture.ts'
import { speechBarrier } from './language.ts'
import { bound, DEPENDENT_AGE, eventTitle, foundSettlement, household, households, kmText, people, relocate } from './settlements-records.ts'
import { atWar, bandValue, has, inContact, reachKm, searchAround, siteScore, walkKm } from './settlements-sites.ts'
import type { Scratch } from './settlements-sites.ts'
import { openings, squeeze } from './settlements-size.ts'
import { colonySite, MIN_GROUP } from './settlements-roaming.ts'

const RISK = PERSONALITY.indexOf('risk_tolerance'), ADAPT = PERSONALITY.indexOf('adaptability'), CURIOUS = PERSONALITY.indexOf('curiosity')
const LAND_TRAVEL = MODS.indexOf('land_travel')

export interface Push { hunger: number; thirst: number; danger: number; crowding: number; oppression: number; eventId: number }

/** Everything that drives people out of a settlement now, 0..1 each: what other systems reported plus lasting conditions. */
export function pushOf(ctx: SimContext, x: Scratch, s: Settlement): Push {
  const f = ctx.signals.pushFactors.get(s.id)
  const civ = ctx.w.civs.get(s.civId)
  const rule = (s.occupierId && s.occupierId !== s.civId ? 0.35 : 0) + (civ ? 0.6 * Math.max(0, civ.government.taxRate - 0.2) + 0.3 * Math.max(0, 0.45 - civ.government.legitimacy) : 0)
  return {
    hunger: clamp01(Math.max(f?.hunger ?? 0, 1.1 * (0.92 - s.foodSecurity))), thirst: clamp01(1.5 * (0.8 - s.waterSecurity)), danger: clamp01((f?.danger ?? 0) + (s.besiegedBy ? 0.3 : 0)),
    crowding: clamp01(Math.max(f?.crowding ?? 0, s.mobile ? 0 : 0.7 * (0.85 - s.housing), s.mobile ? 0 : 0.5 * squeeze(ctx, x, s))), oppression: clamp01(Math.max(f?.oppression ?? 0, rule + 0.5 * Math.max(0, s.unrest - 0.5))),
    eventId: ctx.signals.hardship.get(s.id) ?? f?.eventId ?? 0,
  }
}

/** People enough for work parties, marriages and help in a bad year. */
const GOOD_COMPANY = 50
/** How good life looks in a settlement, about 0..1.3. */
function appeal(ctx: SimContext, x: Scratch, s: Settlement): number {
  let a = x.appeal.get(s.id)
  if (a === undefined) x.appeal.set(s.id, a = judge(ctx, x, s))
  return a
}
function judge(ctx: SimContext, x: Scratch, s: Settlement): number {
  const p = pushOf(ctx, x, s)
  return 0.42 * Math.min(1.25, s.foodSecurity) + 0.16 * s.housing + 0.2 * s.prosperity + 0.42 * openings(ctx, x, s) + 0.05 * Math.min(1, s.population / GOOD_COMPANY) + 0.02 * SETTLEMENT_KINDS.indexOf(s.kind) - 0.22 * s.unrest - 0.5 * p.danger - 0.3 * p.oppression - 0.25 * p.crowding - 0.25 * p.thirst
}

interface Option { t: Settlement; gain: number; km: number; /** The same distance in kilometres of ordinary country. */ way: number }
/** Places within reach that people here know about, best first. */
function options(ctx: SimContext, x: Scratch, s: Settlement, most: number, maxKm = reachKm(ctx.w, s)): Option[] {
  const { w } = ctx
  const home = appeal(ctx, x, s)
  const { pos } = w.planet.grid, at = s.cell * 3, px = pos[at]!, py = pos[at + 1]!, pz = pos[at + 2]!
  const best = (a: Option, b: Option): number => b.gain - a.gain || a.t.id - b.t.id
  const hopes: (Option & { far: number })[] = []
  for (const t of x.list) {
    const c = t.cell * 3, dx = pos[c]! - px, dy = pos[c + 1]! - py, dz = pos[c + 2]! - pz
    const km = Math.sqrt(dx * dx + dy * dy + dz * dz) * w.planet.radiusKm, far = s.civId && s.civId === t.civId ? 1.6 * maxKm : maxKm
    if (km > far || t.id === s.id || t.endedTick >= 0 || t.besiegedBy || t.population === 0 || !inContact(w, s, t) || (x.wars.length > 0 && atWar(w, s.civId, t.civId))) continue
    const gain = appeal(ctx, x, t) - home - 0.22 * (km / far) - 0.16 * speechBarrier(w, s, t) - 0.12 * cultureDistance(w, s.cultureId, t.cultureId) - (s.civId !== t.civId ? 0.05 : 0)
    hopes.push({ t, gain, km, way: km, far })
  }
  // The ground between can only make a place less attractive, so it is looked at from the best place down until enough are certain.
  const sure: Option[] = []
  for (const o of hopes.sort(best)) {
    if (sure.length >= most && o.gain <= sure[most - 1]!.gain) break
    const way = walkKm(w, s, o.t.cell)
    if (way > o.far) continue
    sure.push({ t: o.t, km: o.km, way, gain: o.gain - (0.22 * (way - o.km)) / o.far })
    sure.sort(best)
  }
  return sure.slice(0, most)
}

/** Number of close kin and friends a person has in a settlement. */
function kinIn(w: World, row: number, settlementId: number): number {
  const p = w.people
  let n = 0
  const check = (id: number): void => { const r = id ? p.row(id) : -1; if (r >= 0 && !p.dead[r] && p.settlement[r] === settlementId) n++ }
  check(p.mother[row]!)
  check(p.father[row]!)
  for (let i = 0; i < N_RELATIONS; i++) if (p.relAffinity[row * N_RELATIONS + i]! > 20) check(p.relId[row * N_RELATIONS + i]!)
  return n
}

/** Yearly: some households weigh their life here against the places they know, and the bold ones go. */
export function migrate(ctx: SimContext, x: Scratch, s: Settlement, rng: Rng): number {
  const { w } = ctx
  if (s.population < 8 || s.besiegedBy) return 0
  const choice = options(ctx, x, s, 5)
  if (choice.length === 0) return 0
  const p = w.people
  const push = pushOf(ctx, x, s)
  const top = choice[0]!.gain
  // About 0.4 percent of adults consider moving in a quiet year, 2 to 3 percent when life elsewhere is plainly better.
  const rate = (0.004 + 0.06 * clamp01(top) + 0.05 * (push.crowding + push.oppression) + 0.06 * (push.hunger + push.thirst)) * w.config.rates.migration * (s.mobile ? 0.6 : 1)
  const residents = ctx.residents(s.id)
  let moved = 0
  for (let i = rng.poisson(residents.length * 0.6 * rate); i > 0; i--) {
    const row = rng.pick(residents)
    if (p.settlement[row] !== s.id || p.dead[row] || bound(w, row)) continue
    const age = p.ageYears(row, ctx.tick)
    if (age < DEPENDENT_AGE + 1 || !rng.chance(boldness(w, row, age))) continue
    const t = pickHome(w, row, choice, rng)
    if (!t) continue
    const family = household(w, row, residents, ctx.tick)
    if (family.some((r) => bound(w, r)) || s.population - family.length < 6) continue
    moved += relocate(ctx, family, s, t, 'migration', top > 0.1 ? 12 : -8, push.eventId)
  }
  return moved + marryOut(ctx, s, choice, residents, rng)
}

const boldness = (w: World, row: number, age: number): number => {
  const p = w.people, at = row * N_PERSONALITY
  const nature = (p.personality[at + RISK]! + p.personality[at + ADAPT]! + p.personality[at + CURIOUS]!) / 382
  return clamp(nature * (age < 30 ? 1 : age < 45 ? 0.6 : 0.3) * (1 + 0.5 * p.stress[row]!), 0, 1)
}
function pickHome(w: World, row: number, choice: readonly Option[], rng: Rng): Settlement | null {
  const weights = choice.map((o) => Math.max(0, o.gain + 0.08) + 0.12 * Math.min(3, kinIn(w, row, o.t.id)))
  const i = rng.weighted(weights)
  return i < 0 ? null : choice[i]!.t
}

/** Small communities exchange marriage partners: single adults without a match at home join a neighbour who has one. Separated spouses reunite. */
function marryOut(ctx: SimContext, s: Settlement, choice: readonly Option[], residents: readonly number[], rng: Rng): number {
  const { w } = ctx
  const p = w.people
  const single = (r: number): boolean => p.spouse[r] === 0 && !p.dead[r]
  const seekers: number[] = []
  let moved = 0
  for (const r of residents) {
    if (p.settlement[r] !== s.id || bound(w, r)) continue
    const mate = p.row(p.spouse[r]!)
    if (mate >= 0 && !p.dead[mate] && p.settlement[mate] !== s.id && p.id[r]! > p.spouse[r]!) {
      // One of a separated couple follows the other, children in hand.
      const t = w.settlements.get(p.settlement[mate]!)
      if (t && t.endedTick < 0 && !t.besiegedBy && !atWar(w, s.civId, t.civId) && s.population > 6 && rng.chance(0.6)) moved += relocate(ctx, household(w, r, residents, ctx.tick), s, t, 'journey', 25)
      continue
    }
    if (s.population > 160 || !single(r)) continue
    const age = p.ageYears(r, ctx.tick)
    if (age >= 17 && age <= 36) seekers.push(r)
  }
  if (seekers.length === 0 || choice.length === 0) return moved
  const unrelated = (a: number, b: number): boolean => (p.mother[a] === 0 || p.mother[a] !== p.mother[b]) && (p.father[a] === 0 || p.father[a] !== p.father[b]) && p.mother[a] !== p.id[b] && p.father[a] !== p.id[b] && p.mother[b] !== p.id[a] && p.father[b] !== p.id[a]
  // Nearest first: marriage ties form between neighbours.
  const near = [...choice].sort((a, b) => a.way - b.way || a.t.id - b.t.id).slice(0, 3)
  const pools = new Map<number, number[]>()
  const pool = (id: number): number[] => {
    let l = pools.get(id)
    if (!l) pools.set(id, l = ctx.residents(id).filter((r) => { const a = p.ageYears(r, ctx.tick); return single(r) && a >= 17 && a <= 40 }))
    return l
  }
  for (const r of seekers) {
    if (s.population <= 6 || seekers.some((o) => p.settlement[o] === s.id && p.sex[o] !== p.sex[r] && unrelated(o, r)) || !rng.chance(rateToChance(0.35 * w.config.rates.migration, 1))) continue
    const home = near.find((o) => pool(o.t.id).some((m) => p.sex[m] !== p.sex[r] && p.spouse[m] === 0 && unrelated(m, r)))
    if (home) moved += relocate(ctx, household(w, r, residents, ctx.tick), s, home.t, 'journey', 15)
  }
  return moved
}

/** Any season: hunger, danger or oppression beyond bearing sends whole families away together. */
export function flee(ctx: SimContext, x: Scratch, s: Settlement, push = pushOf(ctx, x, s)): number {
  const { w } = ctx
  // Bands in trouble move as one; a besieged place lets nobody out.
  if (s.population < 10 || s.besiegedBy || (s.mobile && s.population < 40)) return 0
  const force = push.hunger * (s.hungerSeasons >= 2 ? 0.8 : 0.3) + push.thirst * 0.7 + push.danger * 0.8 + push.oppression * 0.45
  if (force < 0.4) return 0
  const rng = ctx.rng(`settlements:flee:${s.id}`)
  if (!rng.chance(clamp01((force - 0.3) * 0.8 * w.config.rates.migration))) return 0
  const residents = ctx.residents(s.id)
  const target = Math.round(residents.length * clamp((force - 0.3) * rng.range(0.15, 0.45), 0.03, 0.45))
  if (target < 4) return 0
  const refuge = options(ctx, x, s, 6, 1.7 * reachKm(w, s)).find((o) => o.gain > -0.05 && o.t.foodSecurity > Math.min(0.8, s.foodSecurity + 0.1) && (push.oppression <= Math.max(push.hunger, push.thirst, push.danger) || o.t.civId !== s.civId))
  const site = refuge || target < MIN_GROUP ? -1 : refugeSite(ctx, x, s, rng)
  if (!refuge && site < 0) return 0
  // Whole households go, in an order nobody decides.
  const group: number[] = []
  let families = 0
  for (const u of rng.shuffle(households(w, residents, ctx.tick).units)) {
    if (group.length >= target) break
    if (u.some((r) => bound(w, r))) continue
    group.push(...u)
    families++
  }
  if (group.length < 4) return 0
  const worst = Math.max(push.hunger, push.thirst, push.danger, push.oppression)
  const why = eventTitle(w, push.eventId)
  const cause = worst === push.hunger ? `Food in ${s.name} covered ${Math.round(s.foodSecurity * 100)} percent of the need${s.hungerSeasons > 1 ? ` after ${s.hungerSeasons} seasons of hunger` : ''}${why ? `, following: ${why}` : ''}`
    : worst === push.thirst ? `Rivers, springs and wells gave ${s.name} only ${Math.round(s.waterSecurity * 100)} percent of the water it needed${why ? `, following: ${why}` : ''}`
      : worst === push.danger ? (why ? `Life in ${s.name} had become unsafe: ${why}` : `Life in ${s.name} had become unsafe`)
        : s.occupierId && s.occupierId !== s.civId ? `${s.name} was held by ${w.civs.get(s.occupierId)?.name ?? 'a foreign power'}` : `Rule in ${s.name} had become harsh and unrest had reached ${Math.round(s.unrest * 100)} percent`
  const causes = push.eventId ? [push.eventId] : []
  if (!refuge) {
    const t = foundSettlement(ctx, s, group, site, { mobile: !has(s.known, 'agriculture') || siteScore(w, site, s.known) < 0.26, cause, causes, civId: push.oppression === worst ? 0 : undefined })
    if (push.eventId) ctx.consequence(push.eventId, `${people(group.length)} fled ${s.name} and founded ${t.name}`)
    return group.length
  }
  const { t, km } = refuge
  // They take what they can carry: about a season of food each, if there is any.
  const food = takeStock(ctx, s, 'food', Math.min(group.length * 0.8, s.stock[0]! * (group.length / s.population)))
  if (food > 0) addStock(ctx, t, 'food', food)
  // A family or two on the road is a line in the story of what drove them out, not a migration.
  const id = group.length < 10 ? push.eventId : ctx.emit({
    type: 'migration', importance: group.length >= 80 ? 3 : group.length >= 25 ? 2 : 1, title: `${people(group.length)} fled ${s.name} for ${t.name}`,
    description: `${families === 1 ? 'One household' : `${families} households`}, ${people(group.length)} in all, left ${s.name} and walked ${kmText(km)} to ${t.name}, which then held ${people(t.population)}.`,
    cause, causes, cell: t.cell, settlements: [s.id, t.id], civs: [s.civId, t.civId], data: { people: group.length, distanceKm: Math.round(km), fromCellId: s.cell },
    key: `settlements:flight:${s.id}`, keyYears: 10,
  })
  if (push.eventId) ctx.consequence(push.eventId, `${people(group.length)} fled ${s.name} for ${t.name}`)
  return relocate(ctx, group, s, t, 'lost_home', -45, id)
}

/** Somewhere safe to start again when nobody can take the refugees in. */
function refugeSite(ctx: SimContext, x: Scratch, s: Settlement, rng: Rng): number {
  const { w } = ctx
  if (has(s.known, 'agriculture')) {
    const farm = colonySite(ctx, x, s, rng, 16, 0.2)
    if (farm >= 0) return farm
  }
  const far = reachKm(w, s) * Math.max(1, s.mods[LAND_TRAVEL]! * 0.7)
  // Land nobody of theirs has seen is taken for ordinary land: better than staying, if home has become bad enough.
  return searchAround(w, rng, s.cell, 10, 1.6 * cellSizeKm(w.planet), far, Math.max(0.2, bandValue(w, x, s, s.cell)), (c) => (walkKm(w, s, c) > far ? 0 : bandValue(w, x, s, c, knows(w, s.mapId, c))))
}
