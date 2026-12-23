/** Treaties: names, signing, lapse, breach and what each does to the relation. */
import type { EventType } from '../constants.ts'
import type { Civ, HistoricalEvent, SimContext, Treaty } from '../types.ts'
import { contact, relationOf, rememberBetween, sentence, shift, treatyBetween } from './diplomacy-relations.ts'
import { shareMap } from './exploration.ts'

type Kind = Treaty['kind']
interface KindInfo {
  label: string
  event: EventType
  importance: HistoricalEvent['importance']
  /** Change of opinion, tension and trust on signing. */
  effect: [number, number, number]
  /** How solemn the promise is, 0..1: scales what breaking it costs. */
  oath: number
  title(place: string, first: string, second: string): string
}
const KINDS: Record<Kind, KindInfo> = {
  peace: { label: 'peace', event: 'peace', importance: 2, effect: [10, -35, 5], oath: 1, title: (p) => `Peace of ${p}` },
  alliance: { label: 'alliance', event: 'alliance', importance: 3, effect: [10, -15, 10], oath: 1, title: (p) => `Alliance of ${p}` },
  trade: { label: 'trade agreement', event: 'treaty', importance: 1, effect: [5, -4, 4], oath: 0.3, title: (p) => `Trade Accord of ${p}` },
  non_aggression: { label: 'non-aggression pact', event: 'treaty', importance: 1, effect: [4, -12, 4], oath: 0.9, title: (p) => `Pact of ${p}` },
  border: { label: 'border settlement', event: 'treaty', importance: 2, effect: [5, -18, 5], oath: 0.7, title: (p) => `Border Settlement of ${p}` },
  vassalage: { label: 'submission', event: 'treaty', importance: 3, effect: [-4, -20, 2], oath: 0.8, title: (_p, _over, vassal) => `Submission of ${vassal}` },
  research: { label: 'scholars\' compact', event: 'treaty', importance: 2, effect: [6, -3, 6], oath: 0.3, title: (p) => `Scholars' Compact of ${p}` },
  embargo: { label: 'embargo', event: 'embargo', importance: 2, effect: [-12, 10, -8], oath: 0, title: (_p, _by, target) => `Embargo on ${target}` },
}
export const isFriendly = (kind: Kind): boolean => kind !== 'embargo'
/** Attacking in spite of one of these is a breach of faith; lesser agreements simply lapse. */
export const isOath = (kind: Kind): boolean => KINDS[kind].oath >= 0.5
/** Agreements that lapse without anybody noticing the day: a line on the event of their signing is enough. */
export const isRoutine = (kind: Kind): boolean => kind === 'trade' || kind === 'non_aggression' || kind === 'embargo'
/** Years within which the same two states repeating the same agreement is a note on the first event, not news. Peace and submission always are. */
const REPEAT_YEARS = 40
export const treatyLabel = (kind: Kind): string => KINDS[kind].label

