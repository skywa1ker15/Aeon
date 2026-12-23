import { BUILDINGS, GOODS, OCCUPATIONS } from '../../../sim/constants.ts'
import type { Species, World } from '../../../sim/types.ts'
import { hashInts, Rng } from '../../../sim/core/rng.ts'
import type { Place } from '../types.ts'
import { birdKind, isShark, legKind } from './faunaBodies.ts'

/** How animals of an entry live together; picks their behaviour. */
export type Way = 'herd' | 'hunter' | 'loner' | 'small' | 'basker' | 'flock' | 'soarer' | 'shoal' | 'pod' | 'swarm'
export interface Entry {
  species: Species
  way: Way
  /** Animals drawn. */
  count: number
  /** Most that this entry can ever draw, and the usual size of one group. */
  cap: number
  group: number
  /** Kept by the settlement rather than wild. */
  stock: boolean
}

/**
 * Visual sampling. A cell is about 20 km across and may hold thousands of animals, while the stage shows
 * a few hundred metres, so the number drawn is a sample: factor * (animals per cell) ^ power, capped.
 * It always grows with the true density. Species with no living animals in the region are never drawn, and
 * when the density is below one animal per cell the species is seen only in that share of cells.
 */
const SAMPLING: Record<Way, { factor: number; power: number; cap: number; group: number }> = {
  herd: { factor: 2.2, power: 0.42, cap: 54, group: 16 },
  hunter: { factor: 1.3, power: 0.36, cap: 8, group: 4 },
  loner: { factor: 0.55, power: 0.24, cap: 4, group: 1 },
  small: { factor: 1.2, power: 0.27, cap: 16, group: 4 },
  basker: { factor: 1, power: 0.25, cap: 8, group: 2 },
  flock: { factor: 2, power: 0.33, cap: 48, group: 18 },
  soarer: { factor: 0.9, power: 0.28, cap: 4, group: 1 },
  shoal: { factor: 2, power: 0.33, cap: 48, group: 20 },
  pod: { factor: 1, power: 0.32, cap: 6, group: 3 },
  swarm: { factor: 0.7, power: 0.12, cap: 5, group: 1 },
}
/** Of a village's livestock, 1.3 * sqrt(animals) are drawn, at most this many, in groups of twelve to a paddock. */
const STOCK_CAP = 34

function wayOf(s: Species): Way {
  const plan = s.look.bodyPlan
  if (plan === 'insect') return 'swarm'
  if (plan === 'whale') return 'pod'
  if (plan === 'fish') return isShark(s) ? 'loner' : 'shoal'
  if (plan === 'bird') { const k = birdKind(s); return k === 'raptor' ? 'soarer' : k === 'runner' ? 'herd' : 'flock' }
  if (plan === 'reptile') return 'basker'
  const k = legKind(s)
  if (k === 'rodent' || k === 'hare') return 'small'
  if (k === 'bear') return 'loner'
  if (k === 'cat') return s.look.mane > 0.2 ? 'hunter' : 'loner'
  return k === 'canid' && s.guild !== 'omnivore' ? 'hunter' : 'herd'
}
const groupSize = (s: Species, way: Way): number =>
  way === 'herd' ? (s.look.bodyPlan === 'bird' ? 6 : { cattle: 22, horse: 10, goat: 14, boar: 7, giant: 7, giraffe: 6, hippo: 6, canid: 12 }[legKind(s) as string] ?? 13) : way === 'pod' && s.bodyMassKg > 2000 ? 2 : way === 'pod' ? 5 : way === 'shoal' && s.bodyMassKg > 30 ? 5 : way === 'hunter' && s.bodyMassKg < 14 ? 2 : SAMPLING[way].group

/** Too small or too hidden to be seen from any camera height. */
const unseen = (s: Species): boolean => s.guild === 'plankton' || s.guild === 'decomposer'
export const inWater = (e: Entry): boolean => e.species.marine || e.species.look.bodyPlan === 'fish' || e.species.look.bodyPlan === 'whale'

/** Who lives here, from the real populations of this ecoregion, the waters next to it and the settlement's stock. */
export function rosterFor(place: Place, budget: number): Entry[] {
  const { world: w, cell } = place, p = w.planet, home = p.region[cell]!, out: Entry[] = []
  const seas = new Set<number>()
  if (p.water[cell]! > 0) seas.add(home)
  for (let k = 0; k < 6; k++) { const c = p.grid.neighbors[cell * 6 + k]!; if (c >= 0 && p.water[c]! > 0) seas.add(p.region[c]!) }

  for (const s of w.species) {
    if (s.extinctTick >= 0 || unseen(s)) continue
    let perCell = 0
    for (const r of s.marine ? seas : [home]) perCell = Math.max(perCell, (s.pop[r] ?? 0) / Math.max(1, p.regions[r]?.cells.length ?? 1))
    if (perCell <= 0) continue
    const way = wayOf(s), q = SAMPLING[way]
    if (perCell < 1 && new Rng(hashInts(w.meta.seedHash, cell, s.id)).next() > perCell) continue
    out.push({ species: s, way, stock: false, cap: q.cap, group: groupSize(s, way), count: Math.max(1, Math.min(q.cap, Math.round(q.factor * Math.max(1, perCell) ** q.power))) })
  }

  const st = w.settlements.get(place.settlementId), kept = st && st.endedTick < 0 ? st.stock[GOODS.indexOf('livestock')] ?? 0 : 0
  if (kept > 0) {
    // The herd is of the species people here tamed; those that live in the region come first.
    const tame = w.species.filter((s) => s.extinctTick < 0 && s.domesticatedTick >= 0 && !s.marine && !['predator', 'apex', 'scavenger'].includes(s.guild) && ['quadruped', 'bird', 'rodent'].includes(s.look.bodyPlan))
    const near = (s: Species): number => (s.pop[home] ?? 0) > 0 ? 1 : s.biomes.includes(p.regions[home]?.biome ?? 'ocean') ? 0.5 : 0
    const herd = tame.sort((a, b) => near(b) - near(a) || a.id - b.id).slice(0, 2), total = Math.min(STOCK_CAP, Math.ceil(1.3 * Math.sqrt(kept)))
    herd.forEach((s, i) => { const n = herd.length === 1 ? total : i === 0 ? Math.ceil(total * 0.62) : Math.floor(total * 0.38); if (n > 0) out.push({ species: s, way: 'herd', stock: true, cap: STOCK_CAP, group: 12, count: n }) })
  }

  const sum = out.reduce((a, e) => a + e.count, 0)
  if (sum > budget) for (const e of out) e.count = Math.max(1, Math.round((e.count * budget) / sum))
  // Prey first, so hunters can be placed near the animals they follow.
  return out.sort((a, b) => Number(a.way === 'hunter' || a.way === 'loner') - Number(b.way === 'hunter' || b.way === 'loner') || a.species.id - b.species.id)
}

/** Living residents who hunt; game near a hunting village keeps its distance. */
export function huntersOf(w: World, settlementId: number): number {
  const q = w.people, hunter = OCCUPATIONS.indexOf('hunter')
  let n = 0
  for (let r = 0; r < q.count; r++) if (q.settlement[r] === settlementId && q.occupation[r] === hunter && !q.dead[r]) n++
  return n
}
export const PASTURE = BUILDINGS.indexOf('pasture')
