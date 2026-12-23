/** Owner powers over weather, disasters, resources, wildlife and disease. */
import { DEPOSIT_KINDS, GOODS, HAZARD_KINDS, TICKS_PER_YEAR, WATER_NONE } from '../constants.ts'
import type { DepositKind, Good, HazardKind } from '../constants.ts'
import { createSpecies } from '../systems/ecology.ts'
import { addStock, takeStock } from '../systems/economy.ts'
import { triggerHazard } from '../systems/disasters.ts'
import { imposeCo2 } from '../systems/environment-climate.ts'
import { announceDeposit } from '../systems/exploration.ts'
import { createDisease, eradicateDisease, introduceDisease } from '../systems/health.ts'
import { called, Called } from '../systems/health/strain.ts'
import type { Deposit, Disease, Guild, Planet, World } from '../types.ts'
import { cellsInRadius, landInRadius } from './land.ts'
import { article, CAUSE, diseaseOf, group, number, pick, placeOf, plural, Refusal, select, sentence, settlementOf, speciesOf, text, toggle, words, type Act, type Power } from './power.ts'
import { imposeWeather } from './weather.ts'

// ───────── disasters
const HAZARDS: Record<HazardKind, { label: string; name: string; description: string }> = {
  drought: { label: 'Cause a drought', name: 'drought', description: 'Withholds rain from a region, so that crops wither and rivers shrink.' },
  flood: { label: 'Cause a flood', name: 'flood', description: 'Sends a river or lake over its banks, damaging buildings and stores.' },
  wildfire: { label: 'Start a wildfire', name: 'wildfire', description: 'Sets fire to forest and dry grass; it spreads as far as the fuel allows.' },
  storm: { label: 'Raise a storm', name: 'storm', description: 'Brings violent wind and rain down on a place.' },
  hurricane: { label: 'Send a hurricane', name: 'hurricane', description: 'Sends a great sea storm along a track through a place.' },
  eruption: { label: 'Make a volcano erupt', name: 'volcanic eruption', description: 'Opens a volcano at a place; a strong eruption also dims the sun for years.' },
  earthquake: { label: 'Cause an earthquake', name: 'earthquake', description: 'Breaks the ground at a place; heavy buildings suffer most.' },
  heatwave: { label: 'Bring a heatwave', name: 'heatwave', description: 'Puts a region under extreme heat for a while.' },
  coldwave: { label: 'Bring extreme cold', name: 'cold wave', description: 'Puts a region under extreme cold for a while.' },
  tsunami: { label: 'Raise a tsunami', name: 'tsunami', description: 'Sends a great wave from the sea onto the nearest coasts.' },
  locusts: { label: 'Send locusts', name: 'locust swarm', description: 'Releases a swarm that eats fields and pastures and then moves on.' },
  blight: { label: 'Spread a crop blight', name: 'crop blight', description: 'Infects the crops of a region, which ruins its harvests.' },
}
const strength = (severity: number): string => (severity >= 0.85 ? 'devastating' : severity >= 0.6 ? 'severe' : severity >= 0.35 ? 'moderate' : 'weak')

const hazardPower = (kind: HazardKind): Power => {
  const h = HAZARDS[kind]
  return {
    spec: { kind: `trigger_${kind}`, label: h.label, group: 'disasters', description: h.description, params: [pick('cell', 'Where'), number('severity', 'Strength', 5, 100, 60, 5, '%')], destructive: true },
    run(a) {
      const { w } = a, cell = a.num('cell'), severity = a.num('severity') / 100
      const eventId = triggerHazard(a.ctx, kind, cell, severity, CAUSE, a.causes)
      const active = w.hazards.find((x) => x.eventId === eventId && eventId > 0)
      if (!active && eventId <= 0) throw new Refusal(`a ${h.name} cannot happen ${placeOf(w, cell)}`)
      const hit = active ? w.settlements.filter((s) => s.endedTick < 0 && active.cells.includes(s.cell)) : []
      const deaths = active?.tally?.deaths ?? 0
      return {
        title: `${sentence(article(h.name))} was sent ${placeOf(w, cell)}`, importance: severity >= 0.6 ? 3 : 2, cell, settlements: hit.map((s) => s.id), civs: hit.map((s) => s.civId),
        data: { hazard: kind, severity, hazardEvent: eventId },
        result: `${sentence(article(strength(severity)))} ${h.name} struck ${placeOf(w, cell)}, reaching ${plural(hit.length, 'settlement')}${deaths > 0 ? ` and killing ${plural(deaths, 'person', 'people')} so far` : ''}.`,
      }
    },
  }
}

