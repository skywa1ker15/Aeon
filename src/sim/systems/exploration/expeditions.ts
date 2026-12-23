/** Named people who leave to see what is out there. Some come back with knowledge, some do not come back. */
import { ACTIONS, FLAG, GOODS, MODS, OCCUPATIONS, PERSONALITY, SKILLS, N_SKILLS } from '../../constants.ts'
import type { DeathCause } from '../../constants.ts'
import { clamp, exp, rateToChance } from '../../core/dmath.ts'
import { altitude, cellAreaKm2, cellSizeKm, distanceKm, isCoastal, isLand } from '../../core/geo.ts'
import type { Rng } from '../../core/rng.ts'
import type { Deposit, Expedition, KnowledgeMap, Settlement, SimContext, World } from '../../types.ts'
import { takeStock } from '../economy.ts'
import { siteScore } from '../settlements.ts'
import { hasTech } from '../technology.ts'
import { capital, emitNew, km, landmark, list, meet, nameFeatures, num, phrase, prospect, recognises, relativeTo, RESOURCE_NAMES, strangers, whereFrom } from './finds.ts'
import { mapOf, knows, knowsDeposit, reveal } from './maps.ts'
import { isAloft } from './orbit.ts'
import { airCraft, alongside, DANGER, direction, frontier, landCraft, longestCrossing, roundTheWorld, seaCraft, travel } from './travel.ts'
import type { Craft, Trail } from './travel.ts'

export const RETURN = 'exploration:return'
const EXPLORE = ACTIONS.indexOf('explore'), FOOD = GOODS.indexOf('food'), LAND_TRAVEL = MODS.indexOf('land_travel')
const [CURIOSITY, RISK, AMBITION] = (['curiosity', 'risk_tolerance', 'ambition'] as const).map((t) => PERSONALITY.indexOf(t)) as [number, number, number]
const [FORAGING, HUNTING, TRADING, LEADERSHIP, SEAFARING] = (['foraging', 'hunting', 'trading', 'leadership', 'seafaring'] as const).map((k) => SKILLS.indexOf(k)) as [number, number, number, number, number]
const HARDY = new Set(['hunter', 'sailor', 'explorer', 'fisher'].map((o) => OCCUPATIONS.indexOf(o as 'hunter')))
const DAYS_PER_SEASON = 91
/** Expeditions per year from a settlement whose explorers have the greatest possible nerve. */
const PER_YEAR = 0.3
/** Open water longer than this share of the planet's radius counts as crossing an ocean. */
const OCEAN = 0.35

export const explorationState = (w: World): NonNullable<World['exploration']> => (w.exploration ??= { nextId: 1, parties: [], firsts: {} })

// ───────── departure
/** In their local spring, people whose choice is to explore gather into parties, at most one out per settlement. */
export function launchExpeditions(ctx: SimContext): void {
  if (ctx.season !== 0 && ctx.season !== 2) return
  const { w } = ctx
  const { action, dead, settlement, count } = w.people
  const willing = new Map<number, number[]>()
  for (let r = 0; r < count; r++) {
    if (action[r] !== EXPLORE || dead[r]) continue
    const rows = willing.get(settlement[r]!)
    if (rows) rows.push(r)
    else willing.set(settlement[r]!, [r])
  }
  if (willing.size === 0) return
  const out = new Set(w.exploration?.parties.map((x) => x.settlementId))
  for (const s of ctx.settlements()) {
    if ((w.planet.grid.lat[s.cell]! >= 0) !== (ctx.season === 0) || out.has(s.id)) continue
    const rows = willing.get(s.id)
    if (rows) tryLaunch(ctx, s, rows)
  }
}

