import type { Civ, SimContext, War, World } from '../types.ts'
import { N_IMMUNITIES, TICKS_PER_YEAR } from '../constants.ts'
import type { EntityTable } from '../core/table.ts'

/**
 * What has ended stays in the world so that its story can be told, but a world runs for many millennia. Ended
 * places, peoples, wars and ideas are therefore kept whole for two centuries, then in outline, and when there are
 * very many of them the least important ones are forgotten. Their events stay in the published record.
 */
const WHOLE_TICKS = 200 * TICKS_PER_YEAR
/** Samples left of the history of something long ended. */
const OLD_SAMPLES = 20
/** Ended entries a table may hold before the least important ones go. */
export const MAX_ENDED = { settlements: 300, civs: 100, wars: 150, cultures: 60, languages: 30, religions: 60, ideologies: 80, diseases: 80 } as const
/** Lines in the log of discoveries, and reigns in the list of one people. */
export const MAX_TECH_LOG = 800, MAX_LEADERS = 100
/** Share of the room left after a clearing, so that it does not happen every year. */
const REST = 0.9

/** Keeps evenly spread samples: the first, the last and the highest population are among them. */
function outline(series: { tick: number[]; population: number[] }): void {
  const n = series.tick.length
  if (n <= OLD_SAMPLES + 1) return
  const keep = new Set([series.population.indexOf(Math.max(...series.population))])
  for (let i = 0; i < OLD_SAMPLES; i++) keep.add(Math.round((i * (n - 1)) / (OLD_SAMPLES - 1)))
  for (const values of Object.values(series)) { let k = 0; for (let i = 0; i < n; i++) if (keep.has(i)) values[k++] = values[i]!; values.length = k }
}

/** Removes the least worthy entries that ended long ago and that nothing still refers to, once a table holds more than `max` ended ones. */
function forget<T extends { id: number }>(w: World, table: EntityTable<T>, max: number, endOf: (x: T) => number, worth: (x: T) => number, needed: () => Set<number>): void {
  const ended = table.filter((x) => endOf(x) >= 0)
  if (ended.length <= max) return
  const keep = needed()
  const free = ended.filter((x) => w.tick - endOf(x) > WHOLE_TICKS && !keep.has(x.id)).sort((a, b) => worth(a) - worth(b) || endOf(a) - endOf(b) || a.id - b.id)
  for (const x of free.slice(0, ended.length - Math.floor(max * REST))) table.remove(x.id)
}

/** Ids in a people column, over the living. */
function held(w: World, column: ArrayLike<number>, into: Set<number>, stride = 1): Set<number> {
  const { count, dead } = w.people
  for (let r = 0; r < count; r++) if (!dead[r]) for (let i = r * stride; i < (r + 1) * stride; i++) if (column[i]) into.add(column[i]!)
  return into
}

/** The ideas a settlement or civ holds to. */
interface Holder { cultureId: number; languageId: number; religionId: number; ideologyId?: number }

