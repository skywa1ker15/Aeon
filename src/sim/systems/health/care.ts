/** What a place does to infection: sanitation, crowding, climate, healers, medicine, vaccination and personal resistance. */
import { BUILDINGS, GENOME_BYTES, GOODS, MODS, N_IMMUNITIES, N_NEEDS, NEEDS, OCCUPATIONS } from '../../constants.ts'
import type { Law } from '../../constants.ts'
import { clamp, clamp01 } from '../../core/dmath.ts'
import { hasFreshWater } from '../../core/geo.ts'
import type { Disease, Settlement, SimContext, World } from '../../types.ts'
import { takeStock } from '../economy.ts'
import { hereditaryConditions, hereditaryRisk, infectionResistance } from '../genetics.ts'
import { hasTech } from '../technology.ts'
import { called, isSlow, LIFELONG } from './strain.ts'
import type { Route } from './strain.ts'

const WELL = BUILDINGS.indexOf('well'), AQUEDUCT = BUILDINGS.indexOf('aqueduct'), HOSPITAL = BUILDINGS.indexOf('hospital')
const M_MEDICINE = MODS.indexOf('medicine'), M_SANITATION = MODS.indexOf('sanitation')
const HEALER = OCCUPATIONS.indexOf('healer'), MEDICINE = GOODS.indexOf('medicine'), FOOD = NEEDS.indexOf('food')
export const LIVESTOCK = GOODS.indexOf('livestock')

export const hasLaw = (w: World, s: Settlement, law: Law): boolean => !!s.civId && !!w.civs.get(s.civId)?.laws.some((l) => l.law === law)

/** 0 foul .. 1 clean. Crowding and heat foul a place; running water, wells, drains and public health clean it. */
export function sanitationTarget(w: World, s: Settlement): number {
  const pl = w.planet, pop = Math.max(1, s.population), crowd = pop / (pop + 250)
  let v = s.mobile ? 0.62 : 0.52
  v -= 0.42 * crowd + 0.12 * (0.5 - s.housing)
  if (hasFreshWater(pl, s.cell)) v += 0.08
  v -= 0.15 * (1 - clamp01(s.waterSecurity)) + 0.15 * clamp01(pl.pollution[s.cell]!)
  v += 0.12 * Math.min(1, (s.buildings[WELL]! * 80) / pop) + 0.16 * Math.min(1, (s.buildings[AQUEDUCT]! * 600) / pop) + 0.06 * Math.min(1, (s.buildings[HOSPITAL]! * 500) / pop)
  v += 0.2 * clamp(s.mods[M_SANITATION]! - 1, -1, 2)
  if (hasTech(s, 'sanitation')) v += 0.1
  if (hasTech(s, 'germ_theory')) v += 0.1
  if (hasLaw(w, s, 'public_health')) v += 0.08
  if (floodAt(w, s)) v -= 0.2
  return clamp(v, 0.02, 1)
}
/** Event id of a flood or tsunami now covering the settlement, else 0. */
export function floodAt(w: World, s: Settlement): number {
  for (const h of w.hazards) if ((h.kind === 'flood' || h.kind === 'tsunami' || h.kind === 'hurricane') && h.endTick >= w.tick && (h.cell === s.cell || h.cells.includes(s.cell))) return h.eventId
  return 0
}

/** 0 none .. about 1.2: biting insects need warmth and standing water. */
export function insects(w: World, cell: number): number {
  const pl = w.planet
  return 1.2 * clamp01((pl.temp[cell]! / 100 - 14) / 10) * clamp01((pl.moisture[cell]! - 0.25) / 0.4)
}

/** Multiplier on contagion for each route this season. */
export type Conditions = Record<Route, number>
export function conditionsAt(w: World, s: Settlement): Conditions {
  const pl = w.planet, pop = s.population, san = s.sanitation
  const crowd = (0.28 + (0.72 * pop) / (pop + 160)) * (1.25 - 0.5 * clamp01(s.housing)) * (s.mobile ? 0.75 : 1)
  const cold = clamp((pl.tempMean[s.cell]! - pl.temp[s.cell]!) / Math.max(300, pl.tempSwing[s.cell]!), -1, 1)
  const germ = hasTech(s, 'germ_theory'), rule = hasLaw(w, s, 'public_health') ? 0.85 : 1
  return {
    air: crowd * (1 + 0.25 * cold) * (germ ? 0.8 : 1) * rule,
    contact: crowd * (1.3 - 0.6 * san) * (germ ? 0.65 : 1) * rule,
    water: (0.4 + 0.6 * crowd) * Math.max(0.05, 1.6 - 1.7 * san) * (1 - 0.25 * cold) * (germ ? 0.6 : 1) * rule,
    vector: insects(w, s.cell) * (1.25 - 0.6 * san) * (germ ? 0.75 : 1) * rule,
    flea: crowd * (1.4 - 0.9 * san) * (1 - 0.2 * cold) * (germ ? 0.6 : 1) * rule,
  }
}

