/** What the genetics system tells history: bottlenecks, traits that evolved, and peoples that grew apart. */
import { GENOME_BYTES, GOODS, N_TRAITS, TRAITS } from '../constants.ts'
import type { EventType, Trait } from '../constants.ts'
import { altitude, distanceKm } from '../core/geo.ts'
import type { GeneticsState, HistoricalEvent, Settlement, SimContext, World } from '../types.ts'
import { geneticValues } from './genetics-genome.ts'

/** One culture's population this year. */
export interface Group {
  id: number
  size: number
  /** Adults aged 15 to 49. */
  women: number
  men: number
  /** Rows whose genomes were read. */
  sample: number[]
  /** Expected heterozygosity, 0..1. */
  het: number
  /** Living members who were born in a settlement of another culture. */
  inflow: number
}
export interface PairMeasure { a: Group; b: Group; fst: number; /** People of either culture born in a settlement of the other. */ exchanged: number }
export type Memory = NonNullable<GeneticsState['memory']>

const YEARS = 4
const yearOf = (tick: number): number => Math.floor(tick / YEARS)
const n0 = (x: number): string => String(Math.round(x))
const nameOf = (w: World, cultureId: number): string => (cultureId === 0 ? 'Humanity' : `The ${w.cultures.get(cultureId)?.name ?? 'people'}`)
/** Settlements a culture lives in, or all of them for culture 0. */
const homesOf = (places: Settlement[], cultureId: number): number[] => places.filter((s) => cultureId === 0 || s.cultureId === cultureId).map((s) => s.id)
const latest = (w: World, types: readonly EventType[], since: number, places?: number[]): HistoricalEvent | undefined =>
  w.history.recent.findLast((e) => e.tick >= since && types.includes(e.type) && (!places || e.settlements.some((s) => places.includes(s))))

// ───────── bottlenecks
const HARM: readonly EventType[] = [
  'famine', 'drought', 'epidemic', 'pandemic', 'eruption', 'earthquake', 'tsunami', 'flood', 'wildfire', 'storm', 'hurricane', 'temperature_extreme', 'blight',
  'war_declared', 'battle', 'siege', 'raid', 'settlement_destroyed', 'intervention',
]
/** A fall to half within this span, too fast for ordinary decline, is a bottleneck. */
const PEAK_MEMORY = 60 * YEARS
const SMALLEST_PEAK = 50

/** The worst recent harm to the given settlements, at most three events. */
function harmTo(ctx: SimContext, homes: number[], since: number): HistoricalEvent[] {
  const current = new Set(homes.map((h) => ctx.signals.hardship.get(h) ?? 0))
  return ctx.w.history.recent
    .filter((e) => current.has(e.id) || (e.tick >= since && HARM.includes(e.type) && e.settlements.some((s) => homes.includes(s))))
    .sort((a, b) => b.importance - a.importance || b.id - a.id)
    .slice(0, 3)
}

/** Living people who belong to the culture or come from the settlements it held at its peak, so that a split or conversion is not mistaken for death. */
function descendants(w: World, cultureId: number, homes: number[]): number {
  const p = w.people
  let n = 0
  for (let r = 0; r < p.count; r++) {
    if (!p.dead[r] && (cultureId === 0 || p.culture[r] === cultureId || homes.includes(p.settlement[r]!) || homes.includes(p.birthSettlement[r]!))) n++
  }
  return n
}

