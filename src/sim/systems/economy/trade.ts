import { GOODS, N_GOODS, N_SKILLS, SKILLS, WATER_NONE } from '../../constants.ts'
import { clamp } from '../../core/dmath.ts'
import { cellSizeKm } from '../../core/geo.ts'
import { eachNeighbor, findPath } from '../../core/grid.ts'
import type { Civ, Settlement, SimContext, TradeRoute, World } from '../../types.ts'
import { contact, relationOf, treatyBetween } from '../diplomacy.ts'
import { knows } from '../exploration.ts'
import { BULK, G, M, O, VALUE } from './goods.ts'
import { load, loseOnRoad, unload } from './stock.ts'
import { carriage, cellsApart, routeEffort, seamanship } from './travel.ts'
import type { Season } from './turn.ts'
import { isMerchant, shareProfit } from './wealth.ts'

/** Worth of the food, fodder and time spent on carrying one unit of bulk through one step of open country. */
const FREIGHT = 0.006
/** Bulk one trader moves in a trip, and what neighbours exchange as gifts without any trader. */
const LOAD_PER_TRADER = 45
const GIFTS = 4
/** Effort covered in one season. A step of open ground is 2. */
const PACE = 150
/** Smallest gain, in units of food, worth opening a route for. */
const WORTHWHILE = 1.5

const name = (g: number): string => GOODS[g].replace('_', ' ')
const civOf = (w: World, s: Settlement): Civ | undefined => (s.civId ? w.civs.get(s.civId) : undefined)
const atWar = (w: World, a: Settlement, b: Settlement): number => (a.civId && b.civId && a.civId !== b.civId ? (relationOf(w, a.civId, b.civId)?.atWar ?? 0) : 0)
const embargoed = (w: World, a: Settlement, b: Settlement): boolean => a.civId !== b.civId && !!a.civId && !!b.civId && !!treatyBetween(w, a.civId, b.civId, 'embargo')
/** A trade treaty: safe conduct, agreed measures and low tolls. */
const accord = (w: World, a: Settlement, b: Settlement): boolean => a.civId !== b.civId && !!a.civId && !!b.civId && !!treatyBetween(w, a.civId, b.civId, 'trade')
/** What the way costs under a treaty as a share of the usual, how much more each side dares to send, and the toll taken of the profit. */
const PACT_FREIGHT = 0.65
const PACT_LOAD = 1.4
const PACT_DUTY = 0.03
/** Hungry towns do not wait for merchants: this share of their people go out with sacks and barrows to fetch grain. */
const FETCHERS = 0.05
const landSpeed = (s: Settlement): number => clamp(Math.sqrt(s.mods[M.land_travel]), 0.7, 4)
const range = (s: Settlement): number => (s.mobile ? 5 : 9) * landSpeed(s) + 8 * Math.min(3, seamanship(s))
const roomForRoutes = (s: Settlement): number => (s.mobile ? 2 : Math.min(12, 3 + Math.floor(s.population / 120)))
/** Bulk a place can send along one of its routes at a time. Money troubles keep merchants at home. */
function capacity(w: World, s: Settlement, routes: number): number {
  const civ = civOf(w, s), nerve = civ ? (1 - 0.5 * civ.crisis) * (civ.currency ? 1 - 0.5 * Math.min(1, civ.currency.inflation) : 1) : 1
  const carts = clamp(s.mods[M.trade], 0.5, 6) * landSpeed(s) * (civ?.currency ? 1.25 : 1)
  return (GIFTS + (LOAD_PER_TRADER * (s.labor[O.trader] + 0.7 * s.labor[O.sailor])) / Math.max(1, routes)) * carts * nerve
}

