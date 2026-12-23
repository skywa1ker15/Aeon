import { FLAG, GOVERNMENTS, N_PERSONALITY, OCCUPATIONS, PERSONALITY } from '../../constants.ts'
import type { GovernmentKind, IdeologyAxis, Law } from '../../constants.ts'
import { clamp, clamp01, rateToChance } from '../../core/dmath.ts'
import type { Civ, Faction, SimContext, World } from '../../types.ts'
import { ideologicalAffinity } from '../ideology.ts'
import { word } from '../language.ts'
import { AX, FORMS, bestForm } from './forms.ts'
import { characterOf } from './leaders.ts'
import { count, grievances, pct, reasonFor, topRows } from './polity.ts'
import type { Polity } from './polity.ts'

const OCC = (o: (typeof OCCUPATIONS)[number]): number => OCCUPATIONS.indexOf(o)
const SOLDIER = OCC('soldier'), PRIEST = OCC('priest'), SCHOLAR = OCC('scholar'), ENGINEER = OCC('engineer'), TRADER = OCC('trader')
const EMPATHY = PERSONALITY.indexOf('empathy'), AMBITION = PERSONALITY.indexOf('ambition'), AGGRESSION = PERSONALITY.indexOf('aggression'), RISK = PERSONALITY.indexOf('risk_tolerance')

/** A cause people organise around. `text` is what a faction stores as its aim. */
interface Aim {
  text: string
  /** Concept that names the faction, and the word for the kind of group. */
  concept: string
  group: string
  axes: Partial<Record<IdeologyAxis, number>>
  /** Governments it would set up, preferred first. Empty = content with the present form. */
  kinds: GovernmentKind[]
  /** The law it really fights for, where the form of government is only a means. */
  prize?: Law
  laws: Law[]
  /** 0..1 strength of the condition that calls for such a group, and the condition in words. */
  pull(p: Polity, ctx: SimContext): number
  why(p: Polity): string
  /** -0.3..0.6: how far this person's own situation argues for the aim. */
  interest(w: World, r: number, p: Polity, f?: Faction): number
}
const authority = (p: Polity): number => FORMS[p.civ.government.kind].authority

