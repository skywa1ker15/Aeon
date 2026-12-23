/**
 * Contact sheet for surfaceSky: one tile per weather, over a plain landscape with houses and trees.
 *   src/web/dev/surfaceSky.html?tiles=noon,golden,storm&cols=2&w=960&h=540
 * &with=surfaceTerrain,surfaceBuildings swaps the plain landscape for the real layers. &hint=1 applies the suggested exposure,
 * &quality=low,high sets one quality per tile.
 */
import * as THREE from 'three'
import { bareWorld } from '../../../tests/helpers.ts'
import { Rng } from '../../sim/core/rng.ts'
import { getState } from '../state/store.ts'
import { createSurfaceSky } from '../three/surfaceSky.ts'
import { surfaceSun } from '../three/view/weather.ts'
import type { Place, SceneLayer, SurfaceLayer, TerrainField, ViewContext } from '../three/types.ts'

type Weather = ViewContext['weather']
interface Tile extends Partial<Weather> { hour: number; az?: number; el?: number; dist?: number; time?: number; hazard?: 'wildfire' | 'eruption'; near?: boolean; snowy?: boolean; desert?: boolean; fov?: number; look?: 'light' | 'away' }
const TILES: Record<string, Tile> = {
  noon: { hour: 12.5, cloud: 0.32, wind: 0.3, az: 60 },
  golden: { hour: 17.6, cloud: 0.4, az: 20, el: 6 },
  dusk: { hour: 18.7, cloud: 0.45, az: 10, el: 4 },
  overcast: { hour: 11, cloud: 0.95, rain: 0.5, fog: 0.15, az: 100, el: 8, dist: 40 },
  nightfire: { hour: 23, cloud: 0.25, smoke: 0.6, hazard: 'wildfire', el: 6, dist: 160 },
  night: { hour: 0.5, cloud: 0.2, el: 3, az: 200 },
  blizzard: { hour: 13, cloud: 0.95, snow: 1, wind: 0.85, fog: 0.3, snowy: true, el: 5, dist: 45 },
  snowfall: { hour: 10, cloud: 0.8, snow: 0.5, wind: 0.2, snowy: true, el: 6, dist: 45 },
  storm: { hour: 16, cloud: 1, rain: 1, storm: 1, wind: 0.7, fog: 0.2, el: 5, dist: 70, time: -1 },
  dawn: { hour: 6.6, cloud: 0.3, fog: 0.45, wind: 0.1, az: 170, el: 14, dist: 300 },
  dust: { hour: 15, cloud: 0.1, wind: 0.8, desert: true, el: 6 },
  eruption: { hour: 14, cloud: 0.5, ash: 0.7, hazard: 'eruption', near: true, el: 4, az: 200 },
  dayfire: { hour: 14, cloud: 0.3, smoke: 0.5, wind: 0.4, hazard: 'wildfire', el: 8, dist: 200 },
  aerial: { hour: 15.5, cloud: 0.45, el: 28, dist: 900, az: 60 },
  moon: { hour: 23, cloud: 0.3, look: 'light', fov: 9, el: 2 },
  rainbow: { hour: 16.8, cloud: 0.45, rain: 0.3, look: 'away', fov: 70, el: 3, dist: 25 },
  puddles: { hour: 12, cloud: 0.9, rain: 0.9, el: 14, dist: 9 },
  up: { hour: 10, cloud: 0.4, el: -14, dist: 30, az: 200 },
}
const q = new URLSearchParams(location.search), num = (k: string, d: number): number => Number(q.get(k) ?? d)
const names = (q.get('tiles') ?? 'noon,golden,overcast,nightfire,blizzard,storm').split(','), cols = num('cols', 2), W = num('w', 800), H = num('h', 450)
const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById('c') as HTMLCanvasElement, antialias: true, preserveDrawingBuffer: true })
renderer.setSize(W * cols, H * Math.ceil(names.length / cols))
renderer.shadowMap.enabled = true
renderer.toneMapping = THREE.ACESFilmicToneMapping
renderer.setScissorTest(true)

