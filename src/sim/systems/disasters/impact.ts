/** What a hazard does to people, buildings, stores, land and wildlife. Every kind goes through `strike`. */
import { BUILDINGS, GOODS, MODS, TRAITS } from '../../constants.ts'
import type { Building, DeathCause, EventType, Good, HazardKind, Tech, Trait } from '../../constants.ts'
import { clamp, clamp01 } from '../../core/dmath.ts'
import { cellSizeKm } from '../../core/geo.ts'
import { cellsWithin } from '../../core/grid.ts'
import type { Rng } from '../../core/rng.ts'
import type { Hazard, Planet, Settlement, SimContext, World } from '../../types.ts'
import { takeStock } from '../economy.ts'
import { riverFlow } from '../environment-weather.ts'
import { isAloft, satellitesOver } from '../exploration/orbit.ts'
import { hasTech, refreshMods } from '../technology.ts'
import { locate, people, percent, plural } from './words.ts'

interface Kind {
  event: EventType
  death: DeathCause
  /** Death record, followed by the place. */
  fate: string
  /** Chance that an average unprotected adult dies at full force. */
  lethality: number
  /** Share of huts, houses and apartments (and half of it for other buildings) lost at full force. */
  ruin: readonly [number, number, number]
  /** Share of stored goods lost at full force. */
  stores: number
  wildlife: number
  /** Trait that helps people live through it. */
  trait: Trait
  /** Techniques that reduce deaths and damage, with the share each one saves. */
  shields: readonly (readonly [Tech, number])[]
  /** Worded as "around" a place instead of "at" it. */
  wide?: boolean
}

const WARNING = [['telegraph', 0.12], ['radio', 0.2], ['satellites', 0.35], ['climate_science', 0.15]] as const
export const KINDS: Readonly<Record<HazardKind, Kind>> = {
  drought: { event: 'drought', death: 'thirst', fate: 'died of thirst in the drought', lethality: 0.0015, ruin: [0, 0, 0], stores: 0, wildlife: 0.03, trait: 'heat_adapt', shields: [['pottery', 0.2], ['irrigation', 0.25], ['aqueducts', 0.6], ['steam_engine', 0.5]], wide: true },
  flood: { event: 'flood', death: 'flood', fate: 'drowned in the flood', lethality: 0.05, ruin: [0.75, 0.4, 0.15], stores: 0.4, wildlife: 0.12, trait: 'endurance', shields: [['rafts', 0.1], ['irrigation', 0.1], ['masonry', 0.1], ['concrete', 0.25], ['machine_tools', 0.2], ...WARNING] },
  wildfire: { event: 'wildfire', death: 'wildfire', fate: 'died in the wildfire', lethality: 0.02, ruin: [0.6, 0.35, 0.2], stores: 0.3, wildlife: 0.35, trait: 'endurance', shields: [['brickmaking', 0.15], ['aqueducts', 0.2], ['combustion_engine', 0.35], ['radio', 0.15]] },
  storm: { event: 'storm', death: 'storm', fate: 'died in the storm', lethality: 0.012, ruin: [0.5, 0.15, 0.04], stores: 0.12, wildlife: 0.02, trait: 'endurance', shields: [['masonry', 0.15], ['concrete', 0.2], ...WARNING] },
  hurricane: { event: 'hurricane', death: 'storm', fate: 'died in the hurricane', lethality: 0.05, ruin: [0.95, 0.5, 0.15], stores: 0.4, wildlife: 0.1, trait: 'endurance', shields: [['masonry', 0.15], ['concrete', 0.25], ...WARNING] },
  eruption: { event: 'eruption', death: 'eruption', fate: 'died in the eruption', lethality: 0.6, ruin: [1, 0.9, 0.8], stores: 0.7, wildlife: 0.6, trait: 'endurance', shields: [['geometry', 0.03], ['satellites', 0.35], ['climate_science', 0.15]] },
  earthquake: { event: 'earthquake', death: 'earthquake', fate: 'died in the earthquake', lethality: 0.05, ruin: [0.25, 0.85, 0.85], stores: 0.2, wildlife: 0.02, trait: 'endurance', shields: [['steel', 0.2], ['concrete', 0.15], ['computing', 0.3]] },
  tsunami: { event: 'tsunami', death: 'drowning', fate: 'drowned in the tsunami', lethality: 0.3, ruin: [1, 0.8, 0.4], stores: 0.7, wildlife: 0.2, trait: 'endurance', shields: [['concrete', 0.15], ['radio', 0.2], ['satellites', 0.4]] },
  heatwave: { event: 'temperature_extreme', death: 'heat', fate: 'died in the heatwave', lethality: 0.007, ruin: [0, 0, 0], stores: 0, wildlife: 0.02, trait: 'heat_adapt', shields: [['aqueducts', 0.15], ['electricity', 0.3], ['refrigeration', 0.4]] },
  coldwave: { event: 'temperature_extreme', death: 'exposure', fate: 'froze in the severe cold', lethality: 0.018, ruin: [0, 0, 0], stores: 0, wildlife: 0.05, trait: 'cold_adapt', shields: [['fire', 0.25], ['sewn_clothing', 0.2], ['weaving', 0.1], ['coal_mining', 0.1], ['electricity', 0.3]] },
  locusts: { event: 'blight', death: 'starvation', fate: 'starved after the locusts', lethality: 0, ruin: [0, 0, 0], stores: 0.05, wildlife: 0, trait: 'metabolism', shields: [['animal_husbandry', 0.1], ['chemistry', 0.35], ['flight', 0.3]], wide: true },
  blight: { event: 'blight', death: 'starvation', fate: 'starved after the blight', lethality: 0, ruin: [0, 0, 0], stores: 0.08, wildlife: 0, trait: 'metabolism', shields: [['crop_rotation', 0.35], ['chemistry', 0.35], ['gene_editing', 0.6]], wide: true },
}

