/** Population genetics: counts peoples every year and reads the gene pool every five. Selection happens elsewhere, when traits change who lives and who has children. */
import { GENOME_BYTES, LOCI, N_TRAITS } from '../constants.ts'
import { clamp } from '../core/dmath.ts'
import type { SimContext, System, World } from '../types.ts'
import { countLost, fadeDescent, fadeLost, movedIn, poolOf, readPool, rootOf } from './genetics-descent.ts'
import type { Memory, Reading } from './genetics-descent.ts'
import { deprivation } from './genetics-genome.ts'
import { closePeoples, endOfHumanity, noteFounders, watchBottlenecks, watchDivergence, watchEvolution, watchStocks } from './genetics-events.ts'
import type { Group, PairMeasure } from './genetics-events.ts'

export { recordDescent } from './genetics-descent.ts'

export {
  adaptProfile, altitudeTolerance, areCloseKin, burden, coldTolerance, conceive, express, famineResistance, founderGenome, founderProfile, gravityTolerance, heatTolerance,
  hereditaryConditions, hereditaryRisk, HOME_GRAVITY, homelandOf, infectionResistance, kinship, milkUse, nextLineage, suitedSkin, sunMismatch,
} from './genetics-genome.ts'
export type { Homeland } from './genetics-genome.ts'

/** Alleles are told apart in 8 classes of 32 byte values. */
const CLASSES = 8, CLASS_SHIFT = 5
/** Cultures compared, largest first, and new ones read on top of them; genomes read in total, shared out by size, and at least from each. */
const MAX_GROUPS = 12, MAX_NEW = 4, SAMPLE = 768, SAMPLE_EACH = 48
/** Smallest sample whose genetic distances mean something. */
const MIN_SAMPLE = 10
const ADULT = 15 * 4, GROWN = 16 * 4, MENOPAUSE = 45 * 4, PAST_CHILDREN = 50 * 4
/** Height a child loses in a year of complete famine. */
const FAMINE_YEAR_HEIGHT = 2.5
/** Genes change over generations, so the gene pool is read every few years. */
const MEASURE_YEARS = 5, SERIES_MAX = 600, RECORD_MAX = 300, BREEDERS_MAX = 40

/** Yearly: head count and breeding adults per culture, largest first, and stunting of children who go hungry. */
function census(ctx: SimContext): { all: Group; groups: Group[] } {
  const { w, tick } = ctx
  const p = w.people
  const group = (id: number): Group => ({ id, size: 0, women: 0, men: 0, sample: [], het: 0, inflow: 0 })
  const byCulture = new Map<number, Group>()
  const hungry = new Map<number, number>()
  for (const s of ctx.settlements()) { const d = deprivation(s); if (d > 0) hungry.set(s.id, d) }
  const rng = ctx.rng('genetics:stunting')
  const all = group(0)
  let at = all
  for (let r = 0; r < p.count; r++) {
    if (p.dead[r]) continue
    const culture = p.culture[r]!
    if (at === all || at.id !== culture) {
      at = byCulture.get(culture) ?? group(culture)
      byCulture.set(culture, at)
    }
    at.size++
    const age = tick - p.bornTick[r]!
    if (age >= ADULT && age < PAST_CHILDREN) { if (p.sex[r] === 1) at.men++; else at.women++ }
    if (hungry.size > 0 && age < GROWN) {
      const loss = Math.floor(FAMINE_YEAR_HEIGHT * (hungry.get(p.settlement[r]!) ?? 0) + rng.next())
      if (loss > 0) p.traits[r * N_TRAITS] = Math.max(0, p.traits[r * N_TRAITS]! - loss)
    }
  }
  const groups = [...byCulture.values()].sort((a, b) => b.size - a.size || a.id - b.id)
  for (const x of groups) { all.size += x.size; all.women += x.women; all.men += x.men }
  return { all, groups }
}

