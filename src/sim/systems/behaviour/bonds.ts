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
export const closeKin = (p: PeopleStore, a: number, b: number): boolean =>
  p.mother[a] === p.id[b] || p.father[a] === p.id[b] || p.mother[b] === p.id[a] || p.father[b] === p.id[a]
  || (p.mother[a] !== 0 && p.mother[a] === p.mother[b]) || (p.father[a] !== 0 && p.father[a] === p.father[b])

/** About -1..1: how well two people get on, from temperament, age, shared culture, tongue, faith and blood. */
export function rapport(w: World, a: number, b: number): number {
  const p = w.people
  const x = a * N_PERSONALITY, y = b * N_PERSONALITY, c = p.personality
  const both = (k: number): number => (c[x + k] + c[y + k] - 256) / 256
  let s = 0.12 + 0.5 * both(PERS.cooperation) + 0.35 * both(PERS.empathy) - 0.55 * both(PERS.aggression) - 0.15 * Math.max(0, both(PERS.ambition))
  s += 0.15 - Math.min(0.3, Math.abs(p.bornTick[a] - p.bornTick[b]) / 300)
  s += p.culture[a] === p.culture[b] ? 0.1 : -0.15
  if (p.language[a] !== p.language[b]) s -= 0.15
  if (p.religion[a] !== p.religion[b]) s += 0.15 * religiousAffinity(w, p.religion[a], p.religion[b]) - 0.05
  if (closeKin(p, a, b)) s += 0.45
  return s - 0.3 * Math.max(0, p.stress[a] + p.stress[b] - 0.6)
}

const recalls = (p: PeopleStore, r: number, kind: number): boolean => {
  for (let i = r * N_MEMORIES, end = i + N_MEMORIES; i < end; i++) if (p.memKind[i] === kind) return true
  return false
}
const setAffinity = (p: PeopleStore, at: number, x: number): void => { p.relAffinity[at] = Math.max(-100, Math.min(100, Math.round(x))) }

/** Lets existing ties warm, cool or lapse, half of them each year. Returns the warmth of all of them, 0..200 or so. */
function tend(q: Outlook, v: Survey, r: number, rng: Rng): number {
  const { w, tick } = q.ctx
  const p = w.people, own = p.personality
  const turn = ((p.id[r] >>> 2) + q.ctx.year) & 1
  let warmth = 0, strain = 0
  for (let at = r * N_RELATIONS, end = at + N_RELATIONS; at < end; at++) {
    if (p.relId[at] === 0) continue
    if ((at & 1) !== turn) {
      if (p.relAffinity[at] > 0) warmth += p.relAffinity[at]
      else strain -= p.relAffinity[at]
      continue
    }
    const o = p.row(p.relId[at])
    let kind = p.relKind[at], x = p.relAffinity[at]
    if (o < 0 || p.dead[o]) {
      // The dead are let go of after a few years.
      x *= 0.6
      if (Math.abs(x) < 15) { p.relId[at] = 0; p.relKind[at] = 0; x = 0 }
      setAffinity(p, at, x)
      continue
    }
    if (p.settlement[o] !== p.settlement[r]) x *= kind === REL.kin || kind === REL.enemy ? 0.92 : 0.78
    else {
      const push = 20 * rapport(w, r, o) + 10 * (rng.next() - 0.5)
      x += push > 0 ? push * (1 - Math.max(0, x) / 110) : push * (1 + Math.min(0, x) / 110)
      if (x > 0) warmth += x
      else strain -= x
    }
    const before = p.relAffinity[at]
    if (kind === REL.friend && before >= 40 && p.stress[r] > 0.45 && own[r * N_PERSONALITY + PERS.empathy] < 100 && own[r * N_PERSONALITY + PERS.ambition] > 150 && rng.chance(0.05)) {
      // A hard-pressed, ambitious and unfeeling friend takes advantage; the other never forgets.
      p.relate(o, p.id[r], 'enemy', -70 - p.affinity(o, p.id[r]))
      p.remember(o, 'betrayal', -60, tick, p.id[r])
      p.stress[o] = Math.min(1, p.stress[o] + 0.1)
      kind = REL.rival
      x = -30
    }
    if (kind !== REL.kin) {
      if (x <= -70) kind = REL.enemy
      else if (x < -20) kind = kind === REL.enemy ? kind : REL.rival
      else if (kind === REL.rival || kind === REL.enemy) { if (x > 10) kind = REL.friend }
      else if (kind === REL.none && x >= 20) kind = REL.friend
      else if (kind === REL.lover && (x < 5 || ((p.spouse[o] !== 0 || p.spouse[r] !== 0) && p.spouse[o] !== p.id[r]))) kind = REL.friend
    }
    if (kind === REL.friend && before < 60 && x >= 60) p.remember(r, 'friendship', 40, tick, p.id[o])
    if (kind === REL.enemy && before > -70 && x <= -70) openFeud(q, v, r, o)
    p.relKind[at] = kind
    setAffinity(p, at, x)
  }
  p.stress[r] = clamp01(p.stress[r] + 0.0004 * strain - 0.0002 * warmth)
  return warmth
}

