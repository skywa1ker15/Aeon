/** A generated planet with hand-placed peoples, roads, wars and disasters, only for judging the globe overlays. Never used by the app. */
import { bitSet } from '../../sim/core/bitset.ts'
import { cellsWithin, findPath } from '../../sim/core/grid.ts'
import { Rng } from '../../sim/core/rng.ts'
import type { HazardKind, SettlementKind } from '../../sim/constants.ts'
import { advance } from '../../sim/engine.ts'
import { newSettlement } from '../../sim/systems/settlements.ts'
import type { Civ, HistoricalEvent, Settlement, World } from '../../sim/types.ts'
import { createWorld } from '../../sim/world.ts'

const NAMES = ['Tarvi', 'Oshen', 'Kelmar', 'Ibru', 'Sennat', 'Vol', 'Marrow', 'Aduin', 'Pelis', 'Hathe', 'Ruun', 'Cael']
const COLORS = [0xc9824a, 0x5f8fb0, 0x8fa35a, 0xa8617a, 0x7d72b3, 0xc4ad55, 0x4f9d8d, 0xb5584c, 0x86a9c9, 0x9b7b54, 0x6d9f6a, 0xb58ac0]
const TOWNS = ['Oru', 'Tevan', 'Sel', 'Imra', 'Koth', 'Nahal', 'Burin', 'Ashe', 'Veld', 'Corim', 'Dosa', 'Yent', 'Halu', 'Merrin', 'Pasq', 'Lodar']

export function realWorld(level: number, seed: string, years: number): World {
  const w = createWorld({ id: 'real', name: 'Real', seed, config: { gridLevel: level } })
  advance(w, years * 4)
  return w
}

