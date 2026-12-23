/** How relations change on their own: meetings, yearly drift of opinion, tension and trust, wars beginning and ending. */
import { CULTURE_AXES } from '../constants.ts'
import { clamp, clamp01 } from '../core/dmath.ts'
import { distanceKm } from '../core/geo.ts'
import type { Civ, Relation, Settlement, SimContext, War, World } from '../types.ts'
import { cultureDistance } from './culture.ts'
import { knows } from './exploration.ts'
import { ideologicalAffinity } from './ideology.ts'
import { languageDistance, speechBarrier } from './language.ts'
import { religiousAffinity } from './religion.ts'
import { hasTech } from './technology.ts'
import { contact, forget, relationOf, rememberBetween, sentence, shift, treatiesBetween, vividness } from './diplomacy-relations.ts'
import type { RelationMemory } from './diplomacy-relations.ts'
import { borderKm, pairFacts } from './diplomacy-survey.ts'
import type { PairFacts, Survey } from './diplomacy-survey.ts'
import { breakTreaty, endTreaty, isFriendly, isOath } from './diplomacy-treaties.ts'

/** Civs become aware of each other at borders, along routes, through explorers and through armies on the march. */
export function meetNeighbours(ctx: SimContext, sv: Survey): void {
  const { w } = ctx
  for (const [key, facts] of sv.pairs) {
    const a = Math.floor(key / 0x400000), b = key % 0x400000
    if (relationOf(w, a, b)) continue
    const x = w.civs.must(a), y = w.civs.must(b)
    if (facts.border > 0) contact(ctx, a, b, `the lands of ${x.name} and ${y.name} grew until they touched`)
    else if (facts.volume > 0) contact(ctx, a, b, `traders travelled between ${x.name} and ${y.name}`)
    else if (facts.settled[0] + facts.settled[1] > 0) contact(ctx, a, b, facts.settled[0] > 0 ? `people born in ${y.name} settled among ${x.name}` : `people born in ${x.name} settled among ${y.name}`)
  }
  for (const army of w.armies) {
    const host = w.planet.owner[army.cell]!
    if (host === army.civId || !sv.towns.has(host) || !sv.towns.has(army.civId) || relationOf(w, host, army.civId)) continue
    const war = w.wars.get(army.warId)
    contact(ctx, host, army.civId, `${army.name} of ${w.civs.must(army.civId).name} marched into the land of ${w.civs.must(host).name}`, war ? [war.eventId] : [])
  }
  for (const me of sv.civs) for (const other of sv.civs) {
    if (me === other || !me.mapId || relationOf(w, me.id, other.id)) continue
    const seen = sv.towns.get(other.id)!.find((s) => knows(w, me.mapId, s.cell))
    if (seen) contact(ctx, me.id, other.id, `explorers from ${me.name} reached ${seen.name}`)
  }
}

const MARTIAL = CULTURE_AXES.indexOf('martial')
/** A state goes on claiming a province that broke away for about three generations. */
const LOST_PROVINCE_TICKS = 320

/** Something pulling the relation one way, with the words for it. */
interface Pull { opinion: number; tension: number; text: string }

