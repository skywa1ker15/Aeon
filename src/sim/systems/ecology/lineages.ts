/** Slow change of species: tolerance shift, isolation and new species, extinction. */
import type { Guild, SimContext, Species, World } from '../../types.ts'
import { HAZARD_KINDS } from '../../constants.ts'
import { clamp, rateToChance } from '../../core/dmath.ts'
import type { Rng } from '../../core/rng.ts'
import { BY_CLIMATE, BY_DISEASE, BY_HABITAT, BY_HUNGER, BY_HUNTING, BY_RIVALS, KILLED, SWING, TEMP, rangeOf } from './regions.ts'
import { count, describeRegion, herd, mass } from './words.ts'
import { createSpecies } from './generate.ts'
import type { Web } from './dynamics.ts'

/** Living species a world supports before new ones stop appearing; keeps the food web and the workload bounded. */
const MAX_SPECIES = 44
/** Guilds a lineage can grow into when nothing else fills them. */
const VACANCY: Readonly<Partial<Record<Guild, readonly Guild[]>>> = {
  small_mammal: ['browser', 'grazer', 'omnivore'], grazer: ['browser'], browser: ['grazer'], omnivore: ['predator', 'browser'], predator: ['apex', 'scavenger'], apex: ['predator'], bird: ['scavenger', 'browser'],
}
const CHECK_YEARS = 10

/** Yearly bookkeeping for a quarter of the species each tick, and a deeper look at each one every ten years. */
export function lineages(ctx: SimContext, web: Web): void {
  const { w, tick } = ctx
  for (let i = 0; i < web.species.length; i++) {
    const s = web.species[i]!
    if (web.total[i]! < 1000 && worldTotal(s) < 1) { vanish(ctx, s); continue }
    if (s.id % 4 === tick % 4 && s.losses) {
      const l = s.losses
      l[BY_HUNTING]! += l[KILLED]! / Math.max(1, web.total[i]! + l[KILLED]!)
      l[KILLED] = 0
      for (let k = BY_HUNTING; k < l.length; k++) l[k]! *= 0.97
    }
    if (s.id % (CHECK_YEARS * 4) !== tick % (CHECK_YEARS * 4)) continue
    acclimatise(w, s, web.total[i]!)
    isolate(ctx, web, s)
  }
}

const worldTotal = (s: Species): number => {
  let sum = 0
  for (let r = 0; r < s.pop.length; r++) sum += s.pop[r]!
  return sum
}

/** Tolerated temperatures follow the climate the species lives in, slowly, and faster for quick breeders. */
function acclimatise(w: World, s: Species, total: number): void {
  if (total <= 0) return
  let cold = 0, heat = 0
  for (let r = 0; r < s.pop.length; r++) {
    const here = s.pop[r]!
    if (here <= 0) continue
    const e = w.planet.regions[r]!.eco!
    cold += here * Math.max(0, s.tempMin + 2.5 - (e[TEMP]! - e[SWING]!))
    heat += here * Math.max(0, e[TEMP]! + e[SWING]! - (s.tempMax - 2.5))
  }
  const shift = ((heat - cold) / total) * 0.05 * Math.min(1, s.growth) * w.config.rates.mutation * w.config.rates.ecology
  s.tempMin += shift
  s.tempMax += shift
}

/** Finds the largest population cut off from the main one, remembers how long, and lets it become a species of its own. */
function isolate(ctx: SimContext, web: Web, s: Species): void {
  const { w, tick } = ctx
  const regions = w.planet.regions
  // Strong travellers cross the gaps, so their populations keep mixing.
  if (s.mobility >= 0.7) return
  const seen = new Uint8Array(regions.length)
  const groups: { cells: number[]; animals: number }[] = []
  for (let start = 0; start < regions.length; start++) {
    if (seen[start] || s.pop[start]! <= 0) continue
    seen[start] = 1
    const members = [start]
    let animals = 0
    for (let k = 0; k < members.length; k++) {
      animals += s.pop[members[k]!]!
      for (const n of regions[members[k]!]!.neighbors) {
        if (seen[n] || s.pop[n]! <= 0 || web.water[n] !== web.water[start]) continue
        seen[n] = 1
        members.push(n)
      }
    }
    groups.push({ cells: members, animals })
  }
  if (groups.length < 2) { delete s.isolated; return }
  groups.sort((a, b) => b.animals - a.animals || a.cells[0]! - b.cells[0]!)
  const apart = groups.findIndex((g, k) => k > 0 && s.isolated !== undefined && g.cells.includes(s.isolated.region))
  if (apart < 0) {
    if (groups[1]!.animals >= 200) s.isolated = { region: groups[1]!.cells[0]!, sinceTick: tick }
    else delete s.isolated
    return
  }
  const group = groups[apart]!, years = (tick - s.isolated!.sinceTick) / 4
  const pace = w.config.rates.mutation * w.config.rates.ecology
  if (group.animals < 200 || web.species.length >= MAX_SPECIES || years * pace < 2000 + 200 / s.growth) return
  // Empty niches make room for newcomers.
  const room = clamp(30 / web.species.length, 0.5, 4)
  const rng = ctx.rng(`speciation:${s.id}`)
  if (rng.chance(rateToChance((pace * room) / 9000, CHECK_YEARS))) branch(ctx, rng, s, group.cells, group.animals, years)
}

