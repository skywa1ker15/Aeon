/** Read-only summaries of the world for the civilization and settlement panels. Nothing here writes to state. */
import { BIOMES, FLAG, N_GOODS, N_TECHS, OCCUPATIONS, TECHS, TECH_WORDS } from '../../sim/constants.ts'
import type { Civ, HistoricalEvent, Relation, Settlement, TradeRoute, Treaty, War, World } from '../../sim/types.ts'
import { bitEach, bitHas } from '../../sim/core/bitset.ts'
import { cellAreaKm2, isCoastal, hasFreshWater } from '../../sim/core/geo.ts'
import { VALUE } from '../../sim/systems/economy/goods.ts'
import { nounOf } from '../../sim/systems/techdefs.ts'
import type { Resource } from '../../sim/systems/techdefs.ts'
import { TECH_DEFS } from '../../sim/systems/technology.ts'
import { ADULT, aptitude, DIFFICULTY, GRASP, offersOf, prepared } from '../../sim/systems/techrules.ts'
import { humanize } from '../ui/kit.tsx'
import { lacking } from './techWords.ts'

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

/** `price` compares a good with its normal worth: 1 = normal, 3 = three times as dear. `worth` is what one unit costs in units of food at its normal worth. */
export interface GoodRow { good: number; made: number; used: number; stock: number; price: number; worth: number }
/** Totals over settlements. Prices are averages weighted by what is stored and used. */
export function goodsOf(settlements: readonly Settlement[]): GoodRow[] {
  const out: GoodRow[] = []
  for (let g = 0; g < N_GOODS; g++) {
    let made = 0, used = 0, stock = 0, paid = 0, weight = 0, plain = 0
    for (const s of settlements) {
      made += s.produced[g]!; used += s.consumed[g]!; stock += s.stock[g]!
      const k = s.stock[g]! + s.consumed[g]!
      paid += s.price[g]! * k; weight += k; plain += s.price[g]!
    }
    const price = weight > 0 ? paid / weight : plain / settlements.length
    if (made + used + stock > 0.005) out.push({ good: g, made, used, stock, price, worth: price * VALUE[g]! })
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
/** `short`: prepared places exist, but none has the materials. `hard`: prepared and supplied, but nobody there is learned enough. */
export interface Reach { ready: number[]; short: { tech: number; lacks: Resource[][] }[]; hard: number[] }
/** What a civilization could work out next, judged as discovery itself is judged: in one place, with its own knowledge, materials and people. Easiest first. */
export function withinReach(w: World, civ: Civ, members: readonly Settlement[]): Reach {
  const places = members.filter((s) => s.population > 0).map((s) => ({ known: s.known, offers: offersOf(w, s), best: 0, id: s.id }))
  const at = new Map(places.map((x) => [x.id, x])), p = w.people
  for (let r = 0; r < p.count; r++) {
    const home = at.get(p.settlement[r]!)
    if (home && !p.dead[r] && w.tick - p.bornTick[r]! >= ADULT * 4) home.best = Math.max(home.best, aptitude(w, r))
  }
  const out: Reach = { ready: [], short: [], hard: [] }
  for (const t of TECH_DEFS.map((_, i) => i).sort((a, b) => DIFFICULTY[a]! - DIFFICULTY[b]!)) {
    if (bitHas(civ.known, t)) continue
    const able = places.filter((x) => prepared(t, x.known)).map((x) => ({ lacks: lacking(t, x.offers), clever: x.best >= GRASP * DIFFICULTY[t]! })).sort((a, b) => a.lacks.length - b.lacks.length)
    if (able.length === 0) continue
    if (able.some((x) => x.lacks.length === 0 && x.clever)) out.ready.push(t)
    else if (able[0]!.lacks.length === 0) out.hard.push(t)
    else out.short.push({ tech: t, lacks: able[0]!.lacks })
  }
  return out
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

/** What a war is about. Rebels against bondage or dues, and feuds over earlier raids, share their goal with wars of another kind. */
export type Aim = War['goal'] | 'bondage' | 'dues' | 'feud'
export const aimOf = ({ kind, goal }: Pick<War, 'kind' | 'goal'>): Aim =>
  kind === 'raid' ? 'feud' : kind !== 'rebellion' ? goal : goal === 'liberation' ? 'bondage' : goal === 'resources' ? 'dues' : goal

// ───────── people of note
/** Something that makes a person important to a civilization. The event is 0 when none is linked. */
export interface Role { text: string; tick: number; event: number }
export interface Figure { id: number; /** '' when only the archive of the dead knows it. */ name: string; roles: Role[]; weight: number }
/** Weight of being named first in one event, by importance. */
const NOTED = [0, 0, 2, 4, 8, 12]
const NAMED_AT_MOST = 2
/**
 * Rulers, founders, first inventors, commanders and artists of a civilization, and people its major events name. Living or
 * dead, most important first. Events between several civilizations count only for people known to be its own.
 */
export function figuresOf(w: World, civ: Civ, members: readonly Settlement[], events: readonly HistoricalEvent[]): Figure[] {
  const by = new Map<number, Figure>(), p = w.people
  const year = (tick: number): string => Math.floor(tick / 4).toLocaleString('en')
  const add = (id: number, weight: number, role: Role | null, name = ''): void => {
    if (id <= 0) return
    let f = by.get(id)
    if (!f) by.set(id, (f = { id, name: '', roles: [], weight: 0 }))
    f.name ||= name
    f.weight += weight
    if (role) f.roles.push(role)
  }
  for (const l of civ.leaders) {
    const end = l.toTick >= 0 ? l.toTick : civ.endedTick
    add(l.personId, 10 + Math.min(10, ((end < 0 ? w.tick : end) - l.fromTick) / 16), { text: end < 0 ? `Has led it since year ${year(l.fromTick)}` : `Led it from year ${year(l.fromTick)} to ${year(end)}`, tick: l.fromTick, event: 0 }, l.name)
  }
  w.tech.first.forEach((f, t) => { if (f && f.civId === civ.id && TECH_DEFS[t]) add(f.inventorId, 3 * TECH_DEFS[t]!.impact, { text: `First in the world to work out ${nounOf(TECH_DEFS[t]!)}, year ${year(f.tick)}`, tick: f.tick, event: f.eventId }, f.inventorName) })
  for (const s of members) add(s.founderId, 4, { text: `Founded ${s.name}, year ${year(s.foundedTick)}`, tick: s.foundedTick, event: 0 })
  const faith = w.religions.get(civ.religionId)
  if (faith) add(faith.founderId, 10, { text: `Founded its faith, ${faith.name}, year ${year(faith.foundedTick)}`, tick: faith.foundedTick, event: faith.eventId ?? 0 })
  const own = new Set(members.map((s) => s.id))
  for (const x of w.cultures.get(civ.cultureId)?.works ?? []) if (own.has(x.settlementId)) add(x.personId, 1 + x.merit / 20, { text: `Made “${x.title}”, ${/^[aeiou]/i.test(x.form) ? 'an' : 'a'} ${x.form}, year ${year(x.tick)}`, tick: x.tick, event: x.eventId })
  for (const a of w.armies) if (a.civId === civ.id) add(a.commanderId, 4, { text: `Commands ${a.name}`, tick: w.tick, event: 0 })

  const linked = new Set([...by.values()].flatMap((f) => f.roles.map((r) => r.event)))
  const isOwn = (id: number): boolean => { const r = p.row(id); return by.has(id) || (r >= 0 && own.has(p.settlement[r]!)) }
  const told = events.filter((e) => e.importance >= 2 && e.people.length > 0 && e.type !== 'leader_change' && e.civs.includes(civ.id) && !linked.has(e.id)).sort((a, b) => b.importance - a.importance || b.id - a.id)
  const named = new Map<number, number>()
  for (const e of told) {
    const alone = e.civs.every((c) => c <= 0 || c === civ.id)
    e.people.forEach((id, i) => {
      const n = named.get(id) ?? 0
      if (n >= NAMED_AT_MOST || !(alone || isOwn(id))) return
      named.set(id, n + 1)
      add(id, NOTED[e.importance]! / (i ? 2 : 1), { text: `${e.title}, year ${year(e.tick)}`, tick: e.tick, event: e.id })
    })
  }
  for (const f of by.values()) f.roles.sort((a, b) => a.tick - b.tick)
  return [...by.values()].sort((a, b) => b.weight - a.weight || a.id - b.id)
}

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