export function demoWorld(level: number, seed: string): World {
  const w = createWorld({ id: 'demo', name: 'Demo', seed, config: { gridLevel: level } })
  const p = w.planet, g = p.grid, rng = new Rng(w.meta.seedHash ^ 77)
  for (const s of w.settlements) { s.endedTick = 0; p.settlementAt[s.cell] = 0 }
  w.tick = 6000
  const land = (c: number): boolean => p.water[c] === 0
  const dot = (a: number, b: number): number => g.pos[a * 3]! * g.pos[b * 3]! + g.pos[a * 3 + 1]! * g.pos[b * 3 + 1]! + g.pos[a * 3 + 2]! * g.pos[b * 3 + 2]!
  const good: number[] = []
  for (let c = 0; c < g.count; c++) if (land(c) && p.elevation[c]! - p.seaLevel < 1400 && p.tempMean[c]! > 200 && p.precip[c]! > 350) good.push(c)
  const place = (cell: number, name: string, pop: number, kind: SettlementKind, civ: Civ | null): Settlement => {
    const map = w.maps.create((id) => ({ id, cells: new Uint32Array(Math.ceil(g.count / 32)), count: 0 }))
    const s = newSettlement(w, { name, cell, mobile: kind === 'band', cultureId: 1, languageId: 1, religionId: 1, civId: civ?.id ?? 0, mapId: civ?.mapId ?? map.id })
    s.kind = kind; s.population = s.peakPopulation = pop
    return s
  }
  const seats: number[] = [good[Math.floor(good.length * 0.4)]!]
  while (seats.length < 11) {
    // Clustered enough to share borders.
    const c = rng.pick(good), near = Math.max(...seats.map((s) => dot(s, c)))
    if (near < 0.985 && (near > 0.955 || seats.length > 7)) seats.push(c)
  }
  const cost = new Float32Array(g.count).fill(Infinity), queue: number[] = []
  seats.forEach((cell, i) => {
    const map = w.maps.create((id) => ({ id, cells: new Uint32Array(Math.ceil(g.count / 32)), count: 0 }))
    const civ = w.civs.create((id) => ({
      id, name: NAMES[i]!, demonym: NAMES[i]!, kind: 'kingdom', color: COLORS[i]!, foundedTick: 0, endedTick: -1, endCause: '', parentId: 0, overlordId: 0, capitalId: 0, cultureId: 1, languageId: 1, religionId: 1, ideologyId: 0,
      government: { kind: 'monarchy', sinceTick: 0, legitimacy: 1, corruption: 0, stability: 1, taxRate: 0, term: 0, nextContestTick: 0, succession: 'heir' }, leaderId: 0, leaders: [], laws: [], institutions: [], factions: [], treasury: 0, currency: null,
      population: 0, area: 0, known: new Uint32Array(4), mapId: map.id, militaryStrength: 0, soldiers: 0, warWeariness: 0, output: 0, growth: 0, crisis: 0, series: { tick: [], population: [], area: [], output: [], tech: [], stability: [] },
    }))
    const pop = rng.int(300, 3200)
    civ.capitalId = place(cell, TOWNS[i]!, pop, pop > 2000 ? 'metropolis' : pop > 900 ? 'city' : 'town', civ).id
    p.owner[cell] = civ.id; cost[cell] = 0; queue.push(cell)
  })
  // Territory grows outward over cheap ground until its reach is spent.
  const reach = new Map(w.civs.all().map((c) => [c.id, rng.range(7, 17)]))
  for (;;) {
    let at = -1, low = Infinity
    queue.forEach((c, i) => { if (cost[c]! < low) { low = cost[c]!; at = i } })
    if (at < 0) break
    const c = queue.splice(at, 1)[0]!
    for (let k = 0; k < 6; k++) {
      const m = g.neighbors[c * 6 + k]!
      if (m < 0 || !land(m)) continue
      const d = cost[c]! + 1 + Math.abs(p.elevation[m]! - p.elevation[c]!) / 500 + (p.river[m]! > 3 ? 0.6 : 0)
      if (d < cost[m]! && d < reach.get(p.owner[c]!)!) { cost[m] = d; p.owner[m] = p.owner[c]!; queue.push(m) }
    }
  }
  for (const civ of w.civs) {
    const own = good.filter((c) => p.owner[c] === civ.id && !p.settlementAt[c])
    for (let i = 0; i < 9 && own.length > 0; i++) { const pop = Math.round(rng.range(3, 26) ** 2 * 1.2); place(rng.pick(own), rng.pick(TOWNS) + rng.pick(['a', 'el', 'is', 'um', 'en']), pop, pop > 700 ? 'city' : pop > 250 ? 'town' : pop > 60 ? 'village' : 'camp', civ) }
    const map = w.maps.must(civ.mapId)
    for (const c of cellsWithin(g, w.settlements.must(civ.capitalId).cell, 2 * level + (civ.id % 3) * 4)) { bitSet(map.cells, c); map.count++ }
  }
  for (let i = 0; i < 24; i++) { const c = rng.pick(good); if (!p.owner[c] && !p.settlementAt[c]) { const s = place(c, rng.pick(TOWNS) + 'i', rng.int(18, 60), 'band', null); if (i % 2) s.destCell = rng.pick(cellsWithin(g, c, 5).slice(40).filter(land)) ?? -1 } }

  const living = w.settlements.filter((s) => s.endedTick < 0), towns = living.filter((s) => s.civId > 0)
  const route = (a: Settlement, b: Settlement, sea: boolean): void => {
    const found = findPath(g, a.cell, b.cell, (_, to) => (to === b.cell ? 1 : sea ? (land(to) ? 9 : 1) : land(to) ? 1 + Math.max(0, p.elevation[to]! - p.seaLevel) / 900 : Infinity))
    if (found) w.tradeRoutes.create((id) => ({ id, from: a.id, to: b.id, path: found.path, volume: rng.range(5, 400), goods: [0], openedTick: 0, closedTick: -1, bySea: sea, blockedBy: rng.chance(0.06) ? 1 : 0 }))
  }
  for (const s of towns) {
    const near = towns.filter((o) => o.id > s.id).sort((a, b) => dot(s.cell, b.cell) - dot(s.cell, a.cell)).slice(0, 2)
    for (const o of near) if (rng.chance(0.7)) route(s, o, false)
  }
  const ports = towns.filter((s) => cellsWithin(g, s.cell, 2).some((c) => !land(c)))
  for (let i = 0; i < 14 && ports.length > 1; i++) { const a = rng.pick(ports), b = rng.pick(ports); if (a !== b) route(a, b, true) }

  // A war between the two civs with the longest common border, one strained pair, one occupied town.
  const shared = new Map<string, number>()
  for (let c = 0; c < g.count; c++) for (let k = 0; k < 6; k++) { const m = g.neighbors[c * 6 + k]!, a = p.owner[c]!, b = m < 0 ? 0 : p.owner[m]!; if (a && b && a < b) shared.set(`${a}|${b}`, (shared.get(`${a}|${b}`) ?? 0) + 1) }
  const pairs = [...shared].sort((x, y) => y[1] - x[1]).map(([k]) => k.split('|').map(Number) as [number, number])
  const relation = (a: number, b: number, tension: number, atWar: number): void => { w.relations.create((id) => ({ id, a, b, opinion: -50, tension, trust: 10, trade: 0, contactTick: 0, atWar, rivalry: true, lastReason: '' })) }
  const front = (a: number, b: number): number[] => { const out: number[] = []; for (let c = 0; c < g.count; c++) if (p.owner[c] === a) for (let k = 0; k < 6; k++) if (p.owner[g.neighbors[c * 6 + k]!] === b) { out.push(c); break } return out }
  if (pairs[0]) {
    const [a, b] = pairs[0], line = front(a, b)
    const war = w.wars.create((id) => ({
      id, name: 'War of the Fords', goal: 'territory', kind: 'interstate', attackers: [a], defenders: [b], startTick: w.tick - 12, endTick: -1, score: 10, casualties: { attackers: 40, defenders: 60, civilians: 5 },
      battles: [0.2, 0.55, 0.85].map((f, i) => ({ tick: w.tick - 9 + i * 4, cell: line[Math.floor(line.length * f)]!, name: '', winner: a, losses: [10, 20] as [number, number], eventId: 0 })), outcome: '', causeEventId: 0, eventId: 0, guerrilla: 0,
    }))
    relation(a, b, 95, war.id)
    const enemy = towns.filter((s) => s.civId === b).sort((x, y) => dot(y.cell, line[0]!) - dot(x.cell, line[0]!)), home = w.settlements.must(w.civs.must(a).capitalId)
    if (enemy[0]) {
      enemy[0].besiegedBy = war.id
      const from = line[Math.floor(line.length / 2)]!, path = findPath(g, home.cell, enemy[0].cell, (_, to) => (land(to) ? 1 : 20))?.path ?? []
      const at = path[Math.floor(path.length * 0.4)] ?? from
      w.armies.create((id) => ({ id, civId: a, warId: war.id, name: '', commanderId: 0, soldiers: Array.from({ length: 160 }, (_, i) => i), cell: at, targetCell: enemy[0]!.cell, path: path.slice(path.indexOf(at) + 1), homeId: home.id, supplies: 1, morale: 1, training: 1, state: 'marching' }))
    }
    if (enemy[1]) enemy[1].occupierId = a
  }
  if (pairs[2]) relation(pairs[2][0], pairs[2][1], 84, 0)

  const hazard = (kind: HazardKind, cell: number, rings: number, severity: number, name: string, ok: (c: number) => boolean = land): void => { w.hazards.create((id) => ({ id, kind, cell, cells: cellsWithin(g, cell, rings, ok).filter(() => rng.chance(0.93)), startTick: w.tick, endTick: w.tick + 4, severity, eventId: 0, name })) }
  const spot = (i: number): number => w.settlements.must(w.civs.all()[i]!.capitalId).cell
  hazard('drought', cellsWithin(g, spot(3), 9).at(-9)!, 5, 0.7, 'Great Drought')
  hazard('wildfire', cellsWithin(g, spot(1), 6).filter(land).at(-4)!, 2, 0.8, 'Oshen Fire')
  hazard('flood', cellsWithin(g, spot(5), 5).filter(land).at(-6)!, 2, 0.6, 'Spring Flood')
  hazard('hurricane', cellsWithin(g, ports[0]?.cell ?? spot(2), 9).filter((c) => !land(c)).at(-3) ?? spot(2), 5, 0.8, 'Hurricane', () => true)
  hazard('earthquake', cellsWithin(g, spot(6), 6).at(-9)!, 3, 0.6, 'Earthquake')

  const event = (type: HistoricalEvent['type'], a: Settlement, b: Settlement, age: number): void => {
    w.history.recent.push({ id: w.history.nextEventId++, tick: w.tick - age, type, importance: 2, title: '', description: '', cell: b.cell, people: [], settlements: [a.id, b.id], civs: [], cause: '', causes: [], consequences: [], data: { fromCellId: a.cell } })
  }
  for (let i = 14; i > 0; i--) { const a = rng.pick(towns), b = towns.filter((o) => o !== a).sort((x, y) => dot(a.cell, y.cell) - dot(a.cell, x.cell))[rng.int(3, 14)]!; event('migration', a, b, i * 3) }
  for (let i = 0; i < 16; i++) w.history.landmarks.push({ id: 9000 + i, tick: i * 300, type: 'era', importance: i % 4 ? 4 : 5, title: '', cell: rng.pick(good), civs: [] })

  const words = ['Halven', 'Oruma', 'Sithe', 'Ketta', 'Varn', 'Imbril', 'Doma', 'Lys', 'Tamrin', 'Osk', 'Nehal', 'Bruen', 'Calder', 'Wyr', 'Senn']
  const suffix: Partial<Record<string, string>> = { ocean: ' Ocean', sea: ' Sea', mountains: ' Range', desert: ' Waste', forest: ' Wood', lake: ' Water', island: ' Isle' }
  p.features.forEach((f, i) => { if (rng.chance(0.75)) f.name = words[i % words.length]! + (suffix[f.kind] ?? '') })
  return w
}
