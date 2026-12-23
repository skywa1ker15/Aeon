/** Goals, belonging, purpose, standing, and what experience does to character. Each person reflects once a year. */
import { FLAG, GOALS, N_MEMORIES, N_NEEDS, N_PERSONALITY, N_RELATIONS, N_SKILLS, N_TRAITS } from '../../constants.ts'
import { clamp, clamp01 } from '../../core/dmath.ts'
import type { Rng } from '../../core/rng.ts'
import { journey, mastery } from './notable.ts'
import type { Outlook, Survey } from './survey.ts'
import { ACT, AXIS, clampByte, GOAL, JOB_SKILL, LESSON, MOD, NEED, OCC, PERS, REL, SKILL, TRAIT } from './tables.ts'

const MASTER = 195

/** Memories formed since the last yearly visit shift personality a little, for good. */
export function learnFromLife(q: Outlook, r: number): void {
  const { memKind, memTick, memValence, personality } = q.ctx.w.people, tick = q.ctx.tick
  for (let i = r * N_MEMORIES, end = i + N_MEMORIES; i < end; i++) {
    const kind = memKind[i], when = memTick[i]
    if (kind === 0 || when < tick - 4 || when >= tick) continue
    const weight = Math.abs(memValence[i]) / 100
    for (let k = 0; k < N_PERSONALITY; k++) {
      const lesson = LESSON[kind * N_PERSONALITY + k], at = r * N_PERSONALITY + k
      if (lesson) personality[at] = clampByte(Math.round(personality[at] + lesson * weight))
    }
  }
}

/** Belonging, purpose and standing move toward what the person's life now offers. */
export function reflect(q: Outlook, v: Survey, r: number, age: number, warmth: number): void {
  const p = q.ctx.w.people
  const { needs } = p
  const n = r * N_NEEDS, flags = p.flags[r], job = p.occupation[r]
  const outsider = p.culture[r] !== v.s.cultureId ? 30 : 0
  const belonging = 75 + 0.4 * Math.min(240, warmth) + (p.spouse[r] ? 25 : 0) + Math.min(3, q.kids[r]) * 8 - outsider - 0.25 * (p.personality[r * N_PERSONALITY + PERS.sociability] - 128)
    - (flags & (FLAG.captive | FLAG.exile) ? 60 : 0)
  needs[n + NEED.belonging] = clampByte(0.5 * needs[n + NEED.belonging] + 0.5 * belonging)
  if (age < 12) { needs[n + NEED.purpose] = 200; return }

  const skill = p.skills[r * N_SKILLS + JOB_SKILL[job]] / 255, status = p.status[r], wealth = p.wealth[r]
  const purpose = 85 + 0.22 * p.goalProgress[r] + 70 * skill + 45 * status + (job === OCC.none ? -50 : 0) - 30 * v.oppression + 20 * v.axes[AXIS.spirituality]
  needs[n + NEED.purpose] = clampByte(0.5 * needs[n + NEED.purpose] + 0.5 * purpose)

  const standing = 0.12 + 0.28 * skill + (0.22 * wealth) / (wealth + v.meanWealth + 0.5) + 0.12 * clamp01((age - 20) / 40) + 0.04 * Math.min(5, p.fame[r])
    + (flags & FLAG.leader ? 0.45 : 0) + (flags & FLAG.noble ? 0.15 : 0) + (flags & FLAG.clergy ? 0.1 : 0) - (flags & FLAG.captive ? 0.3 : 0)
  p.status[r] = clamp01(status + 0.12 * (standing - status))

  if (v.s.hungerSeasons >= 2 && p.needs[n + NEED.food] < 90) p.remember(r, 'famine', -30 - (90 - p.needs[n + NEED.food]) / 2, q.ctx.tick, v.s.accounts?.famineId ?? 0)
}

/** Slot of the worst enemy still alive, or -1. */
function enemySlot(q: Outlook, r: number): number {
  const p = q.ctx.w.people, { relKind, relAffinity } = p
  let slot = -1, worst = -50
  for (let i = r * N_RELATIONS, end = i + N_RELATIONS; i < end; i++) {
    if (relKind[i] === REL.enemy && relAffinity[i] < worst && p.isAlive(p.relId[i])) { worst = relAffinity[i]; slot = i }
  }
  return slot
}

/** Moves the current goal forward, completes or drops it, and picks the next one when needed. */
export function pursue(q: Outlook, v: Survey, r: number, age: number, rng: Rng): void {
  const p = q.ctx.w.people
  if (age < 12) return
  const food = p.needs[r * N_NEEDS + NEED.food]
  const step = advance(q, v, r, age, rng)
  const urgent = p.goal[r] !== GOAL.survive && (food < 60 || p.health[r] < 0.3)
  const threat = v.danger > 0.45 && p.goal[r] !== GOAL.protect_kin && p.goal[r] !== GOAL.survive && rng.chance(v.danger * 0.5)
  if (step >= 0 && step < 255 && !urgent && !threat && !rng.chance(0.04)) { p.goalProgress[r] = step; return }
  if (step >= 255) complete(q, v, r, age, rng)
  p.goal[r] = urgent ? GOAL.survive : chooseGoal(q, v, r, age, rng)
  p.goalProgress[r] = 0
}

