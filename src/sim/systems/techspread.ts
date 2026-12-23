/** How technology travels between places that are in touch: inside a realm, along trade routes, between neighbours and allies, under occupation, and by spying. */
import { BUILDINGS, FLAG, MODS, OCCUPATIONS, TECH_INDEX, TECH_WORDS } from '../constants.ts'
import type { Occupation } from '../constants.ts'
import { bitHas } from '../core/bitset.ts'
import { clamp01 } from '../core/dmath.ts'
import type { Rng } from '../core/rng.ts'
import type { Civ, Relation, Settlement, SimContext, War, World } from '../types.ts'
import { speechBarrier } from './language.ts'
import { nounOf, TECH_DEFS } from './techdefs.ts'
import type { TechDomain } from './techdefs.ts'
import type { Arrival } from './techrecord.ts'
import { adopt, capital, introduce, newToPeople, placeName } from './techrecord.ts'
import { chord2, DIFFICULTY, openness } from './techrules.ts'

type Via = 'realm' | 'trade' | 'neighbour' | 'alliance' | 'occupation'
export interface Link { to: Settlement; strength: number; km: number; via: Via }

/** Facts shared by every settlement handled this season. */
export interface Surroundings {
  places: Settlement[]
  /** settlement id -> trade partners with the strength of the route 0..1 */
  routes: Map<number, { to: number; strength: number }[]>
  /** civ id -> a war it is fighting */
  wars: Map<number, War>
  relation(a: number, b: number): Relation | undefined
  /** Techs dropped this season -> the place that last held them. */
  lostAt: Map<number, Settlement>
}
export function lookAround(ctx: SimContext, places: Settlement[]): Surroundings {
  const { w } = ctx
  const routes: Surroundings['routes'] = new Map(), wars: Surroundings['wars'] = new Map()
  const link = (from: number, to: number, strength: number): void => { const list = routes.get(from); if (list) list.push({ to, strength }); else routes.set(from, [{ to, strength }]) }
  for (const r of w.tradeRoutes) {
    if (r.closedTick >= 0 || r.blockedBy) continue
    const strength = 0.25 + (0.45 * r.volume) / (r.volume + 40)
    link(r.from, r.to, strength)
    link(r.to, r.from, strength)
  }
  for (const x of w.wars) if (x.endTick < 0) for (const c of [...x.attackers, ...x.defenders]) if (!wars.has(c)) wars.set(c, x)
  let relations: Map<number, Relation> | null = null
  return {
    places, routes, wars, lostAt: new Map(),
    relation(a, b) {
      if (!relations) { relations = new Map(); for (const r of w.relations) relations.set(r.a * 1048576 + r.b, r) }
      return relations.get(Math.min(a, b) * 1048576 + Math.max(a, b))
    },
  }
}

const LAND = MODS.indexOf('land_travel'), SEA = MODS.indexOf('sea_travel'), NEWS = MODS.indexOf('communication')
const SPREAD = 0.09, MAX_LINKS = 8
/** 0 closed border .. 1 open: war, tension and distrust keep neighbours from learning from each other. */
const welcome = (r: Relation | undefined): number => (!r ? 0.7 : r.atWar ? 0.12 : clamp01(0.75 + r.opinion / 250 - r.tension / 140))

