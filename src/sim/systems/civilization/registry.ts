/** Bookkeeping: every way a civ begins, ends, gains or loses a settlement goes through this file. */
import type { Civ, Settlement, SimContext, World } from '../../types.ts'
import type { CivKind } from '../../constants.ts'
import { FLAG, TECH_WORDS } from '../../constants.ts'
import { bitUnion } from '../../core/bitset.ts'
import { adjustOpinion, signTreaty } from '../diplomacy.ts'
import { createMap, shareMap } from '../exploration.ts'
import { defaultGovernment, installLeader } from '../politics.ts'
import { endWar } from '../warfare.ts'
import { coinName, demonymOf, distinctColor } from './identity.ts'
import { kindFor, shapeOf } from './kinds.ts'
import { fmt, headcount, kindName, largest, listing, livingCiv, members, plural, polity } from './shared.ts'

export interface CivOptions { name?: string; kind?: CivKind; parentId?: number; leaderId?: number; cause: string; causes?: number[] }

// ───────── allegiance
/** Removes a map nobody living uses any more. */
function dropMap(w: World, id: number): void {
  if (id <= 0 || w.settlements.find((s) => s.endedTick < 0 && s.mapId === id) || w.civs.find((c) => c.endedTick < 0 && c.mapId === id)) return
  w.maps.remove(id)
}
/** Changes who a settlement answers to and merges or copies geographic knowledge. No event, no look at the polity it leaves. */
export function assign(ctx: SimContext, s: Settlement, to: Civ | undefined): void {
  const { w } = ctx
  s.civId = to?.id ?? 0
  if (s.occupierId === s.civId) s.occupierId = 0
  w.planet.ownerStale = true
  shareCivMap(ctx, s, to)
}
/** A member uses the map of its civ; an independent settlement keeps its own copy; a dead one needs none. */
export function shareCivMap(ctx: SimContext, s: Settlement, civ: Civ | undefined): void {
  const old = s.mapId
  if (s.endedTick >= 0) s.mapId = 0
  else {
    s.mapId = civ ? civ.mapId : createMap(ctx.w).id
    if (old && old !== s.mapId) shareMap(ctx, old, s.mapId)
  }
  if (old !== s.mapId) dropMap(ctx.w, old)
}

/** Refreshes the caches a civ keeps about its members. */
export function refreshCiv(civ: Civ, list: readonly Settlement[]): void {
  civ.population = headcount(list)
  civ.known.fill(0)
  for (const s of list) bitUnion(civ.known, s.known)
}

/** Moves the seat of government to the largest remaining settlement. */
export function moveCapital(ctx: SimContext, civ: Civ, list: readonly Settlement[], cause: string, causes: number[]): void {
  const old = ctx.w.settlements.get(civ.capitalId)
  const seat = largest(list)
  civ.capitalId = seat.id
  ctx.w.planet.ownerStale = true
  ctx.emit({
    type: 'territory', importance: 2, title: `${seat.name} became the capital of ${civ.name}`,
    description: `The ${polity(civ)} is now governed from ${seat.name}, home to ${plural(seat.population, 'person', 'people')}${old ? `, instead of ${old.name}` : ''}.`,
    cause, causes, cell: seat.cell, settlements: [seat.id, old?.id ?? 0], civs: [civ.id],
  })
}

/** Puts a civ in order after it lost settlements: caches, capital, leader, or its end. */
function settleLoss(ctx: SimContext, civ: Civ, cause: string, causes: number[], gainerId: number): void {
  if (civ.endedTick >= 0) return
  const list = members(ctx, civ)
  if (list.length === 0) {
    dissolve(ctx, civ, cause, causes, gainerId)
    return
  }
  refreshCiv(civ, list)
  if (!list.some((s) => s.id === civ.capitalId)) moveCapital(ctx, civ, list, cause, causes)
  const p = ctx.w.people, row = p.row(civ.leaderId)
  if (row >= 0 && !list.some((s) => s.id === p.settlement[row])) installLeader(ctx, civ, 0, '', causes)
}