/** Everything that currently shapes the relation. Opinion and tension settle toward the sum. */
export function pulls(ctx: SimContext, sv: Survey, rel: Relation, f: PairFacts): Pull[] {
  const { w } = ctx
  const a = w.civs.must(rel.a), b = w.civs.must(rel.b)
  const ma = sv.minds.get(a.id)!, mb = sv.minds.get(b.id)!
  const out: Pull[] = []
  const add = (opinion: number, tension: number, text: string): void => { out.push({ opinion, tension, text }) }

  // Being alike makes talk easy, but it never kept neighbours from wanting the same land.
  const apart = cultureDistance(w, a.cultureId, b.cultureId), kinship = 0.45 - apart
  add(kinship * (kinship > 0 ? 18 : 28), -kinship * 5, kinship > 0 ? 'their customs are alike' : 'their customs are foreign to each other')
  // Envoys talk in the capitals, where people who know the other language count.
  const seatA = w.settlements.get(a.capitalId), seatB = w.settlements.get(b.capitalId)
  const speech = 0.4 - (seatA && seatB ? speechBarrier(w, seatA, seatB) : languageDistance(w, a.languageId, b.languageId))
  add(speech * 10, 0, speech > 0 ? 'they understand each other\'s speech' : 'they share no language')
  if (a.religionId && b.religionId) {
    const zeal = Math.max(w.religions.get(a.religionId)?.zeal ?? 0, w.religions.get(b.religionId)?.zeal ?? 0)
    const faith = religiousAffinity(w, a.religionId, b.religionId)
    add(faith * ((faith > 0 ? 5 : 8) + 16 * zeal), faith < 0 ? -faith * 16 * zeal : 0, faith > 0 ? 'they share a faith' : 'their faiths are opposed')
  }
  if (a.ideologyId && b.ideologyId) {
    const creed = ideologicalAffinity(w, a.ideologyId, b.ideologyId)
    add(creed * (creed > 0 ? 8 : 14), creed < 0 ? -creed * 10 : 0, creed > 0 ? 'they agree on how people should be ruled' : 'they disagree on how people should be ruled')
  }
  if (rel.trade > 0) add(rel.trade * 0.22, -rel.trade * 0.12, 'trade enriches both')

  const pacts = treatiesBetween(w, a.id, b.id)
  const eased = pacts.some((t) => t.kind === 'alliance') ? 0.2 : pacts.some((t) => t.kind === 'border') ? 0.35 : pacts.some((t) => t.kind === 'peace' || t.kind === 'non_aggression') ? 0.65 : 1
  if (f.border > 0) {
    const greed = (ma.expansion + mb.expansion) / 2
    add(-3, Math.min(30, 6 + f.border * 0.8) * (0.5 + greed) * eased, `they share a border about ${borderKm(w, f)} km long`)
    const full = Math.max(sv.crowding.get(a.id)!, sv.crowding.get(b.id)!)
    if (full > 0.4) add(-6 * (full - 0.4), 26 * (full - 0.4) * eased, `most good land around ${(sv.crowding.get(a.id)! >= sv.crowding.get(b.id)! ? a : b).name} is already in use`)
  }
  const need = Math.max(0, 1 - Math.min(sv.food.get(a.id)!, sv.food.get(b.id)!))
  if (need > 0.05 && f.reach > 0.4) add(-10 * need, 45 * need * f.reach * Math.max(0.5, eased), 'hunger drives people onto the land between them')
  const prized = f.ore.filter((o) => o.kind !== 'stone' && o.kind !== 'clay')
  if (prized.length) add(-2, Math.min(16, 5 + prized.length * 3) * eased, `both want the ${prized[0]!.kind.replace('_', ' ')} on their border`)

  // Before letters and envoys a wrong done by strangers has no court but revenge.
  if (f.reach > 0.3 && !(hasTech(a, 'writing') && hasTech(b, 'writing'))) add(0, 11 * f.reach * Math.max(0.4, eased), 'nobody stands above them to settle a quarrel')

  const temper = (ma.cooperation + ma.empathy + mb.cooperation + mb.empathy) / 4 - (ma.aggression + mb.aggression) / 2
  add(temper * 34, -temper * 40, temper > 0 ? 'their leaders prefer talk' : 'their leaders are quick to anger')
  const [sa, sb] = [sv.strength.get(a.id)!, sv.strength.get(b.id)!]
  const tilt = sa + sb > 0 ? Math.abs(sa - sb) / (sa + sb) : 0
  if (tilt > 0.3 && f.reach > 0.3) add(-10 * tilt * f.reach, 12 * tilt * f.reach * eased, `${(sa > sb ? a : b).name} is far stronger than ${(sa > sb ? b : a).name}`)

  // Near equals of one people each see themselves as its rightful head.
  const likeness = clamp01(1 - 2.5 * apart), peers = clamp01(1 - 2 * tilt)
  if (likeness * peers > 0 && f.reach > 0.3 && a.kind !== 'tribe' && b.kind !== 'tribe') {
    const pride = (ma.ambition + mb.ambition + ma.expansion + mb.expansion) / 4, claim = likeness * peers * f.reach * pride
    add(-14 * claim, 24 * claim * eased, `both claim to lead the ${w.cultures.get(a.cultureId)?.name ?? 'same'} people`)
  }
  const [parent, child] = b.parentId === a.id ? [a, b] : a.parentId === b.id ? [b, a] : [undefined, undefined]
  const sore = child ? clamp01(1 - (ctx.tick - child.foundedTick) / LOST_PROVINCE_TICKS) : 0
  if (parent && child && sore > 0) add(-12 * sore, 16 * sore * eased, `${parent.name} has not accepted that ${child.name} broke away`)

  const guests = f.settled[0] + f.settled[1], smaller = Math.max(1, Math.min(a.population, b.population))
  if (guests > 0) add(Math.min(8, (guests / smaller) * 120), 0, 'families are settled on both sides')
  for (const [side, host] of [[0, a], [1, b]] as const) {
    const load = f.displaced[side] / Math.max(1, host.population)
    if (load > 0.02 && sv.food.get(host.id)! < 1) add(-Math.min(14, load * 120), Math.min(14, load * 140), `${f.displaced[side]} displaced people from ${(side === 0 ? b : a).name} are a burden on ${host.name}`)
  }
  for (const t of pacts) {
    if (t.kind === 'alliance') add(14, -10, `the ${t.name} binds them`)
    else if (t.kind === 'embargo') add(-14, 12, `the ${t.name} stands between them`)
    else if (t.kind === 'vassalage') add(-12 * mb.ambition, 14 * mb.ambition, `the ${t.name} weighs on ${w.civs.must(t.members[1]!).name}`)
    else add(5, -4, `they keep the ${t.name}`)
  }
  if (sv.civs.some((x) => x !== a && x !== b && hostile(ctx, a, x) && hostile(ctx, b, x))) add(12, -8, 'they face the same enemy')
  for (const m of rel.memories ?? []) {
    const force = m.opinion * 0.6 * vividness(m, ctx.tick)
    if (force !== 0) add(force, force < 0 ? -force * 0.6 : 0, m.reason)
  }
  return out
}
const hostile = (ctx: SimContext, x: Civ, y: Civ): boolean => {
  const r = relationOf(ctx.w, x.id, y.id)
  return !!r && (r.atWar > 0 || r.rivalry)
}

