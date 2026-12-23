import { FLAG, N_PERSONALITY, N_SKILLS, OCCUPATIONS, PERSONALITY, SKILLS, TRAITS } from '../../constants.ts'
import type { PersonalityTrait, Skill } from '../../constants.ts'
import { clamp, clamp01 } from '../../core/dmath.ts'
import type { Civ, Government, SimContext, World } from '../../types.ts'
import { ideologicalAffinity } from '../ideology.ts'
import { cultureAxis, formOf } from './forms.ts'
import { ADULT_TICKS, deathOf, hasLaw, topRows } from './polity.ts'
import { pickRegent, regentRole, rulerOf, underAge } from './regent.ts'

const PE = Object.fromEntries(PERSONALITY.map((a, i) => [a, i])) as Record<PersonalityTrait, number>
const SK = Object.fromEntries(SKILLS.map((a, i) => [a, i])) as Record<Skill, number>
const COGNITION = TRAITS.indexOf('cognition')
const PRIEST = OCCUPATIONS.indexOf('priest'), SOLDIER = OCCUPATIONS.indexOf('soldier')

const temper = (w: World, row: number, t: PersonalityTrait): number => w.people.personality[row * N_PERSONALITY + PE[t]]! / 255
const skill = (w: World, row: number, s: Skill): number => w.people.skills[row * N_SKILLS + SK[s]]! / 255

/** How a leader's personality and skill bear on rule, each 0..1. */
export interface Character { aggression: number; ambition: number; caution: number; openness: number; honesty: number; empathy: number; skill: number }
const ORDINARY: Character = { aggression: 0.5, ambition: 0.5, caution: 0.5, openness: 0.5, honesty: 0.5, empathy: 0.5, skill: 0.3 }
export function characterOf(w: World, personId: number): Character {
  const r = w.people.row(personId)
  if (r < 0) return ORDINARY
  const t = (k: PersonalityTrait): number => temper(w, r, k)
  return {
    aggression: 0.7 * t('aggression') + 0.3 * t('risk_tolerance'), ambition: t('ambition'), caution: t('caution'), openness: 0.5 * t('curiosity') + 0.5 * t('adaptability'),
    honesty: clamp01(0.35 + 0.5 * (t('cooperation') + t('empathy') - t('ambition'))), empathy: t('empathy'), skill: 0.75 * skill(w, r, 'leadership') + 0.25 * skill(w, r, 'scholarship'),
  }
}

export interface Claim { row: number; score: number; how: string }
type Rule = Government['succession']

/** Everyone living in the civ who could rule. */
function pool(ctx: SimContext, civ: Civ): number[] {
  const p = ctx.w.people
  const out: number[] = []
  for (const s of ctx.settlements()) {
    if (s.civId !== civ.id) continue
    for (const r of ctx.residents(s.id)) if (ctx.tick - p.bornTick[r]! >= ADULT_TICKS && !(p.flags[r]! & (FLAG.captive | FLAG.exile))) out.push(r)
  }
  return out
}
/** Few follow somebody too frail for the work: 1 up to the age of 55, 0.4 at 80. */
const vigour = (w: World, r: number): number => 1 - clamp((w.people.ageYears(r, w.tick) - 55) / 42, 0, 0.6)
const standing = (w: World, r: number): number => vigour(w, r) * (0.55 * w.people.status[r]! + 0.3 * skill(w, r, 'leadership') + 0.15 * temper(w, r, 'ambition'))
/** Weariness with a leader who has already served more than one full term. */
function fatigue(ctx: SimContext, civ: Civ): number {
  const reign = civ.leaders.at(-1), { term } = civ.government
  return term > 0 && reign && reign.toTick < 0 ? 0.22 * Math.max(0, (ctx.tick - reign.fromTick) / term - 1) : 0
}

