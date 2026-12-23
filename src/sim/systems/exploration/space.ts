/**
 * Space flight. A town with a spaceport spends real goods on rockets: satellites, crews of named residents, and a station
 * that lives on what its home sends up. Rockets fail, most of all the first ones, and then the people aboard die.
 */
import { BUILDINGS, FLAG, GOODS, N_SKILLS, OCCUPATIONS, PERSONALITY, SKILLS, TECH_INDEX, TECH_WORDS } from '../../constants.ts'
import type { Good, Tech } from '../../constants.ts'
import { bitCount, bitEach, bitHas, bitSet } from '../../core/bitset.ts'
import { clamp, clamp01 } from '../../core/dmath.ts'
import type { Rng } from '../../core/rng.ts'
import type { Settlement, SimContext, SpaceProgramme, Station, World } from '../../types.ts'
import { adjustOpinion, relationOf } from '../diplomacy.ts'
import { takeStock } from '../economy.ts'
import { placeName } from '../language.ts'
import { swayLegitimacy } from '../politics.ts'
import { nounOf, TECH_DEFS } from '../techdefs.ts'
import { shelf } from '../techlearn.ts'
import { hasTech, refreshMods } from '../technology.ts'
import { introduce } from '../techrecord.ts'
import { WRITABLE } from '../techrules.ts'
import { explorationState, fitToTravel } from './expeditions.ts'
import { capital, list } from './finds.ts'

const PORT = BUILDINGS.indexOf('spaceport'), ENERGY = GOODS.indexOf('energy')
const [ENGINEERING, SCHOLARSHIP, LEADERSHIP] = (['engineering', 'scholarship', 'leadership'] as const).map((k) => SKILLS.indexOf(k)) as [number, number, number]
const [CURIOSITY, RISK] = (['curiosity', 'risk_tolerance'] as const).map((t) => PERSONALITY.indexOf(t)) as [number, number]
const TRAINED = new Set((['engineer', 'scholar', 'explorer'] as const).map((o) => OCCUPATIONS.indexOf(o)))

type Bill = Partial<Record<Good, number>>
const WORD: Partial<Record<Good, string>> = { machines: 'machines', electronics: 'sets of electronics', iron: 'loads of iron', medicine: 'doses of medicine' }
/** Goods that go up, or burn up, with each kind of rocket. Energy makes the fuel on the spot and cannot be stored, so a town without power launches nothing. */
const SATELLITE: Bill = { machines: 6, electronics: 10, iron: 8 }
const CREWED: Bill = { machines: 14, electronics: 16, iron: 20 }
const MODULE: Bill = { machines: 40, electronics: 45, iron: 40, medicine: 4 }
const SUPPLY: Bill = { machines: 3, electronics: 4, iron: 4, medicine: 1 }
/** Chance that a rocket of an unpractised people is lost: with a satellite, with a crew on the way up and down again, with a station's first parts, with supplies. */
const HAZARD = { satellite: 0.22, crewed: 0.1, module: 0.13, supply: 0.06, descent: 0.03 }
/** Satellites a people wants overhead, and the seasons one works for. */
const FLEET = 3, WORKING_LIFE: [number, number] = [28, 56]
/** Seasons of stores aboard at first and at most, and how many one rocket brings. */
const FIRST_STORES = 3, MOST_STORES = 4, DELIVERY = 2
/** A crew is relieved after a year. After three without relief it comes home. */
const TURN = 4, LONGEST_TURN = 12
/** Crews that must have come back before anyone stays up. */
const PROVEN = 2

