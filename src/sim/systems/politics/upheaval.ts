import { FLAG, GOVERNMENTS, N_PERSONALITY, N_SKILLS, OCCUPATIONS, PERSONALITY, SKILLS } from '../../constants.ts'
import type { GovernmentKind } from '../../constants.ts'
import { clamp, clamp01, rateToChance } from '../../core/dmath.ts'
import type { Rng } from '../../core/rng.ts'
import type { Civ, Faction, Settlement, SimContext, World } from '../../types.ts'
import { endCiv, transferSettlement } from '../civilization.ts'
import { banish } from './exile.ts'
import { aimOf, claimEvent, closeClaim, governmentOf, isClaim, isMet, rallyClaimant } from './factions.ts'
import { FORMS, an, bestForm, newGovernment } from './forms.ts'
import { characterOf, chooseLeader, claimants, endReign, installLeader, scheduleContest } from './leaders.ts'
import type { Claim } from './leaders.ts'
import { passLaw } from './laws.ts'
import { count, deathOf, grievances, hasLaw, heatOf, pct, reasonFor, strengthOf, topRows } from './polity.ts'
import type { Grievance, Polity } from './polity.ts'
import { rulerOf } from './regent.ts'
import { provincialRising, rebellion } from './risings.ts'

const PE = (t: (typeof PERSONALITY)[number]): number => PERSONALITY.indexOf(t)
const AGGRESSION = PE('aggression'), AMBITION = PE('ambition'), RISK = PE('risk_tolerance')
const FIGHTING = SKILLS.indexOf('fighting'), LEADERSHIP = SKILLS.indexOf('leadership'), SOLDIER = OCCUPATIONS.indexOf('soldier')
const temper = (w: World, r: number, t: number): number => w.people.personality[r * N_PERSONALITY + t]! / 255
const skill = (w: World, r: number, s: number): number => w.people.skills[r * N_SKILLS + s]! / 255
const people = (n: number): string => `${n} ${n === 1 ? 'person' : 'people'}`
/** Larger societies make larger history. */
const weight = (p: Polity, small: 2 | 3): 1 | 2 | 3 | 4 => (p.population >= 800 ? (small + 1) as 3 | 4 : p.population >= 200 ? small : (small - 1) as 1 | 2)

/**
 * Changes the form of government and records it. The ruler stays for now; forms that choose
 * their leaders in another way hold a first contest half a year later. Returns the event id.
 */
export function changeGovernment(ctx: SimContext, civ: Civ, kind: GovernmentKind, cause: string, causes: number[] = [], o: { contest?: boolean; legitimacy?: number } = {}): number {
  const old = civ.government
  if (old.kind === kind) return 0
  const from = FORMS[old.kind], to = FORMS[kind]
  const next = newGovernment(kind, ctx.tick, o.legitimacy ?? clamp(old.legitimacy + 0.05, 0.25, 0.8), hasLaw(civ, 'taxation'))
  next.corruption = old.corruption * 0.7
  next.stability = kind === 'anarchy' ? Math.min(old.stability, 0.15) : clamp01(old.stability * 0.85)
  next.taxRate = Math.min(old.taxRate, next.taxRate)
  civ.government = next
  const capital = ctx.w.settlements.get(civ.capitalId)
  const id = ctx.emit({
    type: 'government_change', importance: civ.population >= 800 ? 4 : civ.population >= 250 ? 3 : 2,
    title: kind === 'anarchy' ? `Government collapsed in ${civ.name}` : `${civ.name} became ${an(to.label)}`,
    description: kind === 'anarchy' ? `The ${from.label} of ${civ.name} stopped working after ${Math.round((ctx.tick - old.sinceTick) / 4)} years. Its ${civ.population} people are left without courts, taxes or a common defence.`
      : `After ${Math.round((ctx.tick - old.sinceTick) / 4)} years as ${an(from.label)}, ${civ.name} and its ${civ.population} people are now ruled as ${an(to.label)}. ${RULE_TEXT[next.succession]}`,
    cause, causes, cell: capital?.cell ?? -1, people: [civ.leaderId], settlements: [civ.capitalId], civs: [civ.id], data: { from: old.kind, to: kind },
  })
  if (kind === 'anarchy') { endReign(ctx, civ, 'lost power when the government collapsed'); return id }
  const claim = next.succession === old.succession || next.succession === 'heir' || next.succession === 'strength'
  if (o.contest !== false && civ.leaderId && !claim) scheduleContest(ctx, civ, 2)
  else if (next.term > 0) scheduleContest(ctx, civ)
  return id
}
const RULE_TEXT: Record<Civ['government']['succession'], string> = {
  elder: 'Elders choose the leader.', heir: 'Rule passes within the ruling family.', election: 'Leaders are chosen by vote.', council: 'A council of leading families chooses the leader.',
  strength: 'Whoever commands the most force rules.', clergy: 'The clergy names the ruler.', merit: 'Leaders are appointed for learning and ability.',
}