interface Cargo { good: number; amount: number; gain: number }
/** The load that earns most between two places: price difference, less carriage, on the amount that would even out the two stores. */
function bestCargo(season: Season, from: Settlement, to: Settlement, capacityOfRoute: number, effort: number, treaty: boolean): Cargo | null {
  const a = season.slot.get(from.id)! * N_GOODS, b = season.slot.get(to.id)! * N_GOODS
  const fee = (FREIGHT * effort * (treaty ? PACT_FREIGHT : 1)) / landSpeed(from), usual = capacityOfRoute * (treaty ? PACT_LOAD : 1)
  let best: Cargo | null = null
  for (let g = 0; g < N_GOODS; g++) {
    const have = from.stock[g]
    if (g === G.energy || have < 0.5) continue
    const margin = VALUE[g] * (to.price[g] - from.price[g]) - BULK[g] * fee
    if (margin <= 0.08 * VALUE[g]) continue
    const mine = season.goals[a + g] + 0.01, theirs = season.goals[b + g]
    const even = (have * theirs - to.stock[g] * mine) / (mine + theirs)
    const room = g === G.food && to.hungerSeasons > 0 ? usual + LOAD_PER_TRADER * FETCHERS * to.population : usual
    const amount = Math.min(0.8 * even, 0.6 * have, room / BULK[g])
    if (amount > 0.05 && amount * margin > (best?.gain ?? 0)) best = { good: g, amount, gain: amount * margin }
  }
  return best
}

/** The resident who leads the caravan: the most skilled merchant, or whoever bargains best. */
function leadTrader(season: Season, s: Settlement): number {
  const known = season.leaders.get(s.id)
  if (known !== undefined) return known
  const { ctx } = season, p = ctx.w.people, skill = SKILLS.indexOf('trading')
  let best = -1, top = -1
  for (const r of ctx.residents(s.id)) {
    if (p.army[r] || p.health[r] < 0.4 || ctx.tick - p.bornTick[r] < 15 * 4) continue
    const score = p.skills[r * N_SKILLS + skill] + (isMerchant(p.occupation[r]) ? 300 : 0)
    if (score > top) { top = score; best = r }
  }
  const id = best < 0 ? 0 : p.id[best]
  season.leaders.set(s.id, id)
  return id
}

function send(season: Season, route: TradeRoute, from: Settlement, to: Settlement, cargo: Cargo, effort: number): number {
  const { ctx } = season, { w } = ctx
  const amount = load(from, cargo.good, cargo.amount)
  if (amount <= 0) return 0
  const arriveTick = ctx.tick + Math.max(1, Math.ceil(effort / (PACE * landSpeed(from))))
  const c = w.caravans.create((id) => ({ id, routeId: route.id, good: cargo.good, amount, departTick: ctx.tick, arriveTick, from: from.id, to: to.id, traderId: leadTrader(season, from) }))
  ctx.schedule(arriveTick, 'economy:arrive', { caravanId: c.id })
  if (!route.goods.includes(cargo.good)) route.goods.push(cargo.good)
  return amount
}

/** One yearly exchange. Goods are bartered for goods; what one side cannot match is paid from its public chest, or shared among kin. */
function exchange(season: Season, route: TradeRoute, a: Settlement, b: Settlement, effort: number, routes: Map<number, number>): void {
  const { w } = season.ctx, treaty = accord(w, a, b)
  const out = bestCargo(season, a, b, capacity(w, a, routes.get(a.id) ?? 1), effort, treaty), back = bestCargo(season, b, a, capacity(w, b, routes.get(b.id) ?? 1), effort, treaty)
  const worth = (c: Cargo | null): number => (c ? (c.amount * VALUE[c.good] * (a.price[c.good] + b.price[c.good])) / 2 : 0)
  const settle = (c: Cargo, seller: Settlement, buyer: Settlement, returned: number): void => {
    const price = worth(c), owed = price - returned
    if (owed > 0 && !(a.civId && a.civId === b.civId)) {
      const paid = Math.min(owed, 0.5 * buyer.treasury)
      buyer.treasury -= paid
      seller.treasury += paid
      // Nobody gives away much more than they get.
      c.amount *= Math.min(1, (1.3 * returned + paid + 0.5 * GIFTS) / price)
    }
    send(season, route, seller, buyer, c, effort)
  }
  const outWorth = worth(out), backWorth = worth(back)
  if (out) settle(out, a, b, backWorth)
  if (back) settle(back, b, a, outWorth)
}