/** Moves a settlement between civs (0 = independent) with all bookkeeping and an event, which is returned. `told`: the caller has recorded the move already, in the last of `causes`. */
export function moveSettlement(ctx: SimContext, s: Settlement, toCivId: number, cause: string, causes: number[] = [], told = false): number {
  const from = livingCiv(ctx.w, s.civId), to = livingCiv(ctx.w, toCivId)
  if (s.civId === (to?.id ?? 0)) return 0
  const wasCapital = from?.capitalId === s.id
  assign(ctx, s, to)
  if (to) refreshCiv(to, members(ctx, to))
  let event = 0
  if (!told && s.endedTick < 0 && (from || to)) {
    event = ctx.emit({
      type: 'territory', importance: wasCapital || s.population >= 150 ? 2 : 1,
      title: from && to ? `${s.name} passed from ${from.name} to ${to.name}` : to ? `${s.name} joined ${to.name}` : `${s.name} left ${from!.name}`,
      description: from && to ? `${s.name}, ${plural(s.population, 'person', 'people')}, no longer answers to the ${polity(from)} and is now governed by the ${polity(to)}.`
        : to ? `The ${plural(s.population, 'person', 'people')} of ${s.name} accepted the authority of the ${polity(to)}.`
          : `The ${plural(s.population, 'person', 'people')} of ${s.name} no longer answer to the ${polity(from!)} and govern themselves.`,
      cause, causes, cell: s.cell, settlements: [s.id], civs: [to?.id ?? 0, from?.id ?? 0],
    })
  }
  if (from) settleLoss(ctx, from, `${s.name} was lost: ${cause}`, event ? [event] : causes, to?.id ?? 0)
  return event
}

// ───────── beginnings
/** Seat of a new polity: the largest place, or the leader's home when that is nearly as large. */
function seatFor(w: World, list: readonly Settlement[], leaderId: number): Settlement {
  const top = largest(list), row = w.people.row(leaderId)
  const home = row >= 0 ? list.find((s) => s.id === w.people.settlement[row]) : undefined
  return home && home.population >= top.population * 0.6 ? home : top
}

