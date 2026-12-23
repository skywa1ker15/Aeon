import type { HistoryState, SimContext, StatSeries, System, World } from '../types.ts'
import { DT, FLAG, OCCUPATIONS, SETTLEMENT_KINDS, TECH_WORDS, TICKS_PER_YEAR } from '../constants.ts'
import { bitCount, bitUnion } from '../core/bitset.ts'
import { KEY_YEARS } from '../history/log.ts'
import { trackEras } from './chronicle-eras.ts'
import { forgetTheOld } from './chronicle-retention.ts'

const MAX_SAMPLES = 1500
const MAX_SERIES = 200
const SERIES_YEARS = 5
export const MAX_LANDMARKS = 3000

type Watch = NonNullable<HistoryState['watch']>
/** Lower edges of the age bands of the life table: 0, 1, 5, 10 ... 80. */
const BAND_EDGES = [0, 1, ...Array.from({ length: 16 }, (_, i) => 5 + i * 5)]
const bandOf = (age: number): number => (age < 1 ? 0 : age < 5 ? 1 : Math.min(BAND_EDGES.length - 1, 1 + Math.floor(age / 5)))
/** Yearly fading of old deaths and exposure, which gives a memory of about twelve years. */
const FADE = 0.92
/** Below this many remembered deaths a life expectancy would be guesswork. */
const MIN_DEATHS = 8

/** Rounds to 1/k, which keeps the saved series compact. */
const round = (x: number, k: number): number => Math.round(x * k) / k

function watchOf(w: World): Watch {
  return (w.history.watch ??= { ageDeaths: BAND_EDGES.map(() => 0), ageYears: BAND_EDGES.map(() => 0), marks: [], era: { kind: 'start', key: 'start' } })
}

/**
 * Period life expectancy at birth from the ages of the recently dead and the years lived by everyone at
 * each age. A plain mean age at death would read far too low whenever the population is young and growing.
 * Returns 0 while too few deaths are known.
 */
export function lifeExpectancy(deaths: readonly number[], years: readonly number[]): number {
  if (deaths.reduce((a, b) => a + b, 0) < MIN_DEATHS) return 0
  let alive = 1, total = 0
  for (let i = 0; i < BAND_EDGES.length; i++) {
    const width = (BAND_EDGES[i + 1] ?? 100) - BAND_EDGES[i]!, d = deaths[i]!, y = years[i]!
    // Nobody seen in this old-age band, alive or dying: the table ends here.
    if (d === 0 && y === 0 && BAND_EDGES[i]! >= 40) break
    const rate = d === 0 ? 0 : d / Math.max(y, d / 2)
    // Infants die early in their first year; at other ages deaths fall mid-band on average.
    const late = i === 0 ? 0.3 : 0.5
    if (i === BAND_EDGES.length - 1) { total += alive * Math.min(width, rate > 0 ? 1 / rate : width); break }
    const q = Math.min(1, (width * rate) / (1 + (1 - late) * width * rate))
    total += width * alive * (1 - q * (1 - late))
    alive *= 1 - q
  }
  return round(total, 10)
}

/** One pass over the living: head counts, readers, city dwellers and years lived per age band. */
function census(w: World, watch: Watch): { population: number; bySettlement: Int32Array; literacy: number; urban: number } {
  const p = w.people
  const bySettlement = new Int32Array(w.settlements.nextId)
  const urbanKind = SETTLEMENT_KINDS.indexOf('town')
  const scribes = [OCCUPATIONS.indexOf('scholar'), OCCUPATIONS.indexOf('priest'), OCCUPATIONS.indexOf('official')]
  for (let i = 0; i < BAND_EDGES.length; i++) { watch.ageDeaths[i]! *= FADE; watch.ageYears[i]! *= FADE }
  let population = 0, adults = 0, readers = 0
  for (let r = 0; r < p.count; r++) {
    if (p.dead[r]) continue
    population++
    bySettlement[p.settlement[r]!]!++
    const age = (w.tick - p.bornTick[r]!) * DT
    watch.ageYears[bandOf(age)]!++
    if (age < 15) continue
    adults++
    if (p.flags[r]! & FLAG.literate || (scribes.includes(p.occupation[r]!) && w.languages.get(p.language[r]!)?.script)) readers++
  }
  let urban = 0
  for (const s of w.settlements) if (s.endedTick < 0 && SETTLEMENT_KINDS.indexOf(s.kind) >= urbanKind) urban += bySettlement[s.id]!
  return { population, bySettlement, literacy: adults ? readers / adults : 0, urban: population ? urban / population : 0 }
}

/** Keeps the samples that fall on the doubled step. Births and deaths of dropped samples move into the next kept one. */
export function thinStats(st: StatSeries): void {
  st.step *= 2
  const levels = (Object.keys(st) as (keyof StatSeries)[]).filter((k): k is Exclude<keyof StatSeries, 'step' | 'births' | 'deaths'> => Array.isArray(st[k]) && k !== 'births' && k !== 'deaths')
  let births = 0, deaths = 0, k = 0
  for (let i = 0; i < st.tick.length; i++) {
    births += st.births[i]!; deaths += st.deaths[i]!
    if ((st.tick[i]! / TICKS_PER_YEAR) % st.step !== 0) continue
    st.births[k] = births; st.deaths[k] = deaths
    births = deaths = 0
    for (const key of levels) st[key][k] = st[key][i]!
    k++
  }
  for (const key of levels) st[key].length = k
  st.births.length = st.deaths.length = k
}