function closeRoute(ctx: SimContext, route: TradeRoute, a: Settlement | undefined, b: Settlement | undefined, why?: { title: string; cause: string; causes: number[] }): void {
  route.closedTick = ctx.tick
  if (!why || !a || !b || a.population + b.population < 80 || (a.civId === b.civId && a.population + b.population < 500)) return
  ctx.emit({
    type: 'trade_route', importance: 1, title: why.title, description: `The route between ${a.name} and ${b.name} had been open for ${Math.max(1, Math.round((ctx.tick - route.openedTick) / 4))} years and carried ${route.goods.slice(0, 4).map(name).join(', ') || 'little'}.`,
    cause: why.cause, causes: why.causes, cell: a.cell, settlements: [a.id, b.id], civs: [a.civId, b.civId], consequences: [`${a.name} and ${b.name} lost each other's goods`], key: `trade-closed:${tradersOf(a, b)}`, keyYears: 25,
  })
}

/** Yearly upkeep of a route: is it still possible, allowed and worthwhile? Then goods set out. In between, only hunger sends people on the road. */
function serviceRoute(season: Season, route: TradeRoute, routes: Map<number, number>, yearly: boolean): void {
  const { ctx } = season, { w } = ctx
  const a = w.settlements.get(route.from), b = w.settlements.get(route.to)
  if (!yearly && !(a?.hungerSeasons || b?.hungerSeasons)) return
  if (yearly) route.volume *= 0.5
  if (!a || !b || a.endedTick >= 0 || b.endedTick >= 0) { closeRoute(ctx, route, a, b); return }
  const war = atWar(w, a, b)
  if (war) {
    const event = w.wars.get(war)
    closeRoute(ctx, route, a, b, { title: `War cut the trade between ${a.name} and ${b.name}`, cause: `The peoples of ${a.name} and ${b.name} were at war${event ? ` in the ${event.name}` : ''}`, causes: [event?.eventId ?? 0] })
    return
  }
  const ban = embargoed(w, a, b) ? treatyBetween(w, a.civId, b.civId, 'embargo') : undefined
  if (ban) { closeRoute(ctx, route, a, b, { title: `${a.name} and ${b.name} stopped trading`, cause: `An embargo forbade trade: ${ban.name}`, causes: [ban.eventId] }); return }
  // Warfare decides who blocks a route and says so; nothing moves until the way is clear again.
  if (route.blockedBy && !w.wars.find((x) => x.endTick < 0 && (x.attackers.includes(route.blockedBy) || x.defenders.includes(route.blockedBy)))) route.blockedBy = 0
  if (route.blockedBy || a.besiegedBy || b.besiegedBy) return
  // Bands wander, so their end of the path moves.
  const sea = Math.max(seamanship(a), seamanship(b))
  let near = route.path[route.path.length - 1] === b.cell
  if (near) { near = false; eachNeighbor(w.planet.grid, a.cell, (n) => { if (n === route.path[0]) near = true }) }
  let effort = near ? routeEffort(w, a.cell, route.path, sea) : Infinity
  if (effort === Infinity) {
    const again = plot(w, a, b, sea)
    if (!again) { closeRoute(ctx, route, a, b); return }
    route.path = again.path
    route.bySea = again.bySea
    effort = again.cost
  }
  exchange(season, route, a, b, effort, routes)
  if (route.volume < 0.2 && ctx.tick - route.openedTick > 60) closeRoute(ctx, route, a, b)
}

/** Finds a way between two places, or null when there is none worth the effort. */
function plot(w: World, a: Settlement, b: Settlement, sea: number): { path: number[]; cost: number; bySea: boolean } | null {
  const apart = cellsApart(w, a.cell, b.cell)
  const found = findPath(w.planet.grid, a.cell, b.cell, carriage(w, sea), Math.min(900, 120 + Math.round(25 * apart)))
  if (!found || found.cost > 12 * apart + 12) return null
  const wet = found.path.filter((c) => w.planet.water[c] !== WATER_NONE).length
  return { ...found, bySea: wet * 2 > found.path.length }
}

