import { CULTURE_AXES, N_GOODS, N_TECHS, TECHS, TICKS_PER_YEAR } from '../constants.ts'
import { bitEach } from '../core/bitset.ts'
import type { EntityTable } from '../core/table.ts'
import { auditStocks } from '../systems/economy/stock.ts'
import type { HistoricalEvent, World } from '../types.ts'
import { CELL_LAYERS } from './codec.ts'
import { checkPeople } from './validate-people.ts'
import { collector, inUnit, isAmount, type Report } from './validate-report.ts'

/**
 * Cross-system consistency check, for use between ticks. Returns human-readable problems; empty = consistent.
 * Systems that work once a year may trail an ending (of a civ, war, settlement or leader) by up to
 * a year, so a reference to something that ended within that time is not a problem.
 */
export function validateWorld(w: World): string[] {
  const { report, result } = collector()
  checkTables(w, report)
  checkPeople(w, report)
  checkSettlements(w, report)
  checkPlanet(w, report)
  checkCivs(w, report)
  checkConflict(w, report)
  checkTrade(w, report)
  checkTechnology(w, report)
  checkHistory(w, report)
  return result()
}

/** True when an entity ended more than a year ago. */
const longGone = (w: World, endedTick: number): boolean => endedTick >= 0 && w.tick - endedTick > TICKS_PER_YEAR
/** People whose death within the last year is still on record here: their successor or replacement may be pending. */
function diedLately(w: World): Set<number> {
  const ids = new Set<number>()
  for (const d of w.history.pendingDead) if (!longGone(w, d.died)) ids.add(d.id)
  for (const e of w.history.recent) if (e.type === 'death' && !longGone(w, e.tick) && e.people[0]) ids.add(e.people[0])
  return ids
}

function checkTables(w: World, report: Report): void {
  const tables: Record<string, EntityTable<{ id: number }>> = {
    hazard: w.hazards, species: w.species, settlement: w.settlements, civ: w.civs, culture: w.cultures, language: w.languages, religion: w.religions, ideology: w.ideologies, disease: w.diseases,
    map: w.maps, relation: w.relations, treaty: w.treaties, war: w.wars, army: w.armies, 'trade route': w.tradeRoutes, caravan: w.caravans, deposit: w.planet.deposits,
  }
  for (const [name, table] of Object.entries(tables)) {
    const seen = new Set<number>()
    for (const x of table) {
      if (seen.has(x.id)) report('ids', `Two entries of the ${name} table share the id ${x.id}.`)
      else if (!(x.id > 0 && x.id < table.nextId)) report('ids', `The ${name} table holds id ${x.id}, which was never issued (next is ${table.nextId}).`)
      else if (table.get(x.id) !== x) report('ids', `The ${name} table does not find its own entry ${x.id}.`)
      seen.add(x.id)
    }
  }
}

