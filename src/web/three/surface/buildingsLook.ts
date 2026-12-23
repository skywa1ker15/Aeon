import * as THREE from 'three'
import type { Settlement, World } from '../../../sim/types.ts'
import type { PlacedBuilding, TerrainField } from '../types.ts'
import { BIOMES, BUILDINGS, HAZARD_KINDS, TECH_INDEX, type HazardKind, type Tech } from '../../../sim/constants.ts'
import { bitHas } from '../../../sim/core/bitset.ts'
import { hashInts } from '../../../sim/core/rng.ts'
import { formKey } from './buildingsForms.ts'
import type { RoofStyle } from './buildingsKit.ts'
import { LAYER, type LayerName } from './buildingsTextures.ts'

/** Everything about a place that decides how its buildings look. Read from the world, never invented. */
export interface Setting {
  knows(t: Tech): boolean
  tier: number
  style: { roof: RoofStyle; wall: number; trim: number; cloth: number; accent: number }
  dry: boolean; cold: boolean; wooded: boolean; rocky: boolean
  soil: THREE.Color
  snow: number
  ended: boolean
  /** Years since the last person left. */
  yearsEmpty: number
  inhabited: number
  /** Share of buildings alight and share broken, from real hazards, sieges, raids and battles here this year. */
  burning: number; broken: number
  field: TerrainField
}

const FIRE_EVENTS = new Set(['raid', 'battle', 'siege', 'wildfire', 'settlement_destroyed', 'eruption', 'rebellion'])
const HAZARD_HARM: Partial<Record<HazardKind, readonly [number, number]>> = { wildfire: [0.35, 0.08], eruption: [0.22, 0.2], earthquake: [0.05, 0.45], tsunami: [0, 0.4], hurricane: [0, 0.25], flood: [0, 0.12], storm: [0, 0.06] }

export function readSetting(world: World, s: Settlement, field: TerrainField, cx: number, cz: number): Setting {
  const knows = (t: Tech): boolean => bitHas(s.known, TECH_INDEX[t])
  const tier = knows('computing') ? 6 : knows('electricity') && (knows('concrete') || knows('steel')) ? 5 : knows('steam_engine') || knows('factories') ? 4
    : knows('arch') || knows('glassmaking') || (knows('iron_smelting') && knows('masonry')) ? 3 : knows('masonry') || knows('brickmaking') || knows('bronze') ? 2
      : knows('agriculture') || knows('pottery') || knows('weaving') || s.buildings[2]! > 0 ? 1 : 0
  const here = field.sample(cx, cz), biome = BIOMES[here.biome] ?? 'grassland'
  const dry = biome === 'desert' || biome === 'savanna' || biome === 'shrubland' || here.moisture < 0.25
  const cold = biome === 'tundra' || biome === 'boreal_forest' || biome === 'ice' || here.temp < 4
  const rocky = biome === 'alpine' || biome === 'tundra' || (world.planet.elevation[s.cell] ?? 0) > 1100
  const look = world.cultures.get(s.cultureId)?.style, civ = world.civs.get(s.civId)
  const soil = new THREE.Color(biome === 'desert' ? 0xb79566 : dry ? 0x9c7a50 : cold ? 0x5f5142 : biome === 'tropical_forest' ? 0x8a5a38 : 0x77603f)
  let burning = 0, broken = 0
  for (const h of world.hazards) {
    const harm = HAZARD_HARM[HAZARD_KINDS.includes(h.kind) ? h.kind : 'drought']
    if (harm && (h.cell === s.cell || h.cells.includes(s.cell))) { burning = Math.max(burning, harm[0] * h.severity); broken = Math.max(broken, harm[1] * h.severity) }
  }
  if (s.besiegedBy) burning = Math.max(burning, 0.06)
  for (const w of world.wars) for (const b of w.battles) if (b.cell === s.cell && b.tick >= world.tick - 1) burning = Math.max(burning, 0.16)
  for (const e of world.history.recent) if (e.tick >= world.tick - 1 && FIRE_EVENTS.has(e.type) && (e.settlements[0] === s.id || e.cell === s.cell)) burning = Math.max(burning, 0.1)
  return {
    knows, tier, dry, cold, wooded: here.forest > 0.3, rocky, soil, snow: here.snow, field, burning, broken, ended: s.endedTick >= 0,
    yearsEmpty: s.endedTick >= 0 ? (world.tick - s.endedTick) / 4 : 0, inhabited: s.endedTick >= 0 || s.population === 0 ? 0 : 1,
    style: { roof: look?.roof ?? 'thatch', wall: look?.wall ?? 0xa08a68, trim: look?.trim ?? 0x6a4a30, cloth: look?.cloth ?? 0x8a6a48, accent: civ?.color ?? look?.clothAccent ?? 0xa85a3a },
  }
}

export interface Dress {
  form: string
  /** 16 numbers for the instance texture, see buildingsMaterial. */
  data: Float32Array
  /** Natural height of the form, to scale to the planned one. */
  height: number
  smoke: 'none' | 'hearth' | 'chimney' | 'stack' | 'tower'
  burning: boolean
}

