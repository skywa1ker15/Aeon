import { CULTURE_AXES, N_OCCUPATIONS, N_SKILLS, OCCUPATIONS, SKILLS } from '../../constants.ts'
import type { Law, Occupation, Skill } from '../../constants.ts'
import { clamp } from '../../core/dmath.ts'
import type { Civ, Settlement, SimContext, World } from '../../types.ts'
import { O } from './goods.ts'
import type { Turn } from './turn.ts'

const COLLECTIVISM = CULTURE_AXES.indexOf('collectivism'), HIERARCHY = CULTURE_AXES.indexOf('hierarchy')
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

/** No calling pays more than this many average wages for long: others take it up, or do without. */
const BEST_PAID = 4
/** Age from which parents hand their property on, and the shares given each year from then on and once when a child comes of age. */
const RETIRE = 55 * 4
const HANDED_ON = 0.12
const DOWRY = 0.1
/** Part of incomes that an occupying power takes on top of its usual taxes. */
const WAR_LEVY = 0.08

/**
 * Once a year the year's output is divided among the adults, who also keep the children. Small communities share; in large
 * or settled ones people live on what their work and property bring, and part of the output goes to those who own land,
 * herds and workshops. Taxes are taken from incomes and paid into real treasuries. Those who cannot live on what they get
 * are helped by those who have more than they need, as far as custom and law ask it.
 */
export function divideIncome(t: Turn, rows: readonly number[]): void {
  const { s, w, ctx } = t, { bornTick, wealth, occupation, skills } = w.people, n = rows.length
  const adults = rows.filter((r) => ctx.tick - bornTick[r] >= ADULT)
  const m = adults.length
  if (m === 0) return
  const civ = s.civId ? w.civs.get(s.civId) : undefined
  // Whoever holds the town by force collects its taxes, with a levy for the army that holds it.
  const holder = s.occupierId && s.occupierId !== s.civId ? w.civs.get(s.occupierId) : undefined, collector = holder ?? civ
  const settled = t.know.agriculture || t.know.animal_husbandry
  const axes = w.cultures.get(s.cultureId)?.axes, money = !!civ?.currency
  // Where things are bought and sold, neighbours owe each other less; where rank counts, land and herds gather in fewer hands.
  const sharing = clamp(0.95 - 0.0012 * n - (settled ? 0.3 : 0) - (money ? 0.2 : 0) + 0.4 * ((axes?.[COLLECTIVISM] ?? 0.5) - 0.5), 0.05, 0.92)
  const property = clamp((settled ? 0.14 + 0.16 * ((axes?.[HIERARCHY] ?? 0.5) - 0.5) : 0.03) + (money ? 0.1 : 0) + 0.12 * t.industry + (hasLaw(civ, 'property_rights') ? 0.05 : 0) + (hasLaw(civ, 'serfdom') ? 0.1 : 0) + (hasLaw(civ, 'slavery') ? 0.12 : 0)
    - (hasLaw(civ, 'land_reform') ? 0.08 : 0) - (hasLaw(civ, 'labour_rights') ? 0.06 : 0) - (hasLaw(civ, 'welfare') ? 0.05 : 0), 0.02, 0.45)
  handOn(t, adults)

  // A wage per head for every occupation, from what that work brought in over the year.
  const books = s.accounts!, year = books.earned!
  const wage = new Float64Array(N_OCCUPATIONS), heads = new Float64Array(N_OCCUPATIONS)
  let earned = 0, owners = 0
  for (const r of adults) { heads[occupation[r]]++; owners += wealth[r] + 0.2 }
  for (let k = 1; k < N_OCCUPATIONS; k++) if (heads[k]) earned += year[k]
  const average = earned / m
  for (let k = 0; k < N_OCCUPATIONS; k++) wage[k] = heads[k] ? clamp(year[k] / heads[k], Math.max(0.15, STIPEND[k]) * average, BEST_PAID * average) : 0
  let claims = 0
  const merit = (r: number): number => { const k = occupation[r]; return wage[k] * (0.5 + skills[r * N_SKILLS + SKILL_OF[k]] / 180) }
  for (const r of adults) claims += merit(r)

  // A third of the public chest goes back to the people each year as feasts, stores and upkeep.
  const dividend = 0.3 * Math.max(0, s.treasury)
  s.treasury -= dividend
  const total = books.output, keep = (KEEP_PER_YEAR * t.foodNeed) / m
  const taxRate = collector ? clamp(collector.government.taxRate + (holder ? WAR_LEVY : 0), 0, 0.7) : n > 150 ? 0.02 : 0
  const left = new Float64Array(m)
  let taxes = 0, spare = 0, lacking = 0
  for (let i = 0; i < m; i++) {
    const r = adults[i], own = wealth[r]
    // In a year when nobody earned anything, because the granaries were full or the band was on the move, all have the same claim.
    const income = total * (sharing / m + (1 - sharing) * ((1 - property) * (claims > 0 ? merit(r) / claims : 1 / m) + (property * (own + 0.2)) / owners))
    const tax = taxRate * Math.max(0, income - 0.5 * keep)
    taxes += tax
    left[i] = income - tax - keep
    if (left[i] > 0) spare += left[i]
    else lacking += Math.max(0, -left[i] - 0.5 * own)
  }
  // Kin and neighbours make up part of what the needy lack beyond their own savings, each giver in proportion to what is left over.
  const help = Math.min(lacking * clamp(0.3 + 0.7 * sharing + (hasLaw(civ, 'welfare') ? 0.2 : 0), 0, 0.95), 0.5 * spare)
  const given = spare > 0 ? help / spare : 0, met = lacking > 0 ? help / lacking : 0
  // Whoever owns many ordinary incomes is expected to give feasts, dowries and buildings, most of all where people share everything.
  const modest = ((2 + 11 * (1 - sharing)) * total) / m, largesse = 0.1 + 0.3 * sharing
  let feasts = 0
  const erosion = 0.92 - 0.25 * clamp(civ?.currency?.inflation ?? 0, 0, 1)
  const sample = new Float64Array(Math.min(m, SAMPLE)), step = m / sample.length
  let next = 0, taken = 0
  for (let i = 0; i < m; i++) {
    const r = adults[i], own = wealth[r]
    // People first live, then spend most of the rest; possessions wear out and money loses value.
    const change = left[i] > 0 ? 0.3 * left[i] * (1 - given) : left[i] + met * Math.max(0, -left[i] - 0.5 * own)
    const now = Math.max(0, own * erosion + change), gift = now > modest ? largesse * (now - modest) : 0
    feasts += gift
    wealth[r] = now - gift + dividend / m
    if (i >= next && taken < sample.length) { sample[taken++] = wealth[r] + HOUSEHOLD; next += step }
  }
  s.treasury += feasts
  if (collector) { collector.treasury += 0.75 * taxes; s.treasury += 0.25 * taxes } else s.treasury += taxes
  s.inequality += 0.5 * (gini(sample.subarray(0, taken)) - s.inequality)
}