// ───────── land and deposits
const LAYERS = { 'fertile soil': 'soil', 'wild plants': 'vegetation', forest: 'forest', pollution: 'pollution' } as const
const LAYER_NAMES = Object.keys(LAYERS) as (keyof typeof LAYERS)[]
const depositAt = (p: Planet, cell: number, kind: string): Deposit | undefined => p.deposits.find((d) => d.cell === cell && d.kind === kind && d.remaining > 0)
const mean = (layer: Float32Array, cells: number[]): number => cells.reduce((sum, c) => sum + layer[c]!, 0) / cells.length

// ───────── wildlife
const GUILDS: readonly Guild[] = ['grazer', 'browser', 'omnivore', 'predator', 'apex', 'scavenger', 'decomposer', 'small_mammal', 'bird', 'fish', 'sea_mammal', 'plankton', 'insect']
const GUILD_NOUN: Record<Guild, string> = {
  grazer: 'a grazer', browser: 'a browser', omnivore: 'an omnivore', predator: 'a predator', apex: 'an apex predator', scavenger: 'a scavenger', decomposer: 'a decomposer', small_mammal: 'a small mammal',
  bird: 'a bird', fish: 'a fish', sea_mammal: 'a sea mammal', plankton: 'a kind of plankton', insect: 'an insect',
}
const AT_SEA: ReadonlySet<string> = new Set(['fish', 'sea_mammal', 'plankton'])
const total = (pop: Float32Array): number => pop.reduce((sum, x) => sum + x, 0)

// ───────── disease
const TRANSMISSIONS: readonly Disease['transmission'][] = ['air', 'water', 'contact', 'vector']
const spread = { air: 'through the air', water: 'through water', contact: 'by touch', vector: 'by insects' } as const
const CASES = number('cases', 'First cases', 1, 200, 5, 1, 'people')
const inhabited = (w: World, id: number): string | null => (w.settlements.must(id).population > 0 ? null : 'nobody lives there')

function outbreak(a: Act, d: Disease): { infected: number } {
  const s = settlementOf(a.w, a.params), before = d.totalCases
  introduceDisease(a.ctx, d, s.id, a.num('cases'), CAUSE, a.causes)
  const p = a.w.people
  const infected = Math.max(d.totalCases - before, a.ctx.residents(s.id).filter((r) => p.infection[r] === d.id && p.infectedTick[r] === a.w.tick).length)
  if (infected === 0) throw new Refusal(`nobody in ${s.name} could be infected with ${called(d)}`)
  return { infected }
}