const skillOf = (w: World, r: number, k: number): number => w.people.skills[r * N_SKILLS + k]! / 255
const fieldcraft = (w: World, r: number, sea: boolean): number => (sea ? skillOf(w, r, SEAFARING) : Math.max(skillOf(w, r, FORAGING), skillOf(w, r, HUNTING)))
/** Curiosity, appetite for risk and ambition, 0..1. */
const nerve = (w: World, r: number): number => (w.people.person(r, CURIOSITY) + w.people.person(r, RISK) + w.people.person(r, AMBITION)) / 765

export function fitToTravel(w: World, r: number): boolean {
  const p = w.people
  const age = p.ageYears(r, w.tick)
  return !p.dead[r] && age >= 15 && age < 58 && p.health[r]! > 0.55 && p.army[r] === 0 && p.dueTick[r]! < 0 && p.infection[r] === 0 && (p.flags[r]! & (FLAG.leader | FLAG.captive)) === 0 && !isAloft(w, p.id[r]!)
}

function tryLaunch(ctx: SimContext, s: Settlement, willing: number[]): void {
  const { w } = ctx
  const fit = willing.filter((r) => fitToTravel(w, r))
  if (fit.length === 0) return
  const merit = (r: number): number => nerve(w, r) + 0.5 * skillOf(w, r, LEADERSHIP) + 0.7 * Math.max(fieldcraft(w, r, true), fieldcraft(w, r, false))
  const leader = fit.reduce((a, b) => (merit(b) > merit(a) ? b : a))
  const hungry = s.foodSecurity < 0.85
  const rng = ctx.rng(`expedition:${s.id}`)
  if (!rng.chance(rateToChance(PER_YEAR * nerve(w, leader) * (hungry ? 1.6 : 1) * w.config.rates.discovery, 1))) return
  const map = w.maps.get(mapOf(w, s))
  if (!map) return

  const craft = chooseCraft(w, rng, s, leader)
  const around = craft.mode === 'sea' && craft.reachKm >= 1000 && hasTech(s, 'cartography') && !w.exploration?.firsts[`circumnavigation:${map.id}`]
    && w.people.person(leader, AMBITION) >= 150 && rng.chance(0.15) ? roundTheWorld(w, rng, s.cell) : null
  const trail = around ?? planTrail(w, rng, map, craft, s, leader)
  if (trail && trail.cells.length >= 2) depart(ctx, s, map, craft, trail, leader, fit, around !== null)
}

function chooseCraft(w: World, rng: Rng, s: Settlement, leader: number): Craft {
  const air = airCraft(s)
  if (air) return air
  const boat = isCoastal(w.planet, s.cell) ? seaCraft(s) : null
  const lure = boat ? 0.25 + fieldcraft(w, leader, true) - fieldcraft(w, leader, false) + boat.reachKm / 2000 : 0
  return boat && rng.chance(clamp(lure, 0.05, 0.9)) ? boat : landCraft(s)
}

/** How far they mean to go one way: skill and nerve on land, mostly the ship at sea. */
function planTrail(w: World, rng: Rng, map: KnowledgeMap, craft: Craft, s: Settlement, leader: number): Trail | null {
  const skill = fieldcraft(w, leader, craft.mode === 'sea')
  const range = craft.mode === 'air' ? 4000
    : craft.mode === 'sea' ? Math.min(2.8 * w.planet.radiusKm, 3 * craft.reachKm * (0.5 + 0.7 * skill))
    : (160 + 260 * skill + 160 * nerve(w, leader)) * Math.sqrt(clamp(s.mods[LAND_TRAVEL]!, 0.5, 8))
  // Most turn back within their means; about one in eight pushes on for a great journey.
  const meant = range * (rng.chance(0.12) ? 2.5 : rng.range(0.6, 1.2))
  const target = frontier(w, rng, map, s.cell, meant, craft.mode)
  return target < 0 ? null : travel(w, rng, map, craft, s.cell, target, meant)
}

