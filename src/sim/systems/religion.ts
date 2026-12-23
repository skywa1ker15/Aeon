import { BUILDINGS, FLAG, MODS, N_NEEDS, N_SKILLS, NEEDS, OCCUPATIONS, PERSONALITY, SKILLS, WATER_NONE } from '../constants.ts'
import { clamp01, rateToChance } from '../core/dmath.ts'
import { distanceKm } from '../core/geo.ts'
import type { Civ, Religion, Settlement, SimContext, System, World } from '../types.ts'
import { adjustOpinion, relationOf } from './diplomacy.ts'
import { sendStock, takeStock } from './economy.ts'
import { placeName } from './language.ts'
import { hasTech } from './technology.ts'
import { BASE, convert, faithShares, religiousAffinity, religiousUnity } from './religion/faith.ts'
import { cap, faith, institutionName, mythOf } from './religion/lore.ts'
import { blend, people, priestCount, prophecy, schism, sendMissionary, troubleOf, yearOf, years } from './religion/movements.ts'
import { collectDues, countPilgrims, pilgrimage, pilgrimReach, sendRelief } from './religion/practice.ts'
import { axis, domainsOf, MYTHIC, survey } from './religion/surroundings.ts'

export { createReligion, religiousAffinity, religiousUnity } from './religion/faith.ts'

const BELONGING = NEEDS.indexOf('belonging')
const RITUAL = SKILLS.indexOf('ritual'), LEADERSHIP = SKILLS.indexOf('leadership')
const LITERACY = MODS.indexOf('literacy')
const PRIEST = OCCUPATIONS.indexOf('priest')
const SHRINE = BUILDINGS.indexOf('shrine'), TEMPLE = BUILDINGS.indexOf('temple')
const [CURIOSITY, CAUTION, SOCIABILITY, EMPATHY, PERSISTENCE, ADAPTABILITY] = (['curiosity', 'caution', 'sociability', 'empathy', 'persistence', 'adaptability'] as const).map((x) => PERSONALITY.indexOf(x))

/** Each settlement is served once a year, a quarter of them per season; faiths and states get one season each. */
export const religionSystem: System = {
  name: 'religion',
  run(ctx) {
    const phase = ctx.tick & 3
    if (phase === 0) tendFaiths(ctx)
    const abroad = influenceByTrade(ctx, phase)
    const places = ctx.settlements()
    for (const s of places) if ((s.id & 3) === phase) servePlace(ctx, s, abroad.get(s.id) ?? [])
    if (phase === 1) for (const r of living(ctx.w)) schism(ctx, r, places.filter((s) => s.religionId === r.id))
    if (phase === 2) stateFaiths(ctx)
    for (const r of living(ctx.w)) if (r.institution) sendRelief(ctx, r, places.filter((s) => s.religionId === r.id))
    census(ctx.w)
    if (phase === 3) endForgotten(ctx)
  },
  handlers: { 'religion:oppression': oppress },
}

/** Seasons for which forbidden rites go on driving people out. */
const BAN_LASTS = 8
/** Reasons to leave are cleared every season and settlements acts on them before faiths do, so a ban makes itself felt at the start of each coming season. */
function oppress(ctx: SimContext, payload: Record<string, unknown>): void {
  const s = ctx.w.settlements.get(Number(payload['settlementId'])), left = Number(payload['seasons'])
  if (!s || s.endedTick >= 0 || s.civId !== payload['civId']) return
  const push = ctx.signals.pushFactors.get(s.id) ?? { hunger: 0, danger: 0, crowding: 0, oppression: 0, eventId: 0 }
  push.oppression += Number(payload['oppression'])
  push.eventId ||= Number(payload['eventId'])
  ctx.signals.pushFactors.set(s.id, push)
  if (left > 1) ctx.schedule(ctx.tick + 1, 'religion:oppression', { ...payload, seasons: left - 1 }, 10)
}

const living = (w: World): Religion[] => w.religions.filter((r) => r.endedTick < 0)
const official = (c: Civ): boolean => c.government.kind === 'theocracy' || c.laws.some((l) => l.law === 'state_religion')
const guaranteed = (c: Civ): boolean => c.laws.some((l) => l.law === 'religious_freedom')

/** Places of worship a settlement still lacks for its leading faith. Settlements weighs it when builders choose what to raise. */
export function templesWanted(w: World, s: Settlement): number {
  const r = w.religions.get(s.religionId)
  if (!r || r.endedTick >= 0 || s.population < 20) return 0
  const wanted = Math.max(r.zeal > 0.2 ? 1 : 0, Math.floor((s.population * (0.3 + r.zeal) * (0.4 + r.hierarchy)) / 90))
  return Math.max(0, wanted - s.buildings[SHRINE] - s.buildings[TEMPLE])
}

