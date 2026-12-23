/**
 * Private workbench for the fauna layer.
 *   src/web/dev/surfaceFauna.html?sheet=0:graze:8:7:11:0,...   panels of bodies side by side: set, act, azimuth, elevation, distance, lod
 *   src/web/dev/surfaceFauna.html?scene=1&views=Red deer:60:9:16,...   a stocked valley with a lake: species (add * for livestock), azimuth, elevation, distance
 *   src/web/dev/surfaceFauna.html?real=1&ground=1&find=Pale wild ox&dist=30   a generated world, real terrain, the real layer (add &tame=90 for livestock, &flora=1)
 * Acts: stand graze lie walk run fly pied plain. Also: hour, cols, warm (seconds simulated first), budget (animals)
 */
import * as THREE from 'three'
import { bareWorld } from '../../../tests/helpers.ts'
import { BUILDINGS, GOODS } from '../../sim/constants.ts'
import type { Species, World } from '../../sim/types.ts'
import type { Place, SettlementLayout, SurfaceLayer, TerrainField, ViewContext } from '../three/types.ts'
import { buildBody } from '../three/surface/faunaBodies.ts'
import type { Body } from '../three/surface/faunaBodies.ts'
import { getState } from '../state/store.ts'
import { createSurfaceFauna } from '../three/surfaceFauna.ts'
import { FaunaBatch } from '../three/surface/faunaBatch.ts'
import { FaunaLife } from '../three/surface/faunaLife.ts'
import type { Animal, Group } from '../three/surface/faunaLife.ts'
import { rosterFor } from '../three/surface/faunaRoster.ts'

