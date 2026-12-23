/** What the genetics system tells history: bottlenecks, founders, traits that evolved, peoples that grew, grew apart or ended, and the end of humanity. */
import { GOODS, N_TRAITS, TRAITS } from '../constants.ts'
import type { EventType, Trait } from '../constants.ts'
import { altitude, distanceKm } from '../core/geo.ts'
import type { GenePool, HistoricalEvent, Settlement, SimContext, World } from '../types.ts'
import { GENERATION, heirsOf, movedIn, poolOf, rootOf } from './genetics-descent.ts'
import type { Memory, Reading } from './genetics-descent.ts'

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
  /** Living members who were born among another people. */
  inflow: number
}
export interface PairMeasure { a: Group; b: Group; fst: number }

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

// ───────── the end of a people, and of all of them
/** Members a people must once have had for its end to enter history, and entries kept. */
const REMEMBERED = 25, GONE_MAX = 80
/** Closes the record of peoples without a living member. When nobody carries their family lines either, their part of humanity is lost, and history says so. */
export function closePeoples(ctx: SimContext, mem: Memory, groups: readonly Group[]): void {
  const { w, tick } = ctx, g = w.genetics
  const over = (mem.peoples ?? []).filter((x) => !groups.some((y) => y.id === x.cultureId))
  if (over.length === 0) return
  mem.peoples = mem.peoples!.filter((x) => !over.includes(x))
  for (const x of over) {
    const name = w.cultures.get(x.cultureId)?.name ?? 'people', heirs = heirsOf(w, x.lines)
    if (x.peak < REMEMBERED) continue
    g.gone = [...(g.gone ?? []), { cultureId: x.cultureId, name, tick, peak: x.peak, peakTick: x.peakTick, heirs }].slice(-GONE_MAX)
    if (heirs > 0 || groups.length === 0) continue
    const homes = mem.peaks.find((y) => y.cultureId === x.cultureId)?.homes ?? []
    const last = w.history.recent.findLast((e) => e.data['previous'] === x.cultureId && e.tick >= tick - 2 * YEARS)
    const harm = harmTo(ctx, homes, tick - PEAK_MEMORY)
    ctx.emit({
      type: 'bottleneck', importance: x.peak >= 300 ? 3 : 2, title: `The line of the ${name} is extinct`,
      description: `The ${name} numbered ${x.peak} in year ${yearOf(x.peakTick)}. None of them is left, and nobody alive in any other people carries one of their mother or father lines.`,
      cause: harm.length > 0 ? harm.map((e) => `${e.title} (year ${yearOf(e.tick)})`).join('; ') : `More of the ${name} died than were born until the last of them was gone, with no single disaster on record`,
      causes: [...(last ? [last.id] : []), ...harm.map((e) => e.id)], cell: w.settlements.get(homes[0] ?? 0)?.cell ?? -1, settlements: homes.slice(0, 6),
      data: { culture: x.cultureId, from: x.peak, to: 0 }, key: `genetics:gone:${x.cultureId}`, keyYears: 1000,
    })
  }
}