// ───────────────────────── counting
/** Followers are counted from the people themselves, every season. */
function census(w: World): void {
  const n = new Uint32Array(w.religions.nextId)
  const p = w.people
  for (let r = 0; r < p.count; r++) if (!p.dead[r]) n[p.religion[r]]++
  for (const r of w.religions) {
    r.adherents = n[r.id]
    if (r.adherents > (r.peakAdherents ?? 0)) r.peakAdherents = r.adherents
    if (r.adherents > 0 && r.endedTick >= 0) r.endedTick = -1
  }
}

function endForgotten(ctx: SimContext): void {
  const { w } = ctx
  for (const r of living(w)) {
    if (r.adherents > 0 || ctx.tick - r.foundedTick < 4) continue
    r.endedTick = ctx.tick
    r.leaderId = 0
    const seat = w.settlements.get(r.seatId ?? 0)
    const heir = w.religions.get(seat?.religionId ?? 0)
    const peak = r.peakAdherents ?? 0
    if (!peak) continue
    ctx.emit({
      type: 'religion_ended', importance: peak >= 400 ? 3 : peak >= 60 ? 2 : 1, cell: seat?.cell ?? r.sacredCells[0]?.cell ?? -1, settlements: seat ? [seat.id] : [], civs: seat ? [seat.civId] : [],
      title: `${cap(faith(r))} lost its last follower`,
      description: `${cap(faith(r))} was kept for ${years(yearOf(ctx.tick - r.foundedTick))} and had ${people(peak)} at its height. Nobody alive practises it.`,
      cause: !seat ? 'Its last followers died or took up other beliefs'
        : seat.endedTick >= 0 ? `${seat.name}, where it was centred, was abandoned in year ${yearOf(seat.endedTick)}`
          : heir && heir.id !== r.id ? `The people of ${seat.name}, where it was centred, had turned to ${faith(heir)}` : `Its last followers in ${seat.name} died without passing it on`,
      causes: [r.eventId ?? 0, heir?.eventId ?? 0], data: { religionId: r.id, peakFollowers: peak },
    })
  }
}

// ───────────────────────── one settlement, once a year
/** A reason people here might take up faith `id`: `pull` is comparable to a share of neighbours who follow it. */
interface Influence { id: number; pull: number; how: string }

function influenceByTrade(ctx: SimContext, phase: number): Map<number, Influence[]> {
  const out = new Map<number, Influence[]>()
  const { w } = ctx
  const add = (toId: number, fromId: number, volume: number): void => {
    if ((toId & 3) !== phase) return
    const to = w.settlements.get(toId), from = w.settlements.get(fromId)
    if (!to || !from || from.endedTick >= 0 || !from.religionId || from.religionId === to.religionId) return
    const list = out.get(toId) ?? []
    list.push({ id: from.religionId, pull: (0.14 * volume) / (volume + 30 + to.population * 0.5), how: `traders from ${from.name} had brought it with their goods` })
    out.set(toId, list)
  }
  for (const t of w.tradeRoutes) if (t.closedTick < 0 && !t.blockedBy) { add(t.to, t.from, t.volume); add(t.from, t.to, t.volume) }
  return out
}

/** 0..1: how far learning replaces the explanations faith used to give. */
function sciencePull(s: Settlement): number {
  return (hasTech(s, 'philosophy') ? 0.06 : 0) + (hasTech(s, 'printing') ? 0.08 : 0) + (hasTech(s, 'scientific_method') ? 0.3 : 0) + (hasTech(s, 'germ_theory') ? 0.1 : 0) + (hasTech(s, 'evolutionary_biology') ? 0.26 : 0) + (hasTech(s, 'computing') ? 0.2 : 0)
}

function servePlace(ctx: SimContext, s: Settlement, influences: Influence[]): void {
  const rows = ctx.residents(s.id)
  if (!rows.length) return
  const { w } = ctx
  const p = w.people
  const ids: number[] = [], heads: number[] = [], clergy: number[] = []
  let stress = 0
  for (const r of rows) {
    let i = ids.indexOf(p.religion[r])
    if (i < 0) { i = ids.push(p.religion[r]) - 1; heads.push(0); clergy.push(0) }
    heads[i]++
    if (p.flags[r] & FLAG.clergy) clergy[i]++
    stress += p.stress[r]
  }
  const hardship = clamp01((ctx.signals.hardship.has(s.id) ? 0.45 : 0) + Math.min(0.3, s.hungerSeasons * 0.08) + Math.max(0, stress / rows.length - 0.4) + s.unrest * 0.25)

  // Rulers and occupiers recommend their own faith.
  const civ = w.civs.get(s.civId), holder = w.civs.get(s.occupierId)
  const rulersFaith = w.religions.get(civ?.religionId ?? 0)
  // A temple council paid by the state sends its own preachers.
  const council = civ?.institutions.find((i) => i.kind === 'church')
  if (civ && rulersFaith) influences.push({ id: rulersFaith.id, pull: (official(civ) ? 0.1 + 0.2 * rulersFaith.zeal : 0.03) + 0.06 * (council?.strength ?? 0), how: `${civ.name} ${official(civ) ? 'had made it the faith of the state' : council ? `paid the ${council.name} to teach it` : 'was led by its followers'}` })
  if (holder?.religionId) influences.push({ id: holder.religionId, pull: 0.12, how: `${holder.name} held ${s.name} by force and favoured those who prayed as it did` })

  exchange(ctx, s, rows, ids, heads, clergy, influences, hardship)
  rank(ctx, s, rows, ids, heads, clergy, influences)
  ordain(ctx, rows, ids, heads, clergy)
  worship(ctx, s, rows, ids, heads, clergy, civ)

  const lead = ids.indexOf(s.religionId)
  const second = ids.reduce((m, id, i) => (id > 0 && i !== lead && (m < 0 || heads[i] > heads[m]) ? i : m), -1)
  if (lead >= 0 && second >= 0 && heads[second] >= rows.length * 0.22 && blend(ctx, s, rows, ids[lead], ids[second])) return
  prophecy(ctx, s, rows, hardship)
}