/** Yearly drift of one relation. */
export function drift(ctx: SimContext, sv: Survey, rel: Relation): void {
  const { w } = ctx
  const f = pairFacts(sv, w, rel.a, rel.b)
  const smaller = Math.max(1, Math.min(w.civs.must(rel.a).population, w.civs.must(rel.b).population))
  // Half of the scale is reached when each member of the smaller side trades half a season's need a year.
  rel.trade = rel.atWar ? 0 : (100 * f.volume) / (f.volume + smaller * 0.5)
  forget(rel, ctx.tick)
  recordHunger(ctx, sv, rel, f)

  const forces = pulls(ctx, sv, rel, f)
  let opinion = 0, tension = 10
  let strongest: Pull | undefined
  for (const p of forces) {
    opinion += p.opinion
    tension += p.tension
    if (!strongest || Math.abs(p.opinion) + Math.abs(p.tension) > Math.abs(strongest.opinion) + Math.abs(strongest.tension)) strongest = p
  }
  tension = clamp(tension - rel.trust * 0.12 - Math.min(0, opinion) * 0.25, 0, 100)
  if (rel.atWar) { opinion = Math.min(opinion, -45); tension = 95 }
  rel.opinion += (clamp(opinion, -100, 100) - rel.opinion) * 0.1
  rel.tension += (tension - rel.tension) * (tension > rel.tension ? 0.16 : 0.1)
  const kept = treatiesBetween(w, rel.a, rel.b).filter((t) => isFriendly(t.kind)).length
  rel.trust += (clamp(28 + rel.opinion * 0.3 + kept * 9 - (rel.atWar ? 25 : 0), 0, 100) - rel.trust) * 0.05

  // A recent incident stays the talk of the day; otherwise the strongest standing reason does.
  const fresh = rel.memories?.some((m) => ctx.tick - m.tick <= 12 && m.reason === rel.lastReason)
  if (strongest && !fresh && !rel.atWar) rel.lastReason = strongest.text
  updateRivalry(ctx, rel, f, forces)
}

