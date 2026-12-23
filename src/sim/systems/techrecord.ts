/** Writes finds, arrivals and losses of technology into people, settlements, tech state and history. */
import { FLAG, MODS, N_SKILLS, OCCUPATIONS, TECH_INDEX, TECH_WORDS } from '../constants.ts'
import type { Mod, Tech } from '../constants.ts'
import { bitClear, bitHas, bitSet } from '../core/bitset.ts'
import type { Rng } from '../core/rng.ts'
import type { EmitInput, Settlement, SimContext, World } from '../types.ts'
import { nounOf, TECH_DEFS } from './techdefs.ts'
import type { TechDef } from './techdefs.ts'
import { canLearn, learn } from './techlearn.ts'
import { ADDITIVE, refreshMods } from './techmods.ts'
import { ADULT, SKILL_OF, talent } from './techrules.ts'

export const placeName = (s: Settlement): string => (s.mobile ? `the ${s.name} band` : s.name)
export const capital = (x: string): string => x.charAt(0).toUpperCase() + x.slice(1)
export const listed = (xs: string[]): string => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)
const years = (ticks: number): string => { const n = Math.max(1, Math.round(ticks / 4)); return n === 1 ? '1 year' : `${n} years` }
/** "Ana Tarun, a 34-year-old crafter". */
export function introduce(w: World, r: number): string {
  const p = w.people, age = Math.floor(p.ageYears(r, w.tick)), job = OCCUPATIONS[p.occupation[r]]
  const an = age === 8 || age === 11 || age === 18 || (age >= 80 && age < 90)
  return `${p.fullName(r)}, ${an ? 'an' : 'a'} ${age}-year-old ${!job || job === 'none' || job === 'child' ? 'resident' : job}`
}

const GAIN: Partial<Record<Mod, (place: string, p: number) => string>> = {
  forage: (s, p) => `Gathering in ${s} brings in ${p} percent more`, hunt: (s, p) => `Hunters from ${s} bring back ${p} percent more`, fish: (s, p) => `Catches in ${s} are ${p} percent larger`,
  farm: (s, p) => `Fields around ${s} yield ${p} percent more`, herd: (s, p) => `Herds in ${s} yield ${p} percent more`, mine: (s, p) => `Miners in ${s} dig ${p} percent more`, craft: (s, p) => `Workshops in ${s} make ${p} percent more`,
  build: (s, p) => `Building in ${s} goes ${p} percent faster`, storage: (s, p) => `Food in ${s} keeps ${p} percent better`, land_travel: (s, p) => `Journeys overland from ${s} are ${p} percent faster`,
  medicine: (s, p) => `Healers in ${s} are ${p} percent more effective`, sanitation: (s, p) => `Water and waste in ${s} are handled ${p} percent better`, attack: (s, p) => `Fighters from ${s} strike ${p} percent harder`,
  defense: (s, p) => `${capital(s)} is ${p} percent harder to take`, research: (s, p) => `New ideas in ${s} come ${p} percent faster`, communication: (s, p) => `News travels ${p} percent faster to and from ${s}`,
  warmth: (s, p) => `Homes and clothing in ${s} hold ${p} percent more warmth`, housing: (s, p) => `Homes in ${s} are ${p} percent better`, leisure: (s, p) => `People in ${s} have ${p} percent more to enjoy`, trade: (s, p) => `Trade through ${s} moves ${p} percent more`,
}
/** The three largest changes in what a settlement can do, measured from its mods before and after. */
function changes(before: Float32Array, s: Settlement): string[] {
  const out: [number, string][] = []
  MODS.forEach((m, k) => {
    const say = GAIN[m]
    if (m === 'sea_travel' && s.mods[k] > before[k] + 0.05) out.push([0.3, `Boats from ${placeName(s)} can go farther from shore`])
    if (ADDITIVE[k] || !say || before[k] <= 0) return
    const gain = s.mods[k] / before[k] - 1
    if (gain > 0.015) out.push([gain, say(placeName(s), Math.round(gain * 100))])
  })
  return out.sort((a, b) => b[0] - a[0]).slice(0, 3).map((x) => x[1])
}

