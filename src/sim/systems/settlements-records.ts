/** Opening, moving and closing settlements, and moving groups of people between them. */
import { BUILDINGS, FLAG, GOODS, N_BUILDINGS, N_GOODS, N_MODS, N_OCCUPATIONS, N_PERSONALITY, N_SKILLS, PERSONALITY, SKILLS, TECH_WORDS } from '../constants.ts'
import type { MemoryKind } from '../constants.ts'
import { bitUnion } from '../core/bitset.ts'
import { distanceKm } from '../core/geo.ts'
import type { Rng } from '../core/rng.ts'
import type { Settlement, SimContext, World } from '../types.ts'
import { adminReachKm } from './civilization.ts'
import { addStock, takeStock } from './economy.ts'
import { createMap, isAloft, reveal, shareMap } from './exploration.ts'
import { placeName } from './language.ts'
import { crossesSea, has, isFree, nearestFree } from './settlements-sites.ts'
import { refreshMods } from './technology.ts'

const HEARTH = BUILDINGS.indexOf('hearth')
/** What survives of a ruin and can be used again. */
const LASTING = (['well', 'temple', 'palace', 'wall', 'monument', 'road', 'aqueduct'] as const).map((b) => BUILDINGS.indexOf(b))
const AMBITION = PERSONALITY.indexOf('ambition'), RISK = PERSONALITY.indexOf('risk_tolerance'), LEADERSHIP = SKILLS.indexOf('leadership')
/** A new home farther off than this is news beyond the parent village. */
const PIONEER_KM = 250
/** Below this age children go where their parents go. */
export const DEPENDENT_AGE = 15

export const yearText = (tick: number): string => `year ${Math.floor(tick / 4)}`
export const people = (n: number): string => (n === 1 ? '1 person' : `${n} people`)
export const kmText = (km: number): string => `${Math.max(1, Math.round(km))} km`
/** Title of a recent event, for use inside a sentence; '' when it is no longer at hand. */
export const eventTitle = (w: World, id: number): string => (id ? (w.history.recent.findLast((e) => e.id === id)?.title ?? '') : '')

/** Creates an empty settlement record with sane defaults and marks the cell. No event: callers use foundSettlement. */
export function newSettlement(w: World, opts: { name: string; cell: number; mobile: boolean; cultureId: number; languageId: number; religionId: number; parentId?: number; founderId?: number; civId?: number; mapId: number }): Settlement {
  const s = w.settlements.create((id) => ({
    id, name: opts.name, kind: opts.mobile ? 'band' : 'camp', cell: opts.cell, mobile: opts.mobile, destCell: -1,
    foundedTick: w.tick, endedTick: -1, endCause: '', founderId: opts.founderId ?? 0, parentId: opts.parentId ?? 0, civId: opts.civId ?? 0, occupierId: 0, besiegedBy: 0,
    cultureId: opts.cultureId, languageId: opts.languageId, religionId: opts.religionId, population: 0, peakPopulation: 0,
    known: new Uint32Array(TECH_WORDS), recorded: new Uint32Array(TECH_WORDS), mods: new Float32Array(N_MODS).fill(1), buildings: new Uint16Array(N_BUILDINGS),
    stock: new Float32Array(N_GOODS), price: new Float32Array(N_GOODS).fill(1), produced: new Float32Array(N_GOODS), consumed: new Float32Array(N_GOODS), labor: new Float32Array(N_OCCUPATIONS),
    treasury: 0, inequality: 0, housing: 0.5, sanitation: 0.5, unrest: 0, prosperity: 0.4, foodSecurity: 1, waterSecurity: 1, mapId: opts.mapId, hungerSeasons: 0,
    series: { tick: [], population: [], prosperity: [] },
    arrivedTick: w.tick, works: null,
  }))
  w.planet.settlementAt[opts.cell] = s.id
  return s
}

