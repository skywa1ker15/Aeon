/**
 * Workbench for the inhabitants, with a richer world than the shared one. Several views fit in one picture:
 *   surfacePeople.html?cols=3&views=mode:line,count:6,dist:4|mode:crowd,hour:18,dist:25
 * mode:clips  every movement side by side (from, count, per)        mode:line   people standing in a row (count, skip, kids, clip)
 * mode:crowd  the living layer (hour, size, siege, hazard, bare, follow, run = seconds lived before the picture)
 * Common: dist, az, el, x, y, z, fov, temp, tech = hide | woven | tailored | modern, rain, snow, lod, quality
 */
import * as THREE from 'three'
import { bareWorld } from '../../../tests/helpers.ts'
import { ACTIONS, OCCUPATIONS, BUILDINGS, TECHS } from '../../sim/constants.ts'
import type { Tech } from '../../sim/constants.ts'
import type { World } from '../../sim/types.ts'
import { getState } from '../state/store.ts'
import { createSurfacePeople, getPersonPosition } from '../three/surfacePeople.ts'
import { buildFigure, PART } from '../three/surface/peopleBody.ts'
import { CLIP_NAMES, bakeClips } from '../three/surface/peopleClips.ts'
import type { ClipName } from '../three/surface/peopleClips.ts'
import { wardrobeOf, writeLook } from '../three/surface/peopleLook.ts'
import { LIVE_TEXELS, LOOK_TEXELS, figureMaterials } from '../three/surface/peopleMaterial.ts'
import { DRAWN, addProps } from '../three/surface/peopleProps.ts'
import type { PlacedBuilding, SettlementLayout, TerrainField, ViewContext } from '../three/types.ts'

type Options = { num(k: string, d: number): number; get(k: string): string | undefined }
interface Tile { scene: THREE.Scene; camera: THREE.PerspectiveCamera; tick(dt: number): void }
const LATEST: Record<string, Tech> = { hide: 'food_drying', woven: 'basketry', tailored: 'banking', modern: 'computing' }
const TOOLS: Partial<Record<ClipName, number>> = {
  idlePole: PART.spear, walkPole: PART.hoe, walkLoad: PART.basket, walkHead: PART.jar, walkOld: PART.staff, idleOld: PART.staff, forage: PART.basket, pickBush: PART.armBasket, aimBow: DRAWN, aimSpear: PART.spear, hoe: PART.hoe, craftSit: PART.hammer, carveSit: PART.knife,
  craftStand: PART.hammer, hammer: PART.hammer, swing: PART.pick, teach: PART.book, sitEat: PART.bowl, drum: PART.drum, thrust: PART.spear, slash: PART.sword, aimRifle: PART.rifle, guard: PART.spear, fish: PART.rod, read: PART.book, paint: PART.brush,
}
const code = (list: readonly string[], name: string): number => list.indexOf(name)

