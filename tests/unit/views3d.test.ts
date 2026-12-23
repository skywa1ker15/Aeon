/** The parts of the 3D view that decide what is shown. Nothing here needs a graphics card. */
import * as THREE from 'three'
import { afterEach, describe, expect, it } from 'vitest'
import { FLAG } from '../../src/sim/constants.ts'
import { distanceKm } from '../../src/sim/core/geo.ts'
import { eachNeighbor } from '../../src/sim/core/grid.ts'
import type { Army, HistoricalEvent, Settlement, War, World } from '../../src/sim/types.ts'
import { hearWeather, heard } from '../../src/web/audio/bridge.ts'
import { composeScene, readPlace } from '../../src/web/audio/scene.ts'
import { CLIMATE_SCALES, scalePlace, valueAt } from '../../src/web/three/globe/climateScales.ts'
import { journeyEnds } from '../../src/web/three/globe/overlayPaths.ts'
import { createWeatherMap } from '../../src/web/three/globe/skyWeather.ts'
import { planSettlement } from '../../src/web/three/settlementLayout.ts'
import { armySignature } from '../../src/web/three/surface/armyCamp.ts'
import { fireDistance } from '../../src/web/three/surface/buildingsEffects.ts'
import { floodLevel, floodSeverity } from '../../src/web/three/surface/flood.ts'
import { Crowd } from '../../src/web/three/surface/peopleCrowd.ts'
import type { Agent } from '../../src/web/three/surface/peopleCrowd.ts'
import { createSurfaceSky } from '../../src/web/three/surfaceSky.ts'
import type { Place, TerrainField, ViewContext } from '../../src/web/three/types.ts'
import { bareWorld } from '../helpers.ts'

const flat = (cell: number, heightAt: (x: number, z: number) => number = () => 5): TerrainField => ({
  cell, extent: 3000, seaY: -30, heightAt, waterAt: () => -Infinity, normalAt: (_x, _z, out) => out.set(0, 1, 0), walkable: () => true,
  sample: () => ({ biome: 8, forest: 0.2, vegetation: 0.6, moisture: 0.5, snow: 0, farmed: 0, temp: 15, river: 0 }),
})
const context = (over: Partial<ViewContext> = {}): ViewContext => ({
  renderer: { domElement: { height: 600 } } as THREE.WebGLRenderer, quality: 'medium', sun: new THREE.Vector3(0.4, 0.8, 0.4).normalize(), sunColor: new THREE.Color(1, 1, 1), hour: 11, seasonPhase: 1, time: 0,
  weather: { rain: 0, snow: 0, fog: 0, wind: 0.2, cloud: 0.2, storm: 0, smoke: 0, ash: 0 }, reducedMotion: false, ...over,
})

describe('journeys on the globe', () => {
  const event = (over: Partial<HistoricalEvent>): HistoricalEvent => ({ id: 1, tick: 400, type: 'migration', importance: 1, title: '', description: '', cell: 0, people: [], settlements: [], civs: [], cause: '', causes: [], consequences: [], data: {}, ...over })
  const w = bareWorld({ size: 20 }), [a, b] = w.settlements.all() as [Settlement, Settlement], km = Math.round(distanceKm(w.planet, a.cell, b.cell))

  it('runs from the recorded origin to the place of the event', () => {
    expect(journeyEnds(w, event({ cell: b.cell, settlements: [a.id], data: { fromCellId: a.cell } }))).toEqual([a.cell, b.cell])
    expect(journeyEnds(w, event({ cell: b.cell, settlements: [a.id], data: { fromCellId: b.cell } }))).toBeNull()
  })
  it('never starts an old founding at the band that was founded, even after it moved on', () => {
    // b was founded at `birth` from a and has walked on since.
    let birth = -1
    eachNeighbor(w.planet.grid, b.cell, (n) => { birth = n })
    const far = Math.round(distanceKm(w.planet, a.cell, birth))
    expect(journeyEnds(w, event({ type: 'settlement_founded', cell: birth, settlements: [b.id, a.id], data: { distanceKm: far } }))).toEqual([a.cell, birth])
  })
  it('draws nothing when the parent has moved and its old camp was not recorded', () => {
    expect(journeyEnds(w, event({ type: 'settlement_founded', cell: b.cell, settlements: [b.id, a.id], data: { distanceKm: km + 90 } }))).toBeNull()
    expect(journeyEnds(w, event({ cell: b.cell, settlements: [a.id], data: { people: 9 } }))).toBeNull()
  })
})

