/**
 * War as state: declared causes, armies made of residents, marches, battles, sieges, occupation and terms.
 *  warfare/declare   sides, allies, names, first call to arms
 *  warfare/armies    mustering, supply, movement, morale, dismissal
 *  warfare/campaign  what each army does in a season
 *  warfare/battle    who wins and who dies
 *  warfare/siege     assault, siege, sack, occupation, resistance
 *  warfare/peace     the wish for peace and what the terms change
 *  warfare/raids     plunder without a declared war
 *  warfare/shadow    spies, sabotage, blockades, copied arms
 */
import { FLAG, OCCUPATIONS } from '../constants.ts'
import { clamp01 } from '../core/dmath.ts'
import type { SimContext, System, War } from '../types.ts'
import { disband, levyShare, march, roster, sendHome, sustain } from './warfare/armies.ts'
import { wageWar, weigh } from './warfare/campaign.ts'
import { activeWars, aliveCiv, canFight, fighterWorth, GOOD, hasLaw, isActive, living, MOD, openTheatre, placesOf, sideOf, standingArmy } from './warfare/common.ts'
import type { Theatre } from './warfare/common.ts'
import { feelingOf, finish, negotiate, resultByScore } from './warfare/peace.ts'
import type { WarResult } from './warfare/peace.ts'
import { raidSeason, reprisal } from './warfare/raids.ts'
import { blockade, learnFromBattle, spySeason } from './warfare/shadow.ts'

export { declareWar } from './warfare/declare.ts'

/** Ends a war now and applies terms: by default whoever is ahead gets theirs, or neither when the score is close. */
export function endWar(ctx: SimContext, war: War, outcome: string, result?: WarResult): void {
  const gone = !aliveCiv(ctx.w, war.attackers[0]!) || !aliveCiv(ctx.w, war.defenders[0]!)
  finish(openTheatre(ctx), war, outcome, result ?? (gone ? 'collapse' : resultByScore(war)))
}

/** Armies whose war is over walk home; those without a state behind them, or without soldiers, break up. */
function bringHome(t: Theatre): void {
  const { w } = t
  for (const a of w.armies) {
    const war = w.wars.get(a.warId)
    const fighting = !!war && isActive(war) && sideOf(war, a.civId) >= 0
    if (roster(w, a).length === 0 || !aliveCiv(w, a.civId)) { disband(t, a, 'war'); continue }
    if (fighting && a.state !== 'returning') continue
    if (a.state !== 'returning') { sendHome(t, a); continue }
    sustain(t, war ?? null, a)
    march(t, war, a)
    if (a.path.length > 0 && a.soldiers.length > 0) continue
    const home = w.settlements.get(a.homeId)
    if (home && living(home) && home.cell !== a.cell && home.civId === a.civId && a.soldiers.length > 0 && t.ctx.tick - (a.stateTick ?? 0) < 12) { sendHome(t, a); continue }
    if (fighting && a.soldiers.length > 0) { a.state = 'mustering'; a.stateTick = t.ctx.tick }
    else disband(t, a, war ? feelingOf(war, a.civId) : 'war')
  }
}

/** Marks of war that no longer have a war behind them, and soldiers whose home left the state they serve. */
function tidy(t: Theatre): void {
  const { w } = t
  const p = w.people
  for (const s of t.places) {
    if (s.besiegedBy) {
      const war = w.wars.get(s.besiegedBy)
      if (!war || !isActive(war) || !w.armies.find((a) => a.warId === war.id && a.cell === s.cell && a.state === 'besieging')) s.besiegedBy = 0
    }
    if (s.occupierId && (s.occupierId === s.civId || !activeWars(w).some((x) => sideOf(x, s.occupierId) >= 0 && sideOf(x, s.civId) >= 0 && sideOf(x, s.occupierId) !== sideOf(x, s.civId)))) s.occupierId = 0
  }
  for (const a of w.armies) for (const id of a.soldiers) {
    const r = p.row(id)
    if (r < 0 || p.dead[r] || w.settlements.get(p.settlement[r]!)?.civId === a.civId) continue
    p.army[r] = 0
    p.flags[r]! &= ~(FLAG.soldier | FLAG.commander)
  }
}

const SOLDIER = OCCUPATIONS.indexOf('soldier')
/** Yearly per civ: people under arms, what the civ could put in the field, fading weariness, and captives set free. */
function census(t: Theatre): void {
  const { ctx, w } = t
  const p = w.people
  for (const civ of w.civs) {
    if (civ.endedTick >= 0 || civ.id % 4 !== ctx.season) continue
    const share = levyShare(w, civ, true)
    const rng = ctx.rng(`war:captives:${civ.id}`)
    const freeing = hasLaw(civ, 'abolition') ? 1 : hasLaw(civ, 'slavery') ? 0.02 : 0.1
    let soldiers = 0, strength = 0
    for (const s of placesOf(t, civ.id)) {
      const force = 0.6 * s.mods[MOD.attack]! + 0.4 * s.mods[MOD.defense]!
      const arms = 0.8 + 0.5 * Math.min(1, s.stock[GOOD.weapons]! / Math.max(1, s.population * share * 0.4))
      let worth = 0
      for (const r of ctx.residents(s.id)) {
        const serving = p.army[r]! > 0 || p.occupation[r] === SOLDIER
        if (serving) soldiers++
        if (serving) worth += 1.3 * fighterWorth(w, r)
        else if (canFight(w, r)) worth += share * fighterWorth(w, r)
        if (p.flags[r]! & FLAG.captive && rng.chance(freeing)) p.flags[r]! &= ~FLAG.captive
      }
      strength += worth * force * arms
    }
    civ.soldiers = soldiers
    // Drill, pay and officers kept up between wars make the same people worth more in the field.
    civ.militaryStrength = Math.round(strength * (1 + 0.2 * standingArmy(civ)) * 10) / 10
    if (!w.wars.find((x) => isActive(x) && sideOf(x, civ.id) >= 0)) civ.warWeariness = clamp01(civ.warWeariness - 0.05)
  }
}

export const warfareSystem: System = {
  name: 'warfare',
  run(ctx) {
    const t = openTheatre(ctx)
    const { w } = ctx
    if (w.armies.size > 0 || w.wars.size > 0) {
      tidy(t)
      bringHome(t)
      for (const war of activeWars(w)) {
        wageWar(t, war)
        learnFromBattle(t, war)
        blockade(t, war)
        weigh(t, war)
        negotiate(t, war)
      }
      for (const a of w.armies.filter((x) => roster(w, x).length === 0 || !aliveCiv(w, x.civId))) disband(t, a, 'war')
    }
    raidSeason(t)
    spySeason(t)
    census(t)
  },
  handlers: {
    'warfare:reprisal': reprisal,
    'warfare:danger'(ctx, payload) {
      const s = ctx.w.settlements.get(Number(payload['settlementId']))
      if (!s || !living(s)) return
      const eventId = Number(payload['eventId'])
      if (!ctx.signals.hardship.has(s.id)) ctx.signals.hardship.set(s.id, eventId)
      const push = ctx.signals.pushFactors.get(s.id) ?? { hunger: 0, danger: 0, crowding: 0, oppression: 0, eventId: 0 }
      push.danger += Number(payload['danger'])
      push.oppression += Number(payload['oppression'])
      push.eventId ||= eventId
      ctx.signals.pushFactors.set(s.id, push)
    },
  },
}