/** Nobody is left. Called once, in the season of the last death, or in the next one when an owner's command took the last people. */
export function endOfHumanity(ctx: SimContext): void {
  const { w, tick } = ctx, p = w.people, g = w.genetics
  if (g.memory) closePeoples(ctx, g.memory, [])
  const last = w.history.pendingDead.at(-1)
  const homes = [...new Set(Array.from({ length: p.count }, (_, r) => p.settlement[r]!))]
  const place = w.settlements.get(last?.settlement ?? homes[0] ?? 0)
  const { population, tick: ticks } = w.stats
  let top = 0
  for (let i = 1; i < population.length; i++) if (population[i]! > population[top]!) top = i
  const since = Math.max(0, tick - PEAK_MEMORY)
  const harm = w.history.recent.filter((e) => e.tick >= since && (HARM.includes(e.type) || e.type === 'bottleneck')).sort((a, b) => b.importance - a.importance || b.id - a.id).slice(0, 4)
  const name = last ? `${last.given} ${last.family}`.trim() : ''
  ctx.emit({
    type: 'bottleneck', importance: 5, title: 'Humanity is extinct',
    description: `${last ? `${name}, aged ${yearOf(last.died - last.born)}, died${place ? ` in ${place.name}` : ''} in year ${yearOf(last.died)}, and nobody` : 'Nobody'} is left alive.${population.length > 0 && population[top]! > 0 ? ` There had been as many as ${population[top]} people, in year ${yearOf(ticks[top]!)}.` : ''} In all, ${w.ledger.deaths} people lived and died in this world.`,
    cause: `${last ? `${name} died of ${last.cause}` : 'The last people died'}${harm.length > 0 ? `, after ${harm.map((e) => `${e.title} (year ${yearOf(e.tick)})`).join('; ')}` : ', after years with more deaths than births and no single disaster on record'}`,
    causes: [last?.deathEvent ?? 0, ...harm.map((e) => e.id)], people: last ? [last.id] : [], cell: place?.cell ?? -1, settlements: place ? [place.id] : [],
    consequences: ['No mother line, father line or people remains'], data: { from: population[top] ?? 0, to: 0, deaths: w.ledger.deaths },
  })
  Object.assign(g, { extinctTick: tick, diversity: 0, fst: 0, effectivePopulation: 0, mtLines: 0, yLines: 0, populations: [], descent: [] })
}

// ───────── founders
/** A new people this small may owe its make-up to who happened to be in it. */
const FEW = 200
/** Share of the parent's variety that must be missing for the loss to be told. */
const FOUNDER_LOSS = 0.04
/** Tells of a people that began with few ancestors and carries clearly less variety than the people it left. */
export function noteFounders(ctx: SimContext, x: GenePool): void {
  const { w } = ctx
  if (x.founders > FEW || x.parentDiversity <= 0 || x.diversity > x.parentDiversity * (1 - FOUNDER_LOSS)) return
  const name = w.cultures.get(x.cultureId)?.name ?? 'people', parent = w.cultures.get(x.parentId)?.name ?? 'older people'
  const split = w.history.recent.findLast((e) => e.type === 'culture_split' && e.data['culture'] === x.cultureId)
  const home = ctx.settlements().filter((s) => s.cultureId === x.cultureId).sort((a, b) => b.population - a.population || a.id - b.id)[0]
  const trait = TRAIT_TEXT[TRAITS[x.trait]!]
  ctx.emit({
    type: 'bottleneck', importance: 2, title: `The ${name} descend from few ancestors`,
    description: `When the ${name} were first told apart from the ${parent} they were ${x.founders} people of ${x.mtLines} mother ${x.mtLines === 1 ? 'line' : 'lines'}, ${x.breeders} of them of an age to have children. Two copies of a gene drawn at random differ ${n0(x.diversity * 100)} percent of the time among them and ${n0(x.parentDiversity * 100)} percent among the ${parent}.${Math.abs(x.gap) >= 5 ? ` They are ${x.gap > 0 ? trait.up : trait.down} by inheritance, ${n0(Math.abs(x.gap))} points of 255 from the ${parent}.` : ''}`,
    cause: `${split ? `${split.title}. ` : ''}A small group carries only part of the variety of the people it leaves`,
    causes: split ? [split.id] : [], cell: home?.cell ?? -1, settlements: home ? [home.id] : [], civs: home?.civId ? [home.civId] : [],
    data: { culture: x.cultureId, parent: x.parentId, founders: x.founders, breeders: x.breeders, heterozygosity: round3(x.diversity), parentHeterozygosity: round3(x.parentDiversity) },
    key: `genetics:founders:${x.cultureId}`, keyYears: 1000,
  })
}
const round3 = (x: number): number => Math.round(x * 1000) / 1000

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

