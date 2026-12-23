/** Courtship, marriage, parting, foster care and feuds. */
import { FLAG, MEMORY_KINDS, MODS, N_MEMORIES, N_RELATIONS, N_TRAITS, RELATION_KINDS, TRAITS } from '../constants.ts'
import { clamp, clamp01, cos, lerp } from '../core/dmath.ts'
import { distanceKm } from '../core/geo.ts'
import type { PeopleStore } from '../core/people.ts'
import type { Rng } from '../core/rng.ts'
import type { Settlement, SimContext, World } from '../types.ts'
import { cultureDistance } from './culture.ts'
import { knows, mapOf } from './exploration.ts'
import { areCloseKin, kinship } from './genetics.ts'
import { descentRule, temper } from './lifecycle-spawn.ts'
import { religiousAffinity } from './religion.ts'

export const TUNE = {
  /** Youngest age (years) at which women and men look for a partner. */
  brideAge: 16, groomAge: 18,
  /** Years by which full birth control and schooling delay the search. */
  modernDelay: 5,
  /** Suitors a woman weighs in one season of courtship. */
  suitors: 14,
  /** Score a suitor must reach at age 18; it falls every year after. */
  standards: 0.45, standardsFall: 0.05,
  /** Random part of attraction. */
  chemistry: 0.4,
  /** Weight of visible vigour in the choice of a partner, and how much more often a couple sleeps together per unit of it above what is usual. */
  vigour: 2, desire: 0.45,
  /** Coefficient of kinship from which marriage is forbidden (half siblings, aunts, uncles), and the dislike of nearer relatives below it. */
  forbiddenKinship: 0.125, kinAversion: 10,
  /** Reach of marriage ties between neighbouring places on foot, and how many times farther people go to a known place when no neighbour suits. */
  marriageRangeKm: 160, farther: 3,
  /** Seasons of mourning before remarriage. */
  mourning: 5,
  /** Yearly chance that a woman of this age or older for whom no single man can be found becomes the second partner of a married one; falls with schooling. Keeps a small band alive when chance or war leaves it short of men. */
  shareHusband: 0.5, shareAge: 19,
  /** Yearly chance that an ordinary couple parts, and that a couple living apart does. */
  parting: 0.012, partingApart: 0.12,
  /** Yearly chance that a couple living apart reunites. */
  reunion: 0.5,
  /** Yearly chance that an average person kills a sworn enemy who lives in the same place. */
  murder: 0.0045,
  childAge: 14, adultAge: 16,
}

const SEASONS_OF_YEAR = 4
const TRAVEL = MODS.indexOf('land_travel'), LITERACY = MODS.indexOf('literacy')
const HEIGHT = TRAITS.indexOf('height'), STRENGTH = TRAITS.indexOf('strength'), COGNITION = TRAITS.indexOf('cognition'), IMMUNITY = TRAITS.indexOf('immunity')
const KIN = RELATION_KINDS.indexOf('kin'), ENEMY = RELATION_KINDS.indexOf('enemy'), LOVER = RELATION_KINDS.indexOf('lover'), FRIEND = RELATION_KINDS.indexOf('friend')
const WIDOWED = MEMORY_KINDS.indexOf('death_of_spouse')

// ───────── kinship
const siblings = (p: PeopleStore, a: number, b: number): boolean =>
  (p.mother[a] !== 0 && p.mother[a] === p.mother[b]) || (p.father[a] !== 0 && p.father[a] === p.father[b])

/** A lover, or a very close friend, outside marriage who lives in the same place, or -1. */
export function loverOf(ctx: SimContext, row: number): number {
  const p = ctx.w.people
  for (let i = row * N_RELATIONS; i < (row + 1) * N_RELATIONS; i++) {
    if (!(p.relKind[i] === LOVER && p.relAffinity[i]! >= 30) && !(p.relKind[i] === FRIEND && p.relAffinity[i]! >= 60)) continue
    const other = p.row(p.relId[i]!)
    if (other >= 0 && !p.dead[other] && p.sex[other] !== p.sex[row] && p.settlement[other] === p.settlement[row] && p.ageYears(other, ctx.tick) >= TUNE.groomAge && !areCloseKin(ctx.w, row, other)) return other
  }
  return -1
}

