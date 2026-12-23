/** The start of a war: who stands on which side, what it is called, and the first call to arms. */
import type { WarGoal } from '../../constants.ts'
import { clamp } from '../../core/dmath.ts'
import type { Civ, SimContext, War } from '../../types.ts'
import { adjustOpinion, contact, relationOf, treatyBetween } from '../diplomacy.ts'
import { aliveCiv, atWar, count, followedByDiplomacy, isActive, listNames, numbered, openTheatre, peopleIn, placesOf, sideOf } from './common.ts'
import type { Theatre } from './common.ts'
import { callUp } from './armies.ts'

const AIMS: Record<WarGoal, (d: Civ) => string> = {
  territory: (d) => `land held by ${d.name}`, resources: (d) => `the food and raw materials of ${d.name}`, conquest: (d) => `rule over the whole of ${d.name}`, independence: (d) => `freedom from ${d.name}`,
  succession: (d) => `the right to rule ${d.name}`, religion: () => 'the triumph of its faith', ideology: (d) => `a change of rule in ${d.name}`, revenge: () => 'revenge', raid: () => 'plunder',
  revolution: (d) => `the overthrow of the government of ${d.name}`, liberation: (d) => `the release of people held by ${d.name}`, trade: () => 'open trade routes',
}

const ores = (prize: NonNullable<War['prize']>): string => listNames(prize.map((x) => x.replace('_', ' ')))
/** What is fought for, in words. Rebels ask their rulers for something; a feud is about what raiders took. */
const aimIn = (kind: War['kind'], goal: WarGoal, d: Civ, prize: War['prize']): string =>
  prize?.length ? `the ${ores(prize)} of ${d.name}` : kind === 'rebellion' && goal === 'resources' ? `lower dues and a share of the stores of ${d.name}` : kind === 'rebellion' && goal === 'liberation' ? `an end to bondage in ${d.name}` : kind === 'raid' ? `to pay back the raiders of ${d.name} in kind` : AIMS[goal](d)

function nameWar(t: Theatre, a: Civ, d: Civ, goal: WarGoal, kind: War['kind']): string {
  const base = kind === 'civil' ? `${d.demonym} Civil War` : kind === 'revolution' ? `${d.demonym} Revolution` : kind === 'separatist' || goal === 'independence' ? `${a.demonym} War of Independence`
    : kind === 'rebellion' ? `${a.demonym} Rebellion` : goal === 'succession' ? `War of the ${d.demonym} Succession` : `${a.demonym}\u2013${d.demonym} ${kind === 'raid' ? 'Raids' : 'War'}`
  const mirror = `${d.demonym}\u2013${a.demonym} War`
  return numbered(base, 1 + t.w.wars.all().filter((x) => x.name.endsWith(base) || x.name.endsWith(mirror)).length)
}

/** Partners by treaty or tribute who take up arms beside `lead`. Those who stay away are remembered for it. */
function allies(t: Theatre, war: War, lead: Civ, enemy: Civ, defending: boolean): Civ[] {
  const { ctx, w } = t
  const joined: Civ[] = []
  for (const c of ctx.civs()) {
    if (sideOf(war, c.id) >= 0 || placesOf(t, c.id).length === 0) continue
    const pact = treatyBetween(w, c.id, lead.id, 'alliance'), vassal = c.overlordId === lead.id, lord = lead.overlordId === c.id
    if (!pact && !vassal && !lord) continue
    if (atWar(w, c.id, lead.id) || c.overlordId === enemy.id || enemy.overlordId === c.id || treatyBetween(w, c.id, enemy.id, 'alliance')) continue
    const trust = relationOf(w, c.id, lead.id)?.trust ?? 30
    const burden = w.wars.all().reduce((n, x) => n + (isActive(x) && x.id !== war.id && sideOf(x, c.id) >= 0 ? 1 : 0), 0)
    // An alliance binds its members to defend each other. For an attack they need a quarrel of their own.
    const quarrel = (relationOf(w, c.id, enemy.id)?.tension ?? 0) / 100
    const willing = clamp((defending ? 0.55 : 0.6 * quarrel - 0.1) + trust / 250 + (vassal ? 0.15 : 0) - c.warWeariness * 0.7 - burden * 0.35 - (followedByDiplomacy(war) && war.kind !== 'interstate' ? 0.4 : 0), 0, 0.95)
    if (ctx.rng(`war:ally:${war.id}:${c.id}`).chance(willing)) joined.push(c)
    else if (pact && defending) adjustOpinion(ctx, lead.id, c.id, -12, 4, `${c.name} did not come to the aid of ${lead.name}`)
  }
  return joined
}

