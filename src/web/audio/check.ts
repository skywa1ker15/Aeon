/** Browser half of the sound check (see check.mjs). Not part of the production build. */
import { ACTIONS, BUILDINGS, GOODS, TECH_INDEX } from '../../sim/constants.ts'
import type { Building, HazardKind, Tech } from '../../sim/constants.ts'
import { bitSet } from '../../sim/core/bitset.ts'
import type { Guild, Species, War, World } from '../../sim/types.ts'
import { bareWorld } from '../../../tests/helpers.ts'
import { Mix } from './mix.ts'
import { renderHere } from './render.ts'
import { composeScene, emptyScene, globeScene, readPlace } from './scene.ts'
import type { BedId, Scene, VoiceId } from './scene.ts'

const RATE = 48000

function addSpecies(w: World, name: string, guild: Guild, bodyPlan: Species['look']['bodyPlan'], bodyMassKg: number, count: number, extra: Partial<Species> = {}): void {
  w.species.create((id) => ({
    id, name, guild, parentId: 0, originTick: 0, extinctTick: -1, marine: false, bodyMassKg, prey: [], biomes: ['temperate_forest'], tempMin: -30, tempMax: 40, growth: 0.4, mobility: 0.5, aggression: 0.2, domesticable: false, domesticatedTick: -1,
    pop: Float32Array.from([count, 0]), look: { bodyPlan, size: 1, color: 0, accent: 0, horns: 0, tail: 0, mane: 0 }, ...extra,
  }))
}
/** The workbench world with wildlife, then whatever a case needs. */
function scenery(change: (w: World, cell: number) => void, hour: number): Scene {
  const w = bareWorld({ level: 4, size: 80, techs: ['fire', 'hafting', 'shelter', 'dog_taming'] })
  const s = w.settlements.get(1)!
  addSpecies(w, 'warbler', 'bird', 'bird', 0.02, 9e5)
  addSpecies(w, 'thrush', 'bird', 'bird', 0.09, 5e5)
  addSpecies(w, 'crow', 'bird', 'bird', 0.5, 9e4)
  addSpecies(w, 'wolf', 'predator', 'quadruped', 40, 900)
  addSpecies(w, 'cricket', 'insect', 'insect', 0.001, 5e7)
  for (let r = 0; r < w.people.count; r++) if (w.people.settlement[r] === s.id) w.people.action[r] = ACTIONS.indexOf(r % 5 ? 'forage' : 'craft')
  w.planet.temp[s.cell] = 2000
  change(w, s.cell)
  return composeScene(readPlace(w, s.cell), hour)
}
const learn = (w: World, ...techs: Tech[]): void => { for (const t of techs) bitSet(w.settlements.get(1)!.known, TECH_INDEX[t]) }
const build = (w: World, ...kinds: Building[]): void => { for (const k of kinds) w.settlements.get(1)!.buildings[BUILDINGS.indexOf(k)] = 4 }
const strike = (w: World, kind: HazardKind, cell: number): void => { w.hazards.create((id) => ({ id, kind, cell, cells: [cell], startTick: w.tick, endTick: w.tick + 2, severity: 0.9, eventId: 0, name: kind })) }
const shore = (w: World, cell: number): void => { const n = w.planet.grid.neighbors; for (let k = 0; k < 3; k++) w.planet.water[n[cell * 6 + k]!] = 1 }

const PLACES: Record<string, () => Scene> = {
  'village at dawn by a stream': () => scenery((w, c) => { w.planet.river[c] = 3 }, 6.4),
  'camp at night by the sea': () => scenery((w, c) => shore(w, c), 22.5),
  'temple town at noon': () => scenery((w) => { w.settlements.get(1)!.kind = 'town'; w.settlements.get(1)!.population = 1400; w.settlements.get(1)!.stock[GOODS.indexOf('livestock')] = 90; w.species.get(1)!.domesticatedTick = 10; learn(w, 'bronze', 'copper_working'); build(w, 'temple', 'forge', 'house') }, 12),
  'industrial city': () => scenery((w) => { w.settlements.get(1)!.kind = 'metropolis'; w.settlements.get(1)!.population = 9000; learn(w, 'automobile', 'iron_smelting'); build(w, 'factory', 'railway', 'power_plant', 'forge') }, 15),
  'monsoon thunderstorm': () => scenery((w, c) => { w.planet.rain[c] = 700; strike(w, 'storm', c) }, 14),
  'siege with cannon': () => scenery((w) => {
    const civ = (id: number): void => { w.civs.create((x) => ({ id: x, endedTick: -1, known: Uint32Array.from({ length: 4 }, () => (id ? 0xffffffff : 0)) }) as never) }
    civ(0); civ(1)
    const war = w.wars.create((id) => ({ id, name: '', goal: 'conquest', kind: 'interstate', attackers: [1], defenders: [2], startTick: w.tick, endTick: -1, score: 0, casualties: { attackers: 0, defenders: 0, civilians: 0 }, battles: [], outcome: '', causeEventId: 0, eventId: 0, guerrilla: 0 }) satisfies War)
    w.settlements.get(1)!.besiegedBy = war.id
  }, 13),
  'earthquake and eruption': () => scenery((w, c) => { strike(w, 'earthquake', c); strike(w, 'eruption', c) }, 11),
  'locusts and wildfire': () => scenery((w, c) => { strike(w, 'locusts', c); strike(w, 'wildfire', c) }, 13),
  globe: () => globeScene(bareWorld({ level: 4, size: 20 })),
}

/** One sound alone: every bed at full level, every voice at a busy rate. */
function solo(kind: 'bed' | 'voice', id: string): Scene {
  const s = emptyScene()
  s.level = id === 'space' || id === 'tone' ? 'globe' : 'surface'
  const full = PLACES['village at dawn by a stream']!()
  Object.assign(s, { birds: full.birds, animals: full.animals, livestock: full.animals[0]?.species ?? null, craft: 'metal' })
  if (kind === 'bed') s.beds[id as BedId] = 1
  else s.voices[id as VoiceId] = 22
  return s
}
export const cases = (): string[] => [...Object.keys(PLACES), ...Object.keys(emptyScene().beds).map((b) => `bed ${b}`), ...Object.keys(emptyScene().voices).map((v) => `voice ${v}`)]

export async function render(name: string, seconds: number): Promise<{ left: Float32Array; right: Float32Array; ms: number }> {
  const [kind, id] = name.split(' ') as ['bed' | 'voice', string]
  const scene = PLACES[name]?.() ?? solo(kind, id)
  const ctx = new OfflineAudioContext(2, seconds * RATE, RATE), mix = new Mix(ctx, renderHere, 11)
  mix.setVolume(1, 0)
  for (let t = 0; t < seconds; t += 0.5) mix.advance(scene, t, t + 0.5)
  const start = performance.now()
  const out = await ctx.startRendering()
  return { left: out.getChannelData(0), right: out.getChannelData(1), ms: performance.now() - start }
}
export async function measure(name: string, seconds: number): Promise<{ name: string; rms: number; peak: number; broken: number; clipped: number; load: number }> {
  const { left, right, ms } = await render(name, seconds)
  let sum = 0, peak = 0, broken = 0, clipped = 0
  for (const side of [left, right]) for (const v of side) { if (!Number.isFinite(v)) { broken++; continue } sum += v * v; const a = Math.abs(v); if (a > peak) peak = a; if (a >= 1) clipped++ }
  return { name, rms: 10 * Math.log10(sum / (2 * left.length) + 1e-12), peak, broken, clipped, load: ms / (seconds * 1000) }
}
