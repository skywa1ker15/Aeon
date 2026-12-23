/** What gets built, from which materials and by whose work, and how it falls apart when nobody looks after it. */
import { BUILDINGS, CULTURE_AXES, DEPOSIT_KINDS, GOODS, MODS, N_BUILDINGS, OCCUPATIONS } from '../constants.ts'
import type { Building, Good, Tech } from '../constants.ts'
import { clamp, clamp01 } from '../core/dmath.ts'
import { hasFreshWater, isCoastal, isLand } from '../core/geo.ts'
import { MAX_NEIGHBORS } from '../core/grid.ts'
import type { Rng } from '../core/rng.ts'
import type { Civ, Settlement, SimContext, World } from '../types.ts'
import { addStock, takeStock } from './economy.ts'
import { riverShare } from './environment-weather.ts'
import { knowsDeposit, mapOf } from './exploration.ts'
import { templesWanted } from './religion.ts'
import { people } from './settlements-records.ts'
import { has } from './settlements-sites.ts'
import { refreshMods } from './technology.ts'

const at = <T extends string>(names: readonly T[], name: T): number => names.indexOf(name)
const B = Object.fromEntries(BUILDINGS.map((b, i) => [b, i])) as Record<Building, number>
const BUILDER = at(OCCUPATIONS, 'builder'), LABORER = at(OCCUPATIONS, 'laborer'), SOLDIER = at(OCCUPATIONS, 'soldier'), TRADER = at(OCCUPATIONS, 'trader'), PRIEST = at(OCCUPATIONS, 'priest')
const M_BUILD = at(MODS, 'build'), M_HOUSING = at(MODS, 'housing')
const SPIRIT = at(CULTURE_AXES, 'spirituality'), HIERARCHY = at(CULTURE_AXES, 'hierarchy'), CRAFT = at(CULTURE_AXES, 'craft_pride')

/** What the builders know about their own place when they decide. */
interface Site { w: World; s: Settlement; civ: Civ | undefined; pop: number; threatened: boolean; axes: Float32Array | undefined; ore?: boolean; routes?: number }
interface Plan {
  b: Building
  label: string
  /** Every group needs one known technique. */
  tech: Tech[][]
  /** Worker-seasons for one unit. */
  labor: number
  cost: Partial<Record<Good, number>>
  /** Smallest community that attempts it, and how many people one unit serves (0 = one is enough). */
  min: number
  per: number
  /** Years it stands with no upkeep. */
  life: number
  /** 0 = not wanted here. About 1 = ordinary wish, 3 = urgent. */
  wish(x: Site): number
  /** Need behind it, in words. */
  why(x: Site): string
  /** Weight in history. 1 = recorded only for the first in the world, 2 = for the first in each realm, 3 = always; none = never. */
  note?: 1 | 2 | 3
  /** Marks a place as more than a cluster of homes. */
  civic?: boolean
}
const axis = (x: Site, i: number): number => x.axes?.[i] ?? 0.5
const trades = (x: Site): number => {
  if (x.routes !== undefined) return x.routes
  let n = 0
  for (const r of x.w.tradeRoutes) if (r.closedTick < 0 && (r.from === x.s.id || r.to === x.s.id)) n++
  return (x.routes = n)
}
const stocked = (x: Site, g: Good): number => x.s.stock[at(GOODS, g)]!
const realm = (x: Site): string => (x.civ ? x.civ.name : x.s.name)
/** 0..2 places of worship that the zeal and order of the leading faith still ask for. */
const unhoused = (x: Site): number => Math.min(2, templesWanted(x.w, x.s))
const isCapital = (x: Site): boolean => x.civ?.capitalId === x.s.id
/** Stone, clay and flint lie on the surface: they call for neither a mine nor a forge. */
const DUG: ReadonlySet<string> = new Set(DEPOSIT_KINDS.filter((k) => k !== 'stone' && k !== 'clay' && k !== 'flint'))
const oreNear = (x: Site): boolean => (x.ore ??= findOre(x))
const findOre = (x: Site): boolean => {
  const { grid } = x.w.planet, mapId = mapOf(x.w, x.s)
  for (const d of x.w.planet.deposits) {
    if (d.remaining <= 0 || !DUG.has(d.kind) || !knowsDeposit(x.w, mapId, d.id)) continue
    if (d.cell === x.s.cell) return true
    for (let k = 0; k < MAX_NEIGHBORS; k++) if (grid.neighbors[x.s.cell * MAX_NEIGHBORS + k] === d.cell) return true
  }
  return false
}

