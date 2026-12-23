import { FLAG, MEMORY_KINDS, N_MEMORIES, N_PERSONALITY, N_SKILLS, OCCUPATIONS, PERSONALITY, SKILLS } from '../constants.ts'
import type { GovernmentKind, MemoryKind, PersonalityTrait } from '../constants.ts'
import { bitCount } from '../core/bitset.ts'
import { mix32 } from '../core/rng.ts'
import type { Civ, HistoricalEvent, PersonRecord, World } from '../types.ts'
import { article, capital, count, embed, list, names, num, refer, sentence, sentences, share, small, spaced, span, tally, techName, unstop, yearOf } from './phrases.ts'
import type { NameOf } from './phrases.ts'

/** A piece of prose and the events it was written from. */
export interface Paragraph { text: string; eventIds: number[] }

/** Picks wordings by event id, never the one used just before. Same events, same text. */
class Voice {
  private last = new Map<string, number>()
  pick(slot: string, id: number, options: readonly string[]): string {
    let i = mix32(id ^ (options.length * 7919)) % options.length
    if (options.length > 1 && this.last.get(slot) === i) i = (i + 1) % options.length
    this.last.set(slot, i)
    return options[i]!
  }
}

/** Numbers found in event data that are worth stating when the description left them out. */
const DATA_WORDS: Record<string, string> = { deaths: 'deaths', dead: 'dead', killed: 'killed', casualties: 'casualties', cases: 'cases', refugees: 'refugees', migrants: 'migrants', homeless: 'left homeless', captives: 'captives' }
const hasYear = (text: string): boolean => /\byears? \d/i.test(text)
/** True when most of the words of `part` already stand in `whole`. */
function covered(whole: string, part: string): boolean {
  const words = part.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []
  const text = whole.toLowerCase()
  return words.filter((x) => text.includes(x)).length >= Math.max(1, words.length * 0.6)
}

/**
 * Writes a chain of events, oldest first, as one paragraph. Everything said comes from the fields of
 * the events: their descriptions, causes, consequences, dates, and the links between them.
 */
export function narrate(w: World, thread: readonly HistoricalEvent[], known: ReadonlyMap<number, HistoricalEvent>, voice = new Voice()): Paragraph {
  const out: string[] = []
  let prev: HistoricalEvent | null = null
  const used = new Set<number>()
  for (const e of thread) {
    const body = sentences(e.description || e.title)
    const main = body[0] ?? sentence(e.title)
    const clause = embed(main)
    const year = yearOf(e.tick)
    const parents = e.causes.filter((id) => known.has(id))
    const fromPrev = prev !== null && parents.includes(prev.id)
    const parent = fromPrev || parents.length === 0 ? undefined : known.get(parents[parents.length - 1]!)
    // A description that opens with its own link ("After two dry winters ...") gets no second one.
    const linksItself = /^(after|during|since|following|because)\b/i.test(main)
    let when = ''
    if (!hasYear(main)) {
      const gap: number = prev ? year - yearOf(prev.tick) : -1
      when = gap < 0 || gap > 12 ? voice.pick('far', e.id, [`In year ${year}`, `In the year ${year}`]) : gap === 0 ? '' : gap === 1 ? voice.pick('next', e.id, ['A year later', 'The next year', `In year ${year}`]) : voice.pick('gap', e.id, [`${capital(small(gap))} years later`, `In year ${year}`])
    }
    let link = ''
    if (fromPrev) link = voice.pick('prev', e.id, ['as a result', 'because of this', 'as a consequence'])
    else if (parent) { link = `${voice.pick('ref', e.id, ['after', 'following', 'because of'])} ${refer(w, parent, e.tick)}`; used.add(parent.id) }
    const same = !when && !link && prev !== null && year === yearOf(prev.tick) ? voice.pick('same', e.id, ['The same year', 'Also in that year', 'In that year too']) : ''
    const lead = [when || same, linksItself ? '' : link].filter(Boolean).join(', ')
    out.push(lead && !(same && hasYear(main)) ? `${capital(lead)}, ${unstop(clause)}.` : sentence(main))
    if (linksItself && parent) out.push(`It followed ${refer(w, parent, e.tick)}.`)
    const rest = body.slice(1, e.importance >= 3 ? 4 : 2)
    out.push(...rest.map(sentence))
    const told = e.description || e.title
    // The stated cause is given when no earlier event explains this one and the text has not said it yet.
    if (!fromPrev && !parent && e.importance >= 2 && !covered(told, e.cause)) out.push(`${voice.pick('cause', e.id, ['The recorded cause', 'What lay behind it', 'The reason on record'])}: ${unstop(embed(e.cause))}.`)
    const figures = Object.entries(e.data).filter(([k, v]) => DATA_WORDS[k] && typeof v === 'number' && v > 0 && !told.includes(num(v)) && !told.includes(String(v))).map(([k, v]) => `${num(v as number)} ${DATA_WORDS[k]}`)
    if (figures.length > 0) out.push(`The count was ${list(figures.slice(0, 3))}.`)
    const effects = e.consequences.filter((x) => !covered(told, x)).slice(0, 3)
    if (effects.length > 0 && e.importance >= 2) out.push(`${voice.pick('after', e.id, ['What followed', 'What it changed', 'Its effects'])}: ${effects.map((x) => unstop(embed(x))).join('; ')}.`)
    used.add(e.id)
    prev = e
  }
  return { text: out.join(' '), eventIds: [...used].sort((a, b) => a - b) }
}