/** The leader, other willing explorers, then the hardiest adults who will risk it. Leader first. */
function gatherCrew(ctx: SimContext, s: Settlement, leader: number, willing: number[], size: number): number[] {
  const { w } = ctx
  const p = w.people
  const crew = [leader, ...willing.filter((r) => r !== leader)].slice(0, size)
  if (crew.length < size) {
    const drive = (r: number): number => p.person(r, RISK) + (HARDY.has(p.occupation[r]!) ? 60 : 0)
    const others = ctx.residents(s.id).filter((r) => !crew.includes(r) && drive(r) >= 130 && fitToTravel(w, r))
    crew.push(...others.sort((a, b) => drive(b) - drive(a) || p.id[a]! - p.id[b]!).slice(0, size - crew.length))
  }
  return crew
}

function depart(ctx: SimContext, s: Settlement, map: KnowledgeMap, craft: Craft, trail: Trail, leader: number, willing: number[], around: boolean): void {
  const { w } = ctx
  const p = w.people
  const sea = craft.mode === 'sea'
  const wanted = around ? 24 : !sea ? 2 + Math.round(3 * skillOf(w, leader, LEADERSHIP)) : craft.quality < 0.5 ? 4 : craft.quality < 1 ? 8 : 16
  const crew = gatherCrew(ctx, s, leader, willing, Math.min(wanted, Math.floor(s.population * 0.08)))
  if (crew.length < (sea ? 3 : 2)) return

  const seasonsFor = (distance: number): number => Math.max(1, Math.ceil(distance / (craft.kmPerDay * DAYS_PER_SEASON)))
  const need = crew.length * seasonsFor(around ? trail.km : 2 * trail.km)
  const spare = Math.max(0, s.stock[FOOD]! - 0.5 * s.population) * 0.5
  if (around && spare < 0.6 * need) return
  const supplies = clamp(takeStock(ctx, s, 'food', Math.min(need, spare)) / need, 0, 1)
  // People live off the land better than off the sea; a party short of food turns back sooner.
  const fed = sea ? 0.3 + 0.7 * supplies : 0.6 + 0.4 * supplies
  const path = around || fed >= 0.7 ? trail.cells : trail.cells.slice(0, Math.max(2, Math.round((trail.cells.length * fed) / 0.7)))
  const length = path.length * cellSizeKm(w.planet)
  const seasons = seasonsFor(around ? length : 2 * length)

  const name = p.fullName(leader)
  const motive = why(ctx, s, map, leader, name, around)
  const members = crew.map((r) => p.id[r]!)
  let causes = motive.causes
  if (around || (sea && length > 400) || craft.mode === 'air') {
    const id = emitNew(ctx, {
      type: 'exploration', importance: around ? 2 : 1,
      title: around ? `${name} set out from ${s.name} to sail around the world` : `${name} ${sea ? `sailed from ${s.name} into unknown waters` : `flew from ${s.name} over unknown country`}`,
      description: `${crew.length} people left ${s.name} under ${name}${around ? `, meaning to come home from the other side after about ${km(length)}` : `, heading ${direction(w.planet, s.cell, path[path.length - 1]!)}`}. They carried ${Math.round(supplies * 100)} percent of the food they would need.`,
      cause: capital(motive.cause), causes, cell: s.cell, people: members.slice(0, 12), settlements: [s.id], civs: [s.civId],
      data: { members: crew.length, seasons }, key: `departure:${map.id}`, keyYears: 15,
    })
    if (id) causes = [id]
  }
  const st = explorationState(w)
  const party: Expedition = {
    id: st.nextId++, leaderId: p.id[leader]!, members, settlementId: s.id, purpose: motive.purpose, mode: craft.mode, departTick: ctx.tick, returnTick: ctx.tick + seasons,
    path, supplies, quality: craft.quality, leaderName: name, cause: motive.cause, causes,
  }
  st.parties.push(party)
  ctx.schedule(party.returnTick, RETURN, { id: party.id })
}

