/** Life on the move: where bands go, when they settle, when groups split off and when the last few join others. */
import { BUILDINGS, CULTURE_AXES, MODS } from '../constants.ts'
import { clamp01, rateToChance } from '../core/dmath.ts'
import { cellSizeKm, distanceKm, isCoastal } from '../core/geo.ts'
import { cellAngle, findPath, MAX_NEIGHBORS } from '../core/grid.ts'
import type { Rng } from '../core/rng.ts'
import type { Settlement, SimContext } from '../types.ts'
import { reveal, knows } from './exploration.ts'
import { speechBarrier } from './language.ts'
import { endSettlement, eventTitle, foundSettlement, kinGroup, kmText, moveSettlement, people, relocate, reuseRuin, ruinAt, shareStock, yearText } from './settlements-records.ts'
import { bandValue, crossesSea, fishing, footing, has, inContact, isFree, nearestFree, neighboursAt, reachKm, searchAround, seaRangeKm, siteScore, walkKm, withinKm } from './settlements-sites.ts'
import type { Scratch } from './settlements-sites.ts'
import { squeeze } from './settlements-size.ts'
import { refreshMods } from './technology.ts'

const LAND_TRAVEL = MODS.indexOf('land_travel'), OPENNESS = CULTURE_AXES.indexOf('openness')
const HUT = BUILDINGS.indexOf('hut'), HEARTH = BUILDINGS.indexOf('hearth')
/** Smallest group that starts a place of its own. */
export const MIN_GROUP = 12
/** A permanent daughter settlement needs more hands than a band, and a parent that can spare them. */
const MIN_COLONY = 26, MIN_PARENT = 70
/** Daughter villages stay within this many cells of home, where kin and help are a day or two away. */
const NEARBY = 5
/** Yearly chance that young families without good fields of their own leave a village for free land, and what inequality adds. */
const LAND_HUNGER = 0.007, LANDLESS = 0.025
/** Share of founding groups that look over the horizon first, among a people of average openness. */
const PIONEERS = 0.2
/** Pioneers who cannot count on help from home go in larger groups. */
const PIONEER_GROUP = 36
/** Footing up to which a band crosses a cell in one stage. Passes, ice fields and deep snow take two or three. */
const STAGE = 1.9

/** One season of a band: walk toward a goal, step to a better neighbouring cell, or stay. */
export function roam(ctx: SimContext, x: Scratch, s: Settlement): void {
  const { w } = ctx
  const p = w.planet
  if (s.besiegedBy) return
  const hungry = s.foodSecurity < 0.8
  // Pack animals and wheels lengthen the stages; hunger forces longer ones.
  const stages = Math.min(3, 1 + (s.mods[LAND_TRAVEL]! > 1.4 ? 1 : 0) + (s.foodSecurity < 0.5 ? 1 : 0))
  if (s.destCell >= 0) {
    for (let i = 0; i < stages && s.destCell >= 0; i++) if (!stepToward(ctx, s)) s.destCell = -1
    return
  }
  // Unless hunger presses, a band weighs moving on every other season.
  if (s.foodSecurity > 0.6 && (ctx.tick + s.id) % 2 !== 0) return
  // Firewood, plants and game near the camp thin out the longer a band stays.
  const seasons = ctx.tick - (s.arrivedTick ?? s.foundedTick)
  const stay = bandValue(w, x, s, s.cell) - Math.min(0.24, 0.035 * seasons)
  if (stay > 0.45 && !hungry && s.population >= 18) return
  let best = -1, bv = stay + 0.05
  for (let k = 0; k < MAX_NEIGHBORS; k++) {
    const n = p.grid.neighbors[s.cell * MAX_NEIGHBORS + k]!
    if (n < 0 || !isFree(p, n)) continue
    const v = bandValue(w, x, s, n)
    if (v > bv) { bv = v; best = n }
  }
  const lookFar = (ctx.tick + s.id) % 4 === 0 || s.foodSecurity < 0.5
  if (lookFar && (bv < 0.34 || hungry || s.population < 18)) {
    const rng = ctx.rng(`settlements:roam:${s.id}`)
    const goal = s.population < 18 && !hungry ? companyCell(ctx, x, s) : scout(ctx, x, s, rng, bv + 0.06, 8)
    if (goal >= 0) { setOut(ctx, x, s, goal); return }
  }
  if (best >= 0) moveSettlement(ctx, s, best)
}

