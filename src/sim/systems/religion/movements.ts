/** How beliefs begin, split, reform, travel and merge. Each change is led by a real person at a real place. */
import { FLAG, N_SKILLS, OCCUPATIONS, PERSONALITY, SKILLS, TRAITS } from '../../constants.ts'
import type { EventType } from '../../constants.ts'
import { clamp01, rateToChance } from '../../core/dmath.ts'
import { distanceKm } from '../../core/geo.ts'
import type { HistoricalEvent, Religion, Settlement, SimContext, World } from '../../types.ts'
import { relationOf } from '../diplomacy.ts'
import { languageDistance } from '../language.ts'
import { convert, createReligion, related, religiousAffinity } from './faith.ts'
import { cap, faith, tenetsOf } from './lore.ts'
import { axis, domainsOf, survey } from './surroundings.ts'

const CREATIVITY = TRAITS.indexOf('creativity')
const EMPATHY = PERSONALITY.indexOf('empathy'), AMBITION = PERSONALITY.indexOf('ambition'), SOCIABILITY = PERSONALITY.indexOf('sociability'), COURAGE = PERSONALITY.indexOf('risk_tolerance')
const RITUAL = SKILLS.indexOf('ritual'), LEADERSHIP = SKILLS.indexOf('leadership')
const HARDSHIP: ReadonlySet<EventType> = new Set<EventType>([
  'famine', 'drought', 'flood', 'wildfire', 'storm', 'hurricane', 'eruption', 'earthquake', 'temperature_extreme', 'tsunami', 'blight', 'epidemic', 'pandemic', 'battle', 'siege', 'raid', 'occupation', 'economic_crisis', 'settlement_destroyed',
])
export const yearOf = (tick: number): number => Math.floor(tick / 4)
export const people = (n: number): string => (n === 1 ? '1 person' : `${n} people`)
export const priestCount = (n: number): string => (n === 0 ? 'no priest' : n === 1 ? 'one priest' : `${n} priests`)
export const years = (n: number): string => (n === 1 ? '1 year' : `${n} years`)
const eventById = (w: World, id: number): HistoricalEvent | undefined => (id > 0 ? w.history.recent.findLast((e) => e.id === id) : undefined)

/** The recorded trouble behind a settlement's present mood: this season's signal, or one from the last six years. */
export function troubleOf(ctx: SimContext, s: Settlement): HistoricalEvent | undefined {
  const now = eventById(ctx.w, ctx.signals.hardship.get(s.id) ?? 0)
  if (now) return now
  const { recent } = ctx.w.history
  for (let i = recent.length - 1; i >= 0 && ctx.tick - recent[i].tick <= 24; i--) if (HARDSHIP.has(recent[i].type) && recent[i].settlements.includes(s.id)) return recent[i]
  return undefined
}
const quote = (e: HistoricalEvent): string => `“${e.title}” (year ${yearOf(e.tick)})`
const trade = (ctx: SimContext, row: number): string => {
  const o = OCCUPATIONS[ctx.w.people.occupation[row]]
  return o === 'none' || o === 'child' ? 'resident' : o
}
const introduce = (ctx: SimContext, row: number, place: string): string => {
  const p = ctx.w.people
  return `${p.fullName(row)}, a ${Math.floor(p.ageYears(row, ctx.tick))}-year-old ${trade(ctx, row)} of ${place}`
}

/** Someone with the imagination and the drive to be listened to, or -1. */
function findProphet(ctx: SimContext, rows: number[]): number {
  const p = ctx.w.people
  let best = -1, top = 0
  for (const r of rows) {
    const age = p.ageYears(r, ctx.tick)
    if (age < 18 || age > 70) continue
    const vision = p.trait(r, CREATIVITY), drive = Math.max(p.person(r, EMPATHY), p.person(r, AMBITION))
    if (vision < 132 || drive < 145) continue
    const score = vision + drive + p.skills[r * N_SKILLS + RITUAL] / 3 + p.stress[r] * 60 + (p.flags[r] & FLAG.clergy ? 15 : 0)
    if (score > top) { top = score; best = r }
  }
  return best
}

