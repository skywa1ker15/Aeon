/** Occupation, what to do this season, the labour it yields and the skill it builds. */
import { FLAG, N_NEEDS, N_OCCUPATIONS, N_PERSONALITY, N_SKILLS, N_TRAITS } from '../../constants.ts'
import { clamp, clamp01 } from '../../core/dmath.ts'
import type { Rng } from '../../core/rng.ts'
import type { Outlook, Survey } from './survey.ts'
import {
  ACT, ACTION_JOB, ACTION_KEEP, AWAY, AXIS, clampByte, GIFT, GIFT_W, GOAL, GOAL_JOB, IS_FOOD, JOB_ACTION, JOB_HEAVY, JOB_SKILL, LIFELONG, LIKE_A, LIKE_A_W, LIKE_B, LIKE_B_W, NEED, OCC, PERS, SKILL, TRAIT,
} from './tables.ts'

const ELDER_AGE = 60

const change = (v: Survey, from: number, to: number): void => {
  v.count[from]--
  v.count[to]++
  if (IS_FOOD[from]) v.foodCount--
  else if (from !== OCC.none && from !== OCC.child && from !== OCC.elder && from !== OCC.ruler) v.otherCount--
  if (IS_FOOD[to]) v.foodCount++
  else if (to !== OCC.elder && to !== OCC.ruler) v.otherCount++
}
const assign = (q: Outlook, v: Survey, r: number, job: number): void => {
  const p = q.ctx.w.people
  if (p.occupation[r] === job) return
  change(v, p.occupation[r], job)
  p.occupation[r] = job
}

/** Duties first, then age, then (now and then) a fresh look at what one is suited to and what the settlement lacks. */
export function settleOccupation(q: Outlook, v: Survey, r: number, age: number, rng: Rng): void {
  const p = q.ctx.w.people
  const now = p.occupation[r], flags = p.flags[r]
  if (flags & FLAG.leader) return assign(q, v, r, OCC.ruler)
  if (p.army[r]) return assign(q, v, r, OCC.soldier)
  if (flags & FLAG.clergy) return assign(q, v, r, OCC.priest)
  if (age >= ELDER_AGE && !(LIFELONG[now] && p.health[r] > 0.5) && (now === OCC.elder || age > 66 || p.health[r] < 0.75 || rng.chance(0.06))) return assign(q, v, r, OCC.elder)
  const settled = now !== OCC.none && now !== OCC.child && now !== OCC.ruler && now !== OCC.elder
  if (settled) {
    const restless = 0.04 + (0.1 * p.personality[r * N_PERSONALITY + PERS.adaptability]) / 255 + 0.08 * p.stress[r] + (IS_FOOD[now] ? 0 : 0.3 * v.shortage) + (v.target[now] <= 0 ? 0.25 : 0)
    if (!rng.chance(restless)) return
  }
  assign(q, v, r, bestOccupation(q, v, r, settled ? now : 0, rng))
}

/** How short of (positive) or over (negative) its useful number an occupation is. */
const gap = (target: number, count: number): number => clamp((target - count) / Math.max(1, target), -1, 1)

function bestOccupation(q: Outlook, v: Survey, r: number, current: number, rng: Rng): number {
  const p = q.ctx.w.people
  const c = r * N_PERSONALITY, t = r * N_TRAITS, sk = r * N_SKILLS
  const foodPull = 1.4 * gap(v.foodTarget, v.foodCount), otherPull = 1.4 * gap(v.otherTarget, v.otherCount)
  const nursing = q.infants[r] > 0 && p.sex[r] === 0
  const calling = GOAL_JOB[p.goal[r]]
  // A first occupation leans toward what the parents do.
  const mother = current ? -1 : p.row(p.mother[r]), father = current ? -1 : p.row(p.father[r])
  let best: number = OCC.forager, top = -Infinity
  for (let k = OCC.forager as number; k < N_OCCUPATIONS; k++) {
    if (v.target[k] <= 0 && k !== current) continue
    let u = 1.5 * gap(v.target[k], v.count[k]) + (IS_FOOD[k] ? foodPull : otherPull) + 1.2 * (p.skills[sk + JOB_SKILL[k]] / 255)
      + (LIKE_A_W[k] * (p.personality[c + LIKE_A[k]] - 128) + LIKE_B_W[k] * (p.personality[c + LIKE_B[k]] - 128) + GIFT_W[k] * (p.traits[t + GIFT[k]] - 128)) / 128
    if (k === calling) u += 0.4
    if (nursing && AWAY[k]) u -= 1
    if (k === current) u += 0.7 + (0.4 * p.personality[c + PERS.persistence]) / 255 + (p.goal[r] === GOAL.master_craft ? 0.5 : 0)
    if (mother >= 0 && p.occupation[mother] === k) u += 0.35
    if (father >= 0 && p.occupation[father] === k) u += 0.35
    u += 0.25 * rng.next()
    if (u > top) { top = u; best = k }
  }
  return best
}