// ───────── succession
/** Fills an empty seat by the rules, and lets a passed-over rival contest the result. */
export function succeed(ctx: SimContext, civ: Civ, end: string, cause: string, causes: number[]): void {
  const { w } = ctx
  const pick = chooseLeader(ctx, civ)
  if (!pick) { endReign(ctx, civ, end); return }
  const g = civ.government
  const winnerId = w.people.id[pick.row]!
  const event = installLeader(ctx, civ, winnerId, pick.how, causes, { cause, end })
  const contested = event > 0 && dispute(ctx, civ, pick.claims, event)
  if (g.succession === 'election' && !contested) g.legitimacy = clamp01(g.legitimacy + 0.02)
}

/** How far behind the first a second claim may lie and still be pressed: in standing, and in the share of votes. */
const NEAR_CLAIM = 0.35, NEAR_VOTE = 0.05
/** A close, ambitious runner-up refuses to accept the choice when the government is weak. */
function dispute(ctx: SimContext, civ: Civ, claims: Claim[], event: number): boolean {
  const { w } = ctx
  const p = w.people
  const g = civ.government
  const [first, second] = claims, vote = g.succession === 'election'
  if (!first || !second || civ.population < 80 || p.ageYears(second.row, ctx.tick) < 16 || civ.factions.some(isClaim)) return false
  const drive = 0.5 * temper(w, second.row, AMBITION) + 0.3 * temper(w, second.row, AGGRESSION) + 0.2 * temper(w, second.row, RISK)
  const closeness = clamp01(1 - (first.score - second.score) / (vote ? NEAR_VOTE : NEAR_CLAIM))
  const minor = p.ageYears(first.row, ctx.tick) < 16 ? 0.15 : 0
  // Whoever stood for a vote has mostly agreed to live with the count.
  const chance = clamp((vote ? 0.2 : 0.4) * closeness * (drive - 0.35) * (1.25 - g.legitimacy) + minor * drive, 0, 0.7) * w.config.rates.conflict
  const rng = ctx.rng(`politics:dispute:${civ.id}`)
  if (!rng.chance(chance)) return false
  const trust = g.legitimacy
  g.legitimacy = clamp01(trust - 0.12)
  g.stability = clamp01(g.stability - 0.12)
  const party = rallyClaimant(ctx, civ, second.row), name = p.fullName(second.row), winner = p.fullName(first.row)
  p.relate(second.row, p.id[first.row]!, 'rival', -40)
  p.relate(first.row, party.leaderId, 'rival', -40)
  // Where offices change hands every few years one event may stand for several terms: then it is not the one that led here.
  const choice = w.history.recent.findLast((e) => e.id === event)?.tick === ctx.tick ? event : 0
  if (choice) ctx.consequence(choice, `${name} rejected the ${vote ? 'result' : 'succession'} and gathered followers`)
  const home = w.settlements.get(p.settlement[second.row]!)
  ctx.emit({
    type: 'faction', importance: civ.population > 400 ? 2 : 1, title: `${name} contested the rule of ${winner}`,
    description: `${name}${home ? ` of ${home.name}` : ''} claims to be the rightful ${FORMS[g.kind].title[p.sex[second.row] ? 1 : 0]} of ${civ.name} and refuses to obey ${winner}.`,
    cause: vote ? `Only ${((first.score - second.score) * 100).toFixed(1)}% of the votes lay between them, and the government had ${pct(trust)} legitimacy`
      : minor ? `${winner} was still a child when power passed to ${p.sex[first.row] ? 'him' : 'her'}` : `The two claims were nearly equal and the government had only ${pct(trust)} legitimacy`,
    causes: choice ? [choice] : [], cell: home?.cell ?? -1, people: [party.leaderId, p.id[first.row]!], settlements: home ? [home.id] : [], civs: [civ.id], data: { claimantId: party.leaderId },
  })
  return true
}

// ───────── violence
/** Real residents die in street fighting, chosen from the adults of one place. Returns how many. */
function toll(ctx: SimContext, s: Settlement, share: number, rng: Rng, detail: string, causes: number[]): number {
  const p = ctx.w.people
  const adults = ctx.residents(s.id).filter((r) => ctx.tick - p.bornTick[r]! >= 64 && !(p.flags[r]! & FLAG.leader))
  const n = Math.min(40, rng.poisson(adults.length * share * ctx.w.config.rates.conflict))
  for (const r of rng.shuffle(adults).slice(0, n)) ctx.kill(r, 'battle', { causes, detail })
  return Math.min(n, adults.length)
}
/** The loser is put to death or driven out. Nobody is put to death for having inherited a seat as a child. */
function punish(ctx: SimContext, id: number, harsh: boolean, detail: string, causes: number[]): string {
  const p = ctx.w.people
  const r = p.row(id)
  if (r < 0 || p.dead[r]) return 'was already gone'
  if (harsh && p.ageYears(r, ctx.tick) >= 16) { ctx.kill(r, 'execution', { causes, detail }); return 'was executed' }
  return banish(ctx, id, causes[0] ?? 0)
}

