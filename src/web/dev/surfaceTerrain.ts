/**
 * Contact sheet for the ground: several places and views of one generated world, one frame each.
 *   surfaceTerrain.html?views=at:river,dist:300,az:40,el:8;at:coast,dist:900,hour:18&cols=2&with=surfaceSky,surfaceFlora&settle=60&seed=...&level=5&quality=high
 * at: river | coast | lake | alpine | desert | town | wet | cold | a cell number
 * Per view: dist, az, el, hour, x, z, up, season (0..4), rain, snow, fog, cloud, wind, white (snow cover), temp, farmed, fov
 */
import * as THREE from 'three'
import { BIOMES } from '../../sim/constants.ts'
import { MAX_NEIGHBORS } from '../../sim/core/grid.ts'
import type { World } from '../../sim/types.ts'
import { createWorld } from '../../sim/world.ts'
import { actions, getState } from '../state/store.ts'
import { layoutSettlement } from '../three/settlementLayout.ts'
import { createSurfaceTerrain } from '../three/surfaceTerrain.ts'
import { createTerrainField } from '../three/terrainField.ts'
import type { SurfaceLayer, ViewContext } from '../three/types.ts'

const q = new URLSearchParams(location.search)
const ready = (): void => { (window as unknown as Record<string, unknown>)['__READY__'] = true }

function find(w: World, at: string): number {
  if (/^\d+$/.test(at)) return Number(at)
  const p = w.planet, g = p.grid, near = (c: number): number[] => Array.from({ length: MAX_NEIGHBORS }, (_, k) => g.neighbors[c * MAX_NEIGHBORS + k]!).filter((n) => n >= 0)
  const wet = (c: number, k: (w: number) => boolean): number => near(c).filter((n) => k(p.water[n]!)).length
  const is = (c: number, b: string): boolean => BIOMES[p.biome[c]!] === b
  const score: Record<string, (c: number) => number> = {
    river: (c) => (wet(c, (v) => v > 0) ? -1 : Math.min(p.river[c]!, 150) - Math.abs(p.tempMean[c]! / 100 - 14) * 6),
    coast: (c) => (wet(c, (v) => v === 1 || v === 2) === 2 ? 100 - Math.abs(p.tempMean[c]! / 100 - 16) * 4 + Math.min(p.river[c]!, 20) : -1e3),
    lake: (c) => (wet(c, (v) => v === 3) ? 100 - Math.abs(p.tempMean[c]! / 100 - 12) * 4 : -1e3),
    alpine: (c) => (p.tempMean[c]! > -600 ? Math.max(...near(c).map((n) => p.elevation[n]!)) - p.elevation[c]! * 0.6 : -1e5),
    desert: (c) => (is(c, 'desert') ? near(c).filter((n) => is(n, 'desert')).length * 1000 - p.elevation[c]! : -1e6), wet: (c) => (is(c, 'wetland') ? 1 : 0), cold: (c) => (is(c, 'tundra') || is(c, 'boreal_forest') ? 1 + p.river[c]! * 0.01 : 0),
    town: (c) => (p.settlementAt[c] ? 1 + w.settlements.get(p.settlementAt[c]!)!.population : 0),
  }
  let best = 0, bs = -Infinity
  for (let c = 0; c < g.count; c++) if (p.water[c] === 0) { const s = score[at]!(c); if (s > bs) { bs = s; best = c } }
  return best
}