/** Children follow their parents; adults are drawn by neighbours, spouses, priests, trade and rulers, and by learning away from all of them. */
function exchange(ctx: SimContext, s: Settlement, rows: number[], ids: number[], heads: number[], clergy: number[], influences: Influence[], hardship: number): void {
  const { w } = ctx
  const p = w.people
  const rng = ctx.rng(`religion:exchange:${s.id}`)
  const change = (r: number, i: number, to: number): void => {
    if (p.flags[r] & FLAG.clergy) clergy[i]--
    convert(ctx, r, ids[to], w.religions.get(ids[to])?.eventId ?? 0)
    heads[i]--
    heads[to]++
  }
  for (const f of influences) if (!ids.includes(f.id)) { ids.push(f.id); heads.push(0); clergy.push(0) }
  const science = sciencePull(s)
  if (science > 0 && !ids.includes(0)) { ids.push(0); heads.push(0); clergy.push(0) }
  const mixed = heads.filter((n) => n > 0).length > 1
  if (ids.length < 2) return

  const zeal = ids.map((id) => w.religions.get(id)?.zeal ?? 0.1)
  const leaders = ids.map((id) => w.religions.get(id)?.leaderId ?? 0)
  const pull = ids.map((id, i) => {
    if (id === 0) return (heads[i] / rows.length) * 0.5
    const r = w.religions.get(id)!
    const reach = r.kind === 'monotheism' || r.kind === 'dualism' ? 0.2 : r.kind === 'philosophy' ? 0.25 * s.mods[LITERACY] : 0
    const outside = influences.reduce((sum, f) => (f.id === id ? sum + f.pull : sum), 0)
    return (heads[i] / rows.length + 0.05 * Math.min(4, clergy[i]) + outside) * (0.6 + 0.7 * r.zeal + reach + (r.zeal > 0.55 ? 0.5 * hardship : 0))
  })
  const total = pull.reduce((a, b) => a + b, 0)
  const drift = 0.025 * w.config.rates.culturalDrift
  const parted: number[] = new Array(ids.length)
  const learning = 0.014 * science * (0.4 + s.prosperity) * (1 - hardship)
  // Nobody can be likelier to change than this, so most people are settled by one comparison.
  const ceiling = (drift * (2.6 + 0.5 * hardship) * (total + 0.8) + 1.5 * learning) / (0.4 + Math.min(...zeal))
  for (const r of rows) {
    const i = ids.indexOf(p.religion[r])
    if (p.ageYears(r, ctx.tick) < 14) {
      if (!mixed) continue
      const m = p.row(p.mother[r]), f = p.row(p.father[r])
      const guide = m >= 0 && p.settlement[m] === s.id ? m : f >= 0 && p.settlement[f] === s.id ? f : -1
      const to = guide >= 0 ? ids.indexOf(p.religion[guide]) : i
      if (to >= 0 && to !== i) change(r, i, to)
      continue
    }
    const luck = rng.next()
    if (luck >= ceiling) continue
    const open = Math.max(0.2, 0.7 + (p.person(r, ADAPTABILITY) + p.person(r, CURIOSITY) - p.person(r, PERSISTENCE) - p.person(r, CAUTION)) / 400 + 0.6 * p.stress[r] + 0.5 * hardship)
    const hold = (0.4 + zeal[i]) * (p.id[r] === leaders[i] ? 30 : p.flags[r] & FLAG.clergy ? 6 : 1)
    const mate = p.spouse[r] ? p.row(p.spouse[r]) : -1
    const mates = mate >= 0 ? ids.indexOf(p.religion[mate]) : -1
    const home = mates >= 0 && mates !== i ? 0.8 : 0
    const leave = ids[i] === 0 ? 0 : learning * (p.flags[r] & FLAG.literate ? 1.5 : 0.35)
    if (luck >= (drift * open * (total - pull[i] + home) + leave) / hold) continue
    for (let k = 0; k < ids.length; k++) parted[k] = k === i ? 0 : drift * open * (pull[k] + (k === mates ? home : 0)) + (ids[k] === 0 ? leave : 0)
    const to = rng.weighted(parted)
    if (to >= 0) change(r, i, to)
  }
}