/** The shared bare world, given work, standing, colours, a harvest feast and a few infants. */
function makeWorld(o: Options): World {
  const tech = o.get('tech') ?? 'woven', known = TECHS.slice(0, TECHS.indexOf(LATEST[tech]!) + 1)
  if (tech === 'woven') known.push('weaving', 'pottery', 'bronze', 'writing', 'dyeing', 'animal_husbandry', 'agriculture')
  const w = bareWorld({ level: 4, size: o.num('size', 90), techs: tech === 'tailored' ? [...known, 'printing'] : [...known] }), s = w.settlements.get(1)!, p = w.people, c = w.cultures.get(1)!
  Object.assign(c.style, { cloth: tech === 'hide' ? 0x7a5a3a : o.num('cloth', 0x5d6f7e), clothAccent: 0xb3542e, ornament: o.num('ornament', 0.55) })
  c.celebrations = [{ name: 'Harvest night', season: w.tick & 3, about: '' }]
  w.planet.temp[s.cell] = o.num('temp', 16) * 100
  const jobs: [string, string, number][] = [['farmer', 'farm', 5], ['forager', 'forage', 3], ['hunter', 'hunt', 2], ['crafter', 'craft', 2], ['builder', 'build', 2], ['trader', 'trade', 1], ['soldier', 'train', 2], ['priest', 'worship', 1], ['scholar', 'study', 1], ['elder', 'teach', 1], ['fisher', 'fish', 1], ['herder', 'herd', 1], ['miner', 'mine', 1], ['healer', 'heal', 1], ['none', 'socialise', 2], ['artist', 'make_art', 1], ['none', 'care', 1], ['none', 'fetch_water', 1]]
  const deck = jobs.flatMap(([job, act, n]) => Array.from({ length: n }, () => [code(OCCUPATIONS, job), code(ACTIONS, act)] as const))
  for (let r = 0; r < p.count; r++) {
    const age = p.ageYears(r, w.tick), [job, act] = deck[(r * 7) % deck.length]!
    if (age >= 14) { p.occupation[r] = job; p.action[r] = act } else p.action[r] = code(ACTIONS, 'play')
    p.status[r] = (((r * 37) % 100) / 100) * 0.8
    for (const [t, v] of [[4, (r * 61) % 256], [5, 60 + ((r * 83) % 190)], [6, (r * 47) % 256], [7, (r * 29) % 256]] as const) p.traits[r * 20 + t] = v
    if (r % 11 === 0 && age < 14) p.bornTick[r] = w.tick - 2
  }
  p.flags[40] = 1
  const hazard = o.get('hazard')
  if (hazard) w.hazards.create((id) => ({ id, kind: hazard as 'flood', cell: s.cell, cells: [s.cell], startTick: w.tick, endTick: w.tick + 1, severity: 0.8, eventId: 0, name: '' }))
  if (o.get('siege')) s.besiegedBy = 1
  return w
}
const flat = (cell: number): TerrainField => ({
  cell, extent: 3000, seaY: -10, heightAt: () => 0, waterAt: (x) => (x > 95 ? 0.2 : -Infinity), normalAt: (_x, _z, out) => out.set(0, 1, 0), walkable: (x) => x < 95,
  sample: (x, z) => ({ biome: 8, forest: 0.5 + 0.5 * Math.sin(x * 0.02) * Math.cos(z * 0.03), vegetation: 0.6, moisture: 0.5, snow: 0, farmed: 0, temp: 15, river: 0 }),
})
function village(bare: boolean): SettlementLayout {
  const b: PlacedBuilding[] = [], put = (kind: string, x: number, z: number, rot: number, w: number, d: number, h: number): void => { b.push({ kind: code(BUILDINGS, kind), x, z, y: 0, rot, w, d, h, seed: b.length, wealth: 0.4 }) }
  if (!bare) {
    for (let i = 0; i < 14; i++) { const a = (i / 14) * Math.PI * 2, r = 26 + (i % 3) * 8; put('hut', Math.sin(a) * r, Math.cos(a) * r, a + Math.PI, 6, 5, 3.4) }
    put('workshop', -16, 46, 3, 9, 7, 5); put('temple', 48, 6, -Math.PI / 2, 14, 10, 8)
  }
  return { settlementId: 1, radius: 55, center: { x: 0, z: 0 }, buildings: b, roads: [{ points: [-60, 0, 60, 0], width: 4 }], walls: null, fields: [{ x: -58, z: -20, w: 26, d: 18, rot: 0.3, crop: 0 }, { x: -20, z: -62, w: 22, d: 16, rot: 0, crop: 1 }], plazas: [{ x: 0, z: 0, r: 11 }] }
}