/** Trait statistics and lineages of everyone alive. Returns how far unequal family sizes shrink the effective population. */
function measureTraits(w: World, total: number): number {
  const p = w.people, g = w.genetics
  const mt = new Set<number>(), y = new Set<number>()
  const sum = new Float64Array(N_TRAITS), squares = new Float64Array(N_TRAITS)
  let elders = 0, kids = 0, kidSquares = 0
  for (let r = 0; r < p.count; r++) {
    if (p.dead[r]) continue
    if (w.tick - p.bornTick[r]! >= MENOPAUSE) { const k = p.children[r]!; elders++; kids += k; kidSquares += k * k }
    if (p.mtLine[r]) mt.add(p.mtLine[r]!)
    if (p.sex[r] === 1 && p.yLine[r]) y.add(p.yLine[r]!)
    for (let t = 0, i = r * N_TRAITS; t < N_TRAITS; t++, i++) { const x = p.traits[i]!; sum[t]! += x; squares[t]! += x * x }
  }
  for (let t = 0; t < N_TRAITS; t++) {
    const mean = sum[t]! / total
    g.traitMeans[t] = mean
    g.traitVariance[t] = Math.max(0, squares[t]! / total - mean * mean)
  }
  g.mtLines = mt.size
  g.yLines = y.size
  // When some families are much larger than others, fewer ancestors are passed on (Crow and Morton's correction).
  const mean = kids / Math.max(1, elders)
  const excess = elders >= 20 && mean > 0.5 ? ((kidSquares / elders - mean * mean) / mean - 1) / mean : 0
  return 1 / clamp(1 + excess, 0.5, 5)
}

/** Reads a sample of genomes from each culture and counts who was born among another people. */
function sampleGenomes(ctx: SimContext, top: Group[]): Float32Array[] {
  const { w } = ctx
  const p = w.people
  const rng = ctx.rng('genetics:sample')
  const index = new Map(top.map((g, i) => [g.id, i]))
  const total = top.reduce((n, g) => n + g.size, 0)
  const stride = top.map((g) => Math.ceil(g.size / Math.max(SAMPLE_EACH, (SAMPLE * g.size) / total)))
  const next = stride.map((n) => rng.int(0, n - 1))
  const counts = top.map(() => new Float32Array(LOCI * CLASSES))
  const founded = (id: number): number => w.cultures.get(id)?.foundedTick ?? 0
  for (let r = 0; r < p.count; r++) {
    if (p.dead[r]) continue
    const i = index.get(p.culture[r]!)
    if (i === undefined) continue
    const g = top[i]!
    if (p.birthSettlement[r] !== p.settlement[r]) {
      const origin = w.settlements.get(p.birthSettlement[r]!)?.cultureId ?? g.id
      // Whoever moved before two peoples parted was no stranger then.
      if (origin !== g.id && p.bornTick[r]! >= Math.max(founded(origin), founded(g.id))) g.inflow++
    }
    if (next[i]!-- > 0) continue
    next[i] = stride[i]! - 1
    g.sample.push(r)
    const c = counts[i]!, from = r * GENOME_BYTES
    for (let l = 0; l < LOCI; l++) {
      c[l * CLASSES + (p.genome[from + l]! >> CLASS_SHIFT)]!++
      c[l * CLASSES + (p.genome[from + LOCI + l]! >> CLASS_SHIFT)]!++
    }
  }
  return counts
}

/** Chance that two gene copies drawn at random differ, averaged over loci. The same sample needs a correction for drawing one copy twice. */
function difference(a: Float32Array, na: number, b: Float32Array, nb: number): number {
  let same = 0
  for (let i = 0; i < a.length; i++) same += a[i]! * b[i]!
  const h = 1 - same / (LOCI * na * nb)
  return a === b ? (h * na) / (na - 1) : h
}

/** Hudson's Fst: the share of genetic difference that lies between populations. */
const fstOf = (within: number, between: number): number => (between > 0 ? Math.max(0, 1 - within / between) : 0)

/** Keeps every second row once there are too many, and says whether enough time has passed for the next. */
const isDue = (ticks: number[], tick: number): boolean => ticks.length === 0 || tick - ticks.at(-1)! >= (ticks.length > 1 ? ticks[1]! - ticks[0]! : 0)
const thinned = (row: number[]): number[] => row.filter((_, i) => i % 2 === 0)
const mean = (g: World['genetics'], of: 'inflow' | 'isolation'): number => g.populations.reduce((n, x) => n + x[of] * x.size, 0) / g.populations.reduce((n, x) => n + x.size, 0)
const rounded = (x: number, k: number): number => Math.round(x * k) / k