const ROUTINE = new Set<string>(['birth', 'death', 'marriage'])
/** How much an event deserves a sentence of its own. */
const weight = (e: HistoricalEvent, effects: ReadonlyMap<number, number>): number => e.importance * 10 + Math.min(9, (effects.get(e.id) ?? 0) * 2 + e.causes.length + e.consequences.length)

/**
 * Turns the events of one chapter into paragraphs: the weightiest events are grouped into threads that
 * share causes, places or peoples, and the rest is counted in a closing line.
 */
export function writeChapter(w: World, events: readonly HistoricalEvent[], known: ReadonlyMap<number, HistoricalEvent>, o: { opening?: Paragraph; maxEvents?: number; intimate?: boolean } = {}): Paragraph[] {
  const effects = new Map<number, number>()
  for (const e of events) for (const c of e.causes) effects.set(c, (effects.get(c) ?? 0) + 1)
  // Local matters are told only where little else happened.
  const least = events.filter((e) => e.importance >= 2).length >= 8 ? 2 : 1
  const told = events.filter((e) => !o.opening?.eventIds.includes(e.id) && (o.intimate || (e.importance >= least && !(least === 1 && ROUTINE.has(e.type)))))
  // Each further event of the same kind counts for less and minor ones stop at four, so that one busy topic does not fill the chapter.
  const seen = new Map<string, number>()
  const ranked = told.map((e) => ({ e, weight: weight(e, effects) })).sort((a, b) => b.weight - a.weight || a.e.id - b.e.id)
  for (const x of ranked) { const n = seen.get(x.e.type) ?? 0; seen.set(x.e.type, n + 1); x.weight = n >= 4 && x.e.importance <= 2 && !o.intimate ? 0 : x.weight - n * 4 }
  const chosen = new Set(ranked.filter((x) => x.weight > 0 || o.intimate).sort((a, b) => b.weight - a.weight || a.e.id - b.e.id).slice(0, o.maxEvents ?? 18).map((x) => x.e))
  // A chosen event brings the event that caused it, so that the chain can be followed in the text.
  for (const e of [...chosen]) for (const c of e.causes.slice(-2)) { const x = known.get(c); if (x && x.importance >= 1 && events.includes(x) && !o.opening?.eventIds.includes(c)) chosen.add(x) }

  const threads: HistoricalEvent[][] = []
  for (const e of [...chosen].sort((a, b) => a.id - b.id)) {
    const near = (t: HistoricalEvent[]): boolean => e.tick - t[t.length - 1]!.tick <= 40
    const home = threads.find((t) => t.length < 6 && t.some((x) => e.causes.includes(x.id))) ??
      threads.findLast((t) => t.length < 5 && near(t) && t.some((x) => x.settlements.some((s) => e.settlements.includes(s)) || x.civs.some((c) => e.civs.includes(c)) || x.people.some((p) => e.people.includes(p))))
    if (home) home.push(e)
    else threads.push([e])
  }
  // Lone minor events read better together than as one-line paragraphs.
  const merged: HistoricalEvent[][] = []
  for (const t of threads) {
    const last = merged[merged.length - 1]
    if (last && t.length === 1 && last.length <= 2 && t[0]!.importance < 4 && t[0]!.tick >= last[last.length - 1]!.tick) last.push(t[0]!)
    else merged.push(t)
  }
  const voice = new Voice()
  const out = merged.map((t) => narrate(w, t, known, voice))
  if (o.opening) out.unshift(o.opening)

  const mentioned = new Set(out.flatMap((x) => x.eventIds))
  const others = events.filter((e) => !mentioned.has(e.id))
  if (others.length > 0) out.push({ text: `${out.length > 0 ? 'Also on record' : 'On record'} for ${span(others[0]!.tick, others[others.length - 1]!.tick)}: ${tally(others)}.`, eventIds: others.slice(0, 40).map((e) => e.id) })
  return out
}

