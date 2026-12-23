/** Yearly life of speech in one settlement: who speaks what, second languages, shift across generations, dialect drift, loans. */
import { GOODS, MODS, TECH_INDEX, TECHS, type Mod } from '../../constants.ts'
import { bitEach } from '../../core/bitset.ts'
import { clamp } from '../../core/dmath.ts'
import type { Rng } from '../../core/rng.ts'
import type { Language, Settlement, SimContext, TradeRoute, World } from '../../types.ts'
import { passage, sharedRule } from '../culture/contact.ts'
import { hasTech } from '../technology.ts'
import { BASIC, borrowWord, COMMON, hasWord, languageDistance } from './lexicon.ts'

/** Shared by all settlements handled in one tick. */
export interface YearScope {
  settlements: Settlement[]
  routes: TradeRoute[]
  /** Settlement id -> how far its speech stands from the standard, 0 the same .. 1 a language of its own. */
  divergence: Float32Array
  /** Language -> where its last recorded speakers changed over, and to what. */
  shifts: Map<number, { to: number; settlement: Settlement }>
}

const mod = (s: Settlement, name: Mod): number => s.mods[MODS.indexOf(name)]!
/** 0..1 hold that writing has on speech. Written norms slow every kind of change. */
export const literacyOf = (s: Settlement, l: Language): number => (l.script && hasTech(s, 'writing') ? clamp(mod(s, 'literacy'), 0, 1) : 0)
/** Straight-line distance: exact enough at the range where people meet. */
export function crowKm(w: World, a: number, b: number): number {
  const p = w.planet.grid.pos
  const x = p[a * 3]! - p[b * 3]!, y = p[a * 3 + 1]! - p[b * 3 + 1]!, z = p[a * 3 + 2]! - p[b * 3 + 2]!
  return Math.sqrt(x * x + y * y + z * z) * w.planet.radiusKm
}
/** How far everyday contact carries. */
const reachKm = (s: Settlement): number => Math.min(3000, (s.mobile ? 260 : 150) * (0.7 + 0.3 * mod(s, 'land_travel')) * Math.max(1, mod(s, 'communication')))
/** Influence of settlement o on s through ordinary meetings, less across borders, sea and mountains. */
function meeting(w: World, s: Settlement, o: Settlement, reach: number): number {
  const d = crowKm(w, s.cell, o.cell) / reach
  const c = ((o.population / (o.population + s.population + 1)) / (1 + d * d)) * sharedRule(s, o)
  return c < 0.01 ? 0 : d < 0.3 ? c : c * passage(w, s, o)
}
/** Yearly drift of speech left to itself, where 1 makes a language of its own, and yearly pull of a dialect toward what it hears around it. */
const INNOVATION = 0.0028, LEVELLING = 0.02

/** Counts residents by language and keeps settlement.languageId on the majority. */
export function refreshMajority(ctx: SimContext, s: Settlement, rows: number[]): Map<number, number> {
  const { w } = ctx
  const tally = new Map<number, number>()
  const spoken = w.people.language
  // Nearly everyone speaks the same language, so count runs instead of looking up every person.
  let run = 0, id = -1
  const flush = (): void => { if (run) tally.set(id, (tally.get(id) ?? 0) + run) }
  for (const r of rows) {
    if (spoken[r] !== id) { flush(); id = spoken[r]!; run = 0 }
    run++
  }
  flush()
  let best = 0, most = 0
  for (const [k, n] of tally) if (n > most || (n === most && k < best)) { best = k; most = n }
  const now = tally.get(s.languageId) ?? 0
  if (best === 0 || best === s.languageId || (now > 0 && most < now * 1.15)) return tally
  const old = w.languages.get(s.languageId), next = w.languages.get(best)
  s.languageId = best
  if (old) old.dialects = old.dialects.filter((d) => d.settlementId !== s.id)
  // The displaced language lives on as a second one for a while.
  if (s.secondLanguage?.languageId === best) setSecond(s, old && now > 0 ? old.id : 0, 0.5)
  if (!old || !next || rows.length < 20 || ctx.tick - s.foundedTick < 8) return tally
  const ruler = w.civs.get(s.occupierId || s.civId)
  const ruled = ruler?.languageId === best
  const root = lastEvent(w, s.id, ruled ? ['occupation', 'civ_merged', 'territory', 'civ_founded'] : ['migration', 'settlement_founded'])
  ctx.emit({
    type: 'culture_shift', importance: rows.length >= 300 ? 2 : 1, title: `${s.name} now speaks ${next.name}`,
    description: `${most} of the ${rows.length} people of ${s.name} speak ${next.name}; ${now} still speak ${old.name}.`,
    cause: ruled ? `Under ${ruler!.name}, children in ${s.name} grew up with ${next.name}, the language of its rulers` : `Speakers of ${next.name} have come to outnumber those of ${old.name} in ${s.name}`,
    causes: root ? [root] : [], cell: s.cell, settlements: [s.id], civs: ruler ? [ruler.id] : [], data: { languageId: best, formerLanguageId: old.id }, key: `language:shift:${s.id}`, keyYears: 40,
  })
  return tally
}
/** Latest recorded event of the given kinds that touched a settlement, or 0. */
export function lastEvent(w: World, settlementId: number, types: readonly string[]): number {
  return w.history.recent.findLast((e) => types.includes(e.type) && e.settlements.includes(settlementId))?.id ?? 0
}

