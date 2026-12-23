/** Lines of descent: which founding peoples the living come from, and how far inherited values have moved along those lines. */
import { GENOME_BYTES, LOCI, N_ANCESTRY, N_TRAITS } from '../constants.ts'
import type { GenePool, GeneticsState, SimContext, World } from '../types.ts'
import { geneticValues } from './genetics-genome.ts'

export type Memory = NonNullable<GeneticsState['memory']>
export type Stock = NonNullable<Memory['stocks']>[number]

/** Sums over a group of people: inherited values, and shares of descent from each founding people. */
export interface Pool { n: number; sum: Float64Array; from: Float64Array }
const newPool = (): Pool => ({ n: 0, sum: new Float64Array(N_TRAITS), from: new Float64Array(N_ANCESTRY) })

/** What these people would inherit on average had nothing changed since their founding peoples. */
export function rootOf(stocks: readonly Stock[], x: Pool, t: number): number {
  let value = 0, known = 0
  for (let g = 0; g < stocks.length; g++) { value += x.from[g]! * stocks[g]!.base[t]!; known += x.from[g]! }
  return known > 0 ? value / known : 128
}
/** Points by which the inherited mean of a trait has moved along lines of descent. Growth of one people over another does not count. */
export const movedIn = (stocks: readonly Stock[], x: Pool, t: number): number => x.sum[t]! / x.n - rootOf(stocks, x, t)

/** People past child-bearing: sums of their children and of their inherited values above or below those of their people. */
export interface Elders { n: number; kids: number; kidSquares: number; value: Float64Array; square: Float64Array; product: Float64Array }
export interface Reading { all: Pool; spread: Float64Array; peoples: Map<number, Pool>; places: Map<number, Pool>; mt: Map<number, Set<number>>; y: Map<number, Set<number>>; elders: Elders }

const MENOPAUSE = 45 * 4, CHILD_END = 15 * 4
/** Share of the count of lost children that is kept from one reading to the next: a memory of about a century. */
const KEPT = 0.95
/** Years between the births of parents and children, on average. */
export const GENERATION = 27

const at = <T>(map: Map<number, T>, id: number, make: () => T): T => { let x = map.get(id); if (x === undefined) map.set(id, x = make()); return x }

/** Writes to `out` how far one person's inherited values lie from what that person's founding peoples passed on, less what has become usual in the same people since. False when the descent is unknown. */
function standOut(w: World, stocks: readonly Stock[], row: number, values: Float32Array, usual: Float32Array | undefined, out: Float64Array): boolean {
  const a = w.people.ancestry, from = row * N_ANCESTRY
  let known = 0
  for (let g = 0; g < stocks.length; g++) known += a[from + g]!
  if (known === 0) return false
  for (let t = 0; t < N_TRAITS; t++) {
    let root = 0
    for (let g = 0; g < stocks.length; g++) if (a[from + g]! > 0) root += a[from + g]! * stocks[g]!.base[t]!
    out[t] = values[t]! - root / known - (usual ? usual[t]! : 0)
  }
  return true
}

/** Reads the inherited values and the descent of everyone alive. Newcomers whose parents nobody knows get a place in the lines of descent first. */
export function readPool(ctx: SimContext, mem: Memory): Reading {
  const { w, tick } = ctx
  const p = w.people, stocks = (mem.stocks ??= [])
  const usual = new Map((mem.peoples ?? []).map((x) => [x.cultureId, x.moved]))
  const r: Reading = {
    all: newPool(), spread: new Float64Array(N_TRAITS), peoples: new Map(), places: new Map(), mt: new Map(), y: new Map(),
    elders: { n: 0, kids: 0, kidSquares: 0, value: new Float64Array(N_TRAITS), square: new Float64Array(N_TRAITS), product: new Float64Array(N_TRAITS) },
  }
  const v = new Float32Array(LOCI), off = new Float64Array(N_TRAITS), squares = r.spread, { elders } = r
  const strangers = new Map<number, number[]>()
  for (let row = 0; row < p.count; row++) {
    if (p.dead[row]) continue
    geneticValues(p.genome, row * GENOME_BYTES, v)
    const culture = p.culture[row]!
    const people = at(r.peoples, culture, newPool), place = at(r.places, p.settlement[row]!, newPool)
    r.all.n++; people.n++; place.n++
    for (let t = 0; t < N_TRAITS; t++) { const x = v[t]!; r.all.sum[t]! += x; people.sum[t]! += x; place.sum[t]! += x; squares[t]! += (x - 128) * (x - 128) }
    let known = 0
    for (let g = 0, i = row * N_ANCESTRY; g < N_ANCESTRY; g++, i++) known += p.ancestry[i]!
    if (known === 0) at(strangers, culture, () => []).push(row)
    else for (let g = 0, i = row * N_ANCESTRY; g < N_ANCESTRY; g++, i++) { const x = p.ancestry[i]! / known; if (x > 0) { r.all.from[g]! += x; people.from[g]! += x; place.from[g]! += x } }
    if (p.mtLine[row]) at(r.mt, culture, () => new Set()).add(p.mtLine[row]!)
    if (p.sex[row] === 1 && p.yLine[row]) at(r.y, culture, () => new Set()).add(p.yLine[row]!)
    if (tick - p.bornTick[row]! < MENOPAUSE) continue
    const kids = p.children[row]!
    elders.n++; elders.kids += kids; elders.kidSquares += kids * kids
    if (standOut(w, stocks, row, v, usual.get(culture), off)) for (let t = 0; t < N_TRAITS; t++) { const x = off[t]!; elders.value[t]! += x; elders.square[t]! += x * x; elders.product[t]! += x * kids }
  }
  for (let t = 0; t < N_TRAITS; t++) { const mean = r.all.sum[t]! / r.all.n - 128; squares[t] = Math.sqrt(Math.max(0, squares[t]! / r.all.n - mean * mean)) }
  if (strangers.size > 0) settleStrangers(ctx, stocks, r, strangers)
  return r
}

