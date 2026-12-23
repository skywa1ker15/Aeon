/** Friendship, rivalry, courtship, kin ties and mentoring. Each person tends their ties once a year. */
import { N_MEMORIES, N_PERSONALITY, N_RELATIONS, N_SKILLS, N_TRAITS } from '../../constants.ts'
import { clamp01 } from '../../core/dmath.ts'
import type { PeopleStore } from '../../core/people.ts'
import type { Rng } from '../../core/rng.ts'
import type { World } from '../../types.ts'
import { religiousAffinity } from '../religion.ts'
import { feud } from './notable.ts'
import type { Outlook, Survey } from './survey.ts'
import { ACT, clampByte, GOAL, JOB_SKILL, MEM, OCC, PERS, REL, TRAIT } from './tables.ts'

/** Parent, child or sibling. */
export function closeKin(p: PeopleStore, a: number, b: number): boolean {
  const { id, mother, father } = p
  const ma = mother[a], fa = father[a], mb = mother[b], fb = father[b], ia = id[a], ib = id[b]
  return ma === ib || fa === ib || mb === ia || fb === ia || (ma !== 0 && ma === mb) || (fa !== 0 && fa === fb)
}

const { cooperation: COOPERATION, empathy: EMPATHY, aggression: AGGRESSION, ambition: AMBITION, sociability: SOCIABILITY } = PERS

/**
 * About -1..1: how well two people get on, from temperament, age, shared culture, tongue, faith and blood. `creeds`
 * remembers how faiths that met this season regard each other.
 */
export function rapport(w: World, a: number, b: number, creeds: Map<number, number>): number {
  const p = w.people
  const { personality: c, bornTick, culture, language, religion, stress } = p
  const x = a * N_PERSONALITY, y = b * N_PERSONALITY
  const ambition = (c[x + AMBITION] + c[y + AMBITION] - 256) / 256
  let s = 0.12 + 0.5 * ((c[x + COOPERATION] + c[y + COOPERATION] - 256) / 256) + 0.35 * ((c[x + EMPATHY] + c[y + EMPATHY] - 256) / 256)
    - 0.55 * ((c[x + AGGRESSION] + c[y + AGGRESSION] - 256) / 256) - 0.15 * (ambition > 0 ? ambition : 0)
  const gap = Math.abs(bornTick[a] - bornTick[b]) / 300
  s += 0.15 - (gap < 0.3 ? gap : 0.3)
  s += culture[a] === culture[b] ? 0.1 : -0.15
  if (language[a] !== language[b]) s -= 0.15
  if (religion[a] !== religion[b]) {
    const pair = religion[a] * 1048576 + religion[b]
    let liking = creeds.get(pair)
    if (liking === undefined) creeds.set(pair, liking = religiousAffinity(w, religion[a], religion[b]))
    s += 0.15 * liking - 0.05
  }
  if (closeKin(p, a, b)) s += 0.45
  const strain = stress[a] + stress[b] - 0.6
  return strain > 0 ? s - 0.3 * strain : s
}

const recalls = (p: PeopleStore, r: number, kind: number): boolean => {
  for (let i = r * N_MEMORIES, end = i + N_MEMORIES; i < end; i++) if (p.memKind[i] === kind) return true
  return false
}
const affinityOf = (x: number): number => Math.max(-100, Math.min(100, Math.round(x)))