function checkSettlements(w: World, report: Report): void {
  for (const s of w.settlements) {
    const at = `${s.name} (settlement ${s.id})`
    if (!(s.cell >= 0 && s.cell < w.planet.grid.count)) report('settlement cells', `${at} lies on cell ${s.cell}, which is not on the planet.`)
    if (s.endedTick >= 0) {
      if (s.endedTick < s.foundedTick || s.endedTick > w.tick) report('settlement dates', `${at} was founded at tick ${s.foundedTick} and ended at tick ${s.endedTick}.`)
      continue
    }
    if (w.planet.settlementAt[s.cell] !== s.id) report('settlement cells', `${at} lies on cell ${s.cell}, but the planet shows ${w.planet.settlementAt[s.cell] ? `settlement ${w.planet.settlementAt[s.cell]!}` : 'nobody'} there.`)
    const missing = [
      !w.cultures.has(s.cultureId) && `culture ${s.cultureId}`, !w.languages.has(s.languageId) && `language ${s.languageId}`, s.religionId && !w.religions.has(s.religionId) && `religion ${s.religionId}`,
      !w.maps.has(s.mapId) && `map ${s.mapId}`, s.parentId && !w.settlements.has(s.parentId) && `parent settlement ${s.parentId}`,
    ].filter(Boolean)
    if (missing.length) report('settlement references', `${at} refers to ${missing.join(', ')}, which does not exist.`)
    for (const [id, how] of [[s.civId, 'belongs to'], [s.occupierId, 'is occupied by']] as const) {
      if (!id) continue
      const c = w.civs.get(id)
      if (!c) report('settlement references', `${at} ${how} civ ${id}, which does not exist.`)
      else if (longGone(w, c.endedTick)) report('settlement references', `${at} ${how} ${c.name}, which ended at tick ${c.endedTick}.`)
    }
    // Land is dealt out anew every year and whenever something changes; until then `ownerStale` is set. Bands on the move may lag behind.
    if (s.civId && !s.mobile && !w.planet.ownerStale && !longGone(w, w.civs.get(s.civId)?.endedTick ?? 0) && w.tick - (s.arrivedTick ?? s.foundedTick) > TICKS_PER_YEAR && w.planet.owner[s.cell] !== s.civId) {
      report('territory', `${at} belongs to civ ${s.civId} but lies on land of ${w.planet.owner[s.cell] ? `civ ${w.planet.owner[s.cell]!}` : 'nobody'}.`)
    }
    if (s.besiegedBy) {
      const war = w.wars.get(s.besiegedBy)
      if (!war || longGone(w, war.endTick)) report('settlement references', `${at} is besieged in war ${s.besiegedBy}, which ${war ? `ended at tick ${war.endTick}` : 'does not exist'}.`)
    }
    for (const [name, values] of [['stock', s.stock], ['price', s.price], ['production', s.produced], ['consumption', s.consumed], ['labour', s.labor], ['modifiers', s.mods]] as const) {
      const bad = values.findIndex((x) => !isAmount(x))
      if (bad >= 0) report('stocks', `${at} has an impossible ${name} value ${values[bad]!} at index ${bad}.`)
    }
    if (!Number.isFinite(s.treasury)) report('stocks', `${at} has a treasury of ${s.treasury}.`)
    const outside = (['inequality', 'housing', 'sanitation', 'unrest', 'prosperity'] as const).filter((k) => !inUnit(s[k]))
    if (outside.length) report('settlement measures', `${at} has ${outside.map((k) => `${k} ${s[k]}`).join(', ')}; the range is 0 to 1.`)
    if (!isAmount(s.foodSecurity) || !isAmount(s.waterSecurity)) report('settlement measures', `${at} has food security ${s.foodSecurity} and water security ${s.waterSecurity}.`)
  }
}