/** A step of `share` points on average toward the goal. */
const slow = (now: number, share: number, rng: Rng): number => Math.min(255, now + Math.floor(share + rng.next()))

/** New progress 0..255 (255 = reached), or -1 when the goal no longer makes sense. */
function advance(q: Outlook, v: Survey, r: number, age: number, rng: Rng): number {
  const p = q.ctx.w.people
  const now = p.goalProgress[r], action = p.action[r], job = p.occupation[r]
  switch (p.goal[r]) {
    case GOAL.survive: { const x = Math.min(p.needs[r * N_NEEDS + NEED.food], p.health[r] * 255); return x >= 165 ? 255 : Math.min(254, x) }
    case GOAL.find_partner: {
      if (p.spouse[r]) return 255
      let closest = 0
      for (let i = r * N_RELATIONS, end = i + N_RELATIONS; i < end; i++) if (p.relKind[i] === REL.lover) closest = Math.max(closest, p.relAffinity[i])
      return age > 50 ? -1 : Math.min(250, closest * 2.5)
    }
    case GOAL.raise_family: return q.kids[r] === 0 ? (now > 80 ? 255 : p.spouse[r] && age < 45 ? now : -1) : slow(now, 6 + (10 * p.needs[r * N_NEEDS + NEED.food]) / 255, rng)
    case GOAL.master_craft: return Math.min(255, (p.skills[r * N_SKILLS + JOB_SKILL[job]] / MASTER) * 255)
    case GOAL.gain_status: return Math.min(255, (p.status[r] / 0.65) * 255)
    case GOAL.gain_wealth: return Math.min(255, (p.wealth[r] / (3 * v.meanWealth + 2)) * 255)
    case GOAL.lead: return p.flags[r] & FLAG.leader ? 255 : age > 70 ? -1 : Math.min(250, (p.skills[r * N_SKILLS + SKILL.leadership] + p.status[r] * 255) / 2)
    case GOAL.discover: return p.flags[r] & FLAG.inventor ? 255 : Math.min(250, slow(now, ((action === ACT.study || action === ACT.research ? 22 : 5) * p.traits[r * N_TRAITS + TRAIT.cognition]) / 128, rng))
    case GOAL.explore: return age > 55 ? -1 : slow(now, action === ACT.explore || action === ACT.sail ? 55 : job === OCC.explorer ? 45 : 8, rng)
    case GOAL.serve_faith: return slow(now, job === OCC.priest ? 16 : action === ACT.worship ? 24 : 5, rng)
    case GOAL.protect_kin: return v.danger < 0.15 ? (now > 40 ? 255 : -1) : slow(now, action === ACT.train || action === ACT.fight ? 45 : 20, rng)
    case GOAL.avenge: { const e = enemySlot(q, r); return e < 0 ? 255 : Math.min(250, -2.4 * p.relAffinity[e]) }
    case GOAL.find_home: return p.needs[r * N_NEEDS + NEED.belonging] > 165 && v.shortage < 0.3 ? 255 : p.needs[r * N_NEEDS + NEED.belonging]
    case GOAL.create_art: return !v.hasArt ? -1 : slow(now, ((action === ACT.make_art ? 34 : job === OCC.artist ? 24 : 5) * p.traits[r * N_TRAITS + TRAIT.creativity]) / 128, rng)
    default: return slow(now, 6, rng)
  }
}

function complete(q: Outlook, v: Survey, r: number, age: number, rng: Rng): void {
  const p = q.ctx.w.people, tick = q.ctx.tick
  const honour = (status: number, fame: number): void => { p.status[r] = clamp01(p.status[r] + status); p.fame[r] += fame }
  switch (p.goal[r]) {
    case GOAL.raise_family: honour(0.03, 0); break
    case GOAL.master_craft: {
      honour(0.08, 0.6)
      const event = mastery(q.ctx, v, r, age)
      if (event) p.fame[r] += 1
      p.remember(r, 'mastery', 65, tick, event)
      break
    }
    case GOAL.gain_status: honour(0, 0.2); p.remember(r, 'honour', 45, tick, 0); break
    case GOAL.gain_wealth: honour(0.06, 0.2); break
    case GOAL.lead: p.remember(r, 'honour', 70, tick, 0); break
    case GOAL.explore: {
      // Members of a real expedition already have their journey; everyone else sets out alone.
      if (q.away.has(p.id[r])) break
      const trip = journey(q.ctx, v, r, age, rng)
      if (trip.km < 80) break
      honour(0.04, trip.event ? 1.5 : 0.2)
      p.skills[r * N_SKILLS + SKILL.foraging] = clampByte(p.skills[r * N_SKILLS + SKILL.foraging] + 10)
      p.remember(r, 'journey', 55, tick, trip.event)
      break
    }
    case GOAL.serve_faith: honour(0.05, 0.1); p.skills[r * N_SKILLS + SKILL.ritual] = clampByte(p.skills[r * N_SKILLS + SKILL.ritual] + 12); p.remember(r, 'honour', 40, tick, 0); break
    case GOAL.protect_kin: honour(0.03, 0); break
    case GOAL.create_art: honour(0.05, 0.3); p.remember(r, 'mastery', 40, tick, 0); break
  }
  p.stress[r] = Math.max(0, p.stress[r] - 0.08)
}