const figures = new Map<number, THREE.InstancedBufferGeometry>()
let clips: THREE.DataTexture | null = null
/** People placed by hand, for looking at one body, garment or movement. */
function display(o: Options, w: World, scene: THREE.Scene): (dt: number) => void {
  const lod = o.num('lod', 0) as 0 | 1 | 2, from = o.num('from', 0), all = o.get('mode') === 'clips', n = all ? Math.min(o.num('count', 24), CLIP_NAMES.length - from) : o.num('count', 8), per = o.num('per', all ? 12 : n), gap = o.num('gap', all ? 1.5 : 0.8)
  const look = new Float32Array(n * LOOK_TEXELS * 4), live = new Float32Array(n * LIVE_TEXELS * 4), dress = wardrobeOf(w, w.settlements.get(1)!)
  const rows = [...Array(w.people.count / 2).keys()].filter((r) => { const a = w.people.ageYears(r, w.tick); return o.get('kids') ? a < 14 && a > 1.5 : a > 15 })
  for (let i = 0; i < n; i++) {
    writeLook(w, rows[(i + o.num('skip', 0)) % rows.length]!, dress, look, i)
    const clip = all ? CLIP_NAMES[from + i]! : ((o.get('clip') as ClipName | undefined) ?? 'idle'), t = i * LIVE_TEXELS * 4, tool = TOOLS[clip]
    const bits = (tool ? 1 << (tool - 24) : 0) | (clip === 'slash' ? 1 << (PART.shield - 24) : 0)
    live.set([((i % per) - (per - 1) / 2) * gap, 0, -Math.floor(i / per) * 2.4, (o.num('yaw', all ? 25 : 0) * Math.PI) / 180, CLIP_NAMES.indexOf(clip), o.num('t', (i * 0.17) % 1), 0, 0, 0, bits, clip.startsWith('sleep') ? 1 : 0, 0], t)
  }
  const table = (d: Float32Array, width: number): THREE.DataTexture => { const t = new THREE.DataTexture(d as Float32Array<ArrayBuffer>, width, n, THREE.RGBAFormat, THREE.FloatType); t.needsUpdate = true; return t }
  if (!figures.has(lod)) figures.set(lod, buildFigure(lod, addProps))
  const g = figures.get(lod)!.clone() as THREE.InstancedBufferGeometry, uniforms = { uAnim: { value: (clips ??= bakeClips()) }, uLook: { value: table(look, LOOK_TEXELS) }, uLive: { value: table(live, LIVE_TEXELS) }, uTime: { value: o.num('time', 0.4) }, uWet: { value: o.num('rain', 0) }, uSnow: { value: o.num('snow', 0) } }
  g.setAttribute('aSlot', new THREE.InstancedBufferAttribute(Float32Array.from({ length: n }, (_, i) => i), 1))
  g.instanceCount = n
  const { surface, depth } = figureMaterials(lod, uniforms), m = new THREE.Mesh(g, surface)
  m.customDepthMaterial = depth
  m.castShadow = m.receiveShadow = true
  m.frustumCulled = false
  scene.add(m)
  return () => {}
}