/** Relatives, friends, then whoever is desperate or moved enough. */
function firstFollowers(ctx: SimContext, prophet: number, rows: number[], hardship: number, old: Religion | undefined): { rows: number[]; kin: number } {
  const p = ctx.w.people
  const rng = ctx.rng(`religion:followers:${p.id[prophet]}`)
  const id = p.id[prophet], mother = p.mother[prophet], father = p.father[prophet]
  const voice = 0.4 + (p.person(prophet, SOCIABILITY) + p.skills[prophet * N_SKILLS + LEADERSHIP] + p.skills[prophet * N_SKILLS + RITUAL]) / 400
  const hold = 1 - 0.55 * (old?.zeal ?? 0)
  const out = [prophet]
  let kin = 0
  for (const r of rows) {
    if (r === prophet) continue
    const related = p.spouse[r] === id || p.mother[r] === id || p.father[r] === id || p.id[r] === mother || p.id[r] === father || (mother > 0 && p.mother[r] === mother)
    let chance: number
    if (related) chance = 0.7
    else if (p.ageYears(r, ctx.tick) < 14) continue
    else if (p.affinity(r, id) >= 30) chance = 0.5
    else chance = (0.04 + 0.4 * hardship + 0.25 * p.stress[r] + (p.person(r, EMPATHY) - 128) / 700) * voice * hold
    if (p.flags[r] & FLAG.clergy) chance *= 0.15
    if (rng.chance(chance)) { out.push(r); if (related) kin++ }
  }
  return { rows: out, kin }
}

/**
 * A gifted person in a place with a reason to listen starts something: a reform of the
 * local faith, a branch of it, or a religion of its own. Hardship makes it far likelier.
 */
export function prophecy(ctx: SimContext, s: Settlement, rows: number[], hardship: number): void {
  const { w } = ctx
  const p = w.people
  const old = w.religions.get(s.religionId)
  const axes = w.cultures.get(s.cultureId)?.axes
  const rate = rows.length * 4e-6 * (1 + 14 * hardship) * (0.5 + axis(axes, 'spirituality')) * (1.3 - 0.7 * (old?.zeal ?? 0.3)) * w.config.rates.culturalDrift
  const rng = ctx.rng(`religion:prophet:${s.id}`)
  if (!rng.chance(rateToChance(rate, 1))) return
  const prophet = findProphet(ctx, rows)
  if (prophet >= 0) preach(ctx, s, prophet, rows, hardship)
}

/** The outcome of one prophet's preaching. Returns the faith that gained by it, or null when nobody listened. */
export function preach(ctx: SimContext, s: Settlement, prophet: number, rows: number[], hardship: number): Religion | null {
  const { w } = ctx
  const p = w.people
  const rng = ctx.rng(`religion:preach:${p.id[prophet]}`)
  const old = w.religions.get(p.religion[prophet]) ?? w.religions.get(s.religionId)
  const trouble = troubleOf(ctx, s)
  const id = p.id[prophet]
  const who = introduce(ctx, prophet, s.name)
  const priests = old ? rows.filter((r) => p.flags[r] & FLAG.clergy && p.religion[r] === old.id).length : 0
  const cause = trouble
    ? `${s.name} had suffered ${quote(trouble)}, and ${p.fullName(prophet)} said the old rites had failed to prevent it`
    : old
      ? `${cap(faith(old))} had ${priestCount(priests)} for the ${rows.length} people of ${s.name}, and ${p.fullName(prophet)} answered questions they had stopped asking`
      : `The ${rows.length} people of ${s.name} shared no faith, and ${p.fullName(prophet)} offered them one`
  const causes = [trouble?.id ?? 0, old?.eventId ?? 0]

  const insider = (p.flags[prophet] & FLAG.clergy) !== 0
  const settled = ctx.tick - (w.history.keys[`faith:reform:${old?.id}`] ?? -1000) > 100
  if (old && settled && old.adherents > 30 && old.hierarchy > 0.3 && rng.chance(insider ? 0.6 : 0.2)) return reform(ctx, s, prophet, old, who, cause, causes)

  const crowd = firstFollowers(ctx, prophet, rows, hardship, old)
  if (crowd.rows.length < 4) return null
  const branch = !!old && old.adherents > 20 && rng.chance(insider ? 0.75 : 0.35)
  const angry = hardship > 0.4
  const r = createReligion(w, rng.fork('new'), {
    cultureId: s.cultureId, languageId: s.languageId, cell: s.cell, founderId: id, parentId: branch ? old!.id : 0,
    temper: branch ? { zeal: clamp01(old!.zeal + 0.18), tolerance: clamp01(old!.tolerance + (angry ? -0.12 : 0.1)), hierarchy: clamp01(old!.hierarchy + (p.person(prophet, AMBITION) > p.person(prophet, EMPATHY) ? 0.08 : -0.12)) } : {},
  })
  const n = crowd.rows.length
  const about = r.deities.length ? `${r.deities[0].name} (${r.deities[0].domain})` : 'the conduct of life, naming no god'
  r.eventId = ctx.emit({
    type: branch ? 'religion_schism' : 'religion_founded', importance: n >= 60 ? 3 : 2, cell: s.cell, people: [id], settlements: [s.id], civs: [s.civId],
    title: branch ? `${p.fullName(prophet)} broke with ${faith(old!)} in ${s.name}` : `${p.fullName(prophet)} founded ${faith(r)} in ${s.name}`,
    description: `${who}, began to preach about ${about}. ${cap(people(n))} of ${rows.length} in ${s.name} joined within the year${crowd.kin ? `, ${crowd.kin} of them relatives` : ''}. They called themselves ${faith(r)}.`,
    cause, causes, consequences: old ? [`${s.name} was divided between ${faith(old)} and ${faith(r)}.`] : [], data: { religionId: r.id, followers: n },
  })
  for (const row of crowd.rows) convert(ctx, row, r.id, r.eventId)
  p.flags[prophet] |= FLAG.clergy
  p.fame[prophet] += 4 + Math.min(12, n / 12)
  p.remember(prophet, 'miracle', 70, ctx.tick, r.eventId)
  r.adherents = r.peakAdherents = n
  if (trouble) ctx.consequence(trouble.id, `${p.fullName(prophet)} founded ${faith(r)} in ${s.name}.`)
  return r
}