const q = new URLSearchParams(location.search), num = (k: string, d: number): number => (q.has(k) ? Number(q.get(k)) : d)
type Row = [name: string, guild: Species['guild'], plan: Species['look']['bodyPlan'], kg: number, color: number, accent: number, horns: number, tail: number, mane: number, pop: number, marine?: boolean]
const ROWS: Row[] = [
  ['Red deer', 'browser', 'quadruped', 120, 0x8a5f3c, 0xd9c6a4, 0.8, 0.2, 0, 60000], ['Plains antelope', 'grazer', 'quadruped', 80, 0xa9793f, 0xf0e4cc, 0.6, 0.3, 0, 200000], ['Wild cattle', 'grazer', 'quadruped', 620, 0x5b3a24, 0xb89a72, 0.7, 0.6, 0.1, 90000], ['Steppe horse', 'grazer', 'quadruped', 380, 0x8d6236, 0xd8bd8c, 0, 0.8, 0.8, 50000], ['Hill goat', 'browser', 'quadruped', 48, 0x9b8a72, 0xe6dcc8, 0.7, 0.2, 0.2, 80000],
  ['Forest boar', 'omnivore', 'quadruped', 90, 0x4d3d30, 0x8f7a63, 0, 0.3, 0.3, 70000], ['Grey hunter', 'predator', 'quadruped', 40, 0x7d776c, 0xd8d2c4, 0, 0.7, 0.2, 3000], ['Great cat', 'apex', 'cat', 160, 0xb98a4c, 0xeadbb8, 0, 0.8, 0.7, 800], ['Spotted cat', 'predator', 'cat', 45, 0xb88f55, 0xf0e6cd, 0, 0.9, 0, 1500], ['Striped cat', 'apex', 'cat', 190, 0xb5692c, 0xf0e2cc, 0, 0.8, 0, 700], ['Brown bear', 'omnivore', 'bear', 220, 0x5a3d26, 0x9a7a55, 0, 0.1, 0, 2500],
  ['Marsh hare', 'small_mammal', 'rodent', 3.5, 0x8c7355, 0xe8dcc6, 0, 0.2, 0, 900000], ['Field rat', 'small_mammal', 'rodent', 0.35, 0x6e5a45, 0xc9b99c, 0, 0.6, 0, 9e6], ['River lizard', 'predator', 'reptile', 180, 0x5c5f3e, 0xb8b288, 0, 0.6, 0, 4000], ['Heavy browser', 'browser', 'quadruped', 2600, 0x6e6860, 0x9c948a, 0.5, 0.4, 0, 9000],
  ['Field sparrow', 'bird', 'bird', 0.04, 0x7a5c3f, 0xd9ccb2, 0, 0.5, 0, 3e7], ['Lake goose', 'bird', 'bird', 3.4, 0x6f675a, 0xe0d8c8, 0, 0.4, 0, 400000], ['Ridge eagle', 'apex', 'bird', 4.6, 0x4a3524, 0xc9ab7c, 0, 0.6, 0, 9000], ['Plains runner', 'omnivore', 'bird', 70, 0x3a332c, 0xb9a78f, 0, 0.5, 0, 9000], ['Black crow', 'scavenger', 'bird', 0.5, 0x1d1c1f, 0x3a3940, 0, 0.5, 0, 900000],
  ['Silver trout', 'fish', 'fish', 2.2, 0x5f6b58, 0xd3cdb6, 0, 0.5, 0, 5e6], ['Grey shark', 'apex', 'fish', 160, 0x5b6670, 0xd6dadb, 0, 0.5, 0, 9000], ['Great whale', 'sea_mammal', 'whale', 28000, 0x39434c, 0xb8bcb8, 0, 0.5, 0, 600], ['Bay dolphin', 'sea_mammal', 'whale', 140, 0x56636f, 0xd6d9d8, 0, 0.5, 0, 20000], ['Meadow bee', 'insect', 'insect', 0.0001, 0x6b4a14, 0xcfc6ae, 0, 0, 0, 1e12],
  ['Elephant', 'browser', 'quadruped', 4200, 0x76706a, 0x9c948a, 0.9, 0.4, 0, 9000], ['Mammoth', 'grazer', 'quadruped', 5000, 0x5a3f2a, 0x8a6a4a, 1, 0.3, 0.5, 5000], ['River-horse', 'grazer', 'quadruped', 1700, 0x6b5a55, 0xa8857a, 0, 0.1, 0, 9000], ['Longneck', 'browser', 'quadruped', 900, 0xb0824a, 0xe8d8b4, 0.2, 0.6, 0.4, 9000], ['Camel', 'grazer', 'quadruped', 500, 0xb08a58, 0xd8c096, 0, 0.4, 0.2, 9000],
  ['Moose', 'browser', 'quadruped', 450, 0x4a3524, 0x8a735a, 1, 0.1, 0.3, 9000], ['Wild sheep', 'grazer', 'quadruped', 65, 0xb5a78c, 0xe6dcc6, 0.85, 0.1, 0.3, 9000], ['Musk ox', 'grazer', 'quadruped', 300, 0x3d2a1c, 0x8d7355, 0.7, 0.1, 0.8, 9000], ['Llama', 'browser', 'quadruped', 120, 0xa88560, 0xe6d8c0, 0, 0.3, 0.5, 9000], ['Wild goat', 'grazer', 'quadruped', 60, 0x8d7a62, 0xe0d4be, 0.95, 0.1, 0, 9000],
  ['Seal', 'sea_mammal', 'whale', 150, 0x5a5650, 0xa8a090, 0, 0.3, 0, 9000], ['Sabre-cat', 'apex', 'cat', 250, 0xa5804e, 0xe0d0ac, 0.3, 0.1, 0.2, 500], ['Hyena', 'scavenger', 'quadruped', 55, 0x94805e, 0xc8b896, 0, 0.5, 0.5, 2000], ['Fox', 'predator', 'quadruped', 6, 0xb0602c, 0xf0e4d4, 0, 0.9, 0, 9000], ['Squirrel', 'small_mammal', 'rodent', 0.6, 0x8a4a28, 0xe8d8c0, 0, 0.95, 0, 9e5],
]
const SETS = [[0, 1, 2, 3, 4], [5, 6, 7, 8, 9, 10], [11, 12, 13, 14, 18], [15, 16, 17, 19], [20, 21, 22, 23, 35], [25, 26, 27, 28, 29], [30, 31, 32, 33, 34], [36, 37, 38, 39, 8]]
function stock(w: World): void {
  w.species.all().slice().forEach((s) => w.species.remove(s.id))
  const home = w.planet.regions[0]!.cells.length
  for (const [name, guild, bodyPlan, kg, color, accent, horns, tail, mane, pop] of q.has('scene') ? ROWS.slice(0, 25) : ROWS) w.species.create((id) => ({
    id, name, guild, parentId: 0, originTick: 0, extinctTick: -1, marine: false, bodyMassKg: kg, prey: guild === 'predator' || guild === 'apex' ? [1, 2] : [], biomes: ['temperate_forest'], tempMin: -20, tempMax: 35, growth: 0.3, mobility: 0.7, aggression: guild === 'apex' ? 0.6 : 0.04, domesticable: false,
    domesticatedTick: -1, pop: Float32Array.from([(pop * home) / 600, 0]), look: { bodyPlan, size: 1, color, accent, horns, tail, mane },
  }))
  w.species.find((s) => s.name === 'Wild cattle')!.domesticatedTick = 10
}