interface TraitText {
  name: string; up: string; down: string
  /** Conditions under which the engine favours the trait (1) or its opposite (-1). */
  favoured?: Partial<Record<keyof typeof PRESSURES, 1 | -1>>
  /** Whether it changes who survives childhood, and who has more children (fertility itself, or the choice of partners). */
  survival?: true; children?: true
}
/** Plain wording for a rise and a fall, and the ways in which lifecycle and health let the trait decide who lives and who has children. Traits without any can only drift. */
const TRAIT_TEXT: Record<Trait, TraitText> = {
  height: { name: 'height', up: 'taller', down: 'shorter', favoured: { food: 1 }, survival: true, children: true },
  build: { name: 'build', up: 'stockier', down: 'slighter', favoured: { temperature: -1, food: -1 }, survival: true },
  strength: { name: 'strength', up: 'stronger', down: 'less strong', favoured: { food: 1 }, survival: true, children: true },
  endurance: { name: 'endurance', up: 'more enduring', down: 'less enduring', favoured: { altitude: 1 }, survival: true },
  skin_tone: { name: 'skin tone', up: 'darker-skinned', down: 'lighter-skinned', favoured: { sunlight: 1 }, survival: true },
  hair_color: { name: 'hair colour', up: 'darker-haired', down: 'lighter-haired' },
  hair_form: { name: 'hair form', up: 'curlier-haired', down: 'straighter-haired' },
  eye_color: { name: 'eye colour', up: 'darker-eyed', down: 'lighter-eyed' },
  face_shape: { name: 'face shape', up: 'broader-faced', down: 'narrower-faced' },
  nose_shape: { name: 'nose shape', up: 'broader-nosed', down: 'narrower-nosed' },
  cold_adapt: { name: 'cold adaptation', up: 'better adapted to cold', down: 'less adapted to cold', favoured: { temperature: -1 }, survival: true },
  heat_adapt: { name: 'heat adaptation', up: 'better adapted to heat', down: 'less adapted to heat', favoured: { temperature: 1 }, survival: true },
  altitude_adapt: { name: 'altitude adaptation', up: 'better adapted to thin air', down: 'less adapted to thin air', favoured: { altitude: 1 }, survival: true },
  immunity: { name: 'immunity', up: 'more resistant to infection', down: 'less resistant to infection', favoured: { crowding: 1 }, survival: true, children: true },
  metabolism: { name: 'metabolism', up: 'faster to burn food', down: 'slower to burn food', favoured: { food: 1, temperature: -1 }, survival: true },
  fertility: { name: 'fertility', up: 'more fertile', down: 'less fertile', children: true },
  longevity: { name: 'longevity', up: 'slower to age', down: 'faster to age', children: true },
  dairy_digestion: { name: 'milk digestion', up: 'better able to digest milk', down: 'less able to digest milk', favoured: { herds: 1 }, survival: true },
  cognition: { name: 'reasoning', up: 'stronger at reasoning', down: 'weaker at reasoning', children: true },
  creativity: { name: 'creativity', up: 'more inventive', down: 'less inventive' },
}
/** Shift of the inherited mean that counts as evolution: this many points of 255, and this share of the spread among the founders. */
export const EVOLUTION_STEP = 12
const EVOLUTION_SPREAD = 0.4
/** Standard errors by which a difference must stand out. Brothers and sisters die and marry alike, so this is stricter than for strangers. */
const CLEAR = 2.8
/** Settlements needed to compare places, people a settlement needs to count, and the least number of early deaths or elders to compare. */
const PLACES = 6, PLACE_SIZE = 8, ENOUGH = 60

/** Pearson correlation, 0 when either side does not vary. */
function correlation(xs: number[], ys: number[]): number {
  const n = xs.length
  let mx = 0, my = 0, xx = 0, yy = 0, xy = 0
  for (let i = 0; i < n; i++) { mx += xs[i]! / n; my += ys[i]! / n }
  for (let i = 0; i < n; i++) { const a = xs[i]! - mx, b = ys[i]! - my; xx += a * a; yy += b * b; xy += a * b }
  return xx > 1e-9 && yy > 1e-9 ? xy / Math.sqrt(xx * yy) : 0
}