/** The ground at a spot, as something two people could come to blows over. */
function quarrelOver(w: World, f: PairFacts, hungry: boolean): string {
  const { river, farmed, forest } = w.planet, c = f.borderCell
  if (hungry) return 'food'
  const ore = f.ore.find((o) => o.kind !== 'stone' && o.kind !== 'clay')
  return ore ? `${ore.kind.replace('_', ' ')} diggings` : farmed[c]! > 0.1 ? 'a field' : river[c]! > 0.5 ? 'a fishing place on the river' : forest[c]! > 0.3 ? 'hunting ground in the forest' : 'grazing land'
}
/** Now and then two real people from either side of a tense border come to blows, and their peoples take sides. */
export function borderIncident(ctx: SimContext, sv: Survey, rel: Relation): void {
  const { w } = ctx, p = w.people
  const f = pairFacts(sv, w, rel.a, rel.b)
  if (f.border === 0 || rel.atWar) return
  const settled = treatiesBetween(w, rel.a, rel.b).some((t) => t.kind === 'border' || t.kind === 'alliance') ? 0.4 : 1
  const rng = ctx.rng(`diplomacy:incident:${rel.id}`)
  if (!rng.chance(Math.min(0.12, f.border / 110) * (0.2 + rel.tension / 50) * settled * w.config.rates.conflict)) return
  const nearest = [rel.a, rel.b].map((id) => sv.towns.get(id)!.filter((s) => s.population > 0).reduce<Settlement | undefined>((x, s) => (!x || distanceKm(w.planet, s.cell, f.borderCell) < distanceKm(w.planet, x.cell, f.borderCell) ? s : x), undefined))
  const [s, t] = nearest
  if (!s || !t) return
  const adult = (r: number): boolean => { const age = p.ageYears(r, ctx.tick); return age >= 16 && age < 60 && p.army[r] === 0 }
  const x = ctx.residents(s.id).filter(adult), y = ctx.residents(t.id).filter(adult)
  if (!x.length || !y.length) return
  const q = rng.pick(x), r = rng.pick(y)
  const hungry = Math.min(s.foodSecurity, t.foodSecurity) < 0.85
  const what = quarrelOver(w, f, hungry), plight = hungry ? sv.plight.get(s.foodSecurity < t.foodSecurity ? rel.a : rel.b) ?? 0 : 0
  p.relate(q, p.id[r]!, 'enemy', -40)
  p.relate(r, p.id[q]!, 'enemy', -40)
  const a = w.civs.must(rel.a).name, b = w.civs.must(rel.b).name
  const reason = `${p.fullName(q)} of ${s.name} and ${p.fullName(r)} of ${t.name} came to blows over ${what}`
  // Among friends a brawl is a brawl. Where peace is thin already it is the talk of both countries.
  const eventId = rel.tension < 22 ? 0 : ctx.emit({
    type: 'territory', importance: 1, title: `${a} and ${b} quarrelled at their border`, description: `${reason}. Each side blamed the other.`,
    cause: hungry ? `Food was short in ${s.foodSecurity < t.foodSecurity ? s.name : t.name}, and both peoples used the same ground` : `Both peoples used the same ground along about ${borderKm(w, f)} km of border`,
    causes: plight ? [plight] : [], cell: f.borderCell, people: [p.id[q]!, p.id[r]!], settlements: [s.id, t.id], civs: [rel.a, rel.b],
    // Quarrels on the same border within a few years are one story; each still adds to the bad blood.
    key: `diplomacy:quarrel:${rel.id}`, keyYears: 20,
    consequences: [`Tension between ${a} and ${b} rose from ${Math.round(rel.tension)} to ${Math.round(Math.min(100, rel.tension + 14))}`],
  })
  shift(rel, -5, 14, -3)
  rel.lastReason = reason
  rememberBetween(ctx, rel, { kind: 'incident', opinion: -8, reason, eventId, against: 0 })
  // Friends of the one who came off worse may go to settle the score, sooner where fighters are honoured and peace is already thin.
  const martial = w.cultures.get(t.cultureId)?.axes[MARTIAL] ?? 0.5
  if (settled === 1 && rng.chance((0.1 + 0.5 * martial) * clamp01(rel.tension / 60) * w.config.rates.conflict)) {
    ctx.schedule(ctx.tick + rng.int(1, 3), 'warfare:reprisal', { from: t.id, to: s.id, eventId, why: `${p.fullName(r)} of ${t.name} had been beaten in a quarrel over ${what}, and friends wanted it paid back` })
  }
}