const HOMES = (['hut', 'house', 'apartment'] as const).map((b) => BUILDINGS.indexOf(b))
/** Not standing structures, or safe from the weather. */
const SPARED = new Set((['hearth', 'mine', 'road'] satisfies Building[]).map((b) => BUILDINGS.indexOf(b)))
const WALL = BUILDINGS.indexOf('wall'), WARMTH = MODS.indexOf('warmth'), MEDICINE = MODS.indexOf('medicine')
const PERISHABLE: readonly Good[] = ['food', 'livestock', 'wood', 'cloth', 'books']
const FOOD = GOODS.indexOf('food')

/** Share of the harm that still gets through a settlement's defences against a kind of hazard. Satellites warn only while some are up. */
export function exposure(w: World, s: Settlement, kind: HazardKind): number {
  let through = 1
  for (const [tech, saved] of KINDS[kind].shields) if (hasTech(s, tech) && (tech !== 'satellites' || satellitesOver(w, s) > 0)) through *= 1 - saved
  // Walls hold back rising water but not much else.
  if (s.buildings[WALL]! > 0 && (kind === 'flood' || kind === 'tsunami')) through *= 0.7
  if (kind === 'coldwave') through *= (1.3 - 0.6 * clamp01(s.housing)) / clamp(s.mods[WARMTH]!, 1, 3)
  if (kind === 'storm' || kind === 'hurricane') through *= 1.2 - 0.4 * clamp01(s.housing)
  if (kind === 'earthquake') through *= brittleness(s)
  return through
}
/** Heavy walls kill in earthquakes; huts and tents hardly do. Steel frames undo most of it. */
function brittleness(s: Settlement): number {
  const huts = s.buildings[HOMES[0]!]!, heavy = s.buildings[HOMES[1]!]! + s.buildings[HOMES[2]!]!
  const share = heavy > 0 ? heavy / (heavy + huts) : 0
  const stone = hasTech(s, 'masonry') || hasTech(s, 'brickmaking')
  return 0.4 + share * (stone ? (hasTech(s, 'steel') ? 1 : 2.4) : 0.6)
}

/** Relative chance of dying for one person: age, health and inherited tolerance. */
function frailty(ctx: SimContext, row: number, kind: HazardKind, trait: number): number {
  const p = ctx.w.people
  const age = p.ageYears(row, ctx.tick)
  let v = age < 5 ? 1.8 : age > 60 ? 2 : age < 14 ? 1.1 : 0.8
  const climatic = kind === 'heatwave' || kind === 'coldwave' || kind === 'drought'
  if (climatic && (age < 3 || age > 60)) v *= 1.6
  return v * (1.8 - p.health[row]!) * (1 + (128 - p.trait(row, trait)) / (climatic ? 150 : 350))
}