/** Ranks who may rule under a succession rule, best claim first. Elections are decided separately by vote. */
export function claimants(ctx: SimContext, civ: Civ, rule: Rule = civ.government.succession, rows: readonly number[] = pool(ctx, civ)): Claim[] {
  const { w } = ctx
  const p = w.people
  const incumbent = p.row(civ.leaderId), tired = fatigue(ctx, civ)
  const by = (how: string, score: (r: number) => number): Claim[] => topRows(rows, 4, tired ? (r) => score(r) - (r === incumbent ? tired : 0) : score).map((x) => ({ ...x, how }))
  switch (rule) {
    case 'heir': return heirs(ctx, civ, rows)
    case 'elder':
      return by('chosen by the elders', (r) => 0.35 * clamp01(p.ageYears(r, ctx.tick) / 50) * vigour(w, r) + 0.25 * p.status[r]! + 0.25 * skill(w, r, 'leadership') + 0.15 * temper(w, r, 'cooperation'))
    case 'council':
      return by('chosen by a council of leading families', (r) => 0.45 * standing(w, r) + 0.3 * clamp01(p.wealth[r]! / 12) + 0.15 * temper(w, r, 'sociability') + (p.flags[r]! & FLAG.noble ? 0.1 : 0))
    case 'strength':
      return by('took power by strength', (r) => vigour(w, r) * (0.3 * skill(w, r, 'fighting') + 0.15 * temper(w, r, 'aggression') + 0.2 * temper(w, r, 'ambition') + 0.2 * skill(w, r, 'leadership')
        + (p.flags[r]! & FLAG.commander ? 0.3 : p.army[r] || p.occupation[r] === SOLDIER ? 0.15 : 0)))
    case 'clergy': {
      const faith = w.religions.get(civ.religionId)
      const believers = by('named by the clergy', (r) => (p.religion[r] !== civ.religionId ? 0 : 0.4 * skill(w, r, 'ritual') + 0.2 * skill(w, r, 'leadership') + 0.2 * p.status[r]!
        + (p.id[r] === faith?.leaderId ? 0.5 : 0) + (p.occupation[r] === PRIEST || p.flags[r]! & FLAG.clergy ? 0.4 : 0)))
      return believers.length ? believers : claimants(ctx, civ, 'elder', rows)
    }
    case 'merit':
      return by('appointed for learning and ability', (r) => 0.35 * skill(w, r, 'scholarship') + (0.25 * p.trait(r, COGNITION)) / 255 + 0.15 * skill(w, r, 'engineering') + 0.15 * skill(w, r, 'leadership') + 0.1 * p.status[r]!)
    case 'election':
      return by('acclaimed without a vote', (r) => standing(w, r))
  }
}

/** Children by age, then brothers and sisters, then the most powerful outsiders. */
function heirs(ctx: SimContext, civ: Civ, rows: readonly number[]): Claim[] {
  const { w } = ctx
  const p = w.people
  const last = civ.leaders.at(-1)
  const id = last?.personId ?? civ.leaderId
  const out: Claim[] = []
  if (id > 0) {
    const [mother, father] = last?.parents ?? [0, 0]
    const children: number[] = [], siblings: number[] = []
    for (let r = 0; r < p.count; r++) {
      const m = p.mother[r]!, f = p.father[r]!
      const child = m === id || f === id
      if (!child && !(mother > 0 && m === mother) && !(father > 0 && f === father)) continue
      if (p.dead[r] || p.id[r] === id || p.flags[r]! & FLAG.exile || w.settlements.get(p.settlement[r]!)?.civId !== civ.id) continue
      if (child) children.push(r)
      else if (ctx.tick - p.bornTick[r]! >= ADULT_TICKS) siblings.push(r)
    }
    const older = (a: number, b: number): number => p.bornTick[a]! - p.bornTick[b]! || p.id[a]! - p.id[b]!
    const from = last ? ` from ${last.name}` : ''
    children.sort(older).slice(0, 4).forEach((r, i) => {
      const age = Math.floor(p.ageYears(r, ctx.tick))
      if (age >= 16) out.push({ row: r, score: 1 - 0.06 * i, how: `inherited${from} as ${p.sex[r] ? 'son' : 'daughter'}` })
      else if (age >= 3) out.push({ row: r, score: 0.6 - 0.03 * i, how: `inherited${from} as a child of ${age}` })
    })
    siblings.sort(older).slice(0, 2).forEach((r, i) => out.push({ row: r, score: 0.56 - 0.05 * i, how: `inherited${from} as ${p.sex[r] ? 'brother' : 'sister'}` }))
  }
  for (const { row, score } of topRows(rows, 3, (r) => standing(w, r))) if (!out.some((c) => c.row === row)) out.push({ row, score: 0.55 * score, how: last ? 'claimed power when the ruling family had no closer heir' : 'accepted as the most respected person' })
  return out.sort((a, b) => b.score - a.score || p.id[a.row]! - p.id[b.row]!)
}