function checkPlanet(w: World, report: Report): void {
  const p = w.planet, n = p.grid.count
  for (const k of CELL_LAYERS) if (p[k].length !== n) report('planet layers', `Planet layer "${k}" has ${p[k].length} values for ${n} cells.`)
  const strayOwner = new Map<number, number>()
  for (let c = 0; c < n; c++) {
    const sid = p.settlementAt[c]!, owner = p.owner[c]!
    if (sid) {
      const s = w.settlements.get(sid)
      if (!s) report('settlement cells', `Cell ${c} shows settlement ${sid}, which does not exist.`)
      else if (s.endedTick >= 0) report('settlement cells', `Cell ${c} still shows ${s.name}, which ended at tick ${s.endedTick}.`)
      else if (s.cell !== c) report('settlement cells', `Cell ${c} shows ${s.name}, which lies on cell ${s.cell}.`)
    }
    if (owner) {
      const civ = w.civs.get(owner)
      if (!civ || longGone(w, civ.endedTick)) strayOwner.set(owner, (strayOwner.get(owner) ?? 0) + 1)
    }
    if (p.region[c]! >= p.regions.length) report('planet layers', `Cell ${c} belongs to region ${p.region[c]!}, but there are ${p.regions.length}.`)
    if (p.downstream[c]! < -1 || p.downstream[c]! >= n) report('planet layers', `Cell ${c} drains to cell ${p.downstream[c]!}, which is not on the planet.`)
    if (!(inUnit(p.moisture[c]!) && inUnit(p.vegetation[c]!) && inUnit(p.forest[c]!) && inUnit(p.soil[c]!) && inUnit(p.farmed[c]!) && isAmount(p.pollution[c]!) && isAmount(p.river[c]!))) {
      report('planet layers', `Cell ${c} has a value out of range: moisture ${p.moisture[c]!}, vegetation ${p.vegetation[c]!}, forest ${p.forest[c]!}, soil ${p.soil[c]!}, farmed ${p.farmed[c]!}, pollution ${p.pollution[c]!}, river ${p.river[c]!}.`)
    }
  }
  for (const [id, cells] of strayOwner) {
    const civ = w.civs.get(id)
    report('territory', `${cells} cells belong to ${civ ? `${civ.name}, which ended at tick ${civ.endedTick}` : `civ ${id}, which does not exist`}.`)
  }
  for (const d of p.deposits) if (!(d.cell >= 0 && d.cell < n) || !isAmount(d.remaining)) report('deposits', `The ${d.kind} deposit ${d.id} on cell ${d.cell} has ${d.remaining} left.`)
  for (const sp of w.species) if (sp.pop.length !== p.regions.length || !sp.pop.every((x) => x >= 0 && x < Infinity)) report('species', `${sp.name} (species ${sp.id}) has an impossible population, or not one per region.`)
  for (const [k, v] of Object.entries(w.climate)) if (typeof v === 'number' && !Number.isFinite(v)) report('climate', `The climate value "${k}" is ${v}.`)
}

function checkCivs(w: World, report: Report): void {
  const members = new Map<number, number>()
  for (const s of w.settlements) if (s.endedTick < 0 && s.civId) members.set(s.civId, (members.get(s.civId) ?? 0) + 1)
  const lately = diedLately(w)
  for (const c of w.civs) {
    if (c.endedTick >= 0) {
      if (c.endedTick < c.foundedTick || c.endedTick > w.tick) report('civ dates', `${c.name} (civ ${c.id}) was founded at tick ${c.foundedTick} and ended at tick ${c.endedTick}.`)
      continue
    }
    const at = `${c.name} (civ ${c.id})`
    const n = members.get(c.id) ?? 0
    // The cached population is refreshed yearly: when it is zero too, the civ has outlived a whole census without a member.
    if (n === 0 && c.population === 0) report('civs', `${at} is still active but has no settlements.`)
    const capital = w.settlements.get(c.capitalId)
    if (!capital) { if (n > 0) report('capitals', `${at} has ${n} settlements but ${c.capitalId ? `its capital ${c.capitalId} does not exist` : 'no capital'}.`) }
    else if (longGone(w, capital.endedTick)) report('capitals', `The capital of ${at}, ${capital.name}, ended at tick ${capital.endedTick}.`)
    else if (capital.endedTick < 0 && capital.civId !== c.id) report('capitals', `The capital of ${at}, ${capital.name}, belongs to ${capital.civId ? `civ ${capital.civId}` : 'nobody'}.`)
    if (c.leaderId && !w.people.isAlive(c.leaderId) && !lately.has(c.leaderId)) report('leaders', `${at} is led by person ${c.leaderId}, who is not alive.`)
    const missing = [
      c.cultureId && !w.cultures.has(c.cultureId) && `culture ${c.cultureId}`, c.languageId && !w.languages.has(c.languageId) && `language ${c.languageId}`, c.religionId && !w.religions.has(c.religionId) && `religion ${c.religionId}`,
      c.ideologyId && !w.ideologies.has(c.ideologyId) && `ideology ${c.ideologyId}`, !w.maps.has(c.mapId) && `map ${c.mapId}`, c.overlordId && !w.civs.has(c.overlordId) && `overlord ${c.overlordId}`,
    ].filter(Boolean)
    if (missing.length) report('civ references', `${at} refers to ${missing.join(', ')}, which does not exist.`)
    if (c.overlordId === c.id) report('civ references', `${at} is its own overlord.`)
    if (![c.treasury, c.output, c.growth, c.militaryStrength].every(Number.isFinite)) report('civ measures', `${at} has treasury ${c.treasury}, output ${c.output}, growth ${c.growth} and military strength ${c.militaryStrength}.`)
    const g = c.government
    if (![g.legitimacy, g.corruption, g.stability, g.taxRate].every(inUnit)) report('civ measures', `${at} has legitimacy ${g.legitimacy}, corruption ${g.corruption}, stability ${g.stability} and tax rate ${g.taxRate}; the range is 0 to 1.`)
  }

  const pairs = new Set<string>()
  for (const r of w.relations) {
    const key = `${Math.min(r.a, r.b)}:${Math.max(r.a, r.b)}`
    if (r.a === r.b || !w.civs.has(r.a) || !w.civs.has(r.b)) report('relations', `Relation ${r.id} joins civs ${r.a} and ${r.b}, which are not two existing civs.`)
    else if (pairs.has(key)) report('relations', `Civs ${r.a} and ${r.b} have more than one relation record.`)
    pairs.add(key)
    if (!(r.opinion >= -100 && r.opinion <= 100 && [r.tension, r.trust, r.trade].every((x) => x >= 0 && x < Infinity))) report('relations', `Relation ${r.id} has opinion ${r.opinion}, tension ${r.tension}, trust ${r.trust} and trade ${r.trade}.`)
    if (r.atWar && !w.wars.has(r.atWar)) report('relations', `Relation ${r.id} refers to war ${r.atWar}, which does not exist.`)
  }
  for (const t of w.treaties) for (const id of t.members) if (!w.civs.has(id)) report('treaties', `${t.name} (treaty ${t.id}) lists civ ${id}, which does not exist.`)
}

