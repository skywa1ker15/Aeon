/** The dice behind a world's beginning: who, how many, how related, how far apart, and in what conditions. */
import { WATER_NONE } from '../constants.ts'
import { ruggedness } from '../core/geo.ts'
import { smoothstep } from '../core/dmath.ts'
import type { Rng } from '../core/rng.ts'
import type { Bias, Layout } from './genesis-sites.ts'

type Span = readonly [number, number]

export type ConditionKey = 'mild' | 'ice_age_end' | 'warm_spell' | 'abundance' | 'lean' | 'volcanic_winter'
export interface Condition {
  key: ConditionKey
  /** Global temperature anomaly at the start, C, and the CO2 that goes with it. */
  anomaly: Span
  co2: Span
  /** Volcanic dimming, W/m2. */
  aerosol: Span
  /** Multipliers on wild animals and standing plants. */
  game: Span
  plants: Span
  /** Seasons of food each band carries. */
  stores: Span
}
export const CONDITIONS: Record<ConditionKey, Condition> = {
  mild: { key: 'mild', anomaly: [-0.6, 0.6], co2: [255, 285], aerosol: [0, 0], game: [0.85, 1.15], plants: [0.9, 1.1], stores: [0.8, 1.8] },
  ice_age_end: { key: 'ice_age_end', anomaly: [-4.5, -2], co2: [190, 225], aerosol: [0, 0], game: [0.65, 1], plants: [0.7, 0.9], stores: [0.7, 1.5] },
  warm_spell: { key: 'warm_spell', anomaly: [0.9, 2.1], co2: [285, 315], aerosol: [0, 0], game: [0.9, 1.2], plants: [0.85, 1.1], stores: [0.8, 1.6] },
  abundance: { key: 'abundance', anomaly: [-0.3, 0.8], co2: [260, 290], aerosol: [0, 0], game: [1.25, 1.8], plants: [1.08, 1.25], stores: [1.6, 3] },
  lean: { key: 'lean', anomaly: [-1, 1], co2: [250, 290], aerosol: [0, 0], game: [0.5, 0.78], plants: [0.6, 0.82], stores: [0.4, 0.9] },
  volcanic_winter: { key: 'volcanic_winter', anomaly: [-2.4, -0.9], co2: [250, 290], aerosol: [2, 5], game: [0.55, 0.85], plants: [0.55, 0.78], stores: [0.6, 1.3] },
}

export interface Archetype {
  key: string
  weight: number
  groups: Span
  people: Span
  layout: Layout
  bias: Bias
  /** Chance that a later group branched off an earlier one. */
  kin: number
  /** Chance that a group ends up truly isolated from the rest. */
  stray: number
  /** Groups start with bad blood between them. */
  feud?: boolean
  /** Landmasses no bigger than this share of all land. */
  island?: boolean
  conditions: Partial<Record<ConditionKey, number>>
}

const anywhere: Bias = () => 1
const byTheSea: Bias = (_p, s, c) => (s.coast[c] ? 1 : 0.02)
/** An island: a small landmass that can still feed its people. The survey supplies its size. */
export const ISLAND_SHARE = 0.12
const onIsland: Bias = (_p, s, c) => (s.masses[s.mass[c]!]!.cells <= ISLAND_SHARE * s.landCells ? (s.coast[c] ? 1 : 0.5) : 0)

export const ARCHETYPES: readonly Archetype[] = [
  { key: 'lone_people', weight: 1, groups: [1, 1], people: [120, 180], layout: 'apart', bias: anywhere, kin: 0, stray: 0, conditions: { mild: 4, abundance: 2, warm_spell: 1, ice_age_end: 1 } },
  { key: 'two_rivals', weight: 1, groups: [2, 2], people: [160, 420], layout: 'cluster', bias: anywhere, kin: 0.35, stray: 0, feud: true, conditions: { mild: 3, lean: 2, warm_spell: 1, abundance: 1 } },
  { key: 'scattered_bands', weight: 1.4, groups: [5, 8], people: [280, 600], layout: 'scattered', bias: anywhere, kin: 0.3, stray: 0.2, conditions: { mild: 4, warm_spell: 1, lean: 1, ice_age_end: 1, abundance: 1 } },
  { key: 'island_people', weight: 1, groups: [1, 3], people: [120, 300], layout: 'cluster', bias: onIsland, kin: 0.7, stray: 0.1, island: true, conditions: { mild: 4, warm_spell: 2, abundance: 1 } },
  // Refuges are the warm, watered pockets that stayed green.
  { key: 'ice_refuge', weight: 1.1, groups: [1, 4], people: [130, 340], layout: 'cluster', bias: (p, s, c) => smoothstep(4, 16, p.tempMean[c]! / 100) * (s.fresh[c] ? 1 : 0.3), kin: 0.6, stray: 0.15, conditions: { ice_age_end: 1 } },
  { key: 'river_valley', weight: 1, groups: [2, 5], people: [240, 600], layout: 'cluster', bias: (p, _s, c) => (p.river[c]! > 0.5 ? 1 + smoothstep(2, 60, p.river[c]!) : 0.02), kin: 0.5, stray: 0.1, conditions: { mild: 3, abundance: 3, warm_spell: 1 } },
  { key: 'coastal_migration', weight: 1, groups: [3, 6], people: [200, 520], layout: 'chain', bias: byTheSea, kin: 1, stray: 0.08, conditions: { mild: 3, warm_spell: 2, ice_age_end: 1, lean: 1 } },
  { key: 'ash_survivors', weight: 0.7, groups: [1, 3], people: [120, 260], layout: 'scattered', bias: anywhere, kin: 0.5, stray: 0.3, conditions: { volcanic_winter: 1 } },
  { key: 'highlanders', weight: 0.7, groups: [2, 4], people: [150, 380], layout: 'cluster', bias: (p, _s, c) => smoothstep(0.12, 0.45, ruggedness(p, c)) + smoothstep(500, 1500, p.elevation[c]! - p.seaLevel) + 0.01, kin: 0.4, stray: 0.2, conditions: { mild: 3, warm_spell: 2, lean: 1 } },
  { key: 'dryland_waters', weight: 0.7, groups: [2, 5], people: [140, 360], layout: 'chain', bias: (p, s, c) => (s.fresh[c] ? 1 - 0.95 * smoothstep(300, 700, p.precip[c]!) : 0.01), kin: 0.4, stray: 0.15, conditions: { lean: 2, mild: 2, warm_spell: 2 } },
  { key: 'worlds_apart', weight: 1.1, groups: [2, 5], people: [180, 520], layout: 'apart', bias: anywhere, kin: 0.1, stray: 0.5, conditions: { mild: 4, abundance: 1, lean: 1, ice_age_end: 1, warm_spell: 1 } },
  { key: 'great_gathering', weight: 0.8, groups: [3, 7], people: [380, 600], layout: 'cluster', bias: (_p, s, c) => smoothstep(0.4, 0.75, s.hab[c]!) + 0.01, kin: 0.4, stray: 0.05, conditions: { abundance: 3, mild: 2 } },
]