/** Yearly: reduces what ended long ago to an outline and keeps every table of ended things within its limit. */
export function forgetTheOld(ctx: SimContext): void {
  const { w } = ctx
  const old = (endedTick: number): boolean => endedTick >= 0 && w.tick - endedTick > WHOLE_TICKS
  for (const s of w.settlements) {
    if (!old(s.endedTick)) continue
    outline(s.series)
    delete s.accounts; delete s.works; delete s.folkways; delete s.secondLanguage
  }
  for (const c of w.civs) {
    if (old(c.endedTick)) { outline(c.series); c.factions.length = 0 }
    if (c.leaders.length > MAX_LEADERS) forgetReigns(c)
  }
  const { settlements, civs } = w
  const living = { settlements: ctx.settlements(), civs: ctx.civs() }

  // Wars first: a war that is remembered keeps its sides in the record. Peoples that both still live number their wars, so theirs stay five times as long.
  const over = (id: number): boolean => (civs.get(id)?.endedTick ?? 0) >= 0
  forget(w, w.wars, MAX_ENDED.wars, (x) => x.endTick, (x) => x.casualties.attackers + x.casualties.defenders + x.casualties.civilians, () =>
    new Set([...w.wars.filter((x: War) => w.tick - x.endTick <= 5 * WHOLE_TICKS && !x.attackers.every(over) && !x.defenders.every(over)).map((x) => x.id), ...w.armies.all().map((a) => a.warId), ...w.relations.all().map((r) => r.atWar)]))

  const peak = (c: Civ): number => Math.max(c.population, ...c.series.population)
  forget(w, civs, MAX_ENDED.civs, (x) => x.endedTick, peak, () => {
    const keep = new Set<number>()
    for (const c of living.civs) keep.add(c.parentId).add(c.overlordId)
    for (const s of living.settlements) keep.add(s.civId).add(s.occupierId)
    for (const x of w.wars) for (const id of [...x.attackers, ...x.defenders]) keep.add(id)
    for (const x of w.treaties) for (const id of x.members) keep.add(id)
    for (const r of w.relations) keep.add(r.a).add(r.b)
    for (const a of w.armies) keep.add(a.civId)
    for (const f of w.tech.first) if (f) keep.add(f.civId)
    return keep
  })
  forget(w, settlements, MAX_ENDED.settlements, (x) => x.endedTick, (x) => (x.mobile ? 0 : x.peakPopulation), () => {
    const keep = held(w, w.people.birthSettlement, new Set<number>())
    for (const s of living.settlements) keep.add(s.parentId)
    for (const c of civs) keep.add(c.capitalId)
    for (const x of [...w.tradeRoutes, ...w.caravans]) keep.add(x.from).add(x.to)
    for (const a of w.armies) keep.add(a.homeId)
    for (const x of w.exploration?.parties ?? []) keep.add(x.settlementId)
    for (const f of w.tech.first) if (f) keep.add(f.settlementId)
    for (const l of w.languages) { keep.add(l.standardId ?? 0); for (const d of l.dialects) keep.add(d.settlementId) }
    for (const d of w.diseases) for (const o of d.outbreaks ?? []) keep.add(o.settlementId)
    return keep
  })

  // Ideas stay while anyone living, or anything they came to, still refers to them.
  const { people } = w
  const ideas = <T extends { id: number; endedTick: number; parentId: number }>(table: EntityTable<T>, max: number, worth: (x: T) => number, column: ArrayLike<number>, of: (x: Holder) => number | undefined, also: readonly number[] = []): void =>
    forget(w, table, max, (x) => x.endedTick, worth, () => {
      const keep = held(w, column, new Set<number>(also))
      for (const x of table) if (x.endedTick < 0) keep.add(x.parentId)
      for (const x of [...living.settlements, ...living.civs]) keep.add(of(x) ?? 0)
      return keep
    })
  const years = (x: { foundedTick: number; endedTick: number }): number => x.endedTick - x.foundedTick
  ideas(w.cultures, MAX_ENDED.cultures, years, people.culture, (x) => x.cultureId)
  ideas(w.religions, MAX_ENDED.religions, (x) => x.peakAdherents ?? 0, people.religion, (x) => x.religionId)
  ideas(w.ideologies, MAX_ENDED.ideologies, years, people.ideology, (x) => x.ideologyId)
  ideas(w.languages, MAX_ENDED.languages, years, people.language, (x) => x.languageId, living.settlements.map((s) => s.secondLanguage?.languageId ?? 0))
  forget(w, w.diseases, MAX_ENDED.diseases, (x) => x.extinctTick, (x) => x.totalDeaths, () => {
    const keep = held(w, people.immune, held(w, people.infection, new Set<number>()), N_IMMUNITIES)
    for (const d of w.diseases) if (d.extinctTick < 0) keep.add(d.parentId)
    return keep
  })
  forgetFinds(w)
}

/** The founder and the latest rulers stay; how many came between them stays as a number. */
function forgetReigns(c: Civ): void {
  const gone = c.leaders.length - Math.floor(MAX_LEADERS * REST)
  c.leaders.splice(1, gone)
  c.leadersForgotten = (c.leadersForgotten ?? 0) + gone
}

/** Old local finds and losses leave the log. The first find of every craft and its latest loss stay. */
function forgetFinds(w: World): void {
  const { tech } = w
  if (tech.log.length <= MAX_TECH_LOG) return
  const firsts = new Set(tech.first.map((f) => f?.eventId ?? 0)), lost = new Map<number, (typeof tech.log)[number]>()
  for (const x of tech.log) if (x.personId === 0) lost.set(x.tech, x)
  let excess = tech.log.length - Math.floor(MAX_TECH_LOG * REST)
  tech.log = tech.log.filter((x) => {
    if (excess === 0 || firsts.has(x.eventId) || lost.get(x.tech) === x || w.tick - x.tick <= WHOLE_TICKS) return true
    excess--
    return false
  })
}
