/**
 * Cultures. Every settlement carries its own folkways (ten axes) that follow lived experience, mix with
 * neighbours in proportion to contact, and wander by chance. A culture is the average of its settlements.
 * Isolation therefore splits peoples, contact merges them, and individuals change sides one by one.
 */
import { SEASONS } from '../constants.ts'
import { clamp, clamp01, rateToChance } from '../core/dmath.ts'
import type { Rng } from '../core/rng.ts'
import type { Culture, Settlement, SimContext, System, War, World } from '../types.ts'
import { closeness, reasonFor, sharedRule, tradePartners } from './culture/contact.ts'
import { AXIS, homesOf, kmBetween, listOf, livedAxes, livedBy, livedOn, meansOf, N_AXES, recentWars } from './culture/means.ts'
import type { Lived } from './culture/means.ts'
import { cultureColor } from './culture/style.ts'
import { describe, valueName } from './culture/text.ts'
import { announceFeast, findRecent, goldenAge, makeArt, rememberEvents, teach } from './culture/works.ts'
import { placeName } from './language.ts'

/** Yearly pull toward the values current life rewards, strongest yearly pull toward neighbours, and yearly random wander per axis. */
const PULL = 0.007, MIXING = 0.05, WANDER = 0.0135
/** Yearly random wander per axis that all places of a state share: its laws, court and assemblies carry one change everywhere at once. */
const REALM_WANDER = 0.014
/** Root-mean-square axis gap at which an isolated group counts itself separate, and below which related peoples merge. */
const SPLIT_GAP = 0.135, MERGE_GAP = 0.055
const SHIFT_GAP = 0.25
/** How long a state must have stood before its lands can count as a people of their own. */
const REALM_YEARS = 60
const REFRESH_YEARS = 8

const living = (w: World): Culture[] => w.cultures.filter((c) => c.endedTick < 0)
function axesGap(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let sum = 0
  for (let i = 0; i < N_AXES; i++) { const d = a[i]! - b[i]!; sum += d * d }
  return Math.sqrt(sum / N_AXES)
}
/** Local axes; a new settlement brings the habits of the one it came from. */
function folkOf(w: World, s: Settlement): Float32Array {
  if (s.folkways) return s.folkways
  const from = w.settlements.get(s.parentId)
  const model = (from?.cultureId === s.cultureId ? from.folkways : undefined) ?? w.cultures.get(s.cultureId)?.axes
  return (s.folkways = model?.slice() ?? new Float32Array(N_AXES).fill(0.5))
}
function meanFolk(w: World, places: readonly Settlement[]): Float32Array {
  const mean = new Float32Array(N_AXES)
  let sum = 0
  for (const s of places) {
    const f = folkOf(w, s), k = s.population + 1
    sum += k
    for (let i = 0; i < N_AXES; i++) mean[i] = mean[i]! + f[i]! * k
  }
  for (let i = 0; i < N_AXES; i++) mean[i] = mean[i]! / sum
  return mean
}

// ───────── creation and comparison
/** New culture, random or drifting from a parent, grounded in the biome around `cell`. */
export function createCulture(w: World, rng: Rng, opts: { name: string; cell: number; parentId?: number }): Culture {
  const parent = opts.parentId ? w.cultures.get(opts.parentId) : undefined
  const axes = parent ? parent.axes.slice() : livedAxes(livedOn(w, opts.cell))
  for (let i = 0; i < N_AXES; i++) axes[i] = clamp(axes[i]! + rng.normal(0, parent ? 0.04 : 0.12), 0.03, 0.97)
  const color = cultureColor(rng, living(w).map((c) => c.color), parent?.color)
  const c = w.cultures.create((id) => ({
    id, name: opts.name, parentId: parent?.id ?? 0, foundedTick: w.tick, endedTick: -1, axes, color, art: '', music: '', architecture: '', cuisine: '', clothing: '', customs: [], celebrations: [], philosophy: '', morals: '',
    style: { roof: 'thatch', wall: 0, trim: 0, cloth: 0, clothAccent: 0, ornament: 0 }, adherents: 0,
  }))
  describe(c, meansOf(w, [], opts.cell))
  return c
}
/** Rewrites a culture's descriptions and style from what its settlements have now. */
export function refreshCulture(w: World, c: Culture): Culture['celebrations'] {
  const homes = homesOf(w.settlements.filter((s) => s.endedTick < 0), c.id)
  return homes.length ? describe(c, meansOf(w, homes, homes[0]!.cell)) : []
}