/** Adds a row to the long records that the charts are drawn from. */
function keepRecord(w: World, mem: Memory, r: Reading): void {
  const g = w.genetics, s = g.series
  if (isDue(s.tick, w.tick)) {
    s.tick.push(w.tick); s.diversity.push(g.diversity); s.fst.push(g.fst)
    if (s.tick.length > SERIES_MAX) for (const k of ['tick', 'diversity', 'fst'] as const) s[k] = thinned(s[k])
  }
  const rows = (): number[][] => Array.from({ length: N_TRAITS }, () => [])
  const x = (g.record ??= { tick: [], effective: [], mtLines: [], inflow: [], isolation: [], traits: rows(), roots: rows() })
  if (!isDue(x.tick, w.tick)) return
  x.tick.push(w.tick); x.effective.push(Math.round(g.effectivePopulation)); x.mtLines.push(g.mtLines)
  x.inflow.push(rounded(mean(g, 'inflow'), 1e4)); x.isolation.push(rounded(mean(g, 'isolation'), 1e3))
  for (let t = 0; t < N_TRAITS; t++) { x.traits[t]!.push(rounded(r.all.sum[t]! / r.all.n, 10)); x.roots[t]!.push(rounded(rootOf(mem.stocks!, r.all, t), 10)) }
  if (x.tick.length <= RECORD_MAX) return
  for (const k of ['tick', 'effective', 'mtLines', 'inflow', 'isolation'] as const) x[k] = thinned(x[k])
  x.traits = x.traits.map(thinned); x.roots = x.roots.map(thinned)
}

/** Remembers every people from its first reading on, and tells of those that began with few ancestors. */
function keepPeoples(ctx: SimContext, mem: Memory, r: Reading, groups: readonly Group[], variety: ReadonlyMap<number, number>, first: boolean): void {
  const { w, tick } = ctx, stocks = mem.stocks!, known = (mem.peoples ??= [])
  for (const g of groups) {
    const pool = r.peoples.get(g.id)
    if (g.id === 0 || !pool) continue
    const moved = Float32Array.from({ length: N_TRAITS }, (_, t) => movedIn(stocks, pool, t))
    const mt = r.mt.get(g.id) ?? new Set<number>(), lines = Uint32Array.from([...mt, ...(r.y.get(g.id) ?? [])])
    let x = poolOf(mem, g.id)
    if (!x) {
      // Beyond the largest few, a new people waits for the reading in which its genomes are sampled.
      if (g.sample.length === 0) continue
      const parentId = w.cultures.get(g.id)?.parentId ?? 0, parent = r.peoples.get(parentId)
      let trait = 0, gap = 0
      if (parent) for (let t = 0; t < N_TRAITS; t++) { const by = pool.sum[t]! / pool.n - parent.sum[t]! / parent.n; if (Math.abs(by) > Math.abs(gap)) { trait = t; gap = by } }
      known.push(x = {
        cultureId: g.id, parentId, tick, founders: g.size, breeders: g.women + g.men, mtLines: mt.size, diversity: g.het, parentDiversity: variety.get(parentId) ?? 0, trait, gap,
        peak: g.size, peakTick: tick, apart: -1, apartTick: tick, reports: 0, moved, lines,
      })
      if (!first && g.sample.length >= MIN_SAMPLE) noteFounders(ctx, x)
    }
    x.moved = moved
    x.lines = lines
    if (g.size > x.peak) { x.peak = g.size; x.peakTick = tick }
  }
}

