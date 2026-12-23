/** Owner powers over settlements, civilizations and the course of history. */
import { CIV_KINDS, FLAG, GOODS, GOVERNMENTS, N_SKILLS, PERSONALITY, SKILLS, WAR_GOALS } from '../constants.ts'
import type { CivKind, GovernmentKind, WarGoal } from '../constants.ts'
import { cellSizeKm } from '../core/geo.ts'
import { createCiv, endCiv, recomputeTerritory, transferSettlement } from '../systems/civilization.ts'
import { adjustOpinion, contact, signTreaty, treatyBetween } from '../systems/diplomacy.ts'
import { addStock, takeStock } from '../systems/economy.ts'
import { triggerHazard } from '../systems/disasters.ts'
import { changeGovernment, installLeader } from '../systems/politics.ts'
import { rallyClaimant } from '../systems/politics/factions.ts'
import { createReligion } from '../systems/religion.ts'
import { convert } from '../systems/religion/faith.ts'
import { faith as faithName } from '../systems/religion/lore.ts'
import { refreshMods } from '../systems/technology.ts'
import { declareWar, endWar } from '../systems/warfare.ts'
import type { Civ, Religion, Settlement, War, World } from '../types.ts'
import { landInRadius } from './land.ts'
import { strike } from './people.ts'
import {
  ageOf, article, CAUSE, civOf, membersOf, number, OWNER, pick, placeOf, plural, Refusal, rowOf, select, settlementOf, text, toggle, words, type Act, type Outcome, type Params, type Power,
} from './power.ts'
import { createPeople, heritage, nearestSettlement, placeSettlement, roomFor } from './spawn.ts'

const FAITHS: readonly Religion['kind'][] = ['animism', 'ancestor', 'polytheism', 'monotheism', 'dualism', 'philosophy', 'nature']
const RITUAL = SKILLS.indexOf('ritual'), EMPATHY = PERSONALITY.indexOf('empathy'), AMBITION = PERSONALITY.indexOf('ambition')
const HERITAGES = ['nearest people', 'an entirely new people'] as const

/** Null when a settlement can stand on the cell. */
export function siteProblem(w: World, cell: number): string | null {
  if (w.planet.water[cell] !== 0) return 'that place is under water'
  const s = w.settlements.get(w.planet.settlementAt[cell]!)
  return s && s.endedTick < 0 ? `${s.name} already stands there` : null
}

/** Creates a settlement with families and food, and records its founding. */
function foundWithPeople(a: Act, cell: number, count: number, name: string, mobile: boolean): Settlement {
  const { w, ctx } = a
  const source = a.text('heritage') === HERITAGES[0] ? nearestSettlement(w, cell) : undefined
  const roots = heritage(a, cell, source)
  const s = placeSettlement(a, cell, roots, { name, mobile })
  const rows = createPeople(a, s, count, 'families', 'settlers', roots.genes)
  const eldest = rows.reduce((x, r) => (w.people.bornTick[r]! < w.people.bornTick[x]! ? r : x), rows[0]!)
  s.founderId = w.people.id[eldest]!
  const stores = a.num('stores')
  if (stores > 0) addStock(a.ctx, s, 'food', count * stores)
  addStock(a.ctx, s, 'tools', count * 0.4)
  refreshMods(a.ctx, s)
  if (source) w.cultures.must(s.cultureId).adherents += count
  else {
    w.cultures.must(s.cultureId).adherents = count
    w.languages.must(s.languageId).speakers = count
    w.religions.must(s.religionId).adherents = count
  }
  const people = w.cultures.must(s.cultureId).name
  a.causes.push(ctx.emit({
    type: 'settlement_founded', importance: 2, title: `${s.name} was founded`, cell, settlements: [s.id], people: [s.founderId], cause: CAUSE, causes: a.causes,
    description: `${plural(count, 'person', 'people')} of the ${people} culture began to live ${placeOf(w, cell).replace(`at ${s.name}`, `at a new place called ${s.name}`)}, led by ${w.people.fullName(eldest)}. They had no life before this day.`,
    data: { population: count, foodSeasons: stores },
  }))
  return s
}
const FOUNDING = [
  pick('cell', 'Where'), text('name', 'Name', 32, true), number('population', 'People', 2, 1000, 60, 1, 'people'), select('heritage', 'Way of life', HERITAGES), number('stores', 'Food stores', 0, 12, 3, 1, 'seasons'),
]
/** How likely people are to listen to someone about sacred matters. */
const calling = (w: World, row: number): number => w.people.skills[row * N_SKILLS + RITUAL]! + 60 * w.people.status[row]! + 0.5 * w.people.person(row, EMPATHY)
const canFound = (w: World, p: Params): string | null => siteProblem(w, p['cell'] as number) ?? roomFor(w, p['population'] as number)