/** Change from within: the faith keeps its name and followers but not its habits. */
function reform(ctx: SimContext, s: Settlement, row: number, r: Religion, who: string, cause: string, causes: number[]): Religion {
  const { w } = ctx
  const p = w.people
  const rng = ctx.rng(`religion:reform:${r.id}`)
  const axes = w.cultures.get(s.cultureId)?.axes
  const plain = p.person(row, EMPATHY) >= p.person(row, AMBITION)
  const before = Math.round(r.hierarchy * 100)
  r.zeal = clamp01(r.zeal + 0.15)
  r.hierarchy = clamp01(r.hierarchy + (plain ? -0.15 : 0.12))
  r.tolerance = clamp01(r.tolerance + (plain ? 0.08 : -0.08))
  const here = survey(w, s.cell)
  const rule = tenetsOf(rng, r.kind, r.deities, r, axes, domainsOf(here, axes, rng)).slice(1).find((t) => !r.tenets.includes(t))
  const dropped = r.tenets.length > 3 ? r.tenets.splice(1, 1)[0] : ''
  if (rule) r.tenets.push(rule)
  const id = ctx.emit({
    type: 'religious_movement', importance: r.adherents >= 200 ? 3 : 2, cell: s.cell, people: [p.id[row]], settlements: [s.id], civs: [s.civId], key: `faith:reform:${r.id}`,
    title: `${p.fullName(row)} reformed ${faith(r)}`,
    description: `${who}, demanded that ${faith(r)} ${plain ? 'let ordinary followers lead the rites' : 'answer to its senior priests in every settlement'}.${rule ? ` A rule was added: “${rule}”` : ''}${dropped ? ` One was dropped: “${dropped}”` : ''}`,
    cause, causes, consequences: [`The weight of its clergy went from ${before} to ${Math.round(r.hierarchy * 100)} out of 100.`], data: { religionId: r.id, followers: r.adherents },
  })
  p.flags[row] |= FLAG.clergy
  p.fame[row] += 3
  if (id > 0) p.remember(row, 'honour', 40, ctx.tick, id)
  return r
}