/** Keeps the settlement's leading faith right and records when it changes. */
function rank(ctx: SimContext, s: Settlement, rows: number[], ids: number[], heads: number[], clergy: number[], influences: Influence[]): void {
  const { w } = ctx
  const best = ids.reduce((m, id, i) => (id > 0 && heads[i] > 0 && (m < 0 || heads[i] > heads[m]) ? i : m), -1)
  const was = ids.indexOf(s.religionId)
  const before = w.religions.get(s.religionId)
  if (best < 0) { s.religionId = 0; return }
  if (best === was || (was >= 0 && heads[best] < heads[was] * 1.1 + 1)) return
  s.religionId = ids[best]
  const now = w.religions.must(ids[best])
  // The turn of a village shows in its own record; that of a town, or the first in its realm, is news.
  const alone = !ctx.settlements().some((o) => o !== s && o.civId === s.civId && o.religionId === now.id)
  if (rows.length < (alone ? 40 : 250) || !before || heads[best] < rows.length * 0.45) return
  const reason = influences.filter((f) => f.id === now.id).sort((a, b) => b.pull - a.pull)[0]
  ctx.emit({
    type: 'religion_spread', importance: rows.length >= 250 ? 2 : 1, cell: s.cell, settlements: [s.id], civs: [s.civId], key: `faith:lead:${s.id}`, keyYears: 60,
    title: `${s.name} turned to ${faith(now)}`,
    description: `${heads[best]} of the ${rows.length} people of ${s.name} now follow ${faith(now)}; ${was >= 0 && heads[was] ? `${heads[was]} still keep` : 'no one keeps'} to ${faith(before)}.`,
    cause: reason ? `${cap(reason.how)}${clergy[best] ? `, and it had ${priestCount(clergy[best])} there` : ''}`
      : clergy[best] ? `It had ${priestCount(clergy[best])} there, and neighbours and spouses joined one after another` : 'Newcomers and marriages had brought it into more and more households',
    causes: [now.eventId ?? 0], data: { religionId: now.id, followers: heads[best], previousReligionId: before.id },
  })
}

/** Priests that a number of followers can call on. A governing body that appoints them finds and keeps half as many again. */
const clergyFor = (r: Religion, followers: number): number => Math.max(1, Math.floor((followers * (r.institution ? 1.5 : 1)) / (130 - 80 * r.hierarchy)))
/** Priests are residents. One may be ordained per faith and year when followers go unserved. */
function ordain(ctx: SimContext, rows: number[], ids: number[], heads: number[], clergy: number[]): void {
  const p = ctx.w.people
  for (let i = 0; i < ids.length; i++) {
    const r = ctx.w.religions.get(ids[i])
    if (!r || heads[i] < 12 || clergy[i] >= clergyFor(r, heads[i])) continue
    let best = -1, top = 0
    for (const row of rows) {
      if (p.religion[row] !== r.id || p.flags[row] & (FLAG.clergy | FLAG.soldier | FLAG.captive) || p.ageYears(row, ctx.tick) < 20) continue
      const v = p.skills[row * N_SKILLS + RITUAL] + (p.person(row, EMPATHY) + p.person(row, SOCIABILITY)) / 4 + (p.occupation[row] === PRIEST ? 150 : 0)
      if (v > top) { top = v; best = row }
    }
    if (best < 0) continue
    p.flags[best] |= FLAG.clergy
    clergy[i]++
  }
}