/** Closeness by descent: 1 same, about 0.74 parent and daughter, 0 no known common ancestor. */
function kinship(w: World, a: number, b: number): number {
  const line: number[] = []
  for (let x = a; x > 0 && line.length < 64; x = w.cultures.get(x)?.parentId ?? 0) line.push(x)
  let steps = 0
  for (let x = b; x > 0 && steps < 64; x = w.cultures.get(x)?.parentId ?? 0, steps++) {
    const at = line.indexOf(x)
    if (at >= 0) return 1 / (1 + 0.35 * (at + steps))
  }
  return 0
}
/** 0 identical .. 1 alien, from values and descent. */
export function cultureDistance(w: World, a: number, b: number): number {
  if (a === b) return 0
  const ca = w.cultures.get(a), cb = w.cultures.get(b)
  if (!ca || !cb) return 0.5
  return 0.55 * Math.min(1, axesGap(ca.axes, cb.axes) / 0.3) + 0.45 * (1 - kinship(w, a, b))
}
/** 1 same ways of life .. 0 alien, using local folkways as well as the culture people name. */
export function culturalSimilarityOfSettlements(w: World, a: Settlement | number, b: Settlement | number): number {
  const sa = typeof a === 'number' ? w.settlements.get(a) : a, sb = typeof b === 'number' ? w.settlements.get(b) : b
  if (!sa || !sb) return 0.5
  const fa = sa.folkways ?? w.cultures.get(sa.cultureId)?.axes, fb = sb.folkways ?? w.cultures.get(sb.cultureId)?.axes
  const local = fa && fb ? Math.min(1, axesGap(fa, fb) / 0.3) : 0.5
  return clamp01(1 - 0.6 * cultureDistance(w, sa.cultureId, sb.cultureId) - 0.4 * local)
}

// ───────── settlements
/** A settlement's main culture; a capital also sets its civilization's. */
function setMainCulture(w: World, s: Settlement, cultureId: number): void {
  s.cultureId = cultureId
  const civ = w.civs.get(s.civId)
  if (civ && civ.capitalId === s.id) civ.cultureId = cultureId
}