/** Row of a grown relative who cares for this child and lives in the same place, or -1. */
export function guardianOf(ctx: SimContext, child: number, sameplace = true): number {
  const p = ctx.w.people
  for (let i = child * N_RELATIONS; i < (child + 1) * N_RELATIONS; i++) {
    if (p.relKind[i] !== KIN) continue
    const g = p.row(p.relId[i]!)
    if (g >= 0 && !p.dead[g] && p.ageYears(g, ctx.tick) >= TUNE.adultAge && (!sameplace || p.settlement[g] === p.settlement[child])) return g
  }
  return -1
}

// ───────── marriage
function marriageReason(ctx: SimContext, a: number, b: number): string {
  const p = ctx.w.people
  const s = ctx.w.settlements.get(p.settlement[a]!)
  const place = s?.name ?? 'the same place'
  const liking = (p.affinity(a, p.id[b]!) + p.affinity(b, p.id[a]!)) / 2
  const elsewhere = p.settlement[a] === p.settlement[b] ? undefined : ctx.w.settlements.get(p.settlement[b]!)
  if (s && elsewhere) return `Both were unmarried, and their homes ${s.name} and ${elsewhere.name} are ${Math.round(distanceKm(ctx.w.planet, s.cell, elsewhere.cell))} km apart.`
  if (liking >= 20) return `They had grown close while living in ${place}.`
  const standing = p.status[a]! > p.status[b]! ? a : b
  if (p.status[standing]! >= 0.55) return `${p.given[standing]} was well regarded in ${place}, and both were unmarried.`
  if (p.religion[a] === p.religion[b] && p.religion[a]! > 0) return `Both were unmarried, lived in ${place} and shared the same beliefs.`
  return `Both were unmarried and lived in ${place}.`
}

/** Marries two living adults, updating both and emitting the event. An earlier marriage of either one ends first. Returns the event id, 0 when nothing changed. */
export function marry(ctx: SimContext, a: number, b: number, cause?: string): number {
  const p = ctx.w.people
  if (a === b || p.dead[a] || p.dead[b] || p.spouse[a] === p.id[b]) return 0
  for (const r of [a, b]) separate(ctx, r, `${p.fullName(r)} chose to marry someone else.`)
  const reason = cause ?? marriageReason(ctx, a, b)
  p.spouse[a] = p.id[b]!
  p.spouse[b] = p.id[a]!
  for (const [x, y] of [[a, b], [b, a]] as const) {
    p.relate(x, p.id[y]!, 'lover', 40)
    p.remember(x, 'marriage', 70, ctx.tick, p.id[y]!)
    p.stress[x] = Math.max(0, p.stress[x]! - 0.1)
  }
  const sa = ctx.w.settlements.get(p.settlement[a]!), sb = ctx.w.settlements.get(p.settlement[b]!)
  const fame = Math.max(p.fame[a]!, p.fame[b]!)
  const leads = ((p.flags[a]! | p.flags[b]!) & FLAG.leader) !== 0
  const na = p.fullName(a), nb = p.fullName(b)
  return ctx.emit({
    type: 'marriage', importance: fame >= 8 ? 2 : leads || fame >= 3 ? 1 : 0,
    title: `${na} and ${nb} married`,
    description: `${na}, ${Math.floor(p.ageYears(a, ctx.tick))}, and ${nb}, ${Math.floor(p.ageYears(b, ctx.tick))}, married${
      sa && sb && sa !== sb ? `, joining a family of ${sa.name} with one of ${sb.name}` : sa ? ` in ${sa.name}` : ''}.`,
    cause: reason, cell: sa?.cell ?? -1, people: [p.id[a]!, p.id[b]!], settlements: sa && sb && sa !== sb ? [sa.id, sb.id] : sa ? [sa.id] : [], civs: [sa?.civId ?? 0, sb?.civId ?? 0],
  })
}

