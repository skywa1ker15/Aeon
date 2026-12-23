/** Where new infections come from: herds, hunted animals, granary rodents, fouled water and biting insects. */
import { ACTIONS, BUILDINGS, GOODS, OCCUPATIONS } from '../../constants.ts'
import { clamp01, rateToChance } from '../../core/dmath.ts'
import { cellAreaKm2 } from '../../core/geo.ts'
import type { Rng } from '../../core/rng.ts'
import type { Disease, Settlement, SimContext, Species, World } from '../../types.ts'
import { floodAt, insects, LIVESTOCK, susceptibility } from './care.ts'
import { infect, openOutbreak } from './outbreak.ts'
import { Called, createDisease, hasRefuge, LIFELONG } from './strain.ts'

const FOOD = GOODS.indexOf('food'), GRANARY = BUILDINGS.indexOf('granary'), PASTURE = BUILDINGS.indexOf('pasture')
const HUNTER = OCCUPATIONS.indexOf('hunter'), HERDER = OCCUPATIONS.indexOf('herder')
const HUNTING = ACTIONS.indexOf('hunt'), HERDING = ACTIONS.indexOf('herd')

type Source = 'herd' | 'hunt' | 'rodents' | 'water' | 'insects'
const SOURCES: Source[] = ['herd', 'hunt', 'rodents', 'water', 'insects']
/** Yearly jumps into a settlement at full exposure. Most start and end with one patient. */
const RATE: Record<Source, number> = { herd: 0.005, hunt: 0.003, rodents: 0.005, water: 0.008, insects: 0.008 }

export interface Exposure { rates: number[]; game: Species[]; herds: Species[]; rodents: Species[] }
/** Exposure 0..1 of a settlement to each source, times its yearly rate. */
export function exposureOf(w: World, s: Settlement): Exposure {
  const region = w.planet.region[s.cell]!, area = Math.max(1, w.planet.regions[region]?.cells.length ?? 1) * cellAreaKm2(w.planet)
  const pop = Math.max(1, s.population), crowd = pop / (pop + 120)
  const game: Species[] = [], herds: Species[] = [], rodents: Species[] = []
  // Living weight per square kilometre.
  let gameDensity = 0, rodentDensity = 0
  for (const x of w.species) {
    if (x.extinctTick >= 0 || x.marine) continue
    if (x.domesticatedTick >= 0) herds.push(x)
    const kg = ((x.pop[region] ?? 0) * x.bodyMassKg) / area
    if (kg <= 0 || x.guild === 'insect' || x.guild === 'fish') continue
    if (x.guild === 'small_mammal') { rodents.push(x); rodentDensity += kg } else { game.push(x); gameDensity += kg }
  }
  const herding = herds.length ? clamp01((s.stock[LIVESTOCK]! + s.buildings[PASTURE]! * 10 + s.labor[HERDER]! * 4) / pop) : 0
  const hunting = clamp01((4 * s.labor[HUNTER]!) / pop) * (gameDensity / (gameDensity + 200))
  const stores = clamp01(s.buildings[GRANARY]! * 0.4 + s.stock[FOOD]! / pop / 8)
  const foul = 1 - s.sanitation
  return {
    game, herds, rodents,
    rates: [
      RATE.herd * herding * (0.3 + 0.7 * crowd), RATE.hunt * hunting, RATE.rodents * (rodentDensity / (rodentDensity + 25)) * stores * crowd,
      RATE.water * foul * foul * crowd * (floodAt(w, s) ? 4 : 1), RATE.insects * Math.min(1, insects(w, s.cell)) * (0.2 + 0.8 * crowd),
    ],
  }
}

const ROUTES: Record<Source, [Disease['transmission'], number][]> = {
  herd: [['air', 0.55], ['contact', 0.35], ['water', 0.1]], hunt: [['contact', 0.65], ['air', 0.35]], rodents: [['vector', 0.65], ['contact', 0.35]], water: [['water', 1]], insects: [['vector', 1]],
}

