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
  const { personality, traits, skills } = p, { target, count } = v
  const c = r * N_PERSONALITY, t = r * N_TRAITS, sk = r * N_SKILLS
  const foodPull = 1.4 * gap(v.foodTarget, v.foodCount), otherPull = 1.4 * gap(v.otherTarget, v.otherCount)
  const nursing = p.sex[r] === 0 && q.infants[r] > 0
  const calling = GOAL_JOB[p.goal[r]]
  // A first occupation leans toward what the parents do.
  const mother = current ? -1 : p.row(p.mother[r]), father = current ? -1 : p.row(p.father[r])
  const motherJob = mother >= 0 ? p.occupation[mother] : -1, fatherJob = father >= 0 ? p.occupation[father] : -1
  let best: number = OCC.forager, top = -Infinity
  for (let k = OCC.forager as number; k < N_OCCUPATIONS; k++) {
    const wanted = target[k]
    if (wanted <= 0 && k !== current) continue
    let u = 1.5 * gap(wanted, count[k]) + (IS_FOOD[k] ? foodPull : otherPull) + 1.2 * (skills[sk + JOB_SKILL[k]] / 255)
      + (LIKE_A_W[k] * (personality[c + LIKE_A[k]] - 128) + LIKE_B_W[k] * (personality[c + LIKE_B[k]] - 128) + GIFT_W[k] * (traits[t + GIFT[k]] - 128)) / 128
    if (k === calling) u += 0.4
    if (nursing && AWAY[k]) u -= 1
    if (k === current) u += 0.7 + (0.4 * personality[c + PERS.persistence]) / 255 + (p.goal[r] === GOAL.master_craft ? 0.5 : 0)
    if (k === motherJob) u += 0.35
    if (k === fatherJob) u += 0.35
    u += 0.25 * rng.next()
    if (u > top) { top = u; best = k }
  }
  return best
}

/** Personal variation of one option: three bits of `u`, up to 0.28. */
const whim = (u: number, bits: number): number => 0.04 * ((u >>> bits) & 7)

/** Main activity of an adult this season. `u` supplies small personal variation, a few bits per option. */
export function chooseAction(q: Outlook, v: Survey, r: number, age: number, u: number): number {
  const p = q.ctx.w.people
  const { needs, personality, skills } = p
  const job = p.occupation[r]
  if (q.away.size) {
    const away = q.away.get(p.id[r])
    if (away) return away === 'sea' ? ACT.sail : ACT.explore
  }
  if (p.army[r]) {
    const state = q.ctx.w.armies.get(p.army[r])?.state
    return state === 'besieging' || state === 'guerrilla' ? ACT.fight : ACT.train
  }
  if (v.travelling) return ACT.migrate
  const n = r * N_NEEDS, c = r * N_PERSONALITY, sk = r * N_SKILLS
  const goal = p.goal[r], stress = p.stress[r], health = p.health[r], danger = v.danger, shortage = v.shortage
  let best = job === OCC.scholar && skills[sk + SKILL.scholarship] > 140 ? ACT.research : JOB_ACTION[job] || ACT.idle
  let top = best === ACT.idle ? 0.2 : 1 + (0.25 * personality[c + PERS.persistence]) / 255
  // Fields rest in winter and hungry people drop everything for food.
  const fallow = job === OCC.farmer && v.growth < 0.25
  if (fallow) top = 0.4
  else if (job === OCC.elder) top = 0.7
  // Options in turn; a later one must be strictly better.
  let x = 0
  if (fallow && (x = 0.9 + whim(u, 0)) > top) { top = x; best = v.offSeason }
  if (job === OCC.builder && v.s.housing > 0.97 && !v.s.works && (x = 1.1 + whim(u, 0)) > top) { top = x; best = ACT.craft }
  if (!IS_FOOD[job] && job !== OCC.ruler && shortage > 0.2 && (x = 0.75 + 0.8 * shortage + 0.3 * (1 - needs[n + NEED.food] / 255) + whim(u, 1)) > top) { top = x; best = JOB_ACTION[v.foodJob] }
  if ((health < 0.55 || stress > 0.6 || age > 65) && (x = 1.9 * (1 - health) + 1.2 * Math.max(0, stress - 0.55) + 0.02 * Math.max(0, age - 65) + whim(u, 2)) > top) { top = x; best = ACT.rest }
  if (danger > 0.6 && personality[c + PERS.caution] > 150 && personality[c + PERS.risk_tolerance] < 128 && (x = 0.6 + 0.7 * danger + whim(u, 3)) > top) { top = x; best = ACT.flee }
  if (v.waterNeed < 230 && (x = 1.5 * (1 - v.waterNeed / 255) + 0.04 * ((u >>> 25) & 15) + whim(u, 4)) > top) { top = x; best = ACT.fetch_water }
  if (q.infants[r] > 0 && (x = (p.sex[r] === 0 ? 1.3 : 0.55 + (0.4 * personality[c + PERS.empathy]) / 255) + whim(u, 5)) > top) { top = x; best = ACT.care }
  if (job === OCC.ruler || job === OCC.priest) return best
  if ((x = 0.35 + 0.9 * (1 - needs[n + NEED.belonging] / 255) + (0.35 * personality[c + PERS.sociability]) / 255 + 0.15 * v.calm + whim(u, 6)) > top) { top = x; best = ACT.socialise }
  if (age >= 16 && age < 50 && p.spouse[r] === 0 && (x = (goal === GOAL.find_partner ? 0.95 : 0.55) + 0.03 * ((u >>> 20) & 7) + whim(u, 8)) > top) { top = x; best = ACT.court }
  if (danger > 0.25 && (x = 0.35 + danger + (goal === GOAL.protect_kin || goal === GOAL.avenge ? 0.5 : 0) + whim(u, 10)) > top) { top = x; best = ACT.train }
  if (age >= 45 && skills[sk + JOB_SKILL[job]] > 150 && (x = 0.6 + (0.5 * personality[c + PERS.empathy]) / 255 + whim(u, 12)) > top) { top = x; best = ACT.teach }
  if (job === OCC.elder && q.kids[r] > 0 && (x = 0.75 + whim(u, 13)) > top) { top = x; best = ACT.care }
  const purpose = needs[n + NEED.purpose]
  if ((goal === GOAL.serve_faith || purpose < 90) && (x = 0.5 + 0.7 * v.axes[AXIS.spirituality] * (1.2 - purpose / 255) + whim(u, 14)) > top) { top = x; best = ACT.worship }
  if (goal === GOAL.create_art) { if (v.hasArt && 0.95 + whim(u, 16) > top) best = ACT.make_art }
  else if (goal === GOAL.explore) { if (shortage < 0.3 && 0.95 + whim(u, 16) > top) best = ACT.explore }
  else if (goal === GOAL.discover) { if (0.9 + whim(u, 16) > top) best = ACT.study }
  return best
}

