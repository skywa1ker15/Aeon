/** A populated planet for judging the map before the engine can make one: real worldgen, hand-placed society. Workbench only. */
import { bareWorld } from '../../../tests/helpers.ts'
import { bitHas, bitSet } from '../../sim/core/bitset.ts'
import { cellsWithin, eachNeighbor, findPath } from '../../sim/core/grid.ts'
import { hashString, Rng } from '../../sim/core/rng.ts'
import { DEFAULT_RULES } from '../../sim/defaults.ts'
import type { Civ, Settlement, World } from '../../sim/types.ts'
import { assignBiomes, buildRegions, computeClimateNormals, refreshWater, routeRivers } from '../../sim/worldgen/hydrology.ts'
import { generateTerrain } from '../../sim/worldgen/terrain.ts'

const COLORS = [0xb5583f, 0x4f8f8a, 0xc9a24a, 0x7a6fae, 0x6f9a58, 0xb56f8c, 0x5b86b8, 0xa8815a]
const NAMES = ['Tarvi', 'Oruhen', 'Kessal', 'Mirande', 'Yolt', 'Baquar', 'Senneth', 'Dorvik']
const SOUNDS = ['ka', 'to', 'ru', 'mi', 'sel', 'an', 'dor', 've', 'lu', 'tha', 'ber', 'ni', 'osh', 'qua']