/** Compares each population with its recent peak and records a collapse to half or less. Runs yearly. */
export function watchBottlenecks(ctx: SimContext, mem: Memory, groups: readonly Group[], everyone: Group): void {
  const { w, tick } = ctx
  const places = ctx.settlements()
  const kept: Memory['peaks'] = []
  let global = false
  for (const g of [everyone, ...groups]) {
    if (g !== everyone && g.id === 0) continue
    const now = { cultureId: g.id, size: g.size, tick, homes: homesOf(places, g.id) }
    const peak = mem.peaks.find((x) => x.cultureId === g.id)
    if (!peak || g.size >= peak.size || tick - peak.tick > PEAK_MEMORY || global) { kept.push(now); continue }
    if (peak.size < SMALLEST_PEAK || g.size * 2 > peak.size) { kept.push(peak); continue }
    kept.push(now)
    if (descendants(w, g.id, peak.homes) * 2 > peak.size) continue
    global = g === everyone
    const harm = harmTo(ctx, peak.homes, peak.tick - YEARS)
    const who = nameOf(w, g.id), has = global ? 'has' : 'have'
    const breeders = g.women + g.men
    const het = global ? w.genetics.diversity : w.genetics.populations.find((x) => x.cultureId === g.id)?.diversity ?? 0
    const home = places.filter((s) => now.homes.includes(s.id)).sort((a, b) => b.population - a.population || a.id - b.id)[0]
    ctx.emit({
      type: 'bottleneck', importance: global ? 4 : peak.size >= 300 ? 3 : 2,
      title: `${who} ${has} fallen from ${peak.size} people to ${g.size}`,
      description: `${who} numbered ${peak.size} in year ${yearOf(peak.tick)} and ${g.size} in year ${ctx.year}. ${g.women} women and ${g.men} men are of an age to have children, so all later generations will descend from them.${het > 0 ? ` At the last count two copies of a gene drawn at random differed ${n0(het * 100)} percent of the time.` : ''}`,
      cause: harm.length > 0 ? harm.map((e) => `${e.title} (year ${yearOf(e.tick)})`).join('; ') : `More deaths and departures than births and arrivals since year ${yearOf(peak.tick)}, with no single disaster on record`,
      causes: harm.map((e) => e.id), cell: home?.cell ?? -1, settlements: now.homes.slice(0, 6), civs: home?.civId ? [home.civId] : [],
      consequences: [`Only ${breeders} adults of breeding age carry the inheritance of ${global ? 'the whole species' : `the ${w.cultures.get(g.id)?.name ?? 'people'}`}`],
      data: { culture: g.id, from: peak.size, to: g.size, breeders, heterozygosity: Math.round(het * 1000) / 1000 },
      key: `genetics:bottleneck:${g.id}`, keyYears: 20,
    })
  }
  mem.peaks = kept
}

// ───────── evolution
interface Pressure {
  value: (w: World, s: Settlement) => number
  high: string
  low: string
  /** Events of this kind are part of the story when the pressure explains a change. */
  events: readonly EventType[]
}
const LIVESTOCK = GOODS.indexOf('livestock')
const PRESSURES = {
  temperature: { value: (w, s) => w.planet.tempMean[s.cell]! / 100 + w.climate.anomaly, high: 'in warmer places', low: 'in colder places', events: ['climate_shift', 'temperature_extreme'] },
  sunlight: { value: (w, s) => -Math.abs(w.planet.grid.lat[s.cell]!), high: 'nearer the equator', low: 'farther from the equator', events: [] },
  altitude: { value: (w, s) => altitude(w.planet, s.cell), high: 'on higher ground', low: 'on lower ground', events: [] },
  crowding: { value: (_w, s) => s.population, high: 'in larger settlements', low: 'in smaller settlements', events: ['pandemic', 'epidemic'] },
  food: { value: (_w, s) => Math.min(1.5, s.foodSecurity), high: 'where food is more secure', low: 'where food is shorter', events: ['famine', 'drought'] },
  herds: { value: (_w, s) => s.stock[LIVESTOCK]! / Math.max(1, s.population), high: 'where more livestock is kept', low: 'where less livestock is kept', events: ['domestication'] },
} satisfies Record<string, Pressure>

