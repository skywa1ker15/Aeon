/** Shared vocabulary of the warfare system: indices, sides, lookups and wording. */
import {
  ACTIONS, BUILDINGS, CULTURE_AXES, FLAG, GOALS, GOODS, MODS, N_PERSONALITY, N_SKILLS, N_TRAITS, OCCUPATIONS, PERSONALITY, SKILLS, TRAITS,
} from '../../constants.ts'
import type { Building, CultureAxis, DeathCause, Good, Law, Mod, PersonalityTrait } from '../../constants.ts'
import { cellSizeKm, distanceKm, ruggedness } from '../../core/geo.ts'
import type { Army, Civ, Settlement, SimContext, War, World } from '../../types.ts'
import { depositsNear } from '../economy.ts'
import { rulerOf } from '../politics/regent.ts'

export const GOOD = Object.fromEntries(GOODS.map((g, i) => [g, i])) as Record<Good, number>
export const MOD = Object.fromEntries(MODS.map((m, i) => [m, i])) as Record<Mod, number>
export const BUILDING = Object.fromEntries(BUILDINGS.map((b, i) => [b, i])) as Record<Building, number>
const PERSON = Object.fromEntries(PERSONALITY.map((x, i) => [x, i])) as Record<PersonalityTrait, number>
const AXIS = Object.fromEntries(CULTURE_AXES.map((x, i) => [x, i])) as Record<CultureAxis, number>
export const FIGHTING = SKILLS.indexOf('fighting'), LEADERSHIP = SKILLS.indexOf('leadership')
const STRENGTH = TRAITS.indexOf('strength')

/** Index into two-sided records: 0 attackers, 1 defenders. */
export type Side = 0 | 1

/** One tick of warfare: the living settlements plus what has already happened this season. */
export interface Theatre {
  ctx: SimContext
  w: World
  places: Settlement[]
  /** Ids of armies that already fought this season. */
  fought: Set<number>
  /** Deaths through war this season per civ, for weariness. */
  fallen: Map<number, number>
}
export const openTheatre = (ctx: SimContext): Theatre => ({ ctx, w: ctx.w, places: ctx.settlements(), fought: new Set(), fallen: new Map() })

export const living = (s: Settlement): boolean => s.endedTick < 0
export const placesOf = (t: Theatre, civId: number): Settlement[] => t.places.filter((s) => s.civId === civId && living(s))
/** Settlements a civ can still draw people and goods from. */
export const freePlaces = (t: Theatre, civId: number): Settlement[] =>
  t.places.filter((s) => s.civId === civId && living(s) && s.occupierId === 0 && s.besiegedBy === 0 && s.population > 0)
export const biggest = (list: Settlement[]): Settlement => list.reduce((a, b) => (b.population > a.population ? b : a))
export const seatOf = (civ: Civ, places: Settlement[]): Settlement | undefined => places.find((s) => s.id === civ.capitalId) ?? (places.length ? biggest(places) : undefined)
/** The settlement standing on a cell now. */
export function placeAt(w: World, cell: number): Settlement | undefined {
  const s = w.settlements.get(w.planet.settlementAt[cell]!)
  return s && living(s) && s.cell === cell ? s : undefined
}
export const peopleIn = (places: Settlement[]): number => places.reduce((n, s) => n + s.population, 0)

export const isActive = (war: War): boolean => war.endTick < 0
export const sideOf = (war: War, civId: number): Side | -1 => (war.attackers.includes(civId) ? 0 : war.defenders.includes(civId) ? 1 : -1)
export const sideIds = (war: War, side: Side): number[] => (side === 0 ? war.attackers : war.defenders)
export const foe = (side: Side): Side => (side === 0 ? 1 : 0)
export const aliveCiv = (w: World, id: number): Civ | undefined => { const c = w.civs.get(id); return c && c.endedTick < 0 ? c : undefined }
export const activeWars = (w: World): War[] => w.wars.filter(isActive)
/** True when the two civs stand on opposite sides of any active war. */
export const atWar = (w: World, a: number, b: number): War | undefined =>
  w.wars.find((x) => isActive(x) && ((x.attackers.includes(a) && x.defenders.includes(b)) || (x.attackers.includes(b) && x.defenders.includes(a))))