/** Minorities take up majority ways, children much faster than adults, and subjects slowly take up those of their rulers. */
function assimilate(ctx: SimContext, s: Settlement, rows: readonly number[], absorbed: Map<number, number>): void {
  const { w } = ctx, p = w.people
  const count = new Map<number, number>()
  for (const r of rows) count.set(p.culture[r]!, (count.get(p.culture[r]!) ?? 0) + 1)
  const ruler = w.civs.get(s.occupierId || s.civId)
  const state = ruler && w.cultures.get(ruler.cultureId)?.endedTick === -1 ? ruler.cultureId : 0
  const main = s.cultureId
  if (count.size === 1 && count.has(main) && (state === 0 || state === main)) return
  const rng = ctx.rng(`culture:assimilate:${s.id}`)
  const distance = new Map<number, number>()
  const far = (a: number, b: number): number => { const k = a * 1e6 + b; let d = distance.get(k); if (d === undefined) distance.set(k, d = cultureDistance(w, a, b)); return d }
  for (const r of rows) {
    const own = p.culture[r]!, to = own !== main ? main : state
    if (to === 0 || to === own) continue
    const pressure = own === main ? 0.12 : (count.get(main)! || 0) / rows.length * (own === state ? 0.25 : 1)
    const rate = (p.ageYears(r, w.tick) < 16 ? 0.05 : 0.007) * pressure * (0.4 + 1.2 * (w.cultures.get(own)?.axes[AXIS.openness] ?? 0.5)) * (1.3 - far(own, to)) * w.config.rates.culturalDrift
    if (!rng.chance(rateToChance(rate, 1))) continue
    p.culture[r] = to
    absorbed.set(own, to)
    count.set(own, count.get(own)! - 1)
    count.set(to, (count.get(to) ?? 0) + 1)
  }
  let top = main, most = (count.get(main) ?? 0) * 1.2
  for (const [id, n] of count) if (n > most) { top = id; most = n }
  if (top !== main) changeMain(ctx, s, top, count.get(top)!, rows.length, state === top)
}
function changeMain(ctx: SimContext, s: Settlement, to: number, n: number, total: number, imposed: boolean): void {
  const { w } = ctx
  const was = w.cultures.get(s.cultureId), now = w.cultures.must(to), folk = folkOf(w, s)
  setMainCulture(w, s, to)
  for (let i = 0; i < N_AXES; i++) folk[i] = (folk[i]! + now.axes[i]!) / 2
  const ruler = w.civs.get(s.occupierId || s.civId)
  const origin = findRecent(w, 60, [s.id], (e) => e.type === 'migration' || e.type === 'occupation' || (e.type === 'peace' && imposed))
  ctx.emit({
    type: 'culture_shift', importance: total >= 300 ? 2 : 1, title: `${now.name} ways became the most common in ${s.name}`,
    description: `${n} of the ${total} people of ${s.name} now follow ${now.name} customs${was ? `, more than still keep those of the ${was.name}` : ''}.`,
    cause: imposed && ruler ? `${s.name} is ruled by ${ruler.name}, whose people are ${now.name}, and children there grew up with ${now.name} customs.` : `${now.name} families settled in ${s.name} and raised their children in their own ways.`,
    causes: origin ? [origin.id] : [], cell: s.cell, settlements: [s.id], civs: [s.civId], key: `culture:main:${s.id}`, keyYears: 40, data: { culture: to, previous: was?.id ?? 0 },
  })
}

/** Moves folkways toward lived experience, toward neighbours by contact, and by chance. Returns the values life now rewards. */
function drift(ctx: SimContext, s: Settlement, c: Culture, e: Lived, all: readonly Settlement[], partners: readonly number[]): Float32Array {
  const { w } = ctx, folk = folkOf(w, s), target = livedAxes(e), rate = w.config.rates.culturalDrift
  if (c.goldenAge && c.goldenAge.endTick < 0) for (const a of [AXIS.craft_pride, AXIS.learning]) target[a] = Math.min(0.97, target[a]! + 0.15)
  const others = new Float32Array(N_AXES)
  let weight = 0
  const open = 0.35 * folk[AXIS.openness]!
  for (const o of all) {
    if (o === s) continue
    const near = closeness(w, s, o)
    const linked = partners.includes(o.id)
    if (near < 0.05 && !linked) continue
    const kin = o.cultureId === s.cultureId ? 1 : open
    const k = (near * sharedRule(s, o) + (linked ? 0.4 : 0)) * kin * (o.population / (o.population + s.population + 1)) * 2
    const f = folkOf(w, o)
    weight += k
    for (let i = 0; i < N_AXES; i++) others[i] = others[i]! + k * f[i]!
  }
  const mixing = MIXING * weight / (weight + 1)
  const rng = ctx.rng(`culture:drift:${s.id}`)
  // Small groups wander faster: one persuasive family changes more.
  const wander = WANDER * Math.sqrt(rate) * clamp(Math.sqrt(80 / (s.population + 1)), 0.45, 1.4)
  for (let i = 0; i < N_AXES; i++) {
    const urgency = i === AXIS.martial ? 0.05 * e.f.war : i === AXIS.austerity ? 0.05 * e.f.hunger : i === AXIS.openness ? 0.02 * e.f.trade : i === AXIS.learning ? 0.02 * e.f.letters : 0
    let v = folk[i]! + (target[i]! - folk[i]!) * Math.min(0.5, (PULL + urgency) * rate)
    if (weight > 0) v += (others[i]! / weight - v) * mixing
    folk[i] = clamp(v + rng.normal(0, wander), 0.03, 0.97)
  }
  return target
}