/** Plain wording for a rise and a fall, and the conditions that could plausibly select for the trait. */
const TRAIT_TEXT: Record<Trait, { name: string; up: string; down: string; pressures: (keyof typeof PRESSURES)[] }> = {
  height: { name: 'height', up: 'taller', down: 'shorter', pressures: ['temperature', 'food'] },
  build: { name: 'build', up: 'stockier', down: 'slighter', pressures: ['temperature', 'food'] },
  strength: { name: 'strength', up: 'stronger', down: 'less strong', pressures: ['food'] },
  endurance: { name: 'endurance', up: 'more enduring', down: 'less enduring', pressures: ['temperature', 'altitude'] },
  skin_tone: { name: 'skin tone', up: 'darker-skinned', down: 'lighter-skinned', pressures: ['sunlight'] },
  hair_color: { name: 'hair colour', up: 'darker-haired', down: 'lighter-haired', pressures: ['sunlight'] },
  hair_form: { name: 'hair form', up: 'curlier-haired', down: 'straighter-haired', pressures: ['temperature'] },
  eye_color: { name: 'eye colour', up: 'darker-eyed', down: 'lighter-eyed', pressures: ['sunlight'] },
  face_shape: { name: 'face shape', up: 'broader-faced', down: 'narrower-faced', pressures: ['temperature'] },
  nose_shape: { name: 'nose shape', up: 'broader-nosed', down: 'narrower-nosed', pressures: ['temperature'] },
  cold_adapt: { name: 'cold adaptation', up: 'better adapted to cold', down: 'less adapted to cold', pressures: ['temperature'] },
  heat_adapt: { name: 'heat adaptation', up: 'better adapted to heat', down: 'less adapted to heat', pressures: ['temperature'] },
  altitude_adapt: { name: 'altitude adaptation', up: 'better adapted to thin air', down: 'less adapted to thin air', pressures: ['altitude'] },
  immunity: { name: 'immunity', up: 'more resistant to infection', down: 'less resistant to infection', pressures: ['crowding'] },
  metabolism: { name: 'metabolism', up: 'faster to burn food', down: 'slower to burn food', pressures: ['food', 'temperature'] },
  fertility: { name: 'fertility', up: 'more fertile', down: 'less fertile', pressures: ['food'] },
  longevity: { name: 'longevity', up: 'slower to age', down: 'faster to age', pressures: ['food'] },
  dairy_digestion: { name: 'milk digestion', up: 'better able to digest milk', down: 'less able to digest milk', pressures: ['herds'] },
  cognition: { name: 'reasoning', up: 'stronger at reasoning', down: 'weaker at reasoning', pressures: ['crowding'] },
  creativity: { name: 'creativity', up: 'more inventive', down: 'less inventive', pressures: ['crowding'] },
}
/** Shift of the inherited mean that counts as evolution: this many points of 255, and this share of the spread among the founders. */
export const EVOLUTION_STEP = 12
const EVOLUTION_SPREAD = 0.4
const GENERATION_YEARS = 27

/** Pearson correlation, 0 when either side does not vary. */
function correlation(xs: number[], ys: number[]): number {
  const n = xs.length
  let mx = 0, my = 0, xx = 0, yy = 0, xy = 0
  for (let i = 0; i < n; i++) { mx += xs[i]! / n; my += ys[i]! / n }
  for (let i = 0; i < n; i++) { const a = xs[i]! - mx, b = ys[i]! - my; xx += a * a; yy += b * b; xy += a * b }
  return xx > 1e-9 && yy > 1e-9 ? xy / Math.sqrt(xx * yy) : 0
}

/** Mean and standard deviation of the inherited trait values over the genome samples, each culture weighted by its size. */
export function inheritedValues(w: World, groups: readonly Group[]): { mean: Float32Array; spread: Float32Array } {
  const mean = new Float32Array(N_TRAITS), spread = new Float32Array(N_TRAITS)
  const v = new Float32Array(64)
  let total = 0
  for (const g of groups) if (g.sample.length > 0) total += g.size
  for (const g of groups) {
    const weight = g.size / total / g.sample.length
    for (const r of g.sample) {
      geneticValues(w.people.genome, r * GENOME_BYTES, v)
      for (let t = 0; t < N_TRAITS; t++) { const x = v[t]! - 128; mean[t]! += weight * x; spread[t]! += weight * x * x }
    }
  }
  for (let t = 0; t < N_TRAITS; t++) { spread[t] = Math.sqrt(Math.max(0, spread[t]! - mean[t]! * mean[t]!)); mean[t]! += 128 }
  return { mean, spread }
}

