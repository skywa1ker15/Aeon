/** What draws two settlements together: speech, customs, family, trade, nearness and shared danger. */
import type { Settlement, SimContext, World } from '../../types.ts'
import { cellSizeKm, distanceKm } from '../../core/geo.ts'
import { clamp01 } from '../../core/dmath.ts'
import { cultureDistance } from '../culture.ts'
import { knows } from '../exploration.ts'
import { speechBarrier } from '../language.ts'
import { eventById, mod, percent, recentCause } from './shared.ts'
import type { Reason } from './shared.ts'

/** Open trade routes by settlement pair. */
export type TradeIndex = ReadonlyMap<number, number>
const pairKey = (a: number, b: number): number => Math.min(a, b) * 1_048_576 + Math.max(a, b)
export function tradeIndex(w: World): TradeIndex {
  const m = new Map<number, number>()
  for (const r of w.tradeRoutes) if (r.closedTick < 0) m.set(pairKey(r.from, r.to), (m.get(pairKey(r.from, r.to)) ?? 0) + r.volume)
  return m
}

/** Traders keep up contact over longer distances. */
const TRADE_STRETCH = 1.6
/** Furthest distance over which two settlements meet often enough to act together. */
export function contactKm(w: World, a: Settlement, b: Settlement): number {
  const travel = 0.7 + 0.3 * Math.max(mod(a, 'land_travel'), mod(b, 'land_travel'))
  return Math.max(110 * travel + (a.mobile || b.mobile ? 45 : 0), cellSizeKm(w.planet) * 2.6)
}

/** Settlements of a list that could possibly be in contact with `s`: a cheap straight-line test that never drops a real contact. */
export function closeTo(w: World, s: Settlement, list: readonly Settlement[], km: number): Settlement[] {
  const { pos } = w.planet.grid
  const at = s.cell * 3, x = pos[at]!, y = pos[at + 1]!, z = pos[at + 2]!
  const limit = (km / w.planet.radiusKm) * (km / w.planet.radiusKm)
  return list.filter((o) => {
    const c = o.cell * 3, dx = pos[c]! - x, dy = pos[c + 1]! - y, dz = pos[c + 2]! - z
    return o !== s && dx * dx + dy * dy + dz * dz <= limit
  })
}
/** Upper bound of contactKm, trade included, among all living settlements. */
export function longestContactKm(ctx: SimContext): number {
  let travel = 1
  for (const s of ctx.settlements()) travel = Math.max(travel, mod(s, 'land_travel'))
  return Math.max(TRADE_STRETCH * (110 * (0.7 + 0.3 * travel) + 45), cellSizeKm(ctx.w.planet) * 2.6 * TRADE_STRETCH)
}

/** Share of a's residents with a parent, spouse or birthplace in b, from at most 40 of them. */
export function kinShare(ctx: SimContext, a: Settlement, b: Settlement): number {
  const p = ctx.w.people
  const rows = ctx.residents(a.id)
  const step = Math.max(1, Math.floor(rows.length / 40))
  const livesInB = (id: number): boolean => { const r = p.row(id); return r >= 0 && p.settlement[r] === b.id }
  let kin = 0, seen = 0
  for (let i = 0; i < rows.length; i += step) {
    const r = rows[i]!
    seen++
    if (p.birthSettlement[r] === b.id || livesInB(p.spouse[r]!) || livesInB(p.mother[r]!) || livesInB(p.father[r]!)) kin++
  }
  return seen ? kin / seen : 0
}

/** The danger a settlement faces now or remembers from the last ten years. */
export function threatTo(ctx: SimContext, s: Settlement): Reason | undefined {
  const e = eventById(ctx, ctx.signals.hardship.get(s.id) ?? 0) ?? recentCause(ctx, ['raid', 'battle', 'siege', 'war_declared', 'famine'], 10, [], [s.id])
  return e && { weight: 0.2, text: `a common danger (${e.title})`, eventId: e.id }
}

export interface Ties { score: number; km: number; reasons: Reason[] }
/** Null when the two have no regular contact. */
export function tiesBetween(ctx: SimContext, a: Settlement, b: Settlement, trade: TradeIndex): Ties | null {
  const { w } = ctx
  const km = distanceKm(w.planet, a.cell, b.cell), range = contactKm(w, a, b)
  const trades = trade.has(pairKey(a.id, b.id))
  if (km > range * (trades ? TRADE_STRETCH : 1)) return null
  if (!trades && km > cellSizeKm(w.planet) * 2.6 && !knows(w, a.mapId, b.cell) && !knows(w, b.mapId, a.cell)) return null
  const speech = 1 - clamp01(speechBarrier(w, a, b))
  const custom = 1 - clamp01(cultureDistance(w, a.cultureId, b.cultureId))
  const daughter = a.parentId === b.id || b.parentId === a.id || (a.parentId > 0 && a.parentId === b.parentId)
  const kin = Math.max(kinShare(ctx, a, b), daughter ? 0.2 : 0)
  const language = w.languages.get(a.languageId)?.name, culture = w.cultures.get(a.cultureId)?.name
  const reasons: Reason[] = [
    { weight: 0.28 * speech, text: a.languageId === b.languageId && language ? `a shared ${language} language` : speech > 0.5 ? 'speech they could follow' : 'a few words in common' },
    { weight: 0.28 * custom, text: custom > 0.95 && culture ? `shared ${culture} customs` : custom > 0.6 ? 'similar customs' : 'a few common customs' },
    { weight: 0.2 * Math.min(1, kin * 3), text: daughter ? 'families descended from the same settlement' : `family links in ${percent(kin)} of households` },
    { weight: 0.15 * (1 - Math.min(1, km / range)), text: `the short way of ${Math.round(km)} km` },
    ...(trades ? [{ weight: 0.15, text: 'regular trade' }] : []),
  ]
  return { score: reasons.reduce((n, r) => n + r.weight, 0), km, reasons }
}