export const armiesOf = (w: World, war: War): Army[] => w.armies.filter((a) => a.warId === war.id)
/** Wars fought inside one people, where allies hesitate and victors do not deport their own. */
export const isInternal = (war: War): boolean => war.kind === 'civil' || war.kind === 'rebellion' || war.kind === 'revolution' || war.kind === 'separatist'

/** Kinds of war whose relations, treaties and memories diplomacy.followWars keeps. */
export const followedByDiplomacy = (war: War): boolean => war.kind === 'interstate' || war.kind === 'civil' || war.kind === 'separatist'

export const axis = (w: World, cultureId: number, a: CultureAxis): number => w.cultures.get(cultureId)?.axes[AXIS[a]] ?? 0.5
export const hasLaw = (civ: Civ, law: Law): boolean => civ.laws.some((l) => l.law === law)
export const trait01 = (w: World, row: number, k: PersonalityTrait): number => w.people.personality[row * N_PERSONALITY + PERSON[k]]! / 255
/** Temperament of whoever rules, the regent for a child; 0.5 when the seat is empty. */
export function leaderTrait(w: World, civ: Civ, k: PersonalityTrait): number {
  const r = w.people.row(rulerOf(w, civ))
  return r >= 0 && !w.people.dead[r] ? trait01(w, r, k) : 0.5
}
/** How well a standing army is kept up, 0 none .. 1: the strength of the institution that drills and pays it between wars. */
export const standingArmy = (civ: Civ): number => civ.institutions.find((i) => i.kind === 'army')?.strength ?? 0
/** True when the people of a place can reach a known deposit of an ore the war is fought for. */
export const hasPrize = (w: World, war: War, s: Settlement): boolean =>
  !!war.prize && depositsNear(w.planet, s.cell).some((d) => d.discovered && d.remaining > 0 && war.prize!.some((x) => x === d.kind))
export const wallsOf = (s: Settlement): number => s.buildings[BUILDING.wall]!
/** Defensive value of works around a place: 0 open .. 1 strong fortress. */
export const fortification = (s: Settlement): number => Math.min(1, Math.min(wallsOf(s), 3) * 0.22 + Math.max(0, s.mods[MOD.defense]! - 1) * 0.2 * (wallsOf(s) > 0 ? 1 : 0.3))

/** Fighting worth of one person, about 1 for a healthy adult of average skill. */
export function fighterWorth(w: World, row: number): number {
  const p = w.people
  return (0.6 + 0.9 * (p.skills[row * N_SKILLS + FIGHTING]! / 255) + 0.3 * (p.traits[row * N_TRAITS + STRENGTH]! / 255 - 0.5)) * (0.4 + 0.6 * p.health[row]!)
}
/** Healthy adults who are not already in an army, held captive or expecting a child. */
export function canFight(w: World, row: number, oldest = 50): boolean {
  const p = w.people
  if (p.army[row] || p.health[row]! < 0.45 || p.dueTick[row]! >= 0 || p.flags[row]! & FLAG.captive) return false
  const age = p.ageYears(row, w.tick)
  return age >= 16 && age <= oldest
}

const SOLDIER = OCCUPATIONS.indexOf('soldier'), TRAIN = ACTIONS.indexOf('train'), FIGHT = ACTIONS.indexOf('fight'), FLEE = ACTIONS.indexOf('flee'), PROTECT_KIN = GOALS.indexOf('protect_kin')
/** Up to `n` of `rows` who stand up when their home is attacked, first the able, the trained and the bold, and those set on protecting their kin. Who has chosen to flee is not there. */
export function defenders(w: World, rows: readonly number[], n: number): number[] {
  const p = w.people
  const will = (r: number): number => fighterWorth(w, r) + (p.occupation[r] === SOLDIER ? 0.4 : 0) + (p.action[r] === TRAIN || p.action[r] === FIGHT ? 0.25 : 0) + (p.goal[r] === PROTECT_KIN ? 0.3 : 0)
    + 0.35 * (trait01(w, r, 'aggression') + trait01(w, r, 'risk_tolerance') - 1) - 0.02 * Math.max(0, p.ageYears(r, w.tick) - 40)
  return rows.filter((r) => p.action[r] !== FLEE && canFight(w, r, 58)).map((r) => ({ r, k: will(r) })).sort((a, b) => b.k - a.k || a.r - b.r).slice(0, Math.max(0, n)).map((x) => x.r)
}