const ORDINALS = ['', '', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Ninth', 'Tenth']
const suffix = (n: number): string => (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')
function uniqueName(ctx: SimContext, base: string): string {
  let n = 1
  for (const t of ctx.w.treaties) if (t.name === base || t.name.endsWith(` ${base}`)) n++
  return n === 1 ? base : `${ORDINALS[n] ?? `${n}${suffix(n)}`} ${base}`
}

const names = (civs: Civ[]): string => (civs.length < 3 ? civs.map((c) => c.name).join(' and ') : `${civs.slice(0, -1).map((c) => c.name).join(', ')} and ${civs[civs.length - 1]!.name}`)

/**
 * Signs a treaty with its event, its effect on every pair of members and its expiry.
 * `years` <= 0 means it lasts until broken. For an embargo the first member imposes it; for
 * vassalage the first member is the overlord.
 */
export function signTreaty(ctx: SimContext, kind: Kind, memberIds: number[], years: number, terms: string[], cause: string, causes: number[] = []): Treaty {
  const { w } = ctx
  const civs = [...new Set(memberIds)].map((id) => w.civs.must(id))
  if (civs.length < 2) throw new Error(`A ${kind} treaty needs two different civs`)
  if (kind === 'vassalage' && civs[0]!.overlordId === civs[1]!.id) civs.reverse()
  const living = civs.every((c) => c.endedTick < 0)
  const info = KINDS[kind]
  const seats = civs.map((c) => w.settlements.get(c.capitalId)).filter((s) => s !== undefined)
  const seat = seats.length ? ctx.rng(`diplomacy:seat:${w.treaties.nextId}`).pick(seats) : undefined
  // A new treaty of the same kind replaces the old one.
  const earlier = treatyBetween(w, civs[0]!.id, civs[1]!.id, kind)
  if (earlier) earlier.endedTick = ctx.tick
  const expires = years > 0 ? ctx.tick + Math.round(years * 4) : -1
  const treaty = w.treaties.create((id) => ({
    id, kind, members: civs.map((c) => c.id), name: uniqueName(ctx, info.title(seat?.name ?? civs[0]!.name, civs[0]!.name, civs[1]!.name)),
    signedTick: ctx.tick, expiresTick: expires, endedTick: living ? -1 : ctx.tick, terms: [...terms], eventId: 0,
  }))
  if (!living) return treaty

  for (let i = 0; i < civs.length; i++) for (let j = i + 1; j < civs.length; j++) {
    const rel = relationOf(w, civs[i]!.id, civs[j]!.id) ?? contact(ctx, civs[i]!.id, civs[j]!.id, cause, causes)
    shift(rel, ...info.effect)
    rel.lastReason = kind === 'embargo' ? `${civs[0]!.name} closed its markets to ${civs[1]!.name}` : `they signed the ${treaty.name}`
  }
  const consequences: string[] = []
  if (kind === 'vassalage') {
    civs[1]!.overlordId = civs[0]!.id
    consequences.push(`${civs[1]!.name} pays tribute to ${civs[0]!.name}`)
  }
  if (kind === 'alliance') {
    let learned = 0
    for (const x of civs) for (const y of civs) if (x !== y && x.mapId && y.mapId) learned += shareMap(ctx, x.mapId, y.mapId)
    if (learned > 0) consequences.push(`The allies shared their maps and learned of ${learned} new places`)
  }
  const leaders = civs.map((c) => c.leaderId).filter((id) => w.people.isAlive(id))
  const signed = leaders.map((id) => w.people.fullName(w.people.row(id))).join(' and ')
  const span = years > 0 ? `It is to last ${Math.round(years)} years.` : 'It has no end date.'
  treaty.eventId = ctx.emit({
    type: info.event, importance: info.importance,
    title: kind === 'embargo' ? `${civs[0]!.name} imposed an embargo on ${civs[1]!.name}` : kind === 'vassalage' ? `${civs[1]!.name} submitted to ${civs[0]!.name}` : `${names(civs)} signed the ${treaty.name}`,
    description: [
      kind === 'embargo' ? `${civs[0]!.name} forbade trade with ${civs[1]!.name}${signed ? ` on the order of ${signed.split(' and ')[0]}` : ''}.`
        : `${kind === 'vassalage' ? `${civs[1]!.name} accepted ${civs[0]!.name} as overlord` : `${names(civs)} agreed ${kind === 'alliance' ? 'an' : 'a'} ${info.label}`}${seat ? ` in ${seat.name}` : ''}${signed ? `, sworn by ${signed}` : ''}.`,
      terms.length ? `Terms: ${terms.join('; ')}.` : '', span,
    ].filter(Boolean).join(' '),
    cause: sentence(cause), causes, cell: seat?.cell ?? -1, civs: treaty.members, settlements: seat ? [seat.id] : [], people: leaders, consequences,
    data: { treatyId: treaty.id, kind, years: Math.max(0, Math.round(years)) },
    ...(kind !== 'peace' && kind !== 'vassalage' ? { key: `diplomacy:${kind}:${Math.min(...treaty.members)}:${Math.max(...treaty.members)}`, keyYears: REPEAT_YEARS } : {}),
  })
  if (treaty.eventId > 0 && treaty.eventId < w.history.nextEventId - 1) ctx.consequence(treaty.eventId, `Agreed again in year ${ctx.year} as the ${treaty.name}`)
  if (expires > 0) ctx.schedule(expires, 'diplomacy:expire', { treatyId: treaty.id })
  return treaty
}
/** Closes a treaty. Releases the vassal when it was a submission. No event. */
export function endTreaty(ctx: SimContext, t: Treaty): void {
  if (t.endedTick >= 0) return
  t.endedTick = ctx.tick
  if (t.kind !== 'vassalage') return
  const vassal = ctx.w.civs.get(t.members[1]!)
  if (vassal && vassal.overlordId === t.members[0]) vassal.overlordId = 0
}

/** One member walks out of one or more treaties. Partners remember it, and every civ that knows the breaker trusts it less. Returns the event id. */
export function breakTreaty(ctx: SimContext, broken: Treaty | Treaty[], breakerId: number, cause: string, causes: number[] = []): number {
  const list = (Array.isArray(broken) ? broken : [broken]).filter((t) => t.endedTick < 0)
  if (!list.length) return 0
  const { w } = ctx
  const breaker = w.civs.must(breakerId)
  for (const t of list) endTreaty(ctx, t)
  const partners = [...new Set(list.flatMap((t) => t.members))].filter((id) => id !== breakerId).map((id) => w.civs.must(id))
  const gravest = list.reduce((x, t) => (KINDS[t.kind].oath > KINDS[x.kind].oath ? t : x))
  const { oath, label, importance } = KINDS[gravest.kind]
  const what = list.map((t) => `the ${t.name}`).join(' and ')
  const age = Math.floor((ctx.tick - gravest.signedTick) / 4)
  const eventId = ctx.emit({
    type: gravest.kind === 'alliance' ? 'alliance' : 'treaty', importance, title: `${breaker.name} broke ${what}`,
    description: `${breaker.name} abandoned the ${label} it had held with ${names(partners)} for ${age} ${age === 1 ? 'year' : 'years'}.`,
    cause: sentence(cause), causes: [...causes, ...list.map((t) => t.eventId)], cell: w.settlements.get(breaker.capitalId)?.cell ?? -1, civs: [breakerId, ...partners.map((p) => p.id)], people: [breaker.leaderId],
    consequences: [`Other peoples trust the word of ${breaker.name} less`], data: { treatyId: gravest.id, kind: gravest.kind },
  })
  const reason = `${breaker.name} broke ${what}`
  for (const rel of w.relations) {
    if (rel.a !== breakerId && rel.b !== breakerId) continue
    if (!partners.some((p) => p.id === rel.a || p.id === rel.b)) { shift(rel, -2 * oath, 0, -8 * oath); continue }
    shift(rel, -20 * oath, 15 * oath, -40 * oath)
    rel.lastReason = reason
    rememberBetween(ctx, rel, { kind: 'breach', opinion: -20 * oath, reason, eventId, against: breakerId })
  }
  return eventId
}
