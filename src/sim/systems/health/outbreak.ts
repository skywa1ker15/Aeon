/** Infection of real people: transmission, course, travel between settlements and armies, and the record of each outbreak. */
import { exp, clamp } from '../../core/dmath.ts'
import type { Rng } from '../../core/rng.ts'
import type { Army, Disease, Settlement, SimContext, World } from '../../types.ts'
import { isAloft } from '../exploration/orbit.ts'
import { hasTech } from '../technology.ts'
import { careAt, conditionsAt, hasLaw, immunise, isImmune, MAX_SUSCEPTIBLE, kinStrains, openness, susceptibility, vulnerability } from './care.ts'
import type { Conditions } from './care.ts'
import { adapt, called, Called, createDisease, hasRefuge, isSlow, routeOf } from './strain.ts'
import type { Outbreak, Route } from './strain.ts'

/** How far people walk to visit, trade by hand and marry, in km. */
const VISIT_KM = 110
/** Conditions in a marching camp: crowded, dirty and far from healers, who would lower the death rate. */
const CAMP: Conditions = { air: 0.7, water: 1, contact: 0.8, vector: 0.4, flea: 0.7 }
const CAMP_CARE = 1.15

const keyOf = (settlementId: number, diseaseId: number): number => settlementId * 65536 + diseaseId
const people = (n: number): string => `${n} ${n === 1 ? 'person' : 'people'}`
const outbreaksOf = (d: Disease): Outbreak[] => (d.outbreaks ??= [])

/** Settlements a disease remembers as its latest. */
const PLACES = 12
const seenIn = (d: Disease, settlementId: number): void => { d.places = [...(d.places ?? []).filter((x) => x !== settlementId), settlementId].slice(-PLACES) }
/** Where the end of a disease belongs: the place of its last case first, then the others it lately reached, their peoples and those who fought it. */
function trail(w: World, d: Disease): { cell: number; settlements: number[]; civs: number[] } {
  const places = [...(d.places ?? [])].reverse().map((id) => w.settlements.get(id)).filter((s) => s !== undefined)
  return { cell: places[0]?.cell ?? -1, settlements: places.map((s) => s.id), civs: [...places.map((s) => s.civId), ...(d.fought ?? [])].filter((id) => w.civs.has(id)) }
}

/** Finds or opens the record of a disease in a settlement. */
export function openOutbreak(ctx: SimContext, d: Disease, s: Settlement, fromId: number, how: string, causes: number[]): Outbreak {
  const list = outbreaksOf(d)
  let o = list.find((x) => x.settlementId === s.id)
  if (o) return o
  o = { settlementId: s.id, startTick: ctx.tick, current: 0, peak: 0, cases: 0, deaths: 0, eventId: 0, fromId, how, causes: causes.filter((c) => c > 0), quarantined: false, peaked: false }
  list.push(o)
  d.wave ??= { startTick: ctx.tick, cases: 0, deaths: 0, reached: 0, eventId: 0, pandemicId: 0 }
  d.wave.reached++
  seenIn(d, s.id)
  return o
}

/** Makes one person ill. The body pays at once; behaviour reads the lower health next season. */
export function infect(w: World, row: number, d: Disease, o?: Outbreak): void {
  const p = w.people
  p.infection[row] = d.id
  p.infectedTick[row] = w.tick
  p.health[row] = Math.max(0.08, p.health[row]! - (isSlow(d) ? 0.05 : 0.1 + 0.6 * d.lethality))
  d.cases++
  d.totalCases++
  d.lastCaseTick = w.tick
  if (d.wave) d.wave.cases++
  if (o) { o.cases++; o.current++ }
}

/** Tries to pass a disease to one random resident. Immune people stop it. */
function expose(ctx: SimContext, d: Disease, to: Settlement, rng: Rng, fromId: number, how: string, causes: number[]): boolean {
  const { w } = ctx, rows = ctx.residents(to.id)
  if (rows.length === 0) return false
  const row = rng.pick(rows)
  if (w.people.infection[row] !== 0 || rng.next() * 1.2 > susceptibility(w, row, d)) return false
  infect(w, row, d, openOutbreak(ctx, d, to, fromId, how, causes))
  return true
}

