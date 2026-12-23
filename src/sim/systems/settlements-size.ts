/**
 * How many people one place can hold. Farmers have to reach their fields on foot, so a village has a natural size.
 * More people live together only where some of them live from serving others: a market for the villages around,
 * goods from far away, a seat of rule, or workplaces.
 */
import { BUILDINGS, MODS } from '../constants.ts'
import { clamp, clamp01 } from '../core/dmath.ts'
import type { Settlement, SimContext } from '../types.ts'
import { has } from './settlements-sites.ts'
import type { Scratch } from './settlements-sites.ts'

const LAND_TRAVEL = MODS.indexOf('land_travel')
const HALL = BUILDINGS.indexOf('hall'), SHRINE = BUILDINGS.indexOf('shrine'), TEMPLE = BUILDINGS.indexOf('temple'), MARKET = BUILDINGS.indexOf('market')

/** A band larger than this struggles to feed itself from one camp and to settle quarrels by talking. */
const BAND_LIMIT = 48
/** People whose fields lie within an hour's walk of one village and who can still settle their quarrels among themselves, and what common institutions add. */
const VILLAGE = 50, BY_RULE = 13, BY_HALL = 11, BY_RITES = 8
/** Country people within a day's walk bring their business to the greater place. This share of them lives in it. */
const MARKET_KM = 55, MARKET_SHARE = 0.32
/** People who live from one unit of goods traded in a year. A yearly unit of food is a quarter of a person, and most of the worth goes to the partner. */
const PER_TRADE = 0.15
/** People at a court: a fixed household and a share of everyone else who pays tribute to it. */
const COURT = 40, COURT_SHARE = 0.15, COURT_MOST = 1000
/** Buildings that give work outside the fields, with the workers of one and their families. */
const WORKPLACES = ([['temple', 8], ['school', 6], ['library', 5], ['hospital', 12], ['mine', 15], ['port', 15], ['factory', 220], ['power_plant', 50], ['railway', 50], ['laboratory', 30], ['airfield', 30]] as const)
  .map(([b, n]) => [BUILDINGS.indexOf(b), n] as const)

export interface Hold {
  /** People who live from the land around. */
  fields: number
  /** People who live from serving others. */
  service: number
}

/** Yearly trade of every place, from the open routes that end there. */
function tradeOf(ctx: SimContext, x: Scratch): Map<number, number> {
  if (x.trade) return x.trade
  const m = x.trade = new Map<number, number>()
  for (const r of ctx.w.tradeRoutes) if (r.closedTick < 0) {
    m.set(r.from, (m.get(r.from) ?? 0) + r.volume)
    m.set(r.to, (m.get(r.to) ?? 0) + r.volume)
  }
  return m
}

/** People of smaller places near enough to use the market of `s`, those close by and much smaller counting most. */
function hinterland(ctx: SimContext, x: Scratch, s: Settlement): number {
  const { pos } = ctx.w.planet.grid
  const at = s.cell * 3, px = pos[at]!, py = pos[at + 1]!, pz = pos[at + 2]!
  const reach = (MARKET_KM * Math.sqrt(clamp(s.mods[LAND_TRAVEL]!, 1, 6))) / ctx.w.planet.radiusKm, most = reach * reach
  let people = 0
  for (const t of x.list) {
    if (t.population >= s.population || t.endedTick >= 0) continue
    const c = t.cell * 3, dx = pos[c]! - px, dy = pos[c + 1]! - py, dz = pos[c + 2]! - pz, d = dx * dx + dy * dy + dz * dz
    if (d < most) people += t.population * (1 - t.population / s.population) * (1 - Math.sqrt(d) / reach)
  }
  return people
}

/** What a place can hold this season. */
export function holdOf(ctx: SimContext, x: Scratch, s: Settlement): Hold {
  const known = x.holds.get(s.id)
  if (known) return known
  const h: Hold = { fields: BAND_LIMIT, service: 0 }
  x.holds.set(s.id, h)
  if (s.mobile) return h
  const { w } = ctx
  const civ = s.civId ? w.civs.get(s.civId) : undefined
  // Good soil needs less land per family, carts and roads bring distant fields closer.
  const land = has(s.known, 'agriculture') ? 0.7 + 0.6 * clamp01(w.planet.soil[s.cell]!) : 1
  h.fields = (VILLAGE + (civ ? BY_RULE : 0) + (s.buildings[HALL] ? BY_HALL : 0) + (s.buildings[SHRINE] || s.buildings[TEMPLE] ? BY_RITES : 0))
    * land * Math.sqrt(Math.sqrt(clamp(s.mods[LAND_TRAVEL]!, 1, 8)))
  // A small village serves nobody but itself.
  if (s.population < 0.6 * h.fields) return h
  for (const [b, n] of WORKPLACES) h.service += s.buildings[b]! * n
  h.service += PER_TRADE * (tradeOf(ctx, x).get(s.id) ?? 0)
  if (s.buildings[MARKET]) h.service += MARKET_SHARE * hinterland(ctx, x, s)
  if (civ && civ.capitalId === s.id) h.service += COURT + Math.min(COURT_MOST, COURT_SHARE * Math.max(0, civ.population - s.population))
  return h
}

/** People beyond what the place can hold, as a share of that; negative while there is room. */
export function squeeze(ctx: SimContext, x: Scratch, s: Settlement): number {
  const h = holdOf(ctx, x, s)
  return s.population / (h.fields + h.service) - 1
}

/** 0..1 how much a place has to offer newcomers: something for free land, most for trades and services that lack hands. */
export function openings(ctx: SimContext, x: Scratch, s: Settlement): number {
  const h = holdOf(ctx, x, s), all = h.fields + h.service
  return clamp01(1.1 - s.population / all) * (0.25 + 0.75 * (h.service / all))
}