/** Reads the gene pool: variety within cultures, distance between them, newcomers, and the effective population. */
function measureGenePool(ctx: SimContext, all: Group, groups: Group[]): void {
  const { w } = ctx
  const g = w.genetics
  const familyFactor = measureTraits(w, all.size)
  const variety = new Map(g.populations.map((x) => [x.cultureId, x.diversity]))
  const top = groups.filter((x, i) => i < MAX_GROUPS || !g.memory?.peoples?.some((y) => y.cultureId === x.id)).slice(0, MAX_GROUPS + MAX_NEW)
  const counts = sampleGenomes(ctx, top)
  const copies = top.map((x) => x.sample.length * 2)
  top.forEach((x, i) => { x.het = difference(counts[i]!, copies[i]!, counts[i]!, copies[i]!); variety.set(x.id, x.het) })
  g.diversity = top.reduce((n, x) => n + x.het * x.size, 0) / top.reduce((n, x) => n + x.size, 0)

  const pairs: PairMeasure[] = []
  /** Size-weighted sums over each group's partners. */
  const apart = new Float64Array(top.length), partners = new Float64Array(top.length)
  let within = 0, between = 0
  for (let i = 0; i < top.length; i++) for (let j = i + 1; j < top.length; j++) {
    const a = top[i]!, b = top[j]!
    if (a.sample.length < MIN_SAMPLE || b.sample.length < MIN_SAMPLE) continue
    const hw = (a.het + b.het) / 2, hb = difference(counts[i]!, copies[i]!, counts[j]!, copies[j]!)
    const fst = fstOf(hw, hb)
    pairs.push({ a, b, fst })
    within += hw * a.size * b.size
    between += hb * a.size * b.size
    apart[i]! += fst * b.size; partners[i]! += b.size
    apart[j]! += fst * a.size; partners[j]! += a.size
  }
  g.fst = fstOf(within, between)
  /** Share of the halves of genomes that children of a people got from parents of another people within a generation. */
  const mixed = (id: number): number => {
    let own = 0, foreign = 0
    for (const x of g.descent ?? []) if (x.child === id) { if (x.parent === id) own += x.halves; else foreign += x.halves }
    return foreign > 0 ? foreign / (own + foreign) : 0
  }
  g.populations = top.map((x, i) => {
    // Genes arrive with those who move in and take up the ways of their new home, and with children of mixed marriages.
    const inflow = Math.min(1, x.inflow / x.size + mixed(x.id))
    // Wright's island model: with Nm newcomers per generation, 1 / (1 + 4Nm) of the variety stays separate. N is about a third of the head count.
    return { cultureId: x.id, size: x.size, diversity: x.het, divergence: partners[i]! > 0 ? apart[i]! / partners[i]! : 0, isolation: 1 / (1 + (4 / 3) * x.size * inflow), inflow }
  })

  // Saves from before descent was recorded start counting it now, and with it the changes since the founders.
  const first = !g.memory?.stocks, old = g.memory
  if (!old) g.founderTraitMeans.set(g.traitMeans)
  const mem: Memory = first ? { startTick: w.tick, reported: new Float32Array(N_TRAITS), spread: new Float32Array(N_TRAITS), breeders: old?.breeders ?? [], peaks: old?.peaks ?? [] } : g.memory!
  g.memory = mem
  const r = readPool(ctx, mem)
  if (first) mem.spread.set(r.spread)
  // Effective population: sex ratio and family sizes, then the harmonic mean over the last 200 years, which its smallest generations dominate.
  const { breeders } = mem
  breeders.push(Math.max(1, ((4 * all.men * all.women) / Math.max(1, all.men + all.women)) * familyFactor))
  if (breeders.length > BREEDERS_MAX) breeders.shift()
  g.effectivePopulation = breeders.length / breeders.reduce((s, n) => s + 1 / n, 0)

  watchEvolution(ctx, mem, r)
  watchStocks(ctx, mem, r)
  keepPeoples(ctx, mem, r, groups, variety, first)
  watchDivergence(ctx, mem, pairs)
  keepRecord(w, mem, r)
  fadeLost(mem)
  fadeDescent(g, MEASURE_YEARS)
}

/** Season of the year in which peoples are counted. */
const CENSUS_SEASON = 2

function run(ctx: SimContext): void {
  const { w } = ctx, g = w.genetics
  const gone = countLost(ctx, g.memory)
  if (gone === w.people.count) {
    if (g.extinctTick === undefined && w.ledger.deaths > 0) endOfHumanity(ctx)
    return
  }
  // People made after an extinction are the founders of a new humanity.
  if (g.extinctTick !== undefined) { delete g.extinctTick; delete g.memory }
  if (ctx.season !== CENSUS_SEASON) return
  const { all, groups } = census(ctx)
  if (!g.memory?.stocks || ctx.year % MEASURE_YEARS === 0) measureGenePool(ctx, all, groups)
  closePeoples(ctx, g.memory!, groups)
  watchBottlenecks(ctx, g.memory!, groups, all)
}

export const geneticsSystem: System = { name: 'genetics', run }
