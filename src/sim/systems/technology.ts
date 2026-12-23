/**
 * Technology. Knowledge lives in people (people.knowledge); a settlement practises what at least one adult resident can do.
 * Once a year each settlement is surveyed: skills nobody holds any more are dropped, the young are taught, scribes write,
 * neighbours and trade partners are copied, and someone may find something new. Settlements take turns, a quarter each season.
 */
import { CULTURE_AXES, GOODS, MODS, N_TECHS, OCCUPATIONS, TECH_INDEX, TECH_WORDS } from '../constants.ts'
import type { Tech } from '../constants.ts'
import { bitCount, bitEach, bitHas, bitSet } from '../core/bitset.ts'
import { rateToChance } from '../core/dmath.ts'
import { isCoastal } from '../core/geo.ts'
import type { Rng } from '../core/rng.ts'
import type { Civ, Settlement, SimContext, System } from '../types.ts'
import { nounOf, PRESSURES, TECH_DEFS } from './techdefs.ts'
import type { Pressure } from './techdefs.ts'
import { apprentice, idleSkills, keepRecords, readable, schooling, teach, UPKEEP } from './techlearn.ts'
import { refreshMods } from './techmods.ts'
import { adopt, announce, capital, introduce, listed, newToPeople, pickInventor, placeName, recordFind, recordLoss } from './techrecord.ts'
import {
  ADULT, attempts, axisOf, DIFFICULTY, discoveryRate, gifts, GRASP, offersOf, prepared, pressures, scarcity, strongest, supplied, survey, winterOf,
} from './techrules.ts'
import type { Search, Setting, Survey } from './techrules.ts'
import { exchange, linksOf, lookAround, societyOf, spy } from './techspread.ts'
import type { Link, Surroundings } from './techspread.ts'

export { TECH_DEFS } from './techdefs.ts'
export type { TechDef } from './techdefs.ts'
export { grantTech, removeTech } from './techrecord.ts'
export { literacyOf, refreshMods } from './techmods.ts'

/** True when a settlement or civ practises a technology. */
export const hasTech = (x: { known: Uint32Array }, tech: Tech): boolean => bitHas(x.known, TECH_INDEX[tech])
/** Number of technologies in a bitset such as settlement.known. */
export const techCount = (known: Uint32Array): number => bitCount(known, 0, TECH_WORDS)
/** Display name from a technology id or its index. */
export const techName = (tech: Tech | number): string => TECH_DEFS[typeof tech === 'number' ? tech : TECH_INDEX[tech]]?.name ?? 'Unknown technology'

const RESEARCH = MODS.indexOf('research'), SPIRITUALITY = CULTURE_AXES.indexOf('spirituality'), TRADER = OCCUPATIONS.indexOf('trader')

