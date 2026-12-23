/** What a community can see, eat, fear and remember around a cell: the raw material of every belief. */
import { BIOMES, CULTURE_AXES, TECH_INDEX, WATER_LAKE, WATER_NONE } from '../../constants.ts'
import type { Biome, CultureAxis, EventType, Tech } from '../../constants.ts'
import { bitHas } from '../../core/bitset.ts'
import { altitude, distanceKm } from '../../core/geo.ts'
import { cellsWithin } from '../../core/grid.ts'
import type { Rng } from '../../core/rng.ts'
import type { Settlement, Species, World } from '../../types.ts'

/** The part of a recorded event that a story needs. Landmarks and full events both fit. */
export interface Remembered { id: number; tick: number; type: EventType; title: string }

export interface Surroundings {
  cell: number
  settlement: Settlement | undefined
  /** Settlement name, or a neutral phrase where nobody lives yet. */
  place: string
  biome: Biome
  /** Cells of note within about 60 km, -1 when there is none. */
  river: number; lake: number; coast: number; peak: number; grove: number
  peakMetres: number
  riverName: string
  volcano: { cell: number; name: string } | undefined
  rainfall: number
  temperature: number
  quakes: number
  /** Land animals living here, most numerous first. */
  beasts: Species[]
  hunter: Species | undefined
  fish: Species | undefined
  /** Family names of the people who live here, most common first. */
  families: string[]
  /** Recorded events that touched this community, newest first. */
  remembered: Remembered[]
}

export const MYTHIC: ReadonlySet<EventType> = new Set<EventType>([
  'famine', 'drought', 'flood', 'wildfire', 'storm', 'hurricane', 'eruption', 'earthquake', 'temperature_extreme', 'tsunami', 'blight', 'epidemic', 'pandemic',
  'battle', 'siege', 'raid', 'war_declared', 'occupation', 'migration', 'settlement_founded', 'settlement_abandoned', 'settlement_destroyed',
  'discovery', 'invention', 'monument', 'exploration', 'contact', 'domestication', 'civ_founded', 'civ_collapsed', 'species_extinct',
])

export const axis = (axes: Float32Array | undefined, name: CultureAxis): number => axes?.[CULTURE_AXES.indexOf(name)] ?? 0.5
export const knows = (s: Settlement | undefined, tech: Tech): boolean => !!s && bitHas(s.known, TECH_INDEX[tech])

export function survey(w: World, cell: number): Surroundings {
  const p = w.planet
  const s = w.settlements.get(p.settlementAt[cell])
  const out: Surroundings = {
    cell, settlement: s, place: s?.name ?? 'the first camp', biome: BIOMES[p.biome[cell]] ?? 'grassland', river: -1, lake: -1, coast: -1, peak: cell, grove: -1,
    peakMetres: 0, riverName: '', volcano: undefined, rainfall: p.precip[cell], temperature: p.tempMean[cell] / 100, quakes: p.stress[cell] / 255,
    beasts: [], hunter: undefined, fish: undefined, families: [], remembered: [],
  }
  let flow = 1.5, trees = 0.45
  for (const c of cellsWithin(p.grid, cell, 3)) {
    if (p.river[c] > flow) { flow = p.river[c]; out.river = c }
    if (p.water[c] === WATER_LAKE) { if (out.lake < 0) out.lake = c }
    else if (p.water[c] !== WATER_NONE) { if (out.coast < 0) out.coast = c }
    else {
      if (altitude(p, c) > altitude(p, out.peak)) out.peak = c
      if (p.forest[c] > trees) { trees = p.forest[c]; out.grove = c }
    }
  }
  out.peakMetres = Math.round(altitude(p, out.peak))
  const near = (c: number, km: number): boolean => c >= 0 && distanceKm(p, cell, c) <= km
  if (out.river >= 0) out.riverName = p.features.find((f) => f.kind === 'river' && f.name !== '' && near(f.cell, 150))?.name ?? ''
  const v = p.volcanoes.find((x) => near(x.cell, 160))
  if (v) out.volcano = { cell: v.cell, name: v.name || 'the mountain' }

  const land = p.region[cell]
  const sea = out.coast >= 0 ? p.region[out.coast] : -1
  for (const sp of w.species) {
    if (sp.extinctTick >= 0) continue
    if (sp.marine) { if (sea >= 0 && sp.pop[sea] > 0 && (!out.fish || sp.pop[sea] > out.fish.pop[sea])) out.fish = sp }
    else if (sp.pop[land] > 0 && sp.guild !== 'insect' && sp.guild !== 'decomposer') out.beasts.push(sp)
  }
  out.beasts.sort((a, b) => b.pop[land] - a.pop[land] || a.id - b.id)
  out.hunter = out.beasts.find((x) => x.guild === 'predator' || x.guild === 'apex')
  out.beasts = out.beasts.filter((x) => x !== out.hunter).slice(0, 4)

  if (s) out.families = familiesOf(w, s.id)
  // Things that happened to this settlement, or close enough for its people to have seen.
  const own = (ids: readonly number[]): boolean => !!s && (ids.includes(s.id) || (s.parentId > 0 && ids.includes(s.parentId)))
  for (let i = w.history.recent.length - 1; i >= 0 && out.remembered.length < 8; i--) {
    const e = w.history.recent[i]
    if (e.importance >= 2 && MYTHIC.has(e.type) && (own(e.settlements) || near(e.cell, 90))) out.remembered.push(e)
  }
  for (let i = w.history.landmarks.length - 1; i >= 0 && out.remembered.length < 8; i--) {
    const e = w.history.landmarks[i]
    if (MYTHIC.has(e.type) && near(e.cell, 90) && !out.remembered.some((x) => x.id === e.id)) out.remembered.push(e)
  }
  return out
}

