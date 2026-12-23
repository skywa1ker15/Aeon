/** Read-only summaries of the world for the civilization and settlement panels. Nothing here writes to state. */
import { BIOMES, FLAG, N_GOODS, N_TECHS, OCCUPATIONS, TECHS, TECH_WORDS } from '../../sim/constants.ts'
import type { Civ, Relation, Settlement, TradeRoute, Treaty, War, World } from '../../sim/types.ts'
import { bitEach, bitHas } from '../../sim/core/bitset.ts'
import { cellAreaKm2, isCoastal, hasFreshWater } from '../../sim/core/geo.ts'
import { TECH_DEFS } from '../../sim/systems/technology.ts'
import { humanize } from '../ui/kit.tsx'

/** [id, count], largest first. */
export type Mix = [id: number, count: number][]
const tally = (counts: Map<number, number>): Mix => [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])

export const BAND_YEARS = 5
/** The last band is open-ended: 80 and over. */
export const BANDS = 17

export interface PeopleSummary {
  /** Rows of living people in scope. */
  rows: number[]
  female: number[]
  male: number[]
  children: number
  literate: number
  occupations: Mix
  cultures: Mix
  languages: Mix
  religions: Mix
  ideologies: Mix
  /** Disease id -> people infected now. */
  ill: Mix
  /** Practitioners per technology. */
  knowers: Uint16Array
}
/** One pass over the living. `inScope` receives a settlement id. */
export function summarizePeople(w: World, inScope: (settlementId: number) => boolean): PeopleSummary {
  const p = w.people
  const rows: number[] = []
  const female = new Array<number>(BANDS).fill(0), male = new Array<number>(BANDS).fill(0)
  const knowers = new Uint16Array(N_TECHS)
  const maps = Array.from({ length: 6 }, () => new Map<number, number>())
  const [occupations, cultures, languages, religions, ideologies, ill] = maps as [Map<number, number>, Map<number, number>, Map<number, number>, Map<number, number>, Map<number, number>, Map<number, number>]
  const inc = (m: Map<number, number>, k: number): void => { m.set(k, (m.get(k) ?? 0) + 1) }
  let children = 0, literate = 0
  for (let r = 0; r < p.count; r++) {
    if (p.dead[r] || !inScope(p.settlement[r]!)) continue
    rows.push(r)
    const age = p.ageYears(r, w.tick)
    ;(p.sex[r] === 0 ? female : male)[Math.min(BANDS - 1, Math.max(0, Math.floor(age / BAND_YEARS)))]!++
    if (age < 14) children++
    if (p.flags[r]! & FLAG.literate) literate++
    inc(occupations, p.occupation[r]!)
    inc(cultures, p.culture[r]!)
    inc(languages, p.language[r]!)
    inc(religions, p.religion[r]!)
    inc(ideologies, p.ideology[r]!)
    if (p.infection[r]) inc(ill, p.infection[r]!)
    bitEach(p.knowledge, (t) => { knowers[t]!++ }, r * TECH_WORDS, TECH_WORDS)
  }
  return { rows, female, male, children, literate, occupations: tally(occupations), cultures: tally(cultures), languages: tally(languages), religions: tally(religions), ideologies: tally(ideologies), ill: tally(ill), knowers }
}
/** Residents with any fame, best known first. */
export const notable = (w: World, rows: number[], limit: number): number[] =>
  rows.filter((r) => w.people.fame[r]! > 0.2).sort((a, b) => w.people.fame[b]! - w.people.fame[a]!).slice(0, limit)

export function roleOf(w: World, row: number): string {
  const f = w.people.flags[row]!
  if (f & FLAG.leader) return 'leader'
  if (f & FLAG.commander) return 'commander'
  if (f & FLAG.captive) return 'captive'
  const o = OCCUPATIONS[w.people.occupation[row]!] ?? 'none'
  return o === 'none' ? 'no fixed work' : o
}

/** Heading for a group of people with this occupation code. */
export const occupationName = (o: number): string => (OCCUPATIONS[o] === 'none' || !OCCUPATIONS[o] ? 'No fixed work' : OCCUPATIONS[o] === 'child' ? 'Children' : `${humanize(OCCUPATIONS[o]!)}s`)

export interface GoodRow { good: number; made: number; used: number; stock: number; price: number }
/** Totals over settlements. The price is the average weighted by what is stored and used. */
export function goodsOf(settlements: readonly Settlement[]): GoodRow[] {
  const out: GoodRow[] = []
  for (let g = 0; g < N_GOODS; g++) {
    let made = 0, used = 0, stock = 0, paid = 0, weight = 0, plain = 0
    for (const s of settlements) {
      made += s.produced[g]!; used += s.consumed[g]!; stock += s.stock[g]!
      const k = s.stock[g]! + s.consumed[g]!
      paid += s.price[g]! * k; weight += k; plain += s.price[g]!
    }
    if (made + used + stock > 0.005) out.push({ good: g, made, used, stock, price: weight > 0 ? paid / weight : plain / settlements.length })
  }
  return out
}
/** Open trade routes that touch the scope, largest first. */
export const routesOf = (w: World, inScope: (settlementId: number) => boolean): TradeRoute[] =>
  w.tradeRoutes.filter((r) => r.closedTick < 0 && (inScope(r.from) || inScope(r.to))).sort((a, b) => b.volume - a.volume)

