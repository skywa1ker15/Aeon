import { DEPOSIT_KINDS, N_GOODS, TECH_INDEX, type DepositKind, type Tech } from '../../constants.ts'
import { bitHas } from '../../core/bitset.ts'
import { ORE_OF, RECIPES, type Recipe } from './goods.ts'

/** Technologies the economy asks about every season. */
const ASKED = [
  'fire', 'fishing_gear', 'animal_husbandry', 'agriculture', 'irrigation', 'crop_rotation', 'fertilizer', 'weaving', 'pottery', 'herbal_lore', 'writing', 'brickmaking', 'currency',
  'coal_mining', 'mechanics', 'watermill', 'steam_engine', 'factories', 'electricity', 'electronics',
] as const satisfies readonly Tech[]

/** What a set of known technologies means for work: flags, recipes per good (best first) and usable ores. */
export type Know = Readonly<Record<(typeof ASKED)[number], boolean>> & { readonly ways: readonly (readonly Recipe[])[]; readonly ores: Readonly<Record<DepositKind, boolean>> }

/** Pure function of the bitset, cached because most places know the same things for decades. */
const cache = new Map<string, Know>()
/** The last answer for each bitset and what it held then, so that the key is written out only when something was learnt or lost. */
const latest = new WeakMap<Uint32Array, { held: Uint32Array; know: Know }>()
export function whatPeopleKnow(known: Uint32Array): Know {
  const last = latest.get(known)
  if (last && last.held.every((x, i) => x === known[i])) return last.know
  const know = compile(known)
  latest.set(known, { held: known.slice(), know })
  return know
}
function compile(known: Uint32Array): Know {
  const key = known.join()
  const hit = cache.get(key)
  if (hit) return hit
  const has = (t: Tech): boolean => bitHas(known, TECH_INDEX[t])
  const made = {
    ...(Object.fromEntries(ASKED.map((t) => [t, has(t)])) as Record<(typeof ASKED)[number], boolean>),
    ways: Array.from({ length: N_GOODS }, (_, g) => RECIPES.filter((r) => r.out === g && r.tech.every(has))),
    ores: Object.fromEntries(DEPOSIT_KINDS.map((k) => [k, ORE_OF[k].tech.length === 0 || ORE_OF[k].tech.some(has)])) as Record<DepositKind, boolean>,
  }
  if (cache.size >= 1000) cache.clear()
  cache.set(key, made)
  return made
}