export interface Blow {
  kind: HazardKind
  cell: number
  cells: number[]
  /** Local strength 0..1 per entry of `cells`, or one value for all of them. */
  force: number | readonly number[]
  severity: number
  /** Seasons the hazard and its aftermath stay on record. */
  seasons: number
  cause: string
  causes: readonly number[]
  /** Started from outside (god mode): always recorded, and kept going until its end. */
  imposed: boolean
  /** `where` reads "at Orun", "60 km east of Orun" or gives coordinates. */
  title: (where: string) => string
  story: (where: string) => string
  /** Lowest importance to record even when nobody was there. */
  huge?: 0 | 1 | 2 | 3 | 4
  /** Share of people who did not get out of the way in time. */
  caught?: number
  data?: Record<string, number>
}
interface Hit { s: Settlement; force: number; dead: number[]; living: number[]; ruined: [number, number][]; homes: number; homeShare: number }

/** Living settlements inside a list of cells, with the strength felt there. */
export function townsIn(w: World, cells: readonly number[], force: number | readonly number[] = 1): { s: Settlement; force: number }[] {
  const out: { s: Settlement; force: number }[] = []
  for (let i = 0; i < cells.length; i++) {
    const id = w.planet.settlementAt[cells[i]!]!
    if (id === 0) continue
    const s = w.settlements.get(id)
    if (s && s.endedTick < 0 && s.population > 0) out.push({ s, force: typeof force === 'number' ? force : force[i]! })
  }
  return out
}

function plan(ctx: SimContext, rng: Rng, kind: HazardKind, s: Settlement, force: number, caught: number): Hit {
  const k = KINDS[kind], p = ctx.w.people
  const through = exposure(ctx.w, s, kind)
  const hit: Hit = { s, force, dead: [], living: [], ruined: [], homes: 0, homeShare: 0 }
  // Healers save some of the injured.
  const healed = 1 + 0.15 * clamp(s.mods[MEDICINE]! - 1, 0, 6)
  const risk = (k.lethality * force * force * through * caught * ctx.w.config.rates.mortality) / healed
  const trait = TRAITS.indexOf(k.trait)
  // Springs, rivers and wells keep people alive in a drought even when the crops fail.
  const safe = risk === 0 || (kind === 'drought' && hasWater(ctx.w, s))
  for (const r of ctx.residents(s.id)) {
    // Soldiers in the field and the crew of a station are not at home.
    if (!safe && p.army[r] === 0 && !isAloft(ctx.w, p.id[r]!) && rng.next() < Math.min(0.95, risk * frailty(ctx, r, kind, trait))) hit.dead.push(r)
    else hit.living.push(r)
  }
  if (k.ruin[1] > 0) {
    let before = 0
    // Shelter techniques save buildings about half as well as people.
    const reach = force * (0.5 + 0.5 * Math.min(1.4, through))
    for (let b = 0; b < s.buildings.length; b++) {
      const n = s.buildings[b]!
      if (n === 0 || SPARED.has(b)) continue
      const home = HOMES.indexOf(b)
      if (home >= 0) before += n
      const lost = Math.min(n, Math.floor(n * clamp01(reach * (home >= 0 ? k.ruin[home]! : k.ruin[1] / 2)) + rng.next()))
      if (lost === 0) continue
      hit.ruined.push([b, lost])
      if (home >= 0) hit.homes += lost
    }
    // A camp without buildings still loses its shelters.
    hit.homeShare = before > 0 ? hit.homes / before : clamp01(reach * k.ruin[0])
  }
  return hit
}

export function hasWater(w: World, s: Settlement): boolean {
  if (s.buildings[BUILDINGS.indexOf('well')]! + s.buildings[BUILDINGS.indexOf('aqueduct')]! > 0) return true
  const p = w.planet
  if (riverFlow(w, s.cell) > 2) return true
  for (let k = 0; k < 6; k++) {
    const n = p.grid.neighbors[s.cell * 6 + k]!
    if (n >= 0 && p.water[n] === 3) return true
  }
  return false
}

function importance(dead: number, reached: number, severity: number, world: number): 1 | 2 | 3 | 4 | 5 {
  if (dead > 200 && dead > 0.25 * world) return 5
  if (dead >= 120 && dead > 0.04 * world) return 4
  if (dead >= 40 || (dead >= 15 && dead > 0.02 * world)) return 3
  return dead >= 5 || (reached >= 250 && severity >= 0.6) || (reached >= 40 && severity >= 0.85) ? 2 : 1
}