const renderer = new THREE.WebGLRenderer({ antialias: true })
renderer.setSize(innerWidth, innerHeight)
renderer.shadowMap.enabled = true
renderer.toneMapping = THREE.ACESFilmicToneMapping
document.body.append(renderer.domElement)
renderer.domElement.style.display = 'block'
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(num('fov', 38), innerWidth / innerHeight, 0.1, 5000), hour = num('hour', 9)
scene.background = new THREE.Color(0xa9bcc6)
scene.fog = new THREE.Fog(0xa9bcc6, 200, 1400)
const up = ((hour - 6) / 12) * Math.PI, sun = new THREE.Vector3(Math.cos(up), Math.max(0.12, Math.sin(up)), 0.55).normalize(), light = new THREE.DirectionalLight(0xffe9cc, 3.4)
light.castShadow = true
light.shadow.mapSize.set(2048, 2048)
light.shadow.bias = -0.0004
light.shadow.normalBias = 0.02
const reach = q.has('scene') || q.has('real') ? 45 : 12
Object.assign(light.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 500 })
scene.add(light, light.target, new THREE.HemisphereLight(0xc4d6e4, 0x60573f, 1.05))
const target = new THREE.Vector3()
const aim = (azimuth: number, elevation: number, d: number): void => {
  const az = (azimuth * Math.PI) / 180, el = (elevation * Math.PI) / 180
  camera.position.set(target.x + d * Math.cos(el) * Math.cos(az), target.y + d * Math.sin(el), target.z + d * Math.cos(el) * Math.sin(az))
  camera.lookAt(target)
  light.position.copy(target).addScaledVector(sun, 200)
  light.target.position.copy(target)
}
const done = (): void => { Object.assign(window, { __INFO__: { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles }, __READY__: true }) }