export const NATURE_POWERS: Power[] = [
  {
    spec: {
      kind: 'change_weather', label: 'Change the weather of a region', group: 'climate', description: 'Sets how much rain falls and how warm it is around a place for a number of years.',
      params: [
        pick('cell', 'Centre'), number('radius', 'Radius', 50, 2500, 400, 50, 'km'), number('rain', 'Rain compared with normal', 0, 400, 60, 5, '%'), number('warmer', 'Warmer (or colder)', -20, 20, 0, 0.5, 'C'),
        number('years', 'For how long', 1, 500, 10, 1, 'years'),
      ],
    },
    check: (_w, p) => (p['rain'] === 100 && p['warmer'] === 0 ? 'choose a different amount of rain or temperature' : null),
    run(a) {
      const { w } = a, cell = a.num('cell'), radius = a.num('radius'), rain = a.num('rain'), warmer = a.num('warmer'), years = a.num('years')
      const cells = cellsInRadius(w.planet, cell, radius).map((x) => x.cell), where = placeOf(w, cell), place = `within ${radius} km of ${where.replace(/^(at|near) /, '')}`
      imposeWeather(w, { cells: Uint32Array.from(cells), rain: rain / 100, warmer, untilTick: w.tick + years * TICKS_PER_YEAR, eventId: a.causes[0]!, place })
      const towns = w.settlements.filter((s) => s.endedTick < 0 && cells.includes(s.cell))
      const change = [rain === 100 ? '' : `rain at ${rain} percent of normal`, warmer === 0 ? '' : `temperatures ${Math.abs(warmer)} C ${warmer > 0 ? 'higher' : 'lower'}`].filter(Boolean).join(' and ')
      return {
        title: `The weather ${where} was changed for ${plural(years, 'year')}`, importance: cells.length > w.planet.grid.count * 0.01 ? 4 : 3, cell, settlements: towns.map((s) => s.id), civs: towns.map((s) => s.civId),
        data: { rainPercent: rain, warmer, years, cells: cells.length }, result: `${sentence(place)} there will be ${change} for ${plural(years, 'year')}. ${plural(towns.length, 'settlement')} ${towns.length === 1 ? 'lies' : 'lie'} inside.`,
      }
    },
  },
  {
    spec: { kind: 'set_co2', label: 'Set carbon dioxide', group: 'climate', description: 'Sets the amount of carbon dioxide in the air; the planet then warms or cools over the following decades.', params: [number('ppm', 'Carbon dioxide', 100, 5000, 400, 10, 'ppm')] },
    run(a) {
      const c = a.w.climate, before = Math.round(c.co2)
      imposeCo2(a.w, a.num('ppm'))
      return { title: `Carbon dioxide went from ${before} to ${c.co2} ppm`, result: `Carbon dioxide in the air changed from ${before} to ${c.co2} ppm.`, importance: 4, data: { from: before, to: c.co2 } }
    },
  },
  ...HAZARD_KINDS.map(hazardPower),
  {
    spec: {
      kind: 'add_deposit', label: 'Add a mineral deposit', group: 'resources', description: 'Puts ore, stone or fuel into the ground at a place, on top of what is already there.',
      params: [pick('cell', 'Where'), select('resource', 'Resource', DEPOSIT_KINDS, 'copper'), number('amount', 'Amount', 100, 1_000_000, 10_000, 100, 'units'), toggle('discovered', 'Already known to people', false)],
    },
    check: (w, p) => (w.planet.water[p['cell'] as number] === WATER_NONE ? null : 'deposits can only be reached on land'),
    run(a) {
      const { w } = a, p = w.planet, cell = a.num('cell'), kind = a.text('resource') as DepositKind, amount = a.num('amount'), where = placeOf(w, cell)
      const old = depositAt(p, cell, kind)
      if (old) { old.remaining += amount; old.initial += amount }
      const d = old ?? p.deposits.create((id) => ({ id, cell, kind, initial: amount, remaining: amount, discovered: false }))
      if (a.flag('discovered')) announceDeposit(w, d)
      return { title: `${sentence(words(kind))} formed in the ground ${where}`, importance: 2, cell, data: { resource: kind, amount }, result: `Added ${group(amount)} units of ${words(kind)} ${where}${old ? `, which now holds ${group(old.remaining)}` : ''}.` }
    },
  },
  {
    spec: { kind: 'remove_deposit', label: 'Remove a mineral deposit', group: 'resources', description: 'Empties a deposit, so nothing more can be mined from it.', params: [pick('cell', 'Where'), select('resource', 'Resource', DEPOSIT_KINDS, 'copper')], destructive: true },
    check: (w, p) => (depositAt(w.planet, p['cell'] as number, p['resource'] as string) ? null : `there is no ${words(p['resource'] as string)} there`),
    run(a) {
      const { w } = a, cell = a.num('cell'), kind = a.text('resource'), where = placeOf(w, cell)
      let lost = 0
      for (const d of w.planet.deposits) if (d.cell === cell && d.kind === kind) { lost += d.remaining; d.remaining = 0 }
      return { title: `The ${words(kind)} ${where} vanished`, importance: 2, cell, data: { resource: kind, amount: Math.round(lost) }, result: `Removed the last ${group(lost)} units of ${words(kind)} ${where}.` }
    },
  },
  {
    spec: { kind: 'add_stock', label: 'Give goods', group: 'resources', description: 'Adds goods to the stores of a settlement.', params: [pick('settlement', 'Settlement'), select('good', 'Goods', GOODS), number('amount', 'Amount', 1, 100_000, 200, 1, 'person-seasons')] },
    run(a) {
      const s = settlementOf(a.w, a.params), good = a.text('good') as Good, at = GOODS.indexOf(good), before = s.stock[at]!
      addStock(a.ctx, s, good, a.num('amount'))
      if (s.stock[at]! <= before) throw new Refusal(`the stores of ${s.name} did not take the goods`)
      return { title: `${s.name} was given ${words(good)}`, importance: 1, cell: s.cell, settlements: [s.id], civs: [s.civId], result: `${s.name} received ${group(s.stock[at]! - before)} units of ${words(good)} and now holds ${group(s.stock[at]!)}.`, data: { good, amount: a.num('amount') } }
    },
  },
  {
    spec: { kind: 'remove_stock', label: 'Take goods away', group: 'resources', description: 'Removes goods from the stores of a settlement.', params: [pick('settlement', 'Settlement'), select('good', 'Goods', GOODS), number('amount', 'Amount', 1, 100_000, 200, 1, 'person-seasons')], destructive: true },
    check: (w, p) => (settlementOf(w, p).stock[(GOODS as readonly string[]).indexOf(p['good'] as string)]! > 0 ? null : `it has no ${words(p['good'] as string)}`),
    run(a) {
      const s = settlementOf(a.w, a.params), good = a.text('good') as Good
      const taken = takeStock(a.ctx, s, good, a.num('amount'))
      if (taken <= 0) throw new Refusal(`nothing could be taken from ${s.name}`)
      return { title: `${s.name} lost ${words(good)}`, importance: 1, cell: s.cell, settlements: [s.id], civs: [s.civId], result: `Took ${group(taken)} units of ${words(good)} from ${s.name}, which has ${group(s.stock[GOODS.indexOf(good)]!)} left.`, data: { good, amount: Math.round(taken) } }
    },
  },
  {
    spec: {
      kind: 'set_land', label: 'Change the state of the land', group: 'resources', description: 'Sets how rich the soil, how dense the plants and forest, or how bad the pollution is around a place.',
      params: [pick('cell', 'Centre'), number('radius', 'Radius', 10, 1000, 100, 10, 'km'), select('what', 'What', LAYER_NAMES), number('level', 'Level', 0, 100, 80, 5, '%')],
    },
    check: (w, p) => (landInRadius(w.planet, p['cell'] as number, p['radius'] as number).length > 0 ? null : 'there is no land there'),
    run(a) {
      const { w } = a, cell = a.num('cell'), what = a.text('what') as keyof typeof LAYERS, where = placeOf(w, cell)
      const cells = landInRadius(w.planet, cell, a.num('radius')), layer = w.planet[LAYERS[what]]
      const before = Math.round(mean(layer, cells) * 100)
      for (const c of cells) layer[c] = a.num('level') / 100
      return {
        title: `The land ${where} was changed`, importance: 2, cell, data: { what, from: before, to: a.num('level'), cells: cells.length },
        result: `The level of ${what} on ${plural(cells.length, 'cell')} within ${a.num('radius')} km went from ${before} to ${a.num('level')} percent on average.`,
      }
    },
  },
  {
    spec: {
      kind: 'create_species', label: 'Create a species', group: 'life', description: 'Releases a new kind of animal into the region around a place, either from nothing or as a relative of a living species.',
      params: [pick('cell', 'Where'), select('guild', 'Way of life', GUILDS), number('count', 'Animals', 10, 1_000_000, 2000, 10), text('name', 'Name', 40, true), pick('species', 'Related to', 'parent', true)],
    },
    check(w, p) {
      const region = w.planet.regions[w.planet.region[p['cell'] as number]!]
      if (!region) return 'that place belongs to no region'
      const sea = AT_SEA.has(p['guild'] as string)
      return region.marine === sea ? null : sea ? 'this way of life needs water; choose a place at sea' : 'this way of life needs land; choose a place on land'
    },
    run(a) {
      const { w } = a, cell = a.num('cell'), where = placeOf(w, cell), parent = a.num('parent')
      const s = createSpecies(w, a.rng('species'), { guild: a.text('guild') as Guild, regionIndex: w.planet.region[cell]!, count: a.num('count'), ...(parent > 0 ? { parentId: parent } : {}), ...(a.text('name') ? { name: a.text('name') } : {}) })
      a.ctx.emit({
        type: 'species_emerged', importance: 2, title: `The first ${s.name} appeared`, cell, cause: CAUSE, causes: a.causes, data: { speciesId: s.id, count: Math.round(total(s.pop)) },
        description: `${group(total(s.pop))} animals of a new species, the ${s.name}, began to live ${where}. It is ${GUILD_NOUN[s.guild]} that weighs ${s.bodyMassKg < 1 ? 'less than a kilogram' : `about ${group(s.bodyMassKg)} kg`}.`,
      })
      return { title: `The ${s.name} came into being ${where}`, importance: 2, cell, data: { speciesId: s.id }, result: `Created the species ${s.name}, ${GUILD_NOUN[s.guild]}, with ${group(total(s.pop))} animals ${where}.` }
    },
  },
  {
    spec: { kind: 'change_species', label: 'Multiply or thin a species', group: 'life', description: 'Multiplies the number of animals of one species everywhere it lives.', params: [pick('species', 'Species'), number('percent', 'New size compared with now', 1, 1000, 200, 1, '%')] },
    check: (_w, p) => (p['percent'] === 100 ? 'choose a size other than 100 percent' : null),
    run(a) {
      const s = speciesOf(a.w, a.params), before = total(s.pop)
      for (let r = 0; r < s.pop.length; r++) s.pop[r] = s.pop[r]! * (a.num('percent') / 100)
      return { title: `The number of ${s.name} was changed`, importance: 2, data: { speciesId: s.id, before: Math.round(before), after: Math.round(total(s.pop)) }, result: `${s.name} went from ${group(before)} to ${group(total(s.pop))} animals.` }
    },
  },
  {
    spec: { kind: 'remove_species', label: 'Remove a species', group: 'life', description: 'Makes one species extinct everywhere; whatever ate it or was eaten by it has to cope.', params: [pick('species', 'Species')], destructive: true },
    run(a) {
      const s = speciesOf(a.w, a.params), lost = total(s.pop)
      s.pop.fill(0)
      s.extinctTick = a.w.tick
      const hunters = a.w.species.filter((x) => x.extinctTick < 0 && x.prey.includes(s.id)).map((x) => x.name)
      a.ctx.emit({
        type: 'species_extinct', importance: 3, title: `The ${s.name} died out`, cause: CAUSE, causes: a.causes, data: { speciesId: s.id, lost: Math.round(lost) },
        description: `All ${group(lost)} remaining ${s.name} died at once.${hunters.length > 0 ? ` ${hunters.slice(0, 4).join(', ')} lost a source of food.` : ''}`,
      })
      return { title: `The ${s.name} was removed from the world`, importance: 3, data: { speciesId: s.id }, result: `Removed the last ${group(lost)} ${s.name}.` }
    },
  },
  {
    spec: {
      kind: 'create_disease', label: 'Create a disease', group: 'disease', description: 'Makes a new disease with the traits you choose and infects its first victims in a settlement.',
      params: [
        pick('settlement', 'Where it begins'), text('name', 'Name', 40, true), select('transmission', 'Spreads by', TRANSMISSIONS), number('contagion', 'New cases per case and season', 0.2, 12, 2, 0.1),
        number('lethality', 'Deaths among untreated cases', 0, 95, 10, 1, '%'), number('duration', 'Contagious for', 1, 12, 1, 1, 'seasons'), number('immunity', 'Immunity after recovery (400 = lifelong)', 0, 400, 80, 1, 'seasons'), CASES,
      ],
      destructive: true,
    },
    check: (w, p) => inhabited(w, p['settlement'] as number),
    run(a) {
      const s = settlementOf(a.w, a.params), transmission = a.text('transmission') as Disease['transmission'], immunity = a.num('immunity')
      const d = createDisease(a.ctx, a.rng('disease'), { transmission, contagion: a.num('contagion'), lethality: a.num('lethality') / 100, duration: a.num('duration'), immunity: immunity >= 400 ? 9999 : immunity, ...(a.text('name') ? { name: a.text('name') } : {}) })
      const { infected } = outbreak(a, d)
      return {
        title: `A new disease, ${called(d)}, appeared in ${s.name}`, importance: 3, cell: s.cell, settlements: [s.id], civs: [s.civId], data: { diseaseId: d.id, infected },
        result: `${Called(d)} spreads ${spread[transmission]} and kills ${a.num('lethality')} percent of untreated cases. ${plural(infected, 'person', 'people')} in ${s.name} caught it first.`,
      }
    },
  },
  {
    spec: { kind: 'introduce_disease', label: 'Spread a known disease', group: 'disease', description: 'Infects people in a settlement with a disease that already exists.', params: [pick('disease', 'Disease'), pick('settlement', 'Settlement'), CASES], destructive: true },
    check: (w, p) => inhabited(w, p['settlement'] as number),
    run(a) {
      const s = settlementOf(a.w, a.params), d = diseaseOf(a.w, a.params)
      const { infected } = outbreak(a, d)
      return { title: `${Called(d)} was brought to ${s.name}`, importance: 2, cell: s.cell, settlements: [s.id], civs: [s.civId], data: { diseaseId: d.id, infected }, result: `Infected ${plural(infected, 'person', 'people')} in ${s.name} with ${called(d)}.` }
    },
  },
  {
    spec: { kind: 'eradicate_disease', label: 'Eradicate a disease', group: 'disease', description: 'Cures every case of one disease and removes it from the world.', params: [pick('disease', 'Disease')] },
    run(a) {
      const d = diseaseOf(a.w, a.params), p = a.w.people
      let sick = 0
      for (let r = 0; r < p.count; r++) if (!p.dead[r] && p.infection[r] === d.id) sick++
      eradicateDisease(a.ctx, d, CAUSE)
      if (d.extinctTick < 0) throw new Refusal(`${called(d)} could not be removed`)
      return { title: `${Called(d)} was removed from the world`, importance: 3, data: { diseaseId: d.id, cured: sick }, result: `${Called(d)} is gone. ${plural(sick, 'person', 'people')} who had it ${sick === 1 ? 'was' : 'were'} cured; it had killed ${group(d.totalDeaths)} in all.` }
    },
  },
]