/** Ends a marriage while both live. Only partings of leaders and famous people enter the event log. */
export function separate(ctx: SimContext, row: number, cause: string): void {
  const p = ctx.w.people
  const other = p.row(p.spouse[row]!)
  p.spouse[row] = 0
  if (other < 0 || p.dead[other]) return
  p.spouse[other] = 0
  for (const [x, y] of [[row, other], [other, row]] as const) {
    p.relate(x, p.id[y]!, 'rival', -60)
    p.remember(x, 'parting', -45, ctx.tick, p.id[y]!)
    p.stress[x] = clamp01(p.stress[x]! + 0.12)
  }
  const s = ctx.w.settlements.get(p.settlement[row]!)
  if (((p.flags[row]! | p.flags[other]!) & FLAG.leader) === 0 && Math.max(p.fame[row]!, p.fame[other]!) < 3) return
  const a = p.fullName(row), b = p.fullName(other)
  ctx.emit({
    type: 'marriage', importance: 1, title: `${a} and ${b} parted`, description: `${a} and ${b} ended their marriage${s ? ` in ${s.name}` : ''}.`,
    cause, cell: s?.cell ?? -1, people: [p.id[row]!, p.id[other]!], settlements: s ? [s.id] : [], civs: [s?.civId ?? 0],
  })
}

/** Moves a person and the children who depend on them alone. `because` = event behind the move, such as a wedding. */
function moveHousehold(ctx: SimContext, row: number, to: number, because = 0): void {
  const p = ctx.w.people
  const id = p.id[row]!, from = p.settlement[row]!
  for (const r of ctx.residents(from)) {
    if ((p.mother[r] !== id && p.father[r] !== id) || ctx.tick - p.bornTick[r]! >= TUNE.childAge * SEASONS_OF_YEAR) continue
    const other = p.row(p.mother[r] === id ? p.father[r]! : p.mother[r]!)
    if (other < 0 || p.dead[other] || p.settlement[other] !== from) ctx.move(r, to)
  }
  ctx.move(row, to)
  p.remember(row, 'migration', 15, ctx.tick, because)
}

// ───────── courtship
/** Unmarried adults who may marry this season, by settlement id. */
export interface Singles { women: number[][]; men: number[][] }

/** Yearly chance of seriously looking for a partner. */
function seeking(years: number, sex: number): number {
  const start = sex === 0 ? TUNE.brideAge : TUNE.groomAge
  if (years < start) return 0
  if (years < start + 3) return 0.3 + 0.12 * (years - start)
  if (years < (sex === 0 ? 35 : 45)) return 0.8
  return years < 60 ? 0.35 : 0.06
}

/** Strength, stature, health of blood and wit as others see them, about -0.5..0.5. */
const vigourOf = (p: PeopleStore, t: number): number => (p.traits[t + STRENGTH]! + p.traits[t + HEIGHT]! + p.traits[t + IMMUNITY]! + p.traits[t + COGNITION]! - 512) / 512
/**
 * How often a couple sleeps together, 1 = as usual. Partners who are more vigorous than most people of their time are wanted more, so they have more
 * children: with the choice of partners this is sexual selection. The average couple is unaffected, whatever the traits have become.
 */
export function desire(w: World, her: number, him: number): number {
  const p = w.people, usual = w.genetics.traitMeans
  let above = vigourOf(p, her * N_TRAITS) + vigourOf(p, him * N_TRAITS)
  for (const t of [STRENGTH, HEIGHT, IMMUNITY, COGNITION]) above -= ((usual[t] || 128) - 128) / 256
  return clamp(1 + TUNE.desire * above, 0.4, 1.6)
}
/** How much `who` is drawn to `other`, about -1..2.5. Traits, standing and temperament all count. */
function attraction(w: World, tick: number, who: number, other: number): number {
  const p = w.people
  const t = other * N_TRAITS
  const woman = p.sex[who] === 0
  // Men stand out by height and strength; what counts is standing out among men.
  const vigour = vigourOf(p, t) + (woman ? -0.09 : 0.09)
  const gap = p.ageYears(other, tick) - p.ageYears(who, tick) - (woman ? 4 : -4)
  const kindness = (temper(p, other, 'empathy') + temper(p, other, 'cooperation')) - 1
  const likeness = 0.5 - Math.abs(temper(p, who, 'sociability') - temper(p, other, 'sociability')) - Math.abs(temper(p, who, 'curiosity') - temper(p, other, 'curiosity'))
  return p.affinity(who, p.id[other]!) / 100
    + vigour * TUNE.vigour + kindness * 0.35 + likeness * 0.35
    + (p.health[other]! - 0.7) * 0.8
    + p.status[other]! * (woman ? 0.9 : 0.35)
    - Math.min(2, (gap / 9) * (gap / 9))
}
/** What a couple has in common, about -0.8..1. */
function common(w: World, a: number, b: number): number {
  const p = w.people
  const ca = p.culture[a]!, cb = p.culture[b]!
  return (ca === cb ? 0.35 : 0.35 - 0.9 * cultureDistance(w, ca, cb))
    + (p.language[a] === p.language[b] ? 0.25 : -0.15)
    + 0.3 * religiousAffinity(w, p.religion[a]!, p.religion[b]!)
}

