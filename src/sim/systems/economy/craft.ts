import { N_GOODS } from '../../constants.ts'
import { clamp } from '../../core/dmath.ts'
import { riverFlow } from '../environment-weather.ts'
import { G, M, O, VALUE, type Recipe } from './goods.ts'
import { use } from './stock.ts'
import { handsForHire, make, type Turn } from './turn.ts'

/** Order in which short materials are handed out. Energy first, because factories run on it. */
const LINES = [G.energy, G.tools, G.cloth, G.medicine, G.weapons, G.pottery, G.machines, G.electronics, G.books, G.luxuries] as const
/** Things that wear out: share of the stock in use that is lost each season. */
export const WEAR = new Float64Array(N_GOODS)
WEAR[G.tools] = 0.09; WEAR[G.cloth] = 0.1; WEAR[G.pottery] = 0.08; WEAR[G.weapons] = 0.03; WEAR[G.books] = 0.008; WEAR[G.luxuries] = 0.05; WEAR[G.machines] = 0.03; WEAR[G.electronics] = 0.04; WEAR[G.medicine] = 0.05
/** Seasons of material use that workshops like to keep. */
const LEAD = 3

/** Fills in the stock people would like to hold of every good, from their numbers, work, climate and knowledge. */
export function setGoals(t: Turn): void {
  const { s, w, goal, people: n } = t
  const cold = clamp((22 - w.planet.temp[s.cell] / 100) / 30, 0, 1)
  const electric = t.know.electricity, powered = electric || t.industry > 0 || t.know.watermill
  // Good prospects make people content with less in the granary.
  goal[G.food] = t.foodNeed * (s.mobile ? 1.2 : 3) * clamp(1.6 - 0.6 * s.foodSecurity, 0.4, 1.3)
  goal[G.tools] = 1.1 * t.effort
  goal[G.cloth] = n * (0.35 + 0.65 * cold)
  goal[G.pottery] = t.know.pottery ? 0.35 * n : 0
  goal[G.weapons] = 0.04 * n + 0.4 * s.labor[O.hunter] + 1.3 * s.labor[O.soldier]
  goal[G.luxuries] = 0.25 * n * s.prosperity * s.prosperity
  goal[G.books] = t.know.writing ? 2 * s.labor[O.scholar] + 0.6 * n * clamp(s.mods[M.literacy], 0, 1) : 0
  goal[G.medicine] = t.know.herbal_lore ? 0.12 * n : 0
  goal[G.machines] = t.know.mechanics ? 0.5 * t.industry * t.effort + 0.3 * s.labor[O.engineer] : 0
  goal[G.electronics] = t.know.electronics ? 0.4 * n : 0
  goal[G.energy] = powered ? n * (electric ? 0.5 : 0.05) + 2.5 * t.industry * t.effort : 0
  goal[G.salt] = 0.12 * n
  goal[G.livestock] = t.know.animal_husbandry ? Math.max(0.15 * n, 28 * s.labor[O.herder]) : 0
  goal[G.wood] = 2.5 * t.fuel + 0.6 * n + 4 * s.labor[O.builder]
  goal[G.stone] = 0.1 * n + 3 * s.labor[O.builder]
  goal[G.clay] = t.know.brickmaking ? 3 * s.labor[O.builder] : 0
  goal[G.fiber] = 0.05 * n
  goal[G.gold] = t.know.currency ? 0.02 * n : 0
  goal[G.coal] = t.know.coal_mining ? 1.5 * t.fuel : 0
  // Workshops want the materials to replace wear and fill gaps.
  for (const g of LINES) {
    if (goal[g] <= 0) continue
    const r = t.know.ways[g][0]
    if (!r) continue
    const made = g === G.energy ? goal[g] : WEAR[g] * goal[g] + 0.3 * Math.max(0, goal[g] - s.stock[g])
    for (const [input, qty] of r.inputs) goal[input] += LEAD * qty * made
  }
}

interface Crew { occupation: number; hands: number; /** Part of the hands that are factory labourers. */ hired: number }