describe('armies on the ground', () => {
  /** Settlement 1 and 2 belong to two civs at war; soldiers of both stand in `cell`. */
  function atWar(cell: number, states: [Army['state'], Army['state']], fought: boolean): { w: World; war: War } {
    const w = bareWorld({ size: 60, techs: ['fire', 'stone_tools', 'hafting', 'shelter'] }), p = w.people
    for (const s of w.settlements) { s.civId = s.id; w.civs.create((id) => ({ id, endedTick: -1, capitalId: s.id, cultureId: s.cultureId, known: s.known, color: 0x884422 }) as never) }
    const war = w.wars.create((id) => ({ id, name: 'Test war', goal: 'conquest', kind: 'interstate', attackers: [1], defenders: [2], startTick: w.tick - 4, endTick: -1, score: 0, casualties: { attackers: 0, defenders: 0, civilians: 0 }, battles: [], outcome: '', causeEventId: 0, eventId: 0, guerrilla: 0 }) as War)
    if (fought) war.battles.push({ tick: w.tick, cell, name: 'Battle', winner: 1, losses: [1, 1], eventId: 77 })
    for (const home of [1, 2]) {
      const rows = Array.from({ length: p.count }, (_, r) => r).filter((r) => p.settlement[r] === home && p.ageYears(r, w.tick) > 15).slice(0, 14)
      const army = w.armies.create((id) => ({ id, civId: home, warId: war.id, name: `Army ${id}`, commanderId: p.id[rows[0]!]!, soldiers: rows.map((r) => p.id[r]!), cell, targetCell: -1, path: [], homeId: home, supplies: 1, morale: 1, training: 0.5, state: states[home - 1]! }) as Army)
      for (const r of rows) { p.army[r] = army.id; p.flags[r]! |= FLAG.soldier }
    }
    return { w, war }
  }
  const openCell = (): number => {
    const w = bareWorld({ size: 20 })
    let cell = -1
    eachNeighbor(w.planet.grid, w.settlements.get(1)!.cell, (n) => { if (!w.planet.water[n] && !w.planet.settlementAt[n]) cell = n })
    return cell
  }
  function show(w: World, cell: number, settlementId: number, ctx = context()): { crowd: Crowd; place: Place } {
    const field = flat(cell), place: Place = { world: w, cell, settlementId, field, layout: planSettlement(w, settlementId, field) }, crowd = new Crowd()
    crowd.setPlace(place)
    crowd.update(0.016, ctx, { x: 0, z: 0 })
    return { crowd, place }
  }
  const ofHome = (w: World, crowd: Crowd, id: number): Agent[] => crowd.agents.filter((a) => w.people.settlement[a.row] === id)

  it('camps both sides in open country and lines them up where they fought', () => {
    const cell = openCell(), { w } = atWar(cell, ['marching', 'marching'], true), { crowd, place } = show(w, cell, 0)
    const camps = planSettlement(w, 0, place.field)
    expect(camps.camps).toHaveLength(2)
    expect(camps.fixtures.filter((f) => f.type === 'tent').length).toBeGreaterThanOrEqual(6)
    const one = ofHome(w, crowd, 1), two = ofHome(w, crowd, 2)
    expect(one).toHaveLength(14)
    expect(two).toHaveLength(14)
    const front = camps.front!, deep = (a: Agent): number => (a.tx - front.x) * front.nx + (a.tz - front.z) * front.nz
    const fighters = crowd.agents.filter((a) => a.side >= 0 && !a.ill)
    expect(fighters.length).toBeGreaterThan(20)
    // Attackers stand on one side of the line, defenders on the other, and every front rank faces an enemy at arm's length.
    for (const a of fighters.filter((x) => x.side === 0)) {
      const foe = fighters.find((b) => b.side === 1 && b.rank === a.rank)
      if (!foe) continue
      expect(deep(foe) - deep(a)).toBeGreaterThan(1.5)
      expect(Math.hypot(foe.tx - a.tx, foe.tz - a.tz)).toBeLessThan(4)
      expect(Math.cos(a.tyaw - foe.tyaw)).toBeLessThan(-0.95)
    }
  })
  it('puts besiegers outside the town and keeps its own people inside', () => {
    const w0 = bareWorld({ size: 20 }), cell = w0.settlements.get(2)!.cell, { w, war } = atWar(cell, ['besieging', 'mustering'], false)
    w.settlements.get(2)!.besiegedBy = war.id
    const { crowd, place } = show(w, cell, 2), layout = place.layout!
    const away = (a: Agent): number => Math.hypot(a.tx - layout.center.x, a.tz - layout.center.z)
    const besiegers = ofHome(w, crowd, 1)
    expect(besiegers).toHaveLength(14)
    expect(Math.min(...besiegers.map(away))).toBeGreaterThan(layout.radius)
    expect(besiegers.every((a) => a.unit !== null)).toBe(true)
    expect(ofHome(w, crowd, 2).every((a) => a.unit === null)).toBe(true)
    // The tents of the besiegers are nobody's home in town.
    const tents = planSettlement(w, 2, place.field).fixtures.filter((f) => f.army)
    expect(ofHome(w, crowd, 2).some((a) => tents.some((t) => Math.hypot(t.x - a.home.x, t.z - a.home.z) < 5))).toBe(false)
  })
  it('sleeps in the tents at night and changes the signature when an army leaves', () => {
    const cell = openCell(), { w } = atWar(cell, ['marching', 'marching'], false), { crowd } = show(w, cell, 0, context({ hour: 1 }))
    const asleep = crowd.agents.filter((a) => a.indoors).length
    expect(asleep).toBeGreaterThan(crowd.agents.length * 0.6)
    const before = armySignature(w, cell)
    expect(before).not.toBe(0)
    w.armies.get(1)!.cell = w.settlements.get(1)!.cell
    expect(armySignature(w, cell)).not.toBe(before)
    expect(armySignature(w, 0)).toBe(0)
  })
})