const world = bareWorld({ level: 4, size: 40 })
stock(world)
if (!q.has('scene') && !q.has('real')) {
  // One screenshot, many panels: sheet=set:act:azimuth:elevation:distance:lod,... laid out in `cols` columns.
  const panels = (q.get('sheet') ?? '0:stand:8:7:11:0').split(',').map((x) => x.split(':')), cols = num('cols', 2), rows = Math.ceil(panels.length / cols)
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(4000, 400).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x77784f, roughness: 1 }))
  ground.receiveShadow = true
  scene.add(ground)
  const groups: Group[] = [], mids: number[] = [], shaped = new Map<number, Body>(), t0 = performance.now()
  let slot = 0
  panels.forEach(([set, act], k) => {
    let along = 0
    for (const n of SETS[Number(set)] ?? [Number(set) - 100]) {
      const s = world.species.all()[n]!, body = shaped.get(n) ?? buildBody(s), d = body.dims, flying = act === 'fly', water = d.rig === 2 || d.rig === 3, scale = (water ? 2.6 : 1.7) / Math.max(d.height, d.length * 0.55, flying ? d.width : 0), wide = (flying ? Math.max(d.length, d.width * 1.3) : d.length) * scale * 0.85
      shaped.set(n, body)
      along += wide / 2
      const a = { slot: slot++, on: true, seed: (n * 0.37 + 0.13) % 1, size: scale, bright: 1, plain: act === 'plain', x: k * 150, y: 0, z: along, yaw: 0, pitch: 0, bank: 0, slope: 0, v: 0, phase: num('phase', 0.12), amp: act === 'walk' ? 0.33 : act === 'run' ? 0.6 : 0, gait: act === 'run' ? 2 : 0, neck: d.neckUp, head: d.headUp, flap: flying ? 0.6 : 0.07, rest: 0, look: 0, rise: 0.12, air: 0, mode: 0, timer: 0, tx: 0, tz: 0, ox: 0, oy: 0, oz: 0, ground: 0, lift: 0, placed: true, lod: 2 } satisfies Animal
      if (act === 'graze') { a.neck = d.neckDown; a.head = d.headDown }
      if (act === 'lie') { a.rest = 1; a.y = -d.restDrop * scale; a.neck = d.neckUp + 0.22 }
      if (d.rig === 1) { a.rest = flying ? 0 : 1; a.y = flying ? 1.2 : d.stand * scale }
      if (water) a.y = 0.9
      if (d.rig === 4) a.y = 1.2
      along += wide / 2 + 0.7
      groups.push({ entry: { species: s, way: 'herd', count: 1, cap: 1, group: 1, stock: act === 'pied' }, body, animals: [a] } as unknown as Group)
    }
    mids.push(along / 2)
  })
  console.warn(`shaped ${shaped.size} bodies in ${Math.round(performance.now() - t0)} ms; triangles ${[...shaped.values()].map((b) => b.lods.map((l) => l.index!.count / 3).join('/')).join(' ')}`)
  const batch = new FaunaBatch([...shaped.values()], slot), W = innerWidth / cols, H = innerHeight / rows
  scene.add(batch.mesh)
  renderer.setScissorTest(true)
  panels.forEach(([, , az, el, dist, lod], k) => {
    const x = (k % cols) * W, y = innerHeight - (Math.floor(k / cols) + 1) * H
    renderer.setViewport(x, y, W, H)
    renderer.setScissor(x, y, W, H)
    camera.aspect = W / H
    camera.updateProjectionMatrix()
    target.set(k * 150, 0.85, mids[k]!)
    aim(Number(az), Number(el), Number(dist))
    batch.write(groups, camera.position, 1000, Number(lod) ? 1e6 : 1, 3)
    renderer.render(scene, camera)
  })
  done()
} else if (q.has('real')) {
  void real()
} else {
  const height = (x: number, z: number): number => 5 * Math.sin(x * 0.011 + 1) * Math.cos(z * 0.013) + 1.2 * Math.sin(x * 0.047 + z * 0.031) - 9 * Math.exp(-((x + 150) ** 2 + (z - 60) ** 2) / 5200)
  const lake = -3.2, wet = (x: number, z: number): boolean => Math.hypot(x + 150, z - 60) < 130 && height(x, z) < lake
  const field: TerrainField = {
    cell: 0, extent: 1500, seaY: -50, heightAt: height, waterAt: (x, z) => (wet(x, z) ? lake : -Infinity), normalAt: (_x, _z, o) => o.set(0, 1, 0),
    sample: (x, z) => ({ biome: 8, forest: 0.5 + 0.5 * Math.sin(x * 0.02) * Math.cos(z * 0.017), vegetation: 0.6, moisture: 0.5, snow: 0, farmed: 0, temp: 16, river: 0 }), walkable: (x, z) => !wet(x, z),
  }
  const layout: SettlementLayout = { settlementId: 1, radius: 60, center: { x: 0, z: 0 }, buildings: [{ kind: BUILDINGS.indexOf('pasture'), x: 40, z: 30, y: 0, rot: 0.3, w: 7, d: 5, h: 3, seed: 1, wealth: 0 }], roads: [], walls: null, fields: [], plazas: [] }
  const g = new THREE.PlaneGeometry(1600, 1600, 220, 220).rotateX(-Math.PI / 2), p = g.getAttribute('position')
  for (let i = 0; i < p.count; i++) p.setY(i, height(p.getX(i), p.getZ(i)))
  g.computeVertexNormals()
  const ground = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x74764a, roughness: 1 })), water = new THREE.Mesh(new THREE.CircleGeometry(130, 48).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x3d5a62, roughness: 0.15, transparent: true, opacity: 0.72 }))
  ground.receiveShadow = true
  water.position.set(-150, lake, 60)
  scene.add(ground, water)
  const s = world.settlements.get(1)!, place: Place = { world, cell: s.cell, settlementId: 1, field, layout }
  s.stock[GOODS.indexOf('livestock')] = 260
  const life = new FaunaLife(place), bodies: Body[] = []
  let slots = 0
  for (const e of rosterFor(place, num('budget', 340))) { const b = buildBody(e.species); bodies.push(b); life.add(e, b, () => slots++); life.setCount(e) }
  const batch = new FaunaBatch(bodies, slots), warm = num('warm', 25)
  scene.add(batch.mesh)
  const t0 = performance.now()
  for (let i = 0; i < warm * 20; i++) life.update(0.05, i * 0.05, hour, 0, 0, camera.position)
  console.warn(`${warm * 20} steps in ${Math.round(performance.now() - t0)} ms; ${life.groups.map((g) => `${g.entry.species.name}${g.entry.stock ? '*' : ''} ${g.shown}`).join(', ')}`)
  const views = (q.get('views') ?? 'Red deer:60:9:16').split(','), cols = num('cols', 2), rows = Math.ceil(views.length / cols), W = innerWidth / cols, H = innerHeight / rows
  camera.aspect = W / H
  camera.updateProjectionMatrix()
  renderer.setScissorTest(true)
  views.forEach((v, k) => {
    const [name, az, el, dist] = v.split(':'), kept = name!.endsWith('*'), x = (k % cols) * W, y = innerHeight - (Math.floor(k / cols) + 1) * H
    const g = life.groups.find((o) => o.shown > 0 && o.entry.stock === kept && o.entry.species.name === name!.replace('*', '') && o.animals.some((a) => a.on))
    if (g) { const seen = g.animals.filter((a) => a.on), mid = seen.reduce((m, a) => m.add(new THREE.Vector3(a.x, a.y, a.z)), new THREE.Vector3()).divideScalar(seen.length); target.copy(mid) } else target.set(0, 0, 0)
    renderer.setViewport(x, y, W, H)
    renderer.setScissor(x, y, W, H)
    aim(Number(az), Number(el), Number(dist))
    for (const o of life.groups) for (const a of o.animals) a.lod = 2
    batch.write(life.groups, camera.position, H / (2 * Math.tan((camera.fov * Math.PI) / 360)), 55, warm)
    renderer.render(scene, camera)
  })
  done()
}