/** Yearly output of a body by age: full from 18 to 50, a third at 72. */
const ageFactor = (age: number): number => (age < 18 ? 0.75 : age < 50 ? 1 : Math.max(0.15, 1 - 0.03 * (age - 50)))

/** Worker-seasons an average adult at average skill delivers is 1. `body` is strength and endurance above average. */
const effort = (skill: number, heavy: number, body: number, vigour: number): number => vigour * (0.55 + 0.9 * (skill / 255)) * (1 + (heavy * body) / 350)

/** Puts the season's effort into settlement.labor and turns practice into skill. */
export function work(q: Outlook, v: Survey, r: number, age: number, action: number, rng: Rng): void {
  const { w, tick } = q.ctx
  const p = w.people
  const { traits, skills } = p
  const job = p.occupation[r], t = r * N_TRAITS, sk = r * N_SKILLS, skill = JOB_SKILL[job], due = p.dueTick[r]
  const expecting = due >= 0 && due - tick <= 1
  const vigour = 1.2 * (0.25 + 0.75 * p.health[r]) * ageFactor(age) * (1 - 0.35 * p.stress[r]) * (0.55 + (0.45 * p.needs[r * N_NEEDS + NEED.food]) / 255) * (expecting ? 0.7 : 1)
  const body = (traits[t + TRAIT.strength] + traits[t + TRAIT.endurance]) / 2 - 128
  const labor = v.s.labor
  const side = ACTION_JOB[action]
  const main = effort(skills[sk + skill], JOB_HEAVY[job], body, vigour)
  if (side === job || action === JOB_ACTION[job]) {
    labor[job] += main
    practise(q, r, skill, 1, rng)
    return
  }
  labor[job] += main * ACTION_KEEP[action]
  if (side) {
    labor[side] += effort(skills[sk + JOB_SKILL[side]], JOB_HEAVY[side], body, vigour) * 0.6
    practise(q, r, JOB_SKILL[side], 0.7, rng)
  } else practise(q, r, skill, 0.35, rng)
}

/** Learning by doing toward a ceiling set by cognition and persistence; unused skills fade slowly. */
export function practise(q: Outlook, r: number, skill: number, share: number, rng: Rng): void {
  const { traits, personality, skills } = q.ctx.w.people
  const cognition = traits[r * N_TRAITS + TRAIT.cognition], persistence = personality[r * N_PERSONALITY + PERS.persistence]
  const ceiling = Math.min(255, 118 + 0.27 * (cognition + persistence))
  const base = r * N_SKILLS, have = skills[base + skill]
  if (have < ceiling) {
    const gain = 2.4 * share * (0.45 + cognition / 465) * (0.6 + persistence / 320) * (1 - have / ceiling)
    skills[base + skill] = Math.min(255, have + Math.floor(gain + rng.next()))
  }
  const idle = rng.u32() & 63
  if (idle < N_SKILLS && idle !== skill && skills[base + idle] > 40) skills[base + idle]--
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