const PLANS: readonly Plan[] = [
  { b: 'well', label: 'a well', tech: [['stone_tools']], labor: 4, cost: { stone: 3 }, min: 25, per: 90, life: 60, wish: (x) => (hasFreshWater(x.w.planet, x.s.cell) ? 0.7 : 2.4), why: (x) => `${x.pop} people shared too few places to draw clean water` },
  { b: 'granary', label: 'a granary', tech: [['granaries', 'pottery', 'agriculture']], labor: 8, cost: { wood: 9, clay: 5 }, min: 30, per: 180, life: 45, wish: (x) => 1.4 + clamp01(1.2 - x.s.foodSecurity), why: (x) => `The food of ${x.pop} people had no store safe from damp and mice`, note: 1, civic: true },
  { b: 'farm', label: 'farm buildings', tech: [['agriculture']], labor: 4, cost: { wood: 4 }, min: 15, per: 45, life: 25, wish: () => 1.3, why: (x) => `Fields around ${x.s.name} needed barns and drying floors` },
  { b: 'pasture', label: 'a fenced pasture', tech: [['animal_husbandry']], labor: 3, cost: { wood: 5 }, min: 15, per: 70, life: 15, wish: (x) => (stocked(x, 'livestock') > 0.05 * x.pop ? 1.1 : 0), why: () => 'The herd kept straying' },
  { b: 'workshop', label: 'a workshop', tech: [['hafting', 'weaving', 'pottery']], labor: 8, cost: { wood: 8, stone: 3 }, min: 40, per: 130, life: 35, wish: (x) => 0.7 + 0.6 * axis(x, CRAFT), why: () => 'Toolmakers worked in the open and lost half the winter', note: 1 },
  { b: 'forge', label: 'a forge', tech: [['copper_working', 'bronze', 'iron_smelting']], labor: 10, cost: { stone: 8, wood: 6, clay: 4 }, min: 50, per: 280, life: 40, wish: (x) => (stocked(x, 'copper') + stocked(x, 'iron') > 0.5 || oreNear(x) ? 1.3 : 0.2), why: () => 'Metal had to be worked in a hot, sheltered hearth', note: 1, civic: true },
  { b: 'mine', label: 'a mine', tech: [['mining']], labor: 14, cost: { wood: 10, tools: 1 }, min: 40, per: 350, life: 30, wish: (x) => (oreNear(x) ? 1.2 : 0), why: () => 'Ore had been found nearby below the reach of open pits', note: 1 },
  { b: 'mill', label: 'a mill', tech: [['watermill', 'windmill']], labor: 16, cost: { wood: 14, stone: 8 }, min: 80, per: 350, life: 50, wish: (x) => (has(x.s.known, 'windmill') || x.w.planet.river[x.s.cell]! > 3 ? 1.1 : 0), why: (x) => `Grinding grain by hand for ${x.pop} people took too many hands`, note: 1, civic: true },
  { b: 'market', label: 'a market', tech: [['tally_marks', 'pottery', 'weaving', 'currency']], labor: 14, cost: { wood: 12, stone: 5 }, min: 110, per: 900, life: 50, wish: (x) => 0.6 + 0.3 * Math.min(4, trades(x)) + 0.1 * Math.min(5, x.s.labor[TRADER]!), why: (x) => { const n = trades(x); return n > 0 ? `Goods from ${n} trade ${n === 1 ? 'route' : 'routes'} changed hands in the street` : `Neighbours in a place of ${x.pop} no longer knew who had what to give` }, note: 1, civic: true },
  { b: 'port', label: 'a port', tech: [['rafts', 'sail', 'shipbuilding']], labor: 26, cost: { wood: 20, stone: 8 }, min: 60, per: 1500, life: 45, wish: (x) => (!isCoastal(x.w.planet, x.s.cell) ? 0 : has(x.s.known, 'sail') ? 1.2 : 0.4), why: () => 'Boats were hauled over an open beach', note: 1, civic: true },
  { b: 'shrine', label: 'a shrine', tech: [['burial_rites', 'cave_art', 'music']], labor: 6, cost: { wood: 3, stone: 4 }, min: 25, per: 400, life: 60, wish: (x) => (x.s.religionId ? 0.25 + 0.9 * axis(x, SPIRIT) + 0.35 * unhoused(x) : 0), why: (x) => `The rites of ${faith(x)} had no fixed place`, note: 1 },
  { b: 'temple', label: 'a temple', tech: [['masonry', 'brickmaking']], labor: 65, cost: { stone: 36, wood: 14 }, min: 160, per: 1300, life: 180, wish: (x) => (x.s.religionId ? 0.1 + axis(x, SPIRIT) + 0.3 * unhoused(x) + 0.1 * Math.min(4, x.s.labor[PRIEST]!) : 0), why: (x) => `Worshippers of ${faith(x)} had outgrown the shrine`, note: 2, civic: true },
  { b: 'hall', label: 'a meeting hall', tech: [['shelter']], labor: 20, cost: { wood: 18, stone: 5 }, min: 80, per: 0, life: 70, wish: (x) => 0.9 + (x.civ ? 0.4 : 0), why: (x) => `${x.pop} people could no longer settle their affairs around one fire`, note: 1, civic: true },
  { b: 'palace', label: 'a palace', tech: [['masonry', 'brickmaking']], labor: 150, cost: { stone: 80, wood: 36, luxuries: 2 }, min: 300, per: 0, life: 200, wish: (x) => (isCapital(x) && x.civ!.kind !== 'tribe' && x.civ!.kind !== 'league' ? 0.5 + 0.9 * axis(x, HIERARCHY) : 0), why: (x) => `The rulers of ${realm(x)} wanted a seat that showed their rank`, note: 3, civic: true },
  { b: 'barracks', label: 'barracks', tech: [['fortification', 'masonry', 'bronze']], labor: 28, cost: { wood: 20, stone: 12 }, min: 150, per: 1200, life: 60, wish: (x) => (x.threatened ? 1.6 : 0) + 0.12 * Math.min(8, x.s.labor[SOLDIER]!), why: (x) => (x.threatened ? `${realm(x)} was at war` : 'Soldiers were quartered in family homes'), note: 1, civic: true },
  { b: 'wall', label: 'a defensive wall', tech: [['fortification', 'masonry']], labor: 46, cost: { stone: 28, wood: 6 }, min: 100, per: 320, life: 160, wish: (x) => (x.threatened ? 2.6 : has(x.s.known, 'fortification') ? 0.45 : 0.15), why: (x) => (x.threatened ? `${realm(x)} was at war and ${x.s.name} lay open` : `The stores of ${x.s.name} were worth stealing`), note: 2, civic: true },
  { b: 'school', label: 'a school', tech: [['schooling']], labor: 24, cost: { wood: 14, stone: 8 }, min: 120, per: 600, life: 60, wish: () => 1.1, why: (x) => `Children in ${x.s.name} learned to read in private rooms, if at all`, note: 1, civic: true },
  { b: 'library', label: 'a library', tech: [['libraries']], labor: 40, cost: { stone: 18, wood: 14, books: 2 }, min: 250, per: 4000, life: 120, wish: () => 0.9, why: (x) => `${Math.floor(stocked(x, 'books'))} books lay scattered in private hands`, note: 2, civic: true },
  { b: 'hospital', label: 'a hospital', tech: [['surgery', 'sanitation', 'germ_theory', 'anatomy']], labor: 45, cost: { stone: 22, wood: 14, medicine: 1 }, min: 250, per: 700, life: 80, wish: () => 1.2, why: (x) => `The sick of ${x.s.name} were nursed among the healthy`, note: 2, civic: true },
  { b: 'aqueduct', label: 'an aqueduct', tech: [['aqueducts']], labor: 130, cost: { stone: 85 }, min: 350, per: 1200, life: 220, wish: (x) => (hasFreshWater(x.w.planet, x.s.cell) ? 0.8 : 1.8), why: (x) => `Wells no longer supplied ${x.pop} people`, note: 2, civic: true },
  { b: 'monument', label: 'a monument', tech: [['masonry', 'geometry']], labor: 120, cost: { stone: 60 }, min: 150, per: 2000, life: 900, wish: (x) => (x.s.prosperity > 0.45 && x.s.foodSecurity > 0.95 ? 0.35 * (axis(x, HIERARCHY) + axis(x, SPIRIT)) : 0), why: (x) => `Good harvests left ${x.s.name} with hands to spare and something to say`, note: 2, civic: true },
  { b: 'road', label: 'paved roads', tech: [['roads']], labor: 18, cost: { stone: 10 }, min: 80, per: 260, life: 80, wish: (x) => 0.7 + 0.15 * Math.min(4, trades(x)), why: () => 'Carts sank to the axle in every rainy season', note: 1 },
  { b: 'factory', label: 'a factory', tech: [['factories']], labor: 90, cost: { stone: 36, iron: 10, machines: 1 }, min: 350, per: 450, life: 50, wish: () => 1.4, why: () => 'Workshops could not keep up with the orders for cloth and tools', note: 2, civic: true },
  { b: 'power_plant', label: 'a power plant', tech: [['electricity']], labor: 130, cost: { stone: 46, iron: 18, machines: 3 }, min: 500, per: 2500, life: 45, wish: () => 1.6, why: () => 'Factories and homes needed electric current', note: 2, civic: true },
  { b: 'railway', label: 'a railway station', tech: [['railways']], labor: 110, cost: { iron: 24, wood: 28, machines: 1 }, min: 350, per: 2500, life: 60, wish: (x) => 0.7 + 0.3 * Math.min(3, trades(x)), why: () => 'Carts could no longer carry what the workshops made', note: 2, civic: true },
  { b: 'laboratory', label: 'a laboratory', tech: [['scientific_method']], labor: 60, cost: { stone: 20, iron: 4, books: 2 }, min: 400, per: 2000, life: 60, wish: () => 0.9, why: () => 'Experiments had been done on kitchen tables', note: 2, civic: true },
  { b: 'airfield', label: 'an airfield', tech: [['flight']], labor: 90, cost: { stone: 40, iron: 8, machines: 3 }, min: 700, per: 6000, life: 50, wish: () => 0.8, why: () => 'Aircraft had been landing on farmland', note: 2, civic: true },
  { b: 'spaceport', label: 'a spaceport', tech: [['rocketry'], ['space_flight', 'satellites']], labor: 520, cost: { stone: 120, iron: 60, machines: 14, electronics: 6 }, min: 900, per: 0, life: 60, wish: (x) => (isCapital(x) || !x.civ ? 1 : 0), why: (x) => `${realm(x)} had rockets and nowhere safe to launch them`, note: 3, civic: true },
]
const faith = (x: Site): string => x.w.religions.get(x.s.religionId)?.name ?? 'the community'

