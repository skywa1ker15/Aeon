import { FLAG, GOVERNMENTS, N_PERSONALITY, N_SKILLS, OCCUPATIONS, PERSONALITY, SKILLS } from '../../constants.ts'
import type { GovernmentKind } from '../../constants.ts'
import { clamp, clamp01, rateToChance } from '../../core/dmath.ts'
import type { Rng } from '../../core/rng.ts'
import type { Civ, Faction, Settlement, SimContext, World } from '../../types.ts'
import { createCiv, endCiv, transferSettlement } from '../civilization.ts'
import { declareWar } from '../warfare.ts'
import { aimOf, governmentOf, isClaim, rallyClaimant } from './factions.ts'
import { FORMS, an, bestForm, newGovernment } from './forms.ts'
import { characterOf, chooseLeader, claimants, endReign, installLeader, scheduleContest } from './leaders.ts'
import type { Claim } from './leaders.ts'
import { passLaw } from './laws.ts'
import { count, deathOf, grievances, hasLaw, pct, reasonFor, topRows } from './polity.ts'
import type { Polity } from './polity.ts'

const PE = (t: (typeof PERSONALITY)[number]): number => PERSONALITY.indexOf(t)
const AGGRESSION = PE('aggression'), AMBITION = PE('ambition'), RISK = PE('risk_tolerance')
const FIGHTING = SKILLS.indexOf('fighting'), LEADERSHIP = SKILLS.indexOf('leadership'), SOLDIER = OCCUPATIONS.indexOf('soldier')
const temper = (w: World, r: number, t: number): number => w.people.personality[r * N_PERSONALITY + t]! / 255
const skill = (w: World, r: number, s: number): number => w.people.skills[r * N_SKILLS + s]! / 255
const people = (n: number): string => `${n} ${n === 1 ? 'person' : 'people'}`
/** Larger societies make larger history. */
const weight = (p: Polity, small: 2 | 3): 2 | 3 | 4 => (p.population >= 800 ? (small + 1) as 3 | 4 : small)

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
  if (g.succession === 'election') g.legitimacy = clamp01(g.legitimacy + 0.03)
  else if (event) dispute(ctx, civ, pick.claims, event)
}