function inMourning(p: PeopleStore, row: number, tick: number): boolean {
  for (let i = row * N_MEMORIES; i < (row + 1) * N_MEMORIES; i++) if (p.memKind[i] === WIDOWED && tick - p.memTick[i]! < TUNE.mourning) return true
  return false
}

/** The suitor she accepts, or -1. Married men are passed over unless `shared`. */
function choose(ctx: SimContext, rng: Rng, her: number, men: number[], reluctance: number, shared = false): number {
  const { w, tick } = ctx
  const p = w.people
  const years = p.ageYears(her, tick)
  let best = -1
  let bar = TUNE.standards - TUNE.standardsFall * (years - 18) + reluctance
  const start = men.length > TUNE.suitors ? rng.int(0, men.length - 1) : 0
  for (let k = 0; k < Math.min(men.length, TUNE.suitors); k++) {
    const him = men[(start + k) % men.length]!
    if (p.dead[him] || (p.spouse[him] !== 0 && !shared)) continue
    let score = 0.65 * attraction(w, tick, her, him) + 0.35 * attraction(w, tick, him, her) + common(w, her, him) + rng.normal(0, TUNE.chemistry)
    if (score <= bar) continue
    // Close kin never marry; more distant relatives are less attractive the closer they are.
    const tie = kinship(w, her, him)
    score -= TUNE.kinAversion * tie
    if (tie < TUNE.forbiddenKinship && score > bar) { bar = score; best = him }
  }
  return best
}

/** Which of the couple leaves home: by descent rule, unless that one leads or the other place is hungry. */
function mover(ctx: SimContext, her: number, him: number): number {
  const p = ctx.w.people
  const bound = (r: number): boolean => (p.flags[r]! & (FLAG.leader | FLAG.clergy | FLAG.commander)) !== 0
  if (bound(her) !== bound(him)) return bound(her) ? him : her
  const food = (r: number): number => ctx.w.settlements.get(p.settlement[r]!)?.foodSecurity ?? 1
  if (Math.min(food(her), food(him)) < 0.7) return food(her) < food(him) ? her : him
  return descentRule(ctx.w, p.culture[her]!) === 'matrilineal' ? him : her
}

/** Settlements close enough to find partners in and not at war with this one. */
function neighbours(ctx: SimContext, s: Settlement, settlements: Settlement[], range = 1): Settlement[] {
  const { grid, radiusKm } = ctx.w.planet
  const pos = grid.pos
  const reach = cos(Math.min(3, (range * TUNE.marriageRangeKm * clamp(s.mods[TRAVEL]!, 1, 3)) / radiusKm))
  const at = s.cell * 3
  const near = settlements.filter((o) => o !== s && o.besiegedBy === 0 && pos[at]! * pos[o.cell * 3]! + pos[at + 1]! * pos[o.cell * 3 + 1]! + pos[at + 2]! * pos[o.cell * 3 + 2]! >= reach)
  return near.filter((o) => o.civId === s.civId || !ctx.w.relations.find((r) => r.atWar > 0 && ((r.a === s.civId && r.b === o.civId) || (r.b === s.civId && r.a === o.civId))))
}