/** Soldiers away from home mix with their army, not with their town. */
function fieldArmy(w: World, row: number): Army | undefined {
  const id = w.people.army[row]!
  const a = id ? w.armies.get(id) : undefined
  return a && a.state !== 'mustering' ? a : undefined
}

/**
 * New infections in a mixing group with `sick` infectious members. A season holds about three generations of an
 * acute infection, so growth over the season falls with the cube of the share still open to it: once in the
 * exposure of each person below, and squared here. That is why epidemics burn out and small places cannot keep them.
 */
function transmit(w: World, rng: Rng, d: Disease, group: number[], sick: number, reach: number, atHome: boolean, o?: Outbreak): void {
  const p = w.people
  const near = kinStrains(w, d)
  let force = (reach * sick) / Math.max(1, group.length)
  if (!isSlow(d)) {
    let open = 0
    for (const row of group) open += openness(w, row, d, near)
    force *= (open / group.length) * (open / group.length)
  }
  for (const row of group) {
    if (p.infection[row] !== 0 || p.dead[row]) continue
    // One draw settles most residents without weighing their resistance.
    const u = rng.next()
    if (u >= force * MAX_SUSCEPTIBLE) continue
    if (atHome && ((p.army[row] && fieldArmy(w, row)) || isAloft(w, p.id[row]))) continue
    if (u < 1 - exp(-force * susceptibility(w, row, d, near))) infect(w, row, d, o)
  }
}

/** One season of illness for each case: death, recovery with immunity, or further decline. Returns deaths. */
function course(ctx: SimContext, rng: Rng, d: Disease, rows: number[], care: number, o?: Outbreak): number {
  const { w } = ctx, p = w.people
  let deaths = 0
  for (const row of rows) {
    if (p.infection[row] !== d.id) continue
    const risk = Math.min(0.95, d.lethality * care * vulnerability(w, row) * w.config.rates.mortality) / d.duration
    if (rng.chance(risk)) {
      ctx.kill(row, 'illness', { detail: called(d), causes: [o?.eventId || d.wave?.eventId || d.eventId] })
      deaths++
    } else if (ctx.tick - p.infectedTick[row]! >= d.duration) recover(w, row, d, o?.eventId ?? 0)
    else p.health[row] = Math.max(0.08, p.health[row]! - (isSlow(d) ? 0.02 : 0.08))
  }
  if (o) o.deaths += deaths
  d.totalDeaths += deaths
  if (d.wave) d.wave.deaths += deaths
  return deaths
}
function recover(w: World, row: number, d: Disease, eventId: number): void {
  const p = w.people
  p.infection[row] = 0
  if (d.immunity > 0) immunise(w, row, d.id)
  if (d.lethality > 0.06) p.remember(row, 'illness', -30 - 80 * d.lethality, w.tick, eventId || d.eventId)
}

interface Contact { to: Settlement; travellers: number; how: string }
/** Places the people of `s` visit each season: neighbours on foot and partners on open trade routes. */
function contactsOf(w: World, s: Settlement, living: Settlement[]): Contact[] {
  const out: Contact[] = [], pos = w.planet.grid.pos, a = s.cell * 3, max = VISIT_KM / w.planet.radiusKm
  for (const t of living) {
    if (t.id === s.id || t.population === 0) continue
    const b = t.cell * 3, x = pos[a]! - pos[b]!, y = pos[a + 1]! - pos[b + 1]!, z = pos[a + 2]! - pos[b + 2]!, q = x * x + y * y + z * z
    if (q > max * max) continue
    const travellers = 3 * exp((-3 * Math.sqrt(q)) / max) * (t.population / (t.population + 80)) * (s.civId && s.civId === t.civId ? 1.5 : 1) * (s.mobile || t.mobile ? 0.6 : 1)
    out.push({ to: t, travellers, how: `visitors from nearby ${s.name}` })
  }
  for (const r of w.tradeRoutes) {
    if (r.closedTick >= 0 || r.blockedBy || (r.from !== s.id && r.to !== s.id)) continue
    const t = w.settlements.get(r.from === s.id ? r.to : r.from)
    if (t && t.endedTick < 0 && t.population > 0) out.push({ to: t, travellers: 1.5 + (6 * r.volume) / (r.volume + 150), how: r.bySea ? `ships trading from ${s.name}` : `traders on the road from ${s.name}` })
  }
  return out
}