const height = (x: number, z: number): number => {
  const r = Math.hypot(x, z), hills = 26 * Math.sin(x / 190 + 1) * Math.cos(z / 230) + 9 * Math.sin(x / 61 + z / 83) + 2.2 * Math.sin(x / 19) * Math.sin(z / 23)
  return hills * THREE.MathUtils.smoothstep(r, 60, 420) + 620 * THREE.MathUtils.smoothstep(r, 1300, 3000) * (0.55 + 0.45 * Math.sin(Math.atan2(z, x) * 9) * Math.cos(Math.atan2(z, x) * 5 + 1) + 0.12 * Math.sin(x / 130) * Math.sin(z / 110))
}
const field: TerrainField = {
  cell: 0, extent: 3000, seaY: -30, heightAt: height, waterAt: () => -Infinity, normalAt: (_x, _z, out) => out.set(0, 1, 0),
  sample: (x, z) => ({ biome: 8, forest: x > 0 && z < 0 ? 0.8 : 0.2, vegetation: 0.6, moisture: 0.5, snow: 0, farmed: 0, temp: 15, river: 0 }), walkable: () => true,
}
function stage(t: Tile, eye: THREE.Vector3): { scene: THREE.Scene } {
  const scene = new THREE.Scene(), rng = new Rng(7), at = new THREE.Object3D()
  const g = new THREE.PlaneGeometry(6400, 6400, 320, 320).rotateX(-Math.PI / 2), p = g.attributes['position']!
  for (let i = 0; i < p.count; i++) p.setY(i, height(p.getX(i), p.getZ(i)))
  g.computeVertexNormals()
  const ground = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: t.snowy ? 0xdfe4ea : t.desert ? 0xc2a06b : 0x6b7444, roughness: 1 }))
  ground.receiveShadow = true
  const add = (geo: THREE.BufferGeometry, color: number, n: number, put: (i: number) => void): void => {
    const m = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ color, roughness: 0.95 }), n)
    for (let i = 0; i < n; i++) { put(i); at.updateMatrix(); m.setMatrixAt(i, at.matrix) }
    m.castShadow = m.receiveShadow = true
    m.frustumCulled = false
    scene.add(m)
  }
  const spots = Array.from({ length: 46 }, (_, i) => { const a = i * 2.4, r = 12 + 9 * Math.sqrt(i) * 1.1; return [Math.cos(a) * r, Math.sin(a) * r, rng.next() * 3, 0.8 + rng.next() * 0.5] as const })
  add(new THREE.BoxGeometry(5, 3, 7), 0xa38f74, 46, (i) => { const [x, z, r, s] = spots[i]!; at.position.set(x, height(x, z) + 1.4 * s, z); at.rotation.set(0, r, 0); at.scale.setScalar(s) })
  add(new THREE.CylinderGeometry(0.01, 4.4, 3, 4, 1).rotateY(Math.PI / 4).scale(1, 1, 1.35), 0x5d4a35, 46, (i) => { const [x, z, r, s] = spots[i]!; at.position.set(x, height(x, z) + 4.4 * s, z); at.rotation.set(0, r, 0); at.scale.setScalar(s) })
  const woods = Array.from({ length: 2600 }, () => { const a = rng.next() * 6.283, r = 75 + 1200 * rng.next() ** 1.6; return [Math.cos(a) * r, Math.sin(a) * r, 0.7 + rng.next() * 0.8] as const })
  add(new THREE.IcosahedronGeometry(3.4, 1).scale(1, 1.35, 1), t.snowy ? 0x8d9aa0 : 0x37491f, 2600, (i) => { const [x, z, s] = woods[i]!; at.position.set(x, Math.hypot(x - eye.x, z - eye.z) < 55 ? -99 : height(x, z) + 6 * s, z); at.rotation.set(i, i * 2, 0); at.scale.setScalar(s) })
  add(new THREE.CylinderGeometry(0.25, 0.4, 5, 5), 0x4a3a28, 2600, (i) => { const [x, z, s] = woods[i]!; at.position.set(x, Math.hypot(x - eye.x, z - eye.z) < 55 ? -99 : height(x, z) + 2 * s, z); at.rotation.set(0, 0, 0); at.scale.setScalar(s) })
  add(new THREE.CapsuleGeometry(0.25, 1.2, 4, 8), 0x7a4b3a, 24, (i) => { at.position.set(Math.cos(i * 2.1) * (2 + i * 0.35), 0.85, Math.sin(i * 2.1) * (2 + i * 0.35)); at.position.y += height(at.position.x, at.position.z); at.rotation.set(0, 0, 0); at.scale.setScalar(1) })
  scene.add(ground)
  return { scene }
}