/** Builds a civ around living settlements, wherever they belonged before, and returns it with its founding event. */
export function foundCiv(ctx: SimContext, joining: readonly Settlement[], opts: CivOptions): { civ: Civ; eventId: number } {
  const { w } = ctx
  const list = joining.filter((s) => s.endedTick < 0)
  if (list.length === 0) throw new Error('A civ needs at least one living settlement')
  const rng = ctx.rng(`civ:found:${w.civs.nextId}`)
  const seat = seatFor(w, list, opts.leaderId ?? 0)
  const population = headcount(list)
  const parent = opts.parentId ? w.civs.get(opts.parentId) : undefined
  const leaderRow = w.people.row(opts.leaderId ?? 0)
  const name = opts.name || coinName(w, seat, rng)
  const color = distinctColor(w, seat.cell, rng)
  const map = createMap(w)
  const civ = w.civs.create((id) => ({
    id, name, demonym: demonymOf(name), kind: opts.kind ?? 'tribe', color, foundedTick: ctx.tick, endedTick: -1, endCause: '',
    parentId: parent?.id ?? 0, overlordId: 0, capitalId: seat.id, cultureId: seat.cultureId, languageId: seat.languageId, religionId: seat.religionId,
    ideologyId: (leaderRow >= 0 ? w.people.ideology[leaderRow]! : 0) || (parent?.ideologyId ?? 0),
    government: defaultGovernment(ctx, { cultureId: seat.cultureId, population }), leaderId: 0, leaders: [],
    laws: parent ? parent.laws.map((l) => ({ ...l })) : [], institutions: [], factions: [], treasury: 0, currency: parent?.currency ? { ...parent.currency } : null,
    population, area: 0, known: new Uint32Array(TECH_WORDS), mapId: map.id, militaryStrength: 0, soldiers: 0, warWeariness: 0, output: 0, growth: 0, crisis: 0,
    series: { tick: [], population: [], area: [], output: [], tech: [], stability: [] },
  }))
  const left = [...new Set(list.map((s) => s.civId))].map((id) => livingCiv(w, id)).filter((c) => c !== undefined)
  for (const s of list) assign(ctx, s, civ)
  refreshCiv(civ, list)
  civ.kind = opts.kind ?? kindFor(civ, shapeOf(civ, list))

  const split = parent !== undefined && parent.endedTick < 0
  const names = listing(list.map((s) => s.name))
  const leader = leaderRow >= 0 ? w.people.fullName(leaderRow) : ''
  const eventId = ctx.emit({
    type: split ? 'civ_split' : 'civ_founded', importance: w.civs.size === 1 ? 4 : 3,
    title: split ? `${civ.name} broke away from ${parent.name}` : list.length === 1 ? `${civ.name} arose as a ${kindName(civ.kind)} at ${seat.name}` : `${names} united as ${civ.name}`,
    description: `${names}, ${plural(population, 'person', 'people')} in all, now ${list.length === 1 ? 'forms' : 'form'} the ${polity(civ)}, governed from ${seat.name}${leader ? ` by ${leader}` : ''}.`
      + (parent ? split ? ` ${parent.name} keeps ${plural(members(ctx, parent).length, 'settlement')}.` : ` It rose where ${parent.name} had ruled.` : ''),
    cause: opts.cause, causes: opts.causes ?? [], cell: seat.cell, people: [opts.leaderId ?? 0], settlements: list.map((s) => s.id), civs: [civ.id, parent?.id ?? 0],
    data: { population, settlements: list.length },
  })
  installLeader(ctx, civ, opts.leaderId ?? 0, opts.leaderId ? `led the founding of the ${polity(civ)}` : '', [eventId])
  for (const c of left) settleLoss(ctx, c, `${names} became part of ${civ.name}`, [eventId], civ.id)
  if (split && parent.endedTick < 0) {
    // They were one people until today, so this is no first contact and must not be recorded as one.
    w.relations.create((id) => ({ id, a: parent.id, b: civ.id, opinion: 0, tension: 10, trust: 20, trade: 0, contactTick: ctx.tick, atWar: 0, rivalry: false, lastReason: `${civ.name} broke away` }))
    adjustOpinion(ctx, civ.id, parent.id, -25, 25, `${civ.name} broke away`)
  }
  return { civ, eventId }
}

// ───────── endings
const peakPopulation = (c: Civ): number => c.series.population.reduce((m, x) => Math.max(m, x), c.population)

/** Ends a civ and everything that hangs on it. Members pass to a living absorber or become independent. Returns the event. */
export function dissolve(ctx: SimContext, civ: Civ, cause: string, causes: number[] = [], absorbedBy = 0): number {
  if (civ.endedTick >= 0) return 0
  const { w } = ctx
  const heir = absorbedBy === civ.id ? undefined : livingCiv(w, absorbedBy)
  const left = members(ctx, civ)
  const people = headcount(left)
  const vassals = ctx.civs().filter((c) => c.overlordId === civ.id)
  const years = Math.floor((ctx.tick - civ.foundedTick) / 4)
  civ.endedTick = ctx.tick
  civ.endCause = cause
  for (const s of left) assign(ctx, s, heir)
  if (heir) refreshCiv(heir, members(ctx, heir))
  const { owner } = w.planet
  for (let c = 0; c < owner.length; c++) if (owner[c] === civ.id) owner[c] = heir && left.length > 0 ? heir.id : 0
  w.planet.ownerStale = true

  const fate = left.length === 0 ? 'It had no settlements left.'
    : `${listing(left.map((s) => s.name))}, ${plural(people, 'person', 'people')} in all, ${heir ? `came under the ${polity(heir)}` : 'became independent'}.`
  const event = ctx.emit({
    type: heir ? 'civ_merged' : 'civ_collapsed',
    importance: ['kingdom', 'state', 'empire', 'federation'].includes(civ.kind) || peakPopulation(civ) >= 500 ? 4 : 3,
    title: heir ? `${civ.name} became part of ${heir.name}` : `The ${polity(civ)} came to an end`,
    description: `The ${polity(civ)} ended after ${plural(years, 'year')}. ${fate}${vassals.length ? ` ${listing(vassals.map((v) => v.name))} ${heir ? `now ${vassals.length === 1 ? 'owes' : 'owe'} tribute to ${heir.name}` : 'no longer paid tribute'}.` : ''}`,
    cause, causes, cell: w.settlements.get(civ.capitalId)?.cell, people: [civ.leaderId], settlements: left.map((s) => s.id), civs: [civ.id, heir?.id ?? 0],
    data: { years, population: people, kind: kindName(civ.kind) },
  })
  closeReign(ctx, civ, heir)
  endObligations(ctx, civ, vassals, heir)
  const map = civ.mapId
  civ.mapId = 0
  civ.population = 0
  civ.area = 0
  dropMap(w, map)
  return event
}