const AIMS: readonly Aim[] = [
  {
    text: 'share out land and wealth', concept: 'equal', group: 'League', axes: { equality: 1, market: -0.5 }, kinds: ['republic', 'democracy', 'tribal_council'], prize: 'land_reform', laws: ['land_reform', 'abolition', 'welfare', 'labour_rights', 'public_health'],
    pull: (p) => 1.6 * (p.inequality - 0.35) + 0.5 * p.unrest, why: (p) => `Wealth was held by few (inequality ${p.inequality.toFixed(2)})`,
    interest: (w, r, p) => clamp(0.45 - (0.45 * w.people.wealth[r]!) / (p.meanWealth + 0.01), -0.3, 0.45) + 0.2 * w.people.stress[r]!,
  },
  {
    text: 'let the people choose and dismiss their rulers', concept: 'free', group: 'Assembly', axes: { authority: -1, equality: 0.4 }, kinds: ['republic', 'democracy'], laws: ['written_law', 'universal_suffrage', 'abolition', 'religious_freedom'],
    pull: (p) => (p.has('law_codes') || p.has('philosophy') ? 0.7 * authority(p) * (0.5 + p.literacy) + 0.5 * p.civ.government.corruption - 0.1 : 0),
    why: (p) => `The ${FORMS[p.civ.government.kind].label}, with corruption at ${pct(p.civ.government.corruption)}, answered to nobody`,
    interest: (w, r) => (w.people.flags[r]! & FLAG.literate ? 0.25 : 0) + (w.people.flags[r]! & FLAG.noble ? -0.3 : 0.05) + 0.2 * w.people.stress[r]!,
  },
  {
    text: 'bring back the old ways', concept: 'ancestor', group: 'Elders', axes: { tradition: 1 }, kinds: ['monarchy', 'chiefdom', 'tribal_council'], laws: ['customary_law', 'state_religion'],
    pull: (p, ctx) => (ctx.tick - p.civ.government.sinceTick < 120 && p.civ.leaders.length > 2 ? 0.3 : 0) + 0.5 * p.creed[AX.tradition]! + 0.4 * (p.culture('kinship') - 0.45) + 0.4 * p.diversity,
    why: (p) => `The ${FORMS[p.civ.government.kind].label} was new and older families distrusted it`,
    interest: (w, r) => clamp((w.tick - w.people.bornTick[r]! - 140) / 400, -0.15, 0.3) + (w.people.flags[r]! & FLAG.noble ? 0.25 : 0),
  },
  {
    text: 'give one strong ruler command of a strong army', concept: 'strong', group: 'Guard', axes: { authority: 1, expansion: 0.7 }, kinds: ['autocracy', 'military_rule', 'monarchy'], laws: ['conscription', 'taxation', 'censorship'],
    pull: (p) => 0.5 * p.war * (1 - p.fortune) + 0.5 * p.crisis + 0.5 * (0.45 - p.civ.government.stability) + 0.35 * (p.culture('martial') - 0.4),
    why: (p) => (p.warNames[0] ? `The ${p.warNames[0].replace(/^the /i, '')} had shaken trust in the government` : `The government was unstable (${pct(p.civ.government.stability)} stability)`),
    interest: (w, r) => (w.people.occupation[r] === SOLDIER || w.people.army[r] ? 0.4 : 0) + 0.3 * (w.people.personality[r * N_PERSONALITY + AGGRESSION]! / 255 - 0.45),
  },
  {
    text: 'put the faith above every other law', concept: 'faith', group: 'Faithful', axes: { faith: 1, tradition: 0.4 }, kinds: ['theocracy'], laws: ['state_religion', 'censorship'],
    pull: (p) => (p.civ.religionId ? 0.6 * (p.culture('spirituality') - 0.35) + 0.45 * p.faith + 5 * (p.priests / Math.max(1, p.adults.length)) - 0.3 * p.literacy : 0),
    why: (p) => `${pct(p.faithShare)} of adults followed one faith${p.priests ? ` and listened to its ${count(p.priests, 'priest')}` : ''}`,
    interest: (w, r, p) => (w.people.religion[r] !== p.civ.religionId ? -0.3 : 0.1) + (w.people.occupation[r] === PRIEST || w.people.flags[r]! & FLAG.clergy ? 0.5 : 0),
  },
  {
    text: 'open markets and lower taxes', concept: 'trade', group: 'Company', axes: { market: 1 }, kinds: ['oligarchy', 'republic'], laws: ['free_trade', 'property_rights'],
    pull: (p) => 6 * p.traderShare + 1.5 * (p.civ.government.taxRate - 0.06) + 0.3 * p.creed[AX.market]!, why: (p) => `${p.traders ? count(p.traders, 'trader') : 'Wealthy families'} faced a tax of ${pct(p.civ.government.taxRate)} on their income`,
    interest: (w, r, p) => (w.people.occupation[r] === TRADER ? 0.45 : 0) + clamp((0.15 * w.people.wealth[r]!) / (p.meanWealth + 0.01) - 0.2, -0.15, 0.35),
  },
  {
    text: 'win self-rule for the provinces', concept: 'home', group: 'Free Towns', axes: { authority: -0.7, expansion: -0.4 }, kinds: ['federation'], laws: ['religious_freedom'],
    pull: (p) => (p.settlements < 3 ? 0 : 0.7 * p.diversity + 0.06 * p.settlements * authority(p) + 0.4 * p.restless.unrest - 0.1), why: (p) => `${p.settlements} settlements were ruled from ${p.capital.name}, and ${pct(p.diversity)} of adults belonged to another people`,
    interest: (w, r, p) => (w.people.settlement[r] === p.capital.id ? -0.3 : 0.1) + (w.people.culture[r] !== p.civ.cultureId ? 0.35 : 0),
  },
  {
    text: 'protect the forests and waters', concept: 'forest', group: 'Keepers', axes: { ecology: 1 }, kinds: [], laws: ['forest_protection'],
    pull: (p) => 1.2 * (0.25 - p.forest) + 0.5 * (p.culture('nature_reverence') - 0.4) + 0.6 * p.creed[AX.ecology]!, why: (p) => `Forest cover around the settlements had fallen to ${pct(p.forest)}`,
    interest: (w, r) => 0.35 * (w.people.personality[r * N_PERSONALITY + EMPATHY]! / 255 - 0.4),
  },
  {
    text: 'give power to the learned', concept: 'reason', group: 'Academy', axes: { tradition: -0.6, faith: -0.6 }, kinds: ['technocracy', 'republic'], laws: ['public_education', 'public_health', 'religious_freedom'],
    pull: (p) => (p.has('philosophy') ? 0.6 * p.literacy + 6 * (p.scholars / Math.max(1, p.adults.length)) - 0.25 * p.culture('spirituality') : 0), why: (p) => `${count(p.scholars, 'scholar')} and ${pct(p.literacy)} literacy gave learning new weight`,
    interest: (w, r) => (w.people.occupation[r] === SCHOLAR || w.people.occupation[r] === ENGINEER ? 0.45 : 0) + (w.people.flags[r]! & FLAG.literate ? 0.1 : -0.1),
  },
]
const CLAIM_PREFIX = 'put '
const claimText = (name: string): string => `${CLAIM_PREFIX}${name} in power`
/** True for a parent, child, brother, sister, husband or wife. */
function closeKin(w: World, a: number, b: number): boolean {
  const { id, mother, father, spouse } = w.people
  return mother[a] === id[b] || father[a] === id[b] || mother[b] === id[a] || father[b] === id[a] || spouse[a] === id[b] || (mother[a]! > 0 && mother[a] === mother[b]) || (father[a]! > 0 && father[a] === father[b])
}
/** Followers of a rejected claimant: they ask for a person, not a programme. Neighbours and kin come first, then the bold who dislike whoever rules. */
const CLAIM: Aim = {
  text: '', concept: 'house', group: 'Party', axes: {}, kinds: [], laws: [], pull: () => 0, why: () => '',
  interest: (w, r, p, f) => {
    const { people } = w, head = f ? people.row(f.leaderId) : -1
    const ties = head < 0 ? 0 : (closeKin(w, r, head) ? 0.45 : 0) + (people.settlement[r] === people.settlement[head] ? 0.18 : 0) + 0.25 * (people.status[head]! - 0.4)
    return 0.1 + ties + 0.3 * people.stress[r]! + 0.5 * (0.6 - p.civ.government.legitimacy) + 0.25 * (people.personality[r * N_PERSONALITY + RISK]! / 255 - 0.5) - people.affinity(r, p.civ.leaderId) / 300
  },
}
export const aimOf = (f: Faction): Aim => AIMS.find((a) => a.text === f.aim) ?? CLAIM
const decreed = (civ: Civ, law: Law): boolean => civ.laws.some((l) => l.law === law)
/** True when the state already gives a movement of this kind what it was founded for. */
const metBy = (civ: Civ, aim: Aim): boolean => (aim.prize ? decreed(civ, aim.prize) : aim.kinds.length > 0 ? aim.kinds[0] === civ.government.kind : aim.laws.length > 0 && aim.laws.every((l) => decreed(civ, l)))
export const isMet = (civ: Civ, f: Faction): boolean => metBy(civ, aimOf(f))
export const isClaim = (f: Faction): boolean => f.aim.startsWith(CLAIM_PREFIX) && aimOf(f) === CLAIM