export const MIN_PEOPLE = 120, MAX_PEOPLE = 600
/** Smallest founder group: one viable band. */
export const MIN_GROUP = 28

export interface GroupRoll { people: number; stray: boolean; /** Index of the earlier group it branched from, or -1. */ kin: number }
export interface Roll {
  archetype: Archetype
  condition: Condition
  layout: Layout
  groups: GroupRoll[]
  people: number
  anomaly: number
  co2: number
  aerosol: number
  game: number
  plants: number
  stores: number
}

const LAYOUTS: readonly Layout[] = ['cluster', 'chain', 'scattered', 'apart']
const within = (rng: Rng, [lo, hi]: Span): number => rng.range(lo, hi)

/** Rolls a complete beginning. An archetype sets the tendencies; about a third of worlds borrow conditions or spacing from outside it. */
export function rollScenario(rng: Rng, maxPeople = MAX_PEOPLE): Roll {
  const archetype = ARCHETYPES[rng.weighted(ARCHETYPES.map((a) => a.weight))]!
  const keys = Object.keys(CONDITIONS) as ConditionKey[]
  const free = archetype.key !== 'ice_refuge' && archetype.key !== 'ash_survivors' && rng.chance(0.2)
  const condition = CONDITIONS[free ? rng.pick(keys) : keys[rng.weighted(keys.map((k) => archetype.conditions[k] ?? 0))]!]
  const layout = !archetype.feud && !archetype.island && rng.chance(0.15) ? rng.pick(LAYOUTS) : archetype.layout
  const people = Math.max(MIN_PEOPLE, Math.min(MAX_PEOPLE, maxPeople, Math.round(within(rng, archetype.people))))
  const n = Math.min(rng.int(archetype.groups[0], archetype.groups[1]), Math.floor(people / MIN_GROUP))

  const groups: GroupRoll[] = []
  for (let i = 0; i < n; i++) {
    const stray = i > 0 && rng.chance(archetype.stray)
    // Isolated groups are rarely recent offshoots.
    const kin = i > 0 && rng.chance(stray ? archetype.kin * 0.25 : archetype.kin) ? rng.int(0, i - 1) : -1
    groups.push({ people: MIN_GROUP, stray, kin })
  }
  const shares = groups.map((g) => rng.range(0.3, 1.7) * (g.stray ? 0.5 : 1))
  const sum = shares.reduce((a, b) => a + b, 0)
  let left = people - n * MIN_GROUP
  groups.forEach((g, i) => {
    const extra = i === n - 1 ? left : Math.min(left, Math.round(((people - n * MIN_GROUP) * shares[i]!) / sum))
    g.people += extra
    left -= extra
  })
  return {
    archetype, condition, layout, groups, people,
    anomaly: within(rng, condition.anomaly), co2: within(rng, condition.co2), aerosol: within(rng, condition.aerosol),
    game: within(rng, condition.game), plants: within(rng, condition.plants), stores: within(rng, condition.stores),
  }
}

/** True when some landmass is small enough to be an island and rich enough for these people. */
export const hasIslandFor = (masses: { cells: number; capacity: number }[], landCells: number, people: number): boolean =>
  masses.some((m) => m.cells <= ISLAND_SHARE * landCells && m.capacity >= 2 * people)
/** Used when a planet has no such island. */
export const MAINLAND_FALLBACK = ARCHETYPES.find((a) => a.key === 'coastal_migration')!