/** A generated world with the real terrain and the real fauna layer. Layers are stepped without drawing, then one frame is rendered. */
async function real(): Promise<void> {
  const [{ createWorld }, { createTerrainField }, { layoutSettlement }] = await Promise.all([import('../../sim/world.ts'), import('../three/terrainField.ts'), import('../three/settlementLayout.ts')])
  const w = createWorld({ id: 'dev', name: 'Workbench', seed: q.get('seed') ?? 'workbench', config: { gridLevel: num('level', 5) } }), s = w.settlements.get(num('settlement', 1))!, field = createTerrainField(w, s.cell), layout = layoutSettlement(w, s.id, field)
  if (q.has('tame')) { w.species.find((x) => x.domesticable && x.guild === 'grazer')!.domesticatedTick = 0; s.stock[GOODS.indexOf('livestock')] = num('tame', 90) }
  const place: Place = { world: w, cell: s.cell, settlementId: s.id, field, layout }, layers: SurfaceLayer[] = [createSurfaceFauna()]
  if (q.has('ground')) layers.push((await import('../three/surfaceTerrain.ts')).createSurfaceTerrain())
  if (q.has('flora')) layers.push((await import('../three/surfaceFlora.ts')).createSurfaceFlora())
  const ctx: ViewContext = { renderer, quality: (q.get('quality') as ViewContext['quality']) ?? 'medium', sun, sunColor: new THREE.Color(0xffe9cc), hour, seasonPhase: 1.5, time: 0, weather: { rain: 0, snow: 0, fog: 0.05, wind: 0.3, cloud: 0.2, storm: 0, smoke: 0, ash: 0 }, reducedMotion: false }
  const step = (n: number): void => { for (let i = 0; i < n; i++) { ctx.time += 0.05; for (const l of layers) l.update(0.05, ctx, getState()) } }
  for (const l of layers) { l.init(scene, camera, ctx); l.setWorld(w, 1); l.setPlace(place) }
  target.set(0, field.heightAt(0, 0) + 2, 0)
  aim(num('az', 60), num('el', 8), num('dist', 90))
  step(num('warm', 10) * 20)
  // Walk up to the first animal of the wanted kind that the real layer lets us pick from above.
  const want = q.get('find'), ray = new THREE.Raycaster(), names = new Map<string, number>()
  let found: THREE.Vector3 | null = null
  for (let r = 0; r < 260; r += 2.5) for (let a = 0; a < Math.PI * 2; a += 2.5 / Math.max(2.5, r)) {
    ray.set(new THREE.Vector3(Math.cos(a) * r, target.y + 300, Math.sin(a) * r), new THREE.Vector3(0, -1, 0))
    const hit = layers[0]!.pick!(ray)
    if (!hit) continue
    const name = w.species.get(hit.selection.id)!.name
    names.set(name, (names.get(name) ?? 0) + 1)
    if (name === want && !found) found = hit.point
  }
  console.warn('picked from above', JSON.stringify([...names]))
  if (found) target.copy(found)
  aim(num('az', 60), num('el', 8), num('dist', 90))
  step(8)
  renderer.render(scene, camera)
  done()
}