interface Group { d: Disease; settlementId: number; rows: number[]; deaths: number }

/** Advances every active infection by one season. Costs almost nothing while nobody is ill. */
export function runOutbreaks(ctx: SimContext, living: Settlement[]): void {
  const { w } = ctx, p = w.people
  const groups = new Map<number, Group>(), camps = new Map<number, number[]>(), sickIn = new Map<number, number>()
  for (let r = 0; r < p.count; r++) {
    const id = p.infection[r]!
    if (id === 0 || p.dead[r]) continue
    const d = w.diseases.get(id)
    if (!d || d.extinctTick >= 0) { p.infection[r] = 0; continue }
    const army = p.army[r] ? fieldArmy(w, r) : undefined
    if (army) { const c = camps.get(army.id); if (c) c.push(r); else camps.set(army.id, [r]); continue }
    const sid = p.settlement[r]!, key = keyOf(sid, id), g = groups.get(key)
    if (g) g.rows.push(r)
    else groups.set(key, { d, settlementId: sid, rows: [r], deaths: 0 })
    sickIn.set(sid, (sickIn.get(sid) ?? 0) + 1)
  }
  if (groups.size > 0 || camps.size > 0) {
    const conditions = new Map<number, Conditions>()
    const at = (s: Settlement): Conditions => { let c = conditions.get(s.id); if (!c) conditions.set(s.id, c = conditionsAt(w, s)); return c }
    const contacts = new Map<number, Contact[]>(), care = new Map<number, Record<Route, number>>()
    for (const g of groups.values()) {
      const s = w.settlements.get(g.settlementId), { d, rows } = g
      const rng = ctx.rng(`health:run:${g.settlementId}:${d.id}`)
      if (!s || s.endedTick >= 0) { g.deaths = course(ctx, rng, d, rows, 1); continue }
      const o = outbreaksOf(d).find((x) => x.settlementId === s.id) ?? arrival(ctx, d, s, rows[0]!)
      const route = routeOf(w, d), residents = ctx.residents(s.id)
      const reach = d.contagion * at(s)[route] * w.config.rates.disease * (o.quarantined ? 0.75 : 1)
      transmit(w, rng, d, residents, rows.length, reach, true, o)
      let c = contacts.get(s.id)
      if (!c) contacts.set(s.id, c = contactsOf(w, s, living))
      carry(ctx, rng, d, route, s, o, rows.length / Math.max(1, residents.length), c, at)
      let k = care.get(s.id)
      if (!k) care.set(s.id, k = careAt(ctx, s, sickIn.get(s.id)!))
      mutate(ctx, rng, d, s, o, rows)
      g.deaths = course(ctx, rng, d, rows, k[route], o)
    }
    runCaravans(ctx)
    runArmies(ctx, camps, groups)
  }
  settleRecords(ctx, groups)
}

/** An infected person has moved in. Looks for the move that brought them. */
function arrival(ctx: SimContext, d: Disease, s: Settlement, row: number): Outbreak {
  const { w } = ctx, id = w.people.id[row]!, name = w.people.fullName(row)
  const elsewhere = outbreaksOf(d).filter((o) => o.settlementId !== s.id && o.cases > 0)
  const recent = w.history.recent
  for (let i = recent.length - 1; i >= 0 && recent[i]!.tick > ctx.tick - 6; i--) {
    const e = recent[i]!
    if (!e.people.includes(id) && !(e.settlements.includes(s.id) && (e.type === 'migration' || e.type === 'settlement_founded'))) continue
    const from = e.settlements.find((x) => elsewhere.some((o) => o.settlementId === x)) ?? 0
    const place = w.settlements.get(from)
    return openOutbreak(ctx, d, s, from, `${name} was already ill on moving to ${s.name}${place ? ` from ${place.name}` : ''}`, [e.id])
  }
  const worst = elsewhere.reduce<Outbreak | undefined>((a, b) => (!a || b.cases > a.cases ? b : a), undefined)
  const place = worst && w.settlements.get(worst.settlementId)
  return openOutbreak(ctx, d, s, worst?.settlementId ?? 0, `${name} arrived in ${s.name} already ill${place ? `, while the disease was in ${place.name}` : ''}`, worst ? [worst.eventId] : [])
}