export interface Ballot { winner: number; votes: number; turnout: number; runnerUp: number; runnerUpVotes: number; field: number }

/** Every entitled adult votes for the candidate closest in ideas, home, faith and acquaintance. */
export function holdElection(ctx: SimContext, civ: Civ, rows: readonly number[] = pool(ctx, civ)): Ballot | null {
  const { w } = ctx
  const p = w.people
  if (rows.length === 0) return null
  const field: number[] = []
  const enter = (r: number): void => { if (r >= 0 && !p.dead[r] && field.length < 5 && !field.includes(r) && rows.includes(r)) field.push(r) }
  const incumbent = p.row(civ.leaderId)
  if (incumbent >= 0 && p.ageYears(incumbent, ctx.tick) < 72) enter(incumbent)
  for (const f of [...civ.factions].sort((a, b) => b.support - a.support || a.id - b.id).slice(0, 3)) enter(p.row(f.leaderId))
  for (const { row } of topRows(rows, 5, (r) => standing(w, r))) if (field.length < 4) enter(row)
  if (field.length === 0) return null

  const g = civ.government
  const rng = ctx.rng(`politics:election:${civ.id}`)
  const tired = fatigue(ctx, civ)
  const appeal = field.map((r) => 0.5 * skill(w, r, 'leadership') + 0.25 * temper(w, r, 'sociability') + 0.3 * p.status[r]! - (r === incumbent ? tired : 0))
  const closeness = field.map(() => new Map<number, number>())
  let mean = 0
  for (const r of rows) mean += p.wealth[r]! / rows.length
  const everyone = g.kind === 'democracy' || hasLaw(civ, 'universal_suffrage')
  const votes = new Array<number>(field.length).fill(0)
  let turnout = 0
  for (const v of rows) {
    if (!everyone && p.wealth[v]! < mean && p.status[v]! < 0.35) continue
    const home = p.settlement[v]!
    let choice = 0, best = -Infinity
    for (let i = 0; i < field.length; i++) {
      const c = field[i]!
      const idea = p.ideology[v]!
      let near = closeness[i]!.get(idea)
      if (near === undefined) { near = ideologicalAffinity(w, idea, p.ideology[c]!); closeness[i]!.set(idea, near) }
      let x = appeal[i]! + 0.8 * near + rng.next() * 0.45 + p.affinity(v, p.id[c]!) / 120
      if (p.settlement[c] === home) x += 0.3
      if (p.religion[c] === p.religion[v]) x += 0.2
      if (p.culture[c] === p.culture[v]) x += 0.15
      if (c === incumbent) x += 0.9 * (g.legitimacy - 0.5) - 0.5 * p.stress[v]!
      if (x > best) { best = x; choice = i }
    }
    votes[choice]!++
    turnout++
  }
  if (turnout === 0) return null
  const order = field.map((_, i) => i).sort((a, b) => votes[b]! - votes[a]! || p.id[field[a]!]! - p.id[field[b]!]!)
  const second = order[1]
  return { winner: field[order[0]!]!, votes: votes[order[0]!]!, turnout, runnerUp: second === undefined ? -1 : field[second]!, runnerUpVotes: second === undefined ? 0 : votes[second]!, field: field.length }
}

/** Applies the succession rule: a vote, or the best claim. Returns the claims so callers can see how contested it was. */
export function chooseLeader(ctx: SimContext, civ: Civ): { row: number; how: string; claims: Claim[] } | null {
  const rows = pool(ctx, civ)
  if (civ.government.succession === 'election') {
    const b = holdElection(ctx, civ, rows)
    if (!b) return null
    const claims = [b.winner, b.runnerUp].filter((r) => r >= 0).map((row, i) => ({ row, score: (i ? b.runnerUpVotes : b.votes) / b.turnout, how: 'stood for election' }))
    return { row: b.winner, how: b.field > 1 ? `elected with ${b.votes} of ${b.turnout} votes against ${b.field - 1} other candidate${b.field > 2 ? 's' : ''}` : `elected unopposed by ${b.votes} voters`, claims }
  }
  const claims = claimants(ctx, civ, civ.government.succession, rows)
  return claims[0] ? { row: claims[0].row, how: claims[0].how, claims } : null
}