/** Faiths far from their seat, or across a hostile border, go their own way. `places` are the settlements where `r` leads. */
export function schism(ctx: SimContext, r: Religion, places: Settlement[]): Religion | null {
  const { w } = ctx
  const p = w.people
  const seat = w.settlements.get(r.seatId ?? 0)
  if (!seat || places.length < 3 || r.adherents < 60 || ctx.tick - r.foundedTick < 160) return null
  let worst = 0, far: Settlement | undefined, war = 0
  const strain = new Map<number, number>()
  for (const s of places) {
    if (s.id === seat.id) continue
    let x = distanceKm(w.planet, seat.cell, s.cell) / 1500 + 0.25 * languageDistance(w, seat.languageId, s.languageId)
    if (s.civId && seat.civId && s.civId !== seat.civId) {
      const rel = relationOf(w, s.civId, seat.civId)
      x += 0.3 + (rel ? rel.tension / 250 : 0) + (rel?.atWar ? 0.8 : 0)
    }
    strain.set(s.id, x)
    if (x > worst) { worst = x; far = s; war = s.civId && seat.civId && s.civId !== seat.civId ? (relationOf(w, s.civId, seat.civId)?.atWar ?? 0) : 0 }
  }
  if (!far) return null
  const rate = 0.006 * worst * (1.2 - r.tolerance) * (0.4 + r.hierarchy) * Math.max(0.3, Math.min(2, r.adherents / 300)) * w.config.rates.culturalDrift
  const rng = ctx.rng(`religion:schism:${r.id}`)
  if (!rng.chance(rateToChance(rate, 1))) return null

  const leaving = places.filter((s) => s.id === far.id || ((strain.get(s.id) ?? 0) > worst * 0.55 && (s.civId === far.civId || distanceKm(w.planet, s.cell, far.cell) < distanceKm(w.planet, s.cell, seat.cell))))
  const rows = leaving.flatMap((s) => ctx.residents(s.id)).filter((row) => p.religion[row] === r.id)
  // The senior believer among them leads: clergy first, then standing.
  let head = -1, top = -1
  for (const row of rows) {
    if (p.ageYears(row, ctx.tick) < 20 || p.id[row] === r.leaderId) continue
    const v = (p.flags[row] & FLAG.clergy ? 2 : 0) + p.status[row] + p.skills[row * N_SKILLS + RITUAL] / 255 + p.skills[row * N_SKILLS + LEADERSHIP] / 255
    if (v > top) { top = v; head = row }
  }
  if (head < 0 || rows.length < 12) return null
  const home = w.settlements.must(p.settlement[head])
  const b = createReligion(w, rng.fork('branch'), {
    cultureId: home.cultureId, languageId: home.languageId, cell: home.cell, founderId: p.id[head], parentId: r.id,
    temper: { zeal: clamp01(r.zeal + 0.1), tolerance: clamp01(r.tolerance + (war ? -0.12 : rng.range(-0.1, 0.1))), hierarchy: clamp01(r.hierarchy + rng.range(-0.15, 0.1)) },
  })
  const joining = rows.filter((row) => row === head || rng.chance(0.88))
  const civ = w.civs.get(far.civId), seatCiv = w.civs.get(seat.civId)
  const warName = w.wars.get(war)
  const km = Math.round(distanceKm(w.planet, seat.cell, far.cell))
  const n = joining.length
  b.eventId = ctx.emit({
    type: 'religion_schism', importance: n >= 80 ? 3 : 2, cell: home.cell, people: [p.id[head], r.leaderId], settlements: [...leaving.map((s) => s.id), seat.id], civs: [far.civId, seat.civId],
    title: `${cap(faith(r))} split and ${faith(b)} was formed in ${home.name}`,
    description: `${introduce(ctx, head, home.name)}, stopped recognising ${seat.name} as the seat of ${faith(r)}. ${cap(people(n))} in ${leaving.length === 1 ? home.name : `${leaving.length} settlements`} followed. ${r.tenets.find((t) => !b.tenets.includes(t)) ? `They no longer hold that “${r.tenets.find((t) => !b.tenets.includes(t))}”` : 'Their rules stayed the same; their leaders did not.'}`,
    cause: warName && civ && seatCiv ? `${civ.name} and ${seatCiv.name} were fighting ${warName.name}, and ${far.name} would not take instruction from ${seat.name}`
      : civ && seatCiv && civ.id !== seatCiv.id ? `${far.name} belonged to ${civ.name} while the faith was led from ${seat.name} in ${seatCiv.name}, ${km} km away`
        : `${far.name} lies ${km} km from the seat in ${seat.name}, and its believers had long settled matters on their own`,
    causes: [warName?.eventId ?? 0, r.eventId ?? 0], data: { religionId: b.id, parentReligionId: r.id, followers: n },
  })
  for (const row of joining) convert(ctx, row, b.id, b.eventId)
  p.flags[head] |= FLAG.clergy
  p.fame[head] += 5
  for (const s of leaving) s.religionId = b.id
  b.adherents = b.peakAdherents = n
  return b
}

