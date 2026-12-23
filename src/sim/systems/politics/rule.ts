import { FLAG, OCCUPATIONS } from '../../constants.ts'
import { clamp, clamp01, log10 } from '../../core/dmath.ts'
import type { SimContext, World } from '../../types.ts'
import { AX, FORMS } from './forms.ts'
import { characterOf } from './leaders.ts'
import type { Character } from './leaders.ts'
import { grievances, hasLaw, strengthOf } from './polity.ts'
import type { Polity } from './polity.ts'
import { rulerOf } from './regent.ts'

const SOLDIER = OCCUPATIONS.indexOf('soldier'), OFFICIAL = OCCUPATIONS.indexOf('official'), SCHOLAR = OCCUPATIONS.indexOf('scholar'), HEALER = OCCUPATIONS.indexOf('healer')
/** Yearly pay in wealth units (one unit = a typical adult's yearly surplus). */
export const WAGE = 0.8, STIPEND = 3

/** 0..1: how much of the realm officials, records and roads can actually govern. */
export function administration(p: Polity): number {
  const reach = 1 + 60 * (p.officials / Math.max(1, p.adults.length)) + (hasLaw(p.civ, 'written_law') ? 1.5 : 0) + (p.has('bureaucracy') ? 4 : 0) + (p.has('roads') ? 1 : 0)
    + (p.has('telegraph') ? 6 : 0) + (p.civ.institutions.find((i) => i.kind === 'bureaucracy')?.strength ?? 0) * 6 + (p.civ.government.kind === 'federation' ? 5 : 0)
  return clamp01(reach / (0.5 + p.settlements * 0.75 + log10(Math.max(10, p.population)) - 1))
}

/** What a careful treasurer keeps back: two years of pay for those who serve and a little for every resident. */
export const reserveOf = (p: Polity): number => 2 * ((p.soldiers + p.officials) * WAGE + STIPEND) + 0.6 * p.population

/** Moves the tax rate toward what the form of government, the ruler and the wars of the day call for. */
export function setTaxRate(p: Polity, c: Character): void {
  const { civ } = p
  const g = civ.government
  const greed = 0.75 + 0.5 * (1 - c.honesty) + 0.35 * p.war - 0.3 * p.creed[AX.market]! + (hasLaw(civ, 'welfare') ? 0.2 : 0) + (hasLaw(civ, 'public_education') ? 0.1 : 0)
  // Hungry people cannot be taxed; rulers who care, or fear revolt, ease off.
  const mercy = clamp((p.food - 0.5) * 2, 0.2, 1) * (1 - 0.35 * p.unrest * c.caution)
  // A full treasury takes away the reason for high dues, for rulers who need reasons.
  const plenty = 1 - 0.6 * c.honesty * clamp01((civ.treasury / reserveOf(p) - 1) / 4)
  const target = Math.min(hasLaw(civ, 'taxation') ? 0.45 : 0.04, FORMS[g.kind].tax * greed * mercy * plenty)
  g.taxRate += (target - g.taxRate) * 0.35
  if (g.taxRate < 0.002) g.taxRate = 0
}

/**
 * Pays soldiers, officials, teachers and the poor from the treasury into people's own purses.
 * Money the corrupt divert ends up with the leader. Returns the share of wages covered, 0..1.
 */