/** 0..0.45: support behind a law from factions that ask for it; those in power count double. */
export function wantsLaw(civ: { factions: Faction[]; leaderId?: number }, law: Law): number {
  let x = 0
  for (const f of civ.factions) if (aimOf(f).laws.includes(law)) x += f.support * (f.leaderId === civ.leaderId ? 1.2 : 0.6)
  return Math.min(0.45, x)
}

/** Each adult backs the faction closest to their ideas and interests, or none when content. */
export function measureOpinion(w: World, p: Polity, factions: readonly Faction[]): { counts: number[]; backs: Int8Array } {
  const people = w.people
  const counts = new Array<number>(factions.length).fill(0)
  const backs = new Int8Array(p.adults.length).fill(-1)
  const aims = factions.map(aimOf)
  const closeness = factions.map((f) => new Map(p.ideologies.map((i) => [i.id, ideologicalAffinity(w, i.id, f.ideologyId)])))
  // A creed the state already follows gives people less reason to organise.
  const creed = factions.map((f) => (f.ideologyId === p.civ.ideologyId ? 0.12 : 0.38))
  const calm = 0.42 - 0.2 * p.unrest
  p.adults.forEach((r, k) => {
    const idea = people.ideology[r]!
    let best = calm - 0.25 * people.stress[r]!, choice = -1
    for (let i = 0; i < factions.length; i++) {
      const f = factions[i]!
      const x = aims[i]!.interest(w, r, p, f) + (idea ? creed[i]! * closeness[i]!.get(idea)! : 0) + people.affinity(r, f.leaderId) / 200 + (people.id[r] === f.leaderId ? 2 : 0)
      if (x > best) { best = x; choice = i }
    }
    if (choice >= 0) { counts[choice]!++; backs[k] = choice }
  })
  return { counts, backs }
}

