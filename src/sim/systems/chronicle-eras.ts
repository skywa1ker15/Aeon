import type { Civ, HistoryState, Settlement, SimContext, StatSeries, World } from '../types.ts'
import { CIV_KINDS, DEATH_CAUSES, TECH_INDEX, TICKS_PER_YEAR } from '../constants.ts'
import type { DeathCause, Tech } from '../constants.ts'
import { bitHas } from '../core/bitset.ts'
import { capital, list, num, ordinal, share, small, spaced, yearOf } from '../history/phrases.ts'

/**
 * Eras come from measured change, not from a script. Every five years the chronicle notes the state of
 * the world; candidates are read from the difference between those notes. The strongest one that differs
 * from the open era replaces it, but never before the open era is 60 years old.
 */
type Watch = NonNullable<HistoryState['watch']>
type Mark = Watch['marks'][number]
type EraKind = 'start' | 'plague' | 'war' | 'hunger' | 'decline' | 'fall' | 'craft' | 'peoples' | 'power' | 'growth' | 'climate' | 'quiet'
interface Candidate { kind: EraKind; key: string; weight: number; from: number; name: string; why: string; causes: number[]; civs?: number[]; settlements?: number[] }

const MIN_ERA_YEARS = 60
const MARK_YEARS = 5
const MAX_MARKS = 13
/** Techs whose spread to a third of humanity opens an age, oldest first. */
const MILESTONES: readonly (readonly [Tech, string, string])[] = [
  ['agriculture', 'The First Fields', 'farming'], ['bronze', 'The Bronze Age', 'bronze working'], ['iron_smelting', 'The Iron Age', 'iron smelting'], ['writing', 'The Age of Writing', 'writing'],
  ['printing', 'The Age of Print', 'printing'], ['steam_engine', 'The Age of Steam', 'the steam engine'], ['electricity', 'The Electric Age', 'electricity'], ['computing', 'The Age of Computing', 'computing'], ['space_flight', 'The Space Age', 'space flight'],
]
const SPREAD = 1 / 3

function takeMark(ctx: SimContext, population: number, bySettlement: Int32Array): Mark {
  const { w } = ctx
  const settlements = ctx.settlements()
  return {
    tick: w.tick, population, civs: ctx.civs().length, byCause: [...w.ledger.deathsByCause],
    diseases: w.diseases.filter((d) => d.totalDeaths > 0).map((d) => [d.id, d.totalDeaths]),
    milestones: MILESTONES.map(([tech]) => {
      let n = 0
      for (const s of settlements) if (bitHas(s.known, TECH_INDEX[tech])) n += bySettlement[s.id]!
      return population > 0 ? Math.round((n / population) * 1000) / 1000 : 0
    }),
  }
}

/** Sample of a yearly statistic at or just before a tick. */
function statAt(st: StatSeries, values: number[], tick: number): number | undefined {
  let i = st.tick.length - 1
  while (i > 0 && st.tick[i]! > tick) i--
  return values[i]
}
/** Civ and settlement names as used after "The Age of", "The Fall of" ... */
const inTitle = (name: string): string => name.replace(/^The /, 'the ')
/** "the red fever" -> "Red Fever". */
const titled = (name: string): string => name.replace(/^the /i, '').replace(/(^|\s)([a-z])(?=[a-z]{3})/g, (_, gap: string, c: string) => gap + c.toUpperCase())
const between = (from: number, to: number): string => `between years ${yearOf(from)} and ${yearOf(to)}`