const ORES = ['copper', 'tin', 'iron', 'gold', 'coal'] as const
/** The leader's reason, taken from the settlement's real situation and the leader's own character. */
function why(ctx: SimContext, s: Settlement, map: KnowledgeMap, leader: number, name: string, around: boolean): Pick<Expedition, 'purpose' | 'cause' | 'causes'> {
  const { w } = ctx
  if (around) return { purpose: 'circumnavigation', causes: [], cause: `${name} had ships, charts and stars to steer by, and wanted to prove that the world can be sailed right round` }
  if (s.foodSecurity < 0.85) {
    const hardship = ctx.signals.hardship.get(s.id)
    return { purpose: 'land', causes: hardship ? [hardship] : [], cause: `${s.name} had only ${Math.round(s.foodSecurity * 100)} percent of the food it needed for the year, and ${name} went to look for better land` }
  }
  if (hasTech(s, 'copper_working') && w.people.person(leader, AMBITION) >= w.people.person(leader, CURIOSITY)) {
    const missing = ORES.find((kind) => recognises(s, kind) && !w.planet.deposits.find((d) => d.kind === kind && knowsDeposit(w, map.id, d.id)))
    if (missing) return { purpose: 'riches', causes: [], cause: `the smiths of ${s.name} knew of no ${missing} within reach, and ${name} went to find some` }
  }
  if (skillOf(w, leader, TRADING) > 0.5) {
    const n = map.met?.length ?? 0
    return { purpose: 'peoples', causes: [], cause: `${name} wanted new people to trade with; ${s.name} knew ${n === 0 ? 'nobody but its own kin' : n === 1 ? 'one other people' : `${n} other peoples`}` }
  }
  return { purpose: 'wonder', causes: [], cause: `${name} wanted to see what lay beyond the ${num(map.count * cellAreaKm2(w.planet))} square km that ${s.name} knew` }
}

// ───────── peril
interface Peril {
  risk: number
  cell: number
  death: DeathCause
  /** What ended a whole party, and what befell those who died while others got home. */
  words: string
  mishap: string
  eventId: number
}

/** Adds up the danger along the way and picks where it would strike: the more dangerous a stretch, the likelier. */
function assess(ctx: SimContext, rng: Rng, party: Expedition, skill: number): Peril {
  const { w } = ctx
  const p = w.planet
  const storms = new Map<number, { kind: string; eventId: number }>()
  for (const h of w.hazards) {
    if (h.kind === 'drought' || h.kind === 'locusts' || h.kind === 'blight') continue
    for (const c of h.cells) storms.set(c, h)
  }
  let sum = 0, cell = party.path[0]!
  for (const c of party.path) {
    let d = party.mode === 'air' ? 0.2 : p.water[c] !== 0 ? (Math.abs(p.grid.lat[c]!) > 0.7 ? 2 : 1.4) / party.quality : DANGER[p.biome[c]!]! + (p.tempMean[c]! < -800 ? 1 : 0)
    if (storms.has(c)) d *= 6
    sum += d
    if (rng.chance(d / sum)) cell = c
  }
  const legs = party.purpose === 'circumnavigation' ? 1 : 2
  const risk = sum * legs * cellSizeKm(p) * 0.00005 * (1.5 - skill) * (1 + 1.2 * (1 - party.supplies)) * w.config.rates.mortality
  return { risk, cell, ...fate(w, party, cell, storms.get(cell)) }
}