describe('sound follows the picture', () => {
  afterEach(() => { heard.stroke = null; hearWeather(null) })
  it('announces each lightning stroke once, with its distance, when its flash begins', () => {
    const w = bareWorld({ size: 20 }), cell = w.settlements.get(1)!.cell, sky = createSurfaceSky(), scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), ctx = context()
    camera.position.set(0, 10, 40)
    Object.assign(ctx.weather, { storm: 1, rain: 1, cloud: 1 })
    sky.init(scene, camera, ctx)
    sky.setPlace({ world: w, cell, settlementId: 1, field: flat(cell), layout: null })
    const heardAt: number[] = [], metres: number[] = []
    heard.stroke = (m) => { heardAt.push(ctx.time); metres.push(m) }
    let flashes = 0, dark = true
    for (; ctx.time < 60; ctx.time += 0.05) {
      sky.update(0.05, ctx, null as never)
      const flash = (scene.userData['sky'] as { flash: number }).flash
      if (flash > 0.3 && dark) flashes++
      dark = flash < 0.05
    }
    expect(metres).toHaveLength(10)
    expect(flashes).toBeGreaterThanOrEqual(10)
    for (const m of metres) { expect(m).toBeGreaterThanOrEqual(800); expect(m).toBeLessThanOrEqual(6000) }
    sky.dispose()
  })
  it('gives a night light enough to see shapes by, under clouds too', () => {
    const w = bareWorld({ size: 20 }), cell = w.settlements.get(1)!.cell, sky = createSurfaceSky(), scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), ctx = context({ hour: 0, sun: new THREE.Vector3(0, -0.8, 0.6) })
    sky.init(scene, camera, ctx)
    let fill: THREE.HemisphereLight | undefined
    scene.traverse((o) => { if ((o as THREE.HemisphereLight).isHemisphereLight) fill = o as THREE.HemisphereLight })
    for (const cloud of [0.2, 0.95]) {
      ctx.weather.cloud = cloud
      sky.setPlace({ world: w, cell, settlementId: 1, field: flat(cell), layout: null })
      sky.update(0.016, ctx, null as never)
      expect(fill!.color.g).toBeGreaterThan(0.18)
      expect(fill!.color.g).toBeLessThan(0.6)
    }
    sky.dispose()
  })
})