/** Closes the current reign without naming a successor. */
export function endReign(ctx: SimContext, civ: Civ, reason: string): void {
  const p = ctx.w.people
  const r = p.row(civ.leaderId)
  if (r >= 0 && !ctx.w.civs.find((c) => c !== civ && c.endedTick < 0 && c.leaderId === civ.leaderId)) p.flags[r]! &= ~FLAG.leader
  const last = civ.leaders.at(-1)
  if (last && last.toTick < 0) { last.toTick = ctx.tick; last.end = reason }
  civ.leaderId = 0
}

/** How a reign closes when an elected leader makes way for the next. */
export const TERM_ENDED = 'left office at the end of a term'

/** Lets a contest for leadership happen when the current term runs out. */
export function scheduleContest(ctx: SimContext, civ: Civ, inTicks = civ.government.term): void {
  const g = civ.government
  g.nextContestTick = g.term > 0 || inTicks > 0 ? ctx.tick + Math.max(1, inTicks) : -1
  if (g.nextContestTick > 0) ctx.schedule(g.nextContestTick, 'politics:contest', { civId: civ.id, due: g.nextContestTick })
}

export const titleOf = (civ: Civ, sex: number): string => formOf(civ).title[sex ? 1 : 0]

/**
 * Puts a living person in charge, closing the previous reign, and records it. personId 0 = choose by the succession rule.
 * Returns the event id, or 0 when nobody can rule or the person already does.
 */
export function installLeader(ctx: SimContext, civ: Civ, personId: number, how: string, causes: number[] = [], o: { cause?: string; end?: string } = {}): number {
  const { w } = ctx
  const p = w.people
  if (personId === 0) {
    const best = chooseLeader(ctx, civ)
    if (!best) return 0
    personId = p.id[best.row]!
    how ||= best.how
  }
  const row = p.row(personId)
  if (row < 0 || p.dead[row]) return 0
  const open = civ.leaders.at(-1)
  if (civ.leaderId === personId && open?.personId === personId && open.toTick < 0) return 0
  how ||= 'took over the leadership'
  const previous = open?.name
  const death = civ.leaderId && !p.isAlive(civ.leaderId) ? deathOf(w, civ.leaderId) : undefined
  if (civ.leaderId !== personId || open) endReign(ctx, civ, o.end ?? (death ? `died (${death.cause})` : 'replaced'))

  const g = civ.government
  const title = titleOf(civ, p.sex[row]!)
  civ.leaderId = personId
  civ.leaders.push({ personId, name: p.fullName(row), fromTick: ctx.tick, toTick: -1, how, end: '', parents: [p.mother[row]!, p.father[row]!] })
  const regentId = underAge(w, civ) ? pickRegent(w, civ) : 0
  if (regentId) {
    const reign = civ.leaders.at(-1)!
    reign.regentId = regentId
    const own = p.sex[row] ? 'his' : 'her'
    how = reign.how = `${how}, with ${own} ${regentRole(w, civ, regentId)} ${p.fullName(p.row(regentId))} ruling in ${own} name`
  }
  p.flags[row]! |= FLAG.leader
  p.status[row] = Math.max(p.status[row]!, 0.9)
  p.fame[row]! += clamp(1 + civ.population / 250, 3, 14)
  p.remember(row, 'honour', 85, ctx.tick)
  if (g.succession === 'heir') {
    p.flags[row]! |= FLAG.noble
    for (let r = 0; r < p.count; r++) if (p.mother[r] === personId || p.father[r] === personId || p.spouse[r] === personId) p.flags[r]! |= FLAG.noble
  }
  if (g.term > 0 && g.nextContestTick <= ctx.tick) scheduleContest(ctx, civ)

  // In a small people the next leader is part of the story of the last one's death, not another story.
  if (death && civ.population < 150) {
    ctx.consequence(death.id, `${p.fullName(row)} became ${title} of ${civ.name}: ${how}`)
    return death.id
  }
  const home = w.settlements.get(p.settlement[row]!)
  const capital = w.settlements.get(civ.capitalId) ?? home
  const age = Math.floor(p.ageYears(row, ctx.tick))
  return ctx.emit({
    type: 'leader_change', importance: civ.population >= 1500 ? 3 : civ.population >= 250 ? 2 : 1, title: `${p.fullName(row)} became ${title} of ${civ.name}`,
    description: `${p.fullName(row)}${home ? ` of ${home.name}` : ''}, aged ${age}, became ${title} of ${civ.name}${previous ? `, following ${previous}` : ''}. Path to power: ${how}.`,
    cause: o.cause ?? (death ? `${previous} died: ${death.cause}` : previous ? `The rule of ${previous} ended` : `${civ.name} needed a leader`),
    causes: death ? [death.id, ...causes] : causes, cell: capital?.cell ?? -1, people: [personId, open?.personId ?? 0, regentId], settlements: capital ? [capital.id] : [], civs: [civ.id],
    data: { how, age, government: g.kind },
    // Where terms end every few years the office changes hands all the time: one line a decade, the full list stays with the civ.
    ...(g.term > 0 && open && open.toTick === ctx.tick && open.end === TERM_ENDED ? { key: `politics:term:${civ.id}`, keyYears: 12 } : {}),
  })
}