/** Travellers take it to other settlements. */
function carry(ctx: SimContext, rng: Rng, d: Disease, route: Route, s: Settlement, o: Outbreak, prevalence: number, contacts: Contact[], at: (s: Settlement) => Conditions): void {
  for (const c of contacts) {
    const there = outbreaksOf(d).find((x) => x.settlementId === c.to.id)
    if (there && there.current >= 3) continue
    const closed = (o.quarantined ? 0.3 : 1) * (there?.quarantined ? 0.3 : 1)
    const force = c.travellers * prevalence * d.contagion * at(c.to)[route] * 0.16 * closed * ctx.w.config.rates.disease
    if (rng.next() < 1 - exp(-force)) expose(ctx, d, c.to, rng, s.id, `${c.how} brought it`, [o.eventId])
  }
}
/** A sick trader delivers more than goods. */
function runCaravans(ctx: SimContext): void {
  const { w } = ctx, p = w.people
  for (const c of w.caravans) {
    const row = p.row(c.traderId)
    if (row < 0 || p.dead[row] || p.infection[row] === 0 || c.arriveTick - ctx.tick > 1) continue
    const d = w.diseases.get(p.infection[row]!), to = w.settlements.get(c.to)
    if (!d || !to || to.endedTick >= 0 || outbreaksOf(d).some((o) => o.settlementId === to.id)) continue
    const rng = ctx.rng(`health:caravan:${c.id}`), home = w.settlements.get(c.from)
    const o = outbreaksOf(d).find((x) => x.settlementId === c.from)
    if (rng.chance(Math.min(0.8, d.contagion * 0.25 * conditionsAt(w, to)[routeOf(w, d)]))) expose(ctx, d, to, rng, c.from, `the trader ${p.fullName(row)} fell ill on the way${home ? ` from ${home.name}` : ''} and brought it`, [o?.eventId ?? 0])
  }
}
/** Camp fever: armies infect themselves, the places they besiege or hold, and catch what those places have. */
function runArmies(ctx: SimContext, camps: Map<number, number[]>, groups: Map<number, Group>): void {
  const { w } = ctx, p = w.people
  for (const a of w.armies) {
    const sick = camps.get(a.id), near = a.state === 'besieging' || a.state === 'occupying' || a.state === 'guerrilla'
    const place = near ? w.settlements.get(w.planet.settlementAt[a.targetCell >= 0 ? a.targetCell : a.cell]!) : undefined
    if (!sick && !place) continue
    const rng = ctx.rng(`health:army:${a.id}`), eventId = w.wars.get(a.warId)?.eventId ?? 0
    const soldiers = a.soldiers.map((id) => p.row(id)).filter((r) => r >= 0 && !p.dead[r])
    if (soldiers.length === 0) continue
    if (place) for (const d of w.diseases) {
      const g = groups.get(keyOf(place.id, d.id))
      if (!g || !rng.chance(Math.min(0.6, (g.rows.length / Math.max(1, place.population)) * d.contagion * 0.6))) continue
      const r = rng.pick(soldiers)
      if (p.infection[r] === 0 && rng.next() < susceptibility(w, r, d)) infect(w, r, d)
    }
    if (!sick) continue
    const byDisease = new Map<number, number[]>()
    for (const r of sick) { const l = byDisease.get(p.infection[r]!); if (l) l.push(r); else byDisease.set(p.infection[r]!, [r]) }
    for (const [id, rows] of byDisease) {
      const d = w.diseases.must(id), route = routeOf(w, d)
      transmit(w, rng, d, soldiers, rows.length, d.contagion * CAMP[route] * w.config.rates.disease, false)
      if (place && rng.chance(Math.min(0.7, d.contagion * 0.2 * (rows.length / soldiers.length + 0.2)))) expose(ctx, d, place, rng, a.homeId, `soldiers of ${a.name} brought it`, [eventId])
      course(ctx, rng, d, rows, CAMP_CARE)
    }
  }
}

