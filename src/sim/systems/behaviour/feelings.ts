/** Bodily and social needs this season, and the stress that follows from unmet ones. */
import { FLAG, N_NEEDS, N_PERSONALITY, N_TRAITS } from '../../constants.ts'
import { clamp01 } from '../../core/dmath.ts'
import type { Outlook, Survey } from './survey.ts'
import { clampByte, NEED, PERS, TRAIT } from './tables.ts'

/** Sums over a settlement that show how badly people want to leave. */
export interface Discontent { hunger: number; danger: number }

/** How far `x` falls short of `enough`, 0..1. */
const lack = (x: number, enough: number): number => (x >= enough ? 0 : (enough - x) / enough)

export function feel(q: Outlook, v: Survey, r: number, age: number, sum: Discontent): void {
  const p = q.ctx.w.people
  const n = r * N_NEEDS, t = r * N_TRAITS, c = r * N_PERSONALITY
  const inArmy = p.army[r] !== 0, frail = age < 5 || age > 65 ? 2 : 0
  const captive = (p.flags[r] & FLAG.captive) !== 0

  const water = v.waterNeed
  p.needs[n + NEED.water] = water
  const cold = v.cold - (p.traits[t + TRAIT.cold_adapt] - 128) / 32 + frail + (inArmy ? 3 : 0)
  const hot = v.hot - (p.traits[t + TRAIT.heat_adapt] - 128) / 32 + frail
  const warmth = clampByte(255 - 6 * Math.max(0, cold) - 9 * Math.max(0, hot))
  p.needs[n + NEED.warmth] = warmth
  const secure = 235 - 190 * v.danger - (p.personality[c + PERS.caution] - 128) * 0.15 * (0.3 + v.danger) - (inArmy ? 60 : 0) - (captive ? 90 : 0)
  const safety = clampByte(p.needs[n + NEED.safety] * 0.5 + secure * 0.5)
  p.needs[n + NEED.safety] = safety

  const food = p.needs[n + NEED.food]
  const hunger = lack(food, 150), danger = lack(safety, 150)
  sum.hunger += hunger
  sum.danger += danger
  const load = 0.09 + 0.1 * (p.personality[c + PERS.caution] / 255) + 0.5 * hunger + 0.4 * lack(water, 130) + 0.25 * lack(warmth, 120) + 0.35 * danger + 0.15 * lack(p.needs[n + NEED.belonging], 110)
    + 0.08 * lack(p.needs[n + NEED.purpose], 90) + 0.18 * v.crowding + 0.35 * q.density + (0.25 + (captive ? 0.3 : 0)) * Math.max(v.oppression, captive ? 0.6 : 0) + 0.12 * (1 - p.health[r])
  const target = clamp01(load * (1.2 - 0.4 * (p.personality[c + PERS.adaptability] / 255)))
  const now = p.stress[r]
  // Strain builds within a season or two; grief and fear fade over a year.
  p.stress[r] = clamp01(now + (target - now) * (target > now ? 0.35 : 0.18))
}