/** Once a year whatever took hold at the centre of a state reaches all its places, so that states grow apart from each other as wholes. */
function driftRealms(ctx: SimContext, all: readonly Settlement[]): void {
  const { w } = ctx, step = REALM_WANDER * Math.sqrt(w.config.rates.culturalDrift)
  const places = new Map<number, Settlement[]>()
  for (const s of all) if (s.civId > 0) { const list = places.get(s.civId); if (list) list.push(s); else places.set(s.civId, [s]) }
  for (const [civId, list] of places) {
    if (list.length < 2) continue
    const rng = ctx.rng(`culture:realm:${civId}`)
    for (let i = 0; i < N_AXES; i++) {
      const change = rng.normal(0, step)
      for (const s of list) { const folk = folkOf(w, s); folk[i] = clamp(folk[i]! + change, 0.03, 0.97) }
    }
  }
}

// ───────── peoples
interface Year { all: Settlement[]; cultures: Culture[]; wars: War[]; partners: Map<number, number[]>; absorbed: Map<number, number>; prosperity: number }
const livedIn = (ctx: SimContext, y: Year, s: Settlement): Lived => livedBy(ctx.w, s, y.wars, y.partners.get(s.id)?.length ?? 0)
/** Axes ordered by how much `b` differs from `a`. */
const byDifference = (a: ArrayLike<number>, b: ArrayLike<number>): number[] => Array.from({ length: N_AXES }, (_, i) => i).sort((i, j) => Math.abs(b[j]! - a[j]!) - Math.abs(b[i]! - a[i]!) || i - j)

function peopleName(w: World, rng: Rng, s: Settlement, parent: Culture): string {
  const taken = (n: string): boolean => w.cultures.find((c) => c.name === n) !== undefined
  for (let i = 0; i < 6; i++) { const n = placeName(w, s.languageId, rng, 'people'); if (n && !taken(n)) return n }
  const plain = `${parent.name} of ${s.name}`
  return taken(plain) ? `${plain} (year ${Math.floor(w.tick / 4)})` : plain
}

/** Places that could stand apart from the largest settlement: around one that is out of touch with it, or the lands of another state. */
function candidates(ctx: SimContext, homes: readonly Settlement[]): Settlement[][] {
  const { w, tick } = ctx, heart = homes[0]!, out: Settlement[][] = []
  let far: Settlement | null = null, widest = SPLIT_GAP * 0.8
  for (const s of homes) {
    if (s === heart || tick - s.foundedTick < 240) continue
    const gap = axesGap(folkOf(w, s), heart.folkways!)
    if (gap > widest && (gap > SPLIT_GAP * 1.8 || closeness(w, s, heart) < 0.35)) { widest = gap; far = s }
  }
  if (far) {
    const leader = far
    out.push(homes.filter((s) => s === leader || (s !== heart && closeness(w, s, leader) > closeness(w, s, heart) && axesGap(folkOf(w, s), leader.folkways!) < axesGap(folkOf(w, s), heart.folkways!) + 0.03)))
  }
  for (const civ of ctx.civs()) {
    if (civ.id === heart.civId || tick - civ.foundedTick < REALM_YEARS * 4) continue
    const lands = homes.filter((s) => s.civId === civ.id)
    if (lands.length) out.push(lands)
  }
  return out
}