/** Shared rites give belonging and calm; so does a feast, when there is food for one. Outsiders under a harsh faith feel the opposite. */
function worship(ctx: SimContext, s: Settlement, rows: number[], ids: number[], heads: number[], clergy: number[], civ: Civ | undefined): void {
  const { w } = ctx
  const p = w.people
  const r = w.religions.get(s.religionId)
  if (!r) return
  const lead = ids.indexOf(r.id)
  const share = heads[lead] / rows.length
  const strength = clamp01(r.zeal * share * (0.45 + (clergy[lead] ? 0.35 : 0) + (s.buildings[TEMPLE] ? 0.4 : s.buildings[SHRINE] ? 0.2 : 0)))
  const rng = ctx.rng(`religion:feast:${s.id}`)
  const feast = clergy[lead] > 0 && heads[lead] >= 20 && s.foodSecurity > 1.15 && rng.chance(0.25 + 0.5 * r.zeal)
  if (feast) takeStock(ctx, s, 'food', heads[lead] * 0.12)
  if (r.institution && (s.buildings[TEMPLE] || s.buildings[SHRINE])) collectDues(ctx, r, rows)
  const journey = pilgrimage(ctx, s, r)
  let pilgrims = 0
  const calm = 0.1 * strength + (feast ? 0.04 : 0), warmth = Math.round(45 * strength + (feast ? 12 : 0))
  const harsh = share > 0.5 && !(civ && guaranteed(civ)) ? Math.max(0, r.zeal * (1 - r.tolerance) - 0.3) : 0
  for (const row of rows) {
    const at = row * N_NEEDS + BELONGING
    if (p.religion[row] === r.id) {
      p.needs[at] = Math.min(255, p.needs[at] + warmth)
      p.stress[row] = Math.max(0, p.stress[row] - calm)
      if (feast && rng.chance(0.08)) p.remember(row, 'festival', 24, ctx.tick)
      if (journey && rng.chance(journey.share) && p.health[row] > 0.5 && p.ageYears(row, ctx.tick) >= 10) {
        pilgrims++
        p.needs[at] = Math.min(255, p.needs[at] + 20)
        p.stress[row] = Math.max(0, p.stress[row] - 0.05)
      }
    } else if (harsh > 0) {
      p.needs[at] = Math.max(0, p.needs[at] - Math.round(60 * harsh))
      p.stress[row] = Math.min(1, p.stress[row] + 0.12 * harsh)
    }
  }
  if (journey && pilgrims) {
    journey.site.arriving = (journey.site.arriving ?? 0) + pilgrims
    // Each brings a gift of food to the people beside the holy place.
    if (journey.host) sendStock(ctx, s, journey.host, 'food', 0.1 * pilgrims)
  }
  // One feast at a time makes news: culture records its own festivals too.
  if (feast && heads[lead] >= 80 && !w.history.recent.some((e) => e.type === 'festival' && ctx.tick - e.tick <= 8 && e.settlements.includes(s.id))) {
    const god = r.deities.length ? rng.pick(r.deities) : undefined
    ctx.emit({
      type: 'festival', importance: 1, cell: s.cell, settlements: [s.id], civs: [s.civId], key: `faith:feast:${r.id}`, keyYears: 80,
      title: `${s.name} held a feast ${god ? `for ${god.name}` : `of ${faith(r)}`}`, description: `${cap(people(heads[lead]))} of ${faith(r)} ate together in ${s.name}. ${r.rituals.length ? rng.pick(r.rituals) : ''}`.trim(),
      cause: `The stores of ${s.name} held ${Math.round(s.foodSecurity * 100)}% of what the coming year needed`, causes: [r.eventId ?? 0], data: { religionId: r.id, followers: heads[lead] },
    })
  }
}

// ───────────────────────── the faiths themselves, once a year
function tendFaiths(ctx: SimContext): void {
  const { w } = ctx
  const p = w.people
  const places = ctx.settlements()
  const clergy = new Map<number, number[]>()
  for (let r = 0; r < p.count; r++) {
    if (p.dead[r] || !(p.flags[r] & FLAG.clergy)) continue
    const list = clergy.get(p.religion[r])
    if (list) list.push(r)
    else clergy.set(p.religion[r], [r])
  }
  for (const r of living(w)) {
    const own = places.filter((s) => s.religionId === r.id)
    const priests = clergy.get(r.id) ?? []
    lead(ctx, r, priests)
    mature(ctx, r, own)
    organise(ctx, r)
    countPilgrims(ctx, r)
    if (priests.length) sendMissionary(ctx, r, priests, places)
  }
  rememberYear(ctx)
}

/** An organised faith is led by one of its priests; a young one by its founder. */
function lead(ctx: SimContext, r: Religion, priests: number[]): void {
  const { w } = ctx
  const p = w.people
  const head = p.row(r.leaderId)
  const seated = head >= 0 && !p.dead[head] && p.religion[head] === r.id
  if (!seated) {
    const former = r.leaderId
    r.leaderId = 0
    if (r.hierarchy >= 0.35 && r.adherents >= 40 && priests.length) {
      let best = priests[0], top = -1
      for (const row of priests) {
        const v = p.skills[row * N_SKILLS + RITUAL] + p.skills[row * N_SKILLS + LEADERSHIP] + 100 * p.status[row] + 5 * p.fame[row] + (p.settlement[row] === r.seatId ? 40 : 0)
        if (v > top) { top = v; best = row }
      }
      r.leaderId = p.id[best]
      p.fame[best] += r.adherents / 400
      const s = w.settlements.get(p.settlement[best])
      if (r.adherents >= 150 && s) ctx.emit({
        type: 'leader_change', importance: 1, cell: s.cell, people: [r.leaderId, former], settlements: [s.id], civs: [s.civId], key: `faith:head:${r.id}`, keyYears: 15,
        title: `${p.fullName(best)} became head of ${faith(r)}`, description: `${p.fullName(best)} of ${s.name}, aged ${Math.floor(p.ageYears(best, ctx.tick))}, was ${priests.length === 1 ? 'its only priest and took charge of' : `chosen from ${priests.length} priests to lead`} ${r.adherents} followers${r.institution ? ` through the ${r.institution}` : ''}.`,
        cause: former ? head >= 0 && !p.dead[head] ? 'The previous head had left the faith' : 'The previous head had died' : 'The faith had grown too large to go without one', causes: [r.eventId ?? 0], data: { religionId: r.id },
      })
    }
  }
  const row = p.row(r.leaderId)
  if (row >= 0) r.seatId = p.settlement[row]
}