/** The condition that goes most closely with a trait among the sampled people, or null when nothing measurable does. */
function strongestLink(w: World, t: number, sample: number[], sign: number): { r: number; text: string; events: readonly EventType[] } | null {
  const p = w.people
  const v = new Float32Array(64)
  const values = sample.map((r) => { geneticValues(p.genome, r * GENOME_BYTES, v); return v[t]! })
  const homes = sample.map((r) => w.settlements.get(p.settlement[r]!))
  const places = new Set(homes).size
  let best: { r: number; text: string; events: readonly EventType[] } | null = null
  const consider = (xs: number[], ys: number[], where: string, high: string, low: string, events: readonly EventType[]): void => {
    const r = correlation(xs, ys)
    if (Math.abs(r) < 0.15 || Math.abs(r) * Math.sqrt(xs.length) < 3 || Math.abs(r) <= Math.abs(best?.r ?? 0)) return
    best = { r, events, text: `${r * sign > 0 ? high : low} (correlation ${r.toFixed(2)} across ${xs.length} people${where})` }
  }
  if (places >= 3 && homes.every((s) => s !== undefined)) {
    for (const key of TRAIT_TEXT[TRAITS[t]!].pressures) {
      const e: Pressure = PRESSURES[key]
      consider(homes.map((s) => e.value(w, s!)), values, ` in ${places} settlements`, e.high, e.low, e.events)
    }
  }
  // Family size among those past child-bearing measures selection directly, and explains the change only when larger families carried more of it.
  const past = sample.map((_, i) => i).filter((i) => p.ageYears(sample[i]!, w.tick) >= 42)
  if (past.length >= 40) {
    const children = past.map((i) => p.children[sample[i]!]!), carried = past.map((i) => values[i]!)
    if (correlation(children, carried) * sign > 0) consider(children, carried, ' past child-bearing age', 'with more children', '', [])
  }
  return best
}

/** Reports the inherited trait that has moved furthest since the founders and since it was last reported. */
export function watchEvolution(ctx: SimContext, mem: Memory, groups: readonly Group[]): void {
  const { w, tick } = ctx
  const { mean } = inheritedValues(w, groups)
  let t = -1, most = 1
  for (let k = 0; k < N_TRAITS; k++) {
    const step = Math.max(EVOLUTION_STEP, EVOLUTION_SPREAD * mem.spread[k]!)
    const since = Math.abs(mean[k]! - mem.reported[k]!) / step
    if (since >= most && Math.abs(mean[k]! - mem.founder[k]!) >= step) { t = k; most = since }
  }
  if (t < 0) return
  const text = TRAIT_TEXT[TRAITS[t]!]
  const from = mem.founder[t]!, to = mean[t]!, shift = to - from
  const sd = mem.spread[t]!
  const generations = (tick - mem.startTick) / YEARS / GENERATION_YEARS
  const ne = Math.max(1, w.genetics.effectivePopulation)
  /** Expected wandering of a mean by chance alone (Lande's neutral drift). */
  const drift = sd * Math.sqrt(generations / ne)
  const link = strongestLink(w, t, groups.flatMap((g) => g.sample), Math.sign(shift))
  const chance = `chance alone would move it about ${n0(drift)} points in ${n0(generations)} generations with an effective population of ${n0(ne)}`
  const story = link ? link.events.map((type) => latest(w, [type], mem.startTick)).filter((e) => e !== undefined) : []
  mem.reported[t] = to
  ctx.emit({
    type: 'evolution', importance: Math.abs(shift) >= 2 * EVOLUTION_STEP ? 3 : 2,
    title: `People have become ${shift > 0 ? text.up : text.down} by inheritance`,
    description: `The average inherited value for ${text.name} has gone from ${n0(from)} to ${n0(to)} on a scale of 0 to 255 since year ${yearOf(mem.startTick)}. That is ${(Math.abs(shift) / Math.max(1, sd)).toFixed(1)} times the spread among the founders; ${chance}.`,
    cause: link ? `The change is strongest among people ${link.text}`
      : Math.abs(shift) > 2 * drift ? `Selection or the growth of some families over others: the shift is larger than chance would give, but no measured condition explains it`
        : `Chance drift: none of the measured conditions goes with it, and the shift is within what chance gives`,
    causes: story.map((e) => e.id),
    data: { trait: TRAITS[t]!, from: Math.round(from), to: Math.round(to), correlation: link ? Math.round(link.r * 100) / 100 : 0, driftExpected: Math.round(drift * 10) / 10 },
    key: `genetics:evolution:${TRAITS[t]}`, keyYears: 25,
  })
}