/** `earliest` is the first tick at which a new era may begin; a calamity that was mostly over by then belongs to the open one. */
function candidates(ctx: SimContext, watch: Watch, now: Mark, earliest: number): Candidate[] {
  const { w } = ctx
  const out: Candidate[] = []
  const back = (years: number): Mark => watch.marks.find((m) => now.tick - m.tick <= years * TICKS_PER_YEAR) ?? now
  const long = back(40), short = back(20)
  const years = (now.tick - long.tick) / TICKS_PER_YEAR
  if (years < 20 || now.population === 0) return out
  const mean = (a: Mark): number => Math.max(1, (a.population + now.population) / 2)
  const deaths = (a: Mark, ...causes: DeathCause[]): number => causes.reduce((n, c) => { const i = DEATH_CAUSES.indexOf(c); return n + (now.byCause[i] ?? 0) - (a.byCause[i] ?? 0) }, 0)
  const lately = watch.marks.find((m) => m.tick >= Math.max(short.tick, earliest)) ?? now

  // One disease that killed an eighth of humanity within twenty years.
  let worst = 0, worstDeaths = 0
  const killedBy = (id: number, a: Mark): number => (now.diseases.find((d) => d[0] === id)?.[1] ?? 0) - (a.diseases.find((d) => d[0] === id)?.[1] ?? 0)
  for (const [id] of now.diseases) if (killedBy(id, short) > worstDeaths) { worst = id; worstDeaths = killedBy(id, short) }
  const disease = w.diseases.get(worst)
  if (disease && worstDeaths >= 10 && worstDeaths / mean(short) >= 0.12 && killedBy(worst, lately) * 2 >= worstDeaths) {
    out.push({
      kind: 'plague', key: `disease:${worst}`, weight: Math.min(3, 1 + worstDeaths / mean(short) / 0.24), from: short.tick, name: `The ${titled(disease.name)} ${/plague/i.test(disease.name) ? 'Years' : 'Plague'}`,
      why: `${disease.name} killed ${num(worstDeaths)} people ${between(short.tick, now.tick)}, when the world held about ${num(mean(short))}.`, causes: [disease.eventId], settlements: (disease.places ?? []).slice(-6).reverse(),
    })
  }

  // Years with a war under way, and what they cost.
  const wars = w.wars.filter((x) => x.startTick <= now.tick && (x.endTick < 0 || x.endTick >= long.tick))
  if (wars.length > 0) {
    let warYears = 0
    for (let t = long.tick; t < now.tick; t += TICKS_PER_YEAR) if (wars.some((x) => x.startTick < t + TICKS_PER_YEAR && (x.endTick < 0 || x.endTick >= t))) warYears++
    const killed = deaths(long, 'battle', 'massacre')
    if (warYears >= years / 2 && killed / mean(long) >= 0.02 && deaths(lately, 'battle', 'massacre') > 0) {
      const loss = (x: (typeof wars)[number]): number => x.casualties.attackers + x.casualties.defenders + x.casualties.civilians
      const big = wars.reduce((a, b) => (loss(b) > loss(a) ? b : a)), total = wars.reduce((n, x) => n + loss(x), 0)
      const sides = (x: (typeof wars)[number]): string[] => [...x.attackers.slice(0, 1), ...x.defenders.slice(0, 1)].map((id) => w.civs.get(id)?.name).filter((x) => x !== undefined).map(inTitle)
      const pair = sides(big).sort().join('|')
      const name = wars.length <= 2 || loss(big) > total * 0.6 ? `The ${titled(big.name)}`
        : pair.includes('|') && wars.filter((x) => sides(x).sort().join('|') === pair).length * 2 > wars.length ? `The Wars of ${list(pair.split('|'))}` : 'The Warring Age'
      out.push({
        kind: 'war', key: 'war', weight: Math.min(2.5, 0.6 + warYears / years + killed / mean(long) / 0.08), from: Math.max(long.tick, wars[0]!.startTick), name,
        why: `War was under way in ${num(warYears)} of the ${num(years)} years up to year ${yearOf(now.tick)}. ${wars.length === 1 ? `${big.name}` : `${num(wars.length)} wars`} killed ${num(killed)} people in battle and massacre.`,
        causes: wars.slice(0, 6).map((x) => x.eventId), civs: [...big.attackers, ...big.defenders],
      })
    }
  }

  // Hunger, or a shrinking population without one clear killer.
  const starved = deaths(short, 'starvation'), change = now.population / Math.max(1, long.population)
  const famines = w.history.recent.filter((e) => e.type === 'famine' && e.tick >= short.tick).sort((a, b) => b.importance - a.importance || a.id - b.id).slice(0, 4)
  const hungry = famines.flatMap((e) => e.settlements).slice(0, 6)
  if (starved / mean(short) >= 0.08 && deaths(lately, 'starvation') * 2 >= starved) {
    out.push({ kind: 'hunger', key: 'hunger', weight: Math.min(2.2, 1 + starved / mean(short) / 0.2), from: short.tick, name: 'The Great Hunger', why: `${num(starved)} people starved ${between(short.tick, now.tick)}, ${share(starved / mean(short))} of the average population.`, causes: famines.map((e) => e.id), settlements: hungry })
  }
  if (change <= 0.75) {
    const ranked = now.byCause.map((n, i) => [DEATH_CAUSES[i]!, n - (long.byCause[i] ?? 0)] as const).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 2)
    out.push({ kind: 'decline', key: 'decline', weight: 1.1 + (0.75 - change), from: long.tick, name: 'The Long Decline', why: `The population fell from ${num(long.population)} to ${num(now.population)} in ${num(years)} years. Most deaths were from ${list(ranked.map(([c, n]) => `${c} (${num(n)})`))}.`, causes: famines.map((e) => e.id), settlements: hungry })
  }

  // The end of a people that once held a quarter of humanity.
  for (const c of w.civs) {
    if (c.endedTick < Math.max(long.tick, earliest - 40)) continue
    let peak = 0, at = 0
    c.series.population.forEach((n, i) => { if (n > peak) { peak = n; at = c.series.tick[i]! } })
    const world = statAt(w.stats, w.stats.population, at) ?? 0
    if (peak < 100 || peak < world * 0.25) continue
    out.push({
      kind: 'fall', key: `civ:${c.id}`, weight: 1.35, from: c.endedTick, name: `The Fall of ${inTitle(c.name)}`, why: `${c.name} came to an end in year ${yearOf(c.endedTick)}: ${c.endCause || 'cause not recorded'}. At its height in year ${yearOf(at)} it counted ${num(peak)} of the world's ${num(world)} people.`,
      causes: w.history.recent.filter((e) => e.type === 'civ_collapsed' && e.civs.includes(c.id)).map((e) => e.id), civs: [c.id],
    })
  }

  // A craft that has just reached a third of humanity. The newest such craft names the age.
  const oldest = watch.marks[0]!
  for (let i = MILESTONES.length - 1; i >= 0; i--) {
    const [tech, name, what] = MILESTONES[i]!
    if (now.milestones[i]! < SPREAD || (oldest.milestones[i] ?? 0) >= SPREAD || w.history.eras.some((e) => e.name === name)) continue
    const first = w.tech.first[TECH_INDEX[tech]], reached = watch.marks.find((m) => m.milestones[i]! >= SPREAD) ?? now
    const origin = first ? w.settlements.get(first.settlementId)?.name : undefined
    out.push({
      kind: 'craft', key: tech, weight: 1.5, from: reached.tick, name,
      why: `${share(now.milestones[i]!)} of all people now live where ${what} is practised.${first ? ` It was first known in year ${yearOf(first.tick)}${origin ? ` at ${origin}` : ''}.` : ''}`,
      causes: first ? [first.eventId] : [], settlements: first ? [first.settlementId] : [],
    })
    break
  }

  // Organised peoples appear where there were none sixty years earlier.
  const civs = ctx.civs()
  if (civs.length >= 2 && oldest.civs === 0) {
    const kinds = CIV_KINDS.map((k) => civs.filter((c) => c.kind === k).length), kind = CIV_KINDS[kinds.indexOf(Math.max(...kinds))]!
    const plural = kind === 'city_state' ? 'City States' : `${capital(kind)}s`
    out.push({
      kind: 'peoples', key: 'peoples', weight: 1.45, from: Math.min(...civs.map((c) => c.foundedTick)), name: `The ${w.civs.all().every((c) => c.foundedTick >= oldest.tick) ? 'First' : 'New'} ${plural}`,
      why: `${capital(small(civs.length))} organised peoples now exist where there were none in year ${yearOf(oldest.tick)}: ${list(civs.slice(0, 4).map((c) => c.name))}${civs.length > 4 ? ' among them' : ''}.`,
      causes: w.history.recent.filter((e) => e.type === 'civ_founded').slice(-4).map((e) => e.id), civs: civs.slice(0, 4).map((c) => c.id),
    })
  }

  // One people holds half of humanity.
  const top = civs.reduce<Civ | null>((a, b) => (!a || b.population > a.population ? b : a), null)
  if (top && civs.length > 1 && top.population >= 400 && top.population >= now.population * 0.5) {
    out.push({ kind: 'power', key: `civ:${top.id}`, weight: 1.15, from: long.tick, name: `The Age of ${inTitle(top.name)}`, why: `${top.name}, a ${spaced(top.kind)}, counts ${num(top.population)} of the world's ${num(now.population)} people.`, causes: [], civs: [top.id] })
  }

  // Growth of more than about 0.35 percent a year for four decades.
  if (years >= 40 && change >= 1.15) {
    const founded = w.settlements.filter((s) => s.foundedTick >= long.tick)
    const gain = now.population - long.population
    const grower = civs.map((c) => { const i = c.series.tick.findIndex((t) => t >= long.tick); return { c, n: i < 0 ? 0 : c.population - (c.foundedTick >= long.tick ? 0 : c.series.population[i]!) } }).sort((a, b) => b.n - a.n || a.c.id - b.c.id)[0]
    const mothers = new Map<number, number>()
    for (const s of founded) if (s.parentId) mothers.set(s.parentId, (mothers.get(s.parentId) ?? 0) + 1)
    const mother = [...mothers].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]
    const root = mother && mother[1] >= 3 ? w.settlements.get(mother[0]) : undefined
    out.push({
      kind: 'growth', key: 'growth', weight: 1.05, from: long.tick, name: grower && grower.n > gain / 2 ? `The ${grower.c.demonym} Expansion` : root ? `The Spread from ${root.name}` : 'The Long Growth',
      why: `The population rose from ${num(long.population)} to ${num(now.population)} in ${num(years)} years, and ${founded.length === 0 ? 'no new settlement was' : founded.length === 1 ? 'one new settlement was' : `${small(founded.length)} new settlements were`} founded.`,
      causes: [], civs: grower && grower.n > gain / 2 ? [grower.c.id] : [], settlements: root ? [root.id] : [],
    })
  }

  // A lasting shift in temperature against the previous century.
  const warmNow = averageSince(w.stats, w.tick - 80), warmThen = averageSince(w.stats, w.tick - 480, w.tick - 400)
  if (warmNow !== null && warmThen !== null && Math.abs(warmNow - warmThen) >= 0.6) {
    const cold = warmNow < warmThen
    out.push({
      kind: 'climate', key: cold ? 'cold' : 'warm', weight: 0.8, from: short.tick, name: cold ? 'The Cold Age' : 'The Warm Age', why: `Over the last twenty years the world was ${num(Math.abs(warmNow - warmThen))} degrees ${cold ? 'colder' : 'warmer'} on average than a century earlier.`,
      causes: w.history.recent.filter((e) => e.type === 'climate_shift' && e.tick >= long.tick).map((e) => e.id).slice(-3),
    })
  }

  // Nothing much: few violent deaths, no great plague, a steady population.
  const violent = deaths(long, 'battle', 'massacre')
  if (years >= 40 && violent / mean(long) < 0.005 && worstDeaths / mean(short) < 0.06 && starved / mean(short) < 0.04 && change > 0.88 && change < 1.12) {
    const peace = now.civs >= 2 && wars.length === 0
    out.push({
      kind: 'quiet', key: 'quiet', weight: 0.5, from: long.tick, name: peace ? 'The Long Peace' : 'The Quiet Age',
      why: `In the ${num(years)} years up to year ${yearOf(now.tick)} the population ${long.population === now.population ? `stood at ${num(now.population)} at both ends` : `moved only from ${num(long.population)} to ${num(now.population)}`}, and ${violent === 0 ? 'nobody died' : `${num(violent)} people died`} in battle.${peace ? ` The ${small(now.civs)} organised peoples fought no wars.` : ''}`, causes: [],
    })
  }
  return out
}
function averageSince(st: StatSeries, from: number, to = Infinity): number | null {
  let sum = 0, n = 0
  for (let i = st.tick.length - 1; i >= 0 && st.tick[i]! >= from; i--) if (st.tick[i]! <= to) { sum += st.temperature[i]!; n++ }
  return n > 0 ? sum / n : null
}