/** A close, ambitious runner-up refuses to accept the choice when the government is weak. */
function dispute(ctx: SimContext, civ: Civ, claims: Claim[], event: number): void {
  const { w } = ctx
  const p = w.people
  const g = civ.government
  const [first, second] = claims
  if (!first || !second || civ.population < 80 || p.ageYears(second.row, ctx.tick) < 16) return
  const drive = 0.5 * temper(w, second.row, AMBITION) + 0.3 * temper(w, second.row, AGGRESSION) + 0.2 * temper(w, second.row, RISK)
  const closeness = clamp01(1 - (first.score - second.score) / 0.35)
  const minor = p.ageYears(first.row, ctx.tick) < 16 ? 0.25 : 0
  const chance = clamp(0.9 * closeness * (drive - 0.35) * (1.25 - g.legitimacy) + minor * drive, 0, 0.7) * w.config.rates.conflict
  const rng = ctx.rng(`politics:dispute:${civ.id}`)
  if (!rng.chance(chance)) return
  g.legitimacy = clamp01(g.legitimacy - 0.12)
  g.stability = clamp01(g.stability - 0.12)
  const party = rallyClaimant(ctx, civ, second.row)
  p.relate(second.row, p.id[first.row]!, 'rival', -40)
  p.relate(first.row, party.leaderId, 'rival', -40)
  ctx.consequence(event, `${p.fullName(second.row)} rejected the succession and gathered followers`)
  const home = w.settlements.get(p.settlement[second.row]!)
  ctx.emit({
    type: 'faction', importance: civ.population > 400 ? 2 : 1, title: `${p.fullName(second.row)} contested the rule of ${p.fullName(first.row)}`,
    description: `${p.fullName(second.row)}${home ? ` of ${home.name}` : ''} claims to be the rightful ${FORMS[g.kind].title[p.sex[second.row] ? 1 : 0]} of ${civ.name} and refuses to obey ${p.fullName(first.row)}.`,
    cause: minor ? `${p.fullName(first.row)} was still a child when power passed to ${p.sex[first.row] ? 'him' : 'her'}` : `The two claims were nearly equal and the government had only ${pct(g.legitimacy + 0.12)} legitimacy`,
    causes: [event], cell: home?.cell ?? -1, people: [party.leaderId, p.id[first.row]!], settlements: home ? [home.id] : [], civs: [civ.id],
  })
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
/** The fallen ruler is put to death or driven from public life. */
function punish(ctx: SimContext, id: number, harsh: boolean, detail: string, causes: number[]): string {
  const p = ctx.w.people
  const r = p.row(id)
  if (r < 0 || p.dead[r]) return 'was already gone'
  if (harsh) { ctx.kill(r, 'execution', { causes, detail }); return 'was executed' }
  p.flags[r]! |= FLAG.exile
  p.flags[r]! &= ~(FLAG.leader | FLAG.noble)
  p.status[r] = Math.min(p.status[r]!, 0.25)
  p.remember(r, 'exile', -80, ctx.tick, causes[0] ?? 0)
  return 'was barred from power'
}

/** 0.15 just after a change of ruler .. 1 after ten years: the losers need time to gather again. */
function readiness(ctx: SimContext, civ: Civ): number {
  const reign = civ.leaders.at(-1)
  return reign ? clamp((ctx.tick - Math.min(reign.fromTick, ctx.tick)) / 40, 0.15, 1) : 1
}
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

/** The strongest armed person takes a weak government by force. */
function coup(ctx: SimContext, p: Polity, paid: number, rng: Rng): boolean {
  const { w } = ctx
  const { civ } = p
  const g = civ.government
  const store = w.people
  if (p.population < 120 || g.legitimacy > 0.5) return false
  const guard = civ.factions.find((f) => aimOf(f).kinds[0] === 'autocracy')
  const best = topRows(p.adults, 1, (r) => {
    if (store.id[r] === civ.leaderId || store.flags[r]! & (FLAG.captive | FLAG.exile)) return 0
    const armed = store.flags[r]! & FLAG.commander ? 0.45 : store.army[r] || store.occupation[r] === SOLDIER ? 0.25 : store.id[r] === guard?.leaderId ? 0.35 : 0
    return armed === 0 ? 0 : armed + 0.4 * temper(w, r, AMBITION) + 0.25 * skill(w, r, LEADERSHIP) + 0.2 * skill(w, r, FIGHTING)
  })[0]
  if (!best || temper(w, best.row, AMBITION) < 0.5) return false
  const arms = clamp01(p.soldierShare * 8)
  const rate = 0.22 * (0.5 - g.legitimacy) * (0.4 + arms) * (0.6 + (1 - paid) * arms + (guard?.support ?? 0)) * (0.5 + temper(w, best.row, AMBITION)) * readiness(ctx, civ) * w.config.rates.conflict
  if (!rng.chance(rateToChance(rate, 1))) return false
  const id = store.id[best.row]!, name = store.fullName(best.row), old = civ.leaderId, oldName = civ.leaders.at(-1)?.name ?? 'the government'
  const gs = grievances(ctx, p)
  if (paid < 0.7 && p.soldiers > 0) gs.unshift({ weight: 1, text: `the treasury had paid only ${pct(paid)} of what soldiers were owed`, causes: [] })
  const why = reasonFor(gs, `${name} saw a weak government and wanted power`)
  const success = rng.chance(clamp(0.45 + (0.5 - g.legitimacy) + 0.25 * (1 - paid) + (guard?.support ?? 0) - 0.4 * g.stability, 0.15, 0.85))
  const event = ctx.emit({
    type: 'coup', importance: success ? weight(p, 3) : 2, title: success ? `${name} seized power in ${civ.name}` : `${name} failed to seize power in ${civ.name}`,
    description: success ? `${name} led armed followers into the seat of government in ${p.capital.name} and removed ${oldName}. ${p.soldiers ? `${count(p.soldiers, 'soldier')} did not stop it.` : 'Nobody stopped it.'}` : `${name} marched on ${p.capital.name}, but ${p.soldiers ? 'most soldiers' : 'the townspeople'} stayed loyal to ${oldName}.`,
    cause: why.cause, causes: why.causes, cell: p.capital.cell, people: [id, old], settlements: [p.capital.id], civs: [civ.id], data: { success: success ? 1 : 0 },
  })
  const dead = toll(ctx, p.capital, 0.004, rng, `killed in the coup in ${p.capital.name}`, [event])
  if (dead) ctx.consequence(event, `${people(dead)} died in the fighting`)
  if (!success) {
    ctx.consequence(event, `${name} ${punish(ctx, id, rng.chance(0.7), `executed for the coup in ${p.capital.name}`, [event])}`)
    g.stability = clamp01(g.stability - 0.05)
    return true
  }
  if (store.dead[best.row]) return true
  const kind: GovernmentKind = store.flags[best.row]! & FLAG.commander || arms > 0.5 ? 'military_rule' : p.population >= 200 ? 'autocracy' : 'chiefdom'
  changeGovernment(ctx, civ, kind, `${name} overthrew ${oldName}`, [event], { contest: false, legitimacy: 0.38 })
  installLeader(ctx, civ, id, 'took power by a coup', [event], { cause: `${name} overthrew ${oldName}`, end: 'overthrown in a coup' })
  if (old) ctx.consequence(event, `${oldName} ${punish(ctx, old, rng.chance(0.15 + 0.6 * characterOf(w, id).aggression), `executed after the coup in ${p.capital.name}`, [event])}`)
  return true
}

/** A radical movement with real followers rises; numbers and anger are weighed against loyal soldiers and trust. */
function revolution(ctx: SimContext, p: Polity, paid: number, fit: Float64Array, rng: Rng): boolean {
  const { w } = ctx
  const { civ } = p
  const g = civ.government
  const store = w.people
  const f = hostile(p).find((x) => x.radical > 0.4 && x.support > 0.1 && store.isAlive(x.leaderId))
  if (!f || g.legitimacy > 0.45 || p.population < 100) return false
  const rate = 0.9 * f.support * f.radical * (0.5 - g.legitimacy) * 2 * (0.4 + p.unrest + 0.4 * p.stress) * readiness(ctx, civ) * w.config.rates.conflict
  if (!rng.chance(rateToChance(rate, 1))) return false
  const leaderRow = store.row(f.leaderId), name = store.fullName(leaderRow)
  const homeId = store.settlement[leaderRow]!
  if (isClaim(f) && homeId !== p.capital.id && p.members.length > 1) return civilWar(ctx, p, f, rng)

  const old = civ.leaderId, oldName = civ.leaders.at(-1)?.name ?? 'the government'
  const why = reasonFor(grievances(ctx, p), `${f.name} wanted to ${f.aim}`)
  const rebels = Math.round(f.support * p.adults.length)
  const force = f.support * (0.6 + f.radical) + 0.3 * p.unrest, state = 0.45 * g.legitimacy + 2.2 * p.soldierShare * paid + 0.2 * g.stability
  const success = rng.chance(clamp(force / (force + state), 0.1, 0.9))
  const kind = isClaim(f) ? g.kind : governmentOf(ctx, p, f, fit)
  const event = ctx.emit({
    type: success ? 'revolution' : 'rebellion', importance: success ? weight(p, 3) : weight(p, 2), title: success ? `Revolution in ${civ.name}` : `${civ.name} put down a rising in ${p.capital.name}`,
    description: success ? `${f.name}, led by ${name} and backed by about ${rebels} adults, overthrew the ${FORMS[g.kind].label} of ${oldName}. They want to ${f.aim}.`
      : `${f.name}, led by ${name} and backed by about ${rebels} adults, rose in ${p.capital.name} to ${f.aim}. The government of ${oldName} held on${p.soldiers ? ` with ${count(p.soldiers, 'soldier')}` : ''}.`,
    cause: why.cause, causes: why.causes, cell: p.capital.cell, people: [f.leaderId, old], settlements: [p.capital.id], civs: [civ.id], data: { faction: f.name, supporters: rebels, success: success ? 1 : 0 },
  })
  for (const r of p.adults) if (store.affinity(r, f.leaderId) > 0) store.remember(r, 'rebellion', success ? 50 : -50, ctx.tick, event)
  store.remember(leaderRow, 'rebellion', success ? 80 : -80, ctx.tick, event)
  const dead = toll(ctx, p.capital, 0.004 + 0.012 * p.culture('martial'), rng, `killed in the fighting in ${p.capital.name}`, [event])
  if (dead) ctx.consequence(event, `${people(dead)} died in the fighting`)
  if (store.dead[leaderRow]) return true
  if (!success) {
    ctx.consequence(event, `${name} ${punish(ctx, f.leaderId, rng.chance(0.3 + 0.5 * characterOf(w, old).aggression), `executed after the rising in ${p.capital.name}`, [event])}`)
    f.radical *= 0.55
    g.legitimacy = clamp01(g.legitimacy - 0.03)
    return true
  }
  changeGovernment(ctx, civ, kind, `${f.name} overthrew ${oldName} to ${f.aim}`, [event], { contest: false, legitimacy: clamp(0.42 + f.support * 0.4, 0.4, 0.75) })
  if (f.ideologyId) civ.ideologyId = f.ideologyId
  installLeader(ctx, civ, f.leaderId, `led ${f.name} to victory in a revolution`, [event], { cause: `${f.name} overthrew ${oldName}`, end: 'overthrown in a revolution' })
  civ.government.stability = clamp01(g.stability * 0.7)
  const harsh = clamp(0.2 + 0.5 * f.radical + 0.3 * (characterOf(w, f.leaderId).aggression - characterOf(w, f.leaderId).empathy), 0.05, 0.85)
  if (old) ctx.consequence(event, `${oldName} ${punish(ctx, old, rng.chance(harsh), `executed after the revolution in ${civ.name}`, [event])}`)
  const first = aimOf(f).laws.find((l) => !hasLaw(civ, l) && (l !== 'abolition' || hasLaw(civ, 'serfdom') || hasLaw(civ, 'slavery')) && (l !== 'land_reform' || p.has('agriculture')) && (l !== 'written_law' || p.has('law_codes')))
  if (first && ['land_reform', 'abolition', 'state_religion', 'written_law', 'religious_freedom', 'conscription'].includes(first)) passLaw(ctx, p, first, `${f.name} had promised to ${f.aim}`, [event])
  return true
}

/** Settlements that side with a claimant against the capital: the claimant's home and the angriest places. */
function civilWar(ctx: SimContext, p: Polity, f: Faction, rng: Rng): boolean {
  const { w } = ctx
  const { civ } = p
  const store = w.people
  const row = store.row(f.leaderId), name = store.fullName(row), home = store.settlement[row]!
  const side = p.members.filter((s) => s.id !== p.capital.id && !s.occupierId && (s.id === home || rng.chance(clamp01(0.15 + 0.6 * s.unrest + 0.3 * f.support))))
  const old = civ.government
  const why = reasonFor(grievances(ctx, p), `${name} claimed the right to rule`)
  const oldName = civ.leaders.at(-1)?.name ?? 'the government'
  const event = ctx.emit({
    type: 'rebellion', importance: weight(p, 3), title: `Civil war began in ${civ.name}`,
    description: `${side.map((s) => s.name).join(', ')} declared for ${name} against ${oldName}. ${people(side.reduce((n, s) => n + s.population, 0))} now live under the rival government.`,
    cause: `${name} had never accepted the rule of ${oldName}. ${why.cause}`, causes: why.causes, cell: w.settlements.get(home)?.cell ?? p.capital.cell, people: [f.leaderId, civ.leaderId], settlements: side.map((s) => s.id), civs: [civ.id],
  })
  civ.factions = civ.factions.filter((x) => x !== f)
  const rival = createCiv(ctx, side, { parentId: civ.id, leaderId: f.leaderId, cause: `${name} set up a rival government against ${oldName}`, causes: [event] })
  inheritState(ctx, rival, old.kind)
  declareWar(ctx, rival.id, civ.id, 'succession', 'civil', `${name} and ${oldName} both claimed to rule ${civ.name}`, [event])
  return true
}
/** A breakaway state keeps the institutions it grew up with. */
function inheritState(ctx: SimContext, civ: Civ, kind: GovernmentKind): void {
  if (kind === 'anarchy' || civ.government.kind === kind) return
  civ.government = newGovernment(kind, ctx.tick, 0.55, hasLaw(civ, 'taxation'))
  if (civ.government.term > 0) scheduleContest(ctx, civ)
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
  const c = characterOf(ctx.w, civ.leaderId)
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
    case 'republic': return `${pct(p.literacy)} of adults could read and leading families in ${p.capital.name} would no longer accept one ruler`
    case 'democracy': return `${pct(p.literacy)} of adults could read and demanded a say in government`
    case 'oligarchy': return `A few rich families held most of the wealth (inequality ${p.inequality.toFixed(2)}) and took over the government`
    case 'theocracy': return `${pct(p.faithShare)} of adults followed one faith and trusted its ${p.priests ? count(p.priests, 'priest') : 'elders'} more than the government`
    case 'autocracy': return p.crisis > 0.3 ? `A crisis in ${civ.name} let one person gather all power` : `People in ${civ.name} wanted one firm hand and nobody checked the ruler`
    case 'military_rule': return `${count(p.soldiers, 'soldier')} held real power${p.warNames[0] ? ` during the ${p.warNames[0].replace(/^the /i, '')}` : ''}`
    case 'federation': return `${p.settlements} settlements, with ${pct(p.diversity)} of adults from other peoples, wanted to govern their own affairs`
    case 'technocracy': return `${count(p.scholars, 'scholar')} and engineers ran most public works and ${pct(p.literacy)} of adults could read`
    case 'anarchy': return `Nobody obeyed the government of ${civ.name} any more`
  }
}

