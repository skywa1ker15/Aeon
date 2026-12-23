/** Who really decides for a civ: its leader, or the adult who rules in the name of a leader who is still a child. */
import { FLAG, N_SKILLS, SKILLS } from '../../constants.ts'
import type { Civ, World } from '../../types.ts'

/** Ticks after which a leader needs nobody to rule for them. */
const OF_AGE = 16 * 4
const LEADERSHIP = SKILLS.indexOf('leadership')
const isChild = (w: World, row: number): boolean => w.tick - w.people.bornTick[row]! < OF_AGE
/** True while the seat is held by a living child. */
export function underAge(w: World, civ: Civ): boolean {
  const r = w.people.row(civ.leaderId)
  return r >= 0 && !w.people.dead[r] && isChild(w, r)
}

/** A living parent among the same people, or else the most respected adult of the capital. Returns a person id, 0 when there is nobody. */
export function pickRegent(w: World, civ: Civ): number {
  const p = w.people, child = p.row(civ.leaderId)
  if (child < 0) return 0
  const able = (r: number): boolean => r >= 0 && !p.dead[r] && !isChild(w, r) && !(p.flags[r]! & (FLAG.captive | FLAG.exile)) && w.settlements.get(p.settlement[r]!)?.civId === civ.id
  const standing = (r: number): number => 0.6 * p.status[r]! + (0.4 * p.skills[r * N_SKILLS + LEADERSHIP]!) / 255
  const parents = [p.row(p.mother[child]!), p.row(p.father[child]!)].filter(able)
  if (parents.length) return p.id[parents.reduce((a, b) => (standing(b) > standing(a) ? b : a))]!
  let best = -1
  for (let r = 0; r < p.count; r++) if (p.settlement[r] === civ.capitalId && able(r) && (best < 0 || standing(r) > standing(best))) best = r
  return best < 0 ? 0 : p.id[best]!
}

/** Person id of whoever takes the decisions of a civ this season. */
export function rulerOf(w: World, civ: Civ): number {
  if (!underAge(w, civ)) return civ.leaderId
  const p = w.people, named = civ.leaders.at(-1)?.regentId ?? 0, r = named ? p.row(named) : -1
  if (r >= 0 && !p.dead[r] && w.settlements.get(p.settlement[r]!)?.civId === civ.id) return named
  return pickRegent(w, civ) || civ.leaderId
}

/** How the regent stands to the child, in words. */
export function regentRole(w: World, civ: Civ, regentId: number): string {
  const p = w.people, child = p.row(civ.leaderId), r = p.row(regentId)
  if (child < 0 || r < 0) return ''
  return p.mother[child] === regentId ? 'mother' : p.father[child] === regentId ? 'father' : 'guardian'
}