/** Main activity of an adult this season. `u` supplies small personal variation, a few bits per option. */
export function chooseAction(q: Outlook, v: Survey, r: number, age: number, u: number): number {
  const p = q.ctx.w.people
  const job = p.occupation[r]
  const away = q.away.size ? q.away.get(p.id[r]) : undefined
  if (away) return away === 'sea' ? ACT.sail : ACT.explore
  if (p.army[r]) {
    const state = q.ctx.w.armies.get(p.army[r])?.state
    return state === 'besieging' || state === 'guerrilla' ? ACT.fight : ACT.train
  }
  if (v.travelling) return ACT.migrate
  const n = r * N_NEEDS, c = r * N_PERSONALITY
  const goal = p.goal[r], stress = p.stress[r], health = p.health[r]
  let best = job === OCC.scholar && p.skills[r * N_SKILLS + SKILL.scholarship] > 140 ? ACT.research : JOB_ACTION[job] || ACT.idle
  let top = best === ACT.idle ? 0.2 : 1 + (0.25 * p.personality[c + PERS.persistence]) / 255
  // Fields rest in winter and hungry people drop everything for food.
  if (job === OCC.farmer && v.growth < 0.25) top = 0.4
  else if (job === OCC.elder) top = 0.7
  const consider = (action: number, utility: number, bits: number): void => {
    const x = utility + 0.04 * ((u >>> bits) & 7)
    if (x > top) { top = x; best = action }
  }
  if (job === OCC.farmer && v.growth < 0.25) consider(v.offSeason, 0.9, 0)
  if (job === OCC.builder && v.s.housing > 0.97 && !v.s.works) consider(ACT.craft, 1.1, 0)
  if (!IS_FOOD[job] && job !== OCC.ruler && v.shortage > 0.2) consider(JOB_ACTION[v.foodJob], 0.75 + 0.8 * v.shortage + 0.3 * (1 - p.needs[n + NEED.food] / 255), 1)
  if (health < 0.55 || stress > 0.6 || age > 65) consider(ACT.rest, 1.9 * (1 - health) + 1.2 * Math.max(0, stress - 0.55) + 0.02 * Math.max(0, age - 65), 2)
  if (v.danger > 0.6 && p.personality[c + PERS.caution] > 150 && p.personality[c + PERS.risk_tolerance] < 128) consider(ACT.flee, 0.6 + 0.7 * v.danger, 3)
  if (v.waterNeed < 230) consider(ACT.fetch_water, 1.5 * (1 - v.waterNeed / 255) + 0.04 * ((u >>> 25) & 15), 4)
  if (q.infants[r] > 0) consider(ACT.care, p.sex[r] === 0 ? 1.3 : 0.55 + (0.4 * p.personality[c + PERS.empathy]) / 255, 5)
  if (job === OCC.ruler || job === OCC.priest) return best
  consider(ACT.socialise, 0.35 + 0.9 * (1 - p.needs[n + NEED.belonging] / 255) + (0.35 * p.personality[c + PERS.sociability]) / 255 + 0.15 * v.calm, 6)
  if (p.spouse[r] === 0 && age >= 16 && age < 50) consider(ACT.court, (goal === GOAL.find_partner ? 0.95 : 0.55) + 0.03 * ((u >>> 20) & 7), 8)
  if (v.danger > 0.25) consider(ACT.train, 0.35 + v.danger + (goal === GOAL.protect_kin || goal === GOAL.avenge ? 0.5 : 0), 10)
  if (age >= 45 && p.skills[r * N_SKILLS + JOB_SKILL[job]] > 150) consider(ACT.teach, 0.6 + (0.5 * p.personality[c + PERS.empathy]) / 255, 12)
  if (job === OCC.elder && q.kids[r] > 0) consider(ACT.care, 0.75, 13)
  if (goal === GOAL.serve_faith || p.needs[n + NEED.purpose] < 90) consider(ACT.worship, 0.5 + 0.7 * v.axes[AXIS.spirituality] * (1.2 - p.needs[n + NEED.purpose] / 255), 14)
  if (goal === GOAL.create_art && v.hasArt) consider(ACT.make_art, 0.95, 16)
  if (goal === GOAL.explore && v.shortage < 0.3) consider(ACT.explore, 0.95, 16)
  if (goal === GOAL.discover) consider(ACT.study, 0.9, 16)
  return best
}

/** Yearly output of a body by age: full from 18 to 50, a third at 72. */
const ageFactor = (age: number): number => (age < 18 ? 0.75 : age < 50 ? 1 : Math.max(0.15, 1 - 0.03 * (age - 50)))

