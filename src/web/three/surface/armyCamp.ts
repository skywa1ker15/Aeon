import { TECH_INDEX } from '../../../sim/constants.ts'
import { bitHas } from '../../../sim/core/bitset.ts'
import { hashInts } from '../../../sim/core/rng.ts'
import type { Army, Settlement, War, World } from '../../../sim/types.ts'
import type { Fixture } from '../settlementLayout.ts'
import type { TerrainField } from '../types.ts'

/**
 * Soldiers away from home. Every army whose cell is in view has a place here: tents and fires in open country, or in front of the
 * walls when the settlement is hostile to it. Friendly armies and occupiers live in the houses and need no camp.
 */
export interface Camp { army: number; x: number; z: number; r: number; /** Bearing the camp watches: the town it besieges, the enemy, or the way it is going. */ yaw: number }
/** The line where two sides met here within the last season. The normal points from the attackers to the defenders of the war. */
export interface Front { war: number; x: number; z: number; nx: number; nz: number }
/** The settlement an army stands at, as far as its camp is concerned. */
export interface Town { x: number; z: number; r: number; gates: { x: number; z: number }[] }

const STATES: readonly Army['state'][] = ['mustering', 'marching', 'besieging', 'occupying', 'returning', 'guerrilla']
const TAU = Math.PI * 2, PER_TENT = 6, MAX_TENTS = 48
const unit = (seed: number, k: number): number => (hashInts(seed, k) >>> 8) / 16777216

export const armiesAt = (w: World, cell: number): Army[] => w.armies.filter((a) => a.cell === cell && a.soldiers.length > 0)
export const sideIn = (war: War, civId: number): 0 | 1 | -1 => (war.attackers.includes(civId) ? 0 : war.defenders.includes(civId) ? 1 : -1)
/** The war with a battle on this ground in this season or the last. */
export function battleAt(w: World, cell: number): War | null {
  for (const war of w.wars) if (war.battles.some((b) => b.cell === cell && w.tick - b.tick <= 1)) return war
  return null
}
/** Who defends a place: the people who hold it now. */
export const holderOf = (s: Settlement): number => s.occupierId || s.civId
function hostile(w: World, a: Army, s: Settlement | undefined): boolean {
  if (!s) return true
  if (a.state === 'besieging') return true
  const war = w.wars.get(a.warId), mine = war ? sideIn(war, a.civId) : -1, theirs = war ? sideIn(war, holderOf(s)) : -1
  return mine >= 0 && theirs >= 0 && mine !== theirs
}
/** Changes when armies come, go, change what they do, or fight here; small losses do not count. 0 without any. */
export function armySignature(w: World, cell: number): number {
  let h = 0
  for (const a of armiesAt(w, cell)) h = hashInts(h, a.id, STATES.indexOf(a.state), Math.round(Math.log2(a.soldiers.length) * 2))
  return h === 0 ? 0 : hashInts(h, battleAt(w, cell)?.id ?? 0) || 1
}
/** The home of the largest army in open country: its people brought their tents, so the camp looks like home. */
export function campHome(w: World, cell: number): Settlement | undefined {
  const a = armiesAt(w, cell).sort((x, y) => y.soldiers.length - x.soldiers.length)[0]
  return a && w.settlements.get(a.homeId)
}