/** Moves a whole community to a free land cell, leaving its buildings behind. Returns false, changing nothing, when the cell is taken or under water. */
export function moveSettlement(ctx: SimContext, s: Settlement, cell: number): boolean {
  const { w } = ctx
  const p = w.planet
  if (cell === s.cell || s.endedTick >= 0 || !isFree(p, cell)) return false
  if (p.settlementAt[s.cell] === s.id) p.settlementAt[s.cell] = 0
  p.settlementAt[cell] = s.id
  s.cell = cell
  s.arrivedTick = ctx.tick
  s.works = null
  if (s.destCell === cell) s.destCell = -1
  // Shelters stay behind; the fire is lit again at the next stop.
  s.buildings.fill(0)
  if (has(s.known, 'fire')) s.buildings[HEARTH] = 1
  leaveBehind(ctx, s)
  reveal(w, s.mapId, cell, 1)
  return true
}

/** Drops the goods that people on foot, with pack animals or with carts cannot carry. */
function leaveBehind(ctx: SimContext, s: Settlement): void {
  const perHead = has(s.known, 'wheel') ? 8 : has(s.known, 'animal_husbandry') ? 5 : has(s.known, 'dog_taming') ? 3.5 : 2.5
  let load = 0
  for (let g = 0; g < N_GOODS; g++) if (GOODS[g] !== 'livestock') load += s.stock[g]!
  const room = Math.max(1, s.population) * perHead
  if (load <= room) return
  const drop = 1 - room / load
  for (let g = 0; g < N_GOODS; g++) if (s.stock[g]! > 0.01 && GOODS[g] !== 'livestock') takeStock(ctx, s, GOODS[g]!, s.stock[g]! * drop)
}

/** Moves a share of every good from one settlement's stock to another's. */
export function shareStock(ctx: SimContext, from: Settlement, to: Settlement, share: number): void {
  if (share <= 0) return
  for (let g = 0; g < N_GOODS; g++) {
    if (from.stock[g]! < 0.01) continue
    const taken = takeStock(ctx, from, GOODS[g]!, from.stock[g]! * Math.min(1, share))
    if (taken > 0) addStock(ctx, to, GOODS[g]!, taken)
  }
}

/** Moves people, keeps the cached populations right within the tick and lets them remember it. `ref` = id of the event behind the move, 0 = none on record. */
export function relocate(ctx: SimContext, rows: readonly number[], from: Settlement, to: Settlement, memory: MemoryKind = 'migration', valence = -15, ref = 0): number {
  const p = ctx.w.people
  let moved = 0
  for (const r of rows) {
    if (p.dead[r] || p.settlement[r] !== from.id) continue
    ctx.move(r, to.id)
    p.remember(r, memory, valence, ctx.tick, ref)
    moved++
  }
  from.population = Math.max(0, from.population - moved)
  to.population += moved
  return moved
}

/** Most common value of a people column among rows; `fallback` on ties with it or when empty. */
function majority(column: Uint32Array, rows: readonly number[], fallback: number): number {
  const n = new Map<number, number>()
  for (const r of rows) if (column[r]) n.set(column[r]!, (n.get(column[r]!) ?? 0) + 1)
  let best = fallback, bn = n.get(fallback) ?? 0
  for (const [id, k] of n) if (k > bn) { best = id; bn = k }
  return best
}

/** The adult most likely to be followed: standing, leadership and ambition. */
function pickFounder(w: World, rows: readonly number[], tick: number): number {
  const p = w.people
  let best = rows[0] ?? -1, bv = -1
  for (const r of rows) {
    const age = p.ageYears(r, tick)
    if (age < 18 || age > 65) continue
    const v = p.status[r]! * 1.5 + p.skills[r * N_SKILLS + LEADERSHIP]! / 255 + (p.personality[r * N_PERSONALITY + AMBITION]! + 0.5 * p.personality[r * N_PERSONALITY + RISK]!) / 255
    if (v > bv) { bv = v; best = r }
  }
  return best
}

