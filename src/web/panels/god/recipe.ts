import { DEFAULT_CONFIG, DEFAULT_RULES } from '../../../sim/defaults.ts'
import { PLANET_SIZES } from '../../../sim/god/worlds.ts'
import type { SimConfig, World } from '../../../sim/types.ts'
import { RULES } from './Record.tsx'

/** Planet sizes on offer. The size is part of what grows from a seed: another size is another planet. */
export const SIZES = [
  { level: PLANET_SIZES['full']!, name: 'Full size, as the shared world' },
  { level: PLANET_SIZES['medium']!, name: 'Medium, runs faster' },
  { level: PLANET_SIZES['small']!, name: 'Small, runs fastest' },
]
export const sizeName = (level: number): string => SIZES.find((s) => s.level === level)?.name.split(',')[0] ?? `Size ${level}`

export type Rates = SimConfig['rates']
export const RATE_KEYS = Object.keys(DEFAULT_CONFIG.rates) as (keyof Rates)[]

/** Everything besides the engine that decides how a world begins. Rules and rates are listed only where they differ from the usual ones. */
export interface Recipe { name: string; seed: string; level: number; limit: number; rules: Record<string, number>; rates: Record<string, number> }
/** The options a world began with: what the owner changed later is taken back to its first value. */
export function recipeOf(w: World): Recipe {
  const first = (rule: string, now: number): number => w.rules.overrides.find((o) => o.rule === rule)?.from ?? now
  const changed = (list: [key: string, value: number, usual: number][]): Record<string, number> => Object.fromEntries(list.filter(([, value, usual]) => value !== usual).map(([key, value]) => [key, value]))
  return {
    name: w.meta.name, seed: w.meta.seed, level: w.config.gridLevel, limit: first('maxPopulation', w.config.maxPopulation),
    rules: changed(RULES.map((r) => [r.key, first(r.key, w.rules[r.key]), DEFAULT_RULES[r.key]])),
    rates: changed(RATE_KEYS.map((k) => [k, first(`rates.${k}`, w.config.rates[k]), DEFAULT_CONFIG.rates[k]])),
  }
}