function fate(w: World, party: Expedition, cell: number, storm: { kind: string; eventId: number } | undefined): Pick<Peril, 'death' | 'words' | 'mishap' | 'eventId'> {
  const p = w.planet
  const wet = p.water[cell] !== 0
  if (storm) {
    const death: DeathCause = wet ? 'drowning' : storm.kind === 'eruption' || storm.kind === 'wildfire' || storm.kind === 'flood' || storm.kind === 'earthquake' ? storm.kind : storm.kind === 'coldwave' ? 'exposure' : storm.kind === 'heatwave' ? 'heat' : 'storm'
    const what = storm.kind === 'coldwave' ? 'the great cold' : storm.kind === 'heatwave' ? 'the great heat' : `the ${storm.kind}`
    return { death, words: `${what} caught them on the way`, mishap: `caught by ${what}`, eventId: storm.eventId }
  }
  const of = (death: DeathCause, words: string, mishap: string): ReturnType<typeof fate> => ({ death, words, mishap, eventId: 0 })
  if (party.mode === 'air') return of('accident', 'their aircraft came down', 'killed in a hard landing')
  if (wet) return of('drowning', party.quality < 0.5 ? 'their rafts broke up on open water' : party.quality < 1 ? 'their boat was swamped' : 'their ship went down', 'swept overboard')
  if (party.supplies < 0.25 && party.returnTick - party.departTick >= 2) return of('starvation', 'their food ran out', 'starved when the food ran short')
  const danger = DANGER[p.biome[cell]!]!
  if (p.tempMean[cell]! < -300) return of('exposure', 'they froze on the way', 'frozen on the march')
  if (danger === 3 && altitude(p, cell) < 1500) return of('thirst', 'they ran out of water', 'dead of thirst')
  return danger >= 3 ? of('accident', 'they fell in the mountains', 'fallen in the mountains') : of('accident', 'they came to grief in wild country', 'hurt in wild country, too far from help')
}

// ───────── return
interface Finds { newCells: number; named: string[]; ores: Deposit[]; land: string; met: Settlement[]; ocean: { km: number; name: string } | null }

export function onReturn(ctx: SimContext, payload: Record<string, unknown>): void {
  const { w } = ctx
  const p = w.people
  const parties = w.exploration?.parties ?? []
  const at = parties.findIndex((x) => x.id === payload['id'])
  if (at < 0) return
  const party = parties.splice(at, 1)[0]!
  const rows = party.members.map((id) => p.row(id)).filter((r) => r >= 0 && !p.dead[r])
  const home = rows.length > 0 ? w.settlements.get(p.settlement[rows[0]!]!) : undefined
  if (!home || home.endedTick >= 0) return

  const rng = ctx.rng(`return:${party.id}`)
  const peril = assess(ctx, rng, party, fieldcraft(w, rows[0]!, party.mode === 'sea'))
  const allLost = rng.chance(1 - exp(-peril.risk * (party.mode === 'land' ? 0.15 : 0.6)))
  const lost = rows.filter((r) => allLost || rng.chance(1 - exp(-0.6 * peril.risk * (1.6 - p.health[r]!))))
  if (lost.length === rows.length) return recordLoss(ctx, party, home, peril, lost)

  const back = rows.filter((r) => !lost.includes(r))
  const finds = bringHome(ctx, party, home, rng)
  const eventId = recordReturn(ctx, party, home, peril, finds, back, lost)
  const causes = eventId ? [eventId] : party.causes
  const others = party.members.length - 1
  for (const other of finds.met) meet(ctx, home, other, `${party.leaderName} and ${others === 1 ? 'a companion' : `${others} companions`} from ${home.name} reached ${other.name}`, causes, [party.leaderId])
  for (const r of lost) ctx.kill(r, peril.death, { causes: [...causes, peril.eventId], detail: `${peril.death} on the expedition of ${party.leaderName}, ${peril.mishap}` })
  reward(ctx, party, finds, back, eventId, lost.length)
}

const placeOf = (w: World, home: Settlement, cell: number): string => {
  const mark = landmark(w, cell, 250)
  return `${mark ? `near ${mark}, ` : ''}${relativeTo(w, home, cell)}`
}
const span = (ticks: number): string => (ticks < 4 ? (ticks === 1 ? 'one season' : `${ticks} seasons`) : ticks < 6 ? 'a year' : `${Math.round((ticks / 4) * 10) / 10} years`)