function makeTile(o: Options, aspect: number, renderer: THREE.WebGLRenderer): Tile {
  const world = makeWorld(o), s = world.settlements.get(1)!, crowd = o.get('mode') === 'crowd', scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(o.num('fov', 45), aspect, 0.05, 5000)
  scene.background = new THREE.Color(0xa9bac4)
  scene.fog = new THREE.Fog(0xa9bac4, 80, 900)
  const a = (o.num('sun', 50) * Math.PI) / 180, sun = new THREE.Vector3(Math.cos(a) * 0.7, 0.72, Math.sin(a) * 0.7).normalize(), light = new THREE.DirectionalLight(0xfff0dc, 3), span = crowd ? 45 : 8
  light.position.copy(sun).multiplyScalar(80)
  light.castShadow = true
  light.shadow.mapSize.set(2048, 2048)
  light.shadow.normalBias = 0.02
  Object.assign(light.shadow.camera, { left: -span, right: span, top: span, bottom: -span, far: 200 })
  scene.add(light, new THREE.HemisphereLight(0xbfd4e6, 0x6a6050, 0.95))
  const plane = (width: number, depth: number, color: number, x: number, y: number, z: number, rot = 0): void => { const m = new THREE.Mesh(new THREE.PlaneGeometry(width, depth).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color, roughness: 1 })); m.position.set(x, y, z); m.rotation.y = rot; m.receiveShadow = true; scene.add(m) }
  plane(900, 900, 0x857a5e, 0, 0, 0)
  const ctx: ViewContext = { renderer, quality: (o.get('quality') as 'high' | undefined) ?? 'high', sun, sunColor: new THREE.Color(0xfff0dc), hour: o.num('hour', 10), seasonPhase: 1.5, time: 0, weather: { rain: o.num('rain', 0), snow: o.num('snow', 0), fog: 0, wind: 0.3, cloud: 0.3, storm: 0, smoke: 0, ash: 0 }, reducedMotion: false }
  const target = new THREE.Vector3(o.num('x', 0), o.num('y', 0.95), o.num('z', 0)), az = (o.num('az', 90) * Math.PI) / 180, el = (o.num('el', 6) * Math.PI) / 180, dist = o.num('dist', 6)
  const aim = (): void => { camera.position.set(target.x + dist * Math.cos(el) * Math.cos(az), target.y + dist * Math.sin(el), target.z + dist * Math.cos(el) * Math.sin(az)); camera.lookAt(target); camera.updateMatrixWorld() }
  aim()
  if (!crowd) return { scene, camera, tick: display(o, world, scene) }
  const layer = createSurfacePeople(), layout = village(!!o.get('bare')), follow = o.num('follow', 0)
  for (const b of layout.buildings) { const m = new THREE.Mesh(new THREE.BoxGeometry(b.w, b.h, b.d), new THREE.MeshStandardMaterial({ color: 0x9a8364, roughness: 1 })); m.position.set(b.x, b.h / 2, b.z); m.rotation.y = b.rot; m.castShadow = m.receiveShadow = true; scene.add(m) }
  for (const f of layout.fields) plane(f.w, f.d, 0x5a4631, f.x, 0.02, f.z, f.rot)
  layer.init(scene, camera, ctx)
  layer.setWorld(world, 1)
  layer.setPlace({ world, cell: s.cell, settlementId: 1, field: flat(s.cell), layout })
  const state = { ...getState(), follow: follow ? { kind: 'person' as const, id: follow } : null }
  const step = (dt: number): void => { ctx.time += dt; layer.update(dt, ctx, state); if (follow && getPersonPosition(follow, target)) { target.y += o.num('y', 1); aim() } }
  for (let t = 0; t < o.num('run', 8); t += 0.05) step(0.05)
  return { scene, camera, tick: step }
}

const page = new URLSearchParams(location.search), views = (page.get('views') ?? 'mode:line').split('|'), cols = Number(page.get('cols') ?? Math.ceil(Math.sqrt(views.length))), rows = Math.ceil(views.length / cols)
const renderer = new THREE.WebGLRenderer({ antialias: true })
document.body.append(renderer.domElement)
renderer.setSize(innerWidth, innerHeight)
renderer.shadowMap.enabled = true
renderer.toneMapping = THREE.ACESFilmicToneMapping
renderer.setScissorTest(true)
const width = innerWidth / cols, height = innerHeight / rows, info: string[] = []
views.forEach((v, i) => {
  const map = new Map(v.split(',').map((e) => e.split(':') as [string, string])), o: Options = { get: (k) => map.get(k) ?? page.get(k) ?? undefined, num: (k, d) => { const x = map.get(k) ?? page.get(k); return x ? Number(x) : d } }
  const tile = makeTile(o, width / height, renderer), x = (i % cols) * width, y = innerHeight - (Math.floor(i / cols) + 1) * height
  renderer.setViewport(x, y, width, height)
  renderer.setScissor(x, y, width, height)
  // Two passes: the first compiles shaders and uploads the tables.
  const t0 = performance.now()
  for (let k = 0; k < 2; k++) { tile.tick(0.03); renderer.render(tile.scene, tile.camera) }
  info.push(`${renderer.info.render.calls} calls ${Math.round(renderer.info.render.triangles / 1000)}k tris ${Math.round(performance.now() - t0)} ms`)
})
Object.assign(window, { __READY__: true, __INFO__: info })
