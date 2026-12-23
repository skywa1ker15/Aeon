import { CULTURE_AXES, N_GOODS, N_NEEDS, N_OCCUPATIONS, NEEDS } from '../../constants.ts'
import { clamp, clamp01 } from '../../core/dmath.ts'
import { WEAR } from './craft.ts'
import { DECAY, G, M, O } from './goods.ts'
import { MEAT } from './land.ts'
import { foul } from './smoke.ts'
import { gain, lose, use } from './stock.ts'
import type { Turn } from './turn.ts'

const FOOD = NEEDS.indexOf('food')
const HIERARCHY = CULTURE_AXES.indexOf('hierarchy')
const WORN = [...WEAR.keys()].filter((g) => WEAR[g] > 0)
const ROTTING = [...DECAY.keys()].filter((g) => DECAY[g] > 0 && g !== G.food)
/** Share of the need below which the body gets nothing it can live on for long, and from which people feel well fed. Lifecycle counts hunger as dangerous from about two thirds of the need down. */
const STARVING = 0.47, SATED = 0.95
/** Share of the way from well fed to what they now live on that bodies go in a season: their reserves see people through one bad season, not through two. */
const WASTING = 0.7
/** How strongly rank decides who eats in a hungry season where property and rank decide everything else. */
const RANK = 8
/** Food a person needs, by age. */
const appetite = (years: number): number => (years < 6 ? 0.5 : years < 14 ? 0.75 : 1)

/** Feeds everyone from the common stores and writes needs.food. Returns the share of need that was met. */
export function feed(t: Turn, rows: readonly number[]): number {
  const { s, w, ctx } = t, { bornTick, status } = w.people, now = ctx.tick
  let need = 0, standing = 0
  for (const r of rows) {
    const a = appetite((now - bornTick[r]) / 4)
    need += a
    standing += a * status[r]
  }
  t.foodNeed = need
  if (need <= 0) return 1
  // With little in store people eat less now to have something next season.
  const wanted = need * clamp(0.88 + 0.2 * (s.stock[G.food] / need - 1), 0.88, 1)
  const missing = wanted - s.stock[G.food]
  // Animals are slaughtered before anyone starves, but not the whole herd at once.
  if (missing > 0 && s.stock[G.livestock] > 1) gain(w, s, G.food, MEAT * use(w, s, G.livestock, Math.min(missing / MEAT, 0.3 * s.stock[G.livestock])))
  return share(t, rows, use(w, s, G.food, wanted) / need, standing / need)
}

/** Divides the season's food. Equal in good times; when it is short, rank decides as far as the society is unequal. */
function share(t: Turn, rows: readonly number[], ration: number, meanStatus: number): number {
  const { s, w, ctx } = t, { bornTick, status, needs } = w.people, grown = ctx.tick - 14 * 4
  const hierarchy = w.cultures.get(s.cultureId)?.axes[HIERARCHY] ?? 0.5
  const bias = ration < 0.97 ? clamp(0.9 * s.inequality + 0.7 * hierarchy - 0.35, 0, 1) * (1 - ration) * RANK : 0
  // What the best placed cannot eat goes round among the rest.
  let left = 0
  if (bias > 0) {
    let over = 0, others = 0
    for (const r of rows) {
      const more = bornTick[r] <= grown ? ration + bias * (status[r] - meanStatus) - 1 : -1
      if (more > 0) over += more; else others++
    }
    left = over / Math.max(1, others)
  }
  for (const r of rows) {
    // Parents feed their children from their own standing, so the young count as average.
    const eaten = bias > 0 ? clamp01(ration + left + (bornTick[r] <= grown ? bias * (status[r] - meanStatus) : 0)) : ration
    const at = r * N_NEEDS + FOOD, now = needs[at]
    const level = 255 * clamp01((eaten - STARVING) / (SATED - STARVING))
    if (level !== now) needs[at] = Math.round(now + (level - now) * (level > now ? 0.6 : WASTING))
  }
  return Math.min(1, ration)
}

/** Pollution from one unit of coal burned in open hearths, in cells fouled to the worst level. */
const HEARTH_SMOKE = 1 / 15_000

/** Heating, wear and rot. Returns 0..1 how well people are kept in warmth and in things. */
export function keepHouse(t: Turn): { warmth: number; things: number } {
  const { s, w, goal } = t
  let warmth = 1
  if (t.fuel > 0) {
    const coal = t.know.coal_mining ? use(w, s, G.coal, Math.min(0.5 * t.fuel, 0.4 * s.stock[G.coal])) : 0
    foul(w, s.cell, coal * HEARTH_SMOKE)
    const wood = use(w, s, G.wood, Math.max(0, t.fuel - 1.6 * coal))
    warmth = clamp01((wood + 1.6 * coal) / t.fuel)
  }
  use(w, s, G.energy, goal[G.energy])
  const salted = clamp01(use(w, s, G.salt, 0.04 * t.people) / (0.04 * t.people + 0.01))
  // Things in use wear out; spares in store do not.
  for (const g of WORN) if (s.stock[g] > 0) use(w, s, g, WEAR[g] * Math.min(s.stock[g], goal[g]))
  rot(t, salted)
  const have = (g: number, per: number): number => clamp01(s.stock[g] / Math.max(0.01, per * t.people))
  const basics = 0.35 * have(G.cloth, 0.6) + 0.3 * have(G.tools, 0.5) + 0.2 * have(G.pottery, 0.35) + 0.15 * have(G.luxuries, 0.2)
  // Where people know radios, lamps and computers, a home without them counts as poor.
  return { warmth, things: t.know.electronics ? 0.8 * basics + 0.2 * have(G.electronics, 0.4) : basics }
}