/** Everything that speech does in one settlement in one year. */
export function settlementYear(ctx: SimContext, s: Settlement, scope: YearScope): void {
  const { w } = ctx
  const rows = ctx.residents(s.id)
  if (rows.length === 0) return
  const tally = refreshMajority(ctx, s, rows)
  const l = w.languages.get(s.languageId)
  if (!l) return
  const drift = w.config.rates.culturalDrift
  const rng = ctx.rng(`language:settlement:${s.id}`)

  // Meetings with neighbours: same language pulls dialects together, another language invites bilingualism.
  const push = new Map<number, number>()
  const nudge = (id: number, x: number): void => { if (id !== l.id && w.languages.has(id)) push.set(id, (push.get(id) ?? 0) + x) }
  const own = l.dialects.find((d) => d.settlementId === s.id)
  const mine = own?.divergence ?? 0
  const reach = reachKm(s)
  // Speech heard from others of the same language: total weight, and weighted distance from the standard.
  let heard = 0, sound = 0
  for (const o of scope.settlements) {
    if (o === s || o.population === 0) continue
    const c = meeting(w, s, o, reach)
    if (c < 0.01) continue
    if (o.languageId === l.id) { heard += c; sound += c * scope.divergence[o.id]! }
    else nudge(o.languageId, 0.6 * c)
  }
  const goods: number[] = []
  for (const r of scope.routes) {
    const o = r.from === s.id ? w.settlements.get(r.to) : r.to === s.id ? w.settlements.get(r.from) : undefined
    if (!o) continue
    const v = r.volume / (r.volume + 40)
    if (o.languageId === l.id) { heard += 0.4 * v; sound += 0.4 * v * scope.divergence[o.id]! }
    else { nudge(o.languageId, 0.4 * v); goods.push(...r.goods) }
  }
  const literacy = literacyOf(s, l)
  if (own && l.standardId !== s.id) {
    const innovation = INNOVATION * drift * (0.8 + 24 / (60 + rows.length)) * (1 - 0.6 * literacy)
    // People have only so many hours to talk in, so more neighbours share the influence instead of adding to it.
    const levelling = heard > 0 ? LEVELLING * drift * (sound / heard - mine) * (heard / (heard + 1)) : 0
    own.divergence = clamp(mine + innovation + levelling, 0, 1)
  }

  // Rulers' speech carries weight in proportion to how many speak it.
  const ruler = w.civs.get(s.occupierId || s.civId)
  const court = ruler && ruler.endedTick < 0 && ruler.languageId !== l.id ? w.languages.get(ruler.languageId) : undefined
  if (court) {
    const taught = hasTech(s, 'schooling') || ruler!.laws.some((x) => x.law === 'public_education')
    nudge(court.id, (0.35 + (s.occupierId ? 0.25 : 0) + (court.script ? 0.15 : 0) + (taught ? 0.15 : 0)) * Math.sqrt(court.speakers / (court.speakers + l.speakers + 1)))
  }
  for (const [id, n] of tally) nudge(id, (0.5 * n) / rows.length)
  updateSecond(w, s, l, push)

  const second = s.secondLanguage
  shiftSpeakers(ctx, s, rows, tally, scope, rng, court !== undefined && second?.languageId === court.id)
  if (second && second.share > 0.12) {
    const from = w.languages.get(second.languageId)!
    const chance = 0.08 * drift * second.share * Math.min(1, s.population / Math.max(1, l.speakers)) * (1 - 0.3 * literacy)
    if (rng.chance(chance)) borrow(w, s, l, from, goods, rng)
    if (rng.chance(chance * 0.25)) borrow(w, s, from, l, goods, rng)
  }
}