/** Yearly chance that an animal or environmental infection reaches someone here. */
export function emerge(ctx: SimContext, s: Settlement): void {
  const { w } = ctx
  if (s.population < 5) return
  const rng = ctx.rng(`health:emerge:${s.id}`), x = exposureOf(w, s)
  if (!rng.chance(rateToChance(x.rates.reduce((a, b) => a + b, 0) * w.config.rates.disease, 1))) return
  const source = SOURCES[rng.weighted(x.rates)]!
  const host = patientFor(ctx, rng, s, source)
  if (host < 0) return
  const pool = source === 'herd' ? x.herds : source === 'hunt' ? x.game : source === 'rodents' ? x.rodents : []
  const animal = pool.length ? pool[rng.weighted(pool.map((a) => Math.max(1, a.pop[w.planet.region[s.cell]!] ?? 1)))]! : undefined
  const routes = ROUTES[source], transmission = routes[rng.weighted(routes.map((r) => r[1]))]![0]
  const how = jumpText(w, s, source, animal, w.people.fullName(host)), flood = source === 'water' ? floodAt(w, s) : 0

  // The same hosts and waters usually give back an infection people have met before.
  const known = w.diseases.filter((d) => d.cases === 0 && d.extinctTick < 0 && d.totalCases > 0 && hasRefuge(w, d) && (animal ? d.reservoirSpecies === animal.id : d.reservoirSpecies === 0 && d.transmission === transmission))
  if (known.length && !rng.chance(Math.max(0.15, 0.7 / (1 + known.length)))) {
    const d = rng.pick(known)
    if (susceptibility(w, host, d) === 0) return
    // Every return is a slightly different strain, on the whole a little better suited to people.
    d.lethality = Math.min(0.5, d.lethality * rng.range(0.75, 1.15))
    infect(w, host, d, openOutbreak(ctx, d, s, 0, how, [flood]))
    return
  }
  const d = createDisease(ctx, rng, { transmission, reservoirSpecies: animal?.id ?? 0 }, s.name)
  introduce(ctx, d, s, [host], how, [flood])
}

function patientFor(ctx: SimContext, rng: Rng, s: Settlement, source: Source): number {
  const p = ctx.w.people, rows = ctx.residents(s.id).filter((r) => p.infection[r] === 0)
  const job = source === 'hunt' ? [HUNTER, HUNTING] : source === 'herd' ? [HERDER, HERDING] : undefined
  const likely = job ? rows.filter((r) => p.occupation[r] === job[0] || p.action[r] === job[1]) : rows
  return likely.length ? rng.pick(likely) : rows.length ? rng.pick(rows) : -1
}
function jumpText(w: World, s: Settlement, source: Source, animal: Species | undefined, host: string): string {
  const beast = animal ? animal.name.toLowerCase() : 'animals'
  switch (source) {
    case 'herd': return `an infection of the herds (${beast}) passed to ${host} in ${s.name}`
    case 'hunt': return `${host} caught an infection of wild animals (${beast}) after butchering a kill`
    case 'rodents': return `rodents (${beast}) in the food stores of ${s.name} passed it to ${host}`
    case 'water': return `${host} drank water fouled by the waste of ${s.population} people in ${s.name}${floodAt(w, s) ? ' after the flood' : ''}`
    case 'insects': return `biting insects on the warm, wet land around ${s.name} passed it to ${host}`
  }
}

/** Infects the given residents and records the arrival. The first arrival of a disease is its emergence event. */
function introduce(ctx: SimContext, d: Disease, s: Settlement, rows: number[], cause: string, causes: number[]): number {
  const { w } = ctx, p = w.people, first = d.eventId === 0
  const names = rows.slice(0, 3).map((r) => p.fullName(r)).join(', ')
  const lasting = d.immunity >= LIFELONG ? 'Survivors are immune for life.' : d.immunity > 0 ? `Survivors are immune for about ${Math.max(1, Math.round(d.immunity / 4))} years.` : 'Surviving it gives no protection.'
  const id = ctx.emit({
    type: first ? 'disease_emerged' : 'epidemic', importance: rows.length >= 10 ? 2 : 1, title: first ? `${Called(d)} appears in ${s.name}` : `${Called(d)} reaches ${s.name}`,
    description: `${rows.length === 1 ? `${names} is the first patient` : `${rows.length} people are ill, among them ${names}`}. The signs are ${d.symptoms}. ${lasting}`,
    cause, causes: first ? causes : [...causes, d.eventId], cell: s.cell, people: rows.slice(0, 8).map((r) => p.id[r]!), settlements: [s.id], civs: [s.civId],
    data: { disease: d.id, transmission: d.transmission, patients: rows.length, lethality: Math.round(d.lethality * 1000) / 1000 },
  })
  if (first) d.eventId = id
  const o = openOutbreak(ctx, d, s, 0, cause, [id])
  for (const r of rows) infect(w, r, d, o)
  return id
}

/** Infects `count` residents, the unprotected first. Returns the event id, or 0 when nobody lives there. */
export function introduceDisease(ctx: SimContext, disease: Disease, settlementId: number, count: number, cause: string, causes: number[] = []): number {
  const { w } = ctx, s = w.settlements.get(settlementId)
  if (!s || s.endedTick >= 0) return 0
  const rng = ctx.rng(`health:introduce:${disease.id}:${settlementId}`)
  const open: number[] = [], guarded: number[] = []
  for (const r of ctx.residents(settlementId)) if (w.people.infection[r] === 0) (susceptibility(w, r, disease) > 0 ? open : guarded).push(r)
  const rows = [...rng.shuffle(open), ...rng.shuffle(guarded)].slice(0, Math.max(1, Math.round(count)))
  if (rows.length === 0) return 0
  disease.extinctTick = -1
  return introduce(ctx, disease, s, rows, cause, causes)
}