function checkConflict(w: World, report: Report): void {
  for (const war of w.wars) {
    const at = `${war.name} (war ${war.id})`
    for (const id of [...war.attackers, ...war.defenders]) if (!w.civs.has(id)) report('wars', `${at} lists civ ${id}, which does not exist.`)
    const both = war.attackers.find((id) => war.defenders.includes(id))
    if (both !== undefined) report('wars', `${at} has civ ${both} on both sides.`)
    if (war.endTick >= 0) {
      if (war.endTick < war.startTick || war.endTick > w.tick) report('wars', `${at} started at tick ${war.startTick} and ended at tick ${war.endTick}.`)
      continue
    }
    for (const [side, ids] of [['attacker', war.attackers], ['defender', war.defenders]] as const) {
      if (ids.every((id) => longGone(w, w.civs.get(id)?.endedTick ?? 0))) report('wars', `${at} is still fought but has no surviving ${side}.`)
    }
  }
  const lately = diedLately(w)
  const enlisted = new Map<number, number>()
  for (const a of w.armies) {
    const at = `${a.name} (army ${a.id})`
    if (!w.civs.has(a.civId)) report('armies', `${at} belongs to civ ${a.civId}, which does not exist.`)
    if (a.warId && !w.wars.has(a.warId)) report('armies', `${at} fights in war ${a.warId}, which does not exist.`)
    if (!(a.cell >= 0 && a.cell < w.planet.grid.count)) report('armies', `${at} stands on cell ${a.cell}, which is not on the planet.`)
    const fallen = a.soldiers.filter((id) => !w.people.isAlive(id) && !lately.has(id)).length
    if (fallen) report('soldiers', `${at} counts ${fallen} of its ${a.soldiers.length} soldiers who are not alive.`)
    for (const id of a.soldiers) {
      if (enlisted.has(id)) report('soldiers', `Person ${id} is listed twice as a soldier: in army ${enlisted.get(id)!} and in army ${a.id}.`)
      enlisted.set(id, a.id)
    }
  }
}