/** A group far from the largest settlement or ruled apart from it, whose ways have grown different, becomes a people of its own. */
function split(ctx: SimContext, c: Culture, homes: readonly Settlement[], y: Year): boolean {
  const { w, tick } = ctx, heart = homes[0]!
  if (homes.length < 2 || tick - c.foundedTick < 480) return false
  let group: Settlement[] = [], axes = c.axes, old = c.axes, gap = 0, needed = 1
  for (const g of candidates(ctx, homes)) {
    if (g.reduce((n, s) => n + s.population, 0) < Math.max(25, c.adherents * 0.05)) continue
    const mean = meanFolk(w, g), others = meanFolk(w, homes.filter((s) => !g.includes(s))), wide = axesGap(mean, others)
    // A difference shared by several places means more than the quirks of one.
    const bar = Math.max(0.075, SPLIT_GAP / (1 + 0.18 * (g.length - 1)))
    if (wide / bar > gap / needed) { group = g; axes = mean; old = others; gap = wide; needed = bar }
  }
  const rng = ctx.rng(`culture:split:${c.id}`)
  if (gap < needed || !rng.chance(rateToChance(0.04 * (gap / needed) * w.config.rates.culturalDrift, 1))) return false
  const place = group.reduce((a, b) => (b.population > a.population ? b : a))
  const n = createCulture(w, rng, { name: peopleName(w, rng, place, c), cell: place.cell, parentId: c.id })
  n.axes.set(axes)
  n.recordedAxes = axes.slice()
  // Remembered days and famous works are shared heritage.
  n.celebrations = c.celebrations.filter((f) => f.eventId)
  n.works = (c.works ?? []).slice()
  c.axes.set(old)
  let people = 0
  for (const s of group) {
    setMainCulture(w, s, n.id)
    for (const r of ctx.residents(s.id)) if (w.people.culture[r] === c.id) { w.people.culture[r] = n.id; people++ }
  }
  n.adherents = people
  c.adherents -= people
  refreshCulture(w, n)
  refreshCulture(w, c)
  const [a, b] = byDifference(old, axes) as [number, number]
  const why = reasonFor(ctx, place, livedIn(ctx, y, place), a, axes[a]! > old[a]!, old[a])
  const founding = w.history.recent.findLast((e) => e.type === 'settlement_founded' && e.settlements.includes(place.id))
  const here = w.civs.get(place.civId), there = w.civs.get(heart.civId)
  const rulers = here && there && here !== there ? `: ${here.name} ruled one and ${there.name} the other` : ''
  const names = listOf([...group.slice(0, 3).map((s) => s.name), ...(group.length > 3 ? [`${group.length - 3} more ${group.length === 4 ? 'place' : 'places'}`] : [])])
  ctx.emit({
    type: 'culture_split', importance: people >= 400 ? 3 : 2, title: `The ${n.name} became a people apart from the ${c.name}`,
    description: `The ${people} people of ${names} no longer count themselves as ${c.name}. They put more weight on ${valueName(a, axes[a]! > old[a]!)} and ${valueName(b, axes[b]! > old[b]!)} than people in ${heart.name} do.`,
    cause: `${place.name} is ${Math.round(kmBetween(w, place.cell, heart.cell))} km from ${heart.name}, and in the ${Math.floor((tick - place.foundedTick) / 4)} years since it was founded the two had too little contact to stay alike${rulers}. ${why.text}`,
    causes: [founding?.id ?? 0, ...why.causes], cell: place.cell, settlements: group.map((s) => s.id), civs: group.map((s) => s.civId), data: { culture: n.id, parent: c.id, difference: Math.round(gap * 100) },
    consequences: [`The ${c.name} now number ${c.adherents} and the ${n.name} ${people}.`],
  })
  return true
}

