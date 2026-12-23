import * as THREE from 'three'
import type { World } from '../../../sim/types.ts'
import type { SettlementLayout, TerrainField } from '../types.ts'

/** Water standing on the land: middle x and z, height of the water, and how far out it reaches. Reach 0 = no flood. Written by the terrain, read by all that is painted on the ground. */
export const FLOOD = { value: new THREE.Vector4() }
/** Metres of water at the lowest inhabited ground when a flood is at its worst. */
const DEEPEST = 2.5

/** Severity of the flood or tsunami that lies on a cell now, 0 without one. */
export function floodSeverity(world: World, cell: number): number {
  let worst = 0
  for (const h of world.hazards) {
    if ((h.kind !== 'flood' && h.kind !== 'tsunami') || h.startTick > world.tick || h.endTick < world.tick) continue
    if (h.cell === cell || h.cells.includes(cell)) worst = Math.max(worst, h.severity)
  }
  return worst
}

/**
 * How high the water stands: it covers the lowest quarter of the inhabited ground in a mild flood and three quarters in the worst,
 * but on a slope it never stands deeper than DEEPEST at the foot of it. Null when nothing is flooded.
 */
export function floodLevel(world: World, cell: number, field: TerrainField, layout: SettlementLayout | null, out: THREE.Vector4): THREE.Vector4 | null {
  const severity = floodSeverity(world, cell)
  if (severity <= 0) return null
  const { x, z } = layout?.center ?? { x: 0, z: 0 }, radius = layout?.radius ?? 120, dry: number[] = []
  for (let i = 0; i < 90; i++) {
    const a = i * 2.39996, r = radius * Math.sqrt((i + 0.5) / 90), px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r
    if (field.waterAt(px, pz) === -Infinity) dry.push(field.heightAt(px, pz))
  }
  if (dry.length === 0) return null
  dry.sort((a, b) => a - b)
  const share = dry[Math.min(dry.length - 1, Math.floor((0.25 + 0.5 * severity) * dry.length))]!
  return out.set(x, z, Math.min(share + 0.15, dry[0]! + DEEPEST * severity), radius * 1.4 + 180)
}

/** Depth of the flood over a point of the ground, metres. It runs out toward the edge of its reach. */
export const FLOOD_GLSL = /* glsl */ `
uniform vec4 uFlood;
float floodDepth(vec3 at) { return uFlood.w > 0. ? uFlood.z - at.y - 30. * smoothstep(.7, 1.15, length(at.xz - uFlood.xy) / uFlood.w) : 0.; }
`