/**
 * Two easygoing faiths that share a settlement in numbers grow together. A small faith is
 * absorbed and leaves a god behind; unrelated faiths of similar size become a new one.
 */
export function blend(ctx: SimContext, s: Settlement, rows: number[], aId: number, bId: number): boolean {
  const { w } = ctx
  const p = w.people
  const x = w.religions.get(aId), y = w.religions.get(bId)
  if (!x || !y || Math.min(x.tolerance, y.tolerance) < 0.5) return false
  const [big, small] = x.adherents >= y.adherents ? [x, y] : [y, x]
  const warmth = religiousAffinity(w, aId, bId)
  const rng = ctx.rng(`religion:blend:${s.id}`)
  if (warmth < 0.1 || !rng.chance(rateToChance(0.008 * warmth * w.config.rates.culturalDrift, 1))) return false
  const both = rows.filter((r) => p.religion[r] === aId || p.religion[r] === bId)
  const cause = `${cap(faith(big))} and ${faith(small)} had shared ${s.name} without conflict, and families kept the rites of both`
  const causes = [big.eventId ?? 0, small.eventId ?? 0]
  const common = { type: 'religious_movement' as const, cell: s.cell, settlements: [s.id], civs: [s.civId], cause, causes }
  if (small.adherents < big.adherents * 0.5) {
    const god = small.deities.find((d) => !big.deities.some((g) => g.name === d.name))
    const taken = god && big.kind !== 'monotheism' && big.kind !== 'philosophy' && big.deities.length < 9 ? god : undefined
    const rite = taken && big.rituals.length < 6 ? small.rituals.find((t) => t.includes(taken.name) && !big.rituals.includes(t)) : undefined
    if (taken) big.deities.push({ ...taken })
    if (rite) big.rituals.push(rite)
    const joined = both.filter((r) => p.religion[r] === small.id)
    const id = ctx.emit({
      ...common, importance: 2, title: `${cap(faith(big))} absorbed ${faith(small)} in ${s.name}`,
      description: `${cap(people(joined.length))} in ${s.name} gave up a separate worship.${taken ? ` ${taken.name} (${taken.domain}) was given a place among the powers of ${faith(big)}.` : ''}${rite ? ` One rite came with them: “${rite}”` : ''}`,
      data: { religionId: big.id, followers: joined.length },
    })
    for (const r of joined) convert(ctx, r, big.id, id)
    s.religionId = big.id
    return true
  }
  if (related(w, big.id, small.id) || both.length < 12) return false
  // Where the same two faiths have already merged elsewhere, that one is taken up.
  const honours = (r: Religion, f: Religion): boolean => f.deities.some((d) => r.deities.some((g) => g.name === d.name))
  const known = w.religions.find((r) => r.endedTick < 0 && (r.parentId === big.id || r.parentId === small.id) && honours(r, big) && honours(r, small))
  if (known) {
    const id = ctx.emit({
      ...common, importance: 2, causes: [...causes, known.eventId ?? 0], title: `${s.name} took up ${faith(known)}`,
      description: `${cap(people(both.length))} in ${s.name} left ${faith(big)} and ${faith(small)} for ${faith(known)}, which honours the powers of both.`, data: { religionId: known.id, followers: both.length },
    })
    for (const r of both) convert(ctx, r, known.id, id)
    s.religionId = known.id
    return true
  }
  const lead = both.reduce((m, r) => (p.ageYears(r, ctx.tick) >= 20 && (m < 0 || p.skills[r * N_SKILLS + RITUAL] > p.skills[m * N_SKILLS + RITUAL]) ? r : m), -1)
  if (lead < 0) return false
  const m = createReligion(w, rng.fork('merge'), {
    cultureId: s.cultureId, languageId: s.languageId, cell: s.cell, founderId: p.id[lead], parentId: big.id, mergeId: small.id,
    temper: { zeal: (big.zeal + small.zeal) / 2, tolerance: clamp01(Math.max(big.tolerance, small.tolerance) + 0.05), hierarchy: (big.hierarchy + small.hierarchy) / 2 },
  })
  m.eventId = ctx.emit({
    ...common, importance: both.length >= 120 ? 3 : 2, people: [p.id[lead]], title: `Two faiths of ${s.name} became ${faith(m)}`,
    description: `${introduce(ctx, lead, s.name)}, joined the rites of ${faith(big)} and ${faith(small)} into one. ${cap(people(both.length))} took it up.${m.deities.length > 1 ? ` It honours ${m.deities.slice(0, 5).map((d) => d.name).join(', ')}.` : ''}`,
    data: { religionId: m.id, parentReligionId: big.id, followers: both.length },
  })
  for (const r of both) convert(ctx, r, m.id, m.eventId)
  p.flags[lead] |= FLAG.clergy
  p.fame[lead] += 4
  m.adherents = m.peakAdherents = both.length
  s.religionId = m.id
  return true
}

