import { DEPOSIT_KINDS, GOODS, MODS, OCCUPATIONS } from '../../constants.ts'
import type { DepositKind, Good, Mod, Occupation, Tech } from '../../constants.ts'

const indexOf = <T extends string>(names: readonly T[]): Readonly<Record<T, number>> =>
  Object.fromEntries(names.map((n, i) => [n, i])) as Record<T, number>
export const G = indexOf<Good>(GOODS)
export const O = indexOf<Occupation>(OCCUPATIONS)
export const M = indexOf<Mod>(MODS)

/**
 * [value, bulk, decay]. Value is the normal worth of one unit in units of food; a settlement's `price` is a multiplier on it
 * (1 = normal, 3 = three times as dear). Bulk is what it takes to carry one unit compared with a season of food.
 * Decay is the share lost each season in ordinary storage.
 */
const FACTS: Record<Good, readonly [number, number, number]> = {
  food: [1, 1, 0.1], wood: [0.25, 1.5, 0.02], stone: [0.4, 2, 0], clay: [0.3, 2, 0], fiber: [0.5, 0.3, 0.02], hides: [1, 0.3, 0.04], salt: [1.5, 0.2, 0.01],
  copper: [3, 0.3, 0], tin: [5, 0.3, 0], iron: [2.5, 0.5, 0], gold: [25, 0.02, 0], coal: [0.5, 2, 0], oil: [0.8, 1.5, 0], uranium: [30, 0.05, 0], rare_earth: [12, 0.1, 0],
  tools: [2.5, 0.2, 0], pottery: [1.2, 0.4, 0], cloth: [2.5, 0.15, 0.005], weapons: [4, 0.2, 0], luxuries: [8, 0.05, 0], books: [10, 0.05, 0.002], medicine: [4, 0.05, 0.06],
  machines: [25, 2, 0], electronics: [30, 0.1, 0], livestock: [2.5, 0.6, 0], energy: [0.6, 1, 0.7],
}
export const VALUE = Float64Array.from(GOODS, (g) => FACTS[g][0])
export const BULK = Float64Array.from(GOODS, (g) => FACTS[g][1])
export const DECAY = Float64Array.from(GOODS, (g) => FACTS[g][2])

/** How a buried resource becomes a good: what it is called, what must be known, and units dug per worker-season. */
export interface Ore {
  good: number
  /** Any one of these; empty = anybody can use it. */
  tech: readonly Tech[]
  perWorker: number
  /** Finds per year when ten people work nearby. Infinity = it lies open on the ground and is used from the first day. */
  notice: number
}
const ORES: Record<DepositKind, Ore> = {
  stone: { good: G.stone, tech: [], perWorker: 8, notice: Infinity },
  flint: { good: G.stone, tech: [], perWorker: 10, notice: Infinity },
  clay: { good: G.clay, tech: ['pottery', 'kiln', 'brickmaking'], perWorker: 8, notice: Infinity },
  salt: { good: G.salt, tech: [], perWorker: 3, notice: 0.5 },
  copper: { good: G.copper, tech: ['copper_working'], perWorker: 1.3, notice: 0.16 },
  gold: { good: G.gold, tech: ['copper_working', 'mining'], perWorker: 0.13, notice: 0.12 },
  tin: { good: G.tin, tech: ['bronze'], perWorker: 0.8, notice: 0.1 },
  iron: { good: G.iron, tech: ['iron_smelting'], perWorker: 1.7, notice: 0.16 },
  coal: { good: G.coal, tech: ['coal_mining', 'steam_engine'], perWorker: 7, notice: 0.16 },
  oil: { good: G.oil, tech: ['oil_refining'], perWorker: 5, notice: 0.12 },
  uranium: { good: G.uranium, tech: ['atomic_physics'], perWorker: 0.12, notice: 0.1 },
  rare_earth: { good: G.rare_earth, tech: ['electronics'], perWorker: 0.3, notice: 0.1 },
}
export const ORE_OF: Readonly<Record<DepositKind, Ore>> = ORES
export const DEPOSIT_LABEL = Object.fromEntries(DEPOSIT_KINDS.map((k) => [k, k.replace('_', ' ')])) as Record<DepositKind, string>