export function spendTreasury(ctx: SimContext, p: Polity, c: Character): number {
  const { civ } = p
  const people = ctx.w.people
  const leader = people.row(rulerOf(ctx.w, civ))
  const budget = Math.max(0, civ.treasury) * 0.7
  if (budget <= 0) return p.soldiers + p.officials > 0 ? 0 : 1
  const stolen = budget * 0.25 * civ.government.corruption * (1.2 - c.honesty)
  const paid = Math.min(1, (budget - stolen) / ((p.soldiers + p.officials) * WAGE + STIPEND))
  let left = budget - stolen - paid * ((p.soldiers + p.officials) * WAGE + STIPEND)
  const teach = hasLaw(civ, 'public_education') && p.scholars > 0 ? Math.min(left * 0.4, p.scholars * WAGE) : 0
  left -= teach
  const poverty = p.meanWealth * 0.35
  let needy = 0
  for (const r of p.adults) if (people.wealth[r]! < poverty) needy++
  const heal = hasLaw(civ, 'public_health') && p.healers > 0 ? left * 0.2 : 0
  const relief = hasLaw(civ, 'welfare') && needy > 0 ? left * 0.4 : 0

  let spent = 0
  const give = (row: number, amount: number): void => { people.wealth[row]! += amount; spent += amount }
  if (leader >= 0) give(leader, stolen + paid * STIPEND)
  for (const r of p.adults) {
    const o = people.occupation[r]!
    const poor = people.wealth[r]! < poverty
    if (o === SOLDIER || people.army[r] || o === OFFICIAL) give(r, WAGE * paid)
    else if (o === SCHOLAR && teach > 0) give(r, teach / p.scholars)
    else if (o === HEALER && heal > 0) give(r, heal / p.healers)
    if (relief > 0 && poor) give(r, relief / needy)
  }
  civ.treasury = Math.max(0, civ.treasury - spent)
  return paid
}

/** Where legitimacy is heading, from the lives people actually lead and what they believe. */
export function legitimacyTarget(ctx: SimContext, p: Polity, c: Character, suitability: number): number {
  const { civ } = p
  const reign = civ.leaders.at(-1)
  const tenure = reign && reign.toTick < 0 ? Math.min(1, (ctx.tick - reign.fromTick) / 60) : 0
  const settled = Math.min(1, (ctx.tick - civ.government.sinceTick) / 160)
  const creed = ctx.w.ideologies.get(civ.ideologyId)?.axes
  // Priests who preach for the government reach only those who share its faith. Where places send speakers, more is accepted.
  const church = strengthOf(civ, 'church'), heard = 0.04 * strengthOf(civ, 'council') + 0.05 * strengthOf(civ, 'parliament')
  let accord = 0
  if (creed) for (let i = 0; i < creed.length; i++) accord += creed[i]! * p.creed[i]!
  // Being fed is taken for granted. Hunger, disgrace, theft and dues are not.
  const plenty = 0.03 * clamp01((p.food - 0.95) / 0.1) - 0.9 * Math.max(0, 0.95 - p.food) - 0.3 * Math.max(0, 0.8 - p.hungriest.foodSecurity)
  return clamp01(
    0.47 + plenty + 0.18 * (p.prosperity - 0.4) - 0.3 * p.unrest - 0.12 * p.stress - 0.3 * Math.max(0, p.inequality - 0.4) * (1.35 - 0.7 * p.culture('hierarchy')) - 0.4 * civ.government.corruption
    - 0.9 * Math.max(0, civ.government.taxRate - 0.06) + 0.14 * (p.faithShare - 0.5) * p.culture('spirituality') + 0.06 * church * p.faithShare + heard + 0.07 * tenure + 0.06 * settled + 0.28 * (c.skill - 0.3) + 0.1 * (c.empathy - 0.5)
    + 0.25 * p.fortune - 0.25 * (p.defeat?.fresh ?? 0) - 0.18 * civ.warWeariness - 0.14 * (1 - administration(p)) - 0.12 * p.diversity + 0.12 * clamp(accord, -1, 1) + 0.25 * clamp(suitability, -0.6, 0.2) - 0.2 * p.crisis,
  )
}

/** 0..1: how many things go badly wrong at once. A single bad harvest is not a crisis. Hunger, lost output, inflation and unpaid soldiers come in through the economy's `strain`. */
export function crisisLevel(p: Polity): number {
  const { civ } = p
  const g = civ.government
  return clamp01(
    0.8 * (civ.strain ?? 0) + 0.3 * Math.max(0, 0.85 - p.food) + 0.5 * p.war * Math.max(0, -p.fortune) + 0.25 * civ.warWeariness + 0.6 * Math.max(0, p.unrest - 0.35) + 0.5 * Math.max(0, 0.35 - g.legitimacy)
    + 1.2 * Math.max(0, p.sick - 0.12) + (g.kind === 'anarchy' ? 0.25 : 0),
  )
}

