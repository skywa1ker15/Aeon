/**
 * Private workbench for the buildings layer: hand-made settlements of every age on a small test landscape.
 *   src/web/dev/surfaceBuildings.html?tiles=place:village,roof:thatch,dist:80,az:30,el:14;place:town,roof:gable,at:temple,hour:19
 * One tile per `;`, two per row. place: band village town city metropolis ruin · roof: thatch flat gable dome tiered conical · dry:1 · fire:1
 * real:1 uses the real terrain field with the terrain, sky and flora layers
 * at:kind.n aims at the nth building of a kind, az 0 is then its front · x,z shift the target · grow:6 adds homes after start
 */
import * as THREE from 'three'
import { bareWorld } from '../../../tests/helpers.ts'
import { HAZARD_KINDS, TECHS, TECH_INDEX } from '../../sim/constants.ts'
import { bitSet } from '../../sim/core/bitset.ts'
import { getState, setState } from '../state/store.ts'
import { KIND, planSettlement } from '../three/settlementLayout.ts'
import { createSurfaceBuildings } from '../three/surfaceBuildings.ts'
import type { SurfaceLayer, TerrainField, ViewContext } from '../three/types.ts'

type Options = Map<string, string>
const num = (q: Options, k: string, d: number): number => (q.has(k) ? Number(q.get(k)) : d)
const upTo = (last: (typeof TECHS)[number]): string[] => TECHS.slice(0, TECH_INDEX[last] + 1)
const early = ['fire', 'stone_tools', 'hafting', 'cordage', 'shelter', 'food_drying', 'rafts']
const farming = [...early, 'agriculture', 'pottery', 'weaving', 'animal_husbandry', 'granaries', 'wheel']
const PLACES: Record<string, { kind: string; techs: string[]; b: Record<string, number>; prosperity: number }> = {
  band: { kind: 'band', techs: early, b: { hut: 9 }, prosperity: 0.3 },
  village: { kind: 'village', techs: farming, b: { hut: 14, house: 12, granary: 3, well: 2, farm: 5, pasture: 3, shrine: 1, hearth: 3, workshop: 2, hall: 1 }, prosperity: 0.4 },
  town: { kind: 'town', techs: [...farming, 'kiln', 'mining', 'bronze', 'iron_smelting', 'masonry', 'brickmaking', 'sail', 'roads', 'windmill', 'arch'], b: { hut: 30, house: 100, granary: 6, well: 5, farm: 10, pasture: 5, shrine: 2, workshop: 8, forge: 3, hall: 1, temple: 1, market: 1, palace: 1, wall: 3, port: 2, mill: 2, mine: 1, barracks: 1, monument: 1, road: 4 }, prosperity: 0.55 },
  city: { kind: 'city', techs: upTo('railways'), b: { house: 260, apartment: 24, granary: 5, well: 5, farm: 10, pasture: 4, shrine: 2, workshop: 12, forge: 4, hall: 1, temple: 2, market: 2, palace: 1, port: 3, mill: 2, mine: 1, school: 2, library: 1, hospital: 1, factory: 5, railway: 2, aqueduct: 1, monument: 2, road: 9 }, prosperity: 0.6 },
  metropolis: { kind: 'metropolis', techs: [...TECHS], b: { house: 320, apartment: 60, well: 2, farm: 12, pasture: 4, shrine: 2, workshop: 8, hall: 1, temple: 2, market: 3, palace: 1, port: 3, mine: 1, school: 4, library: 2, hospital: 2, factory: 7, power_plant: 3, railway: 3, laboratory: 2, airfield: 2, spaceport: 1, monument: 2, road: 9 }, prosperity: 0.75 },
}
PLACES['ruin'] = PLACES['town']!
const ROOFS: Record<string, number[]> = { thatch: [0xb09468, 0x6b3f28, 0x8a5a3c, 0xc08a3e], flat: [0xc8a274, 0x3f6f80, 0xa8482e, 0xd8a038], gable: [0xc9b48e, 0x5a3a26, 0x3f5a74, 0xb84a30], dome: [0xe0d2b4, 0x2f7078, 0x2f5f86, 0xc9983a], tiered: [0xd8ccb8, 0x8e2f22, 0x7a2a22, 0xd8a840], conical: [0xa87c54, 0x5a3626, 0x9a4a26, 0xd8a24a] }

const hill = (x: number, z: number): number => 14 + 8 * Math.sin(x / 170 + 1) * Math.cos(z / 210) + 1.6 * Math.sin(x / 47 + z / 61) + 0.25 * Math.sin(x / 9) * Math.sin(z / 11) - Math.max(0, x + z * 0.4 - 260) * 0.09
const stats: Record<string, number> = {}