/** Starts a hazard: records it, tells the story if there is one, and applies all immediate effects. */
export function strike(ctx: SimContext, b: Blow): Hazard {
  const { w } = ctx
  const k = KINDS[b.kind]
  const h = w.hazards.create((id) => ({
    id, kind: b.kind, cell: b.cell, cells: b.cells, startTick: ctx.tick, endTick: ctx.tick + b.seasons, severity: b.severity, eventId: 0,
    name: '', tally: { imposed: b.imposed, deaths: 0, homes: 0, food: 0, people: 0 },
  }))
  const tally = h.tally!
  const rng = ctx.rng(`disaster ${h.id}`)
  const hits = townsIn(w, b.cells, b.force).map(({ s, force }) => plan(ctx, rng, b.kind, s, force, b.caught ?? 1))
  let worst: Hit | undefined, shaken = false
  for (const x of hits) {
    tally.deaths += x.dead.length
    tally.homes += x.homes
    tally.people += x.dead.length + x.living.length
    if (!worst || x.force * x.s.population > worst.force * worst.s.population) worst = x
    if (x.homeShare > 0.25 && x.s.population >= 20 && x.force > 0.3) shaken = true
  }
  const world = w.people.count
  const lasting = k.lethality === 0 || b.kind === 'drought'
  // The larger the world, the more it takes for a local mishap to be remembered.
  const told = b.imposed || (b.huge ?? 0) > 0 || tally.deaths >= Math.max(1, world * 0.0008) || (shaken && tally.people > world * 0.012)
    || (lasting && b.severity >= 0.3 && tally.people >= Math.max(12, world * 0.012))
  const where = told ? locate(w, b.cell, worst?.s, k.wide) : ''
  h.name = told ? b.title(where) : `${b.kind[0]!.toUpperCase()}${b.kind.slice(1)} of year ${ctx.year}`
  if (told) {
    const lost: string[] = []
    if (tally.deaths > 0) lost.push(`${people(tally.deaths)} died`)
    if (tally.homes > 0) lost.push(`${plural(tally.homes, 'home was', 'homes were')} destroyed`)
    else if (worst && worst.homeShare > 0.1) lost.push(`${percent(worst.homeShare)} of the shelters at ${worst.s.name} were destroyed`)
    const names = hits.map((x) => x.s.name)
    const toll = hits.length === 0 ? 'Nobody lived in its path.'
      : `It reached ${people(tally.people)} in ${names.length > 3 ? `${plural(names.length, 'settlement')}, among them ${names.slice(0, 3).join(', ')}` : names.join(names.length === 2 ? ' and ' : ', ')}. ${lost.length > 0 ? `${lost.join(' and ')}.` : lasting ? '' : 'Nobody was killed.'}`
    h.eventId = ctx.emit({
      type: k.event, title: h.name, description: `${b.story(where)} ${toll}`.trim(),
      importance: Math.max(importance(tally.deaths, tally.people, b.severity, world), b.huge ?? 1) as 1 | 2 | 3 | 4 | 5,
      cause: b.cause, causes: [...b.causes], cell: b.cell, settlements: hits.map((x) => x.s.id), civs: hits.map((x) => x.s.civId),
      people: hits.flatMap((x) => x.dead).filter((r) => w.people.fame[r]! >= 3).slice(0, 5).map((r) => w.people.id[r]!),
      consequences: lost, data: { severity: Math.round(b.severity * 100) / 100, deaths: tally.deaths, homes: tally.homes, people: tally.people, ...b.data },
    })
  }
  for (const x of hits) suffer(ctx, rng, h, x)
  if (k.wildlife > 0) cull(w, b.cells, k.wildlife * b.severity)
  return h
}

function suffer(ctx: SimContext, rng: Rng, h: Hazard, x: Hit): void {
  const { w } = ctx
  const { s, force } = x
  const k = KINDS[h.kind], p = w.people
  const detail = `${k.fate} at ${s.name}`
  for (const r of x.dead) ctx.kill(r, k.death, { causes: h.eventId > 0 ? [h.eventId] : [], detail })
  for (const [b, lost] of x.ruined) s.buildings[b]! -= lost
  if (x.homeShare > 0) s.housing *= 1 - x.homeShare
  if (x.ruined.length > 0) refreshMods(ctx, s, s.civId > 0 ? w.civs.get(s.civId) : undefined)
  if (k.stores > 0) spoil(ctx, h, s, k.stores * force * Math.min(1, exposure(w, s, h.kind)), PERISHABLE)
  if (force < 0.12) return
  const grief = -Math.round(18 + 62 * force * (h.kind === 'drought' || k.lethality === 0 ? 0.6 : 1))
  for (const r of x.living) {
    p.remember(r, 'disaster', grief, ctx.tick, h.eventId)
    p.stress[r] = Math.min(1, p.stress[r]! + 0.3 * force)
    if (x.homeShare > 0.05 && rng.next() < x.homeShare) p.remember(r, 'lost_home', grief - 10, ctx.tick, h.eventId)
  }
  burden(ctx, h, s, force)
}