function setSecond(s: Settlement, languageId: number, share: number): void {
  if (languageId) s.secondLanguage = { languageId, share }
  else delete s.secondLanguage
}
/** Share of residents who end up bilingual under a given pressure. */
const bilingualUnder = (force: number): number => (force < 0.02 ? 0 : Math.min(0.9, (1.1 * force) / (force + 0.5)))
/** The most useful other language spreads as a second one; an idle one is forgotten. */
function updateSecond(w: World, s: Settlement, l: Language, push: Map<number, number>): void {
  let best = 0, force = 0
  for (const [id, x] of push) {
    const f = x * (1.15 - 0.5 * languageDistance(w, l.id, id))
    if (f > force) { best = id; force = f }
  }
  const target = bilingualUnder(force)
  const cur = s.secondLanguage
  if (cur && w.languages.has(cur.languageId) && cur.languageId !== l.id) {
    const kept = push.get(cur.languageId) ?? 0
    // A rival has to be clearly stronger before people stop learning the present one.
    const aim = cur.languageId === best ? target : kept * 1.4 > force ? bilingualUnder(kept) : 0
    cur.share += (aim - cur.share) * 0.035
    if (cur.share >= 0.02) return
  }
  setSecond(s, target > 0.05 ? best : 0, 0.035 * target)
}

/** Children take up what they hear around them; adults seldom do. Rulers' languages gain a few children in every generation. */
function shiftSpeakers(ctx: SimContext, s: Settlement, rows: number[], tally: Map<number, number>, scope: YearScope, rng: Rng, ruled: boolean): void {
  const { w } = ctx
  const p = w.people
  const main = s.languageId, second = s.secondLanguage
  if (tally.size < 2 && !(second && second.share > 0.2)) return
  const drift = w.config.rates.culturalDrift
  const share = (tally.get(main) ?? 0) / rows.length
  const up = second && second.share > 0.2 && w.languages.get(second.languageId)!.endedTick < 0 ? 0.045 * drift * second.share * second.share * (ruled ? 1 : 0.12) : 0
  for (const r of rows) {
    if (p.dead[r]) continue
    const from = p.language[r]!
    const child = ctx.tick - p.bornTick[r]! < 56
    let to = main, chance: number
    if (from === main) { to = second?.languageId ?? main; chance = child ? up : up * 0.02 }
    else {
      chance = (child ? 0.14 : 0.003) * drift * share * share
      // Those who speak as the rulers do have little reason to change.
      if (ruled && from === second!.languageId) chance *= 0.12 * (1 - second!.share)
    }
    if (chance <= 0 || !rng.chance(chance)) continue
    p.language[r] = to
    scope.shifts.set(from, { to, settlement: s })
  }
}

/** A word arrives with the thing it names, or because the neighbours' word sounds better. */
function borrow(w: World, s: Settlement, to: Language, from: Language, goods: number[], rng: Rng): void {
  // A language already full of loans takes new ones less readily.
  if (rng.chance(Object.keys(to.loans ?? {}).length / 80)) return
  const fresh: string[] = goods.map((g) => GOODS[g]!).filter((g) => !hasWord(to, g))
  bitEach(s.known, (t) => {
    const tech = TECHS[t]
    if (!tech || hasWord(to, tech)) return
    const first = w.tech.first[t]
    if (hasWord(from, tech) || (first && w.settlements.get(first.settlementId)?.languageId === from.id)) fresh.push(tech)
  })
  const concept = fresh.length && rng.chance(0.6) ? rng.pick(fresh) : rng.pick(rng.chance(0.88) ? COMMON : BASIC)
  if (to.loans?.[concept] !== from.id) borrowWord(w, to, from, concept)
}
export const writingIndex = TECH_INDEX.writing
