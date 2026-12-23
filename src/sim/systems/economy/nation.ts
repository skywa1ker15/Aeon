import { N_GOODS, TECHS } from '../../constants.ts'
import { clamp, clamp01 } from '../../core/dmath.ts'
import type { Civ, HistoricalEvent, Settlement, SimContext, World } from '../../types.ts'
import { word } from '../language.ts'
import { hasTech } from '../technology.ts'
import { G } from './goods.ts'
import type { Season } from './turn.ts'

/** Yearly pay of a soldier, in units of food. */
const SOLDIER_PAY = 2
/** Share of a year's output that a careful government keeps in hand. */
const RESERVE = 0.2
/** How far a coin's worth falls before it is replaced: old coins for one new one. */
const WORN = 1000
const SERIES_STEP = 20, SERIES_MAX = 600

interface Totals { places: Settlement[]; people: number; output: number; before: number; hungry: number; trade: number; security: number }

const pct = (x: number): string => `${Math.round(100 * Math.abs(x))}%`

/** Yearly reckoning for every civ and the world, held in winter. */
export function reckon(season: Season): void {
  const { ctx, places } = season, { w } = ctx
  const totals = new Map<number, Totals>()
  let output = 0, people = 0, unequal = 0
  for (const s of places) {
    const books = s.accounts
    if (!books) continue
    output += books.output
    people += s.population
    unequal += s.inequality * s.population
    let t = totals.get(s.civId)
    if (!t) totals.set(s.civId, (t = { places: [], people: 0, output: 0, before: 0, hungry: 0, trade: 0, security: 0 }))
    t.places.push(s)
    t.people += s.population
    t.output += books.output
    t.before += books.lastOutput
    t.security += Math.min(2, s.foodSecurity) * s.population
    if (s.hungerSeasons > 0) t.hungry += s.population
    books.lastOutput = books.output
  }
  let trade = 0
  for (const r of w.tradeRoutes) {
    if (r.closedTick >= 0) continue
    trade += r.volume
    const a = totals.get(w.settlements.get(r.from)?.civId ?? 0), b = totals.get(w.settlements.get(r.to)?.civId ?? 0)
    if (a) a.trade += r.volume
    if (b && b !== a) b.trade += r.volume
  }
  for (const civ of ctx.civs()) { const t = totals.get(civ.id); if (t && t.people > 0) nationalYear(ctx, civ, t) }

  const e = w.economy
  e.worldOutput = output
  e.tradeVolume = trade
  if (people > 0) for (let g = 0; g < N_GOODS; g++) {
    let sum = 0
    for (const s of places) sum += s.price[g] * s.population
    e.prices[g] = sum / people
  }
  if (Math.floor(ctx.tick / SERIES_STEP) !== Math.floor((ctx.tick - 4) / SERIES_STEP)) {
    const q = e.series
    q.tick.push(ctx.tick); q.output.push(Math.round(output)); q.trade.push(Math.round(10 * trade) / 10); q.inequality.push(people > 0 ? Math.round((1000 * unequal) / people) / 1000 : 0)
    if (q.tick.length > SERIES_MAX) for (const k of ['tick', 'output', 'trade', 'inequality'] as const) q[k] = q[k].filter((_, i) => i % 2 === 0 || i === q[k].length - 1)
  }
}

function nationalYear(ctx: SimContext, civ: Civ, t: Totals): void {
  const { w } = ctx
  const change = t.before > 0 ? clamp(t.output / t.before - 1, -0.6, 0.6) : 0
  civ.output = t.output
  civ.growth += 0.5 * (change - civ.growth)
  const war = w.wars.find((x) => x.endTick < 0 && (x.attackers.includes(civ.id) || x.defenders.includes(civ.id)))
  const unpaid = money(ctx, civ, t, war?.eventId ?? 0, war?.name ?? '')
  // What lies in the treasury beyond a prudent reserve is spent on granaries, roads and feasts in the towns it came from.
  const works = 0.5 * Math.max(0, civ.treasury - RESERVE * t.output)
  if (works > 0) spend(civ, t.places.filter((s) => !s.occupierId || s.occupierId === civ.id), works)

  // Economic strain from every side; it builds faster than it heals. Politics weighs it with everything else that can go wrong.
  const inflation = civ.currency?.inflation ?? 0
  const strain = clamp01(4.5 * Math.max(0, -civ.growth - 0.03) + 0.7 * (t.hungry / t.people) + 1.2 * Math.max(0, inflation - 0.15) + 0.25 * unpaid)
  const before = civ.strain ?? 0, now = clamp01(before + (strain > before ? 0.5 : 0.25) * (strain - before))
  civ.strain = now
  if (t.people < 100) return
  if (before < 0.4 && now >= 0.4) reportCrisis(ctx, civ, t, { inflation, unpaid, warId: war?.eventId ?? 0 })
  else if (now < 0.1 && civ.growth > 0.09 && t.hungry === 0 && t.output > 4.5 * t.people) reportBoom(ctx, civ, t)
}

