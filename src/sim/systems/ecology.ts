/**
 * Wildlife: 26 to 40 species in a food web, living as real numbers of animals per region.
 * A quarter of the regions is processed each season, so each one gets a yearly step.
 */
import type { SimContext, System } from '../types.ts'
import { DIRT, FARM, WOOD, WOOD_REF, ensureSurveys, readThermometers } from './ecology/regions.ts'
import { count, describeRegion, herd, nameList, percent, settlementsIn } from './ecology/words.ts'
import { buildWeb, habitatTarget, seasonalMoves, stepRegion, type News } from './ecology/dynamics.ts'
import { lineages } from './ecology/lineages.ts'
import { domesticate } from './ecology/taming.ts'

export { createSpecies, seedWildlife, type NewSpecies } from './ecology/generate.ts'
export { dangerAt, gameAt, harvestGame } from './ecology/hunting.ts'

const ROTATION = 4
/** Habitat health at which a region counts as lost, and as recovered. */
const LOST = 0.5, RECOVERED = 0.75

export const ecologySystem: System = {
  name: 'ecology',
  run(ctx) {
    const { w, tick } = ctx
    const regions = w.planet.regions
    if (regions.length === 0) return
    ensureSurveys(w)
    const years = w.config.rates.ecology
    const weather = readThermometers(w)
    const web = buildWeb(w, years, weather.water)
    if (years > 0) seasonalMoves(w, web, weather)
    const rng = ctx.rng('ecology')
    const news: News[] = []
    for (let r = tick % ROTATION; r < regions.length; r += ROTATION) {
      const before = regions[r]!.habitat
      stepRegion(w, web, r, years, ctx.year, rng.next(), news)
      const after = regions[r]!.habitat
      if (after < LOST && before >= LOST && !regions[r]!.lossEvent) habitatLost(ctx, r)
      else if (after > RECOVERED && regions[r]!.lossEvent) habitatRecovered(ctx, r)
    }
    for (const n of news) report(ctx, n)
    lineages(ctx, web)
    domesticate(ctx)
  },
}

function habitatLost(ctx: SimContext, r: number): void {
  const { w } = ctx
  const region = w.planet.regions[r]!, e = region.eco!
  const place = describeRegion(w, region), people = settlementsIn(ctx, r)
  const felled = Math.max(0, e[WOOD_REF]! - e[WOOD]!)
  // The heaviest single burden names the cause; the hunted share is what the visible ones leave unexplained.
  const farm = 0.75 * e[FARM]!, dirt = 0.8 * e[DIRT]!, wood = (0.55 * felled) / Math.max(0.15, e[WOOD_REF]!)
  const hunted = 1 - region.habitat / Math.max(0.01, habitatTarget(e, 0))
  const worst = Math.max(farm, dirt, wood, hunted)
  const hazard = worst === wood ? w.hazards.find((h) => h.cells.some((c) => w.planet.region[c] === r)) : undefined
  const by = people.length > 0 ? ` by the people of ${nameList(people)}` : ''
  const cause = worst === farm ? `fields now cover ${percent(e[FARM]!)} of the land, worked${by || ' from neighbouring country'}`
    : worst === dirt ? `pollution fouls ${region.marine ? 'the water' : 'land and streams'} at ${percent(e[DIRT]!)} of the worst level`
      : worst === wood ? `forest shrank from ${percent(e[WOOD_REF]!)} to ${percent(e[WOOD]!)} of the land${hazard ? ` during ${hazard.name || `the ${hazard.kind}`}` : by}`
        : `hunting${by} kept thinning the herds`
  const suffering = w.species.filter((s) => s.extinctTick < 0 && s.bodyMassKg >= 5 && s.pop[r]! >= 10).sort((a, b) => b.bodyMassKg - a.bodyMassKg).slice(0, 3)
  region.lossEvent = ctx.emit({
    type: 'habitat_loss', importance: people.length > 0 ? 2 : 1, key: `eco:lost:${r}`, keyYears: 50,
    title: `Wildlife is losing ${place}`,
    description: `Less than half of ${place} still works as habitat.${suffering.length > 0 ? ` It holds about ${suffering.map((s) => `${count(s.pop[r]!)} ${herd(s.name)}`).join(', ')}.` : ' No large animals are left there.'}`,
    cause, causes: hazard ? [hazard.eventId] : [], cell: region.cells[0]!, settlements: people.slice(0, 6).map((s) => s.id), civs: people.map((s) => s.civId),
    data: { region: r, habitat: Math.round(region.habitat * 100) / 100, farmed: Math.round(e[FARM]! * 100) / 100, forest: Math.round(e[WOOD]! * 100) / 100 },
  })
}

