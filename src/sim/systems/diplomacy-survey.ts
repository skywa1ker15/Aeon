/** What every civ can see of the others once a year: strength, food, borders, trade, ore, displaced people. */
import { CULTURE_AXES, FLAG, IDEOLOGY_AXES, MEMORY_KINDS, MODS, N_MEMORIES, N_PERSONALITY, N_SKILLS, PERSONALITY, SKILLS } from '../constants.ts'
import type { DepositKind, EventType } from '../constants.ts'
import { clamp, clamp01, exp } from '../core/dmath.ts'
import { cellSizeKm, distanceKm } from '../core/geo.ts'
import { MAX_NEIGHBORS } from '../core/grid.ts'
import type { Civ, Relation, Settlement, SimContext, World } from '../types.ts'
import { members } from './civilization.ts'
import { knowsDeposit } from './exploration.ts'
import { otherIn, pairKey, relationOf, relationsOf, wordOf } from './diplomacy-relations.ts'
import { rulerOf } from './politics/regent.ts'

const ATTACK = MODS.indexOf('attack'), DEFENSE = MODS.indexOf('defense'), LAND_TRAVEL = MODS.indexOf('land_travel'), SEA_TRAVEL = MODS.indexOf('sea_travel')
const LEADERSHIP = SKILLS.indexOf('leadership')
/** Share of a population that answers a call to arms, for a civ whose fighters have not been counted yet. */
const LEVY_SHARE = 0.1
/** Share of a cell that farmers can put under the plough. */
const FIELD_LIMIT = 0.85

/** Fighting power in "ready fighters": warfare's yearly count of who could serve and how well armed, scaled by food and cohesion. */
export function strengthOf(ctx: SimContext, civ: Civ, towns: Settlement[] = members(ctx, civ)): number {
  let levy = 0, fed = 0, people = 0
  for (const s of towns) {
    if (s.occupierId) continue
    levy += s.population * LEVY_SHARE * (0.6 * s.mods[ATTACK]! + 0.4 * s.mods[DEFENSE]!)
    fed += Math.min(1, s.foodSecurity) * s.population
    people += s.population
  }
  if (people === 0) return 0
  return (civ.militaryStrength || levy) * (0.5 + (0.5 * fed) / people) * (0.6 + 0.4 * civ.government.stability) * (1 - 0.5 * civ.warWeariness) * (1 - 0.3 * civ.crisis)
}

/**
 * How strong a leader takes the other side to be, as a multiple of what it can really field: 1 when judged rightly.
 * Without news it is a guess that can be far off. Traders talk, and a fresh report from a spy leaves little to guess.
 */
export function reckoning(ctx: SimContext, rel: Relation, civId: number): number {
  const doubt = 0.35 * (1 - 0.85 * wordOf(rel, civId, ctx.tick)) * (1 - 0.4 * Math.min(1, rel.trade / 100))
  return clamp(exp(ctx.rng(`diplomacy:reckoning:${rel.id}:${civId}`).normal(0, doubt)), 0.5, 2)
}

/** 0 out of reach .. 1 next door, from the distance between capitals and how well either side travels. */
function reachOf(w: World, a: Civ, b: Civ): number {
  const x = w.settlements.get(a.capitalId), y = w.settlements.get(b.capitalId)
  if (!x || !y) return 0
  const travel = Math.max(x.mods[LAND_TRAVEL]!, y.mods[LAND_TRAVEL]!, 1) + Math.max(x.mods[SEA_TRAVEL]!, y.mods[SEA_TRAVEL]!, 0) * 0.5
  return clamp01(1.4 - distanceKm(w.planet, x.cell, y.cell) / (cellSizeKm(w.planet) * 18 * travel))
}
const danger = (own: number, theirs: number, reach: number, tension: number, trust: number): number =>
  (own + theirs > 0 ? theirs / (own + theirs) : 0) * reach * clamp01(0.2 + tension / 110 - trust / 250)

/** 0 harmless .. 1 grave: how dangerous `other` looks to `civ`, or the greatest danger from any civ it knows. */
export function threatOf(ctx: SimContext, civ: Civ, other?: Civ): number {
  const { w } = ctx
  if (!other) return w.relations.all().reduce((most, r) => {
    const o = r.a === civ.id ? r.b : r.b === civ.id ? r.a : 0
    const c = o ? w.civs.get(o) : undefined
    return c && c.endedTick < 0 ? Math.max(most, threatOf(ctx, civ, c)) : most
  }, 0)
  const rel = relationOf(w, civ.id, other.id)
  if (!rel) return 0
  return danger(strengthOf(ctx, civ), strengthOf(ctx, other), reachOf(w, civ, other), rel.atWar ? 100 : rel.tension, rel.trust)
}