/** Links a famine or hazard on one side to the strain it puts on a neighbour, so a later war can point back to it. */
function recordHunger(ctx: SimContext, sv: Survey, rel: Relation, f: PairFacts): void {
  if (f.reach <= 0.4) return
  for (const [me, other] of [[rel.a, rel.b], [rel.b, rel.a]] as const) {
    const s = sv.hungriest.get(me)
    if (!s || s.foodSecurity >= 0.8) continue
    const eventId = sv.plight.get(me) ?? 0
    if (!eventId || rel.memories?.some((m) => m.eventId === eventId)) continue
    const rival = ctx.w.civs.must(other).name
    rememberBetween(ctx, rel, { kind: 'hunger', opinion: -5, reason: `hunger in ${s.name} pushed its people toward the land of ${rival}`, eventId, against: 0 })
  }
}

/** Rivalry sets in when bad blood and tension persist, and lifts only well below that point. */
function updateRivalry(ctx: SimContext, rel: Relation, f: PairFacts, forces: Pull[]): void {
  const { w } = ctx
  if (rel.rivalry) {
    if (rel.tension < 35 || rel.opinion > 0) rel.rivalry = false
    return
  }
  if (rel.atWar || rel.tension < 55 || rel.opinion > -20) return
  rel.rivalry = true
  const a = w.civs.must(rel.a), b = w.civs.must(rel.b)
  const reasons = forces.filter((p) => p.tension > 4 || p.opinion < -4).sort((x, y) => y.tension - y.opinion - (x.tension - x.opinion)).slice(0, 3).map((p) => p.text)
  const cause = reasons.join('; ') || rel.lastReason
  const eventId = ctx.emit({
    type: f.border > 0 ? 'territory' : 'contact', importance: 2, title: `${a.name} and ${b.name} became rivals`,
    description: `Tension between ${a.name} and ${b.name} reached ${Math.round(rel.tension)} out of 100${f.border > 0 ? ' along their shared border' : ''}. Reasons: ${cause}.`,
    cause: sentence(cause), causes: eventsBehind(rel), cell: f.borderCell, civs: [a.id, b.id], people: [a.leaderId, b.leaderId],
    data: { tension: Math.round(rel.tension), opinion: Math.round(rel.opinion) },
  })
  rememberBetween(ctx, rel, { kind: 'rivalry', opinion: -4, reason: `they became rivals in year ${ctx.year}`, eventId, against: 0 })
}
/** Events the two sides still hold against each other, newest first. */
export const eventsBehind = (rel: Relation, match: (m: RelationMemory) => boolean = () => true): number[] =>
  (rel.memories ?? []).filter((m) => m.eventId > 0 && m.opinion < 0 && match(m)).sort((x, y) => y.tick - x.tick || y.eventId - x.eventId).slice(0, 5).map((m) => m.eventId)

/** Raids and risings settle their own effect on relations inside warfare. */
const isFollowed = (war: War): boolean => war.kind === 'interstate' || war.kind === 'civil' || war.kind === 'separatist'