/** 0.1 just after a rising, a coup or a civil war .. 1 ten years on: the losers need time to gather again. */
function readiness(ctx: SimContext, civ: Civ): number {
  const last = ctx.w.history.recent.findLast((e) => ctx.tick - e.tick > 40 || ((e.type === 'coup' || e.type === 'revolution' || e.type === 'rebellion') && e.civs.includes(civ.id)))
  return last ? clamp((ctx.tick - last.tick) / 40, 0.1, 1) : 1
}
/** 0 when a government is trusted .. 1 when hardly anybody would stand by it. */
function weakness(civ: Civ): number {
  const x = clamp01((0.95 - civ.government.legitimacy) / 0.65)
  return x * x
}
/** One grievance alone is borne. Several at once turn into deeds. */
const steep = (heat: number): number => (0.05 + heat) * Math.sqrt(0.05 + heat)
/** Yearly rates of violence against a government that nobody trusts and everybody blames, before persons and arms are weighed. */
const COUP = 0.1, REVOLT = 0.2, STRIKE = 0.1
const hostile = (p: Polity): Faction[] => p.civ.factions.filter((f) => f.leaderId !== p.civ.leaderId).sort((a, b) => b.support * b.radical - a.support * a.radical || a.id - b.id)

function assassination(ctx: SimContext, p: Polity, rng: Rng): boolean {
  const { w } = ctx
  const { civ } = p
  const g = civ.government
  const store = w.people
  const target = store.row(civ.leaderId)
  if (target < 0 || store.dead[target]) return false
  const foe = hostile(p)[0]
  const heat = foe ? foe.support * foe.radical + (isClaim(foe) ? 0.35 : 0) : 0
  const rate = 0.0011 * (0.4 + FORMS[g.kind].authority) * (0.6 + 4 * heat + 2.5 * Math.max(0, 0.55 - g.legitimacy) + p.unrest) * w.config.rates.conflict
  if (!rng.chance(rateToChance(rate, 1))) return false
  const killer = topRows(p.adults, 1, (r) => (r === target || store.mother[r] === civ.leaderId || store.father[r] === civ.leaderId ? 0
    : 0.35 * store.stress[r]! + 0.3 * temper(w, r, AGGRESSION) + 0.25 * temper(w, r, RISK) - store.affinity(r, civ.leaderId) / 150 + (foe && store.affinity(r, foe.leaderId) > 0 ? 0.3 : 0) + 0.2 * rng.next()))[0]
  if (!killer) return false
  const killerId = store.id[killer.row]!, name = store.fullName(killer.row), victim = store.fullName(target)
  const why = reasonFor(grievances(ctx, p), `${name} held a personal grudge against ${victim}`)
  const cause = foe && heat > 0.12 ? `${foe.name}, which wants to ${foe.aim}, had turned ${name} against the ruler` : why.cause
  const success = rng.chance(clamp(0.6 - 1.2 * p.soldierShare, 0.25, 0.6))
  const event = ctx.emit({
    type: 'assassination', importance: success ? weight(p, 2) : 1, title: success ? `${name} killed ${victim} of ${civ.name}` : `${name} tried to kill ${victim}`,
    description: success ? `${name} murdered ${victim}, ${FORMS[g.kind].title[store.sex[target] ? 1 : 0]} of ${civ.name}, in ${w.settlements.get(store.settlement[target]!)?.name ?? p.capital.name}.` : `${name} attacked ${victim} in ${p.capital.name} and failed. ${victim} survived.`,
    cause, causes: why.causes, cell: p.capital.cell, people: [killerId, civ.leaderId], settlements: [p.capital.id], civs: [civ.id], data: { success: success ? 1 : 0 },
  })
  if (success) {
    ctx.kill(target, 'murder', { killerId, causes: [event], detail: `murdered by ${name}` })
    g.stability = clamp01(g.stability - 0.15)
    ctx.consequence(event, 'The seat of power was left empty')
  } else store.stress[target] = Math.min(1, store.stress[target]! + 0.3)
  if (rng.chance(0.75)) ctx.consequence(event, `${name} ${punish(ctx, killerId, true, `executed for the attack on ${victim}`, [event])}`)
  return true
}