/** Living ideology whose axes best match an aim, or 0. */
function creedFor(w: World, p: Polity, aim: Aim): number {
  let best = 0, score = 0.25
  for (const { id, share } of p.ideologies) {
    const axes = w.ideologies.get(id)?.axes
    if (!axes) continue
    let x = 0, n = 0
    for (const [a, v] of Object.entries(aim.axes) as [IdeologyAxis, number][]) { x += axes[AX[a]]! * v; n += Math.abs(v) }
    const s = n ? x / n + share * 0.3 : 0
    if (s > score) { score = s; best = id }
  }
  return best
}

const leaderScore = (w: World, r: number): number => 0.5 * w.people.status[r]! + (0.5 * w.people.personality[r * N_PERSONALITY + AMBITION]!) / 255

/** Faction ids are the founding tick, moved on when two form in one season. */
const nextId = (civ: Civ, tick: number): number => civ.factions.reduce((n, f) => Math.max(n, f.id + 1), tick)

const claimantOf = (f: Faction): string => f.aim.slice(CLAIM_PREFIX.length, -' in power'.length)
/** Id of the event with which a claim to the seat of power was first raised, 0 when it is no longer on record. */
export const claimEvent = (ctx: SimContext, civ: Civ, f: Faction): number =>
  ctx.w.history.recent.findLast((e) => e.type === 'faction' && e.civs[0] === civ.id && e.data['claimantId'] === f.leaderId)?.id ?? 0
/** Notes how a claim ended on the event that opened it. */
export function closeClaim(ctx: SimContext, civ: Civ, f: Faction, text: string): void {
  const opened = claimEvent(ctx, civ, f)
  if (opened) ctx.consequence(opened, text)
}
/** Followers of a claimant who lost a disputed succession. */
export function rallyClaimant(ctx: SimContext, civ: Civ, row: number): Faction {
  const p = ctx.w.people
  const f: Faction = { id: nextId(civ, ctx.tick), name: `The party of ${p.fullName(row)}`, ideologyId: p.ideology[row]!, leaderId: p.id[row]!, support: 0, aim: claimText(p.fullName(row)), radical: 0.6 }
  civ.factions.push(f)
  return f
}

/** Yearly life of factions: opinion, leaders, tempers, new groups and dissolved ones. */
export function tendFactions(ctx: SimContext, p: Polity): void {
  const { civ } = p
  const { w } = ctx
  const people = w.people
  const g = civ.government
  if (civ.factions.length > 0) {
    const { counts, backs } = measureOpinion(w, p, civ.factions)
    const gone: Faction[] = [], content: Faction[] = []
    civ.factions.forEach((f, i) => {
      f.support = counts[i]! / Math.max(1, p.adults.length)
      const home = people.isAlive(f.leaderId) ? w.settlements.get(people.settlement[people.row(f.leaderId)]!)?.civId : 0
      if (home !== civ.id) {
        if (isClaim(f)) {
          closeClaim(ctx, civ, f, home ? `${claimantOf(f)} left for another people and the claim was dropped` : `${claimantOf(f)} died and the claim died too`)
          gone.push(f)
          return
        }
        const heir = topRows(p.adults.filter((_, k) => backs[k] === i), 1, (r) => leaderScore(w, r))[0]
        if (!heir) { gone.push(f); return }
        f.leaderId = people.id[heir.row]!
      }
      const inPower = f.leaderId === civ.leaderId
      const anger = clamp01(0.1 + 0.45 * (1 - g.legitimacy) + 0.35 * p.unrest + 0.2 * p.crisis + (civ.laws.some((l) => l.law === 'censorship') ? 0.12 : 0) + (isClaim(f) ? 0.15 : 0) - (inPower ? 0.5 : 0) - 0.15 * (1 - FORMS[g.kind].authority))
      f.radical += (anger - f.radical) * 0.3
      const served = inPower && isClaim(f), won = isMet(civ, f)
      if (served || (!isClaim(f) && f.support < 0.02 && ctx.tick - f.id > 20) || (won && f.support < 0.1 && !inPower)) gone.push(f)
      if (won) content.push(f)
    })
    if (gone.length) {
      civ.factions = civ.factions.filter((f) => !gone.includes(f))
      // Groups that never came to much fade without anybody noticing the day.
      for (const f of gone) if (!isClaim(f) && (content.includes(f) || ctx.tick - f.id >= 80)) {
        ctx.emit({
          type: 'faction', importance: 1, title: `${f.name} dissolved in ${civ.name}`, description: `${f.name}, which wanted to ${f.aim}, broke up with ${pct(f.support)} of adults behind it.`,
          cause: !people.isAlive(f.leaderId) ? 'Its leader was gone and nobody took over' : content.includes(f) ? 'Its main aim had been met' : 'Too few people still shared its aim', cell: p.capital.cell, people: [f.leaderId], civs: [civ.id], data: { support: Math.round(f.support * 100) },
        })
      }
    }
  }
  if (civ.factions.length < 4 && p.adults.length >= 60 && g.kind !== 'anarchy') foundFaction(ctx, p)
}