/** Lets existing ties warm, cool or lapse, half of them each year. Returns the warmth of all of them, 0..200 or so. */
function tend(q: Outlook, v: Survey, r: number, rng: Rng): number {
  const { w, tick, year } = q.ctx
  const p = w.people
  const { relId, relKind, relAffinity, settlement, stress, spouse } = p
  const self = p.id[r], home = settlement[r], turn = ((self >>> 2) + year) & 1
  let warmth = 0, strain = 0
  for (let at = r * N_RELATIONS, end = at + N_RELATIONS; at < end; at++) {
    const other = relId[at]
    if (other === 0) continue
    const before = relAffinity[at]
    if ((at & 1) !== turn) {
      if (before > 0) warmth += before
      else strain -= before
      continue
    }
    const o = p.row(other)
    let kind = relKind[at], x = before
    if (o < 0 || p.dead[o]) {
      // The dead are let go of after a few years.
      x *= 0.6
      if (Math.abs(x) < 15) { relId[at] = 0; relKind[at] = 0; x = 0 }
      relAffinity[at] = affinityOf(x)
      continue
    }
    if (settlement[o] !== home) x *= kind === REL.kin || kind === REL.enemy ? 0.92 : 0.78
    else {
      const push = 20 * rapport(w, r, o, q.creeds) + 10 * (rng.next() - 0.5)
      x += push > 0 ? push * (1 - Math.max(0, x) / 110) : push * (1 + Math.min(0, x) / 110)
      if (x > 0) warmth += x
      else strain -= x
    }
    if (kind === REL.friend && before >= 40 && stress[r] > 0.45 && p.personality[r * N_PERSONALITY + EMPATHY] < 100 && p.personality[r * N_PERSONALITY + AMBITION] > 150 && rng.chance(0.05)) {
      // A hard-pressed, ambitious and unfeeling friend takes advantage; the other never forgets.
      p.bond(o, self, REL.enemy, -70 - p.affinity(o, self))
      p.remember(o, 'betrayal', -60, tick, self)
      stress[o] = Math.min(1, stress[o] + 0.1)
      kind = REL.rival
      x = -30
    }
    if (kind !== REL.kin) {
      if (x <= -70) kind = REL.enemy
      else if (x < -20) kind = kind === REL.enemy ? kind : REL.rival
      else if (kind === REL.rival || kind === REL.enemy) { if (x > 10) kind = REL.friend }
      else if (kind === REL.none && x >= 20) kind = REL.friend
      else if (kind === REL.lover && (x < 5 || ((spouse[o] !== 0 || spouse[r] !== 0) && spouse[o] !== self))) kind = REL.friend
    }
    if (kind === REL.friend && before < 60 && x >= 60) p.remember(r, 'friendship', 40, tick, other)
    if (kind === REL.enemy && before > -70 && x <= -70) openFeud(q, v, r, o)
    relKind[at] = kind
    relAffinity[at] = affinityOf(x)
  }
  stress[r] = clamp01(stress[r] + 0.0004 * strain - 0.0002 * warmth)
  return warmth
}

/** Hatred is mutual, and when both are people of standing their close relatives nearby are drawn in. */
function openFeud(q: Outlook, v: Survey, a: number, b: number): void {
  const p = q.ctx.w.people
  p.bond(b, p.id[a], REL.enemy, Math.min(0, -75 - p.affinity(b, p.id[a])))
  if (p.family[a] === p.family[b] || p.status[a] + p.status[b] < 0.9) return
  feud(q.ctx, v, a, b)
  for (const [x, y] of [[a, b], [b, a]]) {
    for (const id of [p.spouse[x], p.mother[x], p.father[x]]) {
      const o = p.row(id)
      if (o >= 0 && !p.dead[o] && p.settlement[o] === v.s.id && o !== y) p.bond(o, p.id[y], REL.rival, -45)
    }
  }
}

/** Half the time an age-mate (rows are in birth order), otherwise anyone. */
function acquaintance(v: Survey, index: number, rng: Rng): number {
  const n = v.rows.length
  const i = rng.next() < 0.5 ? index + rng.int(-8, 8) : rng.int(0, n - 1)
  return v.rows[((i % n) + n) % n]
}

function court(q: Outlook, v: Survey, r: number, index: number, rng: Rng): void {
  const p = q.ctx.w.people, tick = q.ctx.tick
  for (let at = r * N_RELATIONS, end = at + N_RELATIONS; at < end; at++) {
    if (p.relKind[at] !== REL.lover) continue
    const o = p.row(p.relId[at])
    if (o < 0 || p.dead[o] || p.spouse[o] !== 0 || p.settlement[o] !== p.settlement[r]) continue
    p.bond(r, p.id[o], REL.lover, 14)
    p.bond(o, p.id[r], REL.lover, 10)
    return
  }
  let best = -1, top = 0.05
  for (let i = 0; i < 6; i++) {
    const o = acquaintance(v, index, rng)
    if (p.sex[o] === p.sex[r] || p.spouse[o] !== 0 || Math.abs(p.bornTick[o] - p.bornTick[r]) > 60 || tick - p.bornTick[o] < 64 || closeKin(p, r, o)) continue
    const liking = rapport(q.ctx.w, r, o, q.creeds) + 0.3 * p.status[o] + 0.3 * rng.next()
    if (liking > top) { top = liking; best = o }
  }
  if (best < 0) return
  p.bond(r, p.id[best], REL.lover, 24)
  p.bond(best, p.id[r], REL.lover, 18)
}