function checkTrade(w: World, report: Report): void {
  for (const t of w.tradeRoutes) {
    const ends = [w.settlements.get(t.from), w.settlements.get(t.to)]
    if (t.from === t.to || !ends[0] || !ends[1]) { report('trade routes', `Trade route ${t.id} joins settlements ${t.from} and ${t.to}, which are not two existing places.`); continue }
    if (t.closedTick < 0) for (const s of ends) if (s && longGone(w, s.endedTick)) report('trade routes', `Trade route ${t.id} is open to ${s.name}, which ended at tick ${s.endedTick}.`)
    if (!isAmount(t.volume) || t.goods.some((g) => !(g >= 0 && g < N_GOODS))) report('trade routes', `Trade route ${t.id} has volume ${t.volume} and goods ${t.goods.join(', ')}.`)
  }
  for (const c of w.caravans) {
    if (!w.settlements.has(c.from) || !w.settlements.has(c.to) || (c.routeId && !w.tradeRoutes.has(c.routeId))) report('caravans', `Caravan ${c.id} travels from settlement ${c.from} to ${c.to} on route ${c.routeId}; one of them does not exist.`)
    if (!isAmount(c.amount) || !(c.good >= 0 && c.good < N_GOODS) || c.arriveTick < c.departTick) report('caravans', `Caravan ${c.id} carries ${c.amount} of good ${c.good}, leaving at tick ${c.departTick} and arriving at tick ${c.arriveTick}.`)
  }
  for (const x of auditStocks(w)) report('goods', `Stores and caravans hold ${x.held} units of ${x.good}, but everything made, used and lost so far adds up to ${x.expected}.`)
  const e = w.economy
  if (!e.prices.every(isAmount) || !Number.isFinite(e.worldOutput) || !Number.isFinite(e.tradeVolume)) report('world economy', `World output is ${e.worldOutput}, trade volume ${e.tradeVolume}, and prices run from ${Math.min(...e.prices)} to ${Math.max(...e.prices)}.`)
}

function checkTechnology(w: World, report: Report): void {
  const { holders, first, log } = w.tech
  if (holders.length !== N_TECHS || first.length !== N_TECHS) report('technology', `Technology records cover ${first.length} discoveries and ${holders.length} holder counts; there are ${N_TECHS} technologies.`)
  // Counts are refreshed by the technology system. Places founded or ended since then explain a difference; an all-zero table was never counted.
  if (holders.some((x) => x > 0)) {
    const counted = new Uint16Array(N_TECHS)
    let changed = 0
    for (const s of w.settlements) {
      if (w.tick - Math.max(s.foundedTick, s.endedTick) <= TICKS_PER_YEAR) changed++
      if (s.endedTick < 0) bitEach(s.known, (t) => { counted[t]!++ })
    }
    for (let t = 0; t < N_TECHS; t++) if (Math.abs(holders[t]! - counted[t]!) > changed) report('technology', `${holders[t]!} settlements are recorded as practising ${TECHS[t]!}, but ${counted[t]!} do.`)
  }
  first.forEach((f, t) => { if (f && f.tick > w.tick) report('technology', `The first discovery of ${TECHS[t]!} is dated tick ${f.tick}, after the present.`) })
  let last = -Infinity
  for (const x of log) {
    if (!(x.tech >= 0 && x.tech < N_TECHS) || x.tick < last || x.tick > w.tick) { report('technology', `The discovery log has technology ${x.tech} at tick ${x.tick} after an entry at tick ${last}.`); continue }
    last = x.tick
  }
}