interface Evidence { text: string; events: readonly EventType[]; data: Record<string, number> }
/** What the lives and deaths of this people say about why a trait moved up (`sign` 1) or down (-1). Only ways in which the engine really selects are considered. */
function evidenceFor(ctx: SimContext, mem: Memory, r: Reading, t: number, sign: number): Evidence[] {
  const { w } = ctx, stocks = mem.stocks!, text = TRAIT_TEXT[TRAITS[t]!], found: Evidence[] = []
  const { lost } = mem
  if (text.survival && lost && lost.young >= ENOUGH) {
    // Negative when the dead carried less of what became more common.
    const behind = (sign * lost.excess[t]!) / lost.young
    if (-behind > (CLEAR * r.spread[t]!) / Math.sqrt(lost.young)) {
      const perGeneration = -behind * Math.min(0.8, lost.young / Math.max(1, lost.births))
      found.push({ text: `Those who inherited ${sign > 0 ? 'less' : 'more'} of it died earlier: the ${n0(lost.young)} who died before the age of 30 within about a century stood ${(-behind).toFixed(1)} points ${sign > 0 ? 'below' : 'above'} their own people, which moves each generation by ${perGeneration.toFixed(1)}`, events: [], data: { lost: Math.round(lost.young), lostBy: Math.round(10 * sign * behind) / 10 } })
    }
  }
  const e = r.elders
  if (text.children && e.n >= ENOUGH) {
    const cov = e.product[t]! / e.n - (e.value[t]! * e.kids) / (e.n * e.n)
    const spread = Math.sqrt(Math.max(0, e.square[t]! / e.n - (e.value[t]! / e.n) ** 2) * Math.max(0, e.kidSquares / e.n - (e.kids / e.n) ** 2))
    const c = spread > 0 ? cov / spread : 0
    if (c * sign * Math.sqrt(e.n) > CLEAR) found.push({ text: `People who inherited ${sign > 0 ? 'more' : 'less'} of it had more children (correlation ${Math.abs(c).toFixed(2)} among ${e.n} past child-bearing age)`, events: [], data: { familySize: Math.round(100 * c) / 100 } })
  }
  const homes = [...r.places].flatMap(([id, x]) => { const s = w.settlements.get(id); return s && x.n >= PLACE_SIZE ? [{ s, moved: movedIn(stocks, x, t) }] : [] })
  if (homes.length < PLACES) return found
  let best: Evidence | undefined, most = 0
  for (const [key, way] of Object.entries(text.favoured ?? {}) as [keyof typeof PRESSURES, 1 | -1][]) {
    const pressure: Pressure = PRESSURES[key]
    // Each settlement counts once: its people are too closely related to count one by one.
    const c = correlation(homes.map((x) => pressure.value(w, x.s)), homes.map((x) => x.moved))
    if (c * way <= Math.max(0.3, most) || (Math.abs(c) * Math.sqrt(homes.length - 2)) / Math.sqrt(Math.max(1e-6, 1 - c * c)) < CLEAR) continue
    most = c * way
    best = { events: pressure.events, text: `The change is greatest ${c * sign > 0 ? pressure.high : pressure.low} (correlation ${Math.abs(c).toFixed(2)} across ${homes.length} settlements)`, data: { places: Math.round(100 * c) / 100 } }
  }
  if (best) found.push(best)
  return found
}

/** The people in which a trait has moved furthest in one direction, and the largest place they live in. */
function furthest(ctx: SimContext, mem: Memory, r: Reading, t: number, sign: number): { id: number; by: number; home: Settlement } | null {
  let best: { id: number; by: number; home: Settlement } | null = null
  for (const [id, x] of r.peoples) {
    const by = movedIn(mem.stocks!, x, t)
    if (x.n < 12 || by * sign <= 0 || (best && by * sign <= best.by * sign)) continue
    const home = ctx.settlements().filter((s) => s.cultureId === id).sort((a, b) => b.population - a.population || a.id - b.id)[0]
    if (home) best = { id, by, home }
  }
  return best
}