/** Armed people who could take power by force, the likeliest one first. The regent of a child stands closer than anybody. */
function strongman(ctx: SimContext, p: Polity, guard: Faction | undefined): number {
  const { w } = ctx, { civ } = p, store = w.people, regent = civ.leaders.at(-1)?.regentId ?? 0
  const best = topRows(p.adults, 1, (r) => {
    if (store.id[r] === civ.leaderId || store.flags[r]! & (FLAG.captive | FLAG.exile)) return 0
    const armed = store.flags[r]! & FLAG.commander ? 0.45 : store.id[r] === regent ? 0.4 : store.army[r] || store.occupation[r] === SOLDIER ? 0.25 : store.id[r] === guard?.leaderId ? 0.35 : 0
    return armed === 0 ? 0 : armed + 0.4 * temper(w, r, AMBITION) + 0.25 * skill(w, r, LEADERSHIP) + 0.2 * skill(w, r, FIGHTING)
  })[0]
  return best ? best.row : -1
}
/** Somebody with armed followers takes a weak government by force. */
function coup(ctx: SimContext, p: Polity, paid: number, gs: Grievance[], rng: Rng): boolean {
  const { w } = ctx
  const { civ } = p
  if (p.population < 120) return false
  const guard = civ.factions.find((f) => aimOf(f).kinds[0] === 'autocracy'), head = strongman(ctx, p, guard)
  if (head < 0) return false
  const drive = 2 * (temper(w, head, AMBITION) - 0.35), arms = clamp01(p.soldierShare * 8)
  const rate = COUP * drive * weakness(civ) * steep(heatOf(gs)) * (0.3 + arms) * (1 + 2 * (guard?.support ?? 0)) * readiness(ctx, civ) * w.config.rates.conflict
  if (drive <= 0 || !rng.chance(rateToChance(rate, 1))) return false
  const regent = civ.leaders.at(-1)?.regentId === w.people.id[head]
  const why = reasonFor(gs, regent ? `${w.people.fullName(head)} ruled for a child and did not want to give power back` : `${w.people.fullName(head)} had armed followers, saw a weak government and wanted power`)
  seize(ctx, p, paid, rng, head, why, clamp(0.45 + (0.5 - civ.government.legitimacy) + 0.25 * (1 - paid) + (guard?.support ?? 0) - 0.4 * civ.government.stability, 0.15, 0.85))
  return true
}
/** The deed itself: somebody marches on the seat of government and wins or loses it within days. */
function seize(ctx: SimContext, p: Polity, paid: number, rng: Rng, row: number, why: { cause: string; causes: number[] }, odds: number, keep?: GovernmentKind): boolean {
  const { w } = ctx, { civ } = p, g = civ.government, store = w.people
  const id = store.id[row]!, name = store.fullName(row), old = civ.leaderId, oldName = civ.leaders.at(-1)?.name ?? 'the government'
  const success = rng.chance(odds)
  const event = ctx.emit({
    type: 'coup', importance: success ? weight(p, 3) : p.population >= 200 ? 2 : 1, title: success ? `${name} seized power in ${civ.name}` : `${name} failed to seize power in ${civ.name}`,
    description: success ? `${name} led armed followers into the seat of government in ${p.capital.name} and removed ${oldName}. ${p.soldiers ? `${count(p.soldiers, 'soldier')} did not stop it.` : 'Nobody stopped it.'}` : `${name} marched on ${p.capital.name}, but ${p.soldiers ? 'most soldiers' : 'the townspeople'} stayed loyal to ${oldName}.`,
    cause: why.cause, causes: why.causes, cell: p.capital.cell, people: [id, old], settlements: [p.capital.id], civs: [civ.id], data: { success: success ? 1 : 0, paid: Math.round(paid * 100) },
  })
  const dead = toll(ctx, p.capital, 0.004, rng, `killed in the coup in ${p.capital.name}`, [event])
  if (dead) ctx.consequence(event, `${people(dead)} died in the fighting`)
  if (!success) {
    ctx.consequence(event, `${name} ${punish(ctx, id, rng.chance(0.7), `executed for the coup in ${p.capital.name}`, [event])}`)
    g.stability = clamp01(g.stability - 0.08)
    return false
  }
  if (store.dead[row]) return true
  const commander = (store.flags[row]! & FLAG.commander) > 0
  // Under a crown the winner puts it on; elsewhere there is no office that would hold somebody who came by force.
  const kind: GovernmentKind = keep ?? (commander || p.soldierShare > 0.06 ? 'military_rule' : g.kind === 'monarchy' || g.kind === 'chiefdom' ? g.kind : p.population >= 200 ? 'autocracy' : 'chiefdom')
  if (!changeGovernment(ctx, civ, kind, `${name} overthrew ${oldName}`, [event], { contest: false, legitimacy: 0.38 })) {
    g.legitimacy = Math.min(g.legitimacy, 0.4)
    g.stability = clamp01(g.stability * 0.75)
  }
  installLeader(ctx, civ, id, keep ? 'made good a claim by force' : 'took power by a coup', [event], { cause: `${name} overthrew ${oldName}`, end: 'overthrown in a coup' })
  if (old) ctx.consequence(event, `${oldName} ${punish(ctx, old, rng.chance(0.15 + 0.6 * characterOf(w, id).aggression), `executed after the coup in ${p.capital.name}`, [event])}`)
  return true
}