function checkHistory(w: World, report: Report): void {
  const h = w.history
  const ordered = (name: string, list: readonly { id: number; tick: number }[]): void => {
    let id = 0, tick = -Infinity
    for (const e of list) {
      if (e.id <= id) report('event order', `In ${name}, event ${e.id} follows event ${id}.`)
      if (e.id >= h.nextEventId) report('event order', `In ${name}, event ${e.id} was never issued (next is ${h.nextEventId}).`)
      if (e.tick < tick || e.tick > w.tick) report('event order', `In ${name}, event ${e.id} is dated tick ${e.tick}, ${e.tick > w.tick ? `after the present tick ${w.tick}` : `before the event it follows (tick ${tick})`}.`)
      id = e.id; tick = e.tick
    }
  }
  const caused = (list: readonly HistoricalEvent[]): void => {
    for (const e of list) {
      if (!e.cause) report('event causes', `Event ${e.id}, "${e.title}", has no cause.`)
      const later = e.causes.find((c) => c >= e.id || c <= 0)
      if (later !== undefined) report('event causes', `Event ${e.id}, "${e.title}", names event ${later} as a cause, which did not come before it.`)
    }
  }
  // The dead, ruins and fallen civs keep their ids, so whatever an event names must be known.
  const issued = (id: number, nextId: number): boolean => id > 0 && id < nextId
  const named = (list: readonly HistoricalEvent[]): void => {
    for (const e of list) {
      const unknown = [
        // An id that was issued and later retired by the retention rules is fine; one that never existed is not.
        ...e.people.filter((id) => !issued(id, w.people.nextId)).map((id) => `person ${id}`), ...e.settlements.filter((id) => !issued(id, w.settlements.nextId)).map((id) => `settlement ${id}`),
        ...e.civs.filter((id) => !issued(id, w.civs.nextId)).map((id) => `civ ${id}`),
      ]
      if (unknown.length) report('event references', `Event ${e.id}, "${e.title}", names ${unknown.join(', ')}, which does not exist.`)
    }
  }
  ordered('unsaved history', h.pending)
  ordered('recent history', h.recent)
  ordered('the landmarks', h.landmarks)
  caused(h.pending)
  caused(h.recent)
  named(h.pending)
  named(h.recent.filter((e) => e.id < (h.pending[0]?.id ?? Infinity)))
  for (const d of h.pendingDead) {
    if (w.people.isAlive(d.id)) report('the dead', `${d.given} ${d.family} (person ${d.id}) is recorded as dead at tick ${d.died} but is alive.`)
    if (d.died < d.born || d.died > w.tick) report('the dead', `${d.given} ${d.family} (person ${d.id}) was born at tick ${d.born} and died at tick ${d.died}.`)
  }
  // Everyone's own numbers. A value that is not a number here once spread through wages into taxes and labour,
  // where it quietly starved whole worlds, so it is worth one pass over the living.
  const p = w.people
  for (const [name, column] of [['wealth', p.wealth], ['health', p.health], ['stress', p.stress], ['status', p.status], ['fame', p.fame]] as const) {
    for (let r = 0; r < p.count; r++) {
      if (Number.isFinite(column[r]!)) continue
      report('people measures', `${p.fullName(r)} (person ${p.id[r]!}) has ${name} ${column[r]!}.`)
      break
    }
  }
  for (const c of w.cultures) {
    const bad = c.axes.findIndex((x) => !inUnit(x))
    if (bad >= 0) report('culture measures', `The ${c.name} culture has the value ${c.axes[bad]!} for "${CULTURE_AXES[bad]}"; the range is 0 to 1.`)
  }
  const next = w.queue.peek()
  if (next && next.tick < w.tick) report('schedule', `The scheduled event "${next.kind}" was due at tick ${next.tick}, before the present tick ${w.tick}.`)
  const { step, ...series } = w.stats
  const length = series.tick.length
  if (!(step > 0)) report('statistics', `Statistics are sampled every ${step} years.`)
  for (const [k, v] of Object.entries(series)) if (Array.isArray(v) && v.length !== length) report('statistics', `The statistic "${k}" has ${v.length} samples; there are ${length} dates.`)
}