// ───────────────────────── people

/** The fields a biography needs, from a living row or an archived record. */
interface Life {
  id: number; name: string; sex: 0 | 1; born: number; died: number; cause: string; mother: number; father: number; spouse: number; children: number
  birthSettlement: number; settlement: number; occupation: number; fame: number; flags: number
  personality: ArrayLike<number>; skills: ArrayLike<number>; memories: [number, number, number, number][]
}
export function lifeOf(w: World, who: number | PersonRecord): Life {
  if (typeof who !== 'number') return { ...who, name: who.family ? `${who.given} ${who.family}` : who.given, cause: String(who.cause) }
  const p = w.people, r = who
  const memories: Life['memories'] = []
  for (let i = r * N_MEMORIES; i < (r + 1) * N_MEMORIES; i++) if (p.memKind[i]) memories.push([p.memKind[i]!, p.memValence[i]!, p.memTick[i]!, p.memRef[i]!])
  return {
    id: p.id[r]!, name: p.fullName(r), sex: p.sex[r] === 1 ? 1 : 0, born: p.bornTick[r]!, died: -1, cause: '', mother: p.mother[r]!, father: p.father[r]!, spouse: p.spouse[r]!, children: p.children[r]!,
    birthSettlement: p.birthSettlement[r]!, settlement: p.settlement[r]!, occupation: p.occupation[r]!, fame: p.fame[r]!, flags: p.flags[r]!,
    personality: p.personality.subarray(r * N_PERSONALITY, (r + 1) * N_PERSONALITY), skills: p.skills.subarray(r * N_SKILLS, (r + 1) * N_SKILLS), memories,
  }
}