/** Zeal rises with trouble and youth and falls with comfort and learning; large faiths grow clergy and rules. */
function mature(ctx: SimContext, r: Religion, own: Settlement[]): void {
  const { w } = ctx
  let n = 0, trouble = 0, science = 0
  for (const s of own) {
    n += s.population
    trouble += s.population * Math.min(1, (s.hungerSeasons > 0 ? 0.5 : 0) + s.unrest * 0.5 + (s.besiegedBy ? 0.4 : 0))
    science += s.population * sciencePull(s)
  }
  if (!n) return
  // The seat follows the people when no leader holds it.
  const seat = w.settlements.get(r.seatId ?? 0)
  if (!r.leaderId && (!seat || seat.endedTick >= 0 || seat.religionId !== r.id)) r.seatId = own.reduce((a, b) => (b.population > a.population ? b : a)).id
  const axes = w.cultures.get(w.settlements.get(r.seatId ?? 0)?.cultureId ?? 0)?.axes
  const youth = Math.max(0, 1 - (ctx.tick - r.foundedTick) / 480)
  const [fervour, openness, order] = BASE[r.kind]
  const pace = 0.02 * w.config.rates.culturalDrift
  r.zeal = clamp01(r.zeal + (fervour - 0.2 + 0.4 * axis(axes, 'spirituality') + 0.3 * (trouble / n) + 0.2 * youth - 0.4 * (science / n) - r.zeal) * pace)
  r.tolerance = clamp01(r.tolerance + (openness - 0.2 + 0.4 * axis(axes, 'openness') + 0.35 * (science / n) - 0.15 * (trouble / n) - r.tolerance) * pace * 0.3)
  r.hierarchy = clamp01(r.hierarchy + (Math.min(0.9, order * 0.8 + r.adherents / 1500) - r.hierarchy) * pace * 0.3)
}

function organise(ctx: SimContext, r: Religion): void {
  const { w } = ctx
  const seat = w.settlements.get(r.seatId ?? 0)
  if (r.institution && (r.adherents < 25 || r.hierarchy < 0.18)) {
    const few = r.adherents < 25
    ctx.emit({
      type: 'religious_movement', importance: 1, cell: seat?.cell ?? -1, settlements: seat ? [seat.id] : [], civs: seat ? [seat.civId] : [], key: `faith:dissolved:${r.id}`, keyYears: 40,
      title: `The ${r.institution} was given up`, description: `${cap(faith(r))} no longer has a governing body. Nobody collects its dues, appoints more priests or sends food between its places.`,
      cause: few ? `Only ${people(r.adherents)} ${r.adherents === 1 ? 'was' : 'were'} left to keep it` : `Followers of ${faith(r)} had stopped accepting orders from ranked priests`, causes: [r.eventId ?? 0], data: { religionId: r.id, followers: r.adherents },
    })
    r.institution = ''
  }
  if (r.institution || !seat || !r.leaderId || r.hierarchy < 0.4 || r.adherents < 100) return
  r.institution = institutionName(ctx.rng(`religion:institution:${r.id}`), r, seat.name, seat.buildings[TEMPLE] > 0)
  const head = w.people.row(r.leaderId)
  ctx.emit({
    type: 'religious_movement', importance: 2, cell: seat.cell, people: [r.leaderId], settlements: [seat.id], civs: [seat.civId], key: `faith:institution:${r.id}`, keyYears: 150,
    title: `${cap(faith(r))} set up the ${r.institution}`, description: `${head >= 0 ? `Under ${w.people.fullName(head)}, the` : 'The'} ${r.institution} began to appoint priests for ${r.adherents} followers, to collect dues for the priests and the poor, and to send food to hungry places of the faith.`,
    cause: `${cap(faith(r))} had grown to ${r.adherents} followers and needed one place to answer to`, causes: [r.eventId ?? 0], data: { religionId: r.id, followers: r.adherents },
  })
}