/** Now and then the copy in one patient changes enough to count as a new strain. */
function mutate(ctx: SimContext, rng: Rng, d: Disease, s: Settlement, o: Outbreak, rows: number[]): void {
  const { w } = ctx, p = w.people
  if (isSlow(d) || !rng.chance(1 - exp(-0.00004 * rows.length * w.config.rates.mutation))) return
  const row = rng.pick(rows)
  const active = w.diseases.filter((x) => x.extinctTick < 0).length
  if (active >= 40) return
  const child = createDisease(ctx, rng, { parentId: d.id }, s.name)
  const host = p.fullName(row)
  child.eventId = ctx.emit({
    type: 'disease_emerged', importance: 1, title: `A new strain of ${called(d)} appears in ${s.name}`,
    description: `${Called(d)} changed while passing through ${people(o.cases)} in ${s.name}. The new strain, ${called(child)}, was first carried by ${host}. It is ${child.lethality > d.lethality ? 'deadlier' : 'milder'} than its parent and people who survived the old form are only partly protected.`,
    cause: `${Called(d)} mutated after ${d.totalCases} infections since year ${Math.floor(d.emergedTick / 4)}`, causes: [o.eventId, d.eventId],
    cell: s.cell, people: [p.id[row]!], settlements: [s.id], civs: [s.civId], data: { disease: child.id, parent: d.id },
  })
  infect(w, row, child, openOutbreak(ctx, child, s, 0, `a strain of ${called(d)} changed in ${host}`, [child.eventId]))
}

// ───────── records and events
/** Recounts cases from the people themselves, then updates, announces and closes outbreaks. */
function settleRecords(ctx: SimContext, groups: Map<number, Group>): void {
  const { w } = ctx, p = w.people
  const open = new Map<number, Outbreak>(), active: Disease[] = []
  for (const d of w.diseases) {
    if (!d.outbreaks?.length && d.cases === 0) continue
    active.push(d)
    d.cases = 0
    for (const o of outbreaksOf(d)) { o.current = 0; open.set(keyOf(o.settlementId, d.id), o) }
  }
  if (active.length === 0) return
  for (let r = 0; r < p.count; r++) {
    const id = p.infection[r]!
    if (id === 0 || p.dead[r]) continue
    w.diseases.must(id).cases++
    const o = p.army[r] && fieldArmy(w, r) ? undefined : open.get(keyOf(p.settlement[r]!, id))
    if (o) o.current++
  }
  for (const d of active) {
    for (const o of d.outbreaks!) {
      const s = w.settlements.get(o.settlementId)
      if (!s) continue
      o.peak = Math.max(o.peak, o.current)
      const deaths = groups.get(keyOf(s.id, d.id))?.deaths ?? 0
      if (o.current > 0) { announce(ctx, d, s, o); respond(ctx, d, s, o, deaths) } else close(ctx, d, s, o)
    }
    if (d.outbreaks!.some((o) => o.current === 0)) d.outbreaks = d.outbreaks!.filter((o) => o.current > 0)
    if (d.cases > 0) { pandemic(ctx, d); adapt(d, ctx.rng(`health:adapt:${d.id}`), w.config.rates.mutation) } else endWave(ctx, d)
  }
}