/** Words for a trait far above and far below average. */
const MANNER: Record<PersonalityTrait, [string, string]> = {
  curiosity: ['curious', 'incurious'], caution: ['cautious', 'careless of danger'], aggression: ['quick to fight', 'slow to anger'], cooperation: ['ready to help', 'unwilling to share work'], sociability: ['fond of company', 'solitary'],
  ambition: ['ambitious', 'without ambition'], risk_tolerance: ['willing to take risks', 'unwilling to take risks'], empathy: ['tender-hearted', 'cold to others'], persistence: ['stubborn at a task', 'quick to give up'], adaptability: ['quick to adapt', 'set in old habits'],
}
/** Memory wording; {n|...} takes the name of the person remembered, or the words after the bar when it is unknown. */
const REMEMBERED: Record<MemoryKind, string> = {
  none: '', birth_of_child: 'the birth of {n|a child}', death_of_child: 'the death of {n|a child}', death_of_parent: 'the death of {n|a parent}', death_of_spouse: 'the death of {n|a spouse}', marriage: 'marrying {n|a partner}', parting: 'parting from {n|a partner}',
  friendship: 'a friendship with {n|someone}', betrayal: 'being betrayed by {n|someone}', famine: 'a famine', disaster: 'a disaster', war: 'a war', wound: 'a wound', illness: 'an illness', migration: 'a move to a new place', discovery: 'a discovery',
  mastery: 'mastering a craft', honour: 'an honour', lost_home: 'the loss of a home', conversion: 'taking up a new faith', festival: 'a festival', exile: 'exile', journey: 'a long journey', mentor: 'learning from {n|a mentor}', victory: 'a victory', defeat: 'a defeat', rebellion: 'a rebellion', miracle: 'something taken for a miracle',
}
const PERSON_MEMORIES = new Set<MemoryKind>(['birth_of_child', 'death_of_child', 'death_of_parent', 'death_of_spouse', 'marriage', 'parting', 'friendship', 'betrayal', 'mentor'])
function memoryText([kind, , tick, ref]: Life['memories'][number], nameOf: NameOf): string {
  const k = MEMORY_KINDS[kind] ?? 'none'
  const name = PERSON_MEMORIES.has(k) && ref > 0 ? nameOf(ref) : ''
  return `${REMEMBERED[k].replace(/\{n\|([^}]+)\}/, (_, other: string) => name || other)} in year ${yearOf(tick)}`
}
const POSTS: [number, string][] = [[FLAG.commander, 'a commander of soldiers'], [FLAG.soldier, 'a soldier'], [FLAG.clergy, 'one of the clergy'], [FLAG.noble, 'of noble rank'], [FLAG.captive, 'a captive'], [FLAG.exile, 'an exile']]

/**
 * Life story for the profile panel, in paragraphs separated by blank lines. `who` is a row in the people
 * store or the record of a dead person; `records` lets it name relatives who have died.
 */