/** Kinds that look for converts abroad. */
const OUTREACH: Record<Religion['kind'], number> = { monotheism: 1, dualism: 0.8, philosophy: 0.7, polytheism: 0.25, ancestor: 0.05, nature: 0.12, animism: 0.05 }

/** An unmarried priest walks or sails to a place that does not share the faith and settles there. */
export function sendMissionary(ctx: SimContext, r: Religion, clergy: readonly number[], places: readonly Settlement[]): boolean {
  const { w } = ctx
  const p = w.people
  const rng = ctx.rng(`religion:mission:${r.id}`)
  if (!rng.chance(rateToChance(0.12 * OUTREACH[r.kind] * r.zeal * (0.6 + r.hierarchy) * Math.min(1, r.adherents / 200) * w.config.rates.migration, 1))) return false
  let who = -1, best = 90
  for (const row of clergy) {
    const age = p.ageYears(row, ctx.tick)
    if (p.dead[row] || p.id[row] === r.leaderId || p.spouse[row] || p.army[row] || age < 18 || age > 60) continue
    const v = p.person(row, COURAGE) + p.skills[row * N_SKILLS + RITUAL] / 2
    if (v > best) { best = v; who = row }
  }
  const from = who >= 0 ? w.settlements.get(p.settlement[who]) : undefined
  if (!from) return false
  const partners = new Set<number>()
  for (const t of w.tradeRoutes) if (t.closedTick < 0 && (t.from === from.id || t.to === from.id)) partners.add(t.from === from.id ? t.to : t.from)
  const weight = places.map((s) => {
    if (s.religionId === r.id || s.id === from.id || s.population < 8) return 0
    if (s.civId && from.civId && s.civId !== from.civId && relationOf(w, s.civId, from.civId)?.atWar) return 0
    const km = distanceKm(w.planet, from.cell, s.cell)
    return partners.has(s.id) ? 2 : km < 450 ? 1 - km / 450 : 0
  })
  const pick = rng.weighted(weight)
  if (pick < 0) return false
  const to = places[pick]
  const local = w.religions.get(to.religionId)
  const byTrade = partners.has(to.id)
  const km = Math.round(distanceKm(w.planet, from.cell, to.cell))
  const id = ctx.emit({
    type: 'religion_spread', importance: 1, cell: to.cell, people: [p.id[who]], settlements: [from.id, to.id], civs: [from.civId, to.civId], key: `faith:mission:${r.id}:${to.civId ? `civ${to.civId}` : to.id}`, keyYears: 60,
    title: `${p.fullName(who)} carried ${faith(r)} to ${to.name}`,
    description: `${introduce(ctx, who, from.name)}, travelled ${km} km to ${to.name}${byTrade ? ' along the trade road' : ''} and stayed to teach ${faith(r)}${local ? ` among followers of ${faith(local)}` : ''}.`,
    cause: `${cap(faith(r))} had ${r.adherents} followers and wanted more, and ${to.name} was ${byTrade ? `a trading partner of ${from.name}` : `within reach of ${from.name}`}`, causes: [r.eventId ?? 0],
    data: { religionId: r.id },
  })
  ctx.move(who, to.id)
  p.remember(who, 'journey', 45, ctx.tick, id)
  p.fame[who] += 1
  return true
}