function branch(ctx: SimContext, rng: Rng, s: Species, cells: number[], animals: number, years: number): void {
  const { w } = ctx
  const living = new Set(w.species.filter((x) => x.extinctTick < 0 && x.marine === s.marine).map((x) => x.guild))
  const vacant = VACANCY[s.guild]?.find((g) => !living.has(g))
  const home = cells.reduce((a, b) => (s.pop[b]! > s.pop[a]! ? b : a))
  // Island rule: large animals shrink in a small range, small ones grow.
  const small = cells.length <= 6
  const scale = s.bodyMassKg > 50 ? (small ? rng.range(0.45, 0.85) : rng.range(0.8, 1.3)) : small ? rng.range(1.15, 1.9) : rng.range(0.75, 1.35)
  const child = createSpecies(w, rng, { guild: vacant ?? s.guild, regionIndex: home, count: 0, parentId: s.id, massScale: scale })
  // The isolated animals are the new species: they change name, none are added.
  for (const r of cells) { child.pop[r] = s.pop[r]!; s.pop[r] = 0 }
  delete s.isolated
  const place = describeRegion(w, w.planet.regions[home]!)
  const size = child.bodyMassKg / s.bodyMassKg, changed = size < 0.93 || size > 1.07
  ctx.emit({
    type: 'species_emerged', importance: 2, title: `The ${child.name} has become a species of its own`,
    description: `About ${count(animals)} ${herd(s.name)} around ${place} had bred apart from the rest of their kind for ${Math.floor(years)} years. ${changed ? `They now weigh about ${mass(child.bodyMassKg)} instead of ${mass(s.bodyMassKg)}` : 'They keep the size of their ancestors but not their coat'}, and no longer interbreed with them.${vacant ? ` With no other ${vacant.replace('_', ' ')} left, they took up that way of life.` : ''}`,
    cause: `${Math.floor(years)} years of isolation in ${cells.length} region${cells.length === 1 ? '' : 's'}${changed ? `, where ${size < 1 ? 'smaller' : 'larger'} bodies did better` : ''}`,
    cell: w.planet.regions[home]!.cells[0] ?? -1, data: { species: child.id, parent: s.id, animals: Math.round(animals) },
  })
}

/** The last wild animal has died: work out why from what was killing the species, and record it. */
function vanish(ctx: SimContext, s: Species): void {
  const tame = s.domesticatedTick >= 0
  const key = `eco:extinct:${s.id}`
  if (tame && ctx.w.history.keys[key] !== undefined) return
  if (!tame) s.extinctTick = ctx.tick
  s.pop.fill(0)
  delete s.isolated
  const { w } = ctx
  const recent = w.history.recent
  const l = s.losses
  let why = 0
  if (l) for (let k = BY_HUNTING; k < l.length; k++) if (l[k]! > (why ? l[why]! : 0.05)) why = k
  // Sudden ends (an owner's command, an eruption) leave no slow losses behind.
  const blow = why ? undefined : recent.findLast((e) => ctx.tick - e.tick <= 4 && (e.type === 'intervention' || (HAZARD_KINDS as readonly string[]).includes(e.type)))
  const last = recent.findLast((e) => e.data['species'] === s.id && e.type === 'resource_depleted')
  const causes = blow ? [blow.id] : last ? [last.id] : []
  const prey = s.prey.map((id) => w.species.get(id)).filter((p) => p !== undefined)
  let cause = 'too few animals were left to find each other and breed'
  if (blow) cause = blow.title
  else if (why === BY_HUNTING) cause = 'people killed more of them each year than were born'
  else if (why === BY_HABITAT) {
    cause = 'fields, felling and pollution destroyed the country it lived in'
    for (const r of rangeOf(w, s)) { const lost = w.planet.regions[r]!.lossEvent; if (lost && causes.length < 4) causes.push(lost) }
  } else if (why === BY_CLIMATE) {
    cause = `the seasons moved outside the ${Math.round(s.tempMin)} to ${Math.round(s.tempMax)} °C it could stand, or its habitat turned into another kind of country`
    const shift = recent.findLast((e) => e.type === 'climate_shift')
    if (shift) causes.push(shift.id)
  } else if (why === BY_HUNGER) {
    const gone = prey.filter((p) => p.extinctTick >= 0)
    cause = gone.length > 0 ? `its prey died out: ${gone.map((p) => herd(p.name)).join(', ')}` : 'its prey became too scarce to live on'
    for (const p of gone) { const e = recent.findLast((x) => x.type === 'species_extinct' && x.data['species'] === p.id); if (e) causes.push(e.id) }
  } else if (why === BY_DISEASE) cause = 'disease ran through its last crowded herds'
  else if (why === BY_RIVALS) cause = 'hunters and competing species took what it needed'
  const eaters = w.species.filter((x) => x.extinctTick < 0 && x.prey.includes(s.id)).map((x) => herd(x.name))
  ctx.emit({
    type: 'species_extinct', importance: s.bodyMassKg >= 100 || s.domesticable ? 3 : 2, key, keyYears: 1e6,
    title: tame ? `The last wild ${herd(s.name)} are gone` : `The ${s.name} is extinct`,
    description: tame
      ? `No wild ${herd(s.name)} remain. The kind survives only in the herds that people keep.`
      : `The last ${s.name} has died${s.parentId > 0 ? `, ${Math.floor((ctx.tick - s.originTick) / 4)} years after it became a species of its own` : ''}. It weighed about ${mass(s.bodyMassKg)} and lived in ${s.biomes.slice(0, 3).map((b) => b.replaceAll('_', ' ')).join(', ')} country.`,
    cause, causes, settlements: last?.settlements ?? [], cell: last?.cell ?? -1,
    consequences: eaters.length > 0 ? [`${eaters.slice(0, 4).join(', ')} lost one of their prey.`] : [],
    data: { species: s.id, guild: s.guild },
  })
}