/** Homes, best first. People build the best kind they know how to make. */
const HOMES: readonly { b: Building; tech: Tech[][]; labor: number; cost: Partial<Record<Good, number>>; min: number; room: number; life: number }[] = [
  { b: 'apartment', tech: [['concrete', 'steel'], ['factories', 'arch']], labor: 48, cost: { stone: 30, wood: 14, iron: 2 }, min: 700, room: 60, life: 70 },
  { b: 'house', tech: [['masonry', 'brickmaking', 'kiln']], labor: 6, cost: { wood: 7, stone: 5 }, min: 30, room: 8, life: 45 },
  { b: 'hut', tech: [['shelter']], labor: 1.6, cost: { wood: 4 }, min: 0, room: 5, life: 12 },
]
const PLAN_OF: (Plan | undefined)[] = BUILDINGS.map((b) => PLANS.find((x) => x.b === b))
const LABOR = Float64Array.from(BUILDINGS, (b, i) => PLAN_OF[i]?.labor ?? HOMES.find((h) => h.b === b)?.labor ?? 0.5)
const LIFE = Float64Array.from(BUILDINGS, (b, i) => PLAN_OF[i]?.life ?? HOMES.find((h) => h.b === b)?.life ?? 1e9)
const ROOM = Float64Array.from(BUILDINGS, (b) => HOMES.find((h) => h.b === b)?.room ?? 0)
const HOUSE = B.house, HUT = B.hut