const renderer = new THREE.WebGLRenderer({ antialias: true })
renderer.setSize(innerWidth, innerHeight)
renderer.setScissorTest(true)
renderer.shadowMap.enabled = true
renderer.toneMapping = THREE.ACESFilmicToneMapping
renderer.info.autoReset = false
document.body.append(renderer.domElement)

/** One world, landscape and layer; tiles that only differ in camera and hour share it. */
async function stage(q: Options, aspect: number): Promise<(q: Options, dt: number) => void> {
  const def = PLACES[q.get('place') ?? 'village']!, w = bareWorld({ level: q.has('real') ? 5 : 4, size: 80, techs: [] }), s = w.settlements.get(1)!
  s.kind = def.kind as typeof s.kind
  s.mobile = def.kind === 'band'
  s.population = Math.min(4000, 6 * ((def.b['hut'] ?? 0) + (def.b['house'] ?? 0) + 6 * (def.b['apartment'] ?? 0)))
  s.prosperity = num(q, 'prosperity', def.prosperity); s.inequality = 0.4
  for (const k in def.b) s.buildings[KIND[k as keyof typeof KIND]] = def.b[k]!
  for (const t of def.techs) bitSet(s.known, TECH_INDEX[t as keyof typeof TECH_INDEX])
  if (q.get('place') === 'ruin') { w.tick = 4000; s.endedTick = 4000 - num(q, 'empty', 60) * 4; s.population = 0 }
  const roof = (q.get('roof') ?? 'thatch') as 'thatch', [wall = 0, trim = 0, cloth = 0, clothAccent = 0] = ROOFS[roof]!, dry = q.has('dry')
  w.cultures.get(1)!.style = { roof, wall, trim, cloth, clothAccent, ornament: 0.5 }
  if (q.has('fire')) w.hazards.create((id) => ({ id, kind: HAZARD_KINDS[2], cell: s.cell, cells: [s.cell], startTick: w.tick, endTick: w.tick + 1, severity: num(q, 'fire', 1), eventId: 0, name: 'test' }))
  const mock: TerrainField = {
    cell: s.cell, extent: 3000, seaY: 0, heightAt: hill, waterAt: (x, z) => (hill(x, z) < 0 ? 0 : -Infinity), walkable: (x, z) => hill(x, z) > 0.4,
    normalAt: (x, z, out) => out.set(hill(x - 0.5, z) - hill(x + 0.5, z), 1, hill(x, z - 0.5) - hill(x, z + 0.5)).normalize(),
    sample: () => ({ biome: dry ? 12 : 6, forest: dry ? 0.02 : 0.4, vegetation: 0.6, moisture: dry ? 0.12 : 0.5, snow: num(q, 'snow', 0), farmed: 0.3, temp: 15, river: 0 }),
  }
  const field = q.has('real') ? (await import('../three/terrainField.ts')).createTerrainField(w, s.cell) : mock, h = field.heightAt
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(42, aspect, 0.3, 9000), sky = new THREE.Color(), warm = new THREE.Color(), sun = new THREE.Vector3(0, 1, 0)
  scene.background = sky; scene.fog = new THREE.Fog(0, 200, 2600)
  const light = new THREE.DirectionalLight(), fill = new THREE.HemisphereLight(new THREE.Color(0x9fc0e4), new THREE.Color(0x5e5238))
  light.castShadow = true; light.shadow.mapSize.set(2048, 2048); light.shadow.normalBias = 0.2; light.shadow.bias = -0.0004
  if (!q.has('real')) scene.add(light, light.target, fill)
  const g = new THREE.PlaneGeometry(2000, 2000, 330, 330).rotateX(-Math.PI / 2), p = g.attributes['position']!, col = new Float32Array(p.count * 3), c = new THREE.Color(), c2 = new THREE.Color()
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i), n = Math.sin(x / 23 + Math.sin(z / 31) * 2) * Math.sin(z / 19) * 0.5 + 0.5
    p.setY(i, h(x, z))
    c.setHex(dry ? 0xb49a6a : 0x5d6b35).lerp(c2.setHex(dry ? 0x9c8050 : 0x76793f), n).lerp(c2.setHex(0xe8edf2), num(q, 'snow', 0))
    col.set([c.r, c.g, c.b], i * 3)
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.computeVertexNormals()
  const land = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 })), sea = new THREE.Mesh(new THREE.PlaneGeometry(2000, 2000).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x1c3640, roughness: 0.2 }))
  land.receiveShadow = true
  if (!q.has('real')) scene.add(land, sea)

  const layer = createSurfaceBuildings(), others: SurfaceLayer[] = q.has('real') ? [(await import('../three/surfaceTerrain.ts')).createSurfaceTerrain(), (await import('../three/surfaceSky.ts')).createSurfaceSky(), (await import('../three/surfaceFlora.ts')).createSurfaceFlora()] : []
  const ctx: ViewContext = {
    renderer, quality: (q.get('quality') as ViewContext['quality']) ?? 'high', sun, sunColor: warm, hour: 9, seasonPhase: num(q, 'season', 1.7), time: num(q, 'time', 40),
    weather: { rain: num(q, 'rain', 0), snow: 0, fog: 0, wind: num(q, 'wind', 0.3), cloud: num(q, 'cloud', 0.2), storm: 0, smoke: 0, ash: 0 }, reducedMotion: false,
  }
  for (const l of [...others, layer]) { l.init(scene, camera, ctx); l.setWorld(w, 1) }
  const t0 = performance.now(), plan = planSettlement(w, 1, field), t1 = performance.now()
  for (const l of [...others, layer]) l.setPlace({ world: w, cell: s.cell, settlementId: 1, field, layout: plan })
  const t2 = performance.now(), name = q.get('place') ?? 'village'
  stats[`${name} plan ms`] = Math.round(t1 - t0); stats[`${name} build ms`] = Math.round(t2 - t1)
  if (q.has('grow')) { s.buildings[KIND.house]! += num(q, 'grow', 6); layer.setWorld(w, 2); stats[`${name} grow ms`] = Math.round(performance.now() - t2) }

  return (v, dt) => {
    const hour = num(v, 'hour', 9), a = ((hour - 6) / 12) * Math.PI
    sun.set(Math.cos(a), Math.sin(a), 0.45).normalize()
    const day = THREE.MathUtils.smoothstep(sun.y, -0.1, 0.15)
    sky.setHex(0x05070c).lerp(c.setHex(0xa9bccb), day); (scene.fog as THREE.Fog).color.copy(sky)
    warm.setHex(0xffc890).lerp(c.setHex(0xfff1dd), THREE.MathUtils.smoothstep(sun.y, 0.1, 0.6))
    light.color.copy(warm); light.intensity = 3.4 * day + 0.05; fill.intensity = 0.22 + day * 1.05
    ctx.hour = hour; ctx.time += dt
    const [kind = '', nth = '0'] = (v.get('at') ?? '').split('.'), aim = plan.buildings.filter((b) => b.kind === KIND[kind as keyof typeof KIND])[+nth]
    const tx = (aim?.x ?? plan.center.x) + num(v, 'x', 0), tz = (aim?.z ?? plan.center.z) + num(v, 'z', 0), r = Math.PI / 180, dist = num(v, 'dist', 80), az = num(v, 'az', 35) * r + (aim ? Math.PI / 2 - aim.rot : 0), el = num(v, 'el', 14) * r
    camera.position.set(tx + dist * Math.cos(el) * Math.cos(az), h(tx, tz) + num(v, 'y', 2) + dist * Math.sin(el), tz + dist * Math.cos(el) * Math.sin(az))
    camera.position.y = Math.max(camera.position.y, h(camera.position.x, camera.position.z) + 1.6)
    camera.lookAt(tx, h(tx, tz) + num(v, 'y', 2), tz)
    camera.updateMatrixWorld()
    const reach = Math.max(40, dist * 1.1)
    Object.assign(light.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 10, far: 1800 }); light.shadow.camera.updateProjectionMatrix()
    light.target.position.set(tx, h(tx, tz), tz); light.position.copy(light.target.position).addScaledVector(sun, 700)
    for (const l of [...others, layer]) l.update(dt, ctx, getState())
    renderer.render(scene, camera)
  }
}

