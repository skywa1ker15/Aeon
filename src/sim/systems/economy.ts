import { TICKS_PER_YEAR } from '../constants.ts'
import type { Good } from '../constants.ts'
import type { SimContext, Settlement, System } from '../types.ts'
import { craft, setGoals } from './economy/craft.ts'
import { watchHunger } from './economy/famine.ts'
import { G, VALUE } from './economy/goods.ts'
import { closeAccounts, feed, keepHouse, setPrices } from './economy/household.ts'
import { chores, farm, gatherPlants, herd, huntAndFish, revertFields, scrounge } from './economy/land.ts'
import { dig } from './economy/mining.ts'
import { reckon } from './economy/nation.ts'
import { gain, load, loseOnRoad, openBooks, unload, use, writeOffRuins } from './economy/stock.ts'
import { arrive, forgetRoutes, runTrade } from './economy/trade.ts'
import { openSeason, openTurn, type Season } from './economy/turn.ts'
import { divideIncome } from './economy/wealth.ts'

export { auditStocks } from './economy/stock.ts'
export { carriage, seamanship } from './economy/travel.ts'
export { depositsNear } from './economy/mining.ts'
export { gini } from './economy/wealth.ts'
export { expectedFish, expectedGame } from './economy/land.ts'

/** Takes up to `amount` from a settlement's stock; returns the amount taken and records consumption. */
export function takeStock(ctx: SimContext, s: Settlement, good: Good, amount: number): number { return use(ctx.w, s, G[good], amount) }
/** Adds produced or captured goods. */
export function addStock(ctx: SimContext, s: Settlement, good: Good, amount: number): void { gain(ctx.w, s, G[good], amount) }
/** Carries goods from one place to another within the season; the share `lost` is used up on the way. Returns what arrived. */
export function sendStock(ctx: SimContext, from: Settlement, to: Settlement, good: Good, amount: number, lost = 0): number {
  const sent = load(from, G[good], amount), arrived = sent * (1 - lost)
  loseOnRoad(ctx.w, G[good], sent - arrived)
  unload(ctx.w, to, G[good], arrived)
  return arrived
}
/** What one unit of a good is worth here in units of food. `price` alone is relative: 1 = the normal worth of that good. */
export const worthOf = (s: Settlement, good: Good): number => VALUE[G[good]] * s.price[G[good]]

/** One place's season: work on the land, in the mines and workshops, then eating, heating and wear, then prices. */
function runSettlement(season: Season, s: Settlement, index: number): void {
  const { ctx } = season
  s.produced.fill(0)
  s.consumed.fill(0)
  const rows = ctx.residents(s.id)
  if (rows.length === 0) return
  const t = openTurn(season, s, index, rows.length)
  setGoals(t)
  // People who find no game turn to the fields where there are any, and to wild plants.
  const idle = huntAndFish(t)
  farm(t, 0.5 * idle)
  herd(t)
  gatherPlants(t, t.know.agriculture ? 0.5 * idle : idle)
  scrounge(t)
  dig(t, chores(t))
  craft(t)
  const ration = feed(t, rows)
  const home = keepHouse(t)
  setPrices(t, ration)
  closeAccounts(t, ration, home)
  watchHunger(t, ration)
  if (((ctx.tick + s.id) & 3) === 0) divideIncome(t, rows)
}

export const economySystem: System = {
  name: 'economy',
  run(ctx) {
    openBooks(ctx.w)
    const season = openSeason(ctx), n = season.places.length
    // Neighbours share land; taking turns at going first keeps that fair.
    for (let i = 0; i < n; i++) { const k = (i + ctx.tick) % n; runSettlement(season, season.places[k], k) }
    runTrade(season)
    revertFields(ctx.w)
    if (ctx.season !== TICKS_PER_YEAR - 1) return
    reckon(season)
    writeOffRuins(ctx.w)
    forgetRoutes(ctx.w)
  },
  handlers: { 'economy:arrive': arrive },
}