/** Raw materials builders can fetch themselves, in worker-seasons per unit, when the stores hold too little. */
const FETCH: Partial<Record<Good, number>> = { wood: 0.12, stone: 0.18, clay: 0.14 }
/** Wood units standing on a fully forested cell. */
const FOREST_WOOD = 30000

const knowsAll = (s: Settlement, tech: readonly Tech[][]): boolean => tech.every((g) => g.some((t) => has(s.known, t)))
/** Worker-seasons still missing from the building in progress, for anyone who wants to help with it. */
export const workLeft = (s: Settlement): number => (s.works ? Math.max(0, LABOR[s.works.building]! - s.works.labor) : 0)
/** Number of different civic building kinds standing in a settlement. */
export const civicKinds = (s: Settlement): number => {
  let n = 0
  for (const x of PLANS) if (x.civic && s.buildings[B[x.b]]! > 0) n++
  return n
}
/** People who have a roof, given the buildings and building technique. */
export function capacity(s: Settlement): number {
  let n = 0
  for (const h of HOMES) n += s.buildings[B[h.b]]! * h.room
  return n * clamp(s.mods[M_HOUSING]!, 0.5, 3)
}

/** Stores plus what builders could gather around the place. Returns the extra labour, or -1 when something cannot be had. */
function gatherLabor(w: World, s: Settlement, cost: Partial<Record<Good, number>>): number {
  let extra = 0
  for (const [good, need] of Object.entries(cost) as [Good, number][]) {
    const missing = need - s.stock[at(GOODS, good)]! * (FETCH[good] ? 0.7 : 1)
    if (missing <= 0) continue
    const each = FETCH[good]
    if (!each || (good === 'wood' && forestNear(w, s.cell) < 0)) return -1
    extra += missing * each
  }
  return extra
}
/** The cell with standing timber: home or the best neighbour; -1 when the country is bare. */
function forestNear(w: World, cell: number): number {
  const p = w.planet
  if (p.forest[cell]! > 0.02) return cell
  let best = -1, bv = 0.02
  for (let k = 0; k < MAX_NEIGHBORS; k++) {
    const n = p.grid.neighbors[cell * MAX_NEIGHBORS + k]!
    if (n >= 0 && isLand(p, n) && p.forest[n]! > bv) { bv = p.forest[n]!; best = n }
  }
  return best
}
/** Takes the materials: first from the stores, the rest cut and dug nearby. */
function payFor(ctx: SimContext, s: Settlement, cost: Partial<Record<Good, number>>): void {
  for (const [good, need] of Object.entries(cost) as [Good, number][]) {
    const missing = need - takeStock(ctx, s, good, Math.min(need, s.stock[at(GOODS, good)]! * (FETCH[good] ? 0.7 : 1)))
    if (missing <= 0.001 || !FETCH[good]) continue
    // Fetched material passes through the stores so that the books of the economy stay complete.
    addStock(ctx, s, good, missing)
    takeStock(ctx, s, good, missing)
    if (good !== 'wood') continue
    const c = forestNear(ctx.w, s.cell)
    if (c >= 0) ctx.w.planet.forest[c] = Math.max(0, ctx.w.planet.forest[c]! - missing / FOREST_WOOD)
  }
}