const info: unknown[] = []
const others = q.get('with')?.split(',') ?? []
const factories = import.meta.glob('../three/*.ts')
const draw = async (name: string, i: number): Promise<void> => {
  const t = TILES[name]!, world = bareWorld({ level: 4 }), cell = world.settlements.get(1)!.cell
  if (t.desert) { world.planet.biome[cell] = 12; world.planet.moisture[cell] = 0.05 }
  if (t.snowy) world.planet.snow[cell] = 230
  if (t.hazard) world.hazards.create((id) => ({ id, kind: t.hazard!, cell: t.near ? world.planet.grid.neighbors[cell * 6]! : cell, cells: [cell, world.planet.grid.neighbors[cell * 6 + 1]!], startTick: 0, endTick: 9999, severity: 0.8, eventId: 0, name: '' }))
  const camera = new THREE.PerspectiveCamera(t.fov ?? 45, W / H, 0.3, 40000), sun = new THREE.Vector3()
  surfaceSun(sun, 0.6, t.hour, 0.15)
  const ctx: ViewContext = {
    renderer, quality: (q.get('quality')?.split(',')[i] as ViewContext['quality']) ?? 'high', sun, sunColor: new THREE.Color(1, 1, 1), hour: t.hour, seasonPhase: 1, time: 0, reducedMotion: false,
    weather: { rain: t.rain ?? 0, snow: t.snow ?? 0, fog: t.fog ?? 0.05, wind: t.wind ?? 0.3, cloud: t.cloud ?? 0.2, storm: t.storm ?? 0, smoke: t.smoke ?? 0, ash: t.ash ?? 0 },
  }
  const sky = createSurfaceSky(), r = Math.PI / 180, az = (t.az ?? 35) * r, el = (t.el ?? 10) * r, dist = t.dist ?? 90
  let place: Place = { world, cell, settlementId: 1, field, layout: { settlementId: 1, radius: 85, center: { x: 0, z: 0 }, buildings: [], roads: [], walls: null, fields: [], plazas: [] } }
  const layers: SceneLayer[] = []
  if (others.length) {
    const [{ createTerrainField }, { layoutSettlement }] = await Promise.all([import('../three/terrainField.ts'), import('../three/settlementLayout.ts')])
    const real = createTerrainField(world, cell)
    place = { ...place, field: real, layout: layoutSettlement(world, 1, real) }
    for (const n of others) layers.push(((await factories[`../three/${n}.ts`]!()) as Record<string, () => SceneLayer>)[`create${n[0]!.toUpperCase()}${n.slice(1)}`]!())
  }
  const height = (x: number, z: number): number => place.field.heightAt(x, z)
  camera.position.set(dist * Math.cos(el) * Math.cos(az), 0, dist * Math.cos(el) * Math.sin(az))
  camera.position.y = Math.max(height(camera.position.x, camera.position.z) + 1.8, height(0, 0) + 3 + dist * Math.sin(el))
  const { scene } = others.length ? { scene: new THREE.Scene() } : stage(t, camera.position)
  if (t.hazard === 'wildfire' || t.hazard === 'eruption') camera.lookAt(0, 20, 0); else camera.lookAt(0, height(0, 0) + (el < 0 ? 14 : 5), 0)
  camera.updateMatrixWorld()
  sky.init(scene, camera, ctx)
  sky.setWorld(world, 1)
  sky.setPlace(place)
  for (const l of layers) { l.init(scene, camera, ctx); l.setWorld(world, 1); (l as SurfaceLayer).setPlace(place) }
  // Let snow and smoke spread out, and for storms run until a stroke is bright.
  for (let k = 0; k < 400; k++) {
    ctx.time += 0.05
    sky.update(0.05, ctx, getState())
    for (const l of layers) l.update(0.05, ctx, getState())
    if (k > 60 && (t.time !== -1 || (scene.userData['sky'] as { flash: number }).flash > 0.35)) break
  }
  if (t.hazard) { camera.lookAt(new THREE.Vector3().copy((scene.getObjectByName('surfaceSky')!.children[2] as THREE.DirectionalLight).position).multiplyScalar(600).setY(t.hazard === 'eruption' ? 300 : 60)); sky.update(0.01, ctx, getState()) }
  const say = scene.userData['sky'] as { lightDir: THREE.Vector3; light: THREE.Color; zenith: THREE.Color; horizon: THREE.Color }
  if (t.storm) { camera.lookAt(say.lightDir.x * 900, 160, say.lightDir.z * 900); sky.update(0.01, ctx, getState()) }
  if (t.look) { camera.lookAt(say.lightDir.clone().multiply(new THREE.Vector3(1, t.look === 'light' ? 1 : 0, 1)).multiplyScalar(t.look === 'light' ? 900 : -900).add(camera.position).add(new THREE.Vector3(0, t.look === 'light' ? 0 : 200, 0))); sky.update(0.01, ctx, getState()) }
  camera.updateMatrixWorld()
  for (const l of layers) l.update(0.01, ctx, getState())
  const x = (i % cols) * W, y = Math.floor(i / cols) * H, top = Math.ceil(names.length / cols) * H - y - H
  renderer.setViewport(x, top, W, H)
  renderer.setScissor(x, top, W, H)
  renderer.toneMappingExposure = q.has('hint') ? (scene.userData['exposure'] as number) : 1
  const t0 = performance.now()
  renderer.render(scene, camera)
  renderer.getContext().finish()
  info.push([name, Math.round(performance.now() - t0), renderer.info.render.calls, ...[say.light, say.zenith, say.horizon].map((c) => c.toArray().map((v) => +v.toFixed(2)).join('/'))])
  for (const l of layers) l.dispose()
  sky.dispose()
}
// One tile per task, so the page finishes loading first.
let next = 0
const step = (): void => {
  if (next < names.length) void draw(names[next]!, next++).catch((e: unknown) => console.error(e)).then(() => setTimeout(step, 30))
  else Object.assign(window, { __INFO__: info, __READY__: true })
}
addEventListener('load', () => setTimeout(step, 30))