setState({ camera: { level: 'surface', cell: 0 } })
const tiles = (new URLSearchParams(location.search).get('tiles') ?? 'place:village').split(';').map((t) => new Map(t.split(',').map((kv) => kv.split(':') as [string, string])))
const cols = tiles.length > 1 ? 2 : 1, rows = Math.ceil(tiles.length / cols), W = Math.floor(innerWidth / cols), H = Math.floor(innerHeight / rows)
const stages = new Map<string, (q: Options, dt: number) => void>()
const shared = (q: Options): string => ['place', 'roof', 'dry', 'fire', 'snow', 'season', 'rain', 'quality', 'empty', 'grow', 'real'].map((k) => q.get(k) ?? '').join()
for (const t of tiles) if (!stages.has(shared(t))) stages.set(shared(t), await stage(t, W / H))
let frames = 0
const frame = (): void => {
  tiles.forEach((t, i) => {
    const x = (i % cols) * W, y = innerHeight - (Math.floor(i / cols) + 1) * H
    renderer.setViewport(x, y, W - 2, H - 2); renderer.setScissor(x, y, W - 2, H - 2)
    renderer.info.reset()
    stages.get(shared(t))!(t, 0.03)
    stats[`calls ${i}`] = renderer.info.render.calls; stats[`tris ${i}`] = renderer.info.render.triangles
  })
  if (++frames === (tiles.some((t) => t.has('real')) ? 8 : 2)) Object.assign(window, { __READY__: true, __INFO__: stats })
  else requestAnimationFrame(frame)
}
frame()