/** Yearly: a regent who died or left is replaced, and gives way once the leader has grown up. */
export function tendRegency(ctx: SimContext, civ: Civ): void {
  const { w } = ctx, p = w.people, reign = civ.leaders.at(-1), child = p.row(civ.leaderId)
  if (!reign || reign.toTick >= 0 || child < 0) return
  const old = reign.regentId ?? 0, name = p.fullName(child), former = old && p.isAlive(old) ? p.fullName(p.row(old)) : 'the regent'
  const tell = (title: string, description: string, cause: string, people: number[]): void => {
    ctx.emit({ type: 'leader_change', importance: 1, title, description, cause, cell: w.settlements.get(civ.capitalId)?.cell ?? -1, people, settlements: [civ.capitalId], civs: [civ.id] })
  }
  if (!underAge(w, civ)) {
    if (!old) return
    delete reign.regentId
    tell(`${name} came of age and took over the rule of ${civ.name}`, `${name} had led ${civ.name} in name since childhood. From now on ${p.sex[child] ? 'he' : 'she'} decides in place of ${former}.`, `${name} turned ${Math.floor(p.ageYears(child, ctx.tick))}`, [civ.leaderId, old])
    return
  }
  const now = rulerOf(w, civ)
  if (now === old || now === civ.leaderId) return
  reign.regentId = now
  if (old) tell(`${p.fullName(p.row(now))} became regent of ${civ.name}`, `${p.fullName(p.row(now))}, ${regentRole(w, civ, now)} of ${name}, now rules ${civ.name} until ${p.sex[child] ? 'he' : 'she'} is sixteen.`, p.isAlive(old) ? `${former} no longer lived among the people of ${civ.name}` : 'The regent before had died', [now, civ.leaderId])
}

/** 0..1: how ready the leadership is to start or prolong a war. */
export function warAppetite(ctx: SimContext, civ: Civ): number {
  const { w } = ctx
  const c = characterOf(w, rulerOf(w, civ))
  const g = civ.government
  const creed = w.ideologies.get(civ.ideologyId)?.axes
  const capital = w.settlements.get(civ.capitalId)
  const form = { military_rule: 0.14, autocracy: 0.08, monarchy: 0.04, chiefdom: 0.03, democracy: -0.12, republic: -0.03, federation: -0.08, technocracy: -0.08 }[g.kind as string] ?? 0
  const hunger = capital ? clamp01(1 - capital.foodSecurity) : 0
  return clamp01(
    0.3 + 0.45 * (c.aggression - 0.5) + 0.2 * (c.ambition - 0.5) - 0.25 * (c.caution - 0.5) - 0.1 * (c.empathy - 0.5) + 0.35 * (cultureAxis(w, civ.cultureId, 'martial') - 0.5)
    + 0.14 * (creed?.[3] ?? 0) + form + 0.15 * hunger - 0.4 * civ.warWeariness + (hasLaw(civ, 'conscription') ? 0.04 : 0)
    // A shaky but armed government looks for an enemy abroad.
    + (g.legitimacy < 0.35 && g.stability > 0.3 ? 0.07 : 0) - (g.kind === 'anarchy' ? 0.3 : 0),
  )
}