function sample(ctx: SimContext, watch: Watch, c: ReturnType<typeof census>): void {
  const { w } = ctx
  const st = w.stats
  const settlements = ctx.settlements()
  const known = new Uint32Array(TECH_WORDS)
  for (const s of settlements) bitUnion(known, s.known)
  const { water, forest } = w.planet
  let land = 0, trees = 0
  for (let i = 0; i < water.length; i++) if (water[i] === 0) { land++; trees += forest[i]! }
  let wars = 0, species = 0
  for (const x of w.wars) if (x.endTick < 0) wars++
  for (const x of w.species) if (x.extinctTick < 0) species++
  // The ledger counts from genesis, so whatever earlier samples do not hold belongs to this one.
  const unseen = (total: number, seen: number[]): number => Math.max(0, total - seen.reduce((a, b) => a + b, 0))
  st.births.push(unseen(w.ledger.births, st.births))
  st.deaths.push(unseen(w.ledger.deaths, st.deaths))
  st.tick.push(w.tick)
  st.population.push(c.population)
  st.settlements.push(settlements.length)
  st.civs.push(ctx.civs().length)
  st.wars.push(wars)
  st.techs.push(bitCount(known))
  st.co2.push(round(w.climate.co2, 10))
  st.temperature.push(round(w.climate.anomaly, 1000))
  st.forest.push(land ? round(trees / land, 10000) : 0)
  st.biodiversity.push(species)
  st.output.push(round(w.economy.worldOutput, 10))
  st.lifeExpectancy.push(lifeExpectancy(watch.ageDeaths, watch.ageYears))
  st.literacy.push(round(c.literacy, 10000))
  st.urban.push(round(c.urban, 10000))
  if (st.tick.length > MAX_SAMPLES) thinStats(st)
}

/** Drops every second sample but keeps the latest, so old history grows coarser than recent history. */
function halve(series: Record<string, number[]>): void {
  for (const xs of Object.values(series)) {
    const odd = (xs.length - 1) % 2
    let k = 0
    for (let i = odd; i < xs.length; i += 2) xs[k++] = xs[i]!
    xs.length = k
  }
}
function recordSeries(ctx: SimContext, bySettlement: Int32Array): void {
  const due = ctx.year % SERIES_YEARS === 0
  for (const s of ctx.settlements()) {
    if (!due && s.series.tick.length > 0) continue
    s.series.tick.push(ctx.tick); s.series.population.push(bySettlement[s.id]!); s.series.prosperity.push(round(s.prosperity, 1000))
    if (s.series.tick.length > MAX_SERIES) halve(s.series)
  }
  for (const c of ctx.civs()) {
    if (!due && c.series.tick.length > 0) continue
    const x = c.series
    x.tick.push(ctx.tick); x.population.push(c.population); x.area.push(c.area); x.output.push(round(c.output, 10)); x.tech.push(bitCount(c.known)); x.stability.push(round(c.government.stability, 1000))
    if (x.tick.length > MAX_SERIES) halve(x)
  }
}

/** Forgets a key when its own span is over, so that "once in 200 years" really means that. */
function pruneKeys(h: HistoryState, tick: number): void {
  const oldest = tick - KEY_YEARS * TICKS_PER_YEAR
  for (const k of Object.keys(h.keys)) {
    if (h.keys[k]! >= oldest || (h.keysUntil?.[k] ?? 0) > tick) continue
    delete h.keys[k]
    if (h.keysUntil) delete h.keysUntil[k]
  }
}
/** Level 5 landmarks stay. Among the 4s every second one goes, starting with the older half of history, until a tenth of the room is free. */
export function thinLandmarks(h: HistoryState): void {
  if (h.landmarks.length <= MAX_LANDMARKS) return
  const target = Math.floor(MAX_LANDMARKS * 0.9)
  for (let level = 4; level <= 5 && h.landmarks.length > target; level++) {
    for (let pass = 0; pass < 12 && h.landmarks.length > target; pass++) {
      const middle = h.landmarks[h.landmarks.length >> 1]!.tick
      let excess = h.landmarks.length - target, turn = 0
      h.landmarks = h.landmarks.filter((x) => {
        if (excess === 0 || x.importance > level || (pass < 6 && x.tick > middle) || turn++ % 2 === 0) return true
        excess--
        return false
      })
    }
  }
}

function run(ctx: SimContext): void {
  const { w } = ctx
  const watch = watchOf(w)
  // The dead of this tick are still in their rows; the engine sweeps them after the pipeline.
  const { dead, bornTick, count } = w.people
  for (let r = dead.indexOf(1); r >= 0 && r < count; r = dead.indexOf(1, r + 1)) watch.ageDeaths[bandOf((w.tick - bornTick[r]!) * DT)]!++
  if (ctx.season !== 0) return
  const c = census(w, watch)
  if (ctx.year % w.stats.step === 0) sample(ctx, watch, c)
  recordSeries(ctx, c.bySettlement)
  trackEras(ctx, watch, c.population, c.bySettlement)
  pruneKeys(w.history, w.tick)
  thinLandmarks(w.history)
  forgetTheOld(ctx)
}

/** Keeps the measured record of the world: statistics, series, eras. Counts deaths every season, does the rest once a year. */
export const chronicleSystem: System = { name: 'chronicle', run }