/** The local conditions that let it spread, in words, from current state. */
function conditionText(w: World, d: Disease, s: Settlement): string {
  const route = routeOf(w, d), hungry = s.hungerSeasons > 0 || s.foodSecurity < 0.75
  const base = route === 'water' ? `${s.population} people drink from water fouled by the settlement (sanitation ${Math.round(s.sanitation * 100)} of 100)`
    : route === 'vector' ? `warm, wet ground around ${s.name} breeds biting insects`
    : route === 'flea' ? `rats and their fleas live among ${s.population} people`
    : route === 'air' ? `${s.population} people share close quarters` : `${s.population} people live and work in close touch`
  return hungry ? `${base}, and hunger had weakened them` : base
}

/** Turns a cluster of cases into a recorded epidemic once it matters to the settlement. */
function announce(ctx: SimContext, d: Disease, s: Settlement, o: Outbreak): void {
  const pop = s.population, wave = d.wave!
  if (o.eventId) return
  const struck = pop >= 15 && (o.current >= Math.max(6, (isSlow(d) ? 0.15 : 0.1) * pop) || o.deaths >= Math.max(3, 0.04 * pop))
  if (!struck) return
  const share = o.current / pop
  // Later, smaller outbreaks of the same wave are noted on the first event instead of repeating it.
  if (wave.eventId && (pop < 90 || (o.deaths < 4 && share < 0.25))) {
    o.eventId = wave.eventId
    ctx.consequence(wave.eventId, `It reached ${s.name}, where ${o.current} of ${pop} people were ill at once.`, true)
    return
  }
  const from = ctx.w.settlements.get(o.fromId), source = outbreaksOf(d).find((x) => x.settlementId === o.fromId)
  o.eventId = ctx.emit({
    type: 'epidemic', importance: (pop >= 200 && share >= 0.2) || o.deaths >= 15 ? 3 : 2, title: `${Called(d)} strikes ${s.name}`,
    description: `${o.current} of ${pop} people in ${s.name} are ill with ${d.symptoms}. ${o.deaths === 0 ? 'Nobody has died yet' : `${people(o.deaths)} ${o.deaths === 1 ? 'has' : 'have'} died so far`}.${from ? ` It came from ${from.name}.` : ''}`,
    cause: `${o.how[0]!.toUpperCase()}${o.how.slice(1)}; ${conditionText(ctx.w, d, s)}`,
    causes: [...o.causes, source?.eventId ?? 0, ctx.signals.hardship.get(s.id) ?? 0, d.eventId],
    cell: s.cell, settlements: from ? [s.id, from.id] : [s.id], civs: [s.civId], data: { disease: d.id, sick: o.current, deaths: o.deaths, population: pop },
  })
  if (!wave.eventId) { wave.eventId = o.eventId; wave.firstId = s.id }
}

/** What an epidemic does to a place each season: fear, flight, closed gates and a passing peak. */
function respond(ctx: SimContext, d: Disease, s: Settlement, o: Outbreak, deaths: number): void {
  if (!o.eventId) return
  const { w } = ctx, pop = Math.max(1, s.population), sick = o.current / pop, dying = deaths / pop
  if (sick > 0.06 || dying > 0.01) {
    if (!ctx.signals.hardship.has(s.id)) ctx.signals.hardship.set(s.id, o.eventId)
    const danger = clamp(sick * 0.7 * Math.min(1, d.lethality * 8) + dying * 7, 0, 1) * (o.quarantined ? 0.5 : 1)
    const push = ctx.signals.pushFactors.get(s.id)
    if (push) { push.danger += danger; push.eventId ||= o.eventId } else ctx.signals.pushFactors.set(s.id, { hunger: 0, danger, crowding: 0, oppression: 0, eventId: o.eventId })
    if (dying > 0.01) for (const r of ctx.residents(s.id)) w.people.stress[r] = Math.min(1, w.people.stress[r]! + Math.min(0.12, dying * 1.5))
  }
  if (!o.quarantined && !isSlow(d) && (o.deaths >= 2 || sick > 0.15)) {
    const law = hasLaw(w, s, 'public_health')
    const able = law || hasTech(s, 'germ_theory') || hasTech(s, 'sanitation') || (hasTech(s, 'bureaucracy') && hasTech(s, 'writing'))
    if (able && ctx.rng(`health:gates:${s.id}:${d.id}`).chance(law ? 0.8 : 0.4)) {
      o.quarantined = true
      ctx.consequence(o.eventId, `${s.name} closed itself to travellers and kept the sick apart.`, joined(d, o))
    }
  }
  if (!o.peaked && o.peak >= 6 && o.current < 0.7 * o.peak) {
    o.peaked = true
    ctx.consequence(o.eventId, `At its height ${o.peak} people in ${s.name} were ill at once.`, true)
  }
}
/** True when an outbreak is told on the event of another place, where its lines must not crowd out the rest. */
const joined = (d: Disease, o: Outbreak): boolean => o.eventId === d.wave?.eventId && d.wave.firstId !== o.settlementId
function immuneCount(ctx: SimContext, d: Disease, s: Settlement): number {
  let n = 0
  for (const r of ctx.residents(s.id)) if (isImmune(ctx.w, r, d.id)) n++
  return n
}