/** Yearly update of crisis, legitimacy, corruption and stability. `suitability` = fit of the present form minus the best alternative. */
export function updateStanding(ctx: SimContext, p: Polity, suitability: number, paid: number): void {
  const { civ } = p
  const g = civ.government
  const c = characterOf(ctx.w, rulerOf(ctx.w, civ))
  civ.crisis = clamp01(civ.crisis + (crisisLevel(p) - civ.crisis) * 0.5)
  p.crisis = civ.crisis
  const reign = civ.leaders.at(-1)
  const target = legitimacyTarget(ctx, p, c, suitability)
  // People give a new ruler a few years before they judge.
  const patience = reign && reign.toTick < 0 && ctx.tick - reign.fromTick < 24 && target < g.legitimacy ? 0.15 : 0.25
  g.legitimacy = clamp01(g.legitimacy + (target - g.legitimacy) * patience)

  const form = FORMS[g.kind]
  const long = reign && reign.toTick < 0 ? clamp01((ctx.tick - reign.fromTick - 60) / 100) : 0
  const scale = clamp01((log10(Math.max(1, p.population)) - 1.7) / 2)
  // Readers, courts, parliaments and written rules each make theft harder, but none ends it.
  const checks = (1 - 0.4 * p.literacy) * (1 - 0.35 * strengthOf(civ, 'court')) * (1 - 0.2 * strengthOf(civ, 'parliament')) * (hasLaw(civ, 'written_law') ? 0.85 : 1)
  const graft = clamp01(0.02 + scale * (0.12 + 0.4 * (1 - c.honesty) + 0.28 * form.authority + 0.15 * long + 0.8 * g.taxRate + 0.2 * (1 - paid)) * checks)
  const before = g.corruption
  g.corruption = clamp01(before + (graft - before) * 0.12)
  if (before <= 0.5 && g.corruption > 0.5) {
    const leader = reign?.name ?? 'nobody'
    ctx.emit({
      type: 'corruption', importance: 2, title: `Corruption took hold in ${civ.name}`,
      description: `Officials of ${civ.name} now keep a large part of what they collect. ${Math.round(g.taxRate * 100)}% of incomes is taxed and ${p.officials} officials handle it under ${leader}.`,
      cause: c.honesty < 0.4 ? `${leader} put personal gain before duty` : paid < 0.8 ? `The treasury paid only ${Math.round(paid * 100)}% of official wages` : `${form.label.charAt(0).toUpperCase()}${form.label.slice(1)} left officials answerable to nobody`,
      cell: p.capital.cell, people: [civ.leaderId], settlements: [p.capital.id], civs: [civ.id], consequences: ['Legitimacy falls while corruption lasts'], data: { corruption: Math.round(g.corruption * 100) }, key: `corruption:${civ.id}`, keyYears: 25,
    })
  }

  const radicals = civ.factions.reduce((sum, f) => sum + f.support * f.radical, 0)
  const order = clamp01(0.1 + 0.55 * g.legitimacy + 0.25 * (1 - p.unrest) + 0.2 * administration(p) - 0.35 * p.crisis - 0.45 * radicals - 0.15 * (1 - paid) * clamp01(p.soldierShare * 10) + 0.1 * form.authority * clamp01(p.soldierShare * 10) - (g.kind === 'anarchy' ? 0.4 : 0))
  g.stability = clamp01(g.stability + (order - g.stability) * 0.35)
}

/** A triumph or a disgrace that the whole realm hears of moves its trust in the government at once. */
export function swayLegitimacy(w: World, civId: number, by: number): void {
  const g = w.civs.get(civId)?.government
  if (g) g.legitimacy = clamp01(g.legitimacy + by)
}

/** Fear and anger under a harsh or failing government reach people as stress. */
export function pressPeople(ctx: SimContext, p: Polity): void {
  const people = ctx.w.people
  const worst = grievances(ctx, p)[0]
  if (!worst || worst.weight < 0.25) return
  const add = Math.min(0.06, worst.weight * 0.08)
  for (const r of p.adults) if (!(people.flags[r]! & FLAG.leader)) people.stress[r] = Math.min(1, people.stress[r]! + add)
}