/** Brings settlement.known in line with its adults and reports what vanished. */
function reconcile(ctx: SimContext, x: Surroundings, s: Settlement, v: Survey, quiet: boolean): void {
  const { w } = ctx, p = w.people
  const lost: number[] = [], gained: number[] = []
  for (let i = 0; i < TECH_WORDS; i++) {
    let gone = (s.known[i] & ~v.once[i]) >>> 0, fresh = (v.once[i] & ~s.known[i]) >>> 0
    // An heir under age still keeps the skill in use.
    if (gone) { for (const r of v.rows) gone = (gone & ~p.knowledge[r * TECH_WORDS + i]) >>> 0 }
    s.known[i] = (s.known[i] & ~gone) | v.once[i]
    while (gone) { lost.push(i * 32 + 31 - Math.clz32(gone & -gone)); gone = (gone & (gone - 1)) >>> 0 }
    while (fresh) { gained.push(i * 32 + 31 - Math.clz32(fresh & -fresh)); fresh = (fresh & (fresh - 1)) >>> 0 }
  }
  for (const t of lost) x.lostAt.set(t, s)
  if (quiet) return
  for (const t of lost) {
    // Losing the last place of all is noted by takeStock at the end of the tick.
    if (TECH_DEFS[t].impact < 3 || !x.places.some((o) => bitHas(o.known, t)) || !newToPeople(x.places, s, t)) continue
    recordLoss(ctx, s, t, { total: false, ...whyLost(ctx, s, t) })
  }
  for (const t of gained) {
    if (TECH_DEFS[t].impact < 3 || !w.tech.first[t] || !newToPeople(x.places, s, t)) continue
    const carrier = v.rows.find((r) => p.birthSettlement[r] !== s.id && p.ageYears(r, ctx.tick) >= ADULT && bitHas(p.knowledge, t, r * TECH_WORDS))
    if (carrier === undefined) continue
    const from = w.settlements.get(p.birthSettlement[carrier]), home = from ? placeName(from) : 'another place'
    const before = s.mods.slice()
    refreshMods(ctx, s)
    announce(ctx, s, t, carrier, gained.length === 1 ? before : s.mods, {
      from, cause: `People born in ${home} had settled in ${placeName(s)}`, causes: [], text: (who) => `${who} born in ${home}, brought ${nounOf(TECH_DEFS[t])} to ${placeName(s)}.`,
    })
  }
}
function whyLost(ctx: SimContext, s: Settlement, tech: number): { cause: string; causes: number[]; text: string } {
  const trouble = ctx.signals.hardship.get(s.id) ?? 0, noun = nounOf(TECH_DEFS[tech]), place = placeName(s)
  if (s.endedTick >= 0) return { cause: `${capital(place)}, the last place that practised it, came to an end: ${s.endCause || 'nobody was left'}`, causes: [trouble], text: `${capital(noun)} was last practised in ${place}.` }
  const shrunk = s.peakPopulation > s.population * 1.3 ? ` ${capital(place)} had shrunk from ${s.peakPopulation} people to ${s.population}.` : ''
  const around = Math.max(s.population, ctx.w.civs.get(s.civId)?.population ?? 0)
  const unused = around < UPKEEP * (TECH_DEFS[tech].scale ?? 0) ? ` A society of ${around} people had little use for it.` : ''
  return {
    cause: `The last adults in ${place} who could practise ${noun} had died, left or given it up without teaching anyone`, causes: [trouble],
    text: `With ${s.population} people left to carry every skill, nobody in ${place} can practise ${noun} any more.${shrunk}${unused}`,
  }
}

const BY: Record<Pressure, string> = {
  cold: 'to get through cold winters', hunger: 'under pressure of hunger', thirst: 'for want of water', war: 'under threat of war', trade: 'to serve trade', disease: 'in the face of sickness', crowding: 'to cope with crowding',
  distance: 'to cross long distances', faith: 'in the service of faith', order: 'to keep order among many people', labour: 'to save labour', curiosity: 'out of curiosity',
}
/** The measured condition behind a find, in words, with the event that explains it. */
function motive(ctx: SimContext, x: Surroundings, s: Settlement, v: Survey, at: Setting, need: Pressure, inventor: number): { cause: string; causes: number[] } {
  const { w } = ctx, place = placeName(s), Place = capital(place), trouble = ctx.signals.hardship.get(s.id) ?? 0
  const say = (cause: string, ...causes: number[]): { cause: string; causes: number[] } => ({ cause, causes })
  switch (need) {
    case 'cold': return say(`Winters around ${place} average ${Math.round(winterOf(w, s))} °C`, trouble)
    case 'hunger': return say(s.hungerSeasons > 0 ? `${Place} had gone hungry for ${s.hungerSeasons === 1 ? 'a season' : `${s.hungerSeasons} seasons`}` : `Food in ${place} covered ${Math.round(s.foodSecurity * 100)} percent of the coming year's needs`, trouble)
    case 'thirst': return say(s.waterSecurity < 0.95 ? `${Place} had ${Math.round(s.waterSecurity * 100)} percent of the water it needed` : `Only ${w.planet.precip[s.cell]} mm of rain fall around ${place} in a normal year`, trouble)
    case 'war': { const war = x.wars.get(s.civId); return s.besiegedBy ? say(`${Place} was under siege`, war?.eventId ?? 0) : war ? say(`${war.name} was being fought`, war.eventId) : say(`Foreign troops held ${place}`) }
    case 'trade': return say(at.routes ? `${at.routes === 1 ? 'A trade route' : `${at.routes} trade routes`} ran through ${place}` : `Trading took ${Math.round((100 * s.labor[TRADER]) / Math.max(1, s.population))} percent of the work in ${place}`)
    case 'disease': return say(`${v.sick} of ${s.population} people in ${place} were ill`, trouble)
    case 'crowding': return say(`${s.population} people lived close together in ${place}`)
    case 'distance': return say(Number.isFinite(at.nearestKm) ? `The nearest other settlement lay ${Math.round(at.nearestKm)} km from ${place}` : `No other settlement was known near ${place}`)
    case 'faith': return say(`Ritual and belief shaped the year in ${place}, where spirituality stands at ${Math.round(100 * axisOf(w, s, SPIRITUALITY))} of 100`)
    case 'order': return say(at.civ ? `${at.civ.name} had ${at.civ.population || s.population} people to govern` : `${s.population} people in ${place} had to agree with each other`)
    case 'labour': return say(`All the work in ${place} fell to ${v.adults} adults`)
    default: {
      // Name the gift in which the inventor stood out most among the adults here.
      const mine = gifts(w, inventor), below = [0, 0, 0], people = w.people
      let all = 0
      for (const r of v.rows) {
        if (r === inventor || ctx.tick - people.bornTick[r] < ADULT * 4) continue
        all++
        gifts(w, r).forEach((x, i) => { if (x < mine[i]) below[i]++ })
      }
      if (all === 0) return say(`${people.fullName(inventor)} was the only adult left in ${place}`)
      const best = below[1] > below[0] && below[1] >= below[2] ? 1 : below[2] > below[0] ? 2 : 0
      const name = people.fullName(inventor)
      if (below[best] === all) return say(`${name} was the ${['most curious', 'most inventive', 'quickest'][best]} of the ${all + 1} adults in ${place}`)
      return say(`${name} was ${['more curious', 'more inventive', 'quicker to understand'][best]} than ${Math.round((100 * below[best]) / all)} percent of the adults in ${place}`)
    }
  }
}