function foundFaction(ctx: SimContext, p: Polity): void {
  const { civ } = p
  const { w } = ctx
  const people = w.people
  const rng = ctx.rng(`politics:faction:${civ.id}`)
  let aim: Aim | undefined, pull = 0.22
  for (const a of AIMS) {
    if (civ.factions.some((f) => f.aim === a.text) || metBy(civ, a)) continue
    const x = a.pull(p, ctx) + rng.next() * 0.12
    if (x > pull) { pull = x; aim = a }
  }
  // Organising is easier among people who can read and in large places.
  if (!aim || !rng.chance(rateToChance(0.12 * pull * (0.7 + p.literacy + Math.min(1.5, p.population / 1200)), 1))) return
  const cause = aim
  const leader = topRows(p.adults, 1, (r) => (people.id[r] === civ.leaderId || people.flags[r]! & FLAG.captive || cause.interest(w, r, p) <= 0.05 ? 0 : leaderScore(w, r) + cause.interest(w, r, p)))[0]
  if (!leader) return
  const concept = word(w, p.capital.languageId, cause.concept)
  const f: Faction = { id: nextId(civ, ctx.tick), name: `${concept.charAt(0).toUpperCase()}${concept.slice(1)} ${cause.group}`, ideologyId: creedFor(w, p, cause), leaderId: people.id[leader.row]!, support: 0, aim: cause.text, radical: 0.2 }
  const { counts } = measureOpinion(w, p, [...civ.factions, f])
  f.support = counts.at(-1)! / p.adults.length
  if (f.support < 0.05) return
  civ.factions.push(f)
  people.fame[leader.row]! += 1.5
  if (f.ideologyId && !people.ideology[leader.row]) people.ideology[leader.row] = f.ideologyId
  if (f.support < 0.12) return
  const idea = w.ideologies.get(f.ideologyId)
  const mood = reasonFor(grievances(ctx, p), '')
  ctx.emit({
    type: 'faction', importance: p.population > 600 ? 2 : 1, title: `${f.name} formed in ${civ.name}`,
    description: `${people.fullName(leader.row)} gathered people in ${p.capital.name} who want to ${f.aim}. ${counts.at(-1)} of ${p.adults.length} adults back the ${cause.group.toLowerCase()}${idea ? `, which follows ${idea.name}` : ''}.`,
    cause: cause.why(p), causes: mood.causes.length ? mood.causes : p.hardship, cell: p.capital.cell, people: [f.leaderId], settlements: [p.capital.id], civs: [civ.id], data: { support: Math.round(f.support * 100), ideologyId: f.ideologyId },
    key: `politics:faction:${civ.id}:${cause.concept}`, keyYears: 40,
  })
}

/** Government a faction would set up: its favourite that this society can sustain, a strongman's rule, or what suits the people best. */
export function governmentOf(ctx: SimContext, p: Polity, f: Faction, fit: ArrayLike<number>): GovernmentKind {
  const best = bestForm(fit)
  const fits = (k: GovernmentKind): number => fit[GOVERNMENTS.indexOf(k)]!
  const able = aimOf(f).kinds.filter((k) => fits(k) > best.fit - 0.35)
  if (able.length) return able.reduce((a, b) => (fits(b) > fits(a) + 0.15 ? b : a))
  const c = characterOf(ctx.w, f.leaderId)
  return c.ambition + c.aggression > 1.15 && p.population >= 200 ? 'autocracy' : best.kind
}