/** Looks further afield on the map people carry in their heads. */
function scout(ctx: SimContext, x: Scratch, s: Settlement, rng: Rng, floor: number, tries: number): number {
  const { w } = ctx
  const step = cellSizeKm(w.planet)
  const far = Math.max(4 * step, 0.9 * reachKm(w, s))
  const boats = seaRangeKm(s.known)
  return searchAround(w, rng, s.cell, tries, 2 * step, far, floor, (c) => {
    const way = walkKm(w, s, c)
    return way > far ? 0 : bandValue(w, x, s, c, knows(w, s.mapId, c)) - 0.06 * (way / far)
  }, (c) => boats > 0 || !crossesSea(w.planet, s.cell, c))
}

/** A free cell near the closest community this small band knows, so that its people can marry and share work. */
function companyCell(ctx: SimContext, x: Scratch, s: Settlement): number {
  const { w } = ctx
  const t = nearestContact(ctx, x, s, 4 * reachKm(w, s), () => true)
  if (!t || distanceKm(w.planet, s.cell, t.cell) < 3 * cellSizeKm(w.planet)) return -1
  return nearestFree(w.planet, t.cell, 2)
}

/** Takes the first stage of a longer journey and records it when it leads well beyond the home range. */
function setOut(ctx: SimContext, x: Scratch, s: Settlement, goal: number): void {
  const { w } = ctx
  const from = s.cell
  const km = distanceKm(w.planet, from, goal)
  s.destCell = goal
  if (!stepToward(ctx, s)) { s.destCell = -1; return }
  if (km < 4.5 * cellSizeKm(w.planet)) return
  const cause = troubleOf(ctx, s)
  const why = eventTitle(w, cause)
  const id = ctx.emit({
    type: 'migration', importance: 1, title: `The ${s.name} band set out for new land`,
    description: `${people(s.population)} left their camp for land ${kmText(km)} away.`,
    cause: s.foodSecurity < 0.8 ? `Food covered ${Math.round(s.foodSecurity * 100)} percent of what the band needed${why ? `, after: ${why}` : ''}`
      : s.population < 18 ? `With ${people(s.population)} left, the band needed company`
        : x.danger(from) > 0.2 ? `The land around the camp was struck${why ? `: ${why}` : ''}` : 'Game and plants around the camp had thinned out',
    causes: cause ? [cause] : [], cell: goal, settlements: [s.id], civs: [s.civId], data: { people: s.population, distanceKm: Math.round(km), fromCellId: from },
    key: `settlements:trek:${s.id}`, keyYears: 25,
  })
  if (id && cause) ctx.consequence(cause, `The ${s.name} band left its camp`)
}

/** Event behind the present trouble of a settlement, or 0. */
export const troubleOf = (ctx: SimContext, s: Settlement): number =>
  ctx.signals.hardship.get(s.id) ?? ctx.signals.pushFactors.get(s.id)?.eventId ?? 0

/** One stage toward destCell by the easiest way over land: round a range or through its passes, slowly where there is no other. Boats take people over water in one go. False when there is no way on. */
function stepToward(ctx: SimContext, s: Settlement): boolean {
  const { w } = ctx
  const p = w.planet
  const g = p.grid
  const goal = s.destCell
  if (!isFree(p, goal)) return false
  const step = footing(w), way = findPath(g, s.cell, goal, step, 400)
  const walk = (cell: number, effort: number): boolean => {
    const spent = (s.march ?? 0) + 1
    if (spent < Math.ceil(effort / STAGE)) { s.march = spent; return true }
    s.march = 0
    return moveSettlement(ctx, s, cell)
  }
  if (way) {
    let effort = 0, at = s.cell
    for (const c of way.path) {
      effort += step(at, c)
      if (isFree(p, c)) return walk(c, effort)
      at = c
    }
  }
  // No way over land that people here could find: on toward the goal as far as the shore, then by boat.
  let best = -1, bd = cellAngle(g, s.cell, goal)
  for (let k = 0; k < MAX_NEIGHBORS; k++) {
    const n = g.neighbors[s.cell * MAX_NEIGHBORS + k]!
    if (n < 0 || !isFree(p, n)) continue
    const d = cellAngle(g, n, goal)
    if (d < bd) { bd = d; best = n }
  }
  if (best >= 0) return walk(best, step(s.cell, best))
  s.march = 0
  const from = s.cell, km = distanceKm(p, from, goal)
  if (km > seaRangeKm(s.known) || !moveSettlement(ctx, s, goal)) return false
  const cause = troubleOf(ctx, s)
  ctx.emit({
    type: 'migration', importance: 2, title: `The ${s.name} band crossed the water`,
    description: `${people(s.population)} landed after a voyage of ${kmText(km)} by ${has(s.known, 'sail') ? 'sailing boat' : 'raft'}.`,
    cause: s.foodSecurity < 0.8 ? `Food at the old camp covered ${Math.round(s.foodSecurity * 100)} percent of the need` : 'Better land was known on the other shore',
    causes: cause ? [cause] : [], cell: goal, settlements: [s.id], civs: [s.civId], data: { people: s.population, distanceKm: Math.round(km), fromCellId: from },
    key: `settlements:voyage:${s.id}`, keyYears: 10,
  })
  return true
}