/** Reports the inherited trait that has moved furthest along the lines of descent since the founders and since it was last reported. */
export function watchEvolution(ctx: SimContext, mem: Memory, r: Reading): void {
  const { w, tick } = ctx, stocks = mem.stocks!
  let t = -1, most = 1
  for (let k = 0; k < N_TRAITS; k++) {
    const step = Math.max(EVOLUTION_STEP, EVOLUTION_SPREAD * mem.spread[k]!), moved = movedIn(stocks, r.all, k)
    const since = Math.abs(moved - mem.reported[k]!) / step
    if (since >= most && Math.abs(moved) >= step) { t = k; most = since }
  }
  if (t < 0) return
  const text = TRAIT_TEXT[TRAITS[t]!]
  const from = rootOf(stocks, r.all, t), shift = movedIn(stocks, r.all, t), to = from + shift
  const sd = mem.spread[t]!
  const generations = Math.max(1, (tick - mem.startTick) / YEARS / GENERATION)
  const ne = Math.max(1, w.genetics.effectivePopulation)
  /** Expected wandering of a mean by chance alone (Lande's neutral drift). */
  const drift = sd * Math.sqrt(generations / ne)
  const evidence = evidenceFor(ctx, mem, r, t, Math.sign(shift))
  const edits = w.history.recent.filter((e) => e.type === 'intervention' && e.tick >= mem.startTick && e.data['trait'] === TRAITS[t]).slice(-3)
  const story = [...edits, ...evidence.flatMap((x) => x.events.map((type) => latest(w, [type], mem.startTick)).filter((e) => e !== undefined))]
  const lead = furthest(ctx, mem, r, t, Math.sign(shift))
  const why = [...edits.map((e) => e.title), ...evidence.map((x) => x.text)]
  mem.reported[t] = shift
  ctx.emit({
    type: 'evolution', importance: Math.abs(shift) >= 2 * EVOLUTION_STEP ? 3 : 2,
    title: `People have become ${shift > 0 ? text.up : text.down} by inheritance`,
    description: `On a scale of 0 to 255, people inherit an average of ${n0(to)} for ${text.name}. Their founding ancestors would have given them ${n0(from)}. The change came about inside families since year ${yearOf(mem.startTick)}, not because one people outgrew another. It is ${(Math.abs(shift) / Math.max(1, sd)).toFixed(1)} times the spread among the founders; chance between unrelated people would move it about ${n0(drift)} points in ${n0(generations)} ${generations < 1.5 ? 'generation' : 'generations'} with an effective population of ${n0(ne)}.${lead && r.peoples.size > 1 ? ` It has gone furthest among ${nameOf(w, lead.id).replace(/^The /, 'the ')}, by ${n0(Math.abs(lead.by))} points, whose largest settlement is ${lead.home.name}.` : ''}`,
    cause: why.length > 0 ? why.join('. ')
      : !text.survival && !text.children ? `Chance, or genes it shares with other traits: nobody lives longer or has more children for their ${text.name}`
        : Math.abs(shift) > 2 * drift ? 'Neither early deaths, family sizes nor the conditions in different places explain it. Whole families and villages of relatives that did well or died out together can carry a trait this far without its being of use'
          : 'Chance: which families had more children shows no link with it, and the shift is within what chance gives',
    causes: story.map((e) => e.id), cell: lead?.home.cell, settlements: lead ? [lead.home.id] : [], civs: lead ? [lead.home.civId] : [],
    data: { trait: TRAITS[t]!, from: Math.round(from), to: Math.round(to), driftExpected: Math.round(drift * 10) / 10, ...Object.assign({}, ...evidence.map((x) => x.data)) },
    key: `genetics:evolution:${TRAITS[t]}`, keyYears: 25,
  })
}