async function main(): Promise<void> {
  const world = createWorld({ id: 'dev', name: 'Workbench', seed: q.get('seed') ?? 'workbench', config: { gridLevel: Number(q.get('level') ?? 5) } })
  actions.setWorld(world, 'live')
  const views = (q.get('views') ?? 'at:river').split(';').map((v) => Object.fromEntries(v.split(',').map((kv) => kv.split(':') as [string, string])))
  const cols = Number(q.get('cols') ?? Math.min(2, views.length)), rows = Math.ceil(views.length / cols), W = innerWidth, H = innerHeight, tw = Math.floor(W / cols), th = Math.floor(H / rows)
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;display:block'
  document.getElementById('root')!.append(canvas)
  const renderer = new THREE.WebGLRenderer({ canvas, preserveDrawingBuffer: true })
  renderer.setSize(W, H, false)
  renderer.shadowMap.enabled = false
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.setScissorTest(true)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(45, tw / th, 0.5, 40000)
  scene.background = new THREE.Color(0x9fb4c0)
  const ctx: ViewContext = {
    renderer, quality: (q.get('quality') as ViewContext['quality']) ?? 'high', sun: new THREE.Vector3(0, 1, 0), sunColor: new THREE.Color(0xfff0dc), hour: 10, seasonPhase: 1.3, time: 0,
    weather: { rain: 0, snow: 0, fog: 0.05, wind: 0.35, cloud: 0.25, storm: 0, smoke: 0, ash: 0 }, reducedMotion: false,
  }
  const layers: SurfaceLayer[] = [createSurfaceTerrain()], sun = new THREE.DirectionalLight(0xfff0dc, 3)
  const extra = (q.get('with') ?? '').split(',').filter(Boolean), files = import.meta.glob('../three/surface*.ts')
  for (const n of extra) layers.push(((await files[`../three/${n}.ts`]!()) as Record<string, () => SurfaceLayer>)[`createS${n.slice(1)}`]!())
  if (!extra.includes('surfaceSky')) scene.add(sun, new THREE.HemisphereLight(0xbfd4e6, 0x5a5040, 0.9))
  for (const l of layers) l.init(scene, camera, ctx)
  const info: unknown[] = []
  for (let i = 0; i < views.length; i++) {
    const v = views[i]!, num = (k: string, d: number): number => (v[k] === undefined ? d : Number(v[k])), cell = find(world, v['at'] ?? 'river'), p = world.planet
    if (v['white'] !== undefined) p.snow.fill(num('white', 0) * 255)
    if (v['temp'] !== undefined) p.temp.fill(num('temp', 0) * 100)
    if (v['farmed'] !== undefined) p.farmed.fill(num('farmed', 0))
    const t0 = performance.now(), field = createTerrainField(world, cell), id = p.settlementAt[cell]!, layout = id ? layoutSettlement(world, id, field) : null, t1 = performance.now()
    const hour = num('hour', 9), a = ((hour - 6) / 12) * Math.PI
    ctx.sun.set(Math.cos(a), Math.sin(a), 0.45).normalize()
    sun.position.copy(ctx.sun).multiplyScalar(300)
    ctx.hour = hour; ctx.seasonPhase = num('season', 1.3); ctx.time = 0.5 + i
    Object.assign(ctx.weather, { rain: num('rain', 0), snow: num('snow', 0), fog: num('fog', 0.05), wind: num('wind', 0.35), cloud: num('cloud', 0.25) })
    for (const l of layers) { l.setWorld(world, i + 1); l.setPlace({ world, cell, settlementId: id, field, layout }) }
    const t2 = performance.now(), x = num('x', 0), z = num('z', 0), r = Math.PI / 180, target = new THREE.Vector3(x, field.heightAt(x, z) + num('up', 2), z)
    camera.fov = num('fov', 45); camera.updateProjectionMatrix()
    const dist = num('dist', 300), az = num('az', 40) * r, el = num('el', 8) * r
    camera.position.set(x + dist * Math.cos(el) * Math.cos(az), target.y + dist * Math.sin(el), z + dist * Math.cos(el) * Math.sin(az))
    camera.position.y = Math.max(camera.position.y, field.heightAt(camera.position.x, camera.position.z) + 1.7)
    camera.lookAt(target)
    camera.updateMatrixWorld()
    // Let everything finish that a visitor would see finish within a second.
    for (let k = 0; k < 2000 && !(k > 3 && field.core.finished()); k++) for (const l of layers) l.update(0.05, ctx, getState())
    for (let k = Number(q.get('settle') ?? 0); k > 0; k--) for (const l of layers) l.update(0.05, ctx, getState())
    for (let k = 0; k < 80; k++) layers[0]!.update(0.001, ctx, getState())
    const t3 = performance.now(), px = (i % cols) * tw, py = H - (Math.floor(i / cols) + 1) * th
    renderer.setViewport(px, py, tw, th); renderer.setScissor(px, py, tw, th)
    renderer.render(scene, camera)
    const ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2(0, -0.1), camera)
    const hit = layers[0]!.pick!(ray)
    info.push({ pick: hit && [hit.selection.id, Math.round(hit.distance), Math.round(hit.point.y - Math.max(field.heightAt(hit.point.x, hit.point.z), field.waterAt(hit.point.x, hit.point.z)))], cell, biome: BIOMES[p.biome[cell]!], elev: p.elevation[cell], river: Math.round(p.river[cell]! * 10) / 10, seaY: Math.round(field.seaY), field: Math.round(t1 - t0), place: Math.round(t2 - t1), rest: Math.round(t3 - t2), calls: renderer.info.render.calls, tris: renderer.info.render.triangles })
  }
  console.warn(JSON.stringify(info))
  ready()
}
void main().catch((e: unknown) => { console.error(e instanceof Error ? e.stack : e); ready() })