function nearestContact(ctx: SimContext, x: Scratch, s: Settlement, maxKm: number, ok: (t: Settlement) => boolean): Settlement | null {
  const { w } = ctx
  let best: Settlement | null = null, bd = maxKm
  for (const t of x.list) {
    if (t.id === s.id || t.endedTick >= 0 || !withinKm(w.planet, s.cell, t.cell, bd)) continue
    if (!inContact(w, s, t) || !ok(t)) continue
    const way = walkKm(w, s, t.cell)
    if (way < bd) { bd = way; best = t }
  }
  return best
}

/** Yearly: does staying put now feed the band better than walking on? */
export function maybeSettle(ctx: SimContext, s: Settlement, rng: Rng): boolean {
  const { w } = ctx
  const k = s.known
  if (s.population < MIN_GROUP || s.foodSecurity < 0.75 || s.destCell >= 0) return false
  const farms = has(k, 'agriculture')
  const stores = (has(k, 'pottery') ? 1 : 0) + (has(k, 'granaries') ? 1 : 0) + (has(k, 'food_drying') && has(k, 'basketry') ? 1 : 0)
  const fishers = stores > 0 && has(k, 'fishing_gear')
  // One roll decides; the land is only studied when even the best site could tip it.
  const roll = rng.next()
  if (roll > rateToChance(2 * ((farms ? 0.22 : 0) + (fishers ? 0.03 : 0) + 0.002 * stores), 1)) return false
  // The best spot within a day or two.
  let cell = s.cell, site = siteScore(w, s.cell, k)
  const g = w.planet.grid
  for (let i = 0; i < MAX_NEIGHBORS; i++) {
    const n = g.neighbors[s.cell * MAX_NEIGHBORS + i]!
    if (n < 0 || !isFree(w.planet, n)) continue
    const v = siteScore(w, n, k)
    if (v > site + 0.03) { site = v; cell = n }
  }
  if (site < 0.26) return false
  const fish = fishers ? fishing(w, cell, k) : 0
  const rate = (farms ? 0.22 : 0) + (fish > 0.55 ? 0.03 * fish : 0) + (has(k, 'shelter') ? 0.002 * stores : 0)
  if (roll > rateToChance(rate * site * 1.6 * Math.min(1.2, s.foodSecurity), 1)) return false
  const first = !w.settlements.find((o) => !o.mobile)
  if (cell !== s.cell) moveSettlement(ctx, s, cell)
  s.mobile = false
  s.kind = 'camp'
  s.destCell = -1
  s.arrivedTick = ctx.tick
  reveal(w, s.mapId, s.cell, 2)
  const reason = farms ? 'Fields have to be tended through the year, and the harvest has to be guarded'
    : fish > 0.55 ? 'The fishing here is rich all year and the catch can be stored' : 'Stored food now lasts from one season to the next'
  const ruin = ruinAt(w, s.cell)
  if (ruin) reuseRuin(ctx, s, ruin)
  ctx.emit({
    type: 'settlement_founded', importance: first ? 4 : farms ? 2 : 1, title: first ? `${s.name} became the first permanent settlement` : `The ${s.name} band settled for good`,
    description: `${people(s.population)} stopped moving with the seasons and built a permanent camp at ${s.name}${ruin ? `, on the ruins of ${ruin.name}, empty since ${yearText(ruin.endedTick)}` : ''}.`,
    cause: reason, cell: s.cell, people: [s.founderId], settlements: [s.id], civs: [s.civId], consequences: ['Houses, stores and fields can now be built to last'], data: { people: s.population, site: Math.round(site * 100) / 100 },
  })
  return true
}