export function populatedWorld(seed: string, level: number): World {
  const root = new Rng(hashString(seed)), rng = root.fork('society')
  const w = bareWorld({ seed, level, size: 40 })
  const p = generateTerrain(level, root.fork('terrain'), DEFAULT_RULES)
  refreshWater(p)
  computeClimateNormals(p, DEFAULT_RULES, root.fork('climate'))
  routeRivers(p)
  assignBiomes(p)
  buildRegions(p, root.fork('regions'))
  w.planet = p
  w.tick = 6200
  const g = p.grid, n = g.count
  for (let c = 0; c < n; c++) { p.temp[c] = p.tempMean[c]! + p.tempSwing[c]! * (g.lat[c]! > 0 ? 0.6 : -0.6); p.rain[c] = p.precip[c]! * rng.range(0.2, 0.3) }
  const word = (): string => { const t = Array.from({ length: rng.int(2, 3) }, () => SOUNDS[rng.int(0, SOUNDS.length - 1)]!).join(''); return t[0]!.toUpperCase() + t.slice(1) }

  const good = Array.from({ length: n }, (_, c) => c).filter((c) => p.water[c] === 0 && p.tempMean[c]! > 400 && p.precip[c]! > 350 && p.elevation[c]! - p.seaLevel < 1300)
  const far = (c: number, others: number[], min: number): boolean => others.every((o) => g.pos[c * 3]! * g.pos[o * 3]! + g.pos[c * 3 + 1]! * g.pos[o * 3 + 1]! + g.pos[c * 3 + 2]! * g.pos[o * 3 + 2]! < Math.cos(min))
  const pick = (others: number[], min: number, from = good): number | undefined => { for (let i = 0; i < 400; i++) { const c = from[rng.int(0, from.length - 1)]!; if (far(c, others, min)) return c } return undefined }
  const table = <T extends object>(add: (id: number) => T, count: number, t: { create(f: (id: number) => never): unknown }): void => { for (let i = 0; i < count; i++) t.create((id) => add(id) as never) }
  const era = { foundedTick: 100, endedTick: -1 }
  const [cu, la, re] = [w.cultures, w.languages, w.religions].map((t) => t.all()[0]!)
  table((id) => ({ ...cu, id, name: word(), parentId: id > 4 ? id - 4 : 0, ...era }), 8, w.cultures)
  table((id) => ({ ...la, id, name: `${word()}i`, familyId: ((id - 1) % 4) + 1, parentId: 0, ...era }), 8, w.languages)
  table((id) => ({ ...re, id, name: `Way of ${word()}`, parentId: id > 5 ? 3 : 0, ...era }), 6, w.religions)

  const proto = w.settlements.all()[0]!
  for (const s of w.settlements.all()) s.endedTick = 40
  const settle = (cell: number, population: number, civId: number, k: number): Settlement => {
    const kind = population > 1500 ? 'city' : population > 400 ? 'town' : population > 90 ? 'village' : 'band'
    const s = w.settlements.create((id) => ({ ...proto, id, name: word(), cell, kind, mobile: kind === 'band', population, peakPopulation: population, civId, endedTick: -1, cultureId: 3 + (k % 7), languageId: 3 + (k % 7), religionId: 3 + ((k * 2) % 5), prosperity: rng.range(0.2, 0.9), known: Uint32Array.from([rng.int(1, 1e9), rng.int(0, 1e6), 0, 0]) }))
    p.settlementAt[cell] = s.id
    return s
  }
  const capitals: number[] = []
  for (let k = 0; k < COLORS.length; k++) {
    const cell = pick(capitals, 0.42)
    if (cell === undefined) continue
    capitals.push(cell)
    const map = w.maps.create((id) => ({ id, cells: new Uint32Array(Math.ceil(n / 32)), count: 0 }))
    const reach = cellsWithin(g, cell, Math.round(rng.range(14, 24) * 2 ** (level - 6)), (c) => p.water[c] === 0 && rng.next() > 0.12)
    const civ = w.civs.create((id) => ({ id, name: `${NAMES[k]} ${['Kingdom', 'League', 'Realm', 'Republic'][k % 4]}`, demonym: NAMES[k], kind: 'kingdom', color: COLORS[k], foundedTick: 2000, endedTick: -1, capitalId: 0, cultureId: 3, languageId: 3, religionId: 3, population: 0, mapId: map.id, area: 0, overlordId: 0 }) as unknown as Civ)
    for (const c of reach) if (!p.owner[c]) p.owner[c] = civ.id
    for (const c of cellsWithin(g, cell, Math.round(rng.range(30, 52) * 2 ** (level - 6)), (c) => p.elevation[c]! - p.seaLevel > -1400)) bitSet(map.cells, c)
    civ.capitalId = settle(cell, rng.int(700, 2600), civ.id, k).id
    const homes = reach.filter((c) => p.owner[c] === civ.id && (p.river[c]! > 3 || rng.next() < 0.1)), used = [cell]
    for (let i = 0; i < 8; i++) { const c = homes.length ? pick(used, 0.06, homes) : undefined; if (c === undefined) break; used.push(c); settle(c, Math.round(40 + 900 * rng.next() ** 3), civ.id, k + (i > 6 ? 1 : 0)) }
    for (const c of reach) if (rng.next() < 0.3) p.farmed[c] = rng.range(0.02, 0.6)
  }
  for (let i = 0; i < 14; i++) {
    const c = pick(w.settlements.all().filter((s) => s.endedTick < 0).map((s) => s.cell), 0.1)
    if (c === undefined || p.owner[c]) continue
    const map = w.maps.create((id) => ({ id, cells: new Uint32Array(Math.ceil(n / 32)), count: 0 }))
    for (const x of cellsWithin(g, c, 9)) bitSet(map.cells, x)
    settle(c, rng.int(28, 120), 0, i).mapId = map.id
  }
  const alive = w.settlements.all().filter((s) => s.endedTick < 0)
  for (const c of w.civs) c.population = alive.filter((s) => s.civId === c.id).reduce((a, s) => a + s.population, 0)
  // People follow the settlements so that head counts are real ones.
  const P = w.people
  for (const s of alive) for (let i = 0; i < Math.min(s.population, 60); i++) { const r = P.add(); P.settlement[r] = s.id; P.culture[r] = s.cultureId; P.language[r] = s.languageId; P.religion[r] = s.religionId }

  const walk = (_a: number, b: number): number => (p.water[b] === 0 ? 1 + Math.max(0, p.elevation[b]!) / 900 : 2.2)
  for (let i = 0; i < 26; i++) {
    const a = alive[rng.int(0, alive.length - 1)]!, b = alive.filter((s) => s !== a).sort((x, y) => dist(x.cell) - dist(y.cell))[rng.int(0, 5)]!
    function dist(c: number): number { return -(g.pos[c * 3]! * g.pos[a.cell * 3]! + g.pos[c * 3 + 1]! * g.pos[a.cell * 3 + 1]! + g.pos[c * 3 + 2]! * g.pos[a.cell * 3 + 2]!) }
    const path = findPath(g, a.cell, b.cell, walk, 20000)?.path
    if (path && path.length > 2) w.tradeRoutes.create((id) => ({ id, from: a.id, to: b.id, path, volume: rng.range(5, 100), goods: [0], openedTick: 3000, closedTick: -1, bySea: path.filter((c) => p.water[c] !== 0).length > path.length / 2, blockedBy: i === 3 ? 1 : 0 }))
  }
  const border = Array.from({ length: n }, (_, c) => c).find((c) => { let hit = false; if (p.owner[c]) eachNeighbor(g, c, (o) => { if (p.owner[o] && p.owner[o] !== p.owner[c]) hit = true }); return hit }) ?? capitals[0]!
  const war = w.wars.create((id) => ({ id, name: 'War of the Upper Fords', goal: 'territory', kind: 'interstate', attackers: [1], defenders: [2], startTick: 6100, endTick: -1, score: 12, casualties: { attackers: 41, defenders: 63, civilians: 8 }, battles: [{ tick: 6150, cell: border, name: 'Battle of Sel Ford', winner: 1, losses: [20, 33], eventId: 0 }], outcome: '', causeEventId: 0, eventId: 0, guerrilla: 0 }))
  const camp = cellsWithin(g, border, 4).filter((c) => p.water[c] === 0).at(-1)!
  w.armies.create((id) => ({ id, civId: 1, warId: war.id, name: 'First Tarvi host', commanderId: 0, soldiers: Array.from({ length: 214 }, (_, i) => i + 1), cell: camp, targetCell: border, path: [], homeId: 0, supplies: 1, morale: 0.8, training: 0.5, state: 'marching' }))
  const hz = (kind: 'drought' | 'flood', cell: number, rings: number, name: string): void => { w.hazards.create((id) => ({ id, kind, cell, cells: cellsWithin(g, cell, rings, (c) => p.water[c] === 0), startTick: 6190, endTick: 6204, severity: 0.62, eventId: 0, name })) }
  hz('drought', capitals[2]!, Math.round(9 * 2 ** (level - 6)), '')
  hz('flood', good.reduce((a, c) => (p.river[c]! > p.river[a]! ? c : a)), Math.round(5 * 2 ** (level - 6)), 'Great Flood of the Selan')
  for (const d of p.deposits) if (p.owner[d.cell] || rng.next() < 0.25) { d.discovered = true; d.remaining = d.initial * rng.range(0.2, 1) }
  // Each people knows some of what has been found on its own map.
  for (const m of w.maps) m.ores = p.deposits.filter((d) => d.discovered && bitHas(m.cells, d.cell) && rng.next() < 0.7).map((d) => d.id)
  for (const f of p.features) if (rng.next() < 0.7) f.name = `${word()}${{ ocean: ' Ocean', sea: ' Sea', lake: ' Lake', river: ' River', mountains: ' Mountains', desert: ' Desert', forest: ' Forest', peak: '', volcano: '', island: ' Island', continent: '' }[f.kind]}`
  for (let i = 0; i < 26; i++) {
    const marine = i % 3 === 0
    w.species.create((id) => ({ ...w.species.all()[0]!, id, name: `${['Red', 'Grey', 'Longhorn', 'Marsh', 'Ridge'][i % 5]} ${['elk', 'fox', 'ox', 'heron', 'boar', 'tuna'][i % 6]}`, marine, pop: Float32Array.from(p.regions, (r) => (r.marine === marine && rng.next() < 0.25 + 0.5 * r.habitat ? rng.int(50, 9000) : 0)) }))
  }
  return w
}