/** At most one find a year in one place. */
function discover(ctx: SimContext, x: Surroundings, s: Settlement, v: Survey, links: Link[], society: number, can: Uint32Array, at: Setting, rng: Rng): void {
  const { w } = ctx
  const q: Search = { settled: !s.mobile, effort: v.effort, readers: v.readers, research: s.mods[RESEARCH] * (s.hungerSeasons > 4 ? 0.6 : 1), society, contacts: links.length, gravity: w.rules.gravity, rate: w.config.rates.discovery }
  const level = pressures(w, s, v, at)
  const options: number[] = [], rates: number[] = []
  let total = 0
  bitEach(can, (t) => {
    const r = discoveryRate(t, Math.max(level[strongest(t, level)], scarcity(s, t).level), q)
    options.push(t); rates.push(r); total += r
  })
  if (!rng.chance(rateToChance(total, 1))) return
  const tech = options[rng.weighted(rates)], d = TECH_DEFS[tech]
  const row = pickInventor(ctx, v.rows, tech, rng)
  if (row < 0) return
  const need = strongest(tech, level), short = scarcity(s, tech), wanting = short.level > level[need]
  const { meant, luck } = attempts(tech, wanting ? short.level : level[need], q)
  const accident = rng.chance(luck / (luck + meant))
  // A pressure too weak to notice explains nothing; then it was the person.
  const drive: Pressure = level[need] < 0.15 ? 'curiosity' : PRESSURES[need]
  const good = wanting ? GOODS[short.good].replace('_', ' ') : ''
  const why = wanting ? { cause: `${capital(good)} cost ${s.price[short.good].toFixed(1)} times ${good.endsWith('s') ? 'their' : 'its'} usual worth in ${placeName(s)}`, causes: [] } : motive(ctx, x, s, v, at, drive, row)
  const groundwork = d.requires.map((g) => g.filter((t) => hasTech(s, t)).sort((a, b) => DIFFICULTY[TECH_INDEX[b]] - DIFFICULTY[TECH_INDEX[a]])[0]).filter((t) => t !== undefined)
  const basis = groundwork.length ? `. The people there already had ${listed(groundwork.map((t) => nounOf(TECH_DEFS[TECH_INDEX[t]])))}` : ''
  recordFind(ctx, s, tech, {
    row, by: accident ? 'by accident' : wanting ? `for want of ${good}` : BY[drive], cause: accident ? `A lucky accident, followed up by someone who noticed. ${why.cause}${basis}` : `${why.cause}${basis}`,
    causes: [...why.causes, ...groundwork.map((t) => w.tech.first[TECH_INDEX[t]]?.eventId ?? 0)], text: `${introduce(w, row)} of ${placeName(s)}, ${d.origin}.`,
  }, rng)
}