/** Places a settlement learns from, strongest first. */
export function linksOf(ctx: SimContext, x: Surroundings, s: Settlement): { links: Link[]; nearestKm: number } {
  const { w } = ctx, R = w.planet.radiusKm, links: Link[] = []
  const reach = 240 * Math.sqrt(Math.max(0.5, s.mods[LAND])) + 200 * Math.max(0, s.mods[SEA] - 1)
  const partners = x.routes.get(s.id) ?? []
  const civ = s.civId ? w.civs.get(s.civId) : undefined
  let nearest = Infinity
  for (const o of x.places) {
    if (o === s) continue
    const km = R * Math.sqrt(chord2(w, s.cell, o.cell))
    if (km < nearest) nearest = km
    // The strongest tie counts; between equals the first one named here.
    let strength = 0, via: Via = 'neighbour'
    if (civ && o.civId === civ.id) { strength = (civ.capitalId === o.id ? 0.8 : 0.55) / (1 + km / 700); via = 'realm' }
    else {
      if (km < reach) strength = Math.max(0, (o.cultureId === s.cultureId ? 0.4 : 0.28) * (1 - km / reach) * welcome(civ && o.civId ? x.relation(civ.id, o.civId) : undefined))
      if (strength < 0.45 && (s.occupierId && s.occupierId === o.civId || o.occupierId && o.occupierId === s.civId)) { strength = 0.45; via = 'occupation' }
      if (strength < 0.4 && civ && civ.capitalId === s.id && o.civId && w.civs.get(o.civId)?.capitalId === o.id
        && w.treaties.find((t) => t.kind === 'alliance' && t.endedTick < 0 && t.members.includes(civ.id) && t.members.includes(o.civId))) { strength = 0.4; via = 'alliance' }
    }
    for (const r of partners) if (r.to === o.id) { if (r.strength > strength) { strength = r.strength; via = 'trade' } break }
    if (strength <= 0.01) continue
    // Only the strongest few are kept, in order.
    let i = links.length
    while (i > 0 && (links[i - 1]!.strength < strength || (links[i - 1]!.strength === strength && links[i - 1]!.to.id > o.id))) i--
    if (i >= MAX_LINKS) continue
    links.splice(i, 0, { to: o, strength, km, via })
    if (links.length > MAX_LINKS) links.length = MAX_LINKS
  }
  return { links, nearestKm: nearest }
}

/** People who share what they know with this place: its realm or its own residents, and half of those it is in touch with beyond. */
export function societyOf(s: Settlement, civ: Civ | undefined, links: readonly Link[]): number {
  let n = civ ? Math.max(civ.population, s.population) : s.population
  for (const l of links) if (!civ || l.to.civId !== civ.id) n += 0.5 * l.to.population
  return n
}

function tell(w: World, s: Settlement, l: Link, noun: string): Arrival {
  const here = placeName(s), there = placeName(l.to), km = Math.round(l.km), realm = w.civs.get(s.civId)?.name ?? here
  const treaty = l.via === 'alliance' ? w.treaties.find((t) => t.kind === 'alliance' && t.endedTick < 0 && t.members.includes(s.civId) && t.members.includes(l.to.civId)) : undefined
  switch (l.via) {
    case 'trade': return { text: (who) => `Traders on the route between ${there} and ${here} brought ${noun} with them. ${who}, was the first in ${here} to use it.`, cause: `Trade between ${there} and ${here}`, causes: [] }
    case 'realm': return { text: (who) => `Word of ${noun} passed from ${there} to ${here}, ${km} km away. ${who}, was the first there to use it.`, cause: `${capital(there)} and ${here} both belong to ${realm}`, causes: [] }
    case 'alliance': return { text: (who) => `Envoys from ${there} shared ${noun} with their allies. ${who}, was the first in ${here} to use it.`, cause: `The ${treaty?.name ?? 'alliance'} between the two peoples`, causes: [treaty?.eventId ?? 0] }
    case 'occupation': return { text: (who) => `Occupation brought the people of ${there} and ${here} together. ${who}, learned ${noun} from the other side.`, cause: `${s.occupierId ? capital(here) : capital(there)} is held by foreign troops`, causes: [] }
    default: return { text: (who) => `The people of ${there}, ${km} km away, already used ${noun}. ${who}, was the first in ${here} to copy it.`, cause: `Contact between ${here} and ${there}, ${km} km apart`, causes: [] }
  }
}