/** Public money goes to the towns the state still holds, by their size. */
function spend(civ: Civ, places: readonly Settlement[], amount: number): void {
  const people = places.reduce((n, s) => n + s.population, 0)
  if (people === 0) return
  civ.treasury -= amount
  for (const s of places) s.treasury += (amount * s.population) / people
}

/** Coins and what they are worth. Returns the share of soldiers' pay the treasury cannot meet. */
function money(ctx: SimContext, civ: Civ, t: Totals, warEvent: number, warName: string): number {
  const owed = SOLDIER_PAY * civ.soldiers * (warEvent ? 1.5 : 1)
  const short = Math.max(0, owed - 0.7 * Math.max(0, civ.treasury))
  const unpaid = owed > 1 ? short / owed : 0
  if (!civ.currency) { mintFirstCoins(ctx, civ, t); return unpaid }
  const c = civ.currency
  // Rulers who cannot pay stretch the metal: more coins chase the same goods.
  const minted = short * clamp(1.1 - civ.government.legitimacy * 0.5 + 0.3 * civ.government.corruption, 0.3, 1)
  civ.treasury += minted
  const banks = civ.institutions.some((i) => i.kind === 'bank') ? 0.6 : 1
  const target = clamp((2.5 * minted * banks) / Math.max(1, t.output) + 0.5 * Math.max(0, -civ.growth - 0.05) + (warEvent ? 0.03 : 0) + 0.01, 0, 3)
  const was = c.inflation
  c.inflation = Math.max(0, was + (target > was ? 0.5 : 0.35) * (target - was))
  c.level = (c.level ?? 1) * (1 + c.inflation)
  // Sacks of worn coin are called in once the trouble is over, or when they are worth nothing at all.
  if (c.level >= WORN && (c.inflation < 0.1 || c.level >= WORN * WORN)) {
    ctx.emit({
      type: 'currency', importance: 1, title: `${civ.name} struck the ${c.name} anew`, description: `People handed in ${WORN} old ${c.name} for one new one. Prices were written in the new coin from then on.`,
      cause: `What cost one ${c.name} when the coinage began had come to cost ${Math.round(c.level)}`, causes: [warEvent], cell: capital(ctx.w, civ, t).cell, civs: [civ.id], people: [civ.leaderId], data: { level: Math.round(c.level) }, key: `recoinage:${civ.id}`, keyYears: 10,
    })
    c.level /= WORN
  }
  if (was < 0.2 && c.inflation >= 0.2) {
    ctx.emit({
      type: 'currency', importance: 2, title: `The ${c.name} lost its value`, description: `In ${civ.name} the same goods cost ${pct(c.inflation)} more ${c.name} than a year before, as ${Math.round(minted)} units' worth of new coin went into circulation. What cost 100 when the coinage began now cost ${Math.round(100 * c.level)}.`,
      cause: `The treasury of ${civ.name} was ${Math.round(short)} units short of paying ${civ.soldiers} soldiers${warName ? ` in the ${warName}` : ''} and made up the difference with debased coin`,
      causes: [warEvent], cell: capital(ctx.w, civ, t).cell, civs: [civ.id], people: [civ.leaderId], consequences: ['Savings lose value and merchants travel less'], data: { inflation: Math.round(100 * c.inflation), priceLevel: Math.round(100 * c.level) }, key: `inflation:${civ.id}`, keyYears: 30,
    })
  }
  return unpaid * 0.4
}
const capital = (w: World, civ: Civ, t: Totals): Settlement => w.settlements.get(civ.capitalId) ?? t.places[0]

/** Money appears when people who know of coin trade enough to need it. */
function mintFirstCoins(ctx: SimContext, civ: Civ, t: Totals): void {
  const seat = capital(ctx.w, civ, t), minter = hasTech(seat, 'currency') ? seat : t.places.find((s) => hasTech(s, 'currency'))
  if (!minter || t.people < 120 || t.trade < 0.02 * t.output) return
  const gold = minter.stock[G.gold], metal = gold >= 1 ? 'gold' : minter.stock[G.copper] >= 1 ? 'copper' : 'stamped tokens'
  const coin = word(ctx.w, civ.languageId, 'money'), name = coin.charAt(0).toUpperCase() + coin.slice(1)
  const invention = ctx.w.tech.first[TECHS.indexOf('currency')]
  ctx.emit({
    type: 'currency', importance: 3, title: `${civ.name} began to use the ${name}`, description: `${minter.name} issued the ${name}, made of ${metal}, and people of ${civ.name} began to price goods in it.`,
    cause: `Trade worth ${Math.round(t.trade)} units of food a year passed through ${civ.name}, more than barter could settle`, causes: [invention?.eventId ?? 0], cell: minter.cell, settlements: [minter.id], civs: [civ.id], people: [civ.leaderId],
    consequences: ['Merchants carry larger loads', 'The treasury can stretch its money in hard times'], data: { currency: name, trade: Math.round(t.trade) }, key: `currency:${civ.id}`, keyYears: 1e6,
  })
  civ.currency = { name, sinceTick: ctx.tick, inflation: 0.01, level: 1 }
  if (invention?.eventId) ctx.consequence(invention.eventId, `${civ.name} issued the ${name}`)
}