/** Gives a descent to people without known parents: that of the people they joined, or a founding people of their own. */
function settleStrangers(ctx: SimContext, stocks: Stock[], r: Reading, strangers: Map<number, number[]>): void {
  const { w } = ctx, p = w.people
  const before = r.all.from.slice(), founded: number[] = []
  for (const [culture, rows] of [...strangers].sort((a, b) => b[1].length - a[1].length || a[0] - b[0])) {
    const people = r.peoples.get(culture)!, known = people.from.reduce((a, b) => a + b, 0)
    const share = known > 0 ? people.from.map((x) => x / known) : new Float64Array(N_ANCESTRY)
    if (known === 0) {
      const slot = stockFor(ctx, stocks, before, founded, culture, rows, people)
      founded.push(slot)
      share[slot] = 1
    }
    const bytes = share.map((x) => Math.round(255 * x))
    for (const row of rows) {
      p.ancestry.set(bytes, row * N_ANCESTRY)
      const place = r.places.get(p.settlement[row]!)!
      for (let g = 0; g < N_ANCESTRY; g++) { r.all.from[g]! += share[g]!; people.from[g]! += share[g]!; place.from[g]! += share[g]! }
    }
  }
  if (founded.length === 0) return
  // New founders shrink the share of all others without anybody dying, so everyone is counted from here again.
  stocks.forEach((s, g) => { s.told = r.all.from[g]! / r.all.n; if (founded.includes(g)) s.share = s.told })
}

/** The position of a founding people made up of these strangers. Past the number told apart, one that nobody descends from any more makes room, or the smallest ones are counted together. */
function stockFor(ctx: SimContext, stocks: Stock[], living: Float64Array, taken: readonly number[], culture: number, rows: readonly number[], people: Pool): number {
  const base = Float32Array.from(people.sum, (x) => x / people.n)
  const fresh: Stock = { cultureId: culture, name: ctx.w.cultures.get(culture)?.name ?? 'first people', tick: ctx.tick, share: 0, told: 0, base }
  if (stocks.length < N_ANCESTRY) return stocks.push(fresh) - 1
  const free = stocks.findIndex((_, g) => living[g] === 0 && !taken.includes(g))
  if (free >= 0) { stocks[free] = fresh; return free }
  const last = N_ANCESTRY - 1, s = stocks[last]!
  s.base = s.base.map((x, t) => (x * living[last]! + base[t]! * rows.length) / (living[last]! + rows.length))
  s.cultureId = 0
  s.name = 'smaller peoples'
  living[last]! += rows.length
  return last
}

/** Every season: notes how the children who died before they could have any of their own differed from their people. Returns how many of all those present died this season. */
export function countLost(ctx: SimContext, mem: Memory | undefined): number {
  const { w, tick } = ctx, p = w.people
  const lost = mem?.lost, stocks = mem?.stocks
  let dead = 0
  const v = new Float32Array(LOCI), off = new Float64Array(N_TRAITS)
  for (let row = p.dead.indexOf(1); row >= 0 && row < p.count; row = p.dead.indexOf(1, row + 1)) {
    dead++
    if (!lost || !stocks || tick - p.bornTick[row]! >= CHILD_END) continue
    geneticValues(p.genome, row * GENOME_BYTES, v)
    const usual = mem.peoples?.find((x) => x.cultureId === p.culture[row])
    if (!usual || !standOut(w, stocks, row, v, usual.moved, off)) continue
    lost.children++
    for (let t = 0; t < N_TRAITS; t++) lost.excess[t]! += off[t]!
  }
  return dead
}
export function fadeLost(mem: Memory): void {
  const lost = (mem.lost ??= { children: 0, births: 0, excess: new Float32Array(N_TRAITS) })
  lost.children *= KEPT
  lost.births *= KEPT
  for (let t = 0; t < N_TRAITS; t++) lost.excess[t]! *= KEPT
}

// ───────── exchange between peoples
/** Counts whose genes a newborn got: one half of the genome per parent. */
export function recordDescent(w: World, child: number, mother: number, father: number): void {
  const g = w.genetics, table = (g.descent ??= [])
  for (const parent of [mother, father]) {
    if (parent === 0) continue
    const row = table.find((x) => x.child === child && x.parent === parent)
    if (row) row.halves++
    else table.push({ child, parent, halves: 1 })
  }
  if (g.memory?.lost) g.memory.lost.births++
}
/** Lets births older than a generation lose their weight. */
export function fadeDescent(g: GeneticsState, years: number): void {
  const kept = Math.max(0, 1 - years / GENERATION)
  g.descent = (g.descent ?? []).map((x) => ({ ...x, halves: x.halves * kept })).filter((x) => x.halves >= 0.05)
}

/** Living people who carry one of these mother or father lines. */
export function heirsOf(w: World, lines: Uint32Array): number {
  const p = w.people, sought = new Set(lines)
  let n = 0
  for (let r = 0; r < p.count; r++) if (!p.dead[r] && (sought.has(p.mtLine[r]!) || (p.sex[r] === 1 && sought.has(p.yLine[r]!)))) n++
  return n
}

export const poolOf = (mem: Memory, cultureId: number): GenePool | undefined => mem.peoples?.find((x) => x.cultureId === cultureId)