/** Abandoned permanent place on a cell, most recent first. */
export const ruinAt = (w: World, cell: number): Settlement | undefined => {
  let hit: Settlement | undefined
  for (const s of w.settlements) if (s.endedTick >= 0 && s.cell === cell && !s.mobile && (!hit || s.endedTick >= hit.endedTick)) hit = s
  return hit
}

/** Newcomers clear out what stone still stands: about half of it after two centuries. */
export function reuseRuin(ctx: SimContext, s: Settlement, ruin: Settlement): void {
  for (const b of LASTING) if (ruin.buildings[b]! > 0) s.buildings[b] = Math.max(s.buildings[b]!, Math.ceil(ruin.buildings[b]! / (1 + (ctx.tick - ruin.endedTick) / 800)))
}

function freshName(w: World, languageId: number, rng: Rng): string {
  let name = ''
  for (let i = 0; i < 6; i++) {
    name = placeName(w, languageId, rng, 'settlement')
    if (!w.settlements.find((s) => s.endedTick < 0 && s.name === name)) break
  }
  return name
}

/** Founds a settlement with people from an existing one, with event and consequences. */
export function foundSettlement(ctx: SimContext, from: Settlement, rows: number[], cell: number, opts: { mobile: boolean; cause: string; causes?: number[]; civId?: number }): Settlement {
  const { w } = ctx
  const p = w.people
  const group = rows.filter((r) => !p.dead[r])
  const spot = nearestFree(w.planet, cell, 40)
  if (spot < 0) throw new Error(`No free land anywhere near cell ${cell}`)
  const rng = ctx.rng(`settlements:found:${from.id}:${spot}`)
  const km = distanceKm(w.planet, from.cell, spot)
  const parentCiv = w.civs.get(from.civId)
  // Those who settle beyond the reach of the capital govern themselves.
  const seat = parentCiv && parentCiv.endedTick < 0 ? w.settlements.get(parentCiv.capitalId) : undefined
  const wanted = opts.civId ?? (parentCiv && seat && distanceKm(w.planet, seat.cell, spot) <= adminReachKm(w, parentCiv, seat) * 1.1 ? from.civId : 0)
  const civ = w.civs.get(wanted)
  const languageId = majority(p.language, group, from.languageId)
  const ruin = opts.mobile ? undefined : ruinAt(w, spot)
  // People who still speak the old language know the old name.
  const oldName = ruin && ruin.languageId === languageId && !w.settlements.find((s) => s.endedTick < 0 && s.name === ruin.name)
  const mapId = civ?.mapId || createMap(w).id
  const founder = pickFounder(w, group, ctx.tick)
  const s = newSettlement(w, {
    name: oldName ? ruin.name : freshName(w, languageId, rng), cell: spot, mobile: opts.mobile,
    cultureId: majority(p.culture, group, from.cultureId), languageId, religionId: majority(p.religion, group, from.religionId),
    parentId: from.id, founderId: founder >= 0 ? p.id[founder]! : 0, civId: civ ? civ.id : 0, mapId,
  })
  if (!civ) shareMap(ctx, from.mapId, mapId)
  reveal(w, mapId, spot, 2)
  for (const r of group) bitUnion(s.known, p.knowledge, r * TECH_WORDS)
  s.mods.set(from.mods)
  s.price.set(from.price)
  s.housing = opts.mobile ? from.housing : 0.3
  s.foodSecurity = from.foodSecurity
  if (has(s.known, 'fire')) s.buildings[HEARTH] = 1
  if (ruin) reuseRuin(ctx, s, ruin)

  const share = from.population > 0 ? group.length / from.population : 0
  const lead = founder >= 0 ? p.fullName(founder) : ''
  const sea = crossesSea(w.planet, from.cell, spot)
  const where = `${kmText(km)} away${sea ? ' across the water' : ''}${ruin ? `, on the ruins of ${ruin.name}, empty since ${yearText(ruin.endedTick)}` : ''}${civ ? `, within ${civ.name}` : ''}`
  const eventId = ctx.emit({
    type: 'settlement_founded', importance: !opts.mobile && (sea || km > PIONEER_KM) ? 2 : 1, title: opts.mobile ? `${s.name} split from ${from.name}` : `${s.name} was founded`,
    description: `${people(group.length)} from ${from.name}${lead ? `, led by ${lead},` : ''} ${opts.mobile ? 'formed a band of their own' : 'founded a settlement'} ${where}.`,
    cause: opts.cause, causes: opts.causes ?? [], cell: spot, people: [s.founderId], settlements: [s.id, from.id], civs: [s.civId, from.civId],
    consequences: [`${from.name} lost ${people(group.length)} of its ${from.population}`], data: { people: group.length, distanceKm: Math.round(km), fromCellId: from.cell },
  })
  shareStock(ctx, from, s, share)
  relocate(ctx, group, from, s, 'journey', 10, eventId)
  s.peakPopulation = s.population
  if (founder >= 0) p.fame[founder]! += opts.mobile ? 0.2 : 0.8
  refreshMods(ctx, s, civ)
  return s
}

