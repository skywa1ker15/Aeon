/** War away from the battlefield: spies, sabotage, closed trade routes, and techniques learned from the enemy. */
import { N_SKILLS, OCCUPATIONS, SKILLS } from '../../constants.ts'
import { clamp } from '../../core/dmath.ts'
import type { Rng } from '../../core/rng.ts'
import type { Civ, Settlement, War } from '../../types.ts'
import { adjustOpinion } from '../diplomacy.ts'
import { takeStock } from '../economy.ts'
import { nounOf } from '../techdefs.ts'
import { grantTech, hasTech, TECH_DEFS } from '../technology.ts'
import type { TechDef } from '../technology.ts'
import { aliveCiv, armiesOf, canFight, foe, GOOD, lastBattleEvent, living, MOD, placesOf, seatOf, sideIds, sideOf, trait01 } from './common.ts'
import type { Side, Theatre } from './common.ts'

const TRADER = OCCUPATIONS.indexOf('trader'), EXPLORER = OCCUPATIONS.indexOf('explorer'), SCHOLAR = OCCUPATIONS.indexOf('scholar')
const SCHOLARSHIP = SKILLS.indexOf('scholarship')

/** Techniques of one place that another lacks but has the groundwork for. */
const secrets = (from: Settlement, to: Settlement, wanted: (d: TechDef) => boolean): TechDef[] =>
  TECH_DEFS.filter((d) => wanted(d) && hasTech(from, d.id) && !hasTech(to, d.id) && d.requires.every((group) => group.some((x) => hasTech(to, x))))
/** The arts of war are guarded. Peaceful techniques leak through trade, neighbours and technology's own agents. */
const military = (d: TechDef): boolean => d.domain === 'military'

/** One rival pair in four is reviewed each season: both sides may send someone to look, listen or set fires. */
export function spySeason(t: Theatre): void {
  const { ctx, w } = t
  for (const rel of w.relations) {
    if (rel.id % 4 !== ctx.season || (rel.tension < 40 && !rel.atWar && !rel.rivalry)) continue
    const a = aliveCiv(w, rel.a), b = aliveCiv(w, rel.b)
    if (!a || !b) continue
    const rng = ctx.rng(`war:spy:${rel.id}`)
    const chance = 0.012 * (1 + rel.tension / 60 + (rel.atWar ? 1 : 0)) * w.config.rates.conflict
    if (rng.chance(chance)) infiltrate(t, rng, a, b, rel.atWar)
    if (rng.chance(chance)) infiltrate(t, rng, b, a, rel.atWar)
  }
}

function infiltrate(t: Theatre, rng: Rng, me: Civ, other: Civ, warId: number): void {
  const { ctx, w } = t
  const p = w.people
  const home = seatOf(me, placesOf(t, me.id)), target = seatOf(other, placesOf(t, other.id))
  if (!home || !target) return
  const fits = (r: number): number => (canFight(w, r) && p.id[r] !== me.leaderId ? trait01(w, r, 'risk_tolerance') + trait01(w, r, 'curiosity') + p.skills[r * N_SKILLS + SCHOLARSHIP]! / 255 + ([TRADER, EXPLORER, SCHOLAR].includes(p.occupation[r]!) ? 0.6 : 0) : 0)
  const spy = ctx.residents(home.id).reduce((best, r) => (fits(r) > (best < 0 ? 1.4 : fits(best)) ? r : best), -1)
  if (spy < 0) return
  const name = p.fullName(spy)
  const plans = secrets(target, home, military)
  const sabotage = warId > 0 && (plans.length === 0 || rng.chance(0.5))
  if (!sabotage && plans.length === 0) return
  const war = w.wars.get(warId)
  const causes = war ? [war.eventId] : []
  const base = { cell: target.cell, people: [p.id[spy]!], settlements: [target.id, home.id], civs: [me.id, other.id], causes }
  const why = war ? `${me.name} and ${other.name} were at war` : `${me.name} distrusted ${other.name} and wanted to know what it knew`
  if (!rng.chance(clamp(0.62 - 0.05 * (target.mods[MOD.communication]! - 1) + 0.2 * (trait01(w, spy, 'caution') - 0.5), 0.3, 0.8))) {
    const id = ctx.emit({
      type: 'espionage', importance: 1, title: `${other.name} caught a spy from ${me.name}`, description: `${name} of ${home.name} was found out in ${target.name} and put to death.`,
      cause: why, ...base, consequences: [`${other.name} trusts ${me.name} less`],
    })
    ctx.kill(spy, 'execution', { causes: [id], detail: `executed as a spy in ${target.name}` })
    adjustOpinion(ctx, me.id, other.id, -10, 10, `a spy from ${me.name} was caught in ${target.name}`, id, me.id)
    return
  }
  p.fame[spy]! += 1
  if (sabotage) {
    const good = target.stock[GOOD.weapons]! > target.population * 0.1 && rng.chance(0.5) ? 'weapons' : 'food'
    const burnt = takeStock(ctx, target, good, target.stock[GOOD[good]]! * rng.range(0.08, 0.25))
    if (burnt < 1) return
    const id = ctx.emit({ type: 'espionage', importance: 1, title: `Fire in the stores of ${target.name}`, description: `${name} of ${home.name} got into ${target.name} and burned ${Math.round(burnt)} ${good === 'food' ? 'rations of food' : 'weapons'}.`, cause: why, ...base })
    if (good === 'food') ctx.schedule(ctx.tick + 1, 'warfare:danger', { settlementId: target.id, danger: 0.1, oppression: 0, eventId: id }, 10)
    return
  }
  const tech = rng.pick(plans), what = nounOf(tech)
  const id = ctx.emit({ type: 'espionage', importance: 2, title: `${me.name} learned the secret of ${what} from ${other.name}`, description: `${name} of ${home.name} lived in ${target.name} long enough to see ${what} at first hand, and came home with the knowledge.`, cause: why, ...base })
  grantTech(ctx, home, tech.id, `Espionage: ${name} had watched how it is done in ${target.name}`, 0, [id])
}