/** The leader's temperament and the public mood behind it, 0..1 with 0.5 average. */
export interface Mind {
  aggression: number; cooperation: number; empathy: number; ambition: number; caution: number; sociability: number; risk: number
  /** Leadership skill 0..1 */
  skill: number
  martial: number; expansion: number; tradition: number; market: number; learning: number
}
/** What one pair of civs share, in the order a < b. */
export interface PairFacts {
  /** Adjacent cell pairs along the common border, and one cell on it. */
  border: number; borderCell: number
  /** Ore both know of, within two cells of the other side's land. */
  ore: { kind: DepositKind; cell: number }[]
  /** Yearly trade between them, and routes of the one that the other keeps shut: [shut by a, shut by b]. */
  volume: number; blocked: [number, number]
  /** Residents of a born in b's towns, and of b born in a's; of those, the ones carrying loss or war. */
  settled: [number, number]; displaced: [number, number]
  reach: number
}
export interface Survey {
  civs: Civ[]
  towns: Map<number, Settlement[]>
  strength: Map<number, number>
  /** Population-weighted food security, and the worst-fed town. */
  food: Map<number, number>
  hungriest: Map<number, Settlement>
  /** 0 plenty of open land .. 1 every field in use or food already short, weighted by population. */
  crowding: Map<number, number>
  /** Event behind the hunger of that town, when one is known. */
  plight: Map<number, number>
  minds: Map<number, Mind>
  /** Kinds of unexhausted ore on a civ's land that it knows of itself. */
  ores: Map<number, Set<DepositKind>>
  pairs: Map<number, PairFacts>
}

const P = Object.fromEntries(PERSONALITY.map((k, i) => [k, i])) as Record<(typeof PERSONALITY)[number], number>
const MARTIAL = CULTURE_AXES.indexOf('martial'), LEARNING = CULTURE_AXES.indexOf('learning')
const EXPANSION = IDEOLOGY_AXES.indexOf('expansion'), TRADITION = IDEOLOGY_AXES.indexOf('tradition'), MARKET = IDEOLOGY_AXES.indexOf('market')

export function mindOf(w: World, civ: Civ): Mind {
  const p = w.people
  const ruler = rulerOf(w, civ), row = p.isAlive(ruler) ? p.row(ruler) : -1
  const trait = (k: number): number => (row < 0 ? 0.5 : p.personality[row * N_PERSONALITY + k]! / 255)
  const culture = w.cultures.get(civ.cultureId), creed = w.ideologies.get(civ.ideologyId)
  const lean = (axis: number): number => ((creed?.axes[axis] ?? 0) + 1) / 2
  return {
    aggression: trait(P.aggression), cooperation: trait(P.cooperation), empathy: trait(P.empathy), ambition: trait(P.ambition),
    caution: trait(P.caution), sociability: trait(P.sociability), risk: trait(P.risk_tolerance),
    skill: row < 0 ? 0.2 : p.skills[row * N_SKILLS + LEADERSHIP]! / 255,
    martial: culture?.axes[MARTIAL] ?? 0.5, learning: culture?.axes[LEARNING] ?? 0.5,
    expansion: lean(EXPANSION), tradition: lean(TRADITION), market: lean(MARKET),
  }
}

export function pairFacts(sv: Survey, w: World, a: number, b: number): PairFacts {
  const key = pairKey(a, b)
  let f = sv.pairs.get(key)
  if (!f) {
    f = { border: 0, borderCell: -1, ore: [], volume: 0, blocked: [0, 0], settled: [0, 0], displaced: [0, 0], reach: reachOf(w, w.civs.must(a), w.civs.must(b)) }
    sv.pairs.set(key, f)
  }
  return f
}

/** Length of the common border: one shared hexagon edge is 1/sqrt(3) of the cell spacing. */
export const borderKm = (w: World, f: PairFacts): number => Math.round(f.border * cellSizeKm(w.planet) * 0.577)

const LOSS = new Set(['lost_home', 'exile', 'war', 'famine', 'disaster'].map((k) => (MEMORY_KINDS as readonly string[]).indexOf(k)))

/** One pass each over land, ore, routes and people. Yearly. */
export function survey(ctx: SimContext): Survey {
  const { w } = ctx
  const civs = ctx.civs()
  const sv: Survey = { civs, towns: new Map(), strength: new Map(), food: new Map(), hungriest: new Map(), crowding: new Map(), plight: new Map(), minds: new Map(), ores: new Map(), pairs: new Map() }
  for (const c of civs) sv.towns.set(c.id, [])
  for (const s of ctx.settlements()) sv.towns.get(s.civId)?.push(s)
  for (const c of civs) {
    const towns = sv.towns.get(c.id)!
    let fed = 0, people = 0, full = 0, worst: Settlement | undefined
    for (const s of towns) {
      fed += Math.min(2, s.foodSecurity) * s.population
      people += s.population
      full += Math.max(w.planet.farmed[s.cell]! / FIELD_LIMIT, clamp01((1.1 - s.foodSecurity) * 2)) * s.population
      if (s.population > 0 && (!worst || s.foodSecurity < worst.foodSecurity)) worst = s
    }
    sv.strength.set(c.id, strengthOf(ctx, c, towns))
    sv.food.set(c.id, people > 0 ? fed / people : 1)
    sv.crowding.set(c.id, people > 0 ? clamp01(full / people) : 0)
    if (worst) {
      sv.hungriest.set(c.id, worst)
      const eventId = worst.foodSecurity < 0.85 ? hardshipOf(ctx, worst) : 0
      if (eventId) sv.plight.set(c.id, eventId)
    }
    sv.minds.set(c.id, mindOf(w, c))
    sv.ores.set(c.id, new Set())
  }
  surveyLand(w, sv)
  surveyTrade(w, sv)
  surveyPeople(w, sv)
  return sv
}

