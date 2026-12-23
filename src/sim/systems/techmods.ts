/** Turns what a settlement knows, has built, has made law and has taught into settlement.mods. */
import { BUILDINGS, CULTURE_AXES, FLAG, GOODS, MODS, N_MODS, N_TECHS, TECH_INDEX } from '../constants.ts'
import type { Building, Law, Mod } from '../constants.ts'
import { bitHas } from '../core/bitset.ts'
import { clamp, clamp01 } from '../core/dmath.ts'
import type { Civ, Institution, Settlement, SimContext } from '../types.ts'
import { stationShare } from './exploration/orbit.ts'
import { TECH_DEFS } from './techdefs.ts'
import { ADULT, axisOf } from './techrules.ts'

const M = Object.fromEntries(MODS.map((m, i) => [m, i])) as Record<Mod, number>
/** 1 for mods that add up from 0 instead of multiplying from 1. */
export const ADDITIVE = Uint8Array.from(MODS, (m) => (m === 'sea_travel' || m === 'literacy' || m === 'industry' || m === 'pollution' ? 1 : 0))
interface Effect { k: number; v: number }
const compile = (e: Partial<Record<Mod, number>> | undefined): Effect[] => Object.entries(e ?? {}).map(([m, v]) => ({ k: M[m as Mod], v }))
/** Applies effects; those of a service count in proportion to how much of the population it covers. */
function apply(m: Float32Array, list: readonly Effect[], cover = 0): void {
  for (let i = 0; i < list.length; i++) {
    const { k, v } = list[i]
    if (ADDITIVE[k]) m[k] += cover ? v * cover : v
    else m[k] *= cover ? 1 + v * cover : v
  }
}
const EFFECTS: Effect[][] = TECH_DEFS.map((d) => compile(d.effects))
const ABSENT: [tech: number, effects: Effect[]][] = TECH_DEFS.flatMap((d, i) => (d.absent ? [[i, compile(d.absent)] as [number, Effect[]]] : []))

/** People one building serves, what it changes and by how much at full cover. Wells, aqueducts, hospitals and walls act directly in health and warfare. */
const SERVICES: [Building, number, Partial<Record<Mod, number>>][] = [
  ['granary', 180, { storage: 0.5 }], ['farm', 45, { farm: 0.1 }], ['pasture', 70, { herd: 0.12 }], ['workshop', 130, { craft: 0.2 }], ['forge', 280, { craft: 0.12, mine: 0.05 }],
  ['mine', 350, { mine: 0.3 }], ['mill', 350, { craft: 0.12, storage: 0.05 }], ['market', 900, { trade: 0.25 }], ['port', 1500, { trade: 0.2, fish: 0.1, sea_travel: 0.15 }],
  ['road', 260, { land_travel: 0.2, trade: 0.1, communication: 0.1 }], ['temple', 1300, { leisure: 0.05 }], ['monument', 2000, { leisure: 0.05 }], ['school', 600, { research: 0.06 }],
  ['library', 4000, { research: 0.12 }], ['laboratory', 2000, { research: 0.4 }], ['factory', 450, { craft: 0.6 }], ['power_plant', 2500, { craft: 0.2, leisure: 0.05 }],
  ['railway', 2500, { land_travel: 0.4, trade: 0.2 }], ['airfield', 6000, { land_travel: 0.3 }], ['spaceport', 100000, { research: 0.05 }],
]
const SERVICE = SERVICES.map(([b, per, e]) => ({ at: BUILDINGS.indexOf(b), per, effects: compile(e) }))
const FACTORY = BUILDINGS.indexOf('factory'), POWER = BUILDINGS.indexOf('power_plant')
const LAW_EFFECTS: Partial<Record<Law, Partial<Record<Mod, number>>>> = {
  written_law: { trade: 1.04 }, property_rights: { farm: 1.05, trade: 1.06 }, free_trade: { trade: 1.15 }, protectionism: { trade: 0.85, craft: 1.04 }, public_education: { research: 1.08 },
  public_health: { sanitation: 1.15, medicine: 1.05 }, religious_freedom: { research: 1.05 }, state_religion: { research: 0.96 }, censorship: { research: 0.82, communication: 0.9 },
  serfdom: { farm: 1.04, craft: 0.96, research: 0.95 }, slavery: { mine: 1.06, craft: 0.97, research: 0.93 }, conscription: { defense: 1.08, craft: 0.97 }, labour_rights: { leisure: 1.08, craft: 0.98 }, land_reform: { farm: 1.05 },
}
const LAWS = new Map(Object.entries(LAW_EFFECTS).map(([law, e]) => [law, compile(e)]))
/** What a strong institution adds in the settlement that hosts it; the rest of the realm gets a third. Those of state, law, army, faith and money act in politics, warfare, religion and economy. */
const INSTITUTIONS = new Map(Object.entries({
  school: { research: 0.04 }, university: { research: 0.2 }, academy: { research: 0.3 }, space_agency: { research: 0.08 }, guild: { craft: 0.08, trade: 0.1 }, hospital: { medicine: 0.15 },
} satisfies Partial<Record<Institution['kind'], Partial<Record<Mod, number>>>>).map(([kind, e]) => [kind, compile(e)]))
const LEARNING = CULTURE_AXES.indexOf('learning')
/** Research gained from the crew of a station in orbit, in full where its home is. */
const STATION = 0.12
/** What radios, instruments and computers do for a place where everybody has them, and how many that takes per person. */
const DEVICES = compile({ research: 0.15, communication: 0.25 }), ELECTRONICS = GOODS.indexOf('electronics'), DEVICES_EACH = 0.4