export function personBiography(w: World, who: number | PersonRecord, events: readonly HistoricalEvent[] = [], records: readonly PersonRecord[] = []): string {
  const l = lifeOf(w, who)
  const nameOf = names(w, records)
  const place = (id: number): string => w.settlements.get(id)?.name ?? ''
  const alive = l.died < 0
  const She = l.sex === 1 ? 'He' : 'She', her = l.sex === 1 ? 'his' : 'her', Her = capital(her), him = l.sex === 1 ? 'him' : 'her'
  const is = alive ? 'is' : 'was'
  const age = Math.floor(((alive ? w.tick : l.died) - l.born) / 4)
  const out: string[] = []

  const parents = [l.mother, l.father].map(nameOf).filter(Boolean)
  const birthplace = place(l.birthSettlement)
  const occupation = OCCUPATIONS[l.occupation] ?? 'none'
  const work = occupation === 'none' || occupation === 'child' || occupation === 'elder' ? '' : article(occupation)
  const first = [`${l.name} was born in year ${yearOf(l.born)}${birthplace ? ` at ${birthplace}` : ''}${parents.length > 0 ? `, the ${l.sex === 1 ? 'son' : 'daughter'} of ${list(parents)}` : ''}.`]
  if (alive) {
    first.push(`${She} is ${age === 0 ? 'less than a year' : `${num(age)}${age < 15 ? ` year${age === 1 ? '' : 's'} old` : ''}`}${age === 0 ? ' old' : ''} and lives at ${place(l.settlement) || 'an unrecorded place'}${work && age >= 6 ? `, working as ${work}` : ''}.`)
  } else {
    first.push(`${She} died${place(l.settlement) ? ` at ${place(l.settlement)}` : ''} in year ${yearOf(l.died)}, ${age === 0 ? 'before the age of one' : `aged ${num(age)}`}. The cause was ${l.cause}.`)
    if (work && age >= 6) first.push(`${She} had been ${work}.`)
  }
  out.push(first.join(' '))

  // Character and craft, only once grown enough for them to show.
  if (age >= 12) {
    const text: string[] = []
    const top = SKILLS.map((name, i) => ({ name, level: l.skills[i]! })).filter((s) => s.level >= 90).sort((a, b) => b.level - a.level).slice(0, 2)
    if (top.length > 0) text.push(`${Her} best skill${top.length > 1 ? 's' : ''} ${alive ? (top.length > 1 ? 'are' : 'is') : top.length > 1 ? 'were' : 'was'} ${list(top.map((s) => `${s.name} (${s.level} of 255)`))}.`)
    const marked = PERSONALITY.map((name, i) => ({ name, off: l.personality[i]! - 128 })).filter((x) => Math.abs(x.off) >= 45).sort((a, b) => Math.abs(b.off) - Math.abs(a.off)).slice(0, 3)
    if (marked.length > 0) text.push(`Compared with most people ${She.toLowerCase()} ${is} ${list(marked.map((x) => MANNER[x.name][x.off > 0 ? 0 : 1]))}.`)
    const posts = POSTS.filter(([flag]) => l.flags & flag).filter(([flag], _, all) => !(flag === FLAG.soldier && all.some(([f]) => f === FLAG.commander))).map((x) => x[1])
    if (posts.length > 0) text.push(`${She} ${is} ${list(posts)}.`)
    if (l.flags & FLAG.literate) text.push(`${She} ${alive ? 'can' : 'could'} read and write.`)
    if (text.length > 0) out.push(text.join(' '))
  }

  // Family.
  const kin: string[] = []
  const spouse = l.spouse ? nameOf(l.spouse) : ''
  if (spouse) kin.push(`${She} ${is} married to ${spouse}`)
  if (l.children > 0) kin.push(`${kin.length > 0 ? '' : `${She} `}${alive ? 'has had' : 'had'} ${count(l.children, 'child', 'children')}`)
  if (kin.length > 0) out.push(`${kin.join(' and ')}.`)

  // Offices and firsts, from the state of the world itself.
  const deeds: string[] = []
  for (const c of w.civs) for (const x of c.leaders) if (x.personId === l.id) deeds.push(`${She} led ${c.name} from year ${yearOf(x.fromTick)}${x.toTick >= 0 ? ` to year ${yearOf(x.toTick)}` : alive ? ' and still does' : ''}.`)
  w.tech.first.forEach((f, i) => { if (f && f.inventorId === l.id) deeds.push(`The first known use of ${techName(i)}, in year ${yearOf(f.tick)}, is credited to ${him}.`) })
  for (const s of w.settlements) if (s.founderId === l.id) deeds.push(`${She} founded ${s.name} in year ${yearOf(s.foundedTick)}.`)
  for (const r of w.religions) if (r.founderId === l.id) deeds.push(`The faith called ${r.name} began with ${him} in year ${yearOf(r.foundedTick)}.`)
  if (deeds.length > 0) out.push(deeds.slice(0, 6).join(' '))

  const strongest = [...l.memories].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]) || a[2] - b[2]).slice(0, 4).sort((a, b) => a[2] - b[2])
  if (strongest.length > 0) out.push(`What ${She.toLowerCase()} ${alive ? 'remembers' : 'remembered'} most: ${list(strongest.map((m) => memoryText(m, nameOf)))}.`)

  const byId = new Map(events.map((e) => [e.id, e]))
  const own = events.filter((e) => e.people.includes(l.id) && !ROUTINE.has(e.type)).sort((a, b) => b.importance - a.importance || a.id - b.id).slice(0, 5).sort((a, b) => a.id - b.id)
  if (own.length > 0) out.push(narrate(w, own, byId).text)
  return out.join('\n\n')
}

// ───────────────────────── peoples

/** Completes "It has been governed ...". */
const RULE: Record<GovernmentKind, string> = {
  tribal_council: 'by a tribal council', chiefdom: 'by a chief', monarchy: 'by a monarch', republic: 'as a republic', democracy: 'as a democracy', oligarchy: 'by a small ruling group', theocracy: 'by its clergy', autocracy: 'by a single ruler without checks',
  military_rule: 'by the military', federation: 'as a federation', technocracy: 'by technical experts', anarchy: 'by no settled authority',
}