const HARDSHIPS: ReadonlySet<EventType> = new Set<EventType>(['famine', 'drought', 'flood', 'wildfire', 'storm', 'hurricane', 'eruption', 'blight', 'temperature_extreme', 'tsunami'])
/** The hazard or famine behind a town's hunger: this season's signal, else the latest such event there within three years. */
const hardshipOf = (ctx: SimContext, s: Settlement): number =>
  ctx.signals.hardship.get(s.id) ?? ctx.w.history.recent.findLast((e) => ctx.tick - e.tick <= 12 && HARDSHIPS.has(e.type) && e.settlements.includes(s.id))?.id ?? 0

function surveyLand(w: World, sv: Survey): void {
  const { owner, grid } = w.planet
  const nb = grid.neighbors
  for (let c = 0; c < grid.count; c++) {
    const o = owner[c]!
    if (o === 0) continue
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const n = nb[c * MAX_NEIGHBORS + k]!
      if (n <= c) continue
      const x = owner[n]!
      if (x === 0 || x === o || !sv.towns.has(o) || !sv.towns.has(x)) continue
      const f = pairFacts(sv, w, o, x)
      f.border++
      f.borderCell = c
      f.reach = 1
    }
  }
  const near: number[] = []
  for (const d of w.planet.deposits) {
    const o = owner[d.cell]!
    if (!d.discovered || d.remaining <= 0 || !sv.ores.has(o) || !knowsDeposit(w, w.civs.must(o).mapId, d.id)) continue
    sv.ores.get(o)!.add(d.kind)
    // Foreign land within two cells puts the seam in dispute.
    near.length = 0
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const n = nb[d.cell * MAX_NEIGHBORS + k]!
      if (n < 0) continue
      for (let j = -1; j < MAX_NEIGHBORS; j++) {
        const m = j < 0 ? n : nb[n * MAX_NEIGHBORS + j]!
        const x = m < 0 ? 0 : owner[m]!
        if (x === 0 || x === o || near.includes(x) || !sv.towns.has(x) || !knowsDeposit(w, w.civs.must(x).mapId, d.id)) continue
        near.push(x)
        pairFacts(sv, w, o, x).ore.push({ kind: d.kind, cell: d.cell })
      }
    }
  }
}

function surveyTrade(w: World, sv: Survey): void {
  for (const route of w.tradeRoutes) {
    if (route.closedTick >= 0) continue
    const x = w.settlements.get(route.from)?.civId ?? 0, y = w.settlements.get(route.to)?.civId ?? 0
    if (x === y || !sv.towns.has(x) || !sv.towns.has(y)) continue
    const f = pairFacts(sv, w, x, y)
    f.volume += route.volume
    // A route shut by a third party, a besieger or a hostile fleet, is a wrong done to both ends.
    const by = route.blockedBy
    if (by && sv.towns.has(by)) for (const end of [x, y]) if (end !== by) pairFacts(sv, w, end, by).blocked[by < end ? 0 : 1]++
  }
}

function surveyPeople(w: World, sv: Survey): void {
  const civOf = new Map<number, number>()
  for (const s of w.settlements) if (sv.towns.has(s.civId)) civOf.set(s.id, s.civId)
  const p = w.people
  for (let r = 0; r < p.count; r++) {
    const home = p.settlement[r]!, born = p.birthSettlement[r]!
    if (home === born || p.dead[r]) continue
    const h = civOf.get(home), b = civOf.get(born)
    if (!h || !b || h === b) continue
    const f = pairFacts(sv, w, h, b)
    const side = h < b ? 0 : 1
    f.settled[side]!++
    if (p.flags[r]! & FLAG.exile) { f.displaced[side]!++; continue }
    for (let i = 0; i < N_MEMORIES; i++) if (LOSS.has(p.memKind[r * N_MEMORIES + i]!)) { f.displaced[side]!++; break }
  }
}

/** Relations of a civ with every other that was alive at the survey and still is. */
export const dealings = (sv: Survey, w: World, civId: number): Relation[] =>
  relationsOf(w, civId).filter((r) => { const o = otherIn(r, civId); return sv.towns.has(o) && w.civs.must(o).endedTick < 0 })

/** Danger `other` poses to `me`, from surveyed strength. */
export function surveyedThreat(sv: Survey, w: World, me: number, other: number): number {
  const rel = relationOf(w, me, other)
  if (!rel) return 0
  return danger(sv.strength.get(me) ?? 0, sv.strength.get(other) ?? 0, pairFacts(sv, w, me, other).reach, rel.atWar ? 100 : rel.tension, rel.trust)
}