/** One way of making a good. Recipes for the same good are listed best first; the first one people know and can supply is used. */
export interface Recipe {
  out: number
  by: 'craft' | 'scholar' | 'healer' | 'engineer' | 'artist'
  /** All of these must be known. */
  tech: readonly Tech[]
  /** Units of input per unit made. */
  inputs: readonly (readonly [good: number, qty: number])[]
  /** Worker-seasons per unit. */
  labour: number
  /** Water power: output is capped by the river. */
  river?: boolean
  /** Pollution per 1,000 units made, in cells fouled to the worst level. */
  smoke?: number
}
const recipe = (out: Good, by: Recipe['by'], tech: Tech[], inputs: [Good, number][], labour: number, extra: { river?: boolean; smoke?: number } = {}): Recipe =>
  ({ out: G[out], by, tech, inputs: inputs.map(([g, q]) => [G[g], q] as const), labour, ...extra })

export const RECIPES: readonly Recipe[] = [
  recipe('tools', 'craft', ['steel'], [['iron', 0.2], ['wood', 0.3]], 0.16),
  recipe('tools', 'craft', ['iron_smelting'], [['iron', 0.25], ['wood', 0.6]], 0.24),
  recipe('tools', 'craft', ['bronze'], [['copper', 0.2], ['tin', 0.03], ['wood', 0.5]], 0.32),
  recipe('tools', 'craft', ['copper_working'], [['copper', 0.25], ['wood', 0.4]], 0.4),
  recipe('tools', 'craft', ['stone_tools'], [['stone', 0.3], ['wood', 0.2]], 0.45),
  recipe('tools', 'craft', [], [['wood', 0.5]], 0.8),
  recipe('cloth', 'craft', ['weaving'], [['fiber', 0.6]], 0.45),
  recipe('cloth', 'craft', ['sewn_clothing'], [['hides', 0.5]], 0.4),
  recipe('cloth', 'craft', [], [['hides', 0.8]], 0.5),
  recipe('pottery', 'craft', ['pottery', 'kiln'], [['clay', 0.5], ['wood', 0.4]], 0.2),
  recipe('pottery', 'craft', ['pottery'], [['clay', 0.5], ['wood', 0.4]], 0.3),
  recipe('weapons', 'craft', ['firearms'], [['iron', 0.6], ['wood', 0.3]], 0.9),
  recipe('weapons', 'craft', ['iron_smelting'], [['iron', 0.5], ['wood', 0.6]], 0.6),
  recipe('weapons', 'craft', ['bronze'], [['copper', 0.4], ['tin', 0.06], ['wood', 0.4]], 0.7),
  recipe('weapons', 'craft', ['hafting'], [['stone', 0.3], ['wood', 0.3]], 0.8),
  recipe('luxuries', 'artist', ['copper_working'], [['gold', 0.06]], 1.4),
  recipe('luxuries', 'artist', ['glassmaking'], [['stone', 0.4], ['wood', 0.8]], 1.6),
  recipe('luxuries', 'artist', ['dyeing'], [['fiber', 1]], 1.8),
  recipe('luxuries', 'artist', ['cave_art'], [['hides', 0.3], ['stone', 0.2]], 2.4),
  recipe('books', 'scholar', ['printing'], [['fiber', 0.4]], 0.3),
  recipe('books', 'scholar', ['paper', 'writing'], [['fiber', 0.5]], 1.6),
  recipe('books', 'scholar', ['writing'], [['hides', 0.8]], 2.4),
  recipe('medicine', 'healer', ['chemistry', 'germ_theory'], [['energy', 0.3], ['fiber', 0.1]], 0.12),
  recipe('medicine', 'healer', ['herbal_lore'], [['fiber', 0.2]], 0.6),
  recipe('machines', 'engineer', ['machine_tools'], [['iron', 1.5], ['energy', 2]], 1.5),
  recipe('machines', 'engineer', ['steam_engine'], [['iron', 2], ['coal', 2]], 3),
  recipe('machines', 'engineer', ['mechanics'], [['iron', 1.2], ['wood', 3]], 6),
  recipe('electronics', 'engineer', ['electronics'], [['rare_earth', 0.1], ['copper', 0.5], ['energy', 2]], 1.6),
  recipe('energy', 'engineer', ['fusion_power'], [], 0.002),
  recipe('energy', 'engineer', ['nuclear_power'], [['uranium', 0.002]], 0.004),
  recipe('energy', 'engineer', ['solar_power'], [], 0.008),
  recipe('energy', 'engineer', ['combustion_engine', 'oil_refining'], [['oil', 0.35]], 0.01, { smoke: 0.06 }),
  recipe('energy', 'engineer', ['steam_engine'], [['coal', 0.5]], 0.02, { smoke: 0.12 }),
  recipe('energy', 'engineer', ['watermill'], [], 0.04, { river: true }),
]