describe('floods', () => {
  const slope = (x: number): number => 10 + x * 0.02
  function flooded(kind: 'flood' | 'tsunami', severity: number): { w: World; cell: number } {
    const w = bareWorld({ size: 20 }), cell = w.settlements.get(1)!.cell
    w.hazards.create((id) => ({ id, kind, cell, cells: [cell], startTick: w.tick, endTick: w.tick + 2, severity, eventId: 0, name: '' }))
    return { w, cell }
  }
  it('stands over the low ground of a struck settlement, higher when it is worse', () => {
    const level = (severity: number): number => { const { w, cell } = flooded('flood', severity); return floodLevel(w, cell, flat(cell, slope), null, new THREE.Vector4())!.z }
    // The ground runs from 7.6 to 12.4 m within the 120 m around the middle.
    expect(level(0.3)).toBeGreaterThan(8)
    expect(level(1)).toBeGreaterThan(level(0.3))
    expect(level(1)).toBeLessThan(slope(-120) + 2.8)
    const dry = bareWorld({ size: 20 }), cell = dry.settlements.get(1)!.cell
    expect(floodSeverity(dry, cell)).toBe(0)
    expect(floodLevel(dry, cell, flat(cell), null, new THREE.Vector4())).toBeNull()
  })
  it('can be heard', () => {
    const calm = bareWorld({ size: 20 }), dry = composeScene(readPlace(calm, calm.settlements.get(1)!.cell), 12), a = flooded('flood', 0.9), b = flooded('tsunami', 0.9)
    expect(composeScene(readPlace(a.w, a.cell), 12).beds.river).toBeGreaterThan(dry.beds.river + 0.5)
    expect(composeScene(readPlace(b.w, b.cell), 12).beds.sea).toBeGreaterThan(Math.max(0.8, dry.beds.sea - 0.01))
  })
})

describe('reading the globe', () => {
  it('opens the clouds over inhabited land', () => {
    const w = bareWorld({ size: 20 }), map = createWeatherMap(), empty = createWeatherMap()
    // The red channel is the level above which cloud appears: higher means clearer.
    const clearness = (m: typeof map): number => { let n = 0; for (const f of m.texture.images as unknown as THREE.DataTexture[]) { const d = f.image.data as Uint8Array; for (let i = 0; i < d.length; i += 4) n += d[i]! } return n }
    map.setWorld(w)
    for (const s of w.settlements) s.endedTick = 1
    empty.setWorld(w)
    expect(clearness(map)).toBeGreaterThan(clearness(empty))
  })
  it('labels the climate scales with the values their colours stand for', () => {
    for (const mode of ['temperature', 'rain', 'vegetation'] as const) for (const t of [0, 0.25, 0.5, 1]) expect(scalePlace(mode, valueAt(mode, t))).toBeCloseTo(t, 6)
    expect(valueAt('rain', 0.5)).toBe(200)
    expect(valueAt('temperature', 1)).toBe(CLIMATE_SCALES.temperature.max)
  })
})

describe('firelight', () => {
  it('goes to the fires in view before those behind the eye', () => {
    const eye = new THREE.Vector3(0, 8, 40), gaze = new THREE.Vector3(0, -0.2, -1).normalize()
    const seen = fireDistance({ x: 0, y: 1, z: 2 }, eye, gaze), behind = fireDistance({ x: 0, y: 1, z: 62 }, eye, gaze)
    expect(seen).toBeLessThan(behind)
  })
})
