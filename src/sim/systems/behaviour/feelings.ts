/** Bodily and social needs this season, and the stress that follows from unmet ones. */
import { FLAG, N_NEEDS, N_PERSONALITY, N_TRAITS } from '../../constants.ts'
import { clamp01 } from '../../core/dmath.ts'
import type { Outlook, Survey } from './survey.ts'
import { clampByte, NEED, PERS, TRAIT } from './tables.ts'

const { food: FOOD, water: WATER, warmth: WARMTH, safety: SAFETY, belonging: BELONGING, purpose: PURPOSE } = NEED
const CAUTION = PERS.caution, ADAPTABILITY = PERS.adaptability, COLD_ADAPT = TRAIT.cold_adapt, HEAT_ADAPT = TRAIT.heat_adapt

/** Sums over a settlement that show how badly people want to leave. */
export interface Discontent { hunger: number; danger: number }

/** How far `x` falls short of `enough`, 0..1. */
const lack = (x: number, enough: number): number => (x >= enough ? 0 : (enough - x) / enough)

export function feel(q: Outlook, v: Survey, r: number, age: number, sum: Discontent): void {
  const { needs, traits, personality, army, flags, health, stress } = q.ctx.w.people
  const n = r * N_NEEDS, t = r * N_TRAITS, c = r * N_PERSONALITY
  const inArmy = army[r] !== 0, frail = age < 5 || age > 65 ? 2 : 0
  const captive = (flags[r] & FLAG.captive) !== 0
  const caution = personality[c + CAUTION]

  const water = v.waterNeed
  needs[n + WATER] = water
  const cold = v.cold - (traits[t + COLD_ADAPT] - 128) / 32 + frail + (inArmy ? 3 : 0)
  const hot = v.hot - (traits[t + HEAT_ADAPT] - 128) / 32 + frail
  const warmth = clampByte(255 - (cold > 0 ? 6 * cold : 0) - (hot > 0 ? 9 * hot : 0))
  needs[n + WARMTH] = warmth
  const secure = 235 - 190 * v.danger - (caution - 128) * 0.15 * (0.3 + v.danger) - (inArmy ? 60 : 0) - (captive ? 90 : 0)
  const safety = clampByte(needs[n + SAFETY] * 0.5 + secure * 0.5)
  needs[n + SAFETY] = safety

  const hunger = lack(needs[n + FOOD], 150), danger = lack(safety, 150)
  sum.hunger += hunger
  sum.danger += danger
  const load = 0.09 + 0.1 * (caution / 255) + 0.5 * hunger + 0.4 * lack(water, 130) + 0.25 * lack(warmth, 120) + 0.35 * danger + 0.15 * lack(needs[n + BELONGING], 110)
    + 0.08 * lack(needs[n + PURPOSE], 90) + 0.18 * v.crowding + 0.35 * q.density + (captive ? (0.25 + 0.3) * Math.max(v.oppression, 0.6) : 0.25 * v.oppression) + 0.12 * (1 - health[r])
  const target = clamp01(load * (1.2 - 0.4 * (personality[c + ADAPTABILITY] / 255)))
  const now = stress[r]
  // Strain builds within a season or two; grief and fear fade over a year.
  stress[r] = clamp01(now + (target - now) * (target > now ? 0.35 : 0.18))
}
