import { N_GOODS, N_OCCUPATIONS, WATER_NONE } from '../../constants.ts'
import type { HazardKind } from '../../constants.ts'
import { clamp, clamp01 } from '../../core/dmath.ts'
import { distanceKm } from '../../core/geo.ts'
import { disc } from '../../core/grid.ts'
import type { Settlement, SimContext, World } from '../../types.ts'
import { ashReach, isUnrest } from '../disasters/earth.ts'
import { G, M, O, VALUE } from './goods.ts'
import { whatPeopleKnow, type Know } from './know.ts'
import { gain } from './stock.ts'

/** What settlements share while they work through one season: neighbours use the same land, and trade compares their wants. */
export interface Season {
  ctx: SimContext
  places: Settlement[]
  /** Wild plant food already taken from a cell, and the share of a cell's fields already worked. */
  gathered: Map<number, number>
  worked: Map<number, number>
  /** Share of crops and pasture left standing in cells hit by blight, locusts, ash, flood, storm or fire. */
  spoilt: Map<number, number>
  /** The same for rain-fed crops and pasture in a drought. */
  parched: Map<number, number>
  /** Stock each place would like to hold: places x goods. */
  goals: Float64Array
  slot: Map<number, number>
  /** Who leads the caravans of a place this season. */
  leaders: Map<number, number>
  /** Scratch, one number per nearby cell. */
  share: Float64Array
  earned: Float64Array
}

/** One settlement's work and consumption in one season. */
export interface Turn {
  season: Season
  ctx: SimContext
  w: World
  s: Settlement
  know: Know
  /** Home cell, then its neighbours. */
  near: readonly number[]
  people: number
  /** Total effort of everyone who works, in worker-seasons. */
  effort: number
  /** 0.6 bare hands .. 1 a full set of tools for everyone. */
  tool: number
  /** 0..1, only with steam or factories. */
  industry: number
  /** Wood (or coal) wanted for heat this season. */
  fuel: number
  foodNeed: number
  foodMade: number
  /** 1 while food is wanted, falling to 0 when the stores hold more than two years of it. A siege keeps most people behind their walls. */
  zeal: number
  /** Stock people would like to hold of each good. */
  goal: Float64Array
  /** Value made by each occupation at local prices; index 0 is shared household work. */
  earned: Float64Array
  /** Value made at normal prices, net of materials. */
  output: number
}

/** Cells within `rings`, nearest first. */
export const reach = disc

/** Share of crops and pasture that a hazard destroys at full strength while it lasts. A drought also dries out the soil; the share here is what withers because the rain fails while the crop is in flower. */
const HARVEST_LOST: Partial<Record<HazardKind, number>> = { blight: 0.85, locusts: 0.8, eruption: 0.6, drought: 0.75, flood: 0.45, hurricane: 0.4, wildfire: 0.4 }

export function openSeason(ctx: SimContext): Season {
  const { w } = ctx
  const places = ctx.settlements()
  const spoilt = new Map<number, number>(), parched = new Map<number, number>()
  for (const h of w.hazards) {
    const harm = HARVEST_LOST[h.kind] ?? 0
    // A mountain that only smokes has dropped no ash yet.
    if (!harm || h.startTick > ctx.tick || (h.endTick >= 0 && h.endTick < ctx.tick) || (h.kind === 'eruption' && isUnrest(w, h))) continue
    for (const c of h.cells) {
      // Ash lies thick near the vent and thins out with distance.
      const depth = h.kind === 'eruption' ? clamp(1.2 - distanceKm(w.planet, c, h.cell) / ashReach(h.severity), 0.1, 1) : 1
      const left = h.kind === 'drought' ? parched : spoilt
      left.set(c, Math.min(left.get(c) ?? 1, 1 - harm * depth * clamp01(h.severity)))
    }
  }
  return {
    ctx, places, spoilt, parched, gathered: new Map(), worked: new Map(), goals: new Float64Array(places.length * N_GOODS), slot: new Map(places.map((s, i) => [s.id, i])), leaders: new Map(),
    share: new Float64Array(8), earned: new Float64Array(N_OCCUPATIONS),
  }
}

export function openTurn(season: Season, s: Settlement, index: number, people: number): Turn {
  const { ctx } = season, { w } = ctx
  let effort = 0
  for (let k = 0; k < N_OCCUPATIONS; k++) { if (!(s.labor[k] > 0)) s.labor[k] = 0; effort += s.labor[k] }
  const temp = w.planet.temp[s.cell] / 100, know = whatPeopleKnow(s.known)
  const heated = know.fire ? people * (0.2 + clamp((17 - temp) / 28, 0, 1.4)) / clamp(s.mods[M.warmth], 1, 3) : 0
  const industry = know.steam_engine || know.factories ? clamp01(s.mods[M.industry]) : 0
  return {
    season, ctx, w, s, know, near: reach(w.planet.grid, s.cell, 1), people, effort, industry, fuel: heated,
    tool: 0.6 + 0.4 * Math.min(1, s.stock[G.tools] / Math.max(1, effort)),
    foodNeed: people * 0.86, zeal: clamp(1.8 - (0.8 * s.stock[G.food]) / (4 * 0.86 * people), 0, 1) * (s.besiegedBy ? 0.35 : 1), foodMade: 0, output: 0, goal: season.goals.subarray(index * N_GOODS, (index + 1) * N_GOODS), earned: season.earned.fill(0),
  }
}

/** Books goods made by an occupation. */
export function make(t: Turn, occupation: number, g: number, amount: number): number {
  const made = gain(t.w, t.s, g, amount), worth = made * VALUE[g]
  t.output += worth
  t.earned[occupation] += worth * t.s.price[g]
  if (g === G.food) t.foodMade += made
  return made
}
/** Labourers' share of work outside factories. */
export const handsForHire = (t: Turn): number => t.s.labor[O.laborer] * (1 - 0.8 * t.industry)
export const isDry = (w: World, cell: number): boolean => w.planet.water[cell] === WATER_NONE