/** Related or co-ruled peoples in close contact whose ways have become alike join under the larger name. */
function merge(ctx: SimContext, c: Culture, homes: readonly Settlement[], y: Year): boolean {
  const { w, tick } = ctx
  if (tick - c.foundedTick < 400) return false
  let into: Culture | null = null, at: Settlement | null = null, by: Settlement | null = null, near = 0.4
  for (const s of homes.slice(0, 5)) for (const o of y.all) {
    if (o.cultureId === c.id) continue
    const d = w.cultures.get(o.cultureId)
    if (!d || d.endedTick >= 0 || d.adherents < c.adherents || tick - d.foundedTick < 400 || axesGap(c.axes, d.axes) > MERGE_GAP) continue
    if (kinship(w, c.id, d.id) < 0.4 && (s.civId === 0 || s.civId !== o.civId)) continue
    // Two peoples with a state each go on counting themselves apart, however alike they are.
    const k = closeness(w, s, o) * Math.min(1, sharedRule(s, o))
    if (k > near) { near = k; into = d; at = s; by = o }
  }
  if (!into || !at || !by || !ctx.rng(`culture:merge:${c.id}`).chance(rateToChance(0.03 * w.config.rates.culturalDrift, 1))) return false
  const p = w.people
  let people = 0
  for (let r = 0; r < p.count; r++) if (p.culture[r] === c.id) { p.culture[r] = into.id; people++ }
  for (const s of homes) setMainCulture(w, s, into.id)
  for (const civ of ctx.civs()) if (civ.cultureId === c.id) civ.cultureId = into.id
  c.endedTick = tick
  c.adherents = 0
  into.adherents += people
  ctx.emit({
    type: 'culture_merged', importance: 2, title: `The ${c.name} joined the ${into.name}`, description: `The ${people} people who had called themselves ${c.name} are now counted among the ${into.name}, who number ${into.adherents}.`,
    cause: `${at.name} and ${by.name} lie ${Math.round(kmBetween(w, at.cell, by.cell))} km apart${at.civId > 0 && at.civId === by.civId ? ` under ${w.civs.get(at.civId)?.name ?? 'one rule'}` : ' and share descent'}, and after generations of contact the customs of the two peoples could hardly be told apart.`,
    causes: [w.history.recent.findLast((e) => e.type === 'culture_split' && e.data['culture'] === c.id)?.id ?? 0], cell: at.cell, settlements: homes.map((s) => s.id), civs: homes.map((s) => s.civId), data: { culture: into.id, previous: c.id },
  })
  return true
}

/** Records it when a people's values have moved far from where they last stood. */
function noteShift(ctx: SimContext, c: Culture, homes: readonly Settlement[], y: Year): void {
  const then = (c.recordedAxes ??= c.axes.slice())
  const axis = byDifference(then, c.axes)[0]!, change = c.axes[axis]! - then[axis]!
  if (Math.abs(change) < SHIFT_GAP) return
  const up = change > 0, s = homes[0]!, why = reasonFor(ctx, s, livedIn(ctx, y, s), axis, up, then[axis])
  c.recordedAxes = c.axes.slice()
  ctx.emit({
    type: 'culture_shift', importance: c.adherents >= 400 ? 2 : 1, title: `The ${c.name} came to prize ${valueName(axis, up)}`,
    description: `The ${c.adherents} ${c.name} now put more weight on ${valueName(axis, up)} and less on ${valueName(axis, !up)} than they once did.`,
    cause: why.text, causes: why.causes, cell: s.cell, settlements: homes.slice(0, 8).map((h) => h.id), civs: homes.slice(0, 8).map((h) => h.civId), data: { culture: c.id, change: Math.round(change * 100) }, key: `culture:shift:${c.id}`, keyYears: 60,
  })
}