/** Ticks a party without followers goes on refusing to obey before it gives in. */
const PATIENCE = 12
/** A rejected claimant does not wait for ever: the party strikes in the capital, raises the towns that stand by it, or gives in. */
function pressClaim(ctx: SimContext, p: Polity, paid: number, gs: Grievance[], rng: Rng): boolean {
  const { w } = ctx, { civ } = p, g = civ.government, store = w.people
  const f = civ.factions.find((x) => isClaim(x) && x.leaderId !== civ.leaderId && store.isAlive(x.leaderId))
  if (!f) return false
  const row = store.row(f.leaderId), name = store.fullName(row), ruler = civ.leaders.at(-1)?.name ?? 'the government'
  const drive = 0.5 * temper(w, row, AMBITION) + 0.3 * temper(w, row, AGGRESSION) + 0.2 * temper(w, row, RISK)
  const rate = STRIKE * drive * weakness(civ) * Math.min(3, 6 * f.support) * (0.15 + heatOf(gs) + 2 * p.unrest) * w.config.rates.conflict
  if (f.support > 0.03 && rng.chance(rateToChance(rate, 1))) {
    if (store.settlement[row] !== p.capital.id && p.members.length > 1 && provincialRising(ctx, p, f, g.kind, rng)) return true
    civ.factions = civ.factions.filter((x) => x !== f)
    const force = f.support * (0.8 + f.radical) + 0.2 * p.unrest, state = 0.35 * g.legitimacy + 2.2 * p.soldierShare * paid + 0.15 * g.stability
    const claim = gs.filter((x) => !x.text.startsWith(name)), rest = reasonFor(claim, `the government had only ${pct(g.legitimacy)} legitimacy`)
    seize(ctx, p, paid, rng, row, { cause: `${name} had never accepted the rule of ${ruler}. ${rest.cause.charAt(0).toUpperCase()}${rest.cause.slice(1)}`, causes: [claimEvent(ctx, civ, f), ...rest.causes] }, clamp(force / (force + state), 0.1, 0.8), g.kind)
    return true
  }
  // Few keep refusing a ruler whom everybody else obeys.
  if (ctx.tick - f.id >= PATIENCE && rng.chance(rateToChance(0.5 * clamp01(1.2 - 6 * f.support) * (0.5 + g.legitimacy), 1))) {
    closeClaim(ctx, civ, f, `With ${pct(f.support)} of adults behind the claim, ${name} gave it up in year ${ctx.year} and swore loyalty to ${ruler}`)
    civ.factions = civ.factions.filter((x) => x !== f)
    if (store.row(civ.leaderId) >= 0) store.relate(row, civ.leaderId, 'rival', 25)
    g.legitimacy = clamp01(g.legitimacy + 0.03)
  }
  return false
}