/** The latest event of some kinds that touched a civ within `years`. */
const lastOf = (ctx: SimContext, civ: Civ, types: ReadonlySet<string>, years: number): HistoricalEvent | undefined =>
  ctx.w.history.recent.findLast((e) => ctx.tick - e.tick <= years * 4 && types.has(e.type) && e.civs.includes(civ.id))
const SHOCKS = new Set(['famine', 'drought', 'flood', 'hurricane', 'eruption', 'earthquake', 'tsunami', 'blight', 'epidemic', 'pandemic', 'war_declared', 'occupation', 'siege', 'blockade', 'resource_depleted', 'embargo', 'rebellion', 'revolution', 'civ_split'])
const LIFTS = new Set(['invention', 'discovery', 'knowledge_spread', 'trade_route', 'peace', 'reform', 'treaty', 'currency', 'civ_merged', 'building'])

function reportCrisis(ctx: SimContext, civ: Civ, t: Totals, x: { inflation: number; unpaid: number; warId: number }): void {
  const reasons: [number, string][] = [
    [-civ.growth, `output fell ${pct(civ.growth)} in a year`],
    [t.hungry / t.people, `${t.hungry} of ${t.people} people went hungry`],
    [x.inflation, `goods cost ${pct(x.inflation)} more ${civ.currency?.name ?? 'coin'} than a year before`],
    [0.5 * x.unpaid, `the treasury could not pay ${pct(x.unpaid)} of its soldiers' wages`],
  ]
  const why = reasons.filter(([k]) => k > 0.04).sort((a, b) => b[0] - a[0]).slice(0, 2).map(([, text]) => text)
  const shock = lastOf(ctx, civ, SHOCKS, 6)
  const worst = t.places.reduce((a, b) => (b.foodSecurity < a.foodSecurity ? b : a))
  ctx.emit({
    type: 'economic_crisis', importance: t.people >= 1000 ? 3 : 2, title: `Economic crisis in ${civ.name}`,
    description: `In ${civ.name}, ${why.join(' and ') || 'work and trade shrank'}. The ${t.people} people of ${civ.name} now make goods worth ${(t.output / t.people).toFixed(1)} units of food each a year.`,
    cause: shock ? `${shock.title}; ${why[0] ?? 'output fell'}` : (why[0] ? `In ${civ.name}, ${why[0]}` : `Stores ran down in ${worst.name}`), causes: [shock?.id ?? 0, x.warId], cell: worst.cell, settlements: [worst.id], civs: [civ.id],
    consequences: ['Merchants keep to safe routes until it passes'], data: { output: Math.round(t.output), growth: Math.round(100 * civ.growth), inflation: Math.round(100 * x.inflation) }, key: `crisis:${civ.id}`, keyYears: 25,
  })
}

function reportBoom(ctx: SimContext, civ: Civ, t: Totals): void {
  const lift = lastOf(ctx, civ, LIFTS, 12)
  const best = t.places.reduce((a, b) => (b.accounts!.output / Math.max(1, b.population) > a.accounts!.output / Math.max(1, a.population) ? b : a))
  const share = t.trade / Math.max(1, t.output)
  ctx.emit({
    type: 'economic_boom', importance: t.people >= 1500 ? 3 : 2, title: `Good years in ${civ.name}`,
    description: `Output in ${civ.name} grew ${pct(civ.growth)} in a year to ${(t.output / t.people).toFixed(1)} units of food per person. ${best.name} produced the most per head.`,
    cause: lift ? `${lift.title}, and stores covered ${pct(t.security / t.people)} of the food needed` : share > 0.05 ? `Trade worth ${Math.round(t.trade)} units a year brought ${civ.name} what it lacked` : `Good harvests left ${civ.name} with ${pct(t.security / t.people)} of the food it needed`,
    causes: [lift?.id ?? 0], cell: best.cell, settlements: [best.id], civs: [civ.id], data: { output: Math.round(t.output), growth: Math.round(100 * civ.growth) }, key: `boom:${civ.id}`, keyYears: 40,
  })
}