/** Adult most likely to have the idea: talent, skill in the field, and chance. -1 when nobody could follow it. */
export function pickInventor(ctx: SimContext, rows: readonly number[], tech: number, rng: Rng): number {
  const { w } = ctx, p = w.people
  const able: number[] = [], weight: number[] = []
  for (const r of rows) {
    if (p.dead[r] || p.ageYears(r, ctx.tick) < ADULT || !canLearn(w, r, tech)) continue
    const t = talent(w, r)
    able.push(r)
    weight.push(t * t * (0.15 + p.skills[r * N_SKILLS + SKILL_OF[tech]] / 255))
  }
  return able.length ? able[rng.weighted(weight)] : -1
}
/** Hands a technology to a few capable residents besides `first`, so that it does not hang on one life. */
function shareWith(ctx: SimContext, rows: readonly number[], tech: number, first: number, rng: Rng): void {
  const { w } = ctx, p = w.people
  let left = Math.min(6, 1 + Math.floor(rows.length / 25))
  for (let tries = 0; tries < 40 && left > 0 && rows.length > 0; tries++) {
    const r = rng.pick(rows)
    if (r === first || p.dead[r] || p.ageYears(r, ctx.tick) < 13 || bitHas(p.knowledge, tech, r * TECH_WORDS) || !canLearn(w, r, tech)) continue
    learn(w, r, tech)
    left--
  }
}
/** Marks a settlement as practising a technology. */
function practise(ctx: SimContext, s: Settlement, tech: number): void {
  if (bitHas(s.known, tech)) return
  bitSet(s.known, tech)
  ctx.w.tech.holders[tech]++
  const civ = ctx.w.civs.get(s.civId)
  if (civ) bitSet(civ.known, tech)
}

const FAME = [0, 0.6, 1.5, 4, 9, 18]
export interface Find {
  /** Row of the inventor. */
  row: number
  /** What drove it, for tech.first and the log: "by accident", "out of curiosity". */
  by: string
  /** Replaces the whole phrase when it was not worked out here at all. */
  how?: string
  cause: string
  causes: number[]
  /** Sentence about how it happened. */
  text: string
}
const lastLoss = (w: World, tech: number): number => w.tech.log.findLast((e) => e.tech === tech && e.personId === 0 && e.how.startsWith('lost'))?.tick ?? -1

/** A person finds or makes something nobody around them knew. Handles the first time ever, rediscovery and independent invention. */
export function recordFind(ctx: SimContext, s: Settlement, tech: number, f: Find, rng: Rng): number {
  const { w } = ctx, p = w.people, d = TECH_DEFS[tech], name = p.fullName(f.row), id = p.id[f.row], where = placeName(s)
  const first = w.tech.first[tech], again = first !== null && w.tech.holders[tech] === 0
  const importance = (first === null ? d.impact : Math.max(1, d.impact - (again ? 1 : 2))) as EmitInput['importance']
  const before = s.mods.slice()
  learn(w, f.row, tech)
  shareWith(ctx, ctx.residents(s.id), tech, f.row, rng)
  practise(ctx, s, tech)
  refreshMods(ctx, s)

  const gone = again ? lastLoss(w, tech) : -1
  const standing = first === null ? 'No one in the world is known to have done this before.'
    : again ? `The skill had died out ${gone >= 0 ? `${years(ctx.tick - gone)} earlier` : 'long before'}; ${first.inventorId ? `${first.inventorName} was the first to have it, in year ${Math.floor(first.tick / 4)}` : 'their ancestors had known it'}.`
      : `People elsewhere already knew it, but no word of it had reached ${where}.`
  const verb = again ? 'rediscovered' : d.kind === 'discovery' ? 'discovered' : 'invented'
  const how = f.how ?? `${first !== null && !again ? 'independently ' : ''}${verb} ${f.by}`
  const eventId = ctx.emit({
    type: d.kind, importance, title: `${name} of ${where} ${verb} ${nounOf(d)}`, description: `${f.text} ${standing} ${d.description}`,
    cause: f.cause, causes: f.causes, cell: s.cell, people: [id], settlements: [s.id], civs: [s.civId], consequences: changes(before, s),
    data: { tech: d.id, first: first === null ? 'yes' : 'no', residents: s.population },
  })
  if (first === null) w.tech.first[tech] = { tick: ctx.tick, inventorId: id, inventorName: name, settlementId: s.id, civId: s.civId, how, eventId }
  w.tech.log.push({ tech, tick: ctx.tick, settlementId: s.id, civId: s.civId, personId: id, how, eventId })
  p.fame[f.row] += FAME[d.impact] * (first === null ? 1 : again ? 0.5 : 0.25)
  p.flags[f.row] |= FLAG.inventor
  p.status[f.row] = Math.min(1, p.status[f.row] + 0.04 * d.impact)
  p.remember(f.row, 'discovery', 40 + 10 * d.impact, ctx.tick, tech)
  return eventId
}

