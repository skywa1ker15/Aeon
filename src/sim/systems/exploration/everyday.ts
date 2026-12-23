/** How maps grow without any expedition: daily rounds, marches, trade, alliances and satellites. */
import { GOODS, MODS, OCCUPATIONS } from '../../constants.ts'
import type { Occupation } from '../../constants.ts'
import { clamp } from '../../core/dmath.ts'
import { cellAreaKm2, cellSizeKm, isCoastal } from '../../core/geo.ts'
import { cellsWithin, disc } from '../../core/grid.ts'
import type { Rng } from '../../core/rng.ts'
import type { KnowledgeMap, Settlement, SimContext, TradeRoute } from '../../types.ts'
import { addStock, takeStock } from '../economy.ts'
import { hasTech } from '../technology.ts'
import { explorationState } from './expeditions.ts'
import { capital, emitNew, list, meet, nameFeatures, num, phrase, relativeTo } from './finds.ts'
import { chart, fade, mapOf, reconcileMaps, reveal, revealAll, shareAround, shareDeposits, shareMap } from './maps.ts'
import { satelliteEvent, satellitesOver } from './orbit.ts'
import { alongside, frontier, landCraft, seaCraft, travel } from './travel.ts'
import type { Craft } from './travel.ts'

const LAND_TRAVEL = MODS.indexOf('land_travel'), LUXURIES = GOODS.indexOf('luxuries')
const OCC = Object.fromEntries(OCCUPATIONS.map((o, i) => [o, i])) as Record<Occupation, number>
/** How far ordinary work takes people from home on foot. */
const HOME_KM = 32

const mobility = (s: Settlement): number => Math.sqrt(clamp(s.mods[LAND_TRAVEL]!, 0.5, 8))
const homeRings = (ctx: SimContext, s: Settlement): number => clamp(Math.round((HOME_KM * mobility(s)) / cellSizeKm(ctx.w.planet)), 1, 3)
/** Two peoples or places drawing on different maps. */
const apart = (ctx: SimContext, a: Settlement | undefined, b: Settlement | undefined): boolean => !!a && !!b && a.endedTick < 0 && b.endedTick < 0 && mapOf(ctx.w, a) !== mapOf(ctx.w, b)

/** Once a year per settlement: the home range, and trips by hunters, herders, fishers and sailors to its unknown edge. */
export function roam(ctx: SimContext, s: Settlement): void {
  const { w } = ctx
  const map = w.maps.get(mapOf(w, s))
  if (!map) return
  const rings = homeRings(ctx, s)
  reveal(w, map.id, s.cell, rings)
  const nearby = new Set(rings < 3 ? disc(w.planet.grid, s.cell, rings + 1) : cellsWithin(w.planet.grid, s.cell, rings + 1))
  const rng = ctx.rng(`roam:${s.id}`)
  const l = s.labor
  const rangers = l[OCC.hunter]! + l[OCC.explorer]! + 0.5 * (l[OCC.herder]! + l[OCC.trader]!) + 0.3 * l[OCC.forager]!
  if (rng.chance((0.7 * rangers) / (rangers + 6))) wander(ctx, rng, map, landCraft(s), s, 70 + 60 * mobility(s), nearby)
  const crews = l[OCC.sailor]! + 0.5 * l[OCC.fisher]!
  const boat = crews > 0 && isCoastal(w.planet, s.cell) ? seaCraft(s) : null
  if (boat && rng.chance((0.7 * crews) / (crews + 6))) wander(ctx, rng, map, boat, s, 90 + Math.min(300, boat.reachKm), nearby)
  for (const c of nearby) {
    const id = w.planet.settlementAt[c]!
    const other = id && id !== s.id ? w.settlements.get(id) : undefined
    if (other && other.endedTick < 0) meet(ctx, s, other, `people from ${s.name} came upon ${other.mobile ? `the ${other.name} band` : other.name} while ${crews > rangers ? 'fishing' : 'hunting and gathering'} away from home`)
  }
}
function wander(ctx: SimContext, rng: Rng, map: KnowledgeMap, craft: Craft, s: Settlement, km: number, seen: Set<number>): void {
  // On a coarse grid a trip still has to leave the neighbouring cells.
  const rangeKm = Math.max(km, 2.5 * cellSizeKm(ctx.w.planet))
  const target = frontier(ctx.w, rng, map, s.cell, rangeKm, craft.mode, 6, 2)
  if (target < 0) return
  const { cells } = travel(ctx.w, rng, map, craft, s.cell, target, rangeKm)
  for (const c of cells) reveal(ctx.w, map.id, c, 0)
  for (const c of alongside(ctx.w.planet, cells)) seen.add(c)
}

/** Armies see the country they march through. */
export function followArmies(ctx: SimContext): void {
  for (const a of ctx.w.armies) {
    const civ = ctx.w.civs.get(a.civId)
    if (civ) reveal(ctx.w, civ.mapId, a.cell, 1)
  }
}