/** One year of learning from others. `can` holds the techs this place could take up. Returns the union of what its contacts know. */
export function exchange(ctx: SimContext, x: Surroundings, s: Settlement, links: readonly Link[], can: Uint32Array, rng: Rng): Uint32Array {
  const { w } = ctx, around = new Uint32Array(TECH_WORDS)
  const laws = w.civs.get(s.civId)?.laws ?? []
  let open = 0.4 + 1.2 * openness(w, s)
  for (const { law } of laws) open *= law === 'free_trade' ? 1.15 : law === 'censorship' ? 0.7 : law === 'protectionism' ? 0.85 : 1
  const news = Math.sqrt(Math.max(1, s.mods[NEWS]))
  for (const l of links) {
    const pace = SPREAD * l.strength * open * news * (1 - 0.4 * speechBarrier(w, s, l.to))
    for (let i = 0; i < TECH_WORDS; i++) {
      around[i] |= l.to.known[i]
      let offered = (can[i] & l.to.known[i] & ~s.known[i]) >>> 0
      while (offered) {
        const t = i * 32 + 31 - Math.clz32(offered & -offered)
        offered = (offered & (offered - 1)) >>> 0
        if (!rng.chance(pace / (1 + DIFFICULTY[t] / 40))) continue
        adopt(ctx, s, t, rng, TECH_DEFS[t].impact >= 3 && newToPeople(x.places, s, t) ? { from: l.to, ...tell(w, s, l, nounOf(TECH_DEFS[t])) } : undefined)
      }
    }
  }
  return around
}

const WORTH_STEALING: ReadonlySet<TechDomain> = new Set<TechDomain>(['military', 'energy', 'industry', 'materials', 'transport', 'space', 'information'])
const AGENTS: ReadonlySet<number> = new Set((['trader', 'soldier', 'official', 'explorer', 'scholar', 'sailor'] as Occupation[]).map((o) => OCCUPATIONS.indexOf(o)))
const PALACE = BUILDINGS.indexOf('palace')

/** Once a year a capital may send someone to a hostile capital that knows more. */
export function spy(ctx: SimContext, x: Surroundings, s: Settlement, civ: Civ, can: Uint32Array, rng: Rng): void {
  const { w } = ctx, p = w.people
  const skill = (bitHas(s.known, TECH_INDEX.writing) ? 1 : 0.3) * (bitHas(s.known, TECH_INDEX.bureaucracy) ? 1.6 : 1) * (s.buildings[PALACE] ? 1.2 : 1)
  if (!rng.chance(0.025 * skill)) return
  const targets: { to: Settlement; tech: number }[] = []
  for (const o of w.civs) {
    if (o.endedTick >= 0 || o.id === civ.id) continue
    const rel = x.relation(civ.id, o.id), home = w.settlements.get(o.capitalId)
    if (!rel || !home || home.endedTick >= 0 || (!rel.atWar && rel.tension < 50)) continue
    TECH_DEFS.forEach((d, t) => { if (d.difficulty >= 30 && WORTH_STEALING.has(d.domain) && bitHas(can, t) && bitHas(home.known, t) && !bitHas(s.known, t)) targets.push({ to: home, tech: t }) })
  }
  if (targets.length === 0) return
  const { to, tech } = rng.pick(targets)
  const agents = ctx.residents(s.id).filter((r) => AGENTS.has(p.occupation[r]) && p.ageYears(r, ctx.tick) >= 18 && !(p.flags[r] & FLAG.captive))
  if (agents.length === 0) return
  const agent = rng.pick(agents), noun = nounOf(TECH_DEFS[tech]), rival = w.civs.must(to.civId), rel = x.relation(civ.id, to.civId)!
  if (!adopt(ctx, s, tech, rng)) return
  const war = x.wars.get(civ.id)
  ctx.emit({
    type: 'espionage', importance: 2, title: `${civ.name} stole ${noun} from ${rival.name}`,
    description: `${introduce(w, agent)}, returned from ${to.name} with a working knowledge of ${noun}, copied from workshops and people there.`,
    cause: rel.atWar ? `${civ.name} and ${rival.name} were at war` : `Tension between ${civ.name} and ${rival.name} stood at ${Math.round(rel.tension)} of 100, and ${rival.name} was ahead`,
    causes: [rel.atWar && war ? war.eventId : 0, w.tech.first[tech]?.eventId ?? 0], cell: s.cell, people: [p.id[agent]], settlements: [s.id, to.id], civs: [civ.id, rival.id],
    consequences: [`${capital(noun)} came into use in ${placeName(s)}`], data: { tech: TECH_DEFS[tech].id }, key: `technology:spy:${civ.id}:${rival.id}`, keyYears: 10,
  })
  p.fame[agent] += 1.5
}