/** One settlement's year. */
function live(ctx: SimContext, x: Surroundings, s: Settlement): void {
  const { w } = ctx, rng = ctx.rng(`technology:${s.id}`), civ: Civ | undefined = w.civs.get(s.civId)
  const v = survey(ctx, s)
  reconcile(ctx, x, s, v, ctx.tick - s.foundedTick < 8 || v.rows.length === 0)
  if (v.adults === 0) { refreshMods(ctx, s, civ); return }
  const { links, nearestKm } = linksOf(ctx, x, s), society = societyOf(s, civ, links)
  const idle = idleSkills(s.known, society, rng)
  teach(ctx, s, v, schooling(s, civ, v), idle, rng)
  apprentice(ctx, v, idle, rng)

  const burnt = keepRecords(s, v, rng)
  if (burnt.length > 4) ctx.emit({
    type: 'knowledge_lost', importance: 2, title: `Writings were lost in ${s.name}`, description: `${burnt.length} works in ${s.name} were lost, among them texts on ${listed(burnt.slice(0, 4).map((t) => nounOf(TECH_DEFS[t])))}.`,
    cause: `${capital(placeName(s))} no longer had a library to keep them in`, causes: [ctx.signals.hardship.get(s.id) ?? 0], cell: s.cell, settlements: [s.id], civs: [s.civId], data: { works: burnt.length }, key: `technology:texts:${s.id}`, keyYears: 20,
  })
  for (const [t, r] of readable(w, s, v, society, rng)) {
    if (w.tech.holders[t] === 0 && w.tech.first[t]) recordFind(ctx, s, t, { row: r, by: 'from old writings', cause: `Texts on ${nounOf(TECH_DEFS[t])} had been kept in ${placeName(s)}`, causes: [], text: `${introduce(w, r)} of ${placeName(s)}, worked through an old text until the method succeeded again.` }, rng)
    else adopt(ctx, s, t, rng)
  }

  // What this place could take up now: groundwork laid, materials at hand, someone able to follow it.
  const offers = offersOf(w, s), can = new Uint32Array(TECH_WORDS)
  for (let t = 0; t < N_TECHS; t++) if (!bitHas(s.known, t) && v.best >= GRASP * DIFFICULTY[t] && prepared(t, s.known) && supplied(t, offers)) bitSet(can, t)
  const around = exchange(ctx, x, s, links, can, rng)
  if (civ && civ.capitalId === s.id) spy(ctx, x, s, civ, can, rng)
  // Nobody works out alone what a neighbour could simply show them.
  for (let i = 0; i < TECH_WORDS; i++) can[i] &= ~(around[i] | s.known[i])
  discover(ctx, x, s, v, links, society, can, { atWar: x.wars.has(s.civId), routes: x.routes.get(s.id)?.length ?? 0, nearestKm, coastal: isCoastal(w.planet, s.cell), civ }, rng)
  refreshMods(ctx, s, civ, v.literate / v.adults)
}

/** Counts holders afresh, unites what each civ knows, notes technologies that vanished from the world and ones people always had. */
function takeStock(ctx: SimContext, x: Surroundings): void {
  const { w } = ctx, { holders, first } = w.tech, { places } = x
  const count = new Uint16Array(N_TECHS)
  const civs = ctx.civs()
  for (const c of civs) c.known.fill(0)
  for (const s of places) {
    const civ = s.civId ? w.civs.get(s.civId) : undefined
    for (let i = 0; i < TECH_WORDS; i++) {
      if (civ) civ.known[i] |= s.known[i]
      for (let k = s.known[i] >>> 0; k !== 0; k = (k & (k - 1)) >>> 0) count[i * 32 + 31 - Math.clz32(k & -k)]++
    }
  }
  for (let t = 0; t < N_TECHS; t++) {
    const had = holders[t]
    holders[t] = count[t]
    if (count[t] > 0 && first[t] === null) {
      const s = places.find((o) => bitHas(o.known, t))!
      first[t] = { tick: s.foundedTick, inventorId: 0, inventorName: 'unknown', settlementId: s.id, civId: 0, how: 'known since before the first records', eventId: 0 }
    } else if (had > 0 && count[t] === 0) {
      const last = x.lostAt.get(t) ?? w.settlements.all().findLast((s) => s.endedTick >= ctx.tick - 1 && bitHas(s.known, t))
      if (last) recordLoss(ctx, last, t, { total: true, ...whyLost(ctx, last, t) })
    }
  }
}

export const technologySystem: System = {
  name: 'technology',
  run(ctx) {
    const places = ctx.settlements(), x = lookAround(ctx, places)
    for (const s of places) {
      if ((s.id + ctx.tick) % 4 === 0) live(ctx, x, s)
      else if (s.foundedTick >= ctx.tick - 1) { reconcile(ctx, x, s, survey(ctx, s), true); refreshMods(ctx, s) }
    }
    takeStock(ctx, x)
  },
}