// ───────── peoples that outgrow others
/** Change in a founding people's share of all descent that history notes. */
const SHARE_STEP = 0.2
/** Reports when humanity has come to descend from other people than before, and what that alone has done to the average person. */
export function watchStocks(ctx: SimContext, mem: Memory, r: Reading): void {
  const { w } = ctx, stocks = mem.stocks!
  const share = stocks.map((_, g) => r.all.from[g]! / r.all.n)
  const change = share.map((x, g) => x - stocks[g]!.told)
  const vanished = stocks.filter((s, g) => share[g] === 0 && s.told > 0)
  const step = Math.max(...change.map(Math.abs))
  if (step < SHARE_STEP && vanished.length === 0) return
  const up = change.indexOf(Math.max(...change)), down = change.indexOf(Math.min(...change))
  const winner = stocks[up]!, loser = stocks[down]!
  const part = (x: number): string => (x > 0 && x < 0.01 ? 'less than 1' : n0(100 * x))
  /** Traits of the average person moved by the change of shares alone, largest first. */
  const mixed = Array.from({ length: N_TRAITS }, (_, t) => ({ t, by: stocks.reduce((n, s, g) => n + change[g]! * s.base[t]!, 0) })).filter((x) => Math.abs(x.by) >= EVOLUTION_STEP / 2).sort((a, b) => Math.abs(b.by) - Math.abs(a.by)).slice(0, 3)
  const falls = w.history.recent.filter((e) => e.type === 'bottleneck' && stocks.some((s, g) => change[g]! < 0 && s.cultureId > 0 && s.cultureId === e.data['culture'])).slice(-3)
  const parts = change.map((x, g) => ({ x, g })).filter((y) => Math.abs(y.x) >= 0.05).sort((a, b) => b.x - a.x).slice(0, 5)
  const place = ctx.settlements().filter((s) => s.cultureId === winner.cultureId).sort((a, b) => b.population - a.population || a.id - b.id)[0]
  const since = yearOf(Math.max(winner.tick, mem.stocksTold ?? 0))
  const small = step < SHARE_STEP
  ctx.emit({
    type: small ? 'bottleneck' : 'evolution', importance: 2,
    title: small ? `Nobody descends from the ${vanished[0]!.name} any more` : `${n0(100 * share[up]!)} percent of humanity's descent is now from the ${winner.name}`,
    description: `${parts.length > 0 ? `Since year ${since} the share of all descent has gone ${parts.map((y) => `from ${part(stocks[y.g]!.told)} to ${part(share[y.g]!)} percent for the ${stocks[y.g]!.name}`).join(', ')}.` : ''}${mixed.length > 0 ? ` That alone has made the average person ${mixed.map((x) => `${x.by > 0 ? TRAIT_TEXT[TRAITS[x.t]!].up : TRAIT_TEXT[TRAITS[x.t]!].down} (${n0(Math.abs(x.by))} points of 255)`).join(', ')}, although no people changed for it.` : ''}${vanished.length > 0 ? ` No measurable descent from the ${vanished.map((s) => s.name).join(' or the ')} is left in anyone alive.` : ''}`.trim(),
    cause: small ? `The last families with ancestors among the ${vanished[0]!.name} died out or were diluted by marriage into other peoples`
      : `Families descended from the ${winner.name} had more surviving children than those descended from the ${loser.name}${falls.length > 0 ? `; ${falls.map((e) => `${e.title.replace(/^The /, 'the ')} (year ${yearOf(e.tick)})`).join('; ')}` : ''}`,
    causes: falls.map((e) => e.id), cell: place?.cell ?? -1, settlements: place ? [place.id] : [], civs: place?.civId ? [place.civId] : [],
    data: { culture: winner.cultureId, share: round3(share[up]!), before: round3(winner.told) },
  })
  stocks.forEach((s, g) => { s.told = share[g]! })
  mem.stocksTold = ctx.tick
}