export const km = (w: World, a: number, b: number): number => distanceKm(w.planet, a, b)
export const adjacentKm = (w: World): number => cellSizeKm(w.planet) * 1.35
export const seasonTemp = (w: World, cell: number): number => w.planet.temp[cell]! / 100

/** Where a fight took place, from the cell itself. */
export function groundOf(w: World, cell: number): string {
  const p = w.planet
  const biome = p.biome[cell]!
  if (ruggedness(p, cell) > 0.4 || biome === 14) return 'in the hills'
  if (p.river[cell]! > 20) return 'beside the river'
  if (biome === 13) return 'among the marshes'
  if (biome === 5 || biome === 6 || biome === 7 || biome === 11) return p.forest[cell]! > 0.3 ? 'in the forest' : 'on cleared land'
  if (biome === 12) return 'in the desert'
  if (biome === 3 || biome === 4) return 'on frozen ground'
  return 'on open ground'
}
export const nearestPlace = (t: Theatre, cell: number): Settlement | undefined => {
  let best: Settlement | undefined, bd = Infinity
  for (const s of t.places) {
    if (!living(s)) continue
    const d = km(t.w, s.cell, cell)
    if (d < bd) { bd = d; best = s }
  }
  return best
}

const ORDINALS = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Ninth', 'Tenth', 'Eleventh', 'Twelfth']
/** Name for the nth use of a base name; the first keeps the plain name. */
export const numbered = (base: string, n: number): string => (n <= 1 ? base : `${ORDINALS[n - 1] ?? `${n}th`} ${base}`)
export const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`
export const listNames = (xs: string[]): string => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)
export const the = (civ: Civ): string => `the ${civ.demonym}`
export const The = (civ: Civ): string => `The ${civ.demonym}`
export const nameOf = (w: World, row: number): string => w.people.fullName(row)
export const lastBattleEvent = (war: War): number => war.battles[war.battles.length - 1]?.eventId ?? 0

export type Toll = 'attackers' | 'defenders' | 'civilians' | 'campaign'
/**
 * Kills one person through war. The death goes to the ledger and to exactly one account of the war:
 * battle dead and civilians in `casualties`, deaths from hunger, cold and disease on the march in `campaignDeaths`.
 */
export function slay(t: Theatre, war: War | null, row: number, cause: DeathCause, toll: Toll, civId: number, detail: string, causes: number[]): void {
  if (t.w.people.dead[row]) return
  t.ctx.kill(row, cause, { causes, detail })
  t.fallen.set(civId, (t.fallen.get(civId) ?? 0) + 1)
  if (!war) return
  if (toll !== 'campaign') { war.casualties[toll]++; return }
  const side = sideOf(war, civId)
  war.campaignDeaths ??= [0, 0]
  if (side >= 0) war.campaignDeaths[side as Side]++
}

/** Whole number whose expectation is `x`. */
export const roundRandom = (rng: { next(): number }, x: number): number => Math.floor(x) + (rng.next() < x - Math.floor(x) ? 1 : 0)

/** Tells next season's behaviour, settlements and health that war is the reason life is hard in a place. */
export function markDanger(t: Theatre, s: Settlement, danger: number, oppression: number, eventId: number): void {
  t.ctx.schedule(t.ctx.tick + 1, 'warfare:danger', { settlementId: s.id, danger, oppression, eventId }, 10)
}
