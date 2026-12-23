import { CULTURE_AXES, N_OCCUPATIONS, N_SKILLS, OCCUPATIONS, SKILLS } from '../../constants.ts'
import type { Law, Occupation, Skill } from '../../constants.ts'
import { clamp } from '../../core/dmath.ts'
import type { Civ, World } from '../../types.ts'
import { O } from './goods.ts'
import type { Turn } from './turn.ts'

const COLLECTIVISM = CULTURE_AXES.indexOf('collectivism')
/** People with these callings are kept by the rest: their keep as a multiple of the average wage. */
const KEEP: Partial<Record<Occupation, number>> = { ruler: 3, official: 1.6, priest: 1.2, soldier: 0.9, scholar: 1, healer: 1.2, builder: 1, engineer: 1.6, trader: 1, sailor: 1, artist: 0.8, explorer: 0.7, laborer: 0.7, elder: 0.5 }
const STIPEND = Float64Array.from(OCCUPATIONS, (o) => KEEP[o] ?? 0)
const TRADE_SKILL: Partial<Record<Occupation, Skill>> = {
  forager: 'foraging', hunter: 'hunting', fisher: 'fishing', farmer: 'farming', herder: 'herding', crafter: 'crafting', builder: 'building', miner: 'mining', trader: 'trading',
  healer: 'healing', scholar: 'scholarship', engineer: 'engineering', artist: 'crafting', sailor: 'seafaring', laborer: 'crafting',
}
const SKILL_OF = Int8Array.from(OCCUPATIONS, (o) => SKILLS.indexOf(TRADE_SKILL[o] ?? 'leadership'))
/** Food, fuel and clothing for one adult ration over a year, in units of food. */
const KEEP_PER_YEAR = 4.2
const ADULT = 15 * 4
/** Clothes, bedding, a share in a hut and in the stores: what even the poorest own, in units of food. */
const HOUSEHOLD = 3
const SAMPLE = 240

const hasLaw = (civ: Civ | undefined, law: Law): boolean => !!civ && civ.laws.some((l) => l.law === law)

/**
 * Once a year the year's output is divided among the adults, who also keep the children. Small communities share; in large
 * or settled ones people live on what their work and property bring, and part of the output goes to those who own land,
 * herds and workshops. Taxes are taken from incomes and paid into real treasuries.
 */
export function divideIncome(t: Turn, rows: readonly number[]): void {
  const { s, w, ctx } = t, { bornTick, wealth, occupation, skills } = w.people, n = rows.length
  const adults = rows.filter((r) => ctx.tick - bornTick[r] >= ADULT)
  const m = adults.length
  if (m === 0) return
  const civ = s.civId ? w.civs.get(s.civId) : undefined
  const settled = t.know.agriculture || t.know.animal_husbandry
  const sharing = clamp(0.95 - 0.0012 * n - (settled ? 0.3 : 0) + 0.4 * ((w.cultures.get(s.cultureId)?.axes[COLLECTIVISM] ?? 0.5) - 0.5), 0.05, 0.92)
  const property = clamp((settled ? 0.14 : 0.03) + (t.know.currency ? 0.06 : 0) + 0.12 * t.industry + (hasLaw(civ, 'property_rights') ? 0.05 : 0) + (hasLaw(civ, 'serfdom') ? 0.1 : 0) + (hasLaw(civ, 'slavery') ? 0.12 : 0)
    - (hasLaw(civ, 'land_reform') ? 0.08 : 0) - (hasLaw(civ, 'labour_rights') ? 0.06 : 0) - (hasLaw(civ, 'welfare') ? 0.05 : 0), 0.02, 0.45)

  // A wage per head for every occupation, from what that work brought in this season.
  const wage = new Float64Array(N_OCCUPATIONS), heads = new Float64Array(N_OCCUPATIONS)
  let earned = 0, owners = 0
  for (const r of adults) { heads[occupation[r]]++; owners += wealth[r] + 0.2 }
  for (let k = 1; k < N_OCCUPATIONS; k++) earned += Math.max(0, t.earned[k])
  const average = earned / m
  for (let k = 0; k < N_OCCUPATIONS; k++) wage[k] = heads[k] ? clamp(Math.max(0, t.earned[k]) / heads[k], Math.max(0.15, STIPEND[k]) * average, 6 * average + 0.01) : 0
  let claims = 0
  const merit = (r: number): number => { const k = occupation[r]; return wage[k] * (0.5 + skills[r * N_SKILLS + SKILL_OF[k]] / 180) }
  for (const r of adults) claims += merit(r)

  // A third of the public chest goes back to the people each year as feasts, stores and upkeep.
  const dividend = 0.3 * Math.max(0, s.treasury)
  s.treasury -= dividend
  const total = s.accounts!.output, keep = (KEEP_PER_YEAR * t.foodNeed) / m
  const taxRate = civ ? clamp(civ.government.taxRate, 0, 0.7) : n > 150 ? 0.02 : 0
  const erosion = 0.92 - 0.25 * clamp(civ?.currency?.inflation ?? 0, 0, 1)
  const sample = new Float64Array(Math.min(m, SAMPLE)), step = m / sample.length
  let taxes = 0, next = 0, taken = 0
  for (let i = 0; i < m; i++) {
    const r = adults[i], own = wealth[r]
    const income = total * (sharing / m + (1 - sharing) * ((1 - property) * (merit(r) / claims) + (property * (own + 0.2)) / owners))
    const tax = taxRate * Math.max(0, income - 0.5 * keep)
    taxes += tax
    const left = income - tax - keep
    // People first live, then spend most of the rest; possessions wear out and money loses value.
    wealth[r] = Math.max(0, own * erosion + (left > 0 ? 0.3 * left : left)) + dividend / m
    if (i >= next && taken < sample.length) { sample[taken++] = wealth[r] + HOUSEHOLD; next += step }
  }
  if (civ) { civ.treasury += 0.75 * taxes; s.treasury += 0.25 * taxes } else s.treasury += taxes
  s.inequality += 0.5 * (gini(sample.subarray(0, taken)) - s.inequality)
}

/** 0 = all equal .. 1 = one owns everything. Sorts its argument. */
export function gini(x: Float64Array): number {
  const n = x.length
  if (n < 2) return 0
  x.sort()
  let sum = 0, weighted = 0
  for (let i = 0; i < n; i++) { sum += x[i]; weighted += (i + 1) * x[i] }
  return sum > 1e-9 ? clamp((2 * weighted) / (n * sum) - (n + 1) / n, 0, 1) : 0
}

/** Pays a living person; false when they are gone. */
export function pay(w: World, personId: number, amount: number): boolean {
  const p = w.people
  if (!(amount > 0) || !p.isAlive(personId)) return false
  p.wealth[p.row(personId)] += amount
  return true
}
/** Works at buying and selling, on land or at sea. */
export const isMerchant = (occupation: number): boolean => occupation === O.trader || occupation === O.sailor