// ───────── divergence
const DIVERGENCE_STEP = 0.05, APART_YEARS = 200
/** Share of its own variety that a people must keep to itself to count as living apart: less than about one newcomer in a generation. */
const APART = 0.5

/** Reports peoples that kept apart for long and have become more different from all others. One event tells of all that crossed the mark at the same reading. */
export function watchDivergence(ctx: SimContext, mem: Memory, pairs: readonly PairMeasure[]): void {
  const { w, tick } = ctx
  const crossed: { x: GenePool; now: World['genetics']['populations'][number]; before: number; since: number }[] = []
  for (const now of w.genetics.populations) {
    const x = poolOf(mem, now.cultureId)
    if (!x || now.divergence <= 0) continue
    // Contact starts the clock again.
    if (x.apart < 0 || now.isolation < APART) { x.apart = now.divergence; x.apartTick = tick; continue }
    if (yearOf(tick - x.apartTick) < APART_YEARS || now.divergence < x.apart + DIVERGENCE_STEP * (1 + x.reports)) continue
    crossed.push({ x, now, before: x.apart, since: x.apartTick })
  }
  if (crossed.length === 0) return
  for (const { x, now } of crossed) { x.apart = now.divergence; x.apartTick = tick; x.reports++ }
  const { now, before, since, x } = crossed.sort((a, b) => b.now.divergence - b.before - a.now.divergence + a.before || a.x.cultureId - b.x.cultureId)[0]!
  const id = now.cultureId, name = (k: number): string => w.cultures.get(k)?.name ?? 'people'
  const near = pairs.filter((y) => y.a.id === id || y.b.id === id).sort((a, b) => a.fst - b.fst)[0]
  const other = near ? (near.a.id === id ? near.b.id : near.a.id) : 0
  const places = ctx.settlements()
  const largest = (k: number): Settlement | undefined => places.filter((s) => s.cultureId === k).sort((a, b) => b.population - a.population || a.id - b.id)[0]
  const home = largest(id), there = largest(other)
  const split = latest(w, ['culture_split', 'migration', 'civ_split'], 0, homesOf(places, id))
  const alone = w.genetics.populations.length === 2 && other > 0
  const rest = crossed.slice(1).filter((y) => !alone || y.now.cultureId !== other).map((y) => `the ${name(y.now.cultureId)}`)
  ctx.emit({
    type: 'evolution', importance: now.size >= 300 || now.divergence >= 0.2 ? 3 : 2,
    title: `The ${name(id)} have ${x.reports > 1 ? 'drifted further' : 'grown genetically'} apart from ${alone ? `the ${name(other)}` : 'other peoples'}`,
    description: `The share of genetic variety that separates the ${name(id)} (${now.size} people) from ${alone ? `the ${name(other)}` : 'the others'} rose from ${n0(before * 100)} to ${n0(now.divergence * 100)} percent between year ${yearOf(since)} and year ${ctx.year}.${near && !alone ? ` The ${name(other)} are nearest to them, at ${n0(near.fst * 100)} percent.` : ''}${rest.length > 0 ? ` So have ${rest.length > 1 ? `${rest.slice(0, -1).join(', ')} and ${rest.at(-1)}` : rest[0]} grown apart.` : ''}`,
    cause: `${home && there ? `${home.name} and ${there.name}, the largest settlements of the ${name(id)} and the ${name(other)}, lie ${n0(distanceKm(w.planet, home.cell, there.cell))} km apart, and` : 'They live to themselves:'} ${now.inflow === 0 ? 'none of their genes came' : `only ${(100 * now.inflow).toFixed(1)} percent of their genes came`} from other peoples within the last generation`,
    causes: split ? [split.id] : [], cell: home?.cell ?? -1, settlements: [home?.id ?? 0, there?.id ?? 0], civs: [home?.civId ?? 0],
    data: { culture: id, nearest: other, fstBefore: round3(before), fst: round3(now.divergence), inflow: round3(now.inflow) },
    key: `genetics:apart:${id}`, keyYears: APART_YEARS / 2,
  })
}