/** True when no other place of the same realm, or of the same culture for the independent, practises it. */
export const newToPeople = (places: readonly Settlement[], s: Settlement, tech: number): boolean =>
  !places.some((o) => o !== s && (s.civId ? o.civId === s.civId : o.cultureId === s.cultureId) && bitHas(o.known, tech))
const peopleName = (w: World, s: Settlement): string => w.civs.get(s.civId)?.name ?? `the ${w.cultures.get(s.cultureId)?.name ?? s.name} people`

export interface Arrival { from?: Settlement; /** Built around the introduction of the person who brought or learned it. */ text: (who: string) => string; cause: string; causes: number[] }
/** History takes note that a people has gained a technology. `before` = mods before it came. */
export function announce(ctx: SimContext, s: Settlement, tech: number, row: number, before: Float32Array, o: Arrival): number {
  const { w } = ctx, d = TECH_DEFS[tech]
  // Small improvements pass from hand to hand unnoticed by any chronicle.
  if (d.impact < 3) return 0
  // Nor is it news when one people more takes up what several neighbours already live by.
  let known = 0
  for (const c of w.civs) if (c.endedTick < 0 && c.id !== s.civId && bitHas(c.known, tech)) known++
  if (known >= 3) return 0
  return ctx.emit({
    type: 'knowledge_spread', importance: d.impact >= 4 ? 2 : 1, title: `${capital(nounOf(d))} reached ${peopleName(w, s)}`,
    description: `${o.text(introduce(w, row))} ${d.description}`, cause: o.cause, causes: [w.tech.first[tech]?.eventId ?? 0, ...o.causes], cell: s.cell,
    people: [w.people.id[row]], settlements: [s.id, o.from?.id ?? 0], civs: [s.civId, o.from?.civId ?? 0], consequences: changes(before, s), data: { tech: d.id },
    key: `technology:reach:${d.id}:${s.civId ? `civ${s.civId}` : `culture${s.cultureId}`}`, keyYears: 150,
  })
}
/** Residents take up a technology from outside; with `news`, history takes note. False when nobody here could follow it. */
export function adopt(ctx: SimContext, s: Settlement, tech: number, rng: Rng, news?: Arrival): boolean {
  const { w } = ctx, rows = ctx.residents(s.id), row = pickInventor(ctx, rows, tech, rng)
  if (row < 0) return false
  learn(w, row, tech)
  shareWith(ctx, rows, tech, row, rng)
  practise(ctx, s, tech)
  if (news) {
    const before = s.mods.slice()
    refreshMods(ctx, s)
    announce(ctx, s, tech, row, before, news)
  }
  return true
}

