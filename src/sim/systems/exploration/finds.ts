/** What people come across: other peoples, buried resources and places that need a name. */
import { TECH_INDEX } from '../../constants.ts'
import type { DepositKind, Tech } from '../../constants.ts'
import { bitHas } from '../../core/bitset.ts'
import { distanceKm } from '../../core/geo.ts'
import type { Rng } from '../../core/rng.ts'
import type { Deposit, EmitInput, GeoFeature, Settlement, SimContext, World } from '../../types.ts'
import { contact, relationOf } from '../diplomacy.ts'
import { placeName } from '../language.ts'
import { knowsDeposit, mapOf, noteDeposit, rememberPeople } from './maps.ts'
import { direction } from './travel.ts'

/** 12345 -> "12,345" without locale functions. */
export const num = (x: number): string => String(Math.round(x)).replace(/\B(?=(\d{3})+$)/g, ',')
/** Distances in words are rounded to 10 km: nobody paced them out. */
export const km = (x: number): string => `${num(Math.max(10, Math.round(x / 10) * 10))} km`
export const list = (xs: readonly string[]): string => (xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)!}`)
export const capital = (text: string): string => text[0]!.toUpperCase() + text.slice(1)
export const whereFrom = (w: World, home: number, cell: number): string => `${km(distanceKm(w.planet, home, cell))} ${direction(w.planet, home, cell)}`
export const relativeTo = (w: World, s: Settlement, cell: number): string => (cell === s.cell ? `at ${s.name} itself` : `${whereFrom(w, s.cell, cell)} of ${s.name}`)

/** Emits and returns the id, or 0 when the event was held back as a repeat of an earlier one. */
export function emitNew(ctx: SimContext, e: EmitInput): number {
  const next = ctx.w.history.nextEventId
  const id = ctx.emit(e)
  return id >= next ? id : 0
}

// ───────── peoples
const kin = (w: World, a: number, b: number): boolean => {
  const x = w.cultures.get(a)?.parentId ?? 0, y = w.cultures.get(b)?.parentId ?? 0
  return a === b || x === b || y === a || (x !== 0 && x === y)
}

/** True when the two places belong to different peoples who have not met yet. */
export function strangers(w: World, a: Settlement, b: Settlement): boolean {
  if (a.id === b.id || (a.civId !== 0 && a.civId === b.civId)) return false
  if (a.civId && b.civId) return !relationOf(w, a.civId, b.civId)
  const met = (s: Settlement, culture: number): boolean => w.maps.get(mapOf(w, s))?.met?.includes(culture) ?? false
  return !kin(w, a.cultureId, b.cultureId) && !met(a, b.cultureId) && !met(b, a.cultureId)
}

/**
 * The people of `a` meet those living at `b`. Two civs meet through diplomacy; otherwise both peoples remember each
 * other, and a meeting of strangers is recorded. Returns the event id, or 0 when they were no strangers.
 */
export function meet(ctx: SimContext, a: Settlement, b: Settlement, how: string, causes: number[] = [], people: number[] = []): number {
  const { w } = ctx
  const first = strangers(w, a, b)
  const ma = w.maps.get(mapOf(w, a)), mb = w.maps.get(mapOf(w, b))
  if (!ma || !mb || ma === mb) return 0
  rememberPeople(ma, b.cultureId)
  rememberPeople(mb, a.cultureId)
  if (!first) return 0
  if (a.civId && b.civId) {
    const id = w.history.nextEventId
    contact(ctx, a.civId, b.civId, how, causes)
    return w.history.nextEventId > id ? id : 0
  }
  const ca = w.cultures.get(a.cultureId)?.name ?? a.name, cb = w.cultures.get(b.cultureId)?.name ?? b.name
  return emitNew(ctx, {
    type: 'contact', importance: 2, title: `The ${ca} and the ${cb} met for the first time`,
    description: `${capital(how)}. ${b.name}, where ${b.population} people live, lies ${relativeTo(w, a, b.cell)}, home to ${a.population}.`,
    cause: how, causes, cell: b.cell, people, settlements: [a.id, b.id], civs: [a.civId, b.civId],
    consequences: [`The ${ca} and the ${cb} can now trade, marry, learn from and fight each other`],
    data: { km: Math.round(distanceKm(w.planet, a.cell, b.cell)) }, key: `contact:${Math.min(a.cultureId, b.cultureId)}:${Math.max(a.cultureId, b.cultureId)}`, keyYears: 50,
  })
}

// ───────── resources (deposits near home are found by the people who dig there: economy/mining)
/** Any one of these lets people tell a resource from ordinary ground. Others are plain to see. */
const TELLTALE: Partial<Record<DepositKind, Tech[]>> = {
  tin: ['copper_working', 'mining'], iron: ['copper_working', 'mining', 'iron_smelting'], coal: ['mining', 'copper_working', 'coal_mining'],
  oil: ['chemistry', 'coal_mining', 'steam_engine', 'combustion_engine'], uranium: ['chemistry', 'electromagnetism', 'atomic_physics'], rare_earth: ['chemistry', 'electricity', 'electronics'],
}
export const recognises = (s: Settlement, kind: DepositKind): boolean => TELLTALE[kind]?.some((t) => bitHas(s.known, TECH_INDEX[t])) ?? true

/** Puts the buried resources these people notice on their map and returns the ones that are news to them. `keen` is the chance per deposit. */
export function prospect(w: World, buried: readonly Deposit[], s: Settlement, rng: Rng, keen: number): Deposit[] {
  const mapId = mapOf(w, s)
  return buried.filter((d) => !knowsDeposit(w, mapId, d.id) && recognises(s, d.kind) && rng.chance(keen) && noteDeposit(w, mapId, d))
}
export const RESOURCE_NAMES: Record<DepositKind, string> = {
  stone: 'good building stone', clay: 'potting clay', flint: 'flint', copper: 'copper ore', tin: 'tin ore', iron: 'iron ore', gold: 'gold', salt: 'salt', coal: 'coal', oil: 'oil seeps', uranium: 'uranium ore', rare_earth: 'rare earth ores',
}

// ───────── names
type FeatureKind = GeoFeature['kind']
const PHRASE: Record<FeatureKind, (name: string) => string> = {
  continent: (n) => `the continent of ${n}`, island: (n) => `the island of ${n}`, ocean: (n) => `the ${n} Ocean`, sea: (n) => `the ${n} Sea`, lake: (n) => `Lake ${n}`, river: (n) => `the river ${n}`,
  mountains: (n) => `the ${n} mountains`, desert: (n) => `the ${n} desert`, forest: (n) => `the ${n} forest`, peak: (n) => `Mount ${n}`, volcano: (n) => `the volcano ${n}`,
}
export const phrase = (f: { kind: FeatureKind; name: string }): string => PHRASE[f.kind](f.name)
export interface NamedPlace { kind: FeatureKind; name: string; cell: number }

/** The first people whose map shows a nameless place give it a name in their own language. `within` limits it to those cells. */
export function nameFeatures(ctx: SimContext, mapId: number, s: Settlement, within?: ReadonlySet<number>): NamedPlace[] {
  const { w } = ctx
  const p = w.planet, map = w.maps.get(mapId)
  const out: NamedPlace[] = []
  if (!map) return out
  const mapped = (cell: number): boolean => bitHas(map.cells, cell) && (!within || within.has(cell))
  let rng: Rng | null = null
  const coin = (kind: FeatureKind): string => {
    rng ??= ctx.rng(`names:${mapId}`)
    let name = placeName(w, s.languageId, rng, kind)
    for (let i = 0; i < 4 && p.features.some((f) => f.name === name); i++) name = placeName(w, s.languageId, rng, kind)
    return name
  }
  for (const f of p.features) {
    if (f.name || !mapped(f.cell)) continue
    f.name = (f.kind === 'volcano' && p.volcanoes.find((v) => v.cell === f.cell)?.name) || coin(f.kind)
    f.namedByCulture = s.cultureId
    out.push({ kind: f.kind, name: f.name, cell: f.cell })
  }
  for (const v of p.volcanoes) {
    if (v.name || !mapped(v.cell)) continue
    const same = p.features.find((f) => f.name && f.cell === v.cell && (f.kind === 'volcano' || f.kind === 'peak'))
    v.name = same?.name ?? coin('volcano')
    if (!same) out.push({ kind: 'volcano', name: v.name, cell: v.cell })
  }
  return out
}

/** Nearest place that already has a name, as a phrase, or '' when there is none within `maxKm`. */
export function landmark(w: World, cell: number, maxKm: number, kinds?: readonly FeatureKind[]): string {
  let best: GeoFeature | null = null, bestKm = maxKm
  for (const f of w.planet.features) {
    if (!f.name || (kinds && !kinds.includes(f.kind))) continue
    const d = distanceKm(w.planet, cell, f.cell)
    if (d < bestKm) { bestKm = d; best = f }
  }
  return best ? phrase(best) : ''
}