const ordinal = (n: number): string => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`
const billText = (bill: Bill): string => list((Object.entries(bill) as [Good, number][]).map(([g, n]) => `${n} ${WORD[g] ?? g}`))
const stock = (s: Settlement, g: Good): number => s.stock[GOODS.indexOf(g)]!
/** The good a town has too little of, keeping back as much as the rocket takes, or null when it can pay. */
const lacking = (s: Settlement, bill: Bill): Good | null => (Object.entries(bill) as [Good, number][]).find(([g, n]) => stock(s, g) < 2 * n)?.[0] ?? null
function pay(ctx: SimContext, s: Settlement, bill: Bill): void { for (const [g, n] of Object.entries(bill) as [Good, number][]) takeStock(ctx, s, g, n) }
const firstOf = (w: World, tech: Tech): number => w.tech.first[TECH_INDEX[tech]]?.eventId ?? 0
const realmOf = (w: World, s: Settlement): string => w.civs.get(s.civId)?.name ?? s.name
/** 0..1 strength of the realm's space agency. */
const agencyOf = (w: World, s: Settlement): number => w.civs.get(s.civId)?.institutions.find((i) => i.kind === 'space_agency')?.strength ?? 0

/** Why nothing can leave a spaceport now, with the events behind it, or null. */
function obstacle(ctx: SimContext, s: Settlement | undefined): { why: string; causes: number[] } | null {
  if (!s || s.endedTick >= 0) return { why: `${s?.name ?? 'Its home'} was no more`, causes: [] }
  const hardship = ctx.signals.hardship.get(s.id) ?? 0
  if (!s.buildings[PORT]) return { why: `the spaceport of ${s.name} had fallen into ruin`, causes: [hardship] }
  if (s.besiegedBy) return { why: `${s.name} was under siege`, causes: [ctx.w.wars.get(s.besiegedBy)?.eventId ?? 0] }
  if (s.occupierId && s.occupierId !== s.civId) return { why: `foreign troops held ${s.name}`, causes: [hardship] }
  if (s.produced[ENERGY]! < 0.2 * s.population) return { why: `${s.name} had no power to make rocket fuel`, causes: [hardship] }
  return null
}

/** Chance that a rocket is lost. Practice, the ten best engineers of the town and an agency lower it, strong gravity raises it. */
function danger(ctx: SimContext, x: SpaceProgramme, s: Settlement, base: number): number {
  const { w } = ctx, p = w.people
  const best = ctx.residents(s.id).map((r) => p.skills[r * N_SKILLS + ENGINEERING]!).sort((a, b) => b - a).slice(0, 10)
  const skill = best.reduce((a, b) => a + b, 0) / 2550
  return clamp01(base * (0.3 + 0.7 / (1 + x.launches / 6)) * (1.5 - skill) * clamp((w.rules.gravity / 9.81) ** 2, 0.4, 3) * (1 - 0.3 * agencyOf(w, s)))
}

// ───────── a year at the spaceports
/** Once a year each town with a spaceport decides what to launch, if anything. */
export function flyRockets(ctx: SimContext): void {
  const { w } = ctx
  for (const s of ctx.settlements()) if (s.buildings[PORT]) programmeOf(ctx, s)
  const st = w.exploration
  if (!st?.space) return
  for (const x of st.space) {
    x.satellites = x.satellites.filter((end) => end > ctx.tick)
    const s = w.settlements.get(x.homeId)
    if (x.station && s) keepArchive(ctx, x, x.station, s)
    if (!s || obstacle(ctx, s) || s.foodSecurity < 0.85 || w.hazards.find((h) => h.cells.includes(s.cell) && h.severity > 0.4)) continue
    plan(ctx, x, s, ctx.rng(`space:year:${s.id}`))
  }
  st.space = st.space.filter((x) => x.station || (w.settlements.get(x.homeId)?.endedTick ?? 0) < 0)
}

function programmeOf(ctx: SimContext, s: Settlement): SpaceProgramme {
  const all = (explorationState(ctx.w).space ??= [])
  let x = all.find((o) => o.homeId === s.id)
  if (!x) {
    const built = ctx.w.history.recent.findLast((e) => e.data['building'] === 'spaceport' && e.settlements.includes(s.id))
    all.push(x = { homeId: s.id, portEventId: built?.id ?? 0, satelliteEventId: 0, accidentEventId: 0, launches: 0, flights: 0, lost: 0, satellites: [], groundedUntil: 0, station: null })
  }
  return x
}

/** Relief for a station when it is due, and one launch of the town's own choice: eyes in the sky first, then people. */
function plan(ctx: SimContext, x: SpaceProgramme, s: Settlement, rng: Rng): void {
  const { w } = ctx
  const leader = w.people.row(w.civs.get(s.civId)?.leaderId ?? 0)
  const drive = clamp01(0.25 + 0.4 * agencyOf(w, s) + 0.3 * (leader >= 0 ? w.people.person(leader, CURIOSITY) / 255 : 0.5))
  const grounded = ctx.tick < x.groundedUntil, pilots = hasTech(s, 'space_flight') && !grounded
  if (x.station && pilots && ctx.tick - x.station.crewSince >= TURN && !lacking(s, CREWED)) relieve(ctx, x, x.station, s, rng)
  if (hasTech(s, 'satellites') && x.satellites.length < FLEET && !lacking(s, SATELLITE) && (x.satellites.length === 0 || rng.chance(drive))) return orbit(ctx, x, s, rng)
  if (!pilots || x.station || !rng.chance(drive)) return
  if (hasTech(s, 'offworld_habitat') && x.flights >= PROVEN && !lacking(s, MODULE)) return build(ctx, x, s, rng)
  if (!lacking(s, CREWED)) fly(ctx, x, s, rng)
}

const SILENT = ['The second stage did not light', 'The guidance failed and the rocket had to be blown up over open country', 'An engine burned through its wall in the third minute'] as const
/** A rocket without people aboard. */
function orbit(ctx: SimContext, x: SpaceProgramme, s: Settlement, rng: Rng): void {
  const { w } = ctx, st = explorationState(w), realm = realmOf(w, s), left = x.satellites.length
  pay(ctx, s, SATELLITE)
  x.launches++
  const need = `${s.name} had a spaceport and people who could build satellites, and ${left === 0 ? 'none of its own was working' : `only ${left} of its own ${left === 1 ? 'was' : 'were'} still working`}`
  const causes = [x.portEventId, firstOf(w, 'satellites')]
  if (rng.chance(danger(ctx, x, s, HAZARD.satellite))) {
    const fault = rng.pick(SILENT)
    ctx.emit({
      type: 'space', importance: 1, title: `A rocket from ${s.name} was lost with its satellite`, description: `${fault}. ${capital(billText(SATELLITE))} from the stores of ${s.name} were gone with it. Nobody was hurt.`,
      cause: `${fault}, on launch number ${x.launches} from ${s.name}. ${need}`, causes, cell: s.cell, settlements: [s.id], civs: [s.civId], data: { launches: x.launches }, key: `space:lost:${s.id}`, keyYears: 6,
    })
    return
  }
  const world = !st.firsts['satellite'] && !st.firsts['orbit'], own = x.satelliteEventId === 0
  x.satellites.push(ctx.tick + rng.int(WORKING_LIFE[0], WORKING_LIFE[1]))
  const id = ctx.emit({
    type: 'space', importance: world ? 4 : own ? 2 : 1, title: world ? `${realm} put the first satellite into orbit` : own ? `${realm} put its first satellite into orbit` : `Another satellite rose from ${s.name}`,
    description: `The rocket took ${billText(SATELLITE)} from the stores of ${s.name}. ${x.satellites.length === 1 ? 'One satellite of theirs is' : `${x.satellites.length} satellites of theirs are`} now at work.`,
    cause: need, causes, cell: s.cell, settlements: [s.id], civs: [s.civId], consequences: [`Its pictures show ${realm} the whole planet and the storms on their way`],
    data: { launches: x.launches, satellites: x.satellites.length }, ...(world || own ? {} : { key: `space:satellite:${s.id}`, keyYears: 15 }),
  })
  if (world) st.firsts['satellite'] = id
  if (id) x.satelliteEventId = id
}

// ───────── people
/** Healthy grown residents who can read and are free to go: engineers and scholars with the nerve for it above all, and a share of luck, so that many get their turn. */
function chooseCrew(ctx: SimContext, s: Settlement, size: number, rng: Rng): number[] {
  const { w } = ctx, p = w.people
  const out = new Set(w.exploration?.parties.flatMap((x) => x.members))
  const merit = (r: number): number => {
    const k = r * N_SKILLS
    return p.skills[k + ENGINEERING]! + 0.8 * p.skills[k + SCHOLARSHIP]! + 0.3 * p.skills[k + LEADERSHIP]! + 0.3 * (p.person(r, CURIOSITY) + p.person(r, RISK)) + (TRAINED.has(p.occupation[r]!) ? 60 : 0) + 150 * rng.next()
  }
  return ctx.residents(s.id)
    .filter((r) => fitToTravel(w, r) && p.ageYears(r, ctx.tick) >= 22 && p.health[r]! > 0.7 && (p.flags[r]! & FLAG.literate) !== 0 && !out.has(p.id[r]!))
    .map((r) => ({ r, m: merit(r) })).sort((a, b) => b.m - a.m || p.id[a.r]! - p.id[b.r]!).slice(0, size).map((x) => x.r)
}
const namesOf = (w: World, rows: readonly number[]): string => list(rows.map((r) => w.people.fullName(r)))
const idsOf = (w: World, rows: readonly number[]): number[] => rows.map((r) => w.people.id[r]!)

/** What moved them, from the state of their world: a rival who was there first, an agency, or the commander. */
function motive(ctx: SimContext, x: SpaceProgramme, s: Settlement, commander: number): { cause: string; causes: number[] } {
  const { w } = ctx, st = explorationState(w), realm = realmOf(w, s)
  const causes = [x.portEventId, firstOf(w, 'space_flight')]
  if (x.accidentEventId) return { cause: `${s.name} had found out why its last crew died and mended the fault`, causes: [x.accidentEventId, ...causes] }
  const rival = st.space?.find((o) => {
    const civ = w.settlements.get(o.homeId)?.civId ?? 0
    return o !== x && o.flights > 0 && civ !== 0 && civ !== s.civId && (relationOf(w, civ, s.civId)?.tension ?? 0) > 30
  })
  if (rival && x.flights === 0) return { cause: `${realmOf(w, w.settlements.must(rival.homeId))} had already sent people into space, and ${realm} would not be left behind`, causes: [st.firsts['crewed'] ?? 0, ...causes] }
  const agency = w.civs.get(s.civId)?.institutions.find((i) => i.kind === 'space_agency')
  if (agency) return { cause: `The ${agency.name} had trained a crew, and the stores of ${s.name} could spare a rocket`, causes }
  return { cause: `${s.name} had a spaceport and goods to spare, and ${w.people.fullName(commander)} asked to go`, causes }
}

const ASCENT = ['A fuel line burst in the second minute of the climb', 'An engine shook itself loose before the rocket had left the air', 'A seal gave way and the fire reached the tanks'] as const
const DESCENT = ['The shield against the heat broke up on the way down', 'The parachutes tangled and the capsule struck the ground', 'A valve stuck open and the cabin lost its air before the descent'] as const
/** A crew is dead. No other flies until the fault has been found. */
function mourn(ctx: SimContext, x: SpaceProgramme, s: Settlement, crew: number[], fault: string, rng: Rng, why: string, causes: number[]): number {
  const { w } = ctx, first = w.people.fullName(crew[0]!), others = crew.length - 1
  const pause = rng.int(6, 14)
  x.lost += crew.length
  x.groundedUntil = ctx.tick + pause
  const id = ctx.emit({
    type: 'space', importance: 3, title: `${first}${others === 0 ? '' : others === 1 ? ' and a companion' : ` and ${others} companions`} died in a rocket from ${s.name}`,
    description: `${fault}. Aboard: ${crew.map((r) => introduce(w, r)).join('; ')}. Nobody could be saved.`,
    cause: `${fault}, on launch number ${x.launches} from ${s.name}. ${capital(why)}`, causes, cell: s.cell, people: idsOf(w, crew), settlements: [s.id], civs: [s.civId],
    consequences: [`No crew will fly from ${s.name} for ${pause < 10 ? 'two' : 'three'} years`], data: { lost: crew.length, launches: x.launches },
  })
  x.accidentEventId = id
  const detail = `killed in a rocket from ${s.name}`
  for (const r of crew) ctx.kill(r, 'accident', { causes: [id], detail })
  swayLegitimacy(w, s.civId, -0.04)
  return id
}
/** Those who came back are known for it and never forget it. */
function welcome(ctx: SimContext, crew: readonly number[], fame: number, eventId: number): void {
  const p = ctx.w.people
  for (const r of crew) {
    p.fame[r]! += r === crew[0] ? fame : 0.5 * fame
    p.status[r] = Math.min(1, p.status[r]! + 0.15)
    p.remember(r, 'journey', 90, ctx.tick, eventId)
    for (const o of crew) if (o !== r) p.relate(r, p.id[o]!, 'friend', 20)
  }
}
/** Peoples in touch think better of a feat, except those who fear it. */
function applaud(ctx: SimContext, s: Settlement, eventId: number, feat: string): void {
  if (!s.civId) return
  swayLegitimacy(ctx.w, s.civId, 0.04)
  for (const other of ctx.civs()) {
    const rel = other.id === s.civId ? undefined : relationOf(ctx.w, s.civId, other.id)
    if (!rel) continue
    if (rel.atWar || rel.rivalry || rel.tension > 50) adjustOpinion(ctx, s.civId, other.id, -3, 6, feat, eventId, s.civId)
    else adjustOpinion(ctx, s.civId, other.id, 6, 0, feat, eventId)
  }
}

/** One to three people go round the planet and come down again within the season. */
function fly(ctx: SimContext, x: SpaceProgramme, s: Settlement, rng: Rng): void {
  const { w } = ctx, st = explorationState(w)
  const crew = chooseCrew(ctx, s, Math.min(3, 1 + x.flights), rng)
  if (crew.length === 0) return
  pay(ctx, s, CREWED)
  x.launches++
  const why = motive(ctx, x, s, crew[0]!)
  if (rng.chance(clamp01(danger(ctx, x, s, HAZARD.crewed) * w.config.rates.mortality))) {
    mourn(ctx, x, s, crew, rng.pick(rng.chance(0.55) ? ASCENT : DESCENT), rng, why.cause, why.causes)
    return
  }
  const world = !st.firsts['crewed'], own = x.flights === 0, realm = realmOf(w, s), name = w.people.fullName(crew[0]!)
  x.flights++
  x.accidentEventId = 0
  const id = ctx.emit({
    type: 'space', importance: world ? 5 : own ? 3 : 1, title: world ? `${name} was the first person to leave the planet` : `${name} flew into space from ${s.name}`,
    description: `Aboard: ${crew.map((r) => introduce(w, r)).join('; ')}. The capsule circled the planet and came down with everyone alive. The flight took ${billText(CREWED)} from the stores of ${s.name}. It was the ${ordinal(x.launches)} rocket to leave its spaceport.`,
    cause: why.cause, causes: why.causes, cell: s.cell, people: idsOf(w, crew), settlements: [s.id], civs: [s.civId],
    consequences: [world ? 'For the first time people saw their world from outside' : `${realm} can send people into space and bring them home`], data: { crew: crew.length, launches: x.launches },
    ...(world || own ? {} : { key: `space:crewed:${s.id}`, keyYears: 10 }),
  })
  if (world) st.firsts['crewed'] = id
  welcome(ctx, crew, world ? 15 : own ? 6 : 1.5, id)
  if (world || own) applaud(ctx, s, id, `${realm} sent people into space and brought them back`)
}

// ───────── the station
function build(ctx: SimContext, x: SpaceProgramme, s: Settlement, rng: Rng): void {
  const { w } = ctx, st = explorationState(w), realm = realmOf(w, s)
  const crew = chooseCrew(ctx, s, 3, rng)
  if (crew.length < 2) return
  pay(ctx, s, MODULE)
  x.launches++
  const causes = [firstOf(w, 'offworld_habitat'), x.portEventId], why = `${s.name} knew how to keep air, water and food in balance, and ${x.flights} crews had come back from space alive`
  if (rng.chance(clamp01(danger(ctx, x, s, HAZARD.module) * w.config.rates.mortality))) { mourn(ctx, x, s, crew, rng.pick(ASCENT), rng, why, causes); return }
  const world = !st.firsts['station'], name = placeName(w, s.languageId, rng, 'star') || `${s.name} Station`
  const id = ctx.emit({
    type: 'space', importance: world ? 5 : 3, title: world ? `${realm} built ${name}, the first home beyond the planet` : `${realm} built ${name}, a station in orbit`,
    description: `${namesOf(w, crew)} moved in. Its parts took ${billText(MODULE)} from the stores of ${s.name}, and every season a rocket has to bring air, food and spare parts.`,
    cause: why, causes, cell: s.cell, people: idsOf(w, crew), settlements: [s.id], civs: [s.civId],
    consequences: ['What its crew learns speeds up research at home', `It keeps the workings of all that ${realm} can write down, out of reach of war, fire and flood`], data: { crew: crew.length },
  })
  if (world) st.firsts['station'] = id
  x.station = { name, eventId: id, builtTick: ctx.tick, crew: idsOf(w, crew), crewSince: ctx.tick, supplies: FIRST_STORES, trouble: '', troubleCauses: [], archive: new Uint32Array(TECH_WORDS) }
  keepArchive(ctx, x, x.station, s)
  refreshMods(ctx, s, w.civs.get(s.civId))
  applaud(ctx, s, id, `${realm} settled people beyond the planet`)
}

/** Every season: the stores aboard shrink, and a rocket fills them again as long as the home town can send one. */
export function supplyStations(ctx: SimContext): void {
  const { w } = ctx
  for (const x of w.exploration?.space ?? []) {
    const st = x.station
    if (!st || st.builtTick === ctx.tick) continue
    st.crew = st.crew.filter((id) => w.people.isAlive(id))
    const s = w.settlements.get(x.homeId)
    if (st.crew.length === 0) { close(ctx, x, st, s, `Nobody aboard ${st.name} was left alive`, []); continue }
    st.supplies--
    const stop = obstacle(ctx, s), short = !stop && s ? lacking(s, SUPPLY) : null
    if (stop || !s) { st.trouble = stop!.why; st.troubleCauses = stop!.causes }
    else if (short) { st.trouble = `${s.name} had hardly any ${short} left to send`; st.troubleCauses = [ctx.signals.hardship.get(s.id) ?? 0] }
    else {
      pay(ctx, s, SUPPLY)
      x.launches++
      if (ctx.rng(`space:supply:${x.homeId}`).chance(danger(ctx, x, s, HAZARD.supply))) { st.trouble = `a supply rocket from ${s.name} was lost`; st.troubleCauses = [] }
      else { st.supplies = Math.min(MOST_STORES, st.supplies + DELIVERY); st.trouble = ''; st.troubleCauses = [] }
    }
    if (st.supplies <= 0) close(ctx, x, st, s, `Its stores ran out: ${st.trouble}`, st.troubleCauses)
    else if (ctx.tick - st.crewSince >= LONGEST_TURN) close(ctx, x, st, s, `Its crew had been up for ${Math.round((ctx.tick - st.crewSince) / 4)} years and nobody could be sent to relieve them`, [x.accidentEventId])
  }
}

/** A new crew goes up and the old one comes down in the same capsule. */
function relieve(ctx: SimContext, x: SpaceProgramme, st: Station, s: Settlement, rng: Rng): void {
  const { w } = ctx, p = w.people
  const crew = chooseCrew(ctx, s, 3, rng)
  if (crew.length < 2) return
  pay(ctx, s, CREWED)
  x.launches++
  const why = `the crew of ${st.name} had been up for ${ctx.tick - st.crewSince} seasons and had to be relieved`
  const risk = (base: number): number => clamp01(danger(ctx, x, s, base) * w.config.rates.mortality)
  if (rng.chance(risk(HAZARD.crewed - HAZARD.descent))) { mourn(ctx, x, s, crew, rng.pick(ASCENT), rng, why, [st.eventId]); return }
  const back = st.crew.map((id) => p.row(id)).filter((r) => r >= 0 && !p.dead[r])
  st.crew = idsOf(w, crew)
  st.crewSince = ctx.tick
  if (back.length > 0 && rng.chance(risk(HAZARD.descent))) { mourn(ctx, x, s, back, rng.pick(DESCENT), rng, why, [st.eventId]); return }
  x.flights++
  const mended = x.accidentEventId
  x.accidentEventId = 0
  const id = ctx.emit({
    type: 'space', importance: 1, title: `A new crew went up to ${st.name}`, description: `${namesOf(w, crew)} took over from ${namesOf(w, back)}, who came home to ${s.name} after ${ctx.tick - st.builtTick < 8 ? 'the first year' : 'a year'} beyond the planet.`,
    cause: `${capital(why)}${mended ? '. The fault that killed an earlier crew had been found and mended' : ''}`, causes: [st.eventId, mended], cell: s.cell, people: idsOf(w, [...crew, ...back]), settlements: [s.id], civs: [s.civId], data: { crew: crew.length }, key: `space:relief:${s.id}`, keyYears: 12,
  })
  welcome(ctx, back, 2, id || st.eventId)
}

/** The crew comes down with the last of its stores, and the station burns up behind it. */
function close(ctx: SimContext, x: SpaceProgramme, st: Station, s: Settlement | undefined, why: string, causes: number[]): void {
  const { w } = ctx, p = w.people, rng = ctx.rng(`space:close:${x.homeId}`)
  const back = st.crew.map((id) => p.row(id)).filter((r) => r >= 0 && !p.dead[r])
  // They come down near the place they still belong to, wherever that is by now.
  const home = back.length > 0 ? w.settlements.get(p.settlement[back[0]!]!) ?? s : s
  x.station = null
  const years = Math.max(1, Math.round((ctx.tick - st.builtTick) / 4)), realm = home ? realmOf(w, home) : 'Its people'
  const id = ctx.emit({
    type: 'space', importance: 3, title: `${st.name} was given up`, description: `The station had been home to people for ${years === 1 ? 'a year' : `${years} years`}.${back.length > 0 ? ` ${namesOf(w, back)} left it in the last capsule.` : ''}`,
    cause: why, causes: [st.eventId, ...causes], cell: home?.cell ?? -1, people: idsOf(w, back), settlements: [home?.id ?? 0], civs: [home?.civId ?? 0], consequences: [`${realm} no longer has anyone beyond the planet`], data: { years },
  })
  if (home) refreshMods(ctx, home, w.civs.get(home.civId))
  if (back.length === 0 || !home) return
  // The capsule kept for emergencies is a poorer ride than one fresh from the works.
  if (rng.chance(clamp01(danger(ctx, x, home, 3 * HAZARD.descent) * w.config.rates.mortality))) mourn(ctx, x, home, back, rng.pick(DESCENT), rng, why, [id])
  else welcome(ctx, back, 2, id)
}

/** Yearly: the crew files whatever can be written down, and sends home the text of what the home town has lost. */
function keepArchive(ctx: SimContext, x: SpaceProgramme, st: Station, s: Settlement): void {
  const { w } = ctx, known = w.civs.get(s.civId)?.known ?? s.known
  if (st.builtTick < ctx.tick && s.endedTick < 0) {
    let room = shelf(s) - bitCount(s.recorded)
    const sent: number[] = []
    bitEach(st.archive, (t) => { if (room > 0 && sent.length < 3 && !bitHas(s.known, t) && !bitHas(s.recorded, t)) { sent.push(t); room-- } })
    for (const t of sent) bitSet(s.recorded, t)
    if (sent.length > 0) ctx.emit({
      type: 'space', importance: 2, title: `${st.name} sent lost knowledge home to ${s.name}`, description: `The archive aboard still held the workings of ${list(sent.map((t) => nounOf(TECH_DEFS[t]!)))}. The crew read them out over the radio and ${s.name} wrote them down.`,
      cause: `Nobody in ${s.name} could practise ${sent.length === 1 ? 'it' : 'them'} any more, and no text had been left there`, causes: [st.eventId, w.tech.log.findLast((e) => e.tech === sent[0] && e.personId === 0)?.eventId ?? 0], cell: s.cell, people: st.crew, settlements: [s.id], civs: [s.civId],
      consequences: ['Readers there can work the lost skills out again'], data: { texts: sent.length },
    })
  }
  for (let i = 0; i < TECH_WORDS; i++) st.archive[i] = (st.archive[i]! | (known[i]! & WRITABLE[i]!)) >>> 0
}