function habitatRecovered(ctx: SimContext, r: number): void {
  const { w } = ctx
  const region = w.planet.regions[r]!, e = region.eco!, lost = region.lossEvent!
  const place = describeRegion(w, region), people = settlementsIn(ctx, r)
  const id = ctx.emit({
    type: 'ecosystem_recovery', importance: 1, key: `eco:back:${r}`, keyYears: 50,
    title: `Wild country has returned to ${place}`,
    description: `${percent(region.habitat)} of ${place} works as habitat again, and ${w.species.filter((s) => s.extinctTick < 0 && s.pop[r]! > 0).length} wild species live there.`,
    cause: `the pressure on it eased: fields cover ${percent(e[FARM]!)} of the land${region.marine ? '' : `, forest ${percent(e[WOOD]!)}`}, and ${people.length === 0 ? 'nobody lives there any more' : `${people.length} settlement${people.length === 1 ? ' remains' : 's remain'}`}`,
    causes: [lost], cell: region.cells[0]!, settlements: people.slice(0, 6).map((s) => s.id), data: { region: r },
  })
  if (id) ctx.consequence(lost, `Wild country returned to ${place} in year ${ctx.year}.`)
  region.lossEvent = 0
}

/** Only what happens where people live becomes history; elsewhere nobody would know, and the numbers still change. */
function report(ctx: SimContext, n: News): void {
  const { w } = ctx
  // Local outbreaks matter to people only when they cut deep into their main game.
  if (n.kind === 'plague' && (n.after > n.before * 0.6 || n.share < 0.3)) return
  const people = settlementsIn(ctx, n.region)
  if (people.length === 0) return
  const s = n.species, kind = herd(s.name), region = w.planet.regions[n.region]!, place = describeRegion(w, region), who = nameList(people)
  const base = { cell: people[0]!.cell, settlements: people.slice(0, 6).map((x) => x.id), civs: people.map((x) => x.civId) }
  if (n.kind === 'arrived') {
    const from = w.planet.regions[n.from]!
    ctx.emit({
      ...base, type: 'species_migrated', importance: 1, key: `eco:arrived:${s.id}`, keyYears: 300,
      title: `${kind} moved into the country around ${people[0]!.name}`,
      description: `About ${count(n.animals)} ${kind} came to ${place} from ${describeRegion(w, from)}. None had been living there.`,
      cause: n.why === 'climate' ? 'the seasons in their old range no longer suit them' : n.why === 'habitat' ? `their old range has lost ${percent(1 - from.habitat)} of its habitat` : 'their old range is full, while this one stood empty of their kind',
      causes: n.why === 'habitat' && from.lossEvent ? [from.lossEvent] : [], data: { species: s.id, region: n.region, from: n.from, animals: Math.round(n.animals) },
    })
  } else if (n.kind === 'gone') {
    ctx.emit({
      ...base, type: 'resource_depleted', importance: s.bodyMassKg >= 100 ? 2 : 1, key: `eco:gone:${s.id}:${n.region}`, keyYears: 200,
      title: `No ${kind} are left around ${people[0]!.name}`,
      description: `The last ${kind} in ${place} are gone. Hunters from ${who} must look for other game.`,
      cause: `hunters killed more ${kind} than were born each year`, causes: region.lossEvent ? [region.lossEvent] : [], data: { species: s.id, region: n.region },
    })
  } else {
    ctx.emit({
      ...base, type: 'resource_depleted', importance: 1, key: `eco:plague:${n.region}`, keyYears: 100,
      title: `Disease struck the ${kind} near ${people[0]!.name}`,
      description: `The ${kind} in ${place} fell from about ${count(n.before)} to ${count(n.after)} within a year. They had been ${percent(n.share)} of the game and fish within reach of ${who}.`,
      cause: `crowded herds: there were more ${kind} than the country could feed well`, data: { species: s.id, region: n.region },
    })
  }
}