/** Multiplier on lethality per route from nursing, healers, medicine stocks and antibiotics. */
export function careAt(ctx: SimContext, s: Settlement, sick: number): Record<Route, number> {
  const nursing = clamp01(1 - sick / Math.max(1, s.population))
  const cover = clamp01((s.labor[HEALER]! * 12 + s.buildings[HOSPITAL]! * 15) / Math.max(1, sick))
  let quality = (hasTech(s, 'herbal_lore') ? 0.12 : 0.03) + 0.25 * Math.max(0, s.mods[M_MEDICINE]! - 1) + (hasTech(s, 'germ_theory') ? 0.1 : 0)
  if (cover > 0 && s.stock[MEDICINE]! > 0) quality += 0.2 * (takeStock(ctx, s, 'medicine', sick * 0.5) / (sick * 0.5))
  const base = (1 - 0.12 * nursing) * (1 - 0.75 * clamp01(quality) * cover)
  const drugs = hasTech(s, 'antibiotics') ? 0.4 + 0.6 * cover : 0
  return { air: base * (1 - 0.6 * drugs), water: base * (1 - 0.85 * drugs), contact: base * (1 - 0.8 * drugs), vector: base * (1 - 0.45 * drugs), flea: base * (1 - 0.85 * drugs) }
}

// ───────── people
export function isImmune(w: World, row: number, diseaseId: number): boolean {
  const im = w.people.immune, at = row * N_IMMUNITIES
  for (let i = 0; i < N_IMMUNITIES; i++) if (im[at + i] === diseaseId) return true
  return false
}
/** Fills an empty slot or one held by an extinct disease; otherwise the oldest memory is lost. */
export function immunise(w: World, row: number, diseaseId: number): void {
  const im = w.people.immune, at = row * N_IMMUNITIES
  if (isImmune(w, row, diseaseId)) return
  for (let i = 0; i < N_IMMUNITIES; i++) {
    const d = im[at + i]!
    if (d === 0 || (w.diseases.get(d)?.extinctTick ?? 0) >= 0) { im[at + i] = diseaseId; return }
  }
  im.copyWithin(at, at + 1, at + N_IMMUNITIES)
  im[at + N_IMMUNITIES - 1] = diseaseId
}
/** Upper bound of susceptibility(). */
export const MAX_SUSCEPTIBLE = 2.6
/** 0 when immune to this disease, 0.25 after a parent or sibling strain, else 1. */
export function openness(w: World, row: number, d: Disease): number {
  const im = w.people.immune, at = row * N_IMMUNITIES
  let k = 1
  for (let i = 0; i < N_IMMUNITIES; i++) {
    const other = im[at + i]!
    if (other === 0) continue
    if (other === d.id) return 0
    if (other === d.parentId) k = 0.25
    else { const from = w.diseases.get(other)?.parentId; if (from && (from === d.id || from === d.parentId)) k = 0.25 }
  }
  return k
}
/** Chance multiplier of catching it when exposed; 0 when immune. */
export function susceptibility(w: World, row: number, d: Disease): number {
  const k = openness(w, row, d), p = w.people
  return k === 0 ? 0 : (k / infectionResistance(w, row)) * (1.2 - (0.3 * p.needs[row * N_NEEDS + FOOD]!) / 255) * (1 + 0.25 * p.stress[row]!)
}
/** Multiplier on lethality from age, hunger, strength and inheritance. */
export function vulnerability(w: World, row: number): number {
  const p = w.people, age = p.ageYears(row, w.tick), food = p.needs[row * N_NEEDS + FOOD]! / 255
  const byAge = age < 2 ? 1.9 : age < 6 ? 1.4 : age < 15 ? 0.7 : age < 45 ? 0.85 : age < 60 ? 1.3 : 2.1
  return (byAge * (1.7 - 0.85 * food) * (1.35 - 0.5 * p.health[row]!)) / infectionResistance(w, row)
}