/** Makes `units` with a crew, using up materials. Returns what was made. */
function run(t: Turn, r: Recipe, crew: Crew, units: number): number {
  const { s, w } = t
  if (units <= 0) return 0
  let cost = 0, paid = 0
  for (const [g, qty] of r.inputs) { const used = use(w, s, g, units * qty); cost += used * VALUE[g]; paid += used * VALUE[g] * s.price[g] }
  const before = t.earned[crew.occupation]
  const made = make(t, crew.occupation, r.out, units)
  t.output -= cost
  const pay = t.earned[crew.occupation] - before - paid
  t.earned[crew.occupation] = before + pay * (1 - crew.hired)
  t.earned[O.laborer] += pay * crew.hired
  if (r.smoke) w.planet.pollution[s.cell] = Math.min(1, w.planet.pollution[s.cell] + (r.smoke * made) / 1000)
  return made
}

/** The best known recipe whose materials are at hand, and how many units they allow. */
function feasible(t: Turn, g: number): { way: Recipe; limit: number } | null {
  const { s, w } = t
  for (const way of t.know.ways[g]) {
    let limit = way.river ? 4 * Math.min(200, riverFlow(w, s.cell)) : Infinity
    for (const [input, qty] of way.inputs) limit = Math.min(limit, s.stock[input] / qty)
    if (limit > 0.05) return { way, limit }
  }
  return null
}

/** Workshops, studies and factories. Each crew splits its time over what is missing, weighted by price. */
export function craft(t: Turn): void {
  const { s, goal } = t
  const power = goal[G.energy] > 0 ? Math.min(1, s.stock[G.energy] / goal[G.energy]) : 0
  const factory = t.industry * s.labor[O.laborer], lever = 1 + 3 * power * t.industry
  const crafters = s.labor[O.crafter] + 0.04 * t.effort + 0.3 * handsForHire(t)
  const shop = crafters + 0.35 * factory * lever, works = s.labor[O.engineer] + 0.45 * factory * lever
  const crews: Record<Recipe['by'], Crew> = {
    craft: { occupation: O.crafter, hands: shop * s.mods[M.craft] * t.tool, hired: shop > 0 ? (0.35 * factory * lever) / shop : 0 },
    engineer: { occupation: O.engineer, hands: works * s.mods[M.craft], hired: works > 0 ? (0.45 * factory * lever) / works : 0 },
    scholar: { occupation: O.scholar, hands: 0.4 * s.labor[O.scholar], hired: 0 },
    healer: { occupation: O.healer, hands: 0.4 * s.labor[O.healer], hired: 0 },
    artist: { occupation: O.artist, hands: s.labor[O.artist] * t.tool, hired: 0 },
  }
  // How much time every line of work would like, then how much it gets.
  const asked: Record<Recipe['by'], number> = { craft: 0, engineer: 0, scholar: 0, healer: 0, artist: 0 }
  const wanted = LINES.map((g) => {
    const units = goal[g] - s.stock[g]
    const f = units > 0.01 ? feasible(t, g) : null
    if (!f) return null
    const time = Math.min(units, f.limit) * f.way.labour, weight = time * s.price[g]
    asked[f.way.by] += weight
    return { ...f, time, weight }
  })
  const free = { ...crews.craft }
  for (let i = 0; i < LINES.length; i++) {
    const job = wanted[i]
    if (!job) continue
    const crew = crews[job.way.by]
    const time = Math.min(job.time, (crew.hands * job.weight) / asked[job.way.by])
    // Materials may have gone to an earlier line since the plan was made.
    const now = feasible(t, LINES[i])
    if (!now) continue
    const made = run(t, now.way, crew, Math.min(now.limit, time / now.way.labour))
    if (job.way.by === 'craft') free.hands -= made * now.way.labour
  }
  // Spare workshop time goes into fine goods for show and trade.
  if (free.hands > 0.2 && s.stock[G.luxuries] < 2 * goal[G.luxuries] + 0.05 * t.people) {
    const f = feasible(t, G.luxuries)
    if (f) run(t, f.way, free, Math.min(f.limit * 0.5, (0.5 * free.hands) / f.way.labour))
  }
}