function recordLoss(ctx: SimContext, party: Expedition, home: Settlement, peril: Peril, lost: number[]): void {
  const { w } = ctx
  const p = w.people
  const names = lost.slice(0, 4).map((r) => p.fullName(r))
  const id = ctx.emit({
    type: 'exploration', importance: lost.length >= 8 ? 2 : 1, title: `The expedition of ${party.leaderName} never came back to ${home.name}`,
    description: `${lost.length === party.members.length ? `All ${lost.length} members` : lost.length === 1 ? 'The last member' : `The last ${lost.length} members`} died ${placeOf(w, home, peril.cell)}: ${peril.words}. The dead: ${list(lost.length > 4 ? [...names, `${lost.length - 4} more`] : names)}. Nothing they saw was ever reported.`,
    cause: `${capital(peril.words)}. They had left because ${party.cause}`, causes: [...party.causes, peril.eventId], cell: peril.cell,
    people: lost.slice(0, 24).map((r) => p.id[r]!), settlements: [home.id], civs: [home.civId], consequences: [`${home.name} lost ${lost.length} of its hardiest people`],
    data: { lost: lost.length, km: Math.round(party.path.length * cellSizeKm(w.planet)) },
  })
  for (const r of lost) ctx.kill(r, peril.death, { causes: [id], detail: `${peril.death} on the expedition of ${party.leaderName}: ${peril.words}` })
}

/** Everything the survivors saw goes onto the map of the people they return to. */
function bringHome(ctx: SimContext, party: Expedition, home: Settlement, rng: Rng): Finds {
  const { w } = ctx
  const p = w.planet, mapId = mapOf(w, home)
  const crossing = longestCrossing(p, home.cell, party.path)
  const newShore = crossing.landfall >= 0 && !knows(w, mapId, crossing.landfall)
  const near = alongside(p, party.path)
  const unseen = party.path.filter((c) => isLand(p, c) && !knows(w, mapId, c))
  let newCells = 0
  for (const c of party.path) newCells += reveal(w, mapId, c, party.mode === 'air' ? 3 : altitude(p, c) > 1500 ? 2 : 1)
  const named = nameFeatures(ctx, mapId, home, near).map(phrase)
  const ores = prospect(w, p.deposits.filter((d) => d.remaining > 0 && near.has(d.cell)), home, rng, party.purpose === 'riches' ? 0.9 : 0.5)

  // Compare a dozen new places with home as a site to live.
  let land = '', best = siteScore(w, home.cell, home.known) + 0.12
  for (let i = 0; i < unseen.length; i += Math.max(1, Math.ceil(unseen.length / 12))) {
    const score = siteScore(w, unseen[i]!, home.known)
    if (score > best) { best = score; land = `richer land than their own ${whereFrom(w, home.cell, unseen[i]!)} of home` }
  }
  const met: Settlement[] = []
  for (const c of near) {
    const other = w.settlements.get(p.settlementAt[c]!)
    if (other && other.endedTick < 0 && strangers(w, home, other) && !met.some((x) => x.cultureId === other.cultureId && x.civId === other.civId)) met.push(other)
  }
  const ocean = crossing.km >= OCEAN * p.radiusKm && newShore ? { km: crossing.km, name: landmark(w, crossing.middle, p.radiusKm, ['ocean', 'sea']) || 'the open ocean' } : null
  return { newCells, named, ores, land, met, ocean }
}

/** Common stone and clay are useful but no news. */
const newsworthy = (d: Deposit): boolean => d.kind !== 'stone' && d.kind !== 'clay'

