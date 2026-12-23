/** Bodily and social needs this season, and the stress that follows from unmet ones. */
import { FLAG, N_NEEDS, N_PERSONALITY, N_TRAITS } from '../../constants.ts'
import { clamp01 } from '../../core/dmath.ts'
import type { Outlook, Survey } from './survey.ts'
import { clampByte, NEED, PERS, TRAIT } from './tables.ts'

const { food: FOOD, water: WATER, warmth: WARMTH, safety: SAFETY, belonging: BELONGING, purpose: PURPOSE } = NEED
const CAUTION = PERS.caution, ADAPTABILITY = PERS.adaptability, COLD_ADAPT = TRAIT.cold_adapt, HEAT_ADAPT = TRAIT.heat_adapt

/** Averages over a settlement that show how badly people want to leave. */
export interface Discontent { hunger: number; danger: number }

/** How far `x` falls short of `enough`, 0..1. */
const lack = (x: number, enough: number): number => (x >= enough ? 0 : (enough - x) / enough)

/** Everyone in the settlement feels the season before anyone acts on it. */
export function feel(q: Outlook, v: Survey): Discontent {
  const { needs, traits, personality, army, flags, health, stress, bornTick } = q.ctx.w.people
  const { rows, waterNeed: water, cold: chill, hot: heat, danger: peril, oppression } = v, { tick } = q.ctx
  const thirst = 0.4 * lack(water, 130), crush = 0.18 * v.crowding, haste = 0.35 * q.density
  let hungry = 0, afraid = 0
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i], n = r * N_NEEDS, t = r * N_TRAITS, c = r * N_PERSONALITY, age = (tick - bornTick[r]) / 4
    const inArmy = army[r] !== 0, captive = (flags[r] & FLAG.captive) !== 0, frail = age < 5 || age > 65 ? 2 : 0
    const caution = personality[c + CAUTION]

    needs[n + WATER] = water
    const cold = chill - (traits[t + COLD_ADAPT] - 128) / 32 + frail + (inArmy ? 3 : 0)
    const hot = heat - (traits[t + HEAT_ADAPT] - 128) / 32 + frail
    const warmth = clampByte(255 - (cold > 0 ? 6 * cold : 0) - (hot > 0 ? 9 * hot : 0))
    needs[n + WARMTH] = warmth
    const secure = 235 - 190 * peril - (caution - 128) * 0.15 * (0.3 + peril) - (inArmy ? 60 : 0) - (captive ? 90 : 0)
    const safety = clampByte(needs[n + SAFETY] * 0.5 + secure * 0.5)
    needs[n + SAFETY] = safety

    const hunger = lack(needs[n + FOOD], 150), danger = lack(safety, 150)
    hungry += hunger
    afraid += danger
    const load = 0.09 + 0.1 * (caution / 255) + 0.5 * hunger + thirst + 0.25 * lack(warmth, 120) + 0.35 * danger + 0.15 * lack(needs[n + BELONGING], 110)
      + 0.08 * lack(needs[n + PURPOSE], 90) + crush + haste + (captive ? 0.55 * Math.max(oppression, 0.6) : 0.25 * oppression) + 0.12 * (1 - health[r])
    const target = clamp01(load * (1.2 - 0.4 * (personality[c + ADAPTABILITY] / 255)))
    const now = stress[r]
    // Strain builds within a season or two; grief and fear fade over a year.
    stress[r] = clamp01(now + (target - now) * (target > now ? 0.35 : 0.18))
  }
  return { hunger: hungry / rows.length, danger: afraid / rows.length }
}