/** Weighs every goal by character, age and circumstances. */
function chooseGoal(q: Outlook, v: Survey, r: number, age: number, rng: Rng): number {
  const p = q.ctx.w.people
  const g = q.goalScore.fill(-1)
  const { personality } = p
  const c = r * N_PERSONALITY, t = r * N_TRAITS, k = r * N_SKILLS
  const skill = p.skills[k + JOB_SKILL[p.occupation[r]]]
  const single = p.spouse[r] === 0
  if (single && age >= 16 && age < 48) g[GOAL.find_partner] = 0.85 + 0.4 * (personality[c + PERS.sociability] / 255)
  if (q.kids[r] > 0) g[GOAL.raise_family] = 0.95 + 0.4 * (personality[c + PERS.empathy] / 255)
  else if (!single && age < 42) g[GOAL.raise_family] = 0.75
  if (skill > 50 && skill < MASTER && age < 60) g[GOAL.master_craft] = 0.35 + 0.6 * (personality[c + PERS.persistence] / 255) + 0.3 * v.axes[AXIS.craft_pride]
  g[GOAL.gain_status] = 0.35 + 0.9 * (personality[c + PERS.ambition] / 255) - 0.8 * p.status[r]
  if (v.meanWealth > 0.5) g[GOAL.gain_wealth] = 0.2 + 0.7 * (personality[c + PERS.ambition] / 255) + 0.2 * clamp(v.s.mods[MOD.trade] - 1, 0, 1) - 0.1 * (p.wealth[r] / (v.meanWealth + 1))
  if (age >= 25 && !(p.flags[r] & FLAG.leader)) g[GOAL.lead] = 0.6 * (personality[c + PERS.ambition] / 255) + 0.4 * (p.skills[k + SKILL.leadership] / 255) + 0.4 * p.status[r] - 0.15
  if (!(p.flags[r] & FLAG.inventor)) g[GOAL.discover] = 0.7 * (personality[c + PERS.curiosity] / 255) + 0.7 * (p.traits[t + TRAIT.cognition] / 255) + 0.25 * v.axes[AXIS.learning] - 0.3
  if (age >= 16 && age < 42 && q.infants[r] === 0) g[GOAL.explore] = 0.5 * (personality[c + PERS.curiosity] / 255) + 0.6 * (personality[c + PERS.risk_tolerance] / 255) + 0.1
  g[GOAL.serve_faith] = 0.5 * v.axes[AXIS.spirituality] + 0.4 * (p.skills[k + SKILL.ritual] / 255) + (p.flags[r] & FLAG.clergy ? 0.6 : 0) + 0.1
  if (v.danger > 0.25) g[GOAL.protect_kin] = 0.3 + v.danger + 0.4 * (personality[c + PERS.empathy] / 255)
  if (enemySlot(q, r) >= 0) g[GOAL.avenge] = 0.2 + 1.1 * (personality[c + PERS.aggression] / 255)
  if (p.needs[r * N_NEEDS + NEED.belonging] < 100 || v.shortage > 0.6) g[GOAL.find_home] = 0.25 + 0.5 * v.shortage + 0.6 * (personality[c + PERS.adaptability] / 255)
  if (v.hasArt) g[GOAL.create_art] = 0.9 * (p.traits[t + TRAIT.creativity] / 255) + 0.25 * (personality[c + PERS.curiosity] / 255) + (p.occupation[r] === OCC.artist ? 0.3 : 0)
  g[GOAL.live_quietly] = 0.35 + 0.35 * (personality[c + PERS.caution] / 255) + (age > 50 ? 0.012 * (age - 50) : 0)
  let best: number = GOAL.live_quietly, top = -Infinity
  for (let i = 1; i < GOALS.length; i++) {
    const x = g[i] < 0 ? -1 : g[i] + 0.35 * rng.next()
    if (x > top) { top = x; best = i }
  }
  return best
}