const c1 = new THREE.Color(), c2 = new THREE.Color()
const NATURAL: Partial<Record<LayerName, number>> = { daub: 0xb39a76, mudbrick: 0xb08a62, planks: 0x86694c, logs: 0x7a5a3e, rubble: 0x948e82, ashlar: 0xb8ac92, brick: 0x84503f, concrete: 0xa5a29a, hide: 0x9f7f5b, metal: 0x8a9096, thatch: 0x9a8862, tile: 0x93604a, shingle: 0x6b6054 }
const part = (seed: number, k: number): number => (hashInts(seed, k) & 0xffff) / 65536

/** Materials from what people here can make, what the land offers and how rich the household is. */
export function dress(b: PlacedBuilding, set: Setting): Dress {
  const name = BUILDINGS[b.kind]!, u = part(b.seed, 1), v = part(b.seed, 2), rich = b.wealth
  const home = name === 'hut' || name === 'house'
  // Some homes are older than the newest technique; poor ones most of all.
  const tier = Math.max(0, set.tier - (home && set.tier > 1 && u > 0.45 + rich * 0.5 ? 1 : 0) - (name === 'hut' && set.tier > 1 ? 1 : 0))
  const roof = set.style.roof
  let wall: LayerName = 'daub', blend = 0.45
  const timber: LayerName = set.cold ? 'logs' : 'planks'
  if (tier === 0) { wall = 'hide'; blend = 0.15 }
  else if (tier === 1) { wall = set.dry && !set.wooded ? 'mudbrick' : set.rocky && !set.wooded ? 'rubble' : set.wooded && (set.cold || v < 0.35) ? timber : 'daub' }
  else if (tier === 2) wall = set.dry ? (rich > 0.6 ? 'daub' : 'mudbrick') : v < 0.4 || !set.wooded ? 'rubble' : v < 0.8 ? 'daub' : timber
  else if (tier === 3) wall = rich > 0.62 ? 'ashlar' : v < 0.45 ? 'daub' : v < 0.75 && set.knows('brickmaking') ? 'brick' : 'rubble'
  else if (tier === 4) wall = rich > 0.75 ? 'ashlar' : v < 0.72 ? 'brick' : 'daub'
  else wall = v < 0.6 ? 'daub' : v < 0.85 ? 'brick' : 'concrete'
  if (!home && name !== 'granary' && name !== 'farm' && tier >= 2) wall = tier >= 5 ? 'concrete' : tier === 2 && set.dry ? 'mudbrick' : v < 0.7 ? 'ashlar' : tier === 4 ? 'brick' : 'rubble'
  if (name === 'apartment') wall = tier >= 5 ? (v < 0.6 ? 'concrete' : 'daub') : tier === 4 || set.knows('brickmaking') ? 'brick' : 'daub'
  if (name === 'granary' && tier < 4) wall = roof === 'thatch' || roof === 'conical' ? 'thatch' : wall
  blend = wall === 'daub' || wall === 'concrete' ? 0.5 : wall === 'hide' || wall === 'thatch' ? 0.12 : 0.16
  let top: LayerName = 'thatch'
  if (tier === 0) top = 'hide'
  else if (roof === 'flat' || roof === 'dome') top = tier >= 5 ? 'concrete' : 'daub'
  else if (tier <= 1) top = 'thatch'
  else if (set.knows('kiln') || set.knows('brickmaking') || tier >= 3) top = set.cold || set.rocky ? 'shingle' : home && rich < 0.3 && tier <= 3 ? 'thatch' : 'tile'
  else top = set.wooded && v < 0.5 ? 'shingle' : 'thatch'
  if (roof === 'thatch' && tier <= 3 && home) top = 'thatch'
  if (name === 'factory') top = 'shingle'

  const data = new Float32Array(16)
  const put = (at: number, natural: number, culture: number, k: number, light: number, w: number): void => {
    c1.setHex(natural).lerp(c2.setHex(culture), k).multiplyScalar(light)
    data[at] = c1.r; data[at + 1] = c1.g; data[at + 2] = c1.b; data[at + 3] = w
  }
  const wear = Math.max(0.05, Math.min(1, 0.75 - rich * 0.6 + (v - 0.5) * 0.4))
  // The rich limewash; the poor leave the bare material.
  put(0, wall === 'daub' && tier >= 2 ? 0xd9cdb6 : NATURAL[wall]!, set.style.wall, blend, 0.84 + u * 0.3 + (wall === 'daub' ? rich * 0.12 : 0), LAYER[wall])
  put(4, top === 'daub' ? 0xb89a72 : NATURAL[top]!, set.style.trim, top === 'tile' || top === 'shingle' ? 0.14 : 0.05, 0.72 + part(b.seed, 3) * 0.5, LAYER[top])
  // Kilns never burn two loads alike: tiles run from ochre to brown.
  if (top === 'tile') { const h = part(b.seed, 8); data[5]! *= 0.88 + h * 0.4; data[6]! *= 0.85 + h * 0.5 }
  put(8, set.style.trim, tier >= 5 ? 0xe4e0d6 : set.style.trim, tier >= 5 ? 0.6 : 0, 0.85 + part(b.seed, 4) * 0.35, wear)
  // Straw silvers with age.
  if (top === 'thatch') { c1.setRGB(data[4]!, data[5]!, data[6]!).lerp(c2.setRGB(0.21, 0.19, 0.155), wear * 0.6); data[4] = c1.r; data[5] = c1.g; data[6] = c1.b }
  if (wall === 'brick') { const h = part(b.seed, 9); data[1]! *= 0.88 + h * 0.45; data[2]! *= 0.84 + h * 0.55 }
  data[12] = part(b.seed, 5)
  data[13] = set.inhabited

  const burning = set.burning > 0 && part(b.seed, 6) < set.burning && name !== 'well' && name !== 'hearth' && name !== 'monument'
  const broken = set.broken > 0 && part(b.seed, 7) < set.broken && home
  data[14] = burning ? 1 : 0
  let form = '', height = 0, smoke: Dress['smoke'] = 'none'
  if (set.ended || broken) {
    const kind = wall === 'hide' || wall === 'thatch' || (tier <= 1 && wall !== 'rubble' && wall !== 'mudbrick') ? 'light' : wall === 'planks' || wall === 'logs' ? 'timber' : 'stone'
    form = formKey('ruin', roof, tier, 1, b.seed % 4, kind)
    data[14] = Math.max(data[14]!, 0.12)
    return { form, data, height: 0, smoke: 'none', burning }
  }
  const variant = b.seed % (name === 'house' ? 3 : 2)
  switch (name) {
    case 'house': { const floors = Math.max(1, Math.round((b.h - 3) / 2.7)); form = formKey(name, roof, Math.min(5, tier), floors, variant); height = 3 + floors * 2.7; smoke = tier >= 2 ? 'chimney' : 'hearth'; break }
    case 'hut': form = formKey(name, roof, Math.min(1, tier), 1, variant); smoke = 'hearth'; break
    case 'apartment': { const n = Math.max(3, Math.round((b.h - 1.5) / 3)), q = n <= 6 ? n : [8, 10, 13, 17].reduce((a, k) => (Math.abs(k - n) < Math.abs(a - n) ? k : a), 8); form = formKey(name, roof, tier >= 5 && q < 8 ? 5 : tier, q, b.seed % 3); height = q * 3 + 1.5; smoke = tier === 4 ? 'chimney' : 'none'; break }
    case 'mill': {
      let wet = false
      for (let r = 4; r < 24 && !wet; r += 4) wet = set.field.waterAt(b.x + Math.cos(b.rot) * r, b.z - Math.sin(b.rot) * r) > -1e6
      form = formKey(name, roof, tier, 1, 0, wet || !set.knows('windmill') ? 'water' : 'wind')
      break
    }
    case 'power_plant': form = formKey(name, roof, tier, 1, 0, set.knows('nuclear_power') && b.seed % 2 === 0 ? 'nuclear' : set.knows('solar_power') && b.seed % 3 === 0 ? 'solar' : 'coal'); smoke = form.endsWith('nuclear') ? 'tower' : form.endsWith('coal') ? 'stack' : 'none'; break
    case 'factory': form = formKey(name, roof, tier, 1, variant); smoke = tier < 6 ? 'stack' : 'none'; break
    case 'forge': form = formKey(name, roof, Math.min(4, tier), 1, 0); smoke = 'chimney'; break
    case 'hearth': form = formKey(name, roof, 1, 1, b.seed % 3); smoke = 'hearth'; break
    case 'hall': case 'palace': case 'workshop': form = formKey(name, roof, Math.min(tier, 5), 1, 0); smoke = 'chimney'; break
    default: form = formKey(name, roof, tier, 1, variant)
  }
  return { form, data, height, smoke: set.inhabited ? smoke : 'none', burning }
}

/** Colours for the small things: they share the culture's cloth and weathered wood. */
export function dressPlain(set: Setting, seed: number, wall: LayerName, roof: LayerName = 'thatch', bob = 0): Float32Array {
  const d = new Float32Array(16)
  c1.setHex(NATURAL[wall]!).lerp(c2.setHex(set.style.wall), 0.14).multiplyScalar(0.85 + part(seed, 1) * 0.3)
  d[0] = c1.r; d[1] = c1.g; d[2] = c1.b; d[3] = LAYER[wall]
  c1.setHex(NATURAL[roof]!).multiplyScalar(0.85 + part(seed, 2) * 0.3)
  d[4] = c1.r; d[5] = c1.g; d[6] = c1.b; d[7] = LAYER[roof]
  c1.setHex(set.style.trim)
  d[8] = c1.r; d[9] = c1.g; d[10] = c1.b; d[11] = 0.5
  d[12] = part(seed, 3); d[13] = set.inhabited; d[14] = 0; d[15] = bob
  return d
}