function familiesOf(w: World, settlementId: number): string[] {
  const p = w.people
  const n = new Map<string, number>()
  for (let r = 0; r < p.count; r++) if (!p.dead[r] && p.settlement[r] === settlementId && p.family[r]) n.set(p.family[r], (n.get(p.family[r]) ?? 0) + 1)
  return [...n].sort((a, b) => b[1] - a[1]).slice(0, 5).map((x) => x[0])
}

/** A power people see in their surroundings, with the concrete things stories and rites are built from. */
export interface Domain {
  key: string
  weight: number
  /** "the Oru river" */
  phrase: string
  /** What was there before the world: "brown water with no banks" */
  before: string
  /** What people were made from. */
  matter: string
  offering: string
  /** Verb phrase for a group. */
  rite: string
  /** What is asked for: "the water stays inside its banks" */
  plea: string
  /** Close to this power's place, for shrines. */
  cell: number
}

/** Species names start with a capital on record and not inside a sentence. */
export const lower = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1)

/** Every domain that has a real counterpart here, strongest first after a little chance. */
export function domainsOf(h: Surroundings, axes: Float32Array | undefined, rng: Rng): Domain[] {
  const out: Domain[] = []
  const add = (key: string, weight: number, phrase: string, before: string, matter: string, offering: string, rite: string, plea: string, cell = -1): void => {
    if (weight > 0) out.push({ key, weight: weight * rng.range(0.6, 1.4), phrase, before, matter, offering, rite, plea, cell })
  }
  const s = h.settlement
  const seen = (...types: EventType[]): number => Math.min(2, h.remembered.filter((e) => types.includes(e.type)).length)
  const { biome } = h
  const cold = h.temperature < 4, hot = h.temperature > 20
  const river = h.riverName ? `the ${h.riverName} river` : 'the river'
  if (h.river >= 0) add('river', 1.3 + seen('flood'), river, 'brown water with no banks', 'river clay', 'the first fish of the season', `wade into ${river} up to the waist and name everyone who died since the last gathering`, 'the water stays inside its banks', h.river)
  if (h.lake >= 0) add('lake', 1.2, 'the lake', 'still water under a dark sky', 'lake mud', 'a carved float', 'row or wade to the deepest place they can stand and drop one stone each', 'the lake gives back whoever goes out on it', h.lake)
  if (h.coast >= 0) add('sea', 1.3 + seen('tsunami', 'hurricane'), 'the sea', 'salt water without a shore', 'wet sand and shell', 'a raft loaded with food', 'push a loaded raft out on the ebb and watch until it is gone', 'the sea keeps its distance', h.coast)
  if (h.volcano) add('volcano', 1.6 + seen('eruption'), `the fire under ${h.volcano.name}`, 'smoke over melted rock', 'warm ash', 'green branches thrown toward the smoke', `walk toward ${h.volcano.name} without speaking and leave ash on their foreheads until it falls off`, 'the mountain stays asleep', h.volcano.cell)
  if (h.peakMetres > 700) add('heights', 1.1, 'the high ground', 'bare stone in the wind', 'crushed stone and spit', 'a cairn stone carried from below', 'carry one stone each to the top and add it to the cairn', 'the passes stay open', h.peak)
  if (h.grove >= 0) add('forest', 1, 'the forest', 'roots in the dark', 'bark and sap', 'a strip of bark tied to the oldest tree', 'tie bark strips to the oldest tree and leave the tools outside its shade', 'the trees do not fall on anyone', h.grove)
  if (biome === 'grassland' || biome === 'savanna' || biome === 'shrubland') add('grass', 1.1, 'the open grass', 'yellow grass to every horizon', 'plaited grass', 'a burned handful of seed', 'burn a small ring of grass and step over it one after another', 'the rains bring the grass back')
  if (biome === 'desert') add('desert', 1.4, 'the dry country', 'sand and heat', 'red sand', 'a mouthful of water poured out', 'go one day without water and pour the saved share on the ground', 'the wells do not fail')
  if (biome === 'wetland') add('marsh', 1.2, 'the marsh', 'reeds standing in black water', 'reed and black mud', 'a woven reed figure', 'sink a woven reed figure for each child born that year', 'the ground holds under them')
  if (cold || biome === 'tundra' || biome === 'ice') add('winter', 1.3 + seen('temperature_extreme'), 'winter', 'snow falling on snow', 'packed snow and marrow', 'the fattest cut of the winter store', 'let the fires burn down and light them again from a single coal', 'the cold ends before the food does')
  if (h.rainfall > 500 || seen('drought')) add('rain', 0.9 + seen('drought') * 1.2, 'rain', 'cloud lying on the ground', 'rainwater and dust', 'a bowl left out empty', 'set empty bowls in the open and keep silent until one has water in it', 'the rain comes when it is due')
  if (seen('storm', 'hurricane')) add('storm', 1.2 + seen('storm', 'hurricane'), 'storms', 'wind with nothing to blow against', 'driftwood and hail', 'a broken tool thrown to the wind', 'take down their roofs for one night and sleep in the open', 'the next storm passes to the side')
  if (seen('wildfire')) add('wildfire', 1 + seen('wildfire'), 'wildfire', 'flame with nothing left to burn', 'charcoal', 'a cut firebreak', 'cut a firebreak together and drag burning branches along it', 'fire keeps to the hearth')
  if (h.quakes > 0.6 || seen('earthquake')) add('quake', 0.8 + seen('earthquake') * 1.2, 'the moving ground', 'ground that could not lie still', 'split rock', 'grain poured into a crack in the earth', 'lie face down for the time it takes a torch to burn out', 'the ground keeps still')
  for (const [i, b] of h.beasts.slice(0, 3).entries()) {
    const name = lower(b.name)
    const tame = b.domesticatedTick >= 0 && knows(s, 'animal_husbandry')
    if (tame) add(`herd${b.id}`, 1.2, `the ${name} herds`, 'hoofprints and nobody to follow them', `${name} hide stuffed with straw`, `the milk or blood of one ${name}`, `drive the ${name} herd between two fires and count it aloud`, `the ${name} breed and stay healthy`)
    else add(`beast${b.id}`, 1.1 - i * 0.2, `the ${name}`, 'tracks leading out of nowhere', `${name} bone`, `the liver of the first ${name} killed that season`, `dance in ${name} skins until one of the dancers falls`, `the ${name} lets itself be found`)
  }
  if (h.hunter) add('hunter', 0.8, `the ${lower(h.hunter.name)}`, 'eyes in the dark', `blood licked up by the ${lower(h.hunter.name)}`, 'a share of every kill', `leave a share of the kill outside the light and turn their backs to it`, `the ${lower(h.hunter.name)} takes the sick animal and not the child`)
  if (h.fish) add('fish', 0.7, `the ${lower(h.fish.name)}`, 'movement under deep water', 'scales and salt', 'the first catch, returned alive', 'return the first catch to the water alive', 'the nets come up full')
  if (knows(s, 'agriculture')) add('harvest', 1.6 + seen('famine', 'blight'), 'the harvest', 'bare soil without a seed in it', 'dough', 'the first cut sheaf', 'thresh the first sheaf by hand and eat it raw, standing', 'the seed comes back tenfold')
  add('sun', hot ? 1.1 : 0.9, 'the sun', 'darkness without edges', 'heated clay', 'a disc of polished bone', 'climb to open ground before dawn and wait with their faces turned east', 'the days grow long again')
  add('moon', 0.7, 'the moon', 'a night that did not turn', 'white clay', 'a bowl of milk or water left out overnight', 'stay awake from moonrise to moonset and settle old quarrels before it goes down', 'every child is born at full term')
  add('stars', knows(s, 'astronomy') || knows(s, 'celestial_navigation') ? 1.2 : 0.4, 'the stars', 'one light, very far away', 'star iron and breath', 'a lamp put out at midnight', 'put out every lamp and recite the names of the fixed stars', 'travellers find their way back')
  add('hearth', knows(s, 'fire') ? 0.7 : 0.2, 'the hearth fire', 'cold ash', 'ash and spit', 'the first mouthful of each meal', 'carry a coal from the oldest hearth to every other one', 'no hearth goes cold')
  add('dead', 0.7 + axis(axes, 'kinship') * 0.6 + seen('famine', 'epidemic', 'pandemic'), 'the dead', 'silence, and no one to break it', 'the dust of earlier people', 'a place kept empty at the meal', 'sit beside the graves and tell the dead what has happened since', 'the dead stay where they were laid')
  add('birth', 0.6, 'birth', 'a held breath', 'blood and milk', 'a cord tied with nine knots', 'pass every child under one year from hand to hand around the fire', 'mothers live through the birth')
  add('healing', 0.4 + seen('epidemic', 'pandemic') * 1.1, 'sickness and healing', 'fever without a body', 'bitter herbs and fat', 'bitter herbs burned at the door', 'smoke every doorway with bitter herbs', 'the sickness goes elsewhere')
  add('war', axis(axes, 'martial') * 0.9 + seen('battle', 'raid', 'siege', 'occupation') * 0.7, 'war', 'two hosts with no quarrel yet', 'iron-red earth', 'a weapon broken in two', 'break one good weapon and bury the halves apart', 'their own come back from the fighting')
  if (knows(s, 'copper_working')) add('forge', 0.8 + axis(axes, 'craft_pride') * 0.5, 'the forge', 'ore that nobody had found', 'slag and breath', 'the first bar of a melt', 'let the forge fire be lit by its youngest worker', 'the metal does not crack')
  if (knows(s, 'writing')) add('record', 0.6 + axis(axes, 'learning') * 0.7, 'writing and memory', 'a story no one had told', 'ink and reed', 'a written wish, burned', 'read aloud the names of everyone recorded in the past year', 'nothing true is forgotten')
  if (knows(s, 'law_codes') || axis(axes, 'hierarchy') > 0.7) add('order', 0.7 + axis(axes, 'hierarchy') * 0.6, 'oaths and judgement', 'a quarrel without a judge', 'one straight and one bent stick', 'a sworn promise', 'repeat their oaths with one hand on the boundary stone', 'judges cannot be bought')
  if (knows(s, 'currency') || knows(s, 'wheel')) add('roads', 0.6, 'roads and bargains', 'a path that led nowhere', 'road dust', 'a tenth of a trader\'s gain', 'lay out a meal at the crossroads for whoever comes by first', 'the traders come home')
  return out.sort((a, b) => b.weight - a.weight)
}