/** Once a year in every settlement: women who are looking weigh the unmarried men at home, then those of neighbouring places. */
export function courtship(ctx: SimContext, rng: Rng, singles: Singles, delay: (settlementId: number) => number): void {
  const p = ctx.w.people
  const settlements = ctx.settlements()
  for (const s of settlements) {
    if (s.id % SEASONS_OF_YEAR !== ctx.season) continue
    const women = singles.women[s.id]
    if (!women) continue
    const later = delay(s.id) * TUNE.modernDelay
    const willing = (r: number): boolean =>
      !p.dead[r] && p.spouse[r] === 0 && p.army[r] === 0 && rng.chance(seeking(p.ageYears(r, ctx.tick) - later, p.sex[r]!)) && !inMourning(p, r, ctx.tick)
    const looking = rng.shuffle(women.filter(willing))
    if (looking.length === 0) continue
    const atHome = (singles.men[s.id] ?? []).filter(willing)
    let unmatched = looking.filter((her) => {
      const him = choose(ctx, rng, her, atHome, 0)
      if (him >= 0) marry(ctx, her, him)
      return him < 0
    })
    if (s.besiegedBy !== 0) continue
    // Those left over look among the neighbours, then farther away in places their people know.
    for (const range of [1, TUNE.farther]) {
      if (unmatched.length === 0) break
      const places = neighbours(ctx, s, settlements, range)
      const abroad = (range === 1 ? places : places.filter((o) => knows(ctx.w, mapOf(ctx.w, s), o.cell))).flatMap((o) => (singles.men[o.id] ?? []).filter(willing))
      unmatched = unmatched.filter((her) => {
        const him = choose(ctx, rng, her, abroad, 0.1)
        if (him < 0) return true
        const wedding = marry(ctx, her, him, `${p.given[her]} had found no suitable partner in ${s.name}, and ${p.given[him]} was free to marry in ${ctx.w.settlements.must(p.settlement[him]!).name}.`)
        const leaving = mover(ctx, her, him)
        moveHousehold(ctx, leaving, p.settlement[leaving === her ? him : her]!, wedding)
        return false
      })
    }
    shareHusbands(ctx, rng, s, unmatched)
  }
}

/** Women for whom no single man was left take up with a married man of their own place. A close bond is recorded, not a marriage. */
function shareHusbands(ctx: SimContext, rng: Rng, s: Settlement, women: number[]): void {
  const p = ctx.w.people
  const custom = TUNE.shareHusband * (1 - 0.9 * clamp01(s.mods[LITERACY]!))
  const left = women.filter((r) => { const years = p.ageYears(r, ctx.tick); return years >= TUNE.shareAge && years < 40 && loverOf(ctx, r) < 0 && rng.chance(custom) })
  if (left.length === 0) return
  const men = ctx.residents(s.id).filter((r) => { const years = p.ageYears(r, ctx.tick); return p.sex[r] === 1 && p.spouse[r] !== 0 && p.army[r] === 0 && years >= TUNE.groomAge && years < 55 })
  for (const her of left) {
    // With nobody else to hope for she is less particular.
    const him = choose(ctx, rng, her, men, -0.3, true)
    if (him < 0) continue
    // Strong enough to count for `loverOf`; behaviour lets it grow or fade like any other tie.
    p.relate(her, p.id[him]!, 'lover', 80)
    p.relate(him, p.id[her]!, 'lover', 80)
  }
}

/** Yearly look at one marriage from the wife's side: it may end, or a couple living apart may reunite. */
export function reviewMarriage(ctx: SimContext, rng: Rng, wife: number): void {
  const p = ctx.w.people
  const husband = p.row(p.spouse[wife]!)
  if (husband < 0 || p.dead[husband] || p.army[husband] !== 0) return
  if (p.settlement[wife] !== p.settlement[husband]) {
    if (rng.chance(TUNE.reunion)) {
      const stays = mover(ctx, wife, husband) === wife ? husband : wife
      const goes = stays === wife ? husband : wife
      const home = ctx.w.settlements.get(p.settlement[stays]!), away = ctx.w.settlements.get(p.settlement[goes]!)
      if (home && away && p.army[goes] === 0 && (p.flags[goes]! & (FLAG.captive | FLAG.leader)) === 0 && neighbours(ctx, away, [home]).length > 0) { moveHousehold(ctx, goes, home.id); return }
    }
    const dynastic = (p.flags[wife]! & p.flags[husband]! & FLAG.leader) !== 0
    if (!dynastic && rng.chance(TUNE.partingApart)) separate(ctx, wife, 'They had been living in different places.')
    return
  }
  const liking = (p.affinity(wife, p.id[husband]!) + p.affinity(husband, p.id[wife]!)) / 200
  const strain = (p.stress[wife]! + p.stress[husband]!) / 2
  const chance = TUNE.parting * lerp(2.2, 0.3, clamp01(0.5 + liking)) * (0.5 + 1.5 * strain) * (p.children[wife]! > 0 ? 0.6 : 1.4)
  if (rng.chance(chance)) separate(ctx, wife, strain > 0.6 ? 'Both had been under heavy strain.' : liking < 0 ? 'They had come to dislike each other.' : 'They no longer wished to live together.')
}