/** Counts adherents, gives newcomers without a culture their settlement's, lets feasts ease stress, and closes the books on peoples with nobody left. */
function census(ctx: SimContext, absorbed: Map<number, number>): void {
  const { w, season } = ctx, p = w.people
  const count = new Uint32Array(w.cultures.nextId), feasting = new Uint8Array(w.cultures.nextId), fed = new Uint8Array(w.settlements.nextId)
  for (const c of w.cultures) if (c.endedTick < 0 && c.celebrations.some((f) => f.season === season)) feasting[c.id] = 1
  for (const s of w.settlements) if (s.endedTick < 0 && s.foodSecurity >= 0.8) fed[s.id] = 1
  for (let r = 0; r < p.count; r++) {
    if (p.dead[r]) continue
    let id = p.culture[r]!
    if (id === 0) {
      const mother = p.row(p.mother[r]!)
      p.culture[r] = id = (mother >= 0 && p.culture[mother]!) || (w.settlements.get(p.settlement[r]!)?.cultureId ?? 0)
    }
    if (id < count.length) count[id] = count[id]! + 1
    if (feasting[id] && fed[p.settlement[r]!]) p.stress[r] = p.stress[r]! * 0.94
  }
  for (const c of w.cultures) {
    if (c.endedTick >= 0) continue
    c.adherents = count[c.id]!
    if (c.adherents > 0 || c.foundedTick >= ctx.tick) continue
    c.endedTick = ctx.tick
    vanish(ctx, c, w.cultures.get(absorbed.get(c.id) ?? 0))
  }
}
function vanish(ctx: SimContext, c: Culture, into: Culture | undefined): void {
  const { w } = ctx
  const last = w.history.pendingDead.findLast((d) => d.culture === c.id)
  const homes = ctx.settlements().filter((s) => s.cultureId === c.id)
  for (const s of homes) {
    const count = new Map<number, number>()
    for (const r of ctx.residents(s.id)) count.set(w.people.culture[r]!, (count.get(w.people.culture[r]!) ?? 0) + 1)
    const top = [...count].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]
    if (top) setMainCulture(w, s, top[0])
  }
  for (const civ of ctx.civs()) if (civ.cultureId === c.id) civ.cultureId = w.settlements.get(civ.capitalId)?.cultureId ?? into?.id ?? c.id
  const years = Math.floor((ctx.tick - c.foundedTick) / 4), place = homes[0] ?? w.settlements.get(last?.settlement ?? 0)
  ctx.emit({
    type: into ? 'culture_merged' : 'culture_shift', importance: years >= 200 ? 2 : 1, title: into ? `The last ${c.name} took up ${into.name} ways` : `The ${c.name} died out`,
    description: `Nobody keeps ${c.name} customs any more. They had lasted ${years} years.`, cause: into ? `The remaining ${c.name} lived as a minority among the ${into.name}, and their children were raised in ${into.name} ways.` : last ? `${last.given} ${last.family}, the last person known to keep them, died of ${last.cause}.` : `No living person was left who had been raised in them.`,
    causes: last && !into ? [last.deathEvent] : [], cell: place?.cell ?? -1, settlements: place ? [place.id] : [], people: last && !into ? [last.id] : [], data: { culture: into?.id ?? 0, previous: c.id },
  })
}

function tendSettlement(ctx: SimContext, s: Settlement, y: Year): void {
  const { w } = ctx
  const rows = ctx.residents(s.id)
  if (!rows.length) return
  assimilate(ctx, s, rows, y.absorbed)
  const c = w.cultures.get(s.cultureId)
  if (!c || c.endedTick >= 0) return
  const partners = y.partners.get(s.id) ?? []
  const e = livedIn(ctx, y, s)
  const target = drift(ctx, s, c, e, y.all, partners)
  makeArt(ctx, c, s, y.all.length)
  teach(ctx, c, s, target, y.all.length, (axis, up) => reasonFor(ctx, s, e, axis, up))
}
function tendCulture(ctx: SimContext, c: Culture, y: Year): void {
  const homes = homesOf(y.all, c.id)
  if (!homes.length) return
  c.axes.set(meanFolk(ctx.w, homes))
  if (split(ctx, c, homes, y) || merge(ctx, c, homes, y)) return
  noteShift(ctx, c, homes, y)
  const young = ctx.tick - c.foundedTick <= 4
  if (young || (ctx.year + c.id) % REFRESH_YEARS === 0) {
    const means = meansOf(ctx.w, homes, homes[0]!.cell), fresh = describe(c, means)
    if (!young) for (const f of fresh) announceFeast(ctx, c, homes[0]!, means, f)
  }
  rememberEvents(ctx, c, homes, y.cultures.length)
  goldenAge(ctx, c, homes, y.prosperity)
}

/** Each settlement and each culture is tended once a year, a quarter of them every season. */
export const cultureSystem: System = {
  name: 'culture',
  run(ctx) {
    const { w } = ctx
    const all = ctx.settlements(), phase = ctx.tick % SEASONS.length
    let people = 0, wealth = 0
    for (const s of all) { folkOf(w, s); people += s.population; wealth += s.prosperity * s.population }
    const y: Year = { all, cultures: living(w), wars: recentWars(w), partners: tradePartners(w), absorbed: new Map(), prosperity: people ? wealth / people : 0.4 }
    if (phase === 0) driftRealms(ctx, all)
    for (const s of all) if (s.id % 4 === phase) tendSettlement(ctx, s, y)
    for (const c of y.cultures) if (c.id % 4 === phase) tendCulture(ctx, c, y)
    census(ctx, y.absorbed)
  },
}