/** Government that a form of civilization rests on. Other forms keep whatever suits the people. */
const RULE: Partial<Record<CivKind, GovernmentKind>> = { chiefdom: 'chiefdom', kingdom: 'monarchy', empire: 'autocracy', federation: 'federation', league: 'federation' }

/** Founds a civ around a settlement with a government that fits the chosen form. */
function foundCiv(a: Act, seat: Settlement, name: string, parentId = 0): Civ {
  const kind = a.text('kind') as CivKind
  const c = createCiv(a.ctx, [seat], { ...(name ? { name } : {}), kind, ...(parentId ? { parentId } : {}), cause: CAUSE, causes: a.causes })
  const rule = RULE[kind]
  if (rule && c.government.kind !== rule) changeGovernment(a.ctx, c, rule, CAUSE, a.causes)
  recomputeTerritory(a.ctx)
  return c
}

/** The most ambitious respected adult near the seat of power who does not already rule, or -1. */
function rivalOf(w: World, c: Civ, adults: readonly number[]): number {
  const p = w.people
  let best = -1, top = -Infinity
  for (const r of adults) {
    if (p.id[r] === c.leaderId) continue
    const score = p.status[r]! + p.person(r, AMBITION) / 255 + (p.settlement[r] === c.capitalId ? 1 : 0)
    if (score > top) { top = score; best = r }
  }
  return best
}

const linkCiv = (c: Civ): { civs: number[]; settlements: number[] } => ({ civs: [c.id], settlements: [c.capitalId] })
const notSame = (x: string, y: string) => (_w: World, p: Params): string | null => (p[x] === p[y] ? 'choose two different civilizations' : null)

const warBetween = (w: World, a: number, b: number): War | undefined =>
  w.wars.find((x) => x.endTick < 0 && ((x.attackers.includes(a) && x.defenders.includes(b)) || (x.attackers.includes(b) && x.defenders.includes(a))))

function residentsOf(a: Act, c: Civ): number[] {
  return membersOf(a.w, c.id).flatMap((s) => a.ctx.residents(s.id))
}