/** Property passes from ageing parents to all their grown children in equal parts, and children who come of age get a start. */
function handOn(t: Turn, adults: readonly number[]): void {
  const p = t.w.people, { bornTick, wealth, settlement } = p, now = t.ctx.tick, home = t.s.id
  const gifts: number[] = [], heirs = new Map<number, number>()
  for (const r of adults) {
    const first = now - bornTick[r] < ADULT + 4
    for (const parent of [p.row(p.mother[r]), p.row(p.father[r])]) {
      if (parent < 0 || settlement[parent] !== home || !(wealth[parent] > 1)) continue
      if (now - bornTick[parent] >= RETIRE) { heirs.set(parent, (heirs.get(parent) ?? 0) + 1); gifts.push(r, parent) } else if (first) { const x = DOWRY * wealth[parent]; wealth[parent] -= x; wealth[r] += x }
    }
  }
  const before = new Map<number, number>()
  for (const parent of heirs.keys()) before.set(parent, wealth[parent])
  for (let i = 0; i < gifts.length; i += 2) {
    const x = (HANDED_ON * before.get(gifts[i + 1])!) / heirs.get(gifts[i + 1])!
    wealth[gifts[i + 1]] -= x
    wealth[gifts[i]] += x
  }
}

/**
 * What a caravan earned. Its leader and the other merchants keep a commission that competition holds to a few ordinary
 * incomes; the rest belongs to those who made and lent the goods, so it goes to the common chest.
 */
export function shareProfit(ctx: SimContext, from: Settlement, leaderId: number, profit: number): void {
  const { w } = ctx, p = w.people
  if (!(profit > 0)) return
  const civ = from.civId ? w.civs.get(from.civId) : undefined, market = !!civ?.currency
  const ordinary = (from.accounts?.output ?? 4 * from.population) / Math.max(1, 0.6 * from.population)
  const crew = ctx.residents(from.id).filter((r) => isMerchant(p.occupation[r]) && p.id[r] !== leaderId)
  let rest = profit
  const part = Math.min((market ? 0.3 : 0.15) * profit, (market ? 3 : 1) * ordinary)
  if (pay(w, leaderId, part)) rest -= part
  const each = crew.length ? Math.min((0.3 * profit) / crew.length, (market ? 1 : 0.5) * ordinary) : 0
  for (const r of crew) { p.wealth[r] += each; rest -= each }
  from.treasury += Math.max(0, rest)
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