/** Worker-seasons needed each season to keep everything standing. Maintenance costs half of what replacement would. */
function upkeepLabor(s: Settlement): number {
  let n = 0
  for (let b = 0; b < N_BUILDINGS; b++) if (s.buildings[b]!) n += (s.buildings[b]! * LABOR[b]!) / LIFE[b]!
  return n / 8
}
/** Building work available this season: builders and half of the labourers, helped by technique. */
const workforce = (s: Settlement): number => (s.labor[BUILDER]! + 0.5 * s.labor[LABORER]!) * clamp(s.mods[M_BUILD]!, 0.3, 8)

/** One season of building in a settled place: upkeep, homes, then the public work in progress. */
export function construct(ctx: SimContext, s: Settlement): void {
  const { w } = ctx
  const pop = s.population
  // Raising a hut is everybody's business: a few days from every pair of hands while people sleep in the open.
  let work = workforce(s) + 0.05 * pop * Math.max(0, 1 - s.housing)
  if (work <= 0 || pop === 0) return
  work -= Math.min(work * 0.5, upkeepLabor(s))
  const publicWork = s.works ? PLAN_OF[s.works.building] : undefined
  if (s.works && !publicWork) {
    // A home begun earlier is finished first.
    s.works.labor += work
    if (s.works.labor < LABOR[s.works.building]!) return
    work = s.works.labor - LABOR[s.works.building]!
    s.buildings[s.works.building]!++
    s.works = null
  }
  const spent = buildHomes(ctx, s, work * (publicWork ? 0.6 : 0.85), !publicWork)
  if (s.works && !publicWork) return
  work -= spent
  if (work < 0.05 || pop < 15) return
  if (!s.works) {
    const plan = choosePlan({ w, s, civ: w.civs.get(s.civId), pop, threatened: threatened(w, s), axes: w.cultures.get(s.cultureId)?.axes })
    if (!plan) return
    const extra = gatherLabor(w, s, plan.cost)
    payFor(ctx, s, plan.cost)
    // Fetching materials is work too: it is done before the first stone is laid.
    s.works = { building: B[plan.b], labor: -extra }
  }
  s.works.labor += work
  const plan = PLAN_OF[s.works.building]
  if (plan && s.works.labor >= plan.labor) finish(ctx, s, plan)
}