/**
 * Starts a war between two living civs. Returns null when either is gone, has no home left, or they already fight.
 * For risings the attacker is the breakaway civ created by the caller. `prize` names the ores a war for resources is about.
 */
export function declareWar(ctx: SimContext, attackerId: number, defenderId: number, goal: WarGoal, kind: War['kind'], cause: string, causes: number[] = [], prize: War['prize'] = []): War | null {
  const { w } = ctx
  const a = aliveCiv(w, attackerId), d = aliveCiv(w, defenderId)
  if (!a || !d || a === d || atWar(w, a.id, d.id)) return null
  const t = openTheatre(ctx)
  const homeA = placesOf(t, a.id), homeD = placesOf(t, d.id)
  if (homeA.length === 0 || homeD.length === 0) return null
  const war = w.wars.create((id) => ({
    id, name: nameWar(t, a, d, goal, kind), goal, kind, attackers: [a.id], defenders: [d.id], startTick: ctx.tick, endTick: -1, score: 0,
    casualties: { attackers: 0, defenders: 0, civilians: 0 }, battles: [], outcome: '', causeEventId: causes[0] ?? 0, eventId: 0, guerrilla: 0, ...(prize.length ? { prize } : {}),
  }))
  const withA = kind === 'raid' ? [] : allies(t, war, a, d, false)
  war.attackers.push(...withA.map((c) => c.id))
  const withD = allies(t, war, d, a, true)
  war.defenders.push(...withD.map((c) => c.id))

  const people = (list: Civ[]): number => list.reduce((n, c) => n + peopleIn(placesOf(t, c.id)), 0)
  const sideA = people([a, ...withA]), sideD = people([d, ...withD])
  // Hunger at home is part of the story when a people fights for land or food.
  const hunger = goal === 'resources' || goal === 'territory' || goal === 'raid' ? homeA.map((s) => ctx.signals.hardship.get(s.id) ?? 0).find((id) => id > 0) : undefined
  const world = t.places.reduce((n, s) => n + s.population, 0)
  war.eventId = ctx.emit({
    type: 'war_declared', importance: kind === 'raid' ? 2 : Math.min(sideA, sideD) > Math.max(150, world * 0.15) ? 4 : 3,
    title: kind === 'interstate' || kind === 'raid' ? `${a.name} went to war with ${d.name}` : `${a.name} took up arms against ${d.name}`,
    description: `The ${war.name} began. ${a.name}, ${count(peopleIn(homeA), 'person', 'people')} in ${count(homeA.length, 'settlement')}, wants ${aimIn(kind, goal, d, war.prize)}; ${d.name} has ${count(peopleIn(homeD), 'person', 'people')} in ${count(homeD.length, 'settlement')}.`
      + (withA.length ? ` ${listNames(withA.map((c) => c.name))} joined ${a.name}.` : '') + (withD.length ? ` ${listNames(withD.map((c) => c.name))} came to the side of ${d.name}.` : ''),
    cause, causes: hunger ? [...causes, hunger] : causes, cell: w.settlements.get(d.capitalId)?.cell ?? homeD[0]!.cell, civs: [...war.attackers, ...war.defenders], people: [a.leaderId, d.leaderId], settlements: [a.capitalId, d.capitalId],
    data: { warId: war.id, goal, kind, attackers: sideA, defenders: sideD },
  })
  if (!followedByDiplomacy(war)) {
    const rel = relationOf(w, a.id, d.id) ?? contact(ctx, a.id, d.id, `the ${war.name} set them against each other`, [war.eventId])
    rel.atWar ||= war.id
  }
  for (const c of [a, ...withA]) callUp(t, war, c, false)
  return war
}
