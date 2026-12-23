/** Population genetics: counts peoples every year and reads the gene pool every five. Selection happens elsewhere, when traits change who lives and who has children. */
import { GENOME_BYTES, LOCI, N_TRAITS } from '../constants.ts'
import { clamp } from '../core/dmath.ts'
import type { SimContext, System, World } from '../types.ts'
import { deprivation } from './genetics-genome.ts'
import { inheritedValues, watchBottlenecks, watchDivergence, watchEvolution } from './genetics-events.ts'
import type { Group, PairMeasure } from './genetics-events.ts'

export {
  adaptProfile, altitudeTolerance, areCloseKin, coldTolerance, conceive, express, famineResistance, founderGenome, founderProfile, gravityTolerance, heatTolerance,
  hereditaryConditions, hereditaryRisk, HOME_GRAVITY, homelandOf, infectionResistance, kinship, nextLineage, suitedSkin, sunMismatch,
} from './genetics-genome.ts'
export type { Homeland } from './genetics-genome.ts'

/** Alleles are told apart in 8 classes of 32 byte values. */
const CLASSES = 8, CLASS_SHIFT = 5
/** Cultures compared, largest first; genomes read in total, shared out by size, and at least from each. */
const MAX_GROUPS = 12, SAMPLE = 768, SAMPLE_EACH = 48
/** Smallest sample whose genetic distances mean something. */
const MIN_SAMPLE = 10
const ADULT = 15 * 4, GROWN = 16 * 4, MENOPAUSE = 45 * 4, PAST_CHILDREN = 50 * 4
/** Height a child loses in a year of complete famine. */
const FAMINE_YEAR_HEIGHT = 2.5
/** Genes change over generations, so the gene pool is read every few years. */
const MEASURE_YEARS = 5, SERIES_MAX = 600, BREEDERS_MAX = 40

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

/** Reads a sample of genomes from each culture and counts who was born among whom. */
function sampleGenomes(ctx: SimContext, top: Group[]): { counts: Float32Array[]; flow: Map<number, number> } {
  const { w } = ctx
  const p = w.people
  const rng = ctx.rng('genetics:sample')
  const index = new Map(top.map((g, i) => [g.id, i]))
  const total = top.reduce((n, g) => n + g.size, 0)
  const stride = top.map((g) => Math.ceil(g.size / Math.max(SAMPLE_EACH, (SAMPLE * g.size) / total)))
  const next = stride.map((n) => rng.int(0, n - 1))
  const counts = top.map(() => new Float32Array(LOCI * CLASSES))
  const flow = new Map<number, number>()
  for (let r = 0; r < p.count; r++) {
    if (p.dead[r]) continue
    const i = index.get(p.culture[r]!)
    if (i === undefined) continue
    const g = top[i]!
    if (p.birthSettlement[r] !== p.settlement[r]) {
      const origin = w.settlements.get(p.birthSettlement[r]!)?.cultureId ?? g.id
      if (origin !== g.id) {
        g.inflow++
        const j = index.get(origin)
        if (j !== undefined) { const key = Math.min(i, j) * MAX_GROUPS + Math.max(i, j); flow.set(key, (flow.get(key) ?? 0) + 1) }
      }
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
  return { counts, flow }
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

/** Reads the gene pool: variety within cultures, distance between them, newcomers, and the effective population. */
function measureGenePool(ctx: SimContext, all: Group, groups: Group[]): void {
  const { w } = ctx
  const g = w.genetics
  const familyFactor = measureTraits(w, all.size)
  const top = groups.slice(0, MAX_GROUPS)
  const { counts, flow } = sampleGenomes(ctx, top)
  const copies = top.map((x) => x.sample.length * 2)
  top.forEach((x, i) => { x.het = difference(counts[i]!, copies[i]!, counts[i]!, copies[i]!) })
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
    pairs.push({ a, b, fst, exchanged: flow.get(i * MAX_GROUPS + j) ?? 0 })
    within += hw * a.size * b.size
    between += hb * a.size * b.size
    apart[i]! += fst * b.size; partners[i]! += b.size
    apart[j]! += fst * a.size; partners[j]! += a.size
  }
  g.fst = fstOf(within, between)
  g.populations = top.map((x, i) => {
    const inflow = x.inflow / x.size
    // Wright's island model: with Nm newcomers per generation, 1 / (1 + 4Nm) of the variety stays separate. N is about a third of the head count.
    return { cultureId: x.id, size: x.size, diversity: x.het, divergence: partners[i]! > 0 ? apart[i]! / partners[i]! : 0, isolation: 1 / (1 + (4 / 3) * x.size * inflow), inflow }
  })

  if (!g.memory) {
    const { mean, spread } = inheritedValues(w, top)
    g.founderTraitMeans.set(g.traitMeans)
    g.memory = { startTick: w.tick, founder: mean, reported: mean.slice(), spread, breeders: [], peaks: [], pairs: [] }
  }
  // Effective population: sex ratio and family sizes, then the harmonic mean over the last 200 years, which its smallest generations dominate.
  const { breeders } = g.memory
  breeders.push(Math.max(1, ((4 * all.men * all.women) / Math.max(1, all.men + all.women)) * familyFactor))
  if (breeders.length > BREEDERS_MAX) breeders.shift()
  g.effectivePopulation = breeders.length / breeders.reduce((s, n) => s + 1 / n, 0)

  watchEvolution(ctx, g.memory, top)
  watchDivergence(ctx, g.memory, pairs)
  const s = g.series
  const step = s.tick.length > 1 ? s.tick[1]! - s.tick[0]! : 0
  if (s.tick.length > 0 && w.tick - s.tick[s.tick.length - 1]! < step) return
  s.tick.push(w.tick); s.diversity.push(g.diversity); s.fst.push(g.fst)
  if (s.tick.length > SERIES_MAX) for (const k of ['tick', 'diversity', 'fst'] as const) s[k] = s[k].filter((_, i) => i % 2 === 0)
}

function run(ctx: SimContext): void {
  const g = ctx.w.genetics
  const { all, groups } = census(ctx)
  if (all.size === 0) { g.effectivePopulation = 0; g.populations = []; return }
  if (!g.memory || ctx.year % MEASURE_YEARS === 0) measureGenePool(ctx, all, groups)
  watchBottlenecks(ctx, g.memory!, groups, all)
}

export const geneticsSystem: System = { name: 'genetics', every: 4, offset: 2, run }