/** The last case is over: real totals go on the record. */
function close(ctx: SimContext, d: Disease, s: Settlement, o: Outbreak): void {
  seenIn(d, s.id)
  if (!o.eventId) return
  const seasons = ctx.tick - o.startTick
  ctx.consequence(o.eventId, `In ${s.name} ${people(o.cases)} fell ill and ${o.deaths} died over ${seasons} seasons.`, joined(d, o))
  // Only a plague that cost many lives gets a closing line of its own.
  if (o.deaths < Math.max(10, 0.03 * s.population)) return
  const immune = immuneCount(ctx, d, s)
  ctx.emit({
    type: 'epidemic', importance: o.deaths >= 25 ? 2 : 1, title: `${Called(d)} dies down in ${s.name}`,
    description: `Over ${seasons} seasons ${people(o.cases)} fell ill and ${o.deaths} died. ${s.name} has ${people(s.population)} left.`,
    cause: s.population === 0 ? `Nobody is left in ${s.name} to catch it` : `${immune} of ${s.population} residents are immune, so it ran out of new hosts${o.quarantined ? ' while the sick were kept apart' : ''}`,
    causes: [o.eventId], cell: s.cell, settlements: [s.id], civs: [s.civId], data: { disease: d.id, cases: o.cases, deaths: o.deaths, peak: o.peak, seasons },
  })
}

function pandemic(ctx: SimContext, d: Disease): void {
  const { w } = ctx, wave = d.wave
  if (!wave || wave.pandemicId || !wave.eventId || isSlow(d) || wave.cases < 0.15 * w.people.count || wave.deaths < 0.025 * w.people.count) return
  const now = d.outbreaks!.filter((o) => ctx.tick - o.startTick < 24)
  if (now.length < 4) return
  const places = now.map((o) => w.settlements.must(o.settlementId)), cultures = new Set(places.map((s) => s.cultureId))
  if (now.length < 0.15 * ctx.settlements().length || cultures.size < 2) return
  const first = d.outbreaks!.reduce((a, b) => (b.startTick < a.startTick ? b : a)), origin = w.settlements.must(first.settlementId)
  wave.pandemicId = ctx.emit({
    type: 'pandemic', importance: 4, title: `Pandemic of ${called(d)}`,
    description: `${Called(d)} is spreading through ${now.length} settlements of ${cultures.size} cultures at once. ${people(wave.cases)} have fallen ill and ${wave.deaths} have died since year ${Math.floor(wave.startTick / 4)}.`,
    cause: `Travellers, traders and migrants carried it between settlements whose people had no immunity; it has been in ${origin.name} longest`, causes: [wave.eventId, ...now.map((o) => o.eventId)].slice(0, 8),
    cell: origin.cell, settlements: places.map((s) => s.id).slice(0, 12), civs: places.map((s) => s.civId), data: { disease: d.id, cases: wave.cases, deaths: wave.deaths, settlements: now.length },
  })
}
function endWave(ctx: SimContext, d: Disease): void {
  const wave = d.wave
  if (!wave) return
  if (wave.eventId && wave.reached > 1) ctx.consequence(wave.eventId, `In all ${people(wave.cases)} fell ill in ${wave.reached} outbreaks and ${wave.deaths} died.`)
  if (wave.pandemicId) {
    const toll = wave.deaths / Math.max(1, ctx.w.people.count)
    ctx.emit({
      type: 'pandemic', importance: toll > 0.15 ? 5 : toll > 0.04 ? 4 : 3, title: `The pandemic of ${called(d)} ends`,
      description: `The last known case is over. In ${Math.max(1, Math.round((ctx.tick - wave.startTick) / 4))} years ${people(wave.cases)} fell ill in ${wave.reached} ${wave.reached === 1 ? 'outbreak' : 'outbreaks'} and ${wave.deaths} died.`,
      cause: 'Survivors are immune and too few people are left who can still catch it', causes: [wave.pandemicId], ...trail(ctx.w, d), data: { disease: d.id, cases: wave.cases, deaths: wave.deaths, outbreaks: wave.reached },
    })
  }
  delete d.wave
}