/** Keeps relation.atWar equal to the wars actually being fought, and settles what each start and end does to the pair. */
export function followWars(ctx: SimContext): void {
  const { w } = ctx
  for (const rel of w.relations) {
    const war = rel.atWar ? w.wars.get(rel.atWar) : undefined
    if (rel.atWar && (!war || war.endTick >= 0 || !opposed(war, rel.a, rel.b))) rel.atWar = 0
  }
  for (const war of w.wars) {
    // Warfare runs after diplomacy, so a war that ended last season is seen now.
    const over = war.endTick >= 0
    if (!isFollowed(war) || (over && war.endTick < ctx.tick - 1)) continue
    for (const x of war.attackers) for (const y of war.defenders) {
      if (x === y || !isLiving(w, x) || !isLiving(w, y)) continue
      if (over) { const rel = relationOf(w, x, y); if (rel) warEnded(ctx, rel, war, x); continue }
      const rel = relationOf(w, x, y) ?? contact(ctx, x, y, `the ${war.name} set them against each other`, [war.eventId])
      if (!warMemory(rel, war)) warStarted(ctx, rel, war, x, y)
      rel.atWar ||= war.id
    }
  }
}
const isLiving = (w: World, id: number): boolean => (w.civs.get(id)?.endedTick ?? 0) < 0
const opposed = (war: War, a: number, b: number): boolean =>
  (war.attackers.includes(a) && war.defenders.includes(b)) || (war.attackers.includes(b) && war.defenders.includes(a))
const warMemory = (rel: Relation, war: War): RelationMemory | undefined => rel.memories?.find((m) => m.kind === 'war' && m.eventId === war.eventId)

function warStarted(ctx: SimContext, rel: Relation, war: War, attacker: number, defender: number): void {
  const { w } = ctx
  rel.atWar ||= war.id
  const a = w.civs.must(attacker), d = w.civs.must(defender)
  // Attacking a partner breaks faith; a civ drawn in by its allies simply sees its agreements lapse.
  // A vassal fighting for its freedom stays bound until the war decides it.
  const pacts = treatiesBetween(w, attacker, defender).filter((t) => isFriendly(t.kind) && !(t.kind === 'vassalage' && war.goal === 'independence'))
  const oaths = war.attackers[0] === attacker && war.defenders[0] === defender ? pacts.filter((t) => isOath(t.kind)) : []
  if (oaths.length) breakTreaty(ctx, oaths, attacker, `${a.name} went to war with ${d.name}`, [war.eventId])
  for (const t of pacts) if (t.endedTick < 0) {
    endTreaty(ctx, t)
    ctx.consequence(war.eventId, `The ${t.name} between ${a.name} and ${d.name} lapsed`)
  }
  shift(rel, -25, 40, -20)
  rel.lastReason = `they are fighting the ${war.name}`
  rememberBetween(ctx, rel, { kind: 'war', opinion: -12, reason: `${a.name} attacked in the ${war.name}`, eventId: war.eventId, against: attacker })
}

/** The dead weigh on the memory of a war in proportion to the size of the two peoples. */
function warEnded(ctx: SimContext, rel: Relation, war: War, attacker: number): void {
  const { attackers, defenders, civilians } = war.casualties
  const dead = attackers + defenders + civilians + (war.campaignDeaths?.[0] ?? 0) + (war.campaignDeaths?.[1] ?? 0)
  const people = (ctx.w.civs.get(rel.a)?.population ?? 0) + (ctx.w.civs.get(rel.b)?.population ?? 0)
  const opinion = -12 - 40 * clamp01((dead / Math.max(1, people)) * 8)
  const reason = `the ${war.name} left ${dead} dead`
  const m = warMemory(rel, war)
  if (m) Object.assign(m, { opinion, reason, tick: ctx.tick })
  else rememberBetween(ctx, rel, { kind: 'war', opinion, reason, eventId: war.eventId, against: attacker })
  if (!rel.atWar) rel.lastReason = reason
}

/** Relations of ended civs go; their treaties close and their vassals are free. Old closed treaties are thinned. */
export function cleanUp(ctx: SimContext): void {
  const { w } = ctx
  const gone = (id: number): boolean => !isLiving(w, id)
  for (const rel of w.relations.filter((r) => gone(r.a) || gone(r.b))) w.relations.remove(rel.id)
  for (const t of w.treaties) if (t.endedTick < 0 && t.members.some(gone)) endTreaty(ctx, t)
  for (const c of w.civs) if (c.endedTick < 0 && c.overlordId && gone(c.overlordId)) c.overlordId = 0
  const closed = w.treaties.size > 600 ? w.treaties.filter((t) => t.endedTick >= 0) : []
  for (let i = 0; i < closed.length - 300; i++) w.treaties.remove(closed[i]!.id)
}
