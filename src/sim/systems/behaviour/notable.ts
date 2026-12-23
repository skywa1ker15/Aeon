/** The few personal events worth recording, each with its cause taken from state. */
import { BIOMES, FLAG, N_SKILLS, OCCUPATIONS, SKILLS } from '../../constants.ts'
import { distanceKm, isLand } from '../../core/geo.ts'
import { MAX_NEIGHBORS } from '../../core/grid.ts'
import type { Rng } from '../../core/rng.ts'
import type { EmitInput, SimContext } from '../../types.ts'
import { reveal } from '../exploration.ts'
import type { Survey } from './survey.ts'
import { JOB_SKILL, MOD, OCC, TRAIT, PERS } from './tables.ts'

/** Emits only when every key is out of its quiet period, so one busy settlement cannot fill the log. Returns 0 otherwise. */
function rare(ctx: SimContext, keys: [string, number][], build: () => EmitInput): number {
  const seen = ctx.w.history.keys
  for (const [key, years] of keys) if (seen[key] !== undefined && ctx.tick - seen[key] < years * 4) return 0
  for (const [key] of keys.slice(1)) seen[key] = ctx.tick
  return ctx.emit({ ...build(), key: keys[0][0], keyYears: keys[0][1] })
}

/** Event behind the settlement's present trouble: this tick's hardship, a running famine, a hazard or a war. */
export function troubleEvent(ctx: SimContext, v: Survey): number {
  return ctx.signals.hardship.get(v.s.id) ?? (v.s.accounts?.famineId || v.hazard?.eventId || v.war?.eventId || 0)
}

const ARTISANS: Record<number, EmitInput['type']> = { [OCC.crafter]: 'art', [OCC.artist]: 'art', [OCC.healer]: 'medicine', [OCC.builder]: 'building', [OCC.scholar]: 'philosophy', [OCC.engineer]: 'building' }

/** Someone reached the top of a craft. Recorded when nobody else in the settlement comes close. */
export function mastery(ctx: SimContext, v: Survey, r: number, age: number): number {
  const p = ctx.w.people
  const job = p.occupation[r], type = ARTISANS[job], skill = JOB_SKILL[job]
  const level = p.skills[r * N_SKILLS + skill]
  if (!type || level < 195 || p.fame[r] < 0.5) return 0
  let second = 0
  for (const o of v.rows) if (o !== r && p.skills[o * N_SKILLS + skill] > second) second = p.skills[o * N_SKILLS + skill]
  if (second > level) return 0
  const name = p.fullName(r), trade = OCCUPATIONS[job], what = SKILLS[skill]
  return rare(ctx, [[`behaviour:mastery:${v.s.id}:${job}`, 50], [`behaviour:mastery:${job}`, 30], ['behaviour:mastery', 6]], () => ({
    type, importance: 1, title: `${name} became the finest ${trade} in ${v.s.name}`,
    description: `${name}, ${Math.floor(age)}, reached a skill of ${level} out of 255 in ${what}. ${second > 0 ? `The next best person in ${v.s.name} stands at ${second}.` : `Nobody else in ${v.s.name} practises it.`}`,
    cause: `Years of daily work as a ${trade} in ${v.s.name}`, cell: v.s.cell, people: [p.id[r]], settlements: [v.s.id], civs: [v.s.civId], consequences: [`${p.given[r]} can now teach ${what} to the next generation.`],
    data: { skill: level, runnerUp: second },
  }))
}