export const REALM_POWERS: Power[] = [
  {
    spec: {
      kind: 'create_settlement', label: 'Create a settlement', group: 'civilizations', description: 'Founds a settlement of new people on dry land, sharing the ways of their neighbours or with a culture, language and faith of their own.',
      params: [...FOUNDING, toggle('mobile', 'Wandering band', false)],
    },
    check: canFound,
    run(a) {
      const s = foundWithPeople(a, a.num('cell'), a.num('population'), a.text('name'), a.flag('mobile'))
      recomputeTerritory(a.ctx)
      return {
        title: `${s.name} was created`, result: `Created ${s.name} with ${plural(s.population, 'resident')} and food for ${plural(a.num('stores'), 'season')}.`,
        importance: 2, cell: s.cell, settlements: [s.id], people: [s.founderId],
      }
    },
  },
  {
    spec: {
      kind: 'create_civilization', label: 'Create a civilization', group: 'civilizations', description: 'Turns an existing settlement into the capital of a new civilization, taking it from any civilization it belongs to; its form later follows its real size.',
      params: [pick('settlement', 'Capital'), text('name', 'Name', 40, true), select('kind', 'Form', CIV_KINDS, 'chiefdom')],
    },
    check: (w, p) => (settlementOf(w, p).population === 0 ? 'nobody lives there' : null),
    run(a) {
      const s = settlementOf(a.w, a.params)
      const old = a.w.civs.get(s.civId)
      if (old) transferSettlement(a.ctx, s, 0, CAUSE, a.causes)
      const c = foundCiv(a, s, a.text('name'), old?.id)
      return {
        title: `${c.name} was created`, result: `Created ${c.name}, ${article(words(c.kind))} with its capital at ${s.name}${old ? `, taken from ${old.name}` : ''}.`,
        importance: 3, cell: s.cell, settlements: [s.id], civs: old ? [c.id, old.id] : [c.id], people: [c.leaderId],
      }
    },
  },
  {
    spec: {
      kind: 'create_civilization_with_people', label: 'Create a civilization of new people', group: 'civilizations', description: 'Creates new people, a capital for them and a civilization of their own on dry land.',
      params: [...FOUNDING, text('civName', 'Civilization name', 40, true), select('kind', 'Form', CIV_KINDS, 'chiefdom')],
    },
    check: canFound,
    run(a) {
      const s = foundWithPeople(a, a.num('cell'), a.num('population'), a.text('name'), false)
      const c = foundCiv(a, s, a.text('civName'))
      return {
        title: `${c.name} was created`, result: `Created ${c.name} with ${plural(s.population, 'person', 'people')} and its capital at ${s.name}.`,
        importance: 3, cell: s.cell, settlements: [s.id], civs: [c.id], people: [c.leaderId],
      }
    },
  },
  {
    spec: {
      kind: 'destroy_civilization', label: 'Destroy a civilization', group: 'civilizations', description: 'Ends a civilization, either by dissolving its rule so its settlements stand alone, or by killing everyone in it.',
      params: [pick('civ', 'Civilization'), select('mode', 'How', ['dissolve its rule', 'kill everyone'])], destructive: true,
    },
    run(a) {
      const c = civOf(a.w, a.params)
      const towns = membersOf(a.w, c.id)
      const link = { civs: [c.id], settlements: towns.map((s) => s.id), cell: a.w.settlements.get(c.capitalId)?.cell ?? -1 }
      let dead = 0
      if (a.text('mode') === 'kill everyone') for (const s of towns) dead += strike(a, s, a.ctx.residents(s.id).length, `destroy:${s.id}`)
      if (c.endedTick < 0) endCiv(a.ctx, c, CAUSE, a.causes)
      recomputeTerritory(a.ctx)
      return {
        title: `${c.name} was destroyed`, importance: 4, ...link, data: { deaths: dead, settlements: towns.length },
        result: dead > 0 ? `Ended ${c.name}: ${plural(dead, 'person', 'people')} died in ${plural(towns.length, 'settlement')}.` : `Ended ${c.name}: ${plural(towns.length, 'settlement')} became independent.`,
      }
    },
  },
  {
    spec: {
      kind: 'transfer_territory', label: 'Transfer territory', group: 'civilizations', description: 'Hands a settlement and the land around it to another civilization, or makes it independent when none is chosen.',
      params: [pick('settlement', 'Settlement'), pick('civ', 'New owner', 'civ', true)],
    },
    check(w, p) {
      const s = settlementOf(w, p)
      if (s.civId !== p['civ']) return null
      return p['civ'] === 0 ? `${s.name} is already independent` : `${s.name} already belongs to ${civOf(w, p).name}`
    },
    run(a) {
      const s = settlementOf(a.w, a.params), to = a.w.civs.get(a.num('civ')), from = a.w.civs.get(s.civId)
      transferSettlement(a.ctx, s, to?.id ?? 0, CAUSE, a.causes)
      if (from && from.endedTick < 0 && membersOf(a.w, from.id).length === 0) endCiv(a.ctx, from, `It lost its last settlement, ${s.name}, by ${OWNER}`, a.causes)
      recomputeTerritory(a.ctx)
      return {
        title: to ? `${s.name} was handed to ${to.name}` : `${s.name} was made independent`, importance: 3, cell: s.cell, settlements: [s.id], civs: [to?.id ?? 0, from?.id ?? 0],
        result: `${s.name} with ${plural(s.population, 'resident')} passed from ${from?.name ?? 'independence'} to ${to?.name ?? 'independence'}.`,
      }
    },
  },
  {
    spec: { kind: 'appoint_leader', label: 'Appoint a leader', group: 'civilizations', description: 'Puts an adult of your choice at the head of the civilization they live in.', params: [pick('civ', 'Civilization'), pick('person', 'New leader')] },
    check(w, p) {
      const c = civOf(w, p), row = rowOf(w, p), name = w.people.fullName(row)
      if (c.leaderId === p['person']) return `${name} already leads ${c.name}`
      if (ageOf(w, row) < 16) return `${name} is ${ageOf(w, row)} years old, too young to lead`
      return w.settlements.get(w.people.settlement[row]!)?.civId === c.id ? null : `${name} does not live in ${c.name}`
    },
    run(a) {
      const c = civOf(a.w, a.params), row = rowOf(a.w, a.params), before = a.w.people.row(c.leaderId)
      const former = before >= 0 ? a.w.people.fullName(before) : 'nobody'
      installLeader(a.ctx, c, a.num('person'), `placed in charge by ${OWNER}`, a.causes)
      const name = a.w.people.fullName(row)
      return { title: `${name} was made leader of ${c.name}`, result: `${name} now leads ${c.name} in place of ${former}.`, importance: 3, people: [a.num('person'), a.w.people.id[before] ?? 0], ...linkCiv(c) }
    },
  },
  {
    spec: { kind: 'change_government', label: 'Change a government', group: 'civilizations', description: 'Replaces the form of government of a civilization.', params: [pick('civ', 'Civilization'), select('government', 'New government', GOVERNMENTS, 'republic')] },
    check: (w, p) => (civOf(w, p).government.kind === p['government'] ? `${civOf(w, p).name} already has that government` : null),
    run(a) {
      const c = civOf(a.w, a.params), before = c.government.kind
      changeGovernment(a.ctx, c, a.text('government') as GovernmentKind, CAUSE, a.causes)
      return { title: `${c.name} was given a new government`, result: `${c.name} changed from ${words(before)} to ${words(c.government.kind)}.`, importance: 3, ...linkCiv(c) }
    },
  },
  {
    spec: {
      kind: 'start_war', label: 'Start a war', group: 'civilizations', description: 'Makes one civilization declare war on another; armies, battles and the outcome follow from their real strength.',
      params: [pick('civ', 'Attacker', 'attacker'), pick('civ', 'Defender', 'defender'), select('goal', 'Aim', WAR_GOALS)], destructive: true,
    },
    check(w, p) {
      const same = notSame('attacker', 'defender')(w, p)
      if (same) return same
      return warBetween(w, p['attacker'] as number, p['defender'] as number) ? 'they are already at war' : null
    },
    run(a) {
      const x = civOf(a.w, a.params, 'attacker'), y = civOf(a.w, a.params, 'defender'), goal = a.text('goal') as WarGoal
      contact(a.ctx, x.id, y.id, OWNER)
      adjustOpinion(a.ctx, x.id, y.id, -60, 80, `Sudden hatred, by ${OWNER}`)
      const war = declareWar(a.ctx, x.id, y.id, goal, 'interstate', `${x.name} was set against ${y.name} by ${OWNER}`, a.causes)
      if (!war) throw new Refusal(`${x.name} is in no position to go to war with ${y.name}`)
      return { title: `${x.name} was driven to war against ${y.name}`, result: `The ${war.name} began: ${x.name} attacked ${y.name} over ${words(goal)}.`, importance: 4, civs: [x.id, y.id], settlements: [x.capitalId, y.capitalId], data: { warId: war.id } }
    },
  },
  {
    spec: {
      kind: 'make_peace', label: 'Impose peace', group: 'civilizations', description: 'Ends the war between two civilizations and binds both to a pact not to attack each other.',
      params: [pick('civ', 'First civilization', 'first'), pick('civ', 'Second civilization', 'second'), number('years', 'Length of the pact', 1, 100, 20, 1, 'years')],
    },
    check(w, p) {
      const same = notSame('first', 'second')(w, p)
      if (same) return same
      return warBetween(w, p['first'] as number, p['second'] as number) ? null : 'they are not at war with each other'
    },
    run(a) {
      const x = civOf(a.w, a.params, 'first'), y = civOf(a.w, a.params, 'second')
      const war = warBetween(a.w, x.id, y.id)!
      endWar(a.ctx, war, `peace imposed by ${OWNER}`)
      if (war.endTick < 0) throw new Refusal(`${war.name} could not be ended`)
      const pact = signTreaty(a.ctx, 'non_aggression', [x.id, y.id], a.num('years'), ['neither side attacks the other'], CAUSE, a.causes)
      adjustOpinion(a.ctx, x.id, y.id, 30, -70, `Peace imposed by ${OWNER}`)
      return { title: `Peace was imposed on ${x.name} and ${y.name}`, result: `The ${war.name} ended, and the ${pact.name} forbids both sides to attack each other for ${plural(a.num('years'), 'year')}.`, importance: 4, civs: [x.id, y.id], settlements: [x.capitalId, y.capitalId], data: { warId: war.id } }
    },
  },
  {
    spec: {
      kind: 'form_alliance', label: 'Form an alliance', group: 'civilizations', description: 'Binds two civilizations to defend each other for a number of years.',
      params: [pick('civ', 'First civilization', 'first'), pick('civ', 'Second civilization', 'second'), number('years', 'Treaty length', 1, 100, 30, 1, 'years')],
    },
    check(w, p) {
      const same = notSame('first', 'second')(w, p)
      if (same) return same
      if (warBetween(w, p['first'] as number, p['second'] as number)) return 'they are at war with each other; impose peace first'
      return treatyBetween(w, p['first'] as number, p['second'] as number, 'alliance') ? 'they are already allies' : null
    },
    run(a) {
      const x = civOf(a.w, a.params, 'first'), y = civOf(a.w, a.params, 'second')
      contact(a.ctx, x.id, y.id, OWNER)
      adjustOpinion(a.ctx, x.id, y.id, 40, -40, `Friendship, by ${OWNER}`)
      const t = signTreaty(a.ctx, 'alliance', [x.id, y.id], a.num('years'), ['each side defends the other when attacked'], CAUSE, a.causes)
      return { title: `${x.name} and ${y.name} were made allies`, result: `The ${t.name} binds ${x.name} and ${y.name} for ${plural(a.num('years'), 'year')}.`, importance: 3, civs: [x.id, y.id], settlements: [x.capitalId, y.capitalId] }
    },
  },
  {
    spec: {
      kind: 'trigger_revolution', label: 'Provoke a revolution', group: 'civilizations', description: 'Destroys trust in a government and gathers its people behind a rival; its own politics then decide when they rise and who wins.',
      params: [pick('civ', 'Civilization')], destructive: true,
    },
    run(a) {
      const c = civOf(a.w, a.params), g = c.government, p = a.w.people
      const before = Math.round(g.legitimacy * 100), towns = membersOf(a.w, c.id)
      const adults = residentsOf(a, c).filter((r) => ageOf(a.w, r) >= 16)
      const rival = rivalOf(a.w, c, adults)
      if (rival < 0) throw new Refusal(`${c.name} has nobody who could lead a revolt`)
      g.legitimacy = Math.min(g.legitimacy, 0.03)
      g.stability = Math.min(g.stability, 0.05)
      g.corruption = Math.max(g.corruption, 0.9)
      c.crisis = Math.max(c.crisis, 0.95)
      for (const s of towns) s.unrest = Math.max(s.unrest, 0.95)
      for (const r of adults) p.stress[r] = Math.min(1, p.stress[r]! + 0.35)
      for (const f of c.factions) f.radical = Math.max(f.radical, 0.8)
      const id = p.id[rival]!, name = p.fullName(rival)
      const party = rallyClaimant(a.ctx, c, rival)
      const backers = a.rng('backers').shuffle(adults.filter((r) => r !== rival && p.id[r] !== c.leaderId)).slice(0, Math.ceil(adults.length * 0.6))
      for (const r of backers) p.relate(r, id, 'ally', 60)
      party.radical = 0.95
      party.support = (backers.length + 1) / adults.length
      return {
        title: `The people of ${c.name} turned against their rulers`, importance: 3, ...linkCiv(c), people: [id, c.leaderId], data: { legitimacyBefore: before, backers: backers.length },
        result: `Trust in the government of ${c.name} fell from ${before} to ${Math.round(g.legitimacy * 100)} percent, unrest filled ${plural(towns.length, 'settlement')}, and ${plural(backers.length, 'adult')} now stand behind ${name}, who wants to rule instead.`,
      }
    },
  },
  {
    spec: {
      kind: 'found_religion', label: 'Found a religion', group: 'civilizations', description: 'Gives a settlement a prophet and a new faith, which spreads or dies by the choices of the people.',
      params: [pick('settlement', 'Birthplace'), pick('person', 'Founder', 'founder', true), select('kind', 'Kind of belief', FAITHS, 'monotheism'), number('followers', 'First followers', 1, 100, 30, 1, '% of residents')],
    },
    check(w, p) {
      const s = settlementOf(w, p)
      if (s.population === 0) return 'nobody lives there'
      const row = rowOf(w, p, 'founder')
      if (row < 0) return null
      if (w.people.settlement[row] !== s.id) return `${w.people.fullName(row)} does not live in ${s.name}`
      return ageOf(w, row) < 16 ? `${w.people.fullName(row)} is too young to lead a faith` : null
    },
    run(a) {
      const { w } = a, p = w.people
      const s = settlementOf(w, a.params), rng = a.rng('religion')
      const rows = a.ctx.residents(s.id)
      const adults = rows.filter((r) => ageOf(w, r) >= 16)
      const founder = a.num('founder') > 0 ? p.row(a.num('founder')) : adults.reduce((x, r) => (calling(w, r) > calling(w, x) ? r : x), adults[0] ?? -1)
      if (founder < 0) throw new Refusal(`${s.name} has no adult who could lead a faith`)
      const parent = p.religion[founder]!
      const faith = createReligion(w, rng, { cultureId: s.cultureId, languageId: s.languageId, cell: s.cell, kind: a.text('kind') as Religion['kind'], founderId: p.id[founder]!, ...(w.religions.has(parent) ? { parentId: parent } : {}) })
      const others = rng.shuffle(rows.filter((r) => r !== founder)).slice(0, Math.max(0, Math.round((rows.length * a.num('followers')) / 100) - 1))
      const name = p.fullName(founder), followers = [founder, ...others], called = faithName(faith)
      faith.eventId = a.ctx.emit({
        type: 'religion_founded', importance: 3, title: `${name} founded ${called}`, cause: CAUSE, causes: a.causes, cell: s.cell, people: [p.id[founder]!], settlements: [s.id], civs: [s.civId],
        description: `In ${s.name}, ${name} began to teach ${called}. ${plural(followers.length, 'person', 'people')} of ${rows.length} joined at once.`, data: { religionId: faith.id, followers: followers.length },
      })
      for (const r of followers) {
        const old = w.religions.get(p.religion[r]!)
        if (old) old.adherents = Math.max(0, old.adherents - 1)
        convert(a.ctx, r, faith.id, faith.eventId)
      }
      p.flags[founder]! |= FLAG.clergy
      p.fame[founder] = Math.max(p.fame[founder]!, 6)
      p.remember(founder, 'miracle', 80, w.tick, faith.eventId)
      faith.leaderId = p.id[founder]!
      faith.adherents = faith.peakAdherents = followers.length
      if (followers.length > rows.length / 2) s.religionId = faith.id
      return { title: `A new faith was born in ${s.name}`, result: `${name} founded ${called} in ${s.name} with ${plural(faith.adherents, 'follower')}.`, importance: 3, cell: s.cell, settlements: [s.id], civs: [s.civId], people: [p.id[founder]!], data: { religionId: faith.id } }
    },
  },
  {
    spec: { kind: 'golden_age', label: 'Begin a golden age', group: 'civilizations', description: 'Gives a civilization full stores, a trusted government and a content people; how long it lasts is up to them.', params: [pick('civ', 'Civilization')] },
    check: (w, p) => (membersOf(w, p['civ'] as number).length === 0 ? 'it has no settlements left' : null),
    run(a): Outcome {
      const c = civOf(a.w, a.params), g = c.government, p = a.w.people
      const before = Math.round(g.legitimacy * 100)
      g.legitimacy = Math.max(g.legitimacy, 0.95)
      g.stability = Math.max(g.stability, 0.95)
      g.corruption = Math.min(g.corruption, 0.02)
      c.crisis = c.strain = 0
      c.warWeariness = 0
      if (c.currency) c.currency.inflation = Math.min(c.currency.inflation, 0.02)
      const towns = membersOf(a.w, c.id)
      let food = 0
      for (const s of towns) {
        const n = a.ctx.residents(s.id).length
        for (const [good, each] of [['food', 8], ['wood', 2], ['tools', 0.8], ['cloth', 1], ['luxuries', 0.5]] as const) addStock(a.ctx, s, good, n * each)
        food += n * 8
        s.unrest = 0
        s.prosperity = Math.max(s.prosperity, 0.9)
        s.hungerSeasons = 0
      }
      const rows = residentsOf(a, c)
      for (const r of rows) { p.stress[r] = p.stress[r]! * 0.2; p.health[r] = Math.max(p.health[r]!, 0.95) }
      return {
        title: `A golden age began in ${c.name}`, importance: 3, ...linkCiv(c), data: { foodAdded: Math.round(food), legitimacyBefore: before },
        result: `${c.name} received food for two years and other goods, trust in its government rose from ${before} to ${Math.round(g.legitimacy * 100)} percent, and unrest ended in ${plural(towns.length, 'settlement')}.`,
      }
    },
  },
  {
    spec: {
      kind: 'trigger_famine', label: 'Cause a famine', group: 'civilizations', description: 'Destroys the food stores of a settlement, strips the land around it and keeps the rain away, so hunger follows.',
      params: [pick('settlement', 'Settlement'), number('severity', 'Share destroyed', 10, 100, 90, 5, '%')], destructive: true,
    },
    run(a) {
      const s = settlementOf(a.w, a.params), share = a.num('severity') / 100
      return ruinHarvest(a, s, share)
    },
  },
]