/** Lays out the camps of all armies in a cell and the line where they fought. `town` is null in open country. */
export function pitchCamps(w: World, cell: number, f: TerrainField, town: Town | null): { camps: Camp[]; front: Front | null; fixtures: Fixture[] } {
  const s = w.settlements.get(w.planet.settlementAt[cell]!), living = s && s.endedTick < 0 ? s : undefined
  const armies = armiesAt(w, cell).filter((a) => !town || hostile(w, a, living)), battle = battleAt(w, cell)
  const camps: Camp[] = [], fixtures: Fixture[] = [], cx = town?.x ?? 0, cz = town?.z ?? 0, facing = unit(hashInts(w.meta.seedHash, cell), 3) * TAU
  /** Sides of one war in open country camp on both ends of the field. */
  const opposed = !town && armies.some((a) => armies.some((b) => a.warId === b.warId && sideOf(w, a) === 0 && sideOf(w, b) === 1))
  armies.forEach((a, i) => {
    const seed = hashInts(w.meta.seedHash, a.id, 611), home = w.settlements.get(a.homeId), knows = (t: 'shelter' | 'fire'): boolean => !home || bitHas(home.known, TECH_INDEX[t])
    const tents = knows('shelter') ? Math.min(MAX_TENTS, Math.ceil(a.soldiers.length / PER_TENT)) : 0
    // Two rows of tents share a lane with fires; the camp grows a little wider than deep.
    const files = Math.max(2, Math.ceil(Math.sqrt(Math.max(1, tents) * 0.9))), rows = Math.max(1, Math.ceil(tents / files)), r = Math.max(9, Math.hypot(files * 5.6, rows * 6.8) / 2 + 3)
    const gate = town?.gates[(i + a.id) % Math.max(1, town.gates.length)], across = !town && opposed ? (sideOf(w, a) === 1 ? 0 : Math.PI) : 0
    const bearing = gate ? Math.atan2(gate.x - cx, gate.z - cz) : facing + across + (town ? i * 1.3 : (opposed ? (i >> 1) * 0.5 : i * 2.2))
    const out = town ? Math.max(town.r * 1.12, gate ? Math.hypot(gate.x - cx, gate.z - cz) : 0) + 62 + r : opposed ? 46 + r : i === 0 ? 0 : 40 + r
    const spot = openGround(f, cx, cz, bearing, out, r)
    const yaw = town || opposed ? Math.atan2(cx - spot.x, cz - spot.z) : unit(seed, 4) * TAU
    camps.push({ army: a.id, ...spot, r, yaw })
    const c = Math.cos(yaw), n = Math.sin(yaw)
    const put = (type: 'tent' | 'campfire', u: number, v: number, rot: number, size: number, k: number): void => {
      const x = spot.x + u * c + v * n, z = spot.z - u * n + v * c
      if (f.walkable(x, z)) fixtures.push({ type, x, z, y: f.heightAt(x, z), rot, size, seed: hashInts(seed, k), army: a.id })
    }
    for (let k = 0; k < tents; k++) {
      const row = Math.floor(k / files), u = ((k % files) - (files - 1) / 2) * 5.6, v = (row - (rows - 1) / 2) * 6.8 + (row % 2 ? 0.9 : -0.9)
      put('tent', u + (unit(seed, k * 3) - 0.5) * 0.8, v + (unit(seed, k * 3 + 1) - 0.5) * 0.6, yaw + (row % 2 ? Math.PI : 0), 0.85 + unit(seed, k * 3 + 2) * 0.2, 1000 + k)
    }
    if (knows('fire')) for (let k = 0, fires = Math.max(1, Math.min(10, Math.ceil(a.soldiers.length / 24))); k < fires; k++) {
      const lane = (k % Math.ceil(rows / 2)) * 2 + 0.5
      put('campfire', ((k + 0.5) / fires - 0.5) * files * 5.6 * 0.8, tents ? (lane - (rows - 1) / 2) * 6.8 : (k % 2) * 7, 0, 1, 2000 + k)
    }
  })
  return { camps, front: battle && fieldOfBattle(battle, f, camps, cx, cz, town, facing, w, living), fixtures }
}
const sideOf = (w: World, a: Army): 0 | 1 | -1 => { const war = w.wars.get(a.warId); return war ? sideIn(war, a.civId) : -1 }

/** Before the gate nearest the attackers' camp, or halfway between the camps in open country. */
function fieldOfBattle(war: War, f: TerrainField, camps: Camp[], cx: number, cz: number, town: Town | null, facing: number, w: World, s: Settlement | undefined): Front {
  const camp = camps.find((c) => w.armies.get(c.army)?.warId === war.id)
  if (!town) return { war: war.id, x: cx, z: cz, nx: Math.sin(facing), nz: Math.cos(facing) }
  const gate = camp && town.gates.length > 0 ? town.gates.reduce((a, b) => (Math.hypot(b.x - camp.x, b.z - camp.z) < Math.hypot(a.x - camp.x, a.z - camp.z) ? b : a)) : null
  const bearing = gate ? Math.atan2(gate.x - cx, gate.z - cz) : camp ? Math.atan2(camp.x - cx, camp.z - cz) : facing, reach = (gate ? Math.hypot(gate.x - cx, gate.z - cz) : town.r) + 30
  // Those who hold the town have it at their back.
  const inward = s && sideIn(war, holderOf(s)) === 0 ? 1 : -1, x = Math.sin(bearing), z = Math.cos(bearing), spot = openGround(f, cx, cz, bearing, reach, 12)
  return { war: war.id, x: spot.x, z: spot.z, nx: x * inward, nz: z * inward }
}

/** The first level, dry place of this size near a bearing and distance. */
function openGround(f: TerrainField, cx: number, cz: number, bearing: number, out: number, r: number): { x: number; z: number } {
  let best = { x: cx + Math.sin(bearing) * out, z: cz + Math.cos(bearing) * out }, top = -1
  for (let k = 0; k < 26; k++) {
    const a = bearing + (k & 1 ? 1 : -1) * Math.ceil((k % 14) / 2) * 0.24, d = out + Math.floor(k / 14) * (r + 20) + (out === 0 ? k * 9 : 0), x = cx + Math.sin(a) * d, z = cz + Math.cos(a) * d
    let dry = f.walkable(x, z) ? 1 : 0
    for (let q = 0; q < 8; q++) if (f.walkable(x + Math.cos(q * 0.785) * r * 0.8, z + Math.sin(q * 0.785) * r * 0.8)) dry++
    if (dry > top) { top = dry; best = { x, z } }
    if (dry === 9) break
  }
  return best
}