/** Builds as many homes as the labour allows and returns the labour used. `begin` lets a home that takes several seasons be started. */
function buildHomes(ctx: SimContext, s: Settlement, work: number, begin: boolean): number {
  const missing = s.population * 1.04 - capacity(s)
  // Better houses replace huts once everyone has a roof.
  const upgrade = missing <= 0 && s.buildings[HUT]! > 0
  if (missing <= 0 && !upgrade) return 0
  // While many sleep in the open, huts go up first because they are quick.
  const hurry = missing > 0.12 * s.population && knowsAll(s, HOMES[HOMES.length - 1]!.tech)
  const home = HOMES.find((h) => (hurry ? h.b === 'hut' : s.population >= h.min) && knowsAll(s, h.tech) && (!upgrade || h.b !== 'hut') && gatherLabor(ctx.w, s, h.cost) >= 0)
  if (!home) return 0
  const want = upgrade ? 1 : Math.ceil(missing / (home.room * clamp(s.mods[M_HOUSING]!, 0.5, 3)))
  let spent = 0, built = 0
  while (built < want) {
    const fetch = gatherLabor(ctx.w, s, home.cost)
    if (spent + home.labor + fetch > work) {
      if (built > 0 || upgrade || !begin) break
      payFor(ctx, s, home.cost)
      s.works = { building: B[home.b], labor: work - fetch }
      return work
    }
    payFor(ctx, s, home.cost)
    spent += home.labor + fetch
    built++
  }
  s.buildings[B[home.b]]! += built
  if (upgrade) s.buildings[HUT] = Math.max(0, s.buildings[HUT]! - Math.floor((built * home.room) / ROOM[HUT]!))
  return spent
}

const threatened = (w: World, s: Settlement): boolean => {
  if (s.besiegedBy) return true
  if (!s.civId) return false
  for (const x of w.wars) if (x.endTick < 0 && (x.attackers.includes(s.civId) || x.defenders.includes(s.civId))) return true
  return false
}

/** The building this community feels the lack of most and can supply. */
function choosePlan(x: Site): Plan | null {
  const { s, pop, w } = x
  let best: Plan | null = null, bv = 0.25
  for (const plan of PLANS) {
    if (pop < plan.min) continue
    const have = s.buildings[B[plan.b]]!
    const want = plan.per ? Math.ceil(pop / plan.per) : 1
    if (have >= want || !knowsAll(s, plan.tech)) continue
    const wish = plan.wish(x) * ((want - have) / want)
    // Large works wait until people are fed.
    const v = plan.labor > 30 ? wish * clamp01(s.foodSecurity * 1.6 - 0.6) : wish
    if (v <= bv || gatherLabor(w, s, plan.cost) < 0) continue
    bv = v
    best = plan
  }
  return best
}