/** After a battle each side may copy arms and methods it met in the hands of the other. */
export function learnFromBattle(t: Theatre, war: War): void {
  const last = war.battles[war.battles.length - 1]
  if (!last || last.tick !== t.ctx.tick) return
  const { ctx, w } = t
  const a = aliveCiv(w, war.attackers[0]!), d = aliveCiv(w, war.defenders[0]!)
  const x = a && seatOf(a, placesOf(t, a.id)), y = d && seatOf(d, placesOf(t, d.id))
  if (!x || !y) return
  const rng = ctx.rng(`war:learn:${war.id}`)
  for (const [from, to, civ] of [[x, y, d], [y, x, a]] as const) {
    if (!rng.chance(0.12)) continue
    const known = secrets(from, to, military)
    if (known.length > 0) grantTech(ctx, to, rng.pick(known).id, `${civ.demonym} soldiers met it in the hands of the enemy at the ${last.name} and copied it`, 0, [last.eventId])
  }
}

/** Closes routes that cross the front, lead to a besieged place, or run through waters the stronger fleet controls. */
export function blockade(t: Theatre, war: War): void {
  const { ctx, w } = t
  const closed: number[] = []
  let volume = 0
  for (const r of w.tradeRoutes) {
    if (r.closedTick >= 0) continue
    const x = w.settlements.get(r.from), y = w.settlements.get(r.to)
    if (!x || !y) continue
    const sx = sideOf(war, x.civId), sy = sideOf(war, y.civId)
    if (sx < 0 && sy < 0) continue
    const by = blocker(t, war, r.bySea, x, y, sx, sy)
    if (by && !r.blockedBy) { r.blockedBy = by; volume += r.volume; closed.push(by) }
    else if (!by && r.blockedBy && sideOf(war, r.blockedBy) >= 0) r.blockedBy = 0
  }
  if (closed.length === 0 || volume < 1) return
  const civ = w.civs.must(closed[0]!)
  const victim = aliveCiv(w, sideIds(war, foe(sideOf(war, civ.id) as Side))[0]!)
  ctx.emit({
    type: 'blockade', importance: 1, title: `${civ.name} cut the trade of ${victim?.name ?? 'its enemy'}`, description: `Soldiers and ships of ${civ.name} closed ${closed.length} trade ${closed.length === 1 ? 'route' : 'routes'} that had carried goods worth ${Math.round(volume)} a year.`,
    cause: `The ${war.name} was being fought across them`, causes: [lastBattleEvent(war) || war.eventId, war.eventId], cell: w.settlements.get(victim?.capitalId ?? 0)?.cell ?? -1, civs: [civ.id, victim?.id ?? 0], data: { warId: war.id, routes: closed.length }, key: `war:blockade:${war.id}`, keyYears: 50,
  })
}
/** Civ that keeps a route shut, 0 when it stays open. */
function blocker(t: Theatre, war: War, bySea: boolean, x: Settlement, y: Settlement, sx: Side | -1, sy: Side | -1): number {
  const { w } = t
  if (sx >= 0 && sy >= 0 && sx !== sy) return (w.civs.get(x.civId)?.soldiers ?? 0) >= (w.civs.get(y.civId)?.soldiers ?? 0) ? x.civId : y.civId
  for (const s of [x, y]) if (s.besiegedBy === war.id) {
    const side = sideOf(war, s.civId)
    const camp = armiesOf(w, war).find((a) => a.cell === s.cell && a.state === 'besieging')
    return camp?.civId ?? (side >= 0 ? sideIds(war, foe(side as Side))[0]! : 0)
  }
  if (!bySea) return 0
  const end = sx >= 0 ? x : y, side = (sx >= 0 ? sx : sy) as Side
  const sea = (civId: number): number => { const c = aliveCiv(w, civId), s = c && w.settlements.get(c.capitalId); return s && living(s) ? s.mods[MOD.sea_travel]! * Math.sqrt(c.population) : 0 }
  const enemy = sideIds(war, foe(side))[0]!
  return sea(enemy) > 1.8 * sea(end.civId) && sea(enemy) > 12 ? enemy : 0
}