/** Ends a settlement. Remaining residents must already be moved or dead. Goods left behind are written off by the economy. */
export function endSettlement(ctx: SimContext, s: Settlement, cause: string, causes: number[] = [], destroyed = false): void {
  if (s.endedTick >= 0) return
  const { w } = ctx
  if (w.planet.settlementAt[s.cell] === s.id) w.planet.settlementAt[s.cell] = 0
  s.labor.fill(0)
  s.endedTick = ctx.tick
  s.endCause = cause
  s.population = 0
  s.destCell = -1
  s.besiegedBy = 0
  s.works = null
  const peak = s.peakPopulation
  const years = Math.max(1, Math.round((ctx.tick - s.foundedTick) / 4))
  ctx.emit({
    type: destroyed ? 'settlement_destroyed' : 'settlement_abandoned', importance: s.mobile || peak < 60 ? 1 : peak < 250 ? 2 : peak < 700 ? 3 : 4,
    title: destroyed ? `${s.name} was destroyed` : s.mobile ? `The ${s.name} band came to an end` : `${s.name} was abandoned`,
    description: `${s.name} had lasted ${years} ${years === 1 ? 'year' : 'years'} and held at most ${people(peak)}. ${destroyed ? 'Nothing habitable was left.' : s.mobile ? 'Nobody travels under its name any more.' : 'Its buildings stand empty.'}`,
    cause, causes, cell: s.cell, settlements: [s.id], civs: [s.civId], data: { peak, years },
  })
}

/** Why a settlement emptied, from the deaths recorded there during the past year. */
export function lastDeaths(w: World, s: Settlement): { cause: string; events: number[] } {
  const n = new Map<string, number>()
  const events: number[] = []
  for (let i = w.history.pendingDead.length - 1; i >= 0; i--) {
    const d = w.history.pendingDead[i]!
    if (d.died < w.tick - 4) break
    if (d.settlement !== s.id) continue
    n.set(d.cause, (n.get(d.cause) ?? 0) + 1)
    if (events.length < 3) events.push(d.deathEvent)
  }
  let cause = '', bn = 0
  for (const [c, k] of n) if (k > bn) { cause = c; bn = k }
  return { cause: cause ? `The last residents died; the most common cause was ${cause}` : 'Its last residents had died or gone', events }
}