/** Present state and past of a people for the profile panel, in paragraphs separated by blank lines. */
export function civSummary(w: World, civ: Civ): string {
  const ended = civ.endedTick >= 0
  const own = w.settlements.filter((s) => s.civId === civ.id && s.endedTick < 0)
  const parent = w.civs.get(civ.parentId), seat = w.settlements.get(civ.capitalId), overlord = w.civs.get(civ.overlordId)
  const nameOf = names(w)
  const out: string[] = []

  const first = [`${civ.name} ${ended ? 'was' : 'is'} ${article(spaced(civ.kind))} of the ${civ.demonym} people, founded in year ${yearOf(civ.foundedTick)}${parent ? ` out of ${parent.name}` : ''}.`]
  if (ended) {
    const peak = Math.max(civ.population, ...civ.series.population)
    first.push(`It ended in year ${yearOf(civ.endedTick)}: ${unstop(civ.endCause) || 'no cause is recorded'}.`)
    if (peak > 0) first.push(`At its largest it counted ${num(peak)} people.`)
  } else {
    first.push(`It counts ${num(civ.population)} people in ${count(own.length, 'settlement')}${seat && own.includes(seat) ? `, with its capital at ${seat.name}` : ''}.`)
    if (civ.area > 0) first.push(`Its land covers about ${num(civ.area)} square kilometres.`)
    if (overlord) first.push(`It pays tribute to ${overlord.name}.`)
  }
  out.push(first.join(' '))

  const g = civ.government, leaders = civ.leaders
  const now = leaders.find((x) => x.personId === civ.leaderId && x.toTick < 0)
  const rule: string[] = []
  if (!ended) {
    const leader = now?.name ?? (civ.leaderId ? nameOf(civ.leaderId) : '')
    rule.push(`It has been governed ${RULE[g.kind]} since year ${yearOf(g.sinceTick)}.`)
    rule.push(leader ? `${leader} leads it${now ? `, in office since year ${yearOf(now.fromTick)}` : ''}.` : 'It has no leader at present.')
    rule.push(`Legitimacy stands at ${share(g.legitimacy)} and stability at ${share(g.stability)}.`)
  }
  if (leaders.length > 1) rule.push(`${capital(small(leaders.length + (civ.leadersForgotten ?? 0)))} people have led it, from ${leaders[0]!.name} in year ${yearOf(leaders[0]!.fromTick)} to ${leaders[leaders.length - 1]!.name}.`)
  const laws = [...civ.laws].sort((a, b) => b.sinceTick - a.sinceTick).slice(0, 4)
  if (laws.length > 0) rule.push(`Its latest laws: ${list(laws.map((x) => `${spaced(x.law)} (year ${yearOf(x.sinceTick)})`))}.`)
  if (rule.length > 0) out.push(rule.join(' '))

  const wars = w.wars.filter((x) => x.attackers.includes(civ.id) || x.defenders.includes(civ.id))
  const fighting = wars.filter((x) => x.endTick < 0)
  const life: string[] = []
  const crafts = bitCount(civ.known)
  if (crafts > 0) life.push(`Its people ${ended ? 'practised' : 'practise'} ${num(crafts)} known crafts and technologies.`)
  const faith = w.religions.get(civ.religionId), culture = w.cultures.get(civ.cultureId), tongue = w.languages.get(civ.languageId)
  const ways = [culture && `its culture ${culture.name}`, tongue && `its language ${tongue.name}`, faith && `its faith ${faith.name}`].filter((x) => typeof x === 'string')
  if (ways.length > 0) life.push(`${capital(ways[0]!.replace(/^(its \w+) /, `$1 ${ended ? 'was' : 'is'} `))}${ways.length > 1 ? `, ${list(ways.slice(1))}` : ''}.`)
  if (civ.currency) life.push(`Its money, the ${civ.currency.name}, dates from year ${yearOf(civ.currency.sinceTick)}.`)
  if (wars.length > 0) life.push(`It ${ended ? 'fought' : 'has fought'} ${count(wars.length, 'war')}${fighting.length > 0 ? ` and is now at war in ${list(fighting.slice(0, 3).map((x) => x.name))}` : ''}.`)
  else life.push(`No war ${ended ? 'was ever' : 'has been'} recorded against it.`)
  if (!ended && civ.crisis >= 0.5) life.push(`It is in crisis.`)
  if (life.length > 0) out.push(life.join(' '))
  return out.join('\n\n')
}