// ───────── divergence
const DIVERGENCE_STEP = 0.05, APART_YEARS = 200
/** Largest share of two peoples born among the other that still counts as separate. */
const CONTACT = 0.01

/** Remembers the genetic distance between pairs of cultures and reports two that kept apart for long and drifted further. */
export function watchDivergence(ctx: SimContext, mem: Memory, pairs: readonly PairMeasure[]): void {
  const { w, tick } = ctx
  const living = (id: number): boolean => (w.cultures.get(id)?.endedTick ?? 0) < 0
  const measured = (x: { a: number; b: number }): boolean => pairs.some(({ a, b }) => (a.id === x.a && b.id === x.b) || (a.id === x.b && b.id === x.a))
  // Peoples too small to measure this time keep their earlier baseline.
  const kept = mem.pairs.filter((x) => living(x.a) && living(x.b) && !measured(x))
  let told = false
  for (const { a, b, fst, exchanged } of pairs) {
    const lo = Math.min(a.id, b.id), hi = Math.max(a.id, b.id)
    const before = mem.pairs.find((x) => x.a === lo && x.b === hi)
    const reports = before?.reports ?? 0
    const now = { a: lo, b: hi, tick, fst, reports }
    // Contact starts the clock again.
    if (!before || exchanged > CONTACT * (a.size + b.size)) { kept.push(now); continue }
    if (told || yearOf(tick - before.tick) < APART_YEARS || fst < before.fst + DIVERGENCE_STEP * (1 + reports)) { kept.push(before); continue }
    kept.push({ ...now, reports: reports + 1 })
    told = true
    const places = ctx.settlements()
    const largest = (id: number): Settlement | undefined => places.filter((s) => s.cultureId === id).sort((x, y) => y.population - x.population || x.id - y.id)[0]
    const homeA = largest(lo), homeB = largest(hi)
    const nameA = w.cultures.get(lo)?.name ?? 'people', nameB = w.cultures.get(hi)?.name ?? 'people'
    const split = latest(w, ['culture_split', 'migration', 'civ_split'], 0, [...homesOf(places, lo), ...homesOf(places, hi)])
    const far = homeA && homeB ? `${homeA.name} and ${homeB.name}, their largest settlements, lie ${n0(distanceKm(w.planet, homeA.cell, homeB.cell))} km apart` : 'They live apart'
    ctx.emit({
      type: 'evolution', importance: 3,
      title: `The ${nameA} and the ${nameB} have ${reports > 0 ? 'drifted further' : 'grown genetically'} apart`,
      description: `The share of genetic variety that separates the ${nameA} (${lo === a.id ? a.size : b.size} people) from the ${nameB} (${hi === b.id ? b.size : a.size} people) rose from ${n0(before.fst * 100)} to ${n0(fst * 100)} percent between year ${yearOf(before.tick)} and year ${ctx.year}.`,
      cause: `${far}, and ${exchanged === 0 ? 'none' : `only ${exchanged}`} of their ${a.size + b.size} living members ${exchanged === 1 ? 'was' : 'were'} born among the other people`,
      causes: split ? [split.id] : [], cell: homeA?.cell ?? -1, settlements: [homeA?.id ?? 0, homeB?.id ?? 0], civs: [homeA?.civId ?? 0, homeB?.civId ?? 0],
      data: { cultureA: lo, cultureB: hi, fstBefore: Math.round(before.fst * 1000) / 1000, fst: Math.round(fst * 1000) / 1000, exchanged },
      key: `genetics:apart:${lo}:${hi}`, keyYears: APART_YEARS,
    })
  }
  mem.pairs = kept
}