/** A radical movement with real followers rises; numbers and anger are weighed against loyal soldiers and trust. */
function revolution(ctx: SimContext, p: Polity, paid: number, fit: Float64Array, gs: Grievance[], rng: Rng): boolean {
  const { w } = ctx
  const { civ } = p
  const g = civ.government
  const store = w.people
  if (p.population < 100) return false
  // Nobody dies for what they already have.
  const f = hostile(p).find((x) => !isClaim(x) && aimOf(x).kinds.length > 0 && !isMet(civ, x) && x.support > 0.05 && store.isAlive(x.leaderId))
  if (!f) return false
  const rate = REVOLT * Math.min(0.4, f.support) * f.radical * 4 * weakness(civ) * steep(heatOf(gs) + p.unrest) * readiness(ctx, civ) * w.config.rates.conflict
  if (!rng.chance(rateToChance(rate, 1))) return false
  const leaderRow = store.row(f.leaderId), name = store.fullName(leaderRow)
  const homeId = store.settlement[leaderRow]!
  if (homeId !== p.capital.id && p.members.length > 1) return provincialRising(ctx, p, f, governmentOf(ctx, p, f, fit), rng)

  const old = civ.leaderId, oldName = civ.leaders.at(-1)?.name ?? 'the government'
  const why = reasonFor(gs, `${f.name} wanted to ${f.aim}`)
  const rebels = Math.round(f.support * p.adults.length)
  const force = f.support * (0.6 + f.radical) + 0.3 * p.unrest, state = 0.45 * g.legitimacy + 2.2 * p.soldierShare * paid + 0.2 * g.stability
  const success = rng.chance(clamp(force / (force + state), 0.1, 0.9))
  const kind = governmentOf(ctx, p, f, fit)
  const event = ctx.emit({
    type: success ? 'revolution' : 'rebellion', importance: success ? weight(p, 3) : weight(p, 2), title: success ? `Revolution in ${civ.name}` : `${civ.name} put down a rising in ${p.capital.name}`,
    description: success ? `${f.name}, led by ${name} and backed by about ${rebels} adults, overthrew the government of ${oldName}. They want to ${f.aim}.`
      : `${f.name}, led by ${name} and backed by about ${rebels} adults, rose in ${p.capital.name} to ${f.aim}. The government of ${oldName} held on${p.soldiers ? ` with ${count(p.soldiers, 'soldier')}` : ''}.`,
    cause: why.cause, causes: why.causes, cell: p.capital.cell, people: [f.leaderId, old], settlements: [p.capital.id], civs: [civ.id], data: { faction: f.name, supporters: rebels, success: success ? 1 : 0 },
  })
  for (const r of p.adults) if (store.affinity(r, f.leaderId) > 0) store.remember(r, 'rebellion', success ? 50 : -50, ctx.tick, event)
  store.remember(leaderRow, 'rebellion', success ? 80 : -80, ctx.tick, event)
  const dead = toll(ctx, p.capital, 0.004 + 0.012 * p.culture('martial'), rng, `killed in the fighting in ${p.capital.name}`, [event])
  if (dead) ctx.consequence(event, `${people(dead)} died in the fighting`)
  if (store.dead[leaderRow]) return true
  if (!success) {
    ctx.consequence(event, `${name} ${punish(ctx, f.leaderId, rng.chance(0.3 + 0.5 * characterOf(w, rulerOf(w, civ)).aggression), `executed after the rising in ${p.capital.name}`, [event])}`)
    f.radical *= 0.55
    g.legitimacy = clamp01(g.legitimacy - 0.03)
    return true
  }
  const trust = clamp(0.42 + f.support * 0.4, 0.4, 0.75)
  // A movement may want other rulers and other laws under the same form of government.
  if (!changeGovernment(ctx, civ, kind, `${f.name} overthrew ${oldName} to ${f.aim}`, [event], { contest: false, legitimacy: trust })) g.legitimacy = trust
  if (f.ideologyId) civ.ideologyId = f.ideologyId
  installLeader(ctx, civ, f.leaderId, `led ${f.name} to victory in a revolution`, [event], { cause: `${f.name} overthrew ${oldName}`, end: 'overthrown in a revolution' })
  civ.government.stability = clamp01(g.stability * 0.7)
  const harsh = clamp(0.2 + 0.5 * f.radical + 0.3 * (characterOf(w, f.leaderId).aggression - characterOf(w, f.leaderId).empathy), 0.05, 0.85)
  if (old) ctx.consequence(event, `${oldName} ${punish(ctx, old, rng.chance(harsh), `executed after the revolution in ${civ.name}`, [event])}`)
  const first = aimOf(f).laws.find((l) => !hasLaw(civ, l) && (l !== 'abolition' || hasLaw(civ, 'serfdom') || hasLaw(civ, 'slavery')) && (l !== 'land_reform' || p.has('agriculture')) && (l !== 'written_law' || p.has('law_codes')))
  if (first && ['land_reform', 'abolition', 'state_religion', 'written_law', 'religious_freedom', 'conscription'].includes(first)) passLaw(ctx, p, first, `${f.name} had promised to ${f.aim}`, [event])
  return true
}

/**
 * A ruler held back by terms, elders or a council, who wants more, is not too scrupulous and has armed people to call on, does
 * away with the limits. Courts and assemblies that work make it harder, war and crisis give the excuse.
 */
function entrench(ctx: SimContext, p: Polity, paid: number, gs: Grievance[], rng: Rng): boolean {
  const { w } = ctx, { civ } = p, g = civ.government, store = w.people, row = store.row(civ.leaderId)
  if (FORMS[g.kind].authority >= 0.6 || p.population < (g.kind === 'chiefdom' ? 200 : 150) || p.soldiers === 0 || row < 0 || store.ageYears(row, ctx.tick) < 16) return false
  const c = characterOf(w, civ.leaderId), greed = clamp01((c.ambition - 0.45) * 2.5) * clamp01((0.65 - c.honesty) * 2.5)
  const checks = 1 - 0.4 * strengthOf(civ, 'court') - 0.45 * strengthOf(civ, 'parliament')
  const excuse = 0.2 + p.crisis + 0.5 * p.war + 0.4 * heatOf(gs), arms = clamp01(p.soldierShare * 8)
  if (greed === 0 || !rng.chance(rateToChance(0.25 * greed * checks * excuse * (0.3 + arms) * readiness(ctx, civ) * w.config.rates.conflict, 1))) return false
  const kind: GovernmentKind = g.kind === 'tribal_council' ? 'chiefdom' : g.kind === 'chiefdom' ? 'monarchy' : p.war > 0.3 ? 'military_rule' : 'autocracy'
  const name = store.fullName(row), him = store.sex[row] ? 'he' : 'she', from = FORMS[g.kind].label
  const limits = g.term > 0 ? 'the vote and the end of the term' : g.kind === 'chiefdom' ? 'the say of the other families' : 'the say of the elders'
  const won = rng.chance(clamp(0.45 + 0.35 * arms * paid + 0.3 * (p.culture('hierarchy') - 0.5) + 0.4 * (g.legitimacy - 0.5) - 0.3 * strengthOf(civ, 'court') - 0.3 * strengthOf(civ, 'parliament'), 0.15, 0.9))
  const event = ctx.emit({
    type: 'coup', importance: won ? weight(p, 3) : p.population >= 200 ? 2 : 1, title: won ? `${name} made an end of the ${from} of ${civ.name}` : `${name} tried to rule ${civ.name} alone and was driven out`,
    description: won ? `${name}, who led ${civ.name} by its own rules until then, sent ${count(p.soldiers, 'soldier')} to do away with ${limits}. From now on ${him} rules alone.` : `${name} sent soldiers to do away with ${limits}, but the people of ${p.capital.name} and most of the ${count(p.soldiers, 'soldier')} turned against ${store.sex[row] ? 'him' : 'her'}.`,
    cause: `${name} wanted more power than the ${from} allowed${p.warNames[0] ? `, and the ${p.warNames[0].replace(/^the /i, '')} gave the excuse` : gs[0] ? `, and there was trouble to point to: ${gs[0].text}` : ''}`,
    causes: p.warNames[0] ? p.warEvents.slice(0, 1) : gs[0]?.causes ?? [], cell: p.capital.cell, people: [civ.leaderId], settlements: [p.capital.id], civs: [civ.id], data: { success: won ? 1 : 0 },
  })
  if (won) { changeGovernment(ctx, civ, kind, `${name} did away with ${limits}`, [event], { contest: false, legitimacy: clamp(g.legitimacy - 0.15, 0.3, 0.6) }); return true }
  g.stability = clamp01(g.stability - 0.1)
  const old = civ.leaderId
  // Nobody would choose the same person again today.
  store.flags[row]! |= FLAG.exile
  succeed(ctx, civ, 'driven out after trying to rule alone', `${name} had tried to rule alone`, [event])
  store.flags[row]! &= ~FLAG.exile
  if (civ.leaderId !== old) ctx.consequence(event, `${name} ${punish(ctx, old, rng.chance(0.25), `executed for the attempt to rule ${civ.name} alone`, [event])}`)
  return true
}