function uniqueName(w: World, name: string): string {
  const base = name.replace(/^The /, '')
  const used = w.history.eras.filter((e) => e.name === name || new RegExp(`^The (\\S+) ${base.replace(/[^\w ]/g, '\\$&')}$`).test(e.name)).length
  return used === 0 ? name : `The ${ordinal(used + 1)} ${base}`
}
function firstEra(ctx: SimContext): HistoryState['eras'][number] {
  const { w } = ctx
  const groups = w.scenario.groups.length || w.settlements.filter((s) => s.parentId === 0).length
  const word = small(groups)
  return {
    name: groups === 1 ? 'The Time of the First Band' : `The Time of the ${capital(word)} Bands`, fromTick: 0, toTick: w.tick,
    why: `The world began with ${groups === 1 ? 'one group' : `${word} separate groups`}, ${num(w.ledger.founders)} people in all.`,
  }
}

/** Adds the five-yearly mark, extends the open era to now and opens a new one when the world has changed character. */
export function trackEras(ctx: SimContext, watch: Watch, population: number, bySettlement: Int32Array): void {
  const { w } = ctx
  const { eras } = w.history
  if (eras.length === 0) {
    eras.push(firstEra(ctx))
    watch.era = { kind: 'start', key: 'start' }
  }
  const open = eras[eras.length - 1]!
  open.toTick = w.tick
  if (ctx.year % MARK_YEARS !== 0) return
  const now = takeMark(ctx, population, bySettlement)
  watch.marks.push(now)
  if (watch.marks.length > MAX_MARKS) watch.marks.shift()
  const age = (w.tick - open.fromTick) / TICKS_PER_YEAR
  if (age < MIN_ERA_YEARS) return
  const earliest = open.fromTick + MIN_ERA_YEARS * TICKS_PER_YEAR
  const found = candidates(ctx, watch, now, earliest)
  const best = found.reduce<Candidate | null>((a, b) => (!a || b.weight > a.weight ? b : a), null)
  const same = (c: Candidate): boolean => c.kind === watch.era.kind && c.key === watch.era.key
  if (!best || same(best)) return
  // The open era stands while its own subject is still nearly as strong, and named crafts and quiet starts are not given up lightly.
  const own = found.find(same)
  if (own && own.weight >= best.weight * 0.8) return
  if (best.weight < 1.3 && watch.era.kind === 'craft' && age < 150) return
  if (best.weight < 1 && age < (watch.era.kind === 'start' ? 200 : 100)) return

  const from = Math.min(w.tick, Math.max(best.from, earliest))
  open.toTick = from
  const before = statAt(w.stats, w.stats.population, open.fromTick), after = statAt(w.stats, w.stats.population, from)
  open.why += ` It lasted ${num(Math.round((from - open.fromTick) / TICKS_PER_YEAR))} years${before !== undefined && after !== undefined ? `, in which the population went from ${num(before)} to ${num(after)}` : ''}.`
  const name = uniqueName(w, best.name)
  eras.push({ name, fromTick: from, toTick: w.tick, why: best.why })
  watch.era = { kind: best.kind, key: best.key }
  // An age that belongs to no people or place in particular is recorded where most people live.
  const seat = best.civs?.length || best.settlements?.length ? undefined : ctx.settlements().reduce<Settlement | undefined>((a, s) => (!a || bySettlement[s.id]! > bySettlement[a.id]! ? s : a), undefined)
  ctx.emit({
    type: 'era', importance: 3, title: `${name} begins`, description: `A new age is counted from year ${yearOf(from)}: ${inTitle(name)}. ${best.why}`, cause: best.why, causes: best.causes,
    civs: seat ? [seat.civId] : best.civs ?? [], settlements: seat ? [seat.id] : best.settlements ?? [], data: { era: name, fromYear: yearOf(from) },
  })
}