/** Who trades with whom, for history: two states, or two places when at least one has no state or both share one. */
const tradersOf = (a: Settlement, b: Settlement): string => {
  const [x, y] = a.civId && b.civId && a.civId !== b.civId ? [a.civId, b.civId] : [a.id, b.id]
  return `${x === a.id && y === b.id ? '' : 'civ'}${Math.min(x, y)}:${Math.max(x, y)}`
}
const pairKey = (a: number, b: number): number => Math.min(a, b) * 1_048_576 + Math.max(a, b)

/** Lets one settlement look for a partner it knows whose prices differ enough to pay for the journey. */
function seekPartner(season: Season, a: Settlement, open: ReadonlySet<number>, routes: Map<number, number>): void {
  const { ctx, places } = season, { w } = ctx
  if (a.population < 10 || a.besiegedBy || (routes.get(a.id) ?? 0) >= roomForRoutes(a)) return
  const far = range(a), room = capacity(w, a, (routes.get(a.id) ?? 0) + 1)
  let best: Settlement | null = null, top = WORTHWHILE, deal: Cargo | null = null
  for (const b of places) {
    if (b === a || b.population < 10 || b.besiegedBy || open.has(pairKey(a.id, b.id)) || (routes.get(b.id) ?? 0) >= roomForRoutes(b)) continue
    const apart = cellsApart(w, a.cell, b.cell)
    if (apart > Math.max(far, range(b)) || (b.mobile && apart > 6)) continue
    if (apart > 2.5 && !knows(w, a.mapId, b.cell) && !knows(w, b.mapId, a.cell)) continue
    if (atWar(w, a, b) || embargoed(w, a, b)) continue
    const effort = 2.6 * apart
    const treaty = accord(w, a, b)
    const out = bestCargo(season, a, b, room, effort, treaty), back = bestCargo(season, b, a, capacity(w, b, (routes.get(b.id) ?? 0) + 1), effort, treaty)
    const gain = (out?.gain ?? 0) + (back?.gain ?? 0) + (out && back ? 0.5 * Math.min(out.gain, back.gain) : 0)
    if (gain > top) { top = gain; best = b; deal = (out?.gain ?? 0) >= (back?.gain ?? 0) ? out : back }
  }
  if (!best || !deal) return
  const way = plot(w, a, best, Math.max(seamanship(a), seamanship(best)))
  if (way) openRoute(ctx, a, best, way, deal)
}

function openRoute(ctx: SimContext, a: Settlement, b: Settlement, way: { path: number[]; bySea: boolean }, deal: Cargo): void {
  const { w } = ctx, g = deal.good
  w.tradeRoutes.create((id) => ({ id, from: a.id, to: b.id, path: way.path, volume: 0, goods: [], openedTick: ctx.tick, closedTick: -1, bySea: way.bySea, blockedBy: 0 }))
  const abroad = a.civId !== b.civId && !!a.civId && !!b.civId
  if (abroad && !relationOf(w, a.civId, b.civId)) contact(ctx, a.civId, b.civId, `traders travelled between ${a.name} and ${b.name}`)
  // Between two states the first route is news; inside one, only trade between large towns.
  if (a.mobile || b.mobile || a.population + b.population < (abroad ? 160 : 500)) return
  const [seller, buyer] = a.price[g] <= b.price[g] ? [a, b] : [b, a]
  const km = Math.round(way.path.length * cellSizeKm(w.planet))
  ctx.emit({
    type: 'trade_route', importance: abroad ? 2 : 1, title: `${a.name} and ${b.name} began to trade`, description: `Traders now travel ${km} km ${way.bySea ? 'by sea' : 'overland'} between ${a.name} and ${b.name}.`,
    cause: `${name(g)} cost ${(buyer.price[g] / Math.max(0.01, seller.price[g])).toFixed(1)} times as much in ${buyer.name} as in ${seller.name}, which had ${Math.round(seller.stock[g])} units in store`,
    cell: a.cell, settlements: [a.id, b.id], civs: [a.civId, b.civId], data: { km, good: name(g) }, key: `trade:${tradersOf(a, b)}`, keyYears: abroad ? 60 : 200,
  })
}