/** What happened in the past year may enter the stories, and the ground it happened on may become holy. */
function rememberYear(ctx: SimContext): void {
  const { w } = ctx
  const { recent } = w.history
  const told = new Set<number>()
  for (let i = recent.length - 1; i >= 0 && ctx.tick - recent[i].tick <= 4; i--) {
    const e = recent[i]
    if (e.tick === ctx.tick || e.importance < 3 || !MYTHIC.has(e.type)) continue
    const s = e.settlements.map((id) => w.settlements.get(id)).find((x) => x && x.endedTick < 0 && x.religionId > 0 && !told.has(x.religionId))
    const r = w.religions.get(s?.religionId ?? 0)
    if (!s || !r) continue
    const rng = ctx.rng(`religion:myth:${r.id}:${e.id}`)
    if (!rng.chance(0.5 / (1 + r.myths.length * 0.4))) continue
    told.add(r.id)
    const here = survey(w, s.cell)
    const domains = domainsOf(here, w.cultures.get(s.cultureId)?.axes, rng)
    // The founding story stays; later ones are gradually replaced.
    if (r.myths.length >= 8) r.myths.splice(1, 1)
    r.myths.push(mythOf(rng, r.deities, here, domains[0], e))
    ctx.consequence(e.id, `${cap(faith(r))} took it into its stories.`)
    const cell = e.cell >= 0 ? e.cell : s.cell
    if (r.sacredCells.length >= 7 || w.planet.water[cell] !== WATER_NONE || r.sacredCells.some((x) => x.cell === cell) || !rng.chance(0.35)) continue
    const name = `${cap(placeName(w, s.languageId, rng, 'settlement'))} ${rng.pick(['Stones', 'Field', 'Mound', 'Marker'])}`
    const km = distanceKm(w.planet, s.cell, cell)
    r.sacredCells.push({ cell, name, why: `Where “${e.title}” happened in year ${yearOf(e.tick)}.` })
    ctx.emit({
      type: 'sacred_site', importance: 1, cell, settlements: [s.id], civs: [s.civId], key: `faith:site:${r.id}`, keyYears: 30,
      title: `${name} became holy to ${faith(r)}`, description: `Followers of ${faith(r)} from ${s.name} marked the ground ${km < 5 ? 'beside their homes' : `${Math.round(km)} km away`}${km < pilgrimReach(s) ? ' and began to visit it every year' : ', too far for most of them to visit'}.`,
      cause: `“${e.title}” had happened there`, causes: [e.id], data: { religionId: r.id },
    })
  }
}

// ───────────────────────── faith and state
/** Keeps each civ's faith in line with its people, and lets a creed that is law act on legitimacy, minorities and rivals. */
function stateFaiths(ctx: SimContext): void {
  const { w } = ctx
  const year = ctx.tick >> 2
  for (const c of ctx.civs()) {
    const shares = faithShares(ctx, c)
    const top = shares.find((x) => x.id > 0)
    const state = official(c)
    const now = w.religions.get(c.religionId)
    const held = shares.find((x) => x.id > 0 && x.id === c.religionId)?.share ?? 0
    // A faith written into a peace stays that of the state as long as the terms bind it.
    const forced = c.imposed?.religionId === c.religionId && now?.endedTick === -1 && ctx.tick < c.imposed.untilTick + 40, bound = forced && ctx.tick < c.imposed!.untilTick
    // Without a law or such terms, a faith speaks for a state only while a good part of its people hold it.
    if (!state && !bound && (!top || top.share < COMMON_FAITH) && held < COMMON_FAITH - 0.05) { partWays(ctx, c, now, held, shares); continue }
    if (!top) continue
    const lost = !now || now.endedTick >= 0 || held === 0
    // A law binds the state to its faith until most of the people have left it.
    if (!bound && top.id !== c.religionId && (lost || top.share > held * (state ? 2 : 1.25))) {
      const next = w.religions.must(top.id)
      c.religionId = top.id
      if (state) ctx.emit({
        type: 'conversion', importance: 3, civs: [c.id], settlements: [c.capitalId], people: [c.leaderId], cell: w.settlements.get(c.capitalId)?.cell ?? -1, key: `faith:state:${c.id}`, keyYears: 20,
        title: `${c.name} adopted ${faith(next)}`, description: `The state religion of ${c.name} is now ${faith(next)}, followed by ${Math.round(top.share * 100)}% of its people.${now ? ` ${cap(faith(now))} is down to ${Math.round(held * 100)}%.` : ''}`,
        cause: forced && now ? `The peace that had forced ${faith(now)} on ${c.name} no longer bound it, and far more of its people followed ${faith(next)}` : now ? `Most people had already left ${faith(now)}, and the law required a common faith` : 'The law required a common faith, and this one had the most followers', causes: [next.eventId ?? 0], data: { religionId: next.id },
      })
    }
    const r = w.religions.must(c.religionId)
    if (!state) continue
    // A creed most people share supports the government; one that most reject undermines it.
    const g = c.government
    g.legitimacy = clamp01(g.legitimacy + (religiousUnity(ctx, c, shares) - 0.55) * 0.03 * (0.3 + r.zeal))
    if (r.tolerance < 0.38 && r.zeal > 0.45 && !guaranteed(c)) restrict(ctx, c, r, shares)
    // Holy ground in foreign hands is a standing grievance.
    if ((year + c.id) % 4 === 0) for (const site of r.sacredCells) {
      const owner = w.civs.get(w.planet.owner[site.cell])
      if (owner && owner.id !== c.id && owner.endedTick < 0 && owner.religionId !== r.id && relationOf(w, c.id, owner.id)) adjustOpinion(ctx, c.id, owner.id, -3, 4 * r.zeal, `${owner.name} holds ${site.name}, which is holy to ${faith(r)}`)
    }
  }
  // Diplomacy already weighs belief between neighbours. A creed written into law makes the difference official.
  for (const rel of w.relations) {
    if ((rel.id + year) % 4 !== 0) continue
    const a = w.civs.get(rel.a), b = w.civs.get(rel.b)
    const x = w.religions.get(a?.religionId ?? 0), y = w.religions.get(b?.religionId ?? 0)
    if (!a || !b || !x || !y || a.endedTick >= 0 || b.endedTick >= 0 || (!official(a) && !official(b))) continue
    const v = religiousAffinity(w, x.id, y.id)
    if (v < -0.15) adjustOpinion(ctx, a.id, b.id, 5 * v, -6 * v, `${(official(a) ? a : b).name} is bound by law to ${faith(official(a) ? x : y)}, which condemns ${faith(official(a) ? y : x)}`)
  }
}