/** Records a discovery or arrival of a technology with event, inventor and knowledge changes. With an inventor, or when nobody practises it anywhere, it counts as a find; otherwise as an arrival. Returns the event id, 0 when nothing changed. */
export function grantTech(ctx: SimContext, s: Settlement, tech: Tech, how: string, inventorId = 0, causes: number[] = []): number {
  const { w } = ctx, p = w.people, t = TECH_INDEX[tech]
  if (bitHas(s.known, t) || s.endedTick >= 0) return 0
  const rows = ctx.residents(s.id), rng = ctx.rng(`technology:grant:${s.id}:${tech}`)
  if (rows.length === 0) return 0
  const cause = how.replace(/\.$/, '') || `${capital(placeName(s))} was shown how`
  let row = inventorId ? p.row(inventorId) : pickInventor(ctx, rows, t, rng)
  // A gift can go beyond what anyone could have worked out alone: the ablest adult receives it.
  if (row < 0 || p.dead[row]) row = rows.reduce((a, r) => (p.bornTick[r] <= ctx.tick - ADULT * 4 && (a < 0 || talent(w, r) > talent(w, a)) ? r : a), -1)
  if (row < 0) row = rows.reduce((a, r) => (p.bornTick[r] < p.bornTick[a] ? r : a), rows[0])
  if (inventorId || w.tech.first[t] === null || w.tech.holders[t] === 0) {
    return recordFind(ctx, s, t, { row, by: '', how: cause, cause, causes, text: `${introduce(w, row)}, was the first in ${placeName(s)} to practise ${nounOf(TECH_DEFS[t])}. ${cause}.` }, rng)
  }
  const before = s.mods.slice()
  learn(w, row, t)
  shareWith(ctx, rows, t, row, rng)
  practise(ctx, s, t)
  refreshMods(ctx, s)
  const d = TECH_DEFS[t]
  return ctx.emit({
    type: 'knowledge_spread', importance: d.impact >= 4 ? 2 : 1, title: `${capital(placeName(s))} took up ${nounOf(d)}`, description: `${introduce(w, row)}, was the first there to use it. ${cause}. ${d.description}`,
    cause, causes: [w.tech.first[t]?.eventId ?? 0, ...causes], cell: s.cell, people: [p.id[row]], settlements: [s.id], civs: [s.civId], consequences: changes(before, s), data: { tech },
  })
}

/** Notes that a technology has vanished from the whole world, or only from one people. */
export function recordLoss(ctx: SimContext, s: Settlement, tech: number, o: { total: boolean; cause: string; causes: number[]; text: string }): number {
  const { w } = ctx, d: TechDef = TECH_DEFS[tech]
  const first = w.tech.first[tech]
  const copy = w.settlements.find((x) => x.endedTick < 0 && bitHas(x.recorded, tech))
  const written = copy ? ` A written account of it survives in ${placeName(copy)}.` : ' No written account of it is left.'
  const eventId = ctx.emit({
    type: 'knowledge_lost', importance: (o.total ? Math.max(1, d.impact - 1) : 1) as EmitInput['importance'],
    title: o.total ? `The last knowledge of ${nounOf(d)} was lost` : `${capital(peopleName(w, s))} lost ${nounOf(d)}`,
    description: `${o.text}${o.total ? ` Nobody in the world practises it any more.${written}` : ''}`,
    cause: o.cause, causes: [...o.causes, first?.eventId ?? 0], cell: s.cell, settlements: [s.id], civs: [s.civId], data: { tech: d.id },
    key: `technology:loss:${d.id}:${o.total ? 'world' : s.id}`, keyYears: o.total ? 1 : 60,
  })
  if (o.total) w.tech.log.push({ tech, tick: ctx.tick, settlementId: s.id, civId: s.civId, personId: 0, how: 'lost when the last people who practised it were gone', eventId })
  return eventId
}

/** Removes a technology from everyone in a settlement and from its writings (loss, god mode). */
export function removeTech(ctx: SimContext, s: Settlement, tech: Tech, cause: string): void {
  const { w } = ctx, t = TECH_INDEX[tech]
  if (!bitHas(s.known, t) && !bitHas(s.recorded, t)) return
  for (const r of ctx.residents(s.id)) bitClear(w.people.knowledge, t, r * TECH_WORDS)
  bitClear(s.recorded, t)
  if (!bitHas(s.known, t)) return
  bitClear(s.known, t)
  if (w.tech.holders[t] > 0) w.tech.holders[t]--
  refreshMods(ctx, s)
  recordLoss(ctx, s, t, { total: w.tech.holders[t] === 0, cause, causes: [], text: `${capital(placeName(s))} no longer knows ${nounOf(TECH_DEFS[t])}. ${capital(cause.replace(/\.$/, ''))}.` })
}
