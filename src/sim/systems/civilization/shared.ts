/** Small helpers shared by the civilization files. */
import type { Civ, HistoricalEvent, Settlement, SimContext, World } from '../../types.ts'
import type { CivKind, CultureAxis, EventType, Mod } from '../../constants.ts'
import { CULTURE_AXES, MODS, N_PERSONALITY, N_SKILLS, PERSONALITY, SKILLS } from '../../constants.ts'

/** Living member settlements, in id order. */
export const members = (ctx: SimContext, civ: Civ): Settlement[] => ctx.settlements().filter((s) => s.civId === civ.id)

export function livingCiv(w: World, id: number): Civ | undefined {
  const c = id > 0 ? w.civs.get(id) : undefined
  return c && c.endedTick < 0 ? c : undefined
}

const MOD_AT = Object.fromEntries(MODS.map((m, i) => [m, i])) as Record<Mod, number>
export const mod = (s: Settlement, m: Mod): number => s.mods[MOD_AT[m]]!

const AXIS_AT = Object.fromEntries(CULTURE_AXES.map((a, i) => [a, i])) as Record<CultureAxis, number>
/** Culture axis 0..1, 0.5 when the culture is unknown. */
export const axis = (w: World, cultureId: number, a: CultureAxis): number => w.cultures.get(cultureId)?.axes[AXIS_AT[a]] ?? 0.5

/** Settlements with streets and offices rather than a cluster of homes. */
export const isTownlike = (s: Settlement): boolean => s.kind === 'town' || s.kind === 'city' || s.kind === 'metropolis'
export const headcount = (list: readonly Settlement[]): number => list.reduce((n, s) => n + s.population, 0)
/** Most populous settlement, oldest on a tie. The list must not be empty. */
export const largest = (list: readonly Settlement[]): Settlement => list.reduce((a, b) => (b.population > a.population ? b : a))

export const fmt = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
export const percent = (x: number): string => `${Math.round(x * 100)} percent`
export const plural = (n: number, one: string, many = `${one}s`): string => `${fmt(n)} ${n === 1 ? one : many}`
/** "a", "a and b", "a, b and c"; long lists end in "and N others". */
export function listing(names: readonly string[], max = 4): string {
  if (names.length <= 1) return names[0] ?? ''
  if (names.length > max) return `${names.slice(0, max - 1).join(', ')} and ${names.length - max + 1} others`
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}
export const kindName = (k: CivKind): string => (k === 'city_state' ? 'city state' : k)
/** "Tarvi chiefdom" */
export const polity = (c: Civ): string => `${c.demonym} ${kindName(c.kind)}`

/** Latest remembered event of the given types that touched one of these civs or settlements. */
export function recentCause(ctx: SimContext, types: readonly EventType[], years: number, civs: readonly number[], settlements: readonly number[] = [], usable?: (e: HistoricalEvent) => boolean): HistoricalEvent | undefined {
  const recent = ctx.w.history.recent
  const oldest = ctx.tick - years * 4
  for (let i = recent.length - 1; i >= 0; i--) {
    const e = recent[i]!
    if (e.tick < oldest) return undefined
    if (types.includes(e.type) && (e.civs.some((c) => civs.includes(c)) || e.settlements.some((s) => settlements.includes(s))) && (!usable || usable(e))) return e
  }
  return undefined
}
export const eventById = (ctx: SimContext, id: number): HistoricalEvent | undefined => ctx.w.history.recent.findLast((e) => e.id === id)

/** A weighted, worded reason. Decisions add these up; event texts quote the heaviest. */
export interface Reason { weight: number; text: string; eventId?: number; /** Where to look for the event behind it. */ source?: 'local' | 'central' }
export const heaviest = (reasons: readonly Reason[], n = 3, min = 0.04): Reason[] =>
  reasons.filter((r) => r.weight >= min).sort((a, b) => b.weight - a.weight).slice(0, n)
export const because = (reasons: readonly Reason[], n = 3): string => listing(heaviest(reasons, n).map((r) => r.text), n)
export const eventIds = (reasons: readonly Reason[]): number[] => reasons.flatMap((r) => (r.eventId ? [r.eventId] : []))

const LEADERSHIP = SKILLS.indexOf('leadership'), AMBITION = PERSONALITY.indexOf('ambition')
/** The adult others already look to, with standing 0..1. */
export function dominantPerson(ctx: SimContext, list: readonly Settlement[]): { id: number; name: string; standing: number } {
  const p = ctx.w.people
  let best = -1, standing = 0
  for (const s of list) for (const r of ctx.residents(s.id)) {
    if (p.ageYears(r, ctx.tick) < 18) continue
    const x = (0.4 * p.skills[r * N_SKILLS + LEADERSHIP]! + 0.15 * p.personality[r * N_PERSONALITY + AMBITION]!) / 255
      + 0.3 * p.status[r]! + 0.15 * Math.min(1, p.fame[r]! / 10)
    if (x > standing) { standing = x; best = r }
  }
  return best < 0 ? { id: 0, name: '', standing: 0 } : { id: p.id[best]!, name: p.fullName(best), standing }
}