// ───────── quiet change
/** Slow adjustment of the form of rule to what society has become. Rulers resist losing power; open ones do not. */
function reform(ctx: SimContext, p: Polity, fit: Float64Array, rng: Rng): boolean {
  const { civ } = p
  const g = civ.government
  if (ctx.tick - g.sinceTick < 60) return false
  const best = bestForm(fit)
  const margin = best.fit - fit[GOVERNMENTS.indexOf(g.kind)]!
  if (margin < 0.12) return false
  const c = characterOf(ctx.w, rulerOf(ctx.w, civ))
  const surrender = Math.max(0, FORMS[g.kind].authority - FORMS[best.kind].authority)
  const will = clamp(1 - 1.3 * surrender * (1.2 - c.openness) + 0.4 * (0.5 - g.legitimacy), 0.08, 1.4)
  if (!rng.chance(rateToChance(0.16 * margin * will, 1))) return false
  changeGovernment(ctx, civ, best.kind, reformCause(p, best.kind), p.warEvents.length && best.kind === 'military_rule' ? p.warEvents : [])
  return true
}
function reformCause(p: Polity, kind: GovernmentKind): string {
  const { civ } = p
  switch (kind) {
    case 'tribal_council': return `Only ${people(p.population)} were left and families could settle matters face to face`
    case 'chiefdom': return civ.government.kind !== 'tribal_council' ? `Only ${people(p.population)} in ${count(p.settlements, 'settlement')} were left, too few to keep up a larger government`
      : `${p.population} people in ${count(p.settlements, 'settlement')} had grown too many for a council of elders`
    case 'monarchy': return `${count(p.settlements, 'settlement')} and ${p.population} people accepted one ruling family`
    case 'republic': return FORMS[civ.government.kind].authority >= 0.5 ? `Leading families in ${p.capital.name} would no longer accept rule by ${civ.government.kind === 'oligarchy' ? 'a few houses' : 'one person'}${p.literacy >= 0.05 ? `, and ${pct(p.literacy)} of adults could read the laws` : ''}`
      : `${p.population} people in ${count(p.settlements, 'settlement')} wanted offices filled by vote and for a fixed time${p.literacy >= 0.05 ? `, and ${pct(p.literacy)} of adults could read the laws` : ''}`
    case 'democracy': return `${pct(p.literacy)} of adults could read and demanded a say in government`
    case 'oligarchy': return `A few rich families held most of the wealth (inequality ${p.inequality.toFixed(2)}) and took over the government`
    case 'theocracy': return `${pct(p.faithShare)} of adults followed one faith and trusted its ${p.priests ? count(p.priests, 'priest') : 'elders'} more than the government`
    case 'autocracy': return p.crisis > 0.3 ? `A crisis in ${civ.name} let one person gather all power` : `People in ${civ.name} wanted one firm hand and nobody checked the ruler`
    case 'military_rule': return `${count(p.soldiers, 'soldier')} held real power${p.warNames[0] ? ` during the ${p.warNames[0].replace(/^the /i, '')}` : ''}`
    case 'federation': return `${p.settlements} settlements${p.diversity >= 0.05 ? `, with ${pct(p.diversity)} of adults from other peoples,` : ''} wanted to govern their own affairs`
    case 'technocracy': return `${count(p.scholars, 'scholar')} and engineers ran most public works and ${pct(p.literacy)} of adults could read`
    case 'anarchy': return `Nobody obeyed the government of ${civ.name} any more`
  }
}