/** Makes a hazard the known reason for a settlement's trouble this season. The strongest one wins because hazards are visited by rising severity. */
export function burden(ctx: SimContext, h: Hazard, s: Settlement, force: number): void {
  if (h.eventId > 0 && force > 0.15) ctx.signals.hardship.set(s.id, h.eventId)
  let push = ctx.signals.pushFactors.get(s.id)
  if (!push) ctx.signals.pushFactors.set(s.id, push = { hunger: 0, danger: 0, crowding: 0, oppression: 0, eventId: 0 })
  if (KINDS[h.kind].wide) push.hunger += 0.35 * force
  else push.danger += 0.5 * force
  if (h.eventId > 0) push.eventId = h.eventId
}

/** Destroys a share of stored goods and keeps account of the food. Returns the food lost. */
export function spoil(ctx: SimContext, h: Hazard, s: Settlement, share: number, goods: readonly Good[] = ['food']): number {
  const held = s.stock[FOOD]!
  let food = 0
  for (const g of goods) {
    const lost = takeStock(ctx, s, g, s.stock[GOODS.indexOf(g)]! * clamp01(share))
    if (g === 'food') food = lost
  }
  h.tally!.food += food
  if (goods.length > 1 && h.eventId > 0 && food > 0.15 * held && food >= 20) {
    ctx.consequence(h.eventId, `${s.name} lost ${percent(food / held)} of its stored food`)
  }
  return food
}

/** Kills a share of land animals, spread over the regions the cells belong to. */
export function cull(w: World, cells: readonly number[], share: number): void {
  const p = w.planet
  const touched = new Map<number, number>()
  for (const c of cells) if (p.water[c] === 0) touched.set(p.region[c]!, (touched.get(p.region[c]!) ?? 0) + 1)
  for (const [r, n] of touched) {
    const region = p.regions[r]
    if (!region) continue
    const left = 1 - clamp01(share) * Math.min(1, n / region.cells.length)
    for (const sp of w.species.all()) if (!sp.marine && sp.extinctTick < 0 && sp.pop[r]! > 0) sp.pop[r]! *= left
  }
}

/** Takes away shares of forest, plants and soil, scaled by the local force. */
export function scour(p: Planet, cells: readonly number[], force: number | readonly number[], forest: number, plants: number, soil: number): void {
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i]!, f = typeof force === 'number' ? force : force[i]!
    if (p.water[c] !== 0) continue
    p.forest[c]! *= 1 - forest * f
    p.vegetation[c]! *= 1 - plants * f
    p.soil[c]! *= 1 - soil * f
  }
}

/** Grid steps that cover a distance, at most `max`. */
export const ringsFor = (p: Planet, km: number, max: number): number => clamp(Math.round(km / cellSizeKm(p)), 0, max)
/** Land cells within a distance, in rings outward. */
export const landWithin = (p: Planet, cell: number, km: number, max: number, also?: (c: number) => boolean): number[] =>
  cellsWithin(p.grid, cell, ringsFor(p, km, max), (c) => p.water[c] === 0 && (!also || also(c)))

/** Another season under a lasting hazard: a few more deaths, tired people, and a reason to leave. */
export function wear(ctx: SimContext, h: Hazard, force: number): void {
  const k = KINDS[h.kind], p = ctx.w.people
  const rng = ctx.rng(`disaster wear ${h.id}`)
  const yearly = (ctx.tick - h.startTick) % 4 === 0
  for (const { s } of townsIn(ctx.w, h.cells)) {
    const climatic = h.kind === 'drought' || h.kind === 'heatwave' || h.kind === 'coldwave'
    const hit = climatic ? plan(ctx, rng, h.kind, s, force, 1) : null
    for (const r of hit?.dead ?? []) ctx.kill(r, k.death, { causes: h.eventId > 0 ? [h.eventId] : [], detail: `${k.fate} at ${s.name}` })
    h.tally!.deaths += hit?.dead.length ?? 0
    for (const r of hit?.living ?? ctx.residents(s.id)) {
      p.stress[r] = Math.min(1, p.stress[r]! + 0.04 * force)
      if (yearly && force > 0.3) p.remember(r, 'disaster', -Math.round(20 + 30 * force), ctx.tick, h.eventId)
    }
    burden(ctx, h, s, force)
  }
}