/** Hatred is mutual, and when both are people of standing their close relatives nearby are drawn in. */
function openFeud(q: Outlook, v: Survey, a: number, b: number): void {
  const p = q.ctx.w.people
  p.relate(b, p.id[a], 'enemy', Math.min(0, -75 - p.affinity(b, p.id[a])))
  if (p.family[a] === p.family[b] || p.status[a] + p.status[b] < 0.9) return
  feud(q.ctx, v, a, b)
  for (const [x, y] of [[a, b], [b, a]]) {
    for (const id of [p.spouse[x], p.mother[x], p.father[x]]) {
      const o = p.row(id)
      if (o >= 0 && !p.dead[o] && p.settlement[o] === v.s.id && o !== y) p.relate(o, p.id[y], 'rival', -45)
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
    p.relate(r, p.id[o], 'lover', 14)
    p.relate(o, p.id[r], 'lover', 10)
    return
  }
  let best = -1, top = 0.05
  for (let i = 0; i < 6; i++) {
    const o = acquaintance(v, index, rng)
    if (p.sex[o] === p.sex[r] || p.spouse[o] !== 0 || Math.abs(p.bornTick[o] - p.bornTick[r]) > 60 || tick - p.bornTick[o] < 64 || closeKin(p, r, o)) continue
    const liking = rapport(q.ctx.w, r, o) + 0.3 * p.status[o] + 0.3 * rng.next()
    if (liking > top) { top = liking; best = o }
  }
  if (best < 0) return
  p.relate(r, p.id[best], 'lover', 24)
  p.relate(best, p.id[r], 'lover', 18)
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
    p.relate(o, p.id[r], 'mentor', 12)
    p.relate(r, p.id[o], 'student', 9)
    taught++
  }
}

/** One person's social year. Returns the warmth of their ties for the sense of belonging. */
export function mingle(q: Outlook, v: Survey, r: number, index: number, age: number, rng: Rng): number {
  const { w } = q.ctx
  const p = w.people
  const warmth = tend(q, v, r, rng)
  // Family first: one parent or the spouse, in turn.
  const id = [p.mother[r], p.father[r], p.spouse[r]][(p.id[r] + q.ctx.year) % 3], kin = p.row(id)
  if (kin >= 0 && !p.dead[kin] && p.settlement[kin] === v.s.id) {
    const spouse = id === p.spouse[r]
    p.relate(r, id, spouse ? 'lover' : 'kin', 12)
    p.relate(kin, p.id[r], spouse ? 'lover' : 'kin', 10)
  }
  if (v.rows.length > 1 && rng.next() < 0.35 + (0.5 * p.personality[r * N_PERSONALITY + PERS.sociability]) / 255) {
    const o = acquaintance(v, index, rng)
    if (o !== r && !closeKin(p, r, o) && p.spouse[r] !== p.id[o] && p.affinity(r, p.id[o]) === 0 && w.tick - p.bornTick[o] >= 20) {
      const first = 40 * rapport(w, r, o) + 24 * (rng.next() - 0.5)
      if (first > 8 || first < -14 / w.config.rates.conflict) {
        p.relate(r, p.id[o], first > 0 ? 'friend' : 'rival', first)
        p.relate(o, p.id[r], first > 0 ? 'friend' : 'rival', first * 0.8)
      }
    }
  }
  if (age >= 16 && age < 50 && p.spouse[r] === 0 && (p.action[r] === ACT.court || p.goal[r] === GOAL.find_partner)) court(q, v, r, index, rng)
  if (p.action[r] === ACT.teach) teach(q, v, r, index, rng)
  return warmth
}