/** Yearly: a small hungry camp gives up its houses and takes to the road again. */
export function maybeUnsettle(ctx: SimContext, s: Settlement, rng: Rng): boolean {
  if (s.population > 90 || s.population === 0 || s.hungerSeasons < 5 || s.foodSecurity > 0.6 || s.besiegedBy) return false
  if (!rng.chance(has(s.known, 'agriculture') ? 0.2 : 0.45)) return false
  const cause = troubleOf(ctx, s)
  ctx.emit({
    type: 'migration', importance: s.peakPopulation >= 100 ? 2 : 1, title: `The people of ${s.name} took to the road`,
    description: `The last ${people(s.population)} left their houses and went back to following food.`,
    cause: `${s.hungerSeasons} seasons of hunger in a row; food covered ${Math.round(s.foodSecurity * 100)} percent of the need`, causes: cause ? [cause] : [],
    cell: s.cell, settlements: [s.id], civs: [s.civId], data: { people: s.population },
  })
  if (cause) ctx.consequence(cause, `${s.name} was given up by its last ${people(s.population)}`)
  s.mobile = true
  s.kind = 'band'
  s.works = null
  s.buildings.fill(0)
  if (has(s.known, 'fire')) s.buildings[HEARTH] = 1
  refreshMods(ctx, s, ctx.w.civs.get(s.civId))
  return true
}

/** Yearly: a crowded or underfed community may lose a group of related families, who start a place of their own. */
export function maybeSplit(ctx: SimContext, x: Scratch, s: Settlement, rng: Rng): Settlement | null {
  const { w } = ctx
  if (s.population < (s.mobile ? 2 * MIN_GROUP + 4 : MIN_PARENT) || s.besiegedBy || s.destCell >= 0) return null
  const tight = squeeze(ctx, x, s), over = Math.max(0, tight)
  const underfed = s.population > (s.mobile ? 34 : MIN_PARENT) ? Math.max(0, 0.95 - s.foodSecurity) : 0
  const landless = (LAND_HUNGER + LANDLESS * Math.max(0, s.inequality - 0.3)) * clamp01(1.5 + 1.5 * tight)
  const rate = (1.6 * Math.min(2, over) + 0.7 * underfed + (s.mobile ? 0 : landless + 0.1 * Math.max(0, 0.6 - s.housing) + 0.1 * Math.max(0, s.unrest - 0.4))) * w.config.rates.migration
  if (!rng.chance(rateToChance(rate, 1))) return null
  const cell = s.mobile ? campNearby(ctx, x, s) : colonySite(ctx, x, s, rng)
  if (cell < 0) return null
  const residents = ctx.residents(s.id)
  const share = s.mobile ? rng.range(0.36, 0.5) : Math.min(rng.range(0.1, 0.24), 70 / residents.length)
  const distant = !s.mobile && distanceKm(w.planet, s.cell, cell) > (NEARBY + 1) * cellSizeKm(w.planet)
  const least = s.mobile ? MIN_GROUP : distant && s.population >= 3 * PIONEER_GROUP ? PIONEER_GROUP : MIN_COLONY
  const group = kinGroup(w, residents, Math.max(least, Math.round(residents.length * share)), rng, ctx.tick)
  if (group.length < least - 2 || residents.length - group.length < MIN_GROUP) return null
  const hardship = underfed > 0.15 ? troubleOf(ctx, s) : 0
  // Without fields or a village behind them, the group lives as a band.
  const mobile = s.mobile || (s.kind === 'camp' && !has(s.known, 'agriculture'))
  const cause = over > 0 && underfed < 0.15 ? `${s.name} had grown to ${people(s.population)}, more than its fields and trades could keep together`
    : underfed > 0 ? `Food in ${s.name} covered ${Math.round(s.foodSecurity * 100)} percent of the need of its ${people(s.population)}`
      : s.unrest > 0.4 ? `Quarrels in ${s.name} had become bitter` : s.housing < 0.6 ? `Homes in ${s.name} had room for only ${Math.round(s.housing * 100)} percent of its people`
        : `Young families in ${s.name} had no good fields of their own${s.inequality > 0.45 ? '; a few households held most of what there was' : ''}`
  const t = foundSettlement(ctx, s, group, cell, { mobile, cause, causes: hardship ? [hardship] : [] })
  if (hardship) ctx.consequence(hardship, `${people(group.length)} left ${s.name} and formed ${t.name}`)
  if (mobile) {
    const goal = scout(ctx, x, t, rng, 0.3, 12)
    if (goal >= 0) t.destCell = goal
  }
  s.unrest = Math.max(0, s.unrest - 0.1)
  return t
}