/** Two people of standing from different families became sworn enemies. */
export function feud(ctx: SimContext, v: Survey, a: number, b: number): number {
  const p = ctx.w.people
  const na = p.fullName(a), nb = p.fullName(b), place = v.s.name
  const trouble = v.s.foodSecurity < 0.9 || v.danger > 0.4 ? troubleEvent(ctx, v) : 0
  const cause = v.s.foodSecurity < 0.9 ? `Food in ${place} covered only ${Math.round(v.s.foodSecurity * 100)} percent of what people needed, and quarrels over shares turned bitter`
    : p.religion[a] !== p.religion[b] ? `The two hold different faiths and had quarrelled for years`
    : (p.flags[a] | p.flags[b]) & FLAG.leader ? `A long dispute over who should have the say in ${place}`
    : `Repeated quarrels between two people of high standing in ${place}`
  return rare(ctx, [[`behaviour:feud:${v.s.id}`, 40], ['behaviour:feud', 10]], () => ({
    type: 'faction', importance: 1, title: `A feud divided the ${p.family[a] || p.given[a]} and ${p.family[b] || p.given[b]} families in ${place}`,
    description: `${na} and ${nb} of ${place} became open enemies, and their relatives took sides.`,
    cause, causes: [trouble], cell: v.s.cell, people: [p.id[a], p.id[b]], settlements: [v.s.id], civs: [v.s.civId], consequences: ['Close relatives of both now count each other as rivals.'],
  }))
}

const heading = (dLat: number, dLon: number): string => (Math.abs(dLat) > Math.abs(dLon) ? (dLat > 0 ? 'north' : 'south') : dLon > 0 ? 'east' : 'west')

/** A long walk alone: over land, away from home, as far as body and nerve allow. Everything seen goes onto the home map. */
export function journey(ctx: SimContext, v: Survey, r: number, age: number, rng: Rng): { km: number; event: number } {
  const { w } = ctx
  const p = w.people, pl = w.planet, g = pl.grid
  const start = v.s.cell
  const reach = (60 + p.trait(r, TRAIT.endurance) + p.person(r, PERS.risk_tolerance)) * Math.min(3, Math.max(0.5, v.s.mods[MOD.land_travel]))
  const mapId = v.civ?.mapId || v.s.mapId
  let at = start, km = 0, seen = 0
  const passed: string[] = []
  while (km < reach) {
    let next = -1, far = -Infinity
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const c = g.neighbors[at * MAX_NEIGHBORS + k]
      if (c < 0 || !isLand(pl, c)) continue
      const d = distanceKm(pl, start, c) * (0.8 + 0.4 * rng.next())
      if (d > far) { far = d; next = c }
    }
    if (next < 0 || distanceKm(pl, start, next) <= km) break
    at = next
    km = distanceKm(pl, start, at)
    seen += reveal(w, mapId, at, 1)
    const met = w.settlements.get(pl.settlementAt[at])
    if (met && met.id !== v.s.id && passed.length < 3) passed.push(met.name)
  }
  // Expeditions report for themselves; a lone walk is news only where nobody else has just come back.
  if (km < 80 || (seen === 0 && passed.length === 0) || w.history.recent.some((e) => e.type === 'exploration' && ctx.tick - e.tick <= 8 && e.settlements.includes(v.s.id))) return { km, event: 0 }
  const name = p.fullName(r), toward = heading(g.lat[at] - g.lat[start], g.lon[at] - g.lon[start])
  const event = rare(ctx, [[`behaviour:journey:${v.s.id}`, 50], ['behaviour:journey', 15]], () => ({
    type: 'exploration', importance: 1, title: `${name} returned to ${v.s.name} after walking ${Math.round(km)} km ${toward}`,
    description: `${name}, ${Math.floor(age)}, went alone as far as the ${BIOMES[pl.biome[at]].replace('_', ' ')} ${Math.round(km)} km ${toward} of ${v.s.name}${passed.length ? `, passing ${passed.join(', ')}` : ''}, and came home.`,
    cause: `${p.given[r]} had wanted to see what lay beyond the land known in ${v.s.name}`, cell: at, people: [p.id[r]], settlements: [v.s.id], civs: [v.s.civId],
    consequences: seen > 0 ? [`${seen} places were added to what ${v.s.name} knows of the world.`] : [], data: { km: Math.round(km), newPlaces: seen },
  }))
  return { km, event }
}