function closeReign(ctx: SimContext, civ: Civ, heir: Civ | undefined): void {
  const reign = civ.leaders[civ.leaders.length - 1]
  if (reign && reign.toTick < 0) {
    reign.toTick = ctx.tick
    reign.end = heir ? `${civ.name} became part of ${heir.name}` : `${civ.name} came to an end`
  }
  const p = ctx.w.people, row = p.row(civ.leaderId)
  if (row >= 0 && !ctx.civs().some((c) => c.leaderId === civ.leaderId)) p.flags[row]! &= ~FLAG.leader
  civ.leaderId = 0
}

/** Wars, treaties, relations and tribute that named the ended civ. */
function endObligations(ctx: SimContext, civ: Civ, vassals: Civ[], heir: Civ | undefined): void {
  const { w } = ctx
  for (const war of w.wars.filter((x) => x.endTick < 0)) {
    const side = war.attackers.includes(civ.id) ? war.attackers : war.defenders.includes(civ.id) ? war.defenders : null
    if (!side) continue
    if (side.length === 1) endWar(ctx, war, `${civ.name} ceased to exist`)
    else side.splice(side.indexOf(civ.id), 1)
  }
  for (const t of w.treaties) {
    if (t.endedTick >= 0 || !t.members.includes(civ.id)) continue
    if (t.members.length <= 2) t.endedTick = ctx.tick
    else t.members.splice(t.members.indexOf(civ.id), 1)
  }
  for (const r of w.relations.filter((x) => x.a === civ.id || x.b === civ.id)) w.relations.remove(r.id)
  civ.overlordId = 0
  for (const v of vassals) v.overlordId = heir && heir.id !== v.id && heir.overlordId === 0 ? heir.id : 0
}

/** Makes one civ pay tribute to another (0 frees it), keeping treaties and the one-level hierarchy consistent. */
export function setOverlord(ctx: SimContext, vassal: Civ, overlordId: number, cause: string, causes: number[] = []): void {
  const { w } = ctx
  let overlord = overlordId === vassal.id ? undefined : livingCiv(w, overlordId)
  if (overlord && overlord.overlordId !== vassal.id) overlord = livingCiv(w, overlord.overlordId) ?? overlord
  const former = livingCiv(w, vassal.overlordId)
  if (vassal.overlordId === (overlord?.id ?? 0)) return
  vassal.overlordId = overlord?.id ?? 0
  for (const t of w.treaties) if (former && t.kind === 'vassalage' && t.endedTick < 0 && t.members.includes(vassal.id) && t.members.includes(former.id)) t.endedTick = ctx.tick
  if (overlord) {
    if (overlord.overlordId === vassal.id) overlord.overlordId = 0
    for (const c of ctx.civs()) if (c.overlordId === vassal.id) c.overlordId = overlord.id
    signTreaty(ctx, 'vassalage', [overlord.id, vassal.id], 60, [`${vassal.name} pays yearly tribute to ${overlord.name}`, `${overlord.name} protects ${vassal.name}`], cause, causes)
  } else if (former) {
    ctx.emit({
      type: 'treaty', importance: 2, title: `${vassal.name} stopped paying tribute to ${former.name}`,
      description: `The ${polity(vassal)}, ${fmt(vassal.population)} people, no longer recognises the ${polity(former)} as its overlord.`,
      cause, causes, civs: [vassal.id, former.id], settlements: [vassal.capitalId], cell: w.settlements.get(vassal.capitalId)?.cell,
    })
  }
}