// ───────── orphans
/** Finds someone to raise a child whose parents are gone: known kin, a grown sibling, or a kind neighbour. */
export function findGuardian(ctx: SimContext, child: number): void {
  const p = ctx.w.people
  if (guardianOf(ctx, child) >= 0) return
  const kin = guardianOf(ctx, child, false)
  if (kin >= 0) {
    const from = ctx.w.settlements.get(p.settlement[child]!), to = ctx.w.settlements.get(p.settlement[kin]!)
    if (from && to && to.endedTick < 0 && neighbours(ctx, from, [to]).length > 0) { ctx.move(child, to.id); return }
  }
  let best = -1, bestScore = -Infinity
  for (const r of ctx.residents(p.settlement[child]!)) {
    const years = p.ageYears(r, ctx.tick)
    if (r === child || years < TUNE.adultAge || years > 65) continue
    const score = (siblings(p, r, child) ? 3 : 0) + temper(p, r, 'empathy') + (p.spouse[r] !== 0 ? 0.3 : 0) - 0.1 * Math.min(5, p.children[r]!) + 0.3 * p.health[r]!
    if (score > bestScore) { best = r; bestScore = score }
  }
  if (best < 0) return
  p.relate(child, p.id[best]!, 'kin', 50)
  p.relate(best, p.id[child]!, 'kin', 40)
}

// ───────── feuds
/** Yearly chance that hatred between two people of one place ends in a killing, which the victim's family will not forget. */
export function feud(ctx: SimContext, rng: Rng, row: number): void {
  const { w } = ctx
  const p = w.people
  for (let i = row * N_RELATIONS; i < (row + 1) * N_RELATIONS; i++) {
    if (p.relKind[i] !== ENEMY || p.relAffinity[i]! > -45) continue
    const victim = p.row(p.relId[i]!)
    if (victim < 0 || p.dead[victim] || p.settlement[victim] !== p.settlement[row] || p.ageYears(victim, ctx.tick) < TUNE.childAge) continue
    const s = w.settlements.get(p.settlement[row]!)
    const law = !s?.civId ? 1 : w.civs.get(s.civId)?.laws.some((l) => l.law === 'written_law') ? 0.35 : 0.7
    const aggression = 2 * temper(p, row, 'aggression')
    const chance = TUNE.murder * aggression * aggression * aggression * (-p.relAffinity[i]! / 70) * (0.5 + p.stress[row]!) * (1.5 - temper(p, row, 'caution')) * law * w.config.rates.conflict
    if (!rng.chance(chance)) continue
    const killer = p.id[row]!, dead = p.id[victim]!
    const hardship = s ? ctx.signals.hardship.get(s.id) : undefined
    ctx.kill(victim, 'murder', { killerId: killer, detail: `killed by ${p.fullName(row)}, a sworn enemy`, causes: hardship ? [hardship] : [] })
    p.status[row] = p.status[row]! * 0.6
    p.stress[row] = clamp01(p.stress[row]! + 0.2)
    for (const r of ctx.residents(p.settlement[row]!)) {
      const kin = p.id[r] === p.spouse[victim] || p.mother[r] === dead || p.father[r] === dead || p.id[r] === p.mother[victim] || p.id[r] === p.father[victim] || siblings(p, r, victim)
      if (kin && r !== row) p.relate(r, killer, 'enemy', -60)
    }
    return
  }
}