/** Yearly: lets human-only diseases vanish once nobody carries them, and records eradication by medicine. */
export function retireDiseases(ctx: SimContext): void {
  const { w } = ctx
  for (const d of w.diseases) {
    if (d.extinctTick >= 0 || d.cases > 0) continue
    const quiet = ctx.tick - (d.lastCaseTick ?? d.emergedTick)
    const protectedByMedicine = (d.vaccinated ?? 0) > w.people.count
    if (hasRefuge(w, d) ? !(protectedByMedicine && quiet >= 100) : quiet < 8) continue
    d.extinctTick = ctx.tick
    if (d.totalCases < 30) continue
    if (protectedByMedicine) ctx.emit({
      type: 'disease_ended', importance: d.totalDeaths >= 100 ? 4 : d.totalDeaths >= 20 ? 3 : 2, title: `${Called(d)} is eradicated`, description: `No case has been seen for ${Math.floor(quiet / 4)} years. It infected ${people(d.totalCases)} and killed ${d.totalDeaths} since year ${Math.floor(d.emergedTick / 4)}.`,
      cause: `${d.vaccinated} people were inoculated or vaccinated against it`, causes: [d.eventId], ...trail(w, d), data: { disease: d.id, cases: d.totalCases, deaths: d.totalDeaths },
    })
    else ctx.emit({
      type: 'disease_ended', importance: d.totalDeaths >= 100 ? 2 : 1, title: `${Called(d)} disappears`, description: `Nobody has carried it for ${Math.floor(quiet / 4)} years. It infected ${people(d.totalCases)} and killed ${d.totalDeaths} since year ${Math.floor(d.emergedTick / 4)}.`,
      cause: 'It lives only in people, and everyone it last infected died or became immune before passing it on', causes: [d.eventId], ...trail(w, d), data: { disease: d.id, cases: d.totalCases, deaths: d.totalDeaths },
    })
  }
}

/** Ends a disease everywhere (god mode, eradication). Patients recover with immunity. */
export function eradicateDisease(ctx: SimContext, d: Disease, cause: string): void {
  if (d.extinctTick >= 0) return
  const { w } = ctx, p = w.people
  let cured = 0
  for (let r = 0; r < p.count; r++) if (p.infection[r] === d.id && !p.dead[r]) { p.infection[r] = 0; cured++ }
  const causes = [d.wave?.pandemicId ?? 0, d.wave?.eventId ?? 0, d.eventId]
  d.extinctTick = ctx.tick
  d.cases = 0
  d.outbreaks = []
  delete d.wave
  ctx.emit({
    type: 'disease_ended', importance: d.totalDeaths >= 50 ? 4 : 3, title: `${Called(d)} is gone`,
    description: `${Called(d)} no longer exists. It infected ${people(d.totalCases)} and killed ${d.totalDeaths}. ${people(cured)} who carried it recovered.`,
    cause, causes, ...trail(w, d), consequences: [`${people(cured)} recovered.`], data: { disease: d.id, cases: d.totalCases, deaths: d.totalDeaths, cured },
  })
}