/** Without trust or order a government stops working. */
function collapse(ctx: SimContext, p: Polity, rng: Rng): boolean {
  const g = p.civ.government
  const strain = 0.3 - 0.6 * g.stability - 0.4 * g.legitimacy + 0.15 * p.crisis
  if (strain <= 0 || !rng.chance(rateToChance(1.2 * strain, 1))) return false
  const why = reasonFor(grievances(ctx, p), `The government had only ${pct(g.stability)} stability and ${pct(g.legitimacy)} legitimacy left`)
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
    changeGovernment(ctx, civ, best.kind, `${name} won over the settlements after ${Math.round(years)} years without a government`, causes, { contest: false, legitimacy: 0.45 })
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
  void (coup(ctx, p, paid, rng) || revolution(ctx, p, paid, fit, rng) || collapse(ctx, p, rng) || reform(ctx, p, fit, rng))
}

/** Succession after the ruler died, linked to the death. */
export function replaceDead(ctx: SimContext, civ: Civ): void {
  const death = deathOf(ctx.w, civ.leaderId)
  const name = civ.leaders.at(-1)?.name ?? 'The leader'
  succeed(ctx, civ, death ? `died (${death.cause})` : 'died', death ? `${name} died: ${death.cause}` : `${name} died`, death ? [death.id] : [])
}