/** Yearly check of one settlement's residents: fading immunity, inherited illness and the bodily cost of long strain. */
export function yearlyBodies(ctx: SimContext, s: Settlement, rows: number[]): void {
  const { w } = ctx, p = w.people, rng = ctx.rng(`health:bodies:${s.id}`)
  const relief = clamp01((s.labor[HEALER]! * 20) / Math.max(1, rows.length)) * 0.06
  for (const row of rows) {
    const at = row * N_IMMUNITIES
    for (let i = 0; i < N_IMMUNITIES; i++) {
      const id = p.immune[at + i]!
      if (id === 0) continue
      const d = w.diseases.get(id)
      if (!d || d.extinctTick >= 0 || (d.immunity < LIFELONG && rng.chance(4 / Math.max(4, d.immunity)))) p.immune[at + i] = 0
    }
    const stress = p.stress[row]!
    if (stress > 0.7) p.health[row] = Math.max(0.1, p.health[row]! - (stress - 0.7) * 0.4)
    if (relief > 0 && stress > 0.4) p.stress[row] = stress - relief
    // An inherited illness (two broken copies of a gene) flares up in about one year in four. The worst shorten life, less so under good care.
    if (rng.next() >= 0.25) continue
    const genome = p.genome.subarray(row * GENOME_BYTES, (row + 1) * GENOME_BYTES), loss = hereditaryRisk(genome)
    if (loss < 0.15) continue
    p.health[row] = Math.min(p.health[row]!, 1 - 0.7 * loss)
    if (rng.chance((1.2 * Math.max(0, loss - 0.35) * w.config.rates.mortality) / Math.max(1, s.mods[M_MEDICINE]!))) ctx.kill(row, 'hereditary illness', { detail: `${hereditaryConditions(genome)[0]}, inherited from both parents` })
  }
}

/** Diseases worth protecting against, most threatening first. Four at most, so immune memory is not crowded out. */
export function vaccineTargets(w: World): Disease[] {
  const threat = (d: Disease): number => d.lethality * d.contagion * (d.cases > 0 ? 2 : 1)
  return w.diseases.filter((d) => d.extinctTick < 0 && d.totalDeaths >= 5 && d.immunity >= 16).sort((a, b) => threat(b) - threat(a) || a.id - b.id).slice(0, 4)
}

/** One yearly campaign: healers protect as many healthy residents as they can reach against the worst uncovered threat. */
export function vaccinate(ctx: SimContext, s: Settlement, rows: number[], targets: Disease[]): void {
  const { w } = ctx, p = w.people
  const modern = hasTech(s, 'vaccines')
  if (!modern && !hasTech(s, 'inoculation')) return
  const law = hasLaw(w, s, 'public_health')
  const capacity = Math.floor(s.labor[HEALER]! * (modern ? 90 : 25) * (law ? 2 : 1) + (modern && law ? rows.length * 0.2 : 0))
  if (capacity < 1) return
  for (const d of targets) {
    // Inoculation with live matter only works for one-time infections that pass from person to person.
    if (!modern && (isSlow(d) || d.immunity < 40 || (d.transmission !== 'air' && d.transmission !== 'contact'))) continue
    const open = rows.filter((r) => p.infection[r] === 0 && !p.dead[r] && !isImmune(w, r, d.id))
    if (open.length < Math.max(2, rows.length * 0.12)) continue
    const rng = ctx.rng(`health:vaccinate:${s.id}`)
    let done = 0
    for (const r of rng.shuffle(open).slice(0, capacity)) {
      // Old-style inoculation gives a real, usually mild, infection now and then.
      if (!modern && rng.chance(0.01)) { p.infection[r] = d.id; p.infectedTick[r] = ctx.tick } else immunise(w, r, d.id)
      done++
    }
    const pioneer = !d.vaccinated, civ = w.civs.get(s.civId), who = civ?.name ?? s.name, verb = modern ? 'vaccinating' : 'inoculating'
    d.vaccinated = (d.vaccinated ?? 0) + done
    // One entry per people and disease; independent settlements that follow a known example only add a line to it.
    if (!civ && !pioneer) { ctx.consequence(d.eventId, `${who} began ${verb} against it.`); return }
    ctx.emit({
      type: 'medicine', importance: pioneer ? 2 : 1, title: `${who} begins ${verb} against ${called(d)}`,
      description: `Healers in ${s.name} protected ${done} of ${rows.length} residents against ${called(d)}, which had killed ${d.totalDeaths} people since year ${Math.floor(d.emergedTick / 4)}.`,
      cause: `${s.name} knows how to ${modern ? 'make vaccines' : 'inoculate'} and ${called(d)} remains a threat${law ? '; a public health law pays for it' : ''}`,
      causes: [d.eventId], cell: s.cell, settlements: [s.id], civs: [s.civId], consequences: [`${done} people became immune.`], data: { disease: d.id, protected: done },
      key: `health:vaccine:${s.civId ? `c${s.civId}` : `s${s.id}`}:${d.id}:${modern ? 1 : 0}`, keyYears: 80,
    })
    return
  }
}