/** Share of the people a faith needs before it counts as that of their state. */
const COMMON_FAITH = 0.35
/** No faith is common enough to be the state's any more. */
function partWays(ctx: SimContext, c: Civ, former: Religion | undefined, held: number, shares: { id: number; share: number }[]): void {
  c.religionId = 0
  // A new state, or one whose rulers only ever spoke for a few, never had a common faith to lose.
  if (!former || held < 0.2 || ctx.tick - c.foundedTick < 80) return
  const none = shares.find((x) => x.id === 0)?.share ?? 0, faiths = shares.filter((x) => x.id > 0 && x.share >= 0.05).length
  ctx.emit({
    type: 'conversion', importance: 2, civs: [c.id], settlements: [c.capitalId], cell: ctx.w.settlements.get(c.capitalId)?.cell ?? -1, key: `faith:none:${c.id}`, keyYears: 80,
    title: `${c.name} no longer has a common faith`, description: `${cap(faith(former))} is followed by ${Math.round(held * 100)}% of the people of ${c.name}, too few to speak for the state in its dealings with others.`,
    cause: none > 0.35 ? `${Math.round(none * 100)}% of its people had come to live without any faith` : `Its people were divided between ${faiths} faiths${none >= 0.05 ? `, and ${Math.round(none * 100)}% followed none` : ''}`,
    causes: [former.eventId ?? 0], data: { religionId: former.id },
  })
}

/** A zealous state church makes life hard for the largest minority, whose members feel it. */
function restrict(ctx: SimContext, c: Civ, r: Religion, shares: { id: number; share: number }[]): void {
  const { w } = ctx
  const p = w.people
  const other = shares.find((x) => x.id > 0 && x.id !== r.id && x.share > 0.08 && religiousAffinity(w, x.id, r.id) < 0.1)
  const minority = w.religions.get(other?.id ?? 0)
  if (!other || !minority || !ctx.rng(`religion:restrict:${c.id}`).chance(rateToChance(0.05 * w.config.rates.conflict, 1))) return
  let n = 0, where: Settlement | undefined, most = 0
  const hit: { s: Settlement; share: number }[] = []
  for (const s of w.settlements) {
    if (s.endedTick >= 0 || s.civId !== c.id) continue
    let k = 0
    for (const row of ctx.residents(s.id)) if (p.religion[row] === minority.id) { p.stress[row] = Math.min(1, p.stress[row] + 0.15); k++ }
    n += k
    if (k > 0) hit.push({ s, share: k / Math.max(1, s.population) })
    if (k > most) { most = k; where = s }
  }
  const trouble = where ? troubleOf(ctx, where) : undefined
  const eventId = ctx.emit({
    type: 'law', importance: 2, civs: [c.id], settlements: [where?.id ?? 0], people: [c.leaderId, r.leaderId], cell: where?.cell ?? -1, key: `faith:restrict:${c.id}`, keyYears: 40,
    title: `${c.name} restricted ${faith(minority)}`, description: `Public rites of ${faith(minority)} were forbidden in ${c.name}. It affected ${people(n)}, ${most} of them in ${where?.name}.`,
    cause: `${cap(faith(r))} was the state religion, and ${Math.round(other.share * 100)}% of the people followed ${faith(minority)} instead${trouble ? `; “${trouble.title}” was blamed on them` : ''}`,
    causes: [r.eventId ?? 0, minority.eventId ?? 0, trouble?.id ?? 0], consequences: [`${cap(people(n))} came under pressure to give up their rites.`], data: { religionId: minority.id, stateReligionId: r.id, affected: n },
  })
  for (const { s, share } of hit) if (share >= 0.05) ctx.schedule(ctx.tick + 1, 'religion:oppression', { settlementId: s.id, civId: c.id, oppression: r.zeal * (0.2 + 0.8 * share), eventId, seasons: BAN_LASTS }, 10)
}