/** One sheet in this many is on offer along a trade route each year. */
const SHEETS = 12
/** Caravans learn the road and tell each end about the country around the other. Chart makers sell what they have drawn. */
function trade(ctx: SimContext, r: TradeRoute): void {
  const { w } = ctx
  const a = w.settlements.get(r.from), b = w.settlements.get(r.to)
  if (r.closedTick >= 0 || r.blockedBy || !a || !b || !apart(ctx, a, b)) return
  const ma = mapOf(w, a), mb = mapOf(w, b)
  for (const c of r.path) { reveal(w, ma, c, 0); reveal(w, mb, c, 0) }
  shareAround(w, ma, mb, a.cell, 3)
  shareAround(w, mb, ma, b.cell, 3)
  meet(ctx, a, b, `traders began to travel ${r.bySea ? 'by sea ' : ''}between ${a.name} and ${b.name}`)
  sellCharts(ctx, r, a, b)
  sellCharts(ctx, r, b, a)
}
function sellCharts(ctx: SimContext, r: TradeRoute, seller: Settlement, buyer: Settlement): void {
  const { w } = ctx
  if (!hasTech(seller, 'cartography')) return
  const from = w.maps.get(mapOf(w, seller))!, to = w.maps.get(mapOf(w, buyer))!
  const sheet = (ctx.year + r.id) % SHEETS
  const news = chart(from, to, sheet, SHEETS, false)
  const area = news * cellAreaKm2(w.planet)
  const price = area / 40000
  if (area < 5000 || buyer.stock[LUXURIES]! < price) return
  const paid = takeStock(ctx, buyer, 'luxuries', price)
  if (paid <= 0) return
  addStock(ctx, seller, 'luxuries', paid)
  chart(from, to, sheet, SHEETS, true)
  // A sheet covers every twelfth word of the map; mines and seams are marked on it.
  shareDeposits(w, from, to, (cell) => (cell >>> 5) % SHEETS === sheet)
  if (news < 0.02 * w.planet.grid.count) return
  ctx.emit({
    type: 'exploration', importance: 1, title: `${seller.name} sold charts to ${buyer.name}`,
    description: `Traders carried charts from ${seller.name} to ${buyer.name} showing ${num(area)} square km its people had never seen. They paid with ${Math.max(1, Math.round(paid))} loads of luxuries.`,
    cause: `${seller.name} had map makers, and a trade route joined it to ${buyer.name}`, cell: buyer.cell, settlements: [seller.id, buyer.id], civs: [seller.civId, buyer.civId],
    data: { newCells: news }, key: `charts:${from.id}:${to.id}`, keyYears: 100,
  })
}

/** Once a year: one map per people, exchanges between peoples, new names, slow forgetting. */
export function yearly(ctx: SimContext): void {
  const { w } = ctx
  const holders = reconcileMaps(ctx)
  if (w.exploration) for (const key of Object.keys(w.exploration.firsts)) {
    const mapId = key.split(':')[1]
    if (mapId && !holders.has(Number(mapId))) delete w.exploration.firsts[key]
  }
  for (const r of w.tradeRoutes) trade(ctx, r)
  for (const t of w.treaties) if (t.kind === 'alliance' && t.endedTick < 0) {
    const maps = t.members.map((id) => w.civs.get(id)).filter((c) => c && c.endedTick < 0).map((c) => c!.mapId)
    // Everything flows to the first member and back out.
    for (const m of maps.slice(1)) shareMap(ctx, m, maps[0]!)
    for (const m of maps.slice(1)) shareMap(ctx, maps[0]!, m)
  }
  for (const [mapId, homes] of holders) {
    if (homes.length === 0) continue
    const map = w.maps.must(mapId)
    if (homes.some((s) => satellitesOver(w, s) > 0)) lookFromOrbit(ctx, map, homes)
    else fade(ctx, map, homes)
    nameHomeland(ctx, mapId, homes[0]!)
  }
}

function nameHomeland(ctx: SimContext, mapId: number, s: Settlement): void {
  const { w } = ctx
  const named = nameFeatures(ctx, mapId, s)
  if (named.length === 0) return
  const people = w.cultures.get(s.cultureId)?.name ?? s.name
  const words = named.map(phrase)
  const great = named.some((f) => f.kind === 'continent' || f.kind === 'ocean')
  ctx.emit({
    type: 'exploration', importance: great ? 2 : 1, title: `The ${people} named ${list(words.length > 2 ? [words[0]!, `${words.length - 1} other places`] : words)}`,
    description: `The ${people} are the first to have names for ${list(words.slice(0, 8))}${words.length > 8 ? ` and ${words.length - 8} more places` : ''}. ${capital(words[0]!)} ${named[0]!.kind === 'mountains' ? 'lie' : 'lies'} ${relativeTo(w, s, named[0]!.cell)}.`,
    cause: `People from ${s.name} had come to know ${num((w.maps.get(mapId)?.count ?? 0) * cellAreaKm2(w.planet))} square km well enough to need names for its landmarks`,
    cell: named[0]!.cell, settlements: [s.id], civs: [s.civId], data: { names: named.length },
  })
}

function lookFromOrbit(ctx: SimContext, map: KnowledgeMap, homes: readonly Settlement[]): void {
  const { w } = ctx
  const news = revealAll(w, map.id)
  if (news === 0) return
  const st = explorationState(w)
  const s = homes.find((x) => satellitesOver(w, x) > 0)!
  const who = w.civs.get(s.civId)?.name ?? s.name
  const first = !st.firsts['orbit']
  const id = emitNew(ctx, {
    type: 'exploration', importance: first ? 4 : 2, title: first ? `${who} photographed the whole planet from orbit` : `${who} mapped the planet from orbit`,
    description: `Satellites run from ${s.name} filled the last ${num(news * cellAreaKm2(w.planet))} square km missing from the maps of ${who}.`,
    cause: `${who} had put satellites into orbit`, causes: [satelliteEvent(w, s)], cell: s.cell, settlements: [s.id], civs: [s.civId],
    consequences: [`No part of the planet is unknown to ${who}`], data: { newCells: news },
  })
  if (first && id) st.firsts['orbit'] = id
}