/** Without trust or order a government stops working. Everybody in a small people knows everybody: they need little of either. */
function collapse(ctx: SimContext, p: Polity, gs: Grievance[], rng: Rng): boolean {
  const g = p.civ.government
  const strain = Math.max(0, 0.5 - 0.6 * g.stability - 0.4 * g.legitimacy + 0.2 * p.crisis)
  // Whoever has just restored order is given a few years.
  if (strain === 0 || p.population < 120 || ctx.tick - g.sinceTick < 20 || !rng.chance(rateToChance(1.4 * strain * strain, 1))) return false
  const why = reasonFor(gs, `The government had only ${pct(g.stability)} stability and ${pct(g.legitimacy)} legitimacy left`)
  changeGovernment(ctx, p.civ, 'anarchy', why.cause, why.causes, { legitimacy: 0.15 })
  return true
}

/** Years without a government: places drift away, or somebody restores order. */
function interregnum(ctx: SimContext, p: Polity, fit: Float64Array, rng: Rng): void {
  const { civ } = p
  const { w } = ctx
  const years = (ctx.tick - civ.government.sinceTick) / 4
  const start = w.history.recent.findLast((e) => e.type === 'government_change' && e.civs[0] === civ.id)?.id
  const causes = start ? [start] : []
  if (years >= 2 && rng.chance(rateToChance(0.22 + 0.3 * (1 - p.unrest), 1))) {
    const best = bestForm(fit, (k) => k !== 'democracy' && k !== 'technocracy')
    const rule = FORMS[best.kind].succession === 'election' ? 'council' : FORMS[best.kind].succession === 'heir' ? 'strength' : FORMS[best.kind].succession
    const claim = claimants(ctx, civ, rule, p.adults)[0]
    if (!claim) return
    const name = w.people.fullName(claim.row)
    changeGovernment(ctx, civ, best.kind, `${name} won over the settlements after ${Math.round(years)} years without a government`, causes, { contest: false, legitimacy: 0.5 })
    civ.government.stability = Math.max(civ.government.stability, 0.5)
    installLeader(ctx, civ, w.people.id[claim.row]!, `restored order after ${Math.round(years)} years without a government`, causes, { cause: `${civ.name} had been without a government for ${Math.round(years)} years` })
    return
  }
  const leaving = p.members.filter((s) => s.id !== p.capital.id)
  if (years > 12 && (leaving.length === 0 || civ.population < 60) && rng.chance(0.12)) {
    endCiv(ctx, civ, `${civ.name} had no government for ${Math.round(years)} years and nothing held it together`, causes)
  } else if (leaving.length > 0 && rng.chance(rateToChance(0.12 + 0.2 * p.unrest, 1))) {
    const s = leaving.reduce((a, b) => (b.unrest > a.unrest ? b : a))
    transferSettlement(ctx, s, 0, `${civ.name} had no government left to protect or tax ${s.name}`, causes)
  }
}

/** At most one upheaval per civ and year, the most sudden first. Provinces that break away are decided in civilization/stability. */
export function upheave(ctx: SimContext, p: Polity, fit: Float64Array, paid: number): void {
  const { civ } = p
  const rng = ctx.rng(`politics:upheaval:${civ.id}`)
  if (civ.government.kind === 'anarchy') { interregnum(ctx, p, fit, rng); return }
  if (assassination(ctx, p, rng)) {
    if (!ctx.w.people.isAlive(civ.leaderId)) replaceDead(ctx, civ)
    return
  }
  const gs = grievances(ctx, p)
  if (paid < 0.8 && p.soldiers > 0) {
    gs.push({ weight: 0.8 * (1 - paid) * clamp01(p.soldierShare * 20), text: `the treasury had paid only ${pct(paid)} of what soldiers and officials were owed`, causes: [] })
    gs.sort((a, b) => b.weight - a.weight)
  }
  void (pressClaim(ctx, p, paid, gs, rng) || coup(ctx, p, paid, gs, rng) || revolution(ctx, p, paid, fit, gs, rng) || rebellion(ctx, p, rng) || collapse(ctx, p, gs, rng) || entrench(ctx, p, paid, gs, rng) || reform(ctx, p, fit, rng))
}

/** Succession after the ruler died, linked to the death. */
export function replaceDead(ctx: SimContext, civ: Civ): void {
  const death = deathOf(ctx.w, civ.leaderId)
  const name = civ.leaders.at(-1)?.name ?? 'The leader'
  succeed(ctx, civ, death ? `died (${death.cause})` : 'died', death ? `${name} died: ${death.cause}` : `${name} died`, death ? [death.id] : [])
}