/** Free camping place next to a band for the part that breaks away. */
function campNearby(ctx: SimContext, x: Scratch, s: Settlement): number {
  const { w } = ctx
  const g = w.planet.grid
  let best = -1, bv = 0.05
  for (let k = 0; k < MAX_NEIGHBORS; k++) {
    const n = g.neighbors[s.cell * MAX_NEIGHBORS + k]!
    if (n < 0) continue
    for (let j = 0; j < MAX_NEIGHBORS; j++) {
      const c = g.neighbors[n * MAX_NEIGHBORS + j]!
      if (c < 0 || c === s.cell || !isFree(w.planet, c)) continue
      const v = bandValue(w, x, s, c)
      if (v > bv) { bv = v; best = c }
    }
  }
  return best
}

/**
 * The best known site for a daughter settlement: good land, room around it, old ruins welcome. Most groups stay near home.
 * A few, and those who find nothing left there, go far beyond it, over the sea when their boats allow.
 */
export function colonySite(ctx: SimContext, x: Scratch, s: Settlement, rng: Rng, tries = 14, floor = 0.24): number {
  const { w } = ctx
  const p = w.planet
  const step = cellSizeKm(p)
  const boats = seaRangeKm(s.known)
  const look = (maxKm: number, n: number, toll: number): number => searchAround(w, rng, s.cell, n, 1.6 * step, maxKm, floor, (c) => {
    if (!knows(w, s.mapId, c)) return 0
    const owner = p.owner[c]!
    if (owner !== 0 && owner !== s.civId) return 0
    const way = walkKm(w, s, c)
    if (way > maxKm) return 0
    return siteScore(w, c, s.known) - toll * (way / maxKm) - Math.min(0.3, neighboursAt(w, c, 0) / 500) - 0.4 * x.danger(c) + (x.ruin(c) ? 0.05 : 0)
  }, (c) => distanceKm(p, s.cell, c) <= boats || !crossesSea(p, s.cell, c))
  const near = (): number => look(NEARBY * step, tries, 0.1)
  const far = (): number => look(Math.max(1.5 * reachKm(w, s), Math.min(boats, 900) * (isCoastal(p, s.cell) ? 1 : 0.6)), 2 * tries, 0.05)
  const openness = s.folkways?.[OPENNESS] ?? 0.5
  if (rng.chance(2 * PIONEERS * openness)) { const c = far(); return c >= 0 ? c : near() }
  const c = near()
  return c >= 0 ? c : far()
}

/** Yearly: a handful of people cannot keep a community going; they join the nearest group they can talk to. */
export function maybeJoin(ctx: SimContext, x: Scratch, s: Settlement, rng: Rng): boolean {
  const { w } = ctx
  const few = s.mobile ? 11 : 17
  if (s.population === 0 || s.population >= few || s.besiegedBy) return false
  if (!rng.chance(0.3 + 0.6 * clamp01(1 - s.population / few))) return false
  const t = nearestContact(ctx, x, s, 1.5 * reachKm(w, s), (o) => o.population >= s.population && o.foodSecurity > 0.4 && !o.besiegedBy && (s.population < 5 || speechBarrier(w, s, o) < 0.75))
  if (!t) return false
  const rows = ctx.residents(s.id)
  const names = rows.length <= 3 ? rows.map((r) => w.people.fullName(r)).join(' and ') : people(rows.length)
  shareStock(ctx, s, t, 1)
  relocate(ctx, rows, s, t, 'journey', -10)
  const hardship = troubleOf(ctx, s)
  endSettlement(ctx, s, `Too few were left to go on alone; ${names} joined ${t.name}, ${kmText(distanceKm(w.planet, s.cell, t.cell))} away`, hardship ? [hardship] : [])
  return true
}

/** The sea has taken the ground: everyone moves to the nearest dry land. */
export function escapeWater(ctx: SimContext, s: Settlement): void {
  const { w } = ctx
  const dry = nearestFree(w.planet, s.cell, 40)
  if (dry < 0) return
  const hazard = troubleOf(ctx, s)
  if (s.mobile) { moveSettlement(ctx, s, dry); return }
  const rows = ctx.residents(s.id)
  const cause = `Water covered the ground ${s.name} stood on`
  if (rows.length > 0) foundSettlement(ctx, s, rows, dry, { mobile: false, cause, causes: hazard ? [hazard] : [], civId: s.civId })
  endSettlement(ctx, s, cause, hazard ? [hazard] : [], true)
}

/** Temporary shelters of a band, as a share of its people under cover. */
export const campShelter = (s: Settlement): number =>
  clamp01(0.45 + (has(s.known, 'shelter') ? 0.25 : 0) + (has(s.known, 'cordage') ? 0.08 : 0) + (has(s.known, 'sewn_clothing') ? 0.08 : 0) + (s.buildings[HUT]! * 5) / Math.max(1, s.population))