/** Runs a quarter of the routes and those that hungry places depend on, and lets some settlements look for new partners. */
export function runTrade(season: Season): void {
  const { ctx, places } = season, { w } = ctx
  const routes = new Map<number, number>(), open = new Set<number>()
  for (const r of w.tradeRoutes) {
    if (r.closedTick >= 0) continue
    open.add(pairKey(r.from, r.to))
    routes.set(r.from, (routes.get(r.from) ?? 0) + 1)
    routes.set(r.to, (routes.get(r.to) ?? 0) + 1)
  }
  if (open.size > 0) for (const r of w.tradeRoutes.all()) if (r.closedTick < 0) serviceRoute(season, r, routes, ((ctx.tick + r.id) & 3) === 0)
  if (places.length < 2) return
  // A hungry town asks around at once; others get round to it when their turn comes.
  for (const s of places) if (s.hungerSeasons > 0 && !s.mobile && ((ctx.tick + s.id) & 3) === 0) seekPartner(season, s, open, routes)
  for (let k = 0, turns = places.length > 40 ? 2 : 1; k < turns; k++) seekPartner(season, places[(ctx.tick * turns + k) % places.length], open, routes)
}

/** Old closed routes are dropped; history keeps their events. */
export function forgetRoutes(w: World): void {
  for (const r of w.tradeRoutes.filter((x) => x.closedTick >= 0 && w.tick - x.closedTick > 120)) w.tradeRoutes.remove(r.id)
}

/** A caravan reaches its goal: goods change hands and its leader earns the difference in price. */
export function arrive(ctx: SimContext, payload: Record<string, unknown>): void {
  const { w } = ctx, p = w.people
  const c = w.caravans.get(payload['caravanId'] as number)
  if (!c) return
  w.caravans.remove(c.id)
  const route = w.tradeRoutes.get(c.routeId), from = w.settlements.get(c.from), to = w.settlements.get(c.to)
  const length = route?.path.length ?? 1, rng = ctx.rng(`economy:caravan:${c.id}`)
  const boats = from ? Math.max(1, seamanship(from)) : 1
  if (rng.chance(route?.bySea ? Math.min(0.2, (0.01 + 0.002 * length) / boats) : Math.min(0.1, 0.0015 * length))) {
    loseOnRoad(w, c.good, c.amount)
    if (route?.bySea && p.isAlive(c.traderId) && rng.chance(0.6)) ctx.kill(p.row(c.traderId), 'drowning', { detail: `lost at sea carrying ${name(c.good)} from ${from?.name ?? 'home'} to ${to?.name ?? 'market'}` })
    return
  }
  const shut = !to || to.endedTick >= 0 || !!to.besiegedBy || (!!from && atWar(w, from, to) > 0)
  if (shut) {
    // Turned back at a closed gate; with no home left either, the goods are gone.
    if (from && from.endedTick < 0) unload(w, from, c.good, c.amount)
    else loseOnRoad(w, c.good, c.amount)
    return
  }
  unload(w, to, c.good, c.amount)
  const value = VALUE[c.good]
  if (route) route.volume += 0.5 * c.amount * value * (from ? (from.price[c.good] + to.price[c.good]) / 2 : to.price[c.good])
  if (!from) return
  // The first bale fetches the price of a hungry market, the last one hardly pays the way: on average half the gap is earned.
  const margin = 0.5 * c.amount * Math.max(0, value * (to.price[c.good] - from.price[c.good]) - (BULK[c.good] * FREIGHT * 2.6 * length) / landSpeed(from))
  const host = civOf(w, to), foreign = from.civId !== to.civId
  const duty = margin * (foreign && host ? (accord(w, from, to) ? PACT_DUTY : host.laws.some((l) => l.law === 'protectionism') ? 0.25 : host.laws.some((l) => l.law === 'free_trade') ? 0.02 : 0.1) : 0.03)
  to.treasury += duty
  shareProfit(ctx, from, c.traderId, margin - duty)
}