/** A person with the spouse and young children who live in the same place. */
export function household(w: World, row: number, residents: readonly number[], tick: number): number[] {
  const p = w.people
  const spouse = p.row(p.spouse[row]!)
  const out = [row]
  const a = p.id[row]!
  let b = 0
  if (spouse >= 0 && !p.dead[spouse] && p.settlement[spouse] === p.settlement[row]) { out.push(spouse); b = p.id[spouse]! }
  if (p.children[row]! + (b ? p.children[spouse]! : 0) === 0) return out
  for (const r of residents) {
    if (r === row || r === spouse || p.ageYears(r, tick) >= DEPENDENT_AGE) continue
    const m = p.mother[r]!, f = p.father[r]!
    if (m === a || f === a || (b && (m === b || f === b))) out.push(r)
  }
  return out
}

/** People tied to their post: rulers, soldiers and the crew of a station do not wander off with a family group. */
export const bound = (w: World, row: number): boolean => w.people.army[row]! > 0 || (w.people.flags[row]! & (FLAG.leader | FLAG.captive)) !== 0 || isAloft(w, w.people.id[row]!)

/** Splits residents into households: couples with their children, and single adults. Children without a parent here stay out. */
export function households(w: World, residents: readonly number[], tick: number): { units: number[][]; unitOf: Map<number, number> } {
  const p = w.people
  const units: number[][] = []
  const unitOf = new Map<number, number>()
  for (const r of residents) {
    if (p.ageYears(r, tick) < DEPENDENT_AGE) continue
    const u = p.spouse[r] ? unitOf.get(p.spouse[r]!) : undefined
    if (u !== undefined) { units[u]!.push(r); unitOf.set(p.id[r]!, u) }
    else { unitOf.set(p.id[r]!, units.length); units.push([r]) }
  }
  for (const r of residents) {
    if (p.ageYears(r, tick) >= DEPENDENT_AGE) continue
    const u = unitOf.get(p.mother[r]!) ?? unitOf.get(p.father[r]!)
    if (u !== undefined) { units[u]!.push(r); unitOf.set(p.id[r]!, u) }
  }
  return { units, unitOf }
}

/** Gathers about `target` people around a leading household by following parents, children and siblings. */
export function kinGroup(w: World, residents: readonly number[], target: number, rng: Rng, tick: number): number[] {
  const p = w.people
  const { units, unitOf } = households(w, residents, tick)
  const free = units.map((u) => !u.some((r) => bound(w, r)))
  const byParent = new Map<number, number[]>()
  units.forEach((u, i) => { for (const r of u) for (const parent of [p.mother[r]!, p.father[r]!]) if (parent) { const l = byParent.get(parent); if (l) l.push(i); else byParent.set(parent, [i]) } })
  // The initiative comes from a household whose head is ambitious and takes risks.
  let seed = -1, bv = -1
  units.forEach((u, i) => {
    if (!free[i]) return
    const r = u[0]!
    const age = p.ageYears(r, tick)
    const v = (p.personality[r * N_PERSONALITY + AMBITION]! + p.personality[r * N_PERSONALITY + RISK]!) / 255 + (age >= 20 && age <= 50 ? 0.6 : 0) + rng.next() * 0.6
    if (v > bv) { bv = v; seed = i }
  })
  if (seed < 0) return []
  const out: number[] = []
  const taken = new Uint8Array(units.length)
  const order = [seed]
  taken[seed] = 1
  const add = (i: number | undefined): void => { if (i !== undefined && !taken[i] && free[i]) { taken[i] = 1; order.push(i) } }
  let spare = 0
  for (let k = 0; out.length < target; k++) {
    if (k === order.length) {
      // No more relatives: the next household joins as friends.
      while (spare < units.length && (taken[spare] || !free[spare])) spare++
      if (spare === units.length) break
      add(spare)
    }
    const u = units[order[k]!]!
    if (out.length > 0 && out.length + u.length > target * 1.25) continue
    out.push(...u)
    for (const r of u) {
      add(unitOf.get(p.mother[r]!))
      add(unitOf.get(p.father[r]!))
      for (const parent of [p.mother[r]!, p.father[r]!]) if (parent) byParent.get(parent)?.forEach(add)
      byParent.get(p.id[r]!)?.forEach(add)
    }
  }
  return out
}
