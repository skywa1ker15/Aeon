/** What people build, seen from space: electric light or fires at night, a grey built-up patch by day. */
import * as THREE from 'three'
import { SETTLEMENT_KINDS, TECH_INDEX } from '../../../sim/constants.ts'
import { bitHas } from '../../../sim/core/bitset.ts'
import { hashInts } from '../../../sim/core/rng.ts'
import type { World } from '../../../sim/types.ts'

const TOWN = SETTLEMENT_KINDS.indexOf('town'), CITY = SETTLEMENT_KINDS.indexOf('city')

/** Fills one square per place that can be seen: any town, and any smaller place that uses electricity. */
export function buildTowns(w: World, geometry: THREE.InstancedBufferGeometry): void {
  const spot: number[] = [], town: number[] = [], P = w.planet.grid.pos
  for (const s of w.settlements) {
    if (s.endedTick >= 0 || s.population <= 0) continue
    const kind = SETTLEMENT_KINDS.indexOf(s.kind), electric = bitHas(s.known, TECH_INDEX.electricity)
    if (kind < TOWN && !electric) continue
    const size = Math.sqrt(s.population), fire = kind >= CITY ? Math.min(0.5, 0.012 * size) : 0
    // Drawn larger than life, like all of the globe's human detail, but in proportion to the people who live there.
    spot.push(P[s.cell * 3]!, P[s.cell * 3 + 1]!, P[s.cell * 3 + 2]!, Math.min(0.03, 0.0035 + 0.00034 * size))
    town.push(electric ? 1 : 0, electric ? Math.min(2.2, 0.45 + 0.028 * size) : fire, (hashInts(w.meta.seedHash, s.id) % 1000) / 1000, kind >= TOWN ? Math.min(0.85, 0.3 + 0.009 * size) : 0)
  }
  geometry.setAttribute('aSpot', new THREE.InstancedBufferAttribute(Float32Array.from(spot), 4))
  geometry.setAttribute('aTown', new THREE.InstancedBufferAttribute(Float32Array.from(town), 4))
  geometry.instanceCount = spot.length / 4
}

export function townKey(w: World): number {
  let h = 0x811c9dc5
  for (const s of w.settlements) {
    if (s.endedTick >= 0) continue
    h = hashInts(h, s.id, s.cell, Math.round(Math.sqrt(s.population) * 2), SETTLEMENT_KINDS.indexOf(s.kind) * 2 + (bitHas(s.known, TECH_INDEX.electricity) ? 1 : 0))
  }
  return h
}