export const isLiving = (x: { endedTick: number }): boolean => x.endedTick < 0
export const membersOf = (w: World, civId: number): Settlement[] =>
  w.settlements.filter((s) => s.civId === civId && isLiving(s)).sort((a, b) => b.population - a.population)

export function landOf(w: World, civId: number): { km2: number; share: number } {
  const { owner, water } = w.planet
  let cells = 0, land = 0
  for (let c = 0; c < owner.length; c++) {
    if (water[c] !== 0) continue
    land++
    if (owner[c] === civId) cells++
  }
  return { km2: cells * cellAreaKm2(w.planet), share: land ? cells / land : 0 }
}

// ───────── knowledge
export const techName = (t: number): string => TECH_DEFS[t]?.name ?? humanize(TECHS[t] ?? 'unknown technology')
/** Technologies grouped by domain, in the order the domains first appear. Empty while no definitions exist. */
export const techDomains = (): { domain: string; techs: number[] }[] => {
  const by = new Map<string, number[]>()
  TECH_DEFS.forEach((d, i) => { by.set(d.domain, [...(by.get(d.domain) ?? []), i]) })
  return [...by].map(([domain, techs]) => ({ domain, techs }))
}
export const knownList = (bits: Uint32Array): number[] => { const out: number[] = []; bitEach(bits, (t) => { if (t < N_TECHS) out.push(t) }); return out }
/** Unknown here although other living civilizations practise them, most widespread first. */
export function lacksOf(w: World, civ: Civ): { tech: number; holders: number; others: number }[] {
  const others = w.civs.filter((c) => c.id !== civ.id && isLiving(c))
  const out: { tech: number; holders: number; others: number }[] = []
  for (let t = 0; t < N_TECHS; t++) {
    if (bitHas(civ.known, t)) continue
    const holders = others.reduce((n, c) => n + (bitHas(c.known, t) ? 1 : 0), 0)
    if (holders) out.push({ tech: t, holders, others: others.length })
  }
  return out.sort((a, b) => b.holders - a.holders || (TECH_DEFS[a.tech]?.difficulty ?? 0) - (TECH_DEFS[b.tech]?.difficulty ?? 0))
}
/** Every prerequisite is practised, so these could be discovered next. Easiest first. */
export function withinReach(known: Uint32Array): number[] {
  const index = new Map(TECHS.map((t, i) => [t as string, i]))
  return TECH_DEFS.map((d, i) => ({ d, i }))
    .filter(({ d, i }) => !bitHas(known, i) && d.requires.every((group) => group.some((t) => bitHas(known, index.get(t)!))))
    .sort((a, b) => a.d.difficulty - b.d.difficulty).map(({ i }) => i)
}

// ───────── relations
export const treatyActive = (t: Treaty, tick: number): boolean => t.endedTick < 0 && (t.expiresTick <= 0 || t.expiresTick > tick)
export const otherIn = (r: Relation, civId: number): number => (r.a === civId ? r.b : r.a)
/** War first, then rivalry and treaties, then the strength of feeling and trade. */
export function relationsOf(w: World, civId: number, treaties: Treaty[]): Relation[] {
  const weight = (r: Relation): number => {
    const other = otherIn(r, civId)
    return (r.atWar ? 1000 : 0) + (r.rivalry ? 80 : 0) + treaties.filter((t) => t.members.includes(other)).length * 40 + Math.abs(r.opinion) + r.tension + r.trade * 0.5
  }
  return w.relations.filter((r) => (r.a === civId || r.b === civId) && !!w.civs.get(otherIn(r, civId)) && isLiving(w.civs.get(otherIn(r, civId))!))
    .map((r) => [weight(r), r] as const).sort((a, b) => b[0] - a[0]).map(([, r]) => r)
}
export const warsOf = (w: World, civId: number): War[] =>
  w.wars.filter((x) => x.attackers.includes(civId) || x.defenders.includes(civId)).sort((a, b) => b.startTick - a.startTick)

// ───────── places
const compass = (deg: number, pos: string, neg: string): string => `${Math.abs(Math.round(deg))}° ${deg >= 0 ? pos : neg}`
export function placeOf(w: World, cell: number): { ground: string; coordinates: string } {
  const p = w.planet, g = p.grid
  const height = Math.round(p.elevation[cell]! - p.seaLevel)
  const near = [isCoastal(p, cell) && 'on the coast', p.river[cell]! > 0.5 ? 'beside a river' : hasFreshWater(p, cell) && 'near fresh water'].filter(Boolean).join(', ')
  return {
    ground: `${humanize(BIOMES[p.biome[cell]!] ?? 'unknown ground')}, ${height} m above the sea${near ? `, ${near}` : ''}`,
    coordinates: `${compass((g.lat[cell]! * 180) / Math.PI, 'north', 'south')}, ${compass((g.lon[cell]! * 180) / Math.PI, 'east', 'west')}`,
  }
}