function recordReturn(ctx: SimContext, party: Expedition, home: Settlement, peril: Peril, f: Finds, back: number[], lost: number[]): number {
  const { w } = ctx
  const p = w.people, st = explorationState(w), mapId = mapOf(w, home)
  const around = party.purpose === 'circumnavigation'
  const feat = around ? 'circumnavigation' : f.ocean ? 'ocean' : ''
  const ores = [...new Set(f.ores.filter(newsworthy).map((d) => RESOURCE_NAMES[d.kind]))]
  const news = [...f.named.slice(0, 3), ...ores.slice(0, 2), ...(f.land ? [f.land] : [])]
  if (!feat && news.length === 0) return 0
  const worldFirst = feat !== '' && !st.firsts[feat], peopleFirst = feat !== '' && !st.firsts[`${feat}:${mapId}`]
  // The third people to do it is still history; after that it becomes an achievement of their own.
  const before = Object.keys(st.firsts).filter((k) => k.startsWith(`${feat}:`)).length
  const led = (r: number): boolean => p.id[r] === party.leaderId
  const leader = !back.some(led) ? `The companions of ${party.leaderName}` : party.leaderName
  const distance = party.path.length * cellSizeKm(w.planet)
  const people = w.cultures.get(home.cultureId)?.name ?? home.name
  const title = around ? `${leader} sailed around the world` : f.ocean ? `${leader} crossed ${f.ocean.name}` : `${leader} came back to ${home.name} with word of ${news[0]!}`
  const far = party.path.reduce((a, b) => (distanceKm(w.planet, home.cell, b) > distanceKm(w.planet, home.cell, a) ? b : a))
  const text = [
    around ? `${party.members.length} people left ${home.name} and ${back.length} came home from the other side after ${km(distance)} and ${span(party.returnTick - party.departTick)}.`
      : `The party of ${party.members.length} was gone ${span(party.returnTick - party.departTick)} and got as far as ${relativeTo(w, home, far)}.`,
    ...(f.ocean ? [`They spent ${km(f.ocean.km)} out of sight of land before a shore none of their people had seen.`] : []),
    ...(news.length > 0 ? [`They reported ${list(news)}.`] : []),
    ...(lost.length > 0 ? [`${lost.length} of them died on the way${lost.some(led) ? `, ${party.leaderName} among them` : ''}: ${peril.mishap}.`] : []),
  ]
  const id = emitNew(ctx, {
    type: 'exploration', importance: worldFirst ? 4 : peopleFirst ? (before < 3 ? 3 : 2) : 1, title, description: text.join(' '),
    cause: capital(party.cause), causes: party.causes, cell: far, people: party.members.slice(0, 24), settlements: [home.id], civs: [home.civId],
    consequences: [
      ...(worldFirst ? [around ? 'For the first time people knew the size of their world from having gone round it' : 'It was the first ocean crossing in the history of this world'] : []),
      `The ${people} of ${home.name} now know ${num(f.newCells * cellAreaKm2(w.planet))} square km more than before`,
      ...f.ores.filter(newsworthy).slice(0, 2).map((d) => `${capital(RESOURCE_NAMES[d.kind])} can be dug ${relativeTo(w, home, d.cell)}`),
    ],
    data: { km: Math.round(distance), newCells: f.newCells, members: party.members.length, lost: lost.length, seasons: party.returnTick - party.departTick },
    // Feats always enter history; ordinary finds of one people at most once in twelve years.
    ...(worldFirst || peopleFirst ? {} : { key: `exploration:${mapId}`, keyYears: 12 }),
  })
  if (feat && id) {
    st.firsts[feat] ??= id
    st.firsts[`${feat}:${mapId}`] ??= id
  }
  return id
}

/** Survivors are remembered for what they found, and remember it themselves. */
function reward(ctx: SimContext, party: Expedition, f: Finds, back: number[], eventId: number, lost: number): void {
  const p = ctx.w.people
  const feat = party.purpose === 'circumnavigation' ? 10 : f.ocean ? 5 : 0
  const renown = 0.2 + f.newCells / 200 + 0.3 * f.named.length + 0.3 * f.ores.length + f.met.length + feat
  for (const r of back) {
    const led = p.id[r] === party.leaderId
    p.fame[r]! += led ? renown : 0.25 * renown
    p.remember(r, 'journey', Math.min(95, 35 + 8 * renown - 6 * lost), ctx.tick, eventId)
    if (!led && p.isAlive(party.leaderId)) p.relate(r, party.leaderId, 'friend', 12)
  }
}
