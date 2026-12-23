/** Yearly life of a language as a whole: its standard, slow internal change, splits, mergers, writing and extinction. */
import { bitHas } from '../../core/bitset.ts'
import type { Rng } from '../../core/rng.ts'
import type { Language, Settlement, SimContext, World } from '../../types.ts'
import { hasTech } from '../technology.ts'
import { shiftSounds } from './changes.ts'
import { crowKm, lastEvent, literacyOf, refreshMajority, writingIndex, type YearScope } from './contact.ts'
import { createLanguage, driftGrammar } from './create.ts'
import { borrowWord, completeCore, CORE, languageDistance, replaceWord } from './lexicon.ts'
import { placeName } from './names.ts'
import { capitalise, wordDistance } from './phonology.ts'

/** Divergence at which a dialect is a language of its own. */
const SPLIT = 1
/** Related languages closer than this are one language again. */
const MERGE = 0.13
/** Fewest speakers that can carry a language of their own at a split, and the share of the old one's speakers it takes. */
const MIN_SPEAKERS = 12, MIN_SHARE = 0.08
/** Yearly chance that speakers who can no longer follow the rest come to count their speech as a language. It takes generations. */
const RECOGNISED = 0.02

const years = (ticks: number): number => Math.floor(ticks / 4)
const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`
const speaking = (ctx: SimContext, s: Settlement, id: number): number[] => ctx.residents(s.id).filter((r) => ctx.w.people.language[r] === id)
/** "p became f (stone: pata > fata)" -> "p became f" */
const plain = (change: string): string => change.replace(/ \([^)]*\)$/, '')

/** Second-language users, from the bilingual share of each settlement. */
export function secondSpeakers(w: World, languageId: number): number {
  let n = 0
  for (const s of w.settlements) if (s.endedTick < 0 && s.secondLanguage?.languageId === languageId) n += s.population * s.secondLanguage.share
  return Math.round(n)
}

export function languageYear(ctx: SimContext, l: Language, scope: YearScope): void {
  const { w } = ctx
  const rng = ctx.rng(`language:year:${l.id}`)
  const places = scope.settlements.filter((s) => s.languageId === l.id && s.population > 0)
  if (places.length) {
    keepStandard(w, l, places)
    split(ctx, l, places, rng)
  }
  const literacy = places.length ? places.reduce((x, s) => x + literacyOf(s, l) * s.population, 0) / places.reduce((x, s) => x + s.population, 0) : 0
  const drift = w.config.rates.culturalDrift * (0.8 + 60 / (100 + l.speakers))
  if (rng.chance(0.0016 * drift * (1 - 0.75 * literacy))) { completeCore(w, l); shiftSounds(l, rng) }
  if (rng.chance(0.014 * drift * (1 - 0.5 * literacy))) { completeCore(w, l); replaceWord(l, rng) }
  if (rng.chance(0.0006 * drift * (1 - 0.75 * literacy))) driftGrammar(l, rng)
  writingYear(ctx, l, places, rng)
  if (places.length && !converge(ctx, l, places, rng)) commonTongue(ctx, l, places)
}

/** The leading settlement sets the standard; every other place has a dialect measured against it. */
function keepStandard(w: World, l: Language, places: Settlement[]): void {
  const biggest = places.reduce((a, b) => (b.population > a.population ? b : a))
  const present = places.find((s) => s.id === l.standardId)
  if (!present || present.population < 0.25 * biggest.population) {
    const base = l.dialects.find((d) => d.settlementId === biggest.id)?.divergence ?? 0
    // Two dialects that both changed may have changed alike or each in its own way. The farther apart they are spoken, the less they share.
    const at = new Map(places.map((s) => [s.id, s]))
    for (const d of l.dialects) {
      const s = at.get(d.settlementId)
      const apart = s ? Math.min(1, crowKm(w, s.cell, biggest.cell) / 400) * (s.civId > 0 && s.civId === biggest.civId ? 0.5 : 1) : 0
      d.divergence = Math.min(1, Math.abs(d.divergence - base) + Math.min(d.divergence, base) * apart)
    }
    if (present) l.dialects.push({ name: `${present.name} speech`, settlementId: present.id, divergence: base })
    l.standardId = biggest.id
  }
  const known = new Map(l.dialects.map((d) => [d.settlementId, d]))
  l.dialects = places.filter((s) => s.id !== l.standardId).map((s) => known.get(s.id)
    // Daughter settlements bring the speech of the place they left.
    ?? { name: `${s.name} speech`, settlementId: s.id, divergence: known.get(s.parentId)?.divergence ?? 0.05 })
}

/** When speech somewhere can no longer be followed by the rest, the largest such place and those that changed along with it take a language of their own. */
function split(ctx: SimContext, l: Language, places: Settlement[], rng: Rng): void {
  const { w } = ctx
  const speech = new Map(l.dialects.map((d) => [d.settlementId, d.divergence]))
  const apartFrom = (s: Settlement): number => speech.get(s.id) ?? 0
  const strange = places.filter((s) => apartFrom(s) >= SPLIT)
  if (strange.length === 0 || !rng.chance(RECOGNISED * w.config.rates.culturalDrift)) return
  const seed = strange.reduce((a, b) => (b.population > a.population ? b : a)), standard = w.settlements.must(l.standardId!)
  // Places that have changed much follow whichever of the two is nearer; living under the same rule halves the way.
  const way = (s: Settlement, to: Settlement): number => crowKm(w, s.cell, to.cell) * (s.civId > 0 && s.civId === to.civId ? 0.5 : 1)
  const group = places.filter((s) => s === seed || (apartFrom(s) >= SPLIT * 0.6 && way(s, seed) < way(s, standard)))
  const rows = group.flatMap((s) => speaking(ctx, s, l.id))
  if (rows.length < Math.max(MIN_SPEAKERS, MIN_SHARE * l.speakers) || l.speakers - rows.length < MIN_SPEAKERS) return

  const d = createLanguage(w, ctx.rng(`language:split:${l.id}`), { parentId: l.id })
  const holders = group.some((s) => hasTech(s, 'writing'))
  if (!holders) d.script = null
  for (const r of rows) w.people.language[r] = d.id
  const moved = new Set(group.map((s) => s.id))
  for (const s of group) s.languageId = d.id
  for (const c of w.civs) if (c.endedTick < 0 && c.languageId === l.id && moved.has(c.capitalId)) c.languageId = d.id
  // The daughter's places keep the differences they already had among themselves.
  d.dialects = l.dialects.filter((x) => moved.has(x.settlementId))
  l.dialects = l.dialects.filter((x) => !moved.has(x.settlementId))
  d.speakers = rows.length
  keepStandard(w, d, group)

  const km = Math.round(crowKm(w, seed.cell, standard.cell))
  const apart = years(ctx.tick - Math.max(seed.foundedTick, l.foundedTick))
  const trade = w.tradeRoutes.find((r) => r.closedTick < 0 && ((moved.has(r.from) && r.to === standard.id) || (moved.has(r.to) && r.from === standard.id)))
  const roots = [ctx.signals.hardship.get(seed.id) ?? 0, lastEvent(w, seed.id, ['settlement_founded', 'migration', 'civ_split', 'war_declared', 'occupation'])]
  const others = group.length - 1
  const here = w.civs.get(seed.civId), there = w.civs.get(standard.civId)
  const border = here && there && here !== there ? `, a border between ${here.name} and ${there.name} kept most people apart` : ''
  ctx.emit({
    type: 'language_split', importance: rows.length >= 300 ? 3 : 2, title: `${d.name} separates from ${l.name}`,
    description: `The speech of ${seed.name}${others ? ` and ${count(others, 'other settlement')}` : ''} can no longer be followed by ${l.name} speakers in ${standard.name}. ${count(rows.length, 'person', 'people')} now speak ${d.name}.${d.changes.length ? ` In it ${d.changes.slice(0, 2).map(plain).join(', and ')}.` : ''}`,
    cause: `${seed.name} lies ${km} km from ${standard.name}, ${trade ? 'with little traffic between them' : 'with no trade route between them'}${border}, and its speech had drifted for ${count(apart, 'year')}`,
    causes: roots, cell: seed.cell, settlements: group.map((s) => s.id), civs: group.map((s) => s.civId),
    consequences: [`${count(rows.length, 'person', 'people')} in ${count(group.length, 'settlement')} speak ${d.name}`, `${l.name} keeps ${count(l.speakers - rows.length, 'speaker')}`],
    data: { languageId: d.id, parentId: l.id, speakers: rows.length, distanceKm: km, wordDistance: Math.round(languageDistance(w, l.id, d.id) * 100) },
  })
  if (roots[1]) ctx.consequence(roots[1], `The speech of ${seed.name} grew into a separate language, ${d.name}`)
}

/** Where many speakers also use a larger sister language, the two level out until they are one. True when they merged. */
function converge(ctx: SimContext, l: Language, places: Settlement[], rng: Rng): boolean {
  const { w } = ctx
  const users = new Map<number, number>()
  for (const s of places) if (s.secondLanguage) users.set(s.secondLanguage.languageId, (users.get(s.secondLanguage.languageId) ?? 0) + s.population * s.secondLanguage.share)
  const total = places.reduce((n, s) => n + s.population, 0)
  for (const [id, n] of users) {
    const m = w.languages.get(id)
    if (!m || m.endedTick >= 0 || m.familyId !== l.familyId || m.speakers < l.speakers || n < 0.45 * total) continue
    const d = languageDistance(w, l.id, m.id)
    if (d > 0.45) continue
    if (d >= MERGE) {
      // Kindred speakers in daily contact level out their differences, a word every few years.
      if (!rng.chance(Math.min(1, (n / total) * 0.4 * w.config.rates.culturalDrift))) continue
      const apart = CORE.filter((c) => l.lexicon[c] && m.lexicon[c] && wordDistance(l.lexicon[c], m.lexicon[c]) > 0.08)
      if (apart.length) borrowWord(w, l, m, rng.pick(apart))
      continue
    }
    merge(ctx, l, m, places, n / total)
    return true
  }
  return false
}
function nearestPair(w: World, from: Settlement[], to: Settlement[]): { to: Settlement; km: number } | null {
  let best: { to: Settlement; km: number } | null = null
  for (const a of from) for (const b of to) {
    const km = crowKm(w, a.cell, b.cell)
    if (!best || km < best.km) best = { to: b, km }
  }
  return best
}
/** Everyone who speaks `l` is counted as a speaker of `m` from now on. */
function merge(ctx: SimContext, l: Language, m: Language, places: Settlement[], bilingual: number): void {
  const { w } = ctx
  const p = w.people
  let speakers = 0
  for (let r = 0; r < p.count; r++) if (p.language[r] === l.id && !p.dead[r]) { p.language[r] = m.id; speakers++ }
  for (const s of w.settlements) if (s.languageId === l.id) s.languageId = m.id
  for (const s of w.settlements) {
    if (!s.secondLanguage) continue
    if (s.secondLanguage.languageId === l.id) s.secondLanguage.languageId = m.id
    if (s.secondLanguage.languageId === s.languageId) delete s.secondLanguage
  }
  for (const c of w.civs) if (c.endedTick < 0 && c.languageId === l.id) c.languageId = m.id
  l.endedTick = ctx.tick
  l.speakers = 0
  l.dialects = []
  const civ = w.civs.get(places[0]!.civId)
  const near = nearestPair(w, places, ctx.settlements().filter((s) => s.languageId === m.id && !places.includes(s)))
  const shared = civ && places.every((s) => s.civId === civ.id) && civ.languageId === m.id ? `, the language of ${civ.name}, which ruled them` : near ? `, spoken ${Math.round(near.km)} km away in ${near.to.name}` : ''
  ctx.emit({
    type: 'language_merged', importance: 2, title: `${l.name} merges into ${m.name}`,
    description: `${l.name} and ${m.name}, two languages of one family, have grown so alike that speakers no longer tell them apart. The ${count(speakers, 'speaker')} of ${l.name} in ${places.slice(0, 3).map((s) => s.name).join(', ')} now count as speakers of ${m.name}.`,
    cause: `${Math.round(bilingual * 100)} percent of ${l.name} speakers also used ${m.name}${shared}`,
    causes: [lastEvent(w, places[0]!.id, ['trade_route', 'civ_merged', 'occupation', 'migration'])], cell: places[0]!.cell, settlements: places.map((s) => s.id), civs: places.map((s) => s.civId),
    data: { languageId: l.id, intoLanguageId: m.id, speakers },
  })
}

/** Recorded once when more people use a language as a second one than were born to it. */
function commonTongue(ctx: SimContext, l: Language, places: Settlement[]): void {
  const n = secondSpeakers(ctx.w, l.id)
  if (n < 150 || n < l.speakers) return
  const home = places.find((s) => s.id === l.standardId) ?? places[0]!
  const users = ctx.settlements().filter((s) => s.secondLanguage?.languageId === l.id && s.secondLanguage.share > 0.2)
  const ruled = users.filter((s) => ctx.w.civs.get(s.occupierId || s.civId)?.languageId === l.id).length
  ctx.emit({
    type: 'culture_shift', importance: 2, title: `${l.name} becomes a common language between peoples`,
    description: `About ${n} people in ${count(users.length, 'settlement')} use ${l.name} as a second language, more than the ${l.speakers} who were born to it.`,
    cause: ruled * 2 > users.length ? `${count(ruled, 'settlement')} of other speech ${ruled === 1 ? 'is' : 'are'} ruled by speakers of ${l.name}` : `Those settlements trade with speakers of ${l.name} or live close to them`,
    cell: home.cell, settlements: users.map((s) => s.id), civs: users.map((s) => s.civId), data: { languageId: l.id, secondSpeakers: n }, key: `language:common:${l.id}`, keyYears: 600,
  })
}

// ───────── writing
type Script = NonNullable<Language['script']>
const SCRIPT_WORDS: Readonly<Record<Script['kind'], string>> = { logographic: 'a sign for each word', syllabary: 'a sign for each syllable', abjad: 'signs for consonants only', alphabet: 'a sign for each sound' }
/** Languages with few vowels, or many consonants for each vowel, manage well without writing vowels. */
const soundScript = (l: Language): Script['kind'] => (l.vowels.length <= 3 || l.consonants.length >= 4.5 * l.vowels.length ? 'abjad' : 'alphabet')
export function signCount(l: Language, kind: Script['kind']): number {
  const c = l.consonants.length, v = l.vowels.length
  return kind === 'syllabary' ? c * v + v : kind === 'alphabet' ? c + v : kind === 'abjad' ? c : 0
}
/** Sound-based scripts are called after their first two signs; pictorial ones get a described name. */
function scriptName(w: World, l: Language, kind: Script['kind'], rng: Rng): string {
  if (kind === 'logographic') return placeName(w, l.id, rng, 'script')
  const v = l.vowels[0]!
  return capitalise(`${l.consonants[0]}${v}${l.consonants[1]}${v}`)
}

function writingYear(ctx: SimContext, l: Language, places: Settlement[], rng: Rng): void {
  const { w } = ctx
  const writers = places.filter((s) => hasTech(s, 'writing'))
  const now = l.script
  if (writers.length === 0) {
    if (now && !places.some((s) => bitHas(s.recorded, writingIndex)) && rng.chance(0.03)) {
      l.script = null
      const at = places[0]
      ctx.emit({
        type: 'writing', importance: 2, title: `The ${now.name} script falls out of use`, description: `Nobody among the ${count(l.speakers, 'speaker')} of ${l.name} can read or write ${now.name} any more. It had been in use for ${count(years(ctx.tick - now.sinceTick), 'year')}.`,
        cause: `No settlement that speaks ${l.name} still practises writing`, causes: at ? [ctx.signals.hardship.get(at.id) ?? 0, lastEvent(w, at.id, ['knowledge_lost'])] : [], cell: at?.cell ?? -1, settlements: places.map((s) => s.id), civs: places.map((s) => s.civId), data: { languageId: l.id },
      })
    }
    return
  }
  const lead = writers.reduce((a, b) => (b.population > a.population ? b : a))
  const alphabetic = writers.some((s) => hasTech(s, 'alphabet'))
  const learned = w.tech.log.findLast((x) => x.tech === writingIndex && writers.some((s) => s.id === x.settlementId))?.eventId ?? 0
  if (!now) {
    if (!rng.chance(0.3)) return
    const inventor = w.tech.first[writingIndex]
    const teacher = [w.languages.get(lead.secondLanguage?.languageId ?? 0), w.languages.get(w.settlements.get(inventor?.settlementId ?? 0)?.languageId ?? 0)].find((x) => x?.script && x.id !== l.id)
    const model = teacher?.script?.kind
    // Outsiders often keep the sound of borrowed word signs and drop the meaning, which makes a syllabary.
    const kind = alphabetic ? soundScript(l) : model === 'logographic' ? (rng.chance(0.5) ? 'syllabary' : 'logographic') : model ?? 'logographic'
    adoptScript(ctx, l, kind, rng, lead, writers, teacher ? `Writers in ${lead.name} adapted the ${teacher.script!.name} script of ${teacher.name}` : `${lead.name} had learned to write, and its people wrote down their own speech`, learned)
    return
  }
  const open = l.syllables.every((s) => s.endsWith('V') || s.endsWith('N'))
  if (now.kind === 'logographic' && !alphabetic) {
    if (rng.chance(open ? 0.003 : 0.0012)) adoptScript(ctx, l, 'syllabary', rng, lead, writers, `Over ${count(years(ctx.tick - now.sinceTick), 'year')} writers in ${lead.name} came to use the word signs of ${now.name} for their sound alone`, learned)
  } else if (alphabetic && (now.kind === 'logographic' || now.kind === 'syllabary')) {
    const news = w.tech.log.findLast((x) => x.settlementId === lead.id && x.how !== '' && x.eventId > 0 && x.tick > now.sinceTick)?.eventId ?? 0
    if (rng.chance(0.03)) adoptScript(ctx, l, soundScript(l), rng, lead, writers, `${lead.name} knew the principle of the alphabet, which needs ${signCount(l, soundScript(l))} signs for ${l.name} instead of the many of ${now.name}`, news)
  } else if (now.kind === 'abjad' && l.vowels.length > 3 && rng.chance(0.0015)) {
    adoptScript(ctx, l, 'alphabet', rng, lead, writers, `${l.name} has ${l.vowels.length} vowels, too many for a script that leaves them out`, 0)
  }
}
function adoptScript(ctx: SimContext, l: Language, kind: Script['kind'], rng: Rng, lead: Settlement, writers: Settlement[], cause: string, causeId: number): void {
  const old = l.script
  l.script = { kind, name: scriptName(ctx.w, l, kind, rng), sinceTick: ctx.tick }
  const signs = signCount(l, kind)
  ctx.emit({
    type: 'writing', importance: 2, title: old ? `${l.name} is written in a new way` : `${l.name} is written down`,
    description: `The ${l.script.name} script uses ${SCRIPT_WORDS[kind]}${signs ? `, ${signs} in all` : ''}. It ${old ? (old.name === l.script.name ? 'grew out of the older signs of the same name' : `replaces ${old.name}`) : 'is the first script of the language'} and is used in ${count(writers.length, 'settlement')}, first in ${lead.name}.`,
    cause, causes: [causeId], cell: lead.cell, settlements: writers.map((s) => s.id), civs: writers.map((s) => s.civId), consequences: [`Written ${l.name} changes more slowly than the spoken language did`], data: { languageId: l.id, script: l.script.name, kind, signs },
  })
}

// ───────── speakers and extinction
/** Counts speakers from the people themselves and closes languages nobody speaks. */
export function countSpeakers(ctx: SimContext, scope: YearScope): void {
  const { w } = ctx
  const p = w.people
  const n = new Uint32Array(w.languages.nextId)
  const { language, dead, count: rows } = p
  for (let r = 0; r < rows; r++) if (dead[r] === 0) n[language[r]!]!++
  for (const l of w.languages) {
    const before = l.speakers
    l.speakers = n[l.id]!
    if (l.speakers > 0) l.endedTick = -1
    // A language is created before its first speakers are; give them a year to appear.
    else if (l.endedTick < 0 && (before > 0 || ctx.tick - l.foundedTick > 4)) extinct(ctx, l, scope)
  }
}
function extinct(ctx: SimContext, l: Language, scope: YearScope): void {
  const { w } = ctx
  l.endedTick = ctx.tick
  l.dialects = []
  for (const s of ctx.settlements()) if (s.languageId === l.id) refreshMajority(ctx, s, ctx.residents(s.id))
  for (const c of w.civs) if (c.endedTick < 0 && c.languageId === l.id) c.languageId = w.settlements.get(c.capitalId)?.languageId ?? c.languageId
  const last = w.history.pendingDead.findLast((d) => d.language === l.id && ctx.tick - d.died <= 1)
  const shift = scope.shifts.get(l.id)
  const to = shift && w.languages.get(shift.to)
  const home = w.settlements.get(last?.settlement ?? 0) ?? shift?.settlement ?? w.settlements.get(l.standardId ?? 0)
  const heirs = w.languages.filter((x) => x.parentId === l.id && x.endedTick < 0).map((x) => x.name)
  const age = years(ctx.tick - l.foundedTick)
  ctx.emit({
    type: 'language_ended', importance: 2, title: `${l.name} has no speakers left`,
    description: `Nobody speaks ${l.name} any more. It had ${l.parentId ? `been a language of its own for ${count(age, 'year')}` : `been spoken for ${count(age, 'year')} or more`}${heirs.length ? `; its daughter ${heirs.length === 1 ? 'language' : 'languages'} ${heirs.join(' and ')} ${heirs.length === 1 ? 'is' : 'are'} still spoken` : ''}.`,
    cause: last ? `The last speaker, ${`${last.given} ${last.family}`.trim()}, died${home ? ` in ${home.name}` : ''} (${last.cause})`
      : shift && to ? `The last families who spoke it, in ${shift.settlement.name}, had taken up ${to.name}` : 'The communities that spoke it no longer exist',
    causes: last ? [last.deathEvent] : [], cell: home?.cell ?? -1, people: last ? [last.id] : [], settlements: home ? [home.id] : [], civs: home ? [home.civId] : [], data: { languageId: l.id, years: age },
  })
}