/** Worker-seasons an average adult at average skill delivers is 1. */
function effort(q: Outlook, r: number, job: number, vigour: number): number {
  const p = q.ctx.w.people
  const t = r * N_TRAITS
  const body = (p.traits[t + TRAIT.strength] + p.traits[t + TRAIT.endurance]) / 2 - 128
  return vigour * (0.55 + 0.9 * (p.skills[r * N_SKILLS + JOB_SKILL[job]] / 255)) * (1 + (JOB_HEAVY[job] * body) / 350)
}

/** Puts the season's effort into settlement.labor and turns practice into skill. */
export function work(q: Outlook, v: Survey, r: number, age: number, action: number, rng: Rng): void {
  const { w, tick } = q.ctx
  const p = w.people
  const job = p.occupation[r]
  const expecting = p.dueTick[r] >= 0 && p.dueTick[r] - tick <= 1
  const vigour = 1.2 * (0.25 + 0.75 * p.health[r]) * ageFactor(age) * (1 - 0.35 * p.stress[r]) * (0.55 + (0.45 * p.needs[r * N_NEEDS + NEED.food]) / 255) * (expecting ? 0.7 : 1)
  const labor = v.s.labor
  const side = ACTION_JOB[action]
  const own = action === JOB_ACTION[job] || side === job
  if (own) labor[job] += effort(q, r, job, vigour)
  else {
    labor[job] += effort(q, r, job, vigour) * ACTION_KEEP[action]
    if (side) labor[side] += effort(q, r, side, vigour) * 0.6
  }
  practise(q, r, JOB_SKILL[own || !side ? job : side], own ? 1 : side ? 0.7 : 0.35, rng)
}

/** Learning by doing toward a ceiling set by cognition and persistence; unused skills fade slowly. */
export function practise(q: Outlook, r: number, skill: number, share: number, rng: Rng): void {
  const p = q.ctx.w.people
  const cognition = p.traits[r * N_TRAITS + TRAIT.cognition], persistence = p.personality[r * N_PERSONALITY + PERS.persistence]
  const ceiling = Math.min(255, 118 + 0.27 * (cognition + persistence))
  const at = r * N_SKILLS + skill
  const have = p.skills[at]
  if (have < ceiling) {
    const gain = 2.4 * share * (0.45 + cognition / 465) * (0.6 + persistence / 320) * (1 - have / ceiling)
    p.skills[at] = Math.min(255, have + Math.floor(gain + rng.next()))
  }
  const idle = rng.u32() & 63
  if (idle < N_SKILLS && idle !== skill && p.skills[r * N_SKILLS + idle] > 40) p.skills[r * N_SKILLS + idle]--
}

/** Children play, study and help with whatever feeds the settlement. */
export function grow(q: Outlook, v: Survey, r: number, age: number, rng: Rng): void {
  const p = q.ctx.w.people
  if (p.occupation[r] !== OCC.child) assign(q, v, r, p.flags[r] & FLAG.leader ? OCC.ruler : OCC.child)
  if (age < 5) { p.action[r] = age < 1.5 ? ACT.rest : ACT.play; return }
  if (v.travelling) { p.action[r] = ACT.migrate; return }
  const x = rng.next(), growing = (age - 5) / 9
  const skills = r * N_SKILLS
  if (v.hasSchool && x < 0.25 + 0.5 * v.axes[AXIS.learning]) {
    p.action[r] = ACT.study
    practise(q, r, SKILL.scholarship, 0.6, rng)
  } else if (v.waterNeed < 200 && x < 0.3 + 0.2 * growing) p.action[r] = ACT.fetch_water
  else if (x > 0.85 - 0.6 * growing - 0.25 * v.shortage) {
    const job = v.foodJob
    p.action[r] = JOB_ACTION[job]
    v.s.labor[job] += (0.1 + 0.3 * growing) * p.health[r]
    practise(q, r, JOB_SKILL[job], 0.5, rng)
  } else {
    p.action[r] = ACT.play
    // Play is practice too: running, climbing, making and quarrelling.
    const at = skills + rng.int(0, N_SKILLS - 1)
    if (p.skills[at] < 45) p.skills[at] = clampByte(p.skills[at] + 1)
  }
  // Once a year or so they pick up something of a parent's trade.
  if ((p.id[r] & 3) === (q.ctx.tick & 3)) {
    const parent = p.row(rng.chance(0.5) ? p.mother[r] : p.father[r])
    if (parent < 0) return
    const job = p.occupation[parent], at = skills + JOB_SKILL[job]
    if (job > OCC.child && p.skills[at] < p.skills[parent * N_SKILLS + JOB_SKILL[job]]) p.skills[at] = clampByte(p.skills[at] + 1 + Math.round(3 * clamp01(growing)))
  }
}