function finish(ctx: SimContext, s: Settlement, plan: Plan): void {
  const { w } = ctx
  const b = B[plan.b]
  const first = s.buildings[b] === 0
  const x: Site = { w, s, civ: w.civs.get(s.civId), pop: s.population, threatened: threatened(w, s), axes: undefined }
  s.buildings[b]!++
  s.works = null
  refreshMods(ctx, s, x.civ)
  if (!first || !plan.note) return
  let worldFirst = true, realmFirst = true
  for (const o of w.settlements) if (o.id !== s.id && o.buildings[b]! > 0) { worldFirst = false; if (o.civId === s.civId) realmFirst = false }
  if (!worldFirst && plan.note < 3 && plan.b !== 'monument' && (plan.note === 1 || !realmFirst)) return
  const used = (Object.entries(plan.cost) as [Good, number][]).map(([g, n]) => `${n} ${g.replace('_', ' ')}`)
  const note = Math.min(4, plan.note + (worldFirst ? 1 : 0)) as 1 | 2 | 3 | 4
  const war = x.threatened && (plan.b === 'wall' || plan.b === 'barracks') ? w.wars.find((o) => o.endTick < 0 && (o.id === s.besiegedBy || o.attackers.includes(s.civId) || o.defenders.includes(s.civId))) : undefined
  ctx.emit({
    type: plan.b === 'monument' ? 'monument' : 'building', importance: note, title: worldFirst ? `${s.name} built the first ${plan.label.replace(/^an? /, '')} in the world` : `${s.name} built ${plan.label}`,
    description: `The ${people(s.population)} of ${s.name} finished ${plan.label} after ${plan.labor} worker-seasons of labour, using ${used.length > 1 ? `${used.slice(0, -1).join(', ')} and ${used.at(-1)}` : used[0]} from their stores and the land around.`,
    cause: plan.why(x), causes: war?.eventId ? [war.eventId] : [], cell: s.cell, settlements: [s.id], civs: [s.civId], data: { building: plan.b, labor: plan.labor },
    key: `settlements:first:${plan.b}:${s.id}`, keyYears: 400,
  })
}

/** Yearly wear. Work left for repairs decides how much of it turns into ruin. */
export function decay(ctx: SimContext, s: Settlement, rng: Rng): void {
  const need = upkeepLabor(s)
  if (need === 0) return
  const kept = clamp01((0.5 * workforce(s)) / need)
  let lost = false
  for (let b = 0; b < N_BUILDINGS; b++) {
    const n = s.buildings[b]!
    if (!n || LIFE[b]! > 1e8) continue
    const gone = Math.min(n, Math.floor((n / LIFE[b]!) * (1 - 0.85 * kept) + rng.next()))
    if (gone === 0) continue
    s.buildings[b] = n - gone
    lost ||= b !== HUT && b !== HOUSE
  }
  if (lost) refreshMods(ctx, s, ctx.w.civs.get(s.civId))
}

/** Fresh water within reach per person's need: rivers, lakes, wells, aqueducts and this season's ground moisture. */
export function waterSecurity(w: World, s: Settlement): number {
  const p = w.planet
  const river = p.river[s.cell]!, share = riverShare(w, s.cell), flow = river * share
  const springs = clamp01(p.moisture[s.cell]! * 2.2) * 220
  const wells = s.buildings[B.well]! * 90 * (0.4 + 0.6 * clamp01(p.moisture[s.cell]! * 3)) + s.buildings[B.aqueduct]! * 1200
  // A stream fails people as soon as it runs low. A lake evens out dry years, but not the loss of most of its rivers.
  const open = river > 0.5 ? 200 * Math.min(1, 2 * flow) + 300 * Math.min(20, flow) : hasFreshWater(p, s.cell) ? 3000 * Math.min(1, 2 * share) : 0
  return clamp((springs + wells + open) / Math.max(10, s.population), 0.05, 2)
}