/** Empties granaries, strips the fields and wild plants within reach of a settlement and starts a drought there. */
function ruinHarvest(a: Act, s: Settlement, share: number): Outcome {
  const { w, ctx } = a, p = w.planet
  const food = GOODS.indexOf('food'), herd = GOODS.indexOf('livestock')
  const had = s.stock[food]!
  const lost = takeStock(ctx, s, 'food', had * share) + takeStock(ctx, s, 'livestock', s.stock[herd]! * share)
  if (had > 0 && lost <= 0) throw new Refusal(`the stores of ${s.name} could not be emptied`)
  const cells = landInRadius(p, s.cell, Math.max(70, 1.3 * cellSizeKm(p)))
  for (const c of cells) {
    p.vegetation[c] = p.vegetation[c]! * (1 - 0.9 * share)
    p.moisture[c] = p.moisture[c]! * (1 - 0.7 * share)
    p.soil[c] = p.soil[c]! * (1 - 0.6 * share)
  }
  const drought = triggerHazard(ctx, 'drought', s.cell, share, CAUSE, a.causes)
  return {
    title: `The food of ${s.name} was destroyed`, importance: 3, cell: s.cell, settlements: [s.id], civs: [s.civId], data: { foodLost: Math.round(lost), cells: cells.length, droughtEvent: drought },
    result: `${s.name} lost ${Math.round(lost)} of ${Math.round(had)} season-rations of stored food, ${plural(cells.length, 'cell')} of land around it ${cells.length === 1 ? 'was' : 'were'} left bare, and a drought began over its ${plural(s.population, 'resident')}.`,
  }
}