/** Share of adult residents who can read and write. */
export function literacyOf(ctx: SimContext, s: Settlement): number {
  const p = ctx.w.people
  let adults = 0, literate = 0
  for (const r of ctx.residents(s.id)) {
    if (p.ageYears(r, ctx.tick) < ADULT) continue
    adults++
    if (p.flags[r] & FLAG.literate) literate++
  }
  return adults ? literate / adults : 0
}

/** Recomputes settlement.mods from known techs, buildings, laws, institutions and literacy. */
export function refreshMods(ctx: SimContext, s: Settlement, civ: Civ | undefined = ctx.w.civs.get(s.civId), literacy?: number): void {
  const m = s.mods
  for (let k = 0; k < N_MODS; k++) m[k] = 1 - ADDITIVE[k]
  for (let t = 0; t < N_TECHS; t++) if (bitHas(s.known, t)) apply(m, EFFECTS[t])
  for (const [t, effects] of ABSENT) if (!bitHas(s.known, t)) apply(m, effects)

  const people = Math.max(30, s.population)
  for (const x of SERVICE) {
    const n = s.buildings[x.at]
    if (n > 0) apply(m, x.effects, Math.min(1, (n * x.per) / people))
  }
  if (s.stock[ELECTRONICS] > 0 && bitHas(s.known, TECH_INDEX.electronics)) apply(m, DEVICES, Math.min(1, s.stock[ELECTRONICS] / (DEVICES_EACH * people)))
  if (civ) {
    for (const l of civ.laws) { const e = LAWS.get(l.law); if (e) apply(m, e) }
    for (const i of civ.institutions) {
      const gain = INSTITUTIONS.get(i.kind)
      if (gain && i.strength > 0) apply(m, gain, clamp01(i.strength) * (i.settlementId === s.id ? 1 : 0.33))
    }
  }
  m[M.research] *= 1 + STATION * stationShare(ctx.w, s)
  const read = bitHas(s.known, TECH_INDEX.writing) || literacy ? literacy ?? literacyOf(ctx, s) : 0
  m[M.literacy] = clamp01(read)
  m[M.research] *= (1 + 0.5 * m[M.literacy]) * (0.55 + 0.9 * axisOf(ctx.w, s, LEARNING))
  m[M.sea_travel] = clamp(m[M.sea_travel], 0, 3)
  // Knowing how to industrialise is a third of it; factories and power do the rest.
  const plant = clamp01((s.buildings[FACTORY] * 450) / people) * 0.5 + clamp01((s.buildings[POWER] * 2500) / people) * 0.17
  const industry = clamp01(m[M.industry])
  m[M.industry] = industry * (0.33 + plant)
  m[M.pollution] = Math.max(0, m[M.pollution]) * (0.3 + 0.7 * clamp01(plant / 0.67))
}