/** Passes the teacher's main skill to someone younger who knows less of it. Knowledge of techniques is spread by technology. */
function teach(q: Outlook, v: Survey, r: number, index: number, rng: Rng): void {
  const p = q.ctx.w.people, tick = q.ctx.tick
  let skill = JOB_SKILL[p.occupation[r]], best = p.skills[r * N_SKILLS + skill]
  if (p.occupation[r] === OCC.elder) for (let k = 0; k < N_SKILLS; k++) if (p.skills[r * N_SKILLS + k] > best) { best = p.skills[r * N_SKILLS + k]; skill = k }
  let taught = 0
  for (let i = 0; i < 8 && taught < 2; i++) {
    const o = i < 2 ? acquaintance(v, index, rng) : v.rows[rng.int(0, v.rows.length - 1)]
    const age = (tick - p.bornTick[o]) / 4
    const at = o * N_SKILLS + skill
    if (o === r || age < 7 || p.bornTick[o] <= p.bornTick[r] || best - p.skills[at] < 30) continue
    // Two or three lessons of a year's teaching: up to a sixth of the difference for a quick learner.
    p.skills[at] = clampByte(p.skills[at] + Math.max(2, Math.round((best - p.skills[at]) * 0.1 * (0.5 + p.traits[o * N_TRAITS + TRAIT.cognition] / 255))))
    if (!recalls(p, o, MEM.mentor)) p.remember(o, 'mentor', 30, tick, p.id[r])
    p.bond(o, p.id[r], REL.mentor, 12)
    p.bond(r, p.id[o], REL.student, 9)
    taught++
  }
}

/** One person's social year. Returns the warmth of their ties for the sense of belonging. */
export function mingle(q: Outlook, v: Survey, r: number, index: number, age: number, rng: Rng): number {
  const { w } = q.ctx
  const p = w.people
  const warmth = tend(q, v, r, rng)
  // Family first: one parent or the spouse, in turn.
  const self = p.id[r], spouse = p.spouse[r], whose = (self + q.ctx.year) % 3
  const id = whose === 0 ? p.mother[r] : whose === 1 ? p.father[r] : spouse, kin = p.row(id)
  if (kin >= 0 && !p.dead[kin] && p.settlement[kin] === v.s.id) {
    p.bond(r, id, id === spouse ? REL.lover : REL.kin, 12)
    p.bond(kin, self, id === spouse ? REL.lover : REL.kin, 10)
  }
  if (v.rows.length > 1 && rng.next() < 0.35 + (0.5 * p.personality[r * N_PERSONALITY + SOCIABILITY]) / 255) {
    const o = acquaintance(v, index, rng)
    if (o !== r && w.tick - p.bornTick[o] >= 20 && spouse !== p.id[o] && !closeKin(p, r, o) && p.affinity(r, p.id[o]) === 0) {
      const first = 40 * rapport(w, r, o, q.creeds) + 24 * (rng.next() - 0.5)
      if (first > 8 || first < -14 / w.config.rates.conflict) {
        p.bond(r, p.id[o], first > 0 ? REL.friend : REL.rival, first)
        p.bond(o, self, first > 0 ? REL.friend : REL.rival, first * 0.8)
      }
    }
  }
  if (age >= 16 && age < 50 && spouse === 0 && (p.action[r] === ACT.court || p.goal[r] === GOAL.find_partner)) court(q, v, r, index, rng)
  if (p.action[r] === ACT.teach) teach(q, v, r, index, rng)
  return warmth
}