function rot(t: Turn, salted: number): void {
  const { s, w } = t
  const temp = w.planet.temp[s.cell] / 100, storage = clamp(s.mods[M.storage], 0.5, 12)
  const climate = clamp(0.5 + temp / 28, 0.35, 1.5)
  // Hoards beyond a year or two are hard to keep dry and free of mice.
  const hoard = 1 + s.stock[G.food] / Math.max(1, 8 * t.foodNeed * storage)
  lose(w, s, G.food, s.stock[G.food] * Math.min(0.6, (DECAY[G.food] * climate * (1 - 0.3 * salted) * hoard) / storage))
  if (s.mobile) lose(w, s, G.food, 0.5 * Math.max(0, s.stock[G.food] - 2.5 * t.foodNeed))
  for (const g of ROTTING) if (s.stock[g] > 0) lose(w, s, g, s.stock[g] * DECAY[g])
}

/** Prices follow what is in store against what people want to hold, with inertia. 1 is normal. */
export function setPrices(t: Turn, ration: number): void {
  const { goal } = t, { stock, price, consumed } = t.s, dust = 0.05 + 0.01 * t.people
  for (let g = 0; g < N_GOODS; g++) {
    // Energy is used as it is made, so what counts is the season's supply and not what is left over.
    const supply = g === G.energy ? stock[g] + consumed[g] : stock[g]
    let target = goal[g] > 0 ? clamp(Math.sqrt((goal[g] + dust) / (supply + dust)), 0.25, 8) : supply > dust ? 0.4 : 1
    if (g === G.food) target = clamp(target * (1 + 2.5 * (1 - ration)), 0.25, 8)
    const old = price[g] > 0 ? price[g] : 1
    price[g] = old + 0.25 * (target - old)
  }
}

/** Yearly output per head, in food, at which a place counts as half way to rich. A forager makes 4 to 5. */
const COMFORTABLE = 11

/** Updates the running accounts, food security, prosperity and the hunger count after a season. */
export function closeAccounts(t: Turn, ration: number, home: { warmth: number; things: number }): void {
  const { s, w, ctx } = t, need = Math.max(0.5, t.foodNeed)
  const made = clamp(t.foodMade / need, 0, 20)
  const books = (s.accounts ??= { yields: [1, 1, 1, 1].map((x) => x * Math.max(made, 0.9)), output: 4 * Math.max(t.output, t.people), lastOutput: 4 * Math.max(t.output, t.people), famineId: 0 })
  books.yields[ctx.season] = made
  books.output += 0.25 * (4 * Math.max(0, t.output) - books.output)
  // Work that pays in autumn keeps a family through the winter, so wages are reckoned over the whole year.
  const year = (books.earned ??= Float32Array.from(t.earned, (x) => 4 * Math.max(0, x)))
  for (let k = 0; k < N_OCCUPATIONS; k++) year[k] += 0.25 * (4 * Math.max(0, t.earned[k]) - year[k])
  // Going short of fuel hurts by how cold the season is; a missing cooking fire freezes nobody.
  books.cold = (1 - home.warmth) * clamp01((17 - w.planet.temp[s.cell] / 100) / 28)
  const expected = (books.yields[0] + books.yields[1] + books.yields[2] + books.yields[3]) / 4
  // Part of the herd can be eaten in need, but a herd is no granary: most of it has to live on.
  const herd = Math.min(0.6, (s.stock[G.livestock] * MEAT * 0.3) / need)
  s.foodSecurity = clamp((s.stock[G.food] / need + herd) / 4 + expected, 0, 4)
  // Careful rationing (0.88 and up) is not hunger.
  s.hungerSeasons = ration < 0.86 ? s.hungerSeasons + 1 : 0
  const perHead = books.output / Math.max(1, t.people)
  const comfort = 0.45 * ration + 0.15 * home.warmth + 0.25 * home.things + 0.15 * clamp01(s.housing)
  const target = clamp01(comfort * (0.35 + 0.7 * (perHead / (perHead + COMFORTABLE))) - 0.15 * s.unrest - (s.besiegedBy ? 0.15 : 0))
  s.prosperity += 0.12 * (target - s.prosperity)
}

/** Occupations that bring in food. */
export const foodWorkers = (s: Turn['s']): number => s.labor[O.forager] + s.labor[O.hunter] + s.labor[O.fisher] + s.labor[O.farmer] + s.labor[O.herder]
