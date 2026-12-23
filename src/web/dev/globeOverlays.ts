/**
 * Workbench page for the globe overlays: /src/web/dev/globeOverlays.html?at=1&az=&el=&dist=&off=routes,labels&select=civ:3&follow=settlement:9&explore=1&climate=rain
 * real=400 shows a world the engine itself ran for that many years instead of the hand-placed one.
 * window.__VIEW__('same options') changes the view without rebuilding the world.
 */
import * as THREE from 'three'
import '@fontsource-variable/instrument-sans/index.css'
import { getState, setState, type Overlays, type Selection } from '../state/store.ts'
import { createGlobeOverlays } from '../three/globeOverlays.ts'
import type { SceneLayer, ViewContext } from '../three/types.ts'
import { demoWorld, realWorld } from './globeOverlaysWorld.ts'

let q = new URLSearchParams(location.search)
const num = (k: string, d: number): number => (q.has(k) ? Number(q.get(k)) : d)
const chosen = (k: string): Selection | null => { const [kind, id] = (q.get(k) ?? '').split(':'); return kind ? ({ kind, id: Number(id) } as Selection) : null }
const page = window as unknown as Record<string, unknown>

async function main(): Promise<void> {
  const seed = q.get('seed') ?? 'workbench', world = q.has('real') ? realWorld(num('level', 4), seed, num('real', 400)) : demoWorld(num('level', 6), seed), g = world.planet.grid, deg = Math.PI / 180
  const canvas = document.createElement('canvas')
  document.body.style.margin = '0'
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%'
  document.body.append(canvas)
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
  renderer.setSize(innerWidth, innerHeight, false)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x050607)
  scene.add(new THREE.HemisphereLight(0xffffff, 0x888888, 1.5))
  const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.01, 100)
  const ctx: ViewContext = { renderer, quality: (q.get('quality') as ViewContext['quality']) ?? 'high', sun: new THREE.Vector3(1, 0, 0), sunColor: new THREE.Color(0xfff0dc), hour: 10, seasonPhase: 1.5, time: 4, weather: { rain: 0, snow: 0, fog: 0, wind: 0.3, cloud: 0.3, storm: 0, smoke: 0, ash: 0 }, reducedMotion: false }
  let frames = 0
  const view = (options: string): void => {
    q = new URLSearchParams(options)
    const off = q.get('off')?.split(',') ?? []
    const on = { territory: true, routes: true, settlements: true, hazards: true, armies: true, labels: true }
    setState({ world, rev: 1, selection: chosen('select'), follow: chosen('follow'), overlays: { ...on, ...Object.fromEntries(off.map((k) => [k, false])), exploration: q.has('explore'), climate: (q.get('climate') ?? 'none') as Overlays['climate'] } })
    const seat = q.has('cell') ? num('cell', 0) : world.settlements.get(world.civs.get(num('at', 1))?.capitalId ?? 0)?.cell ?? world.settlements.all().at(-1)!.cell
    const az = g.lon[seat]! + num('az', 0) * deg, el = g.lat[seat]! + num('el', 0) * deg, dist = num('dist', 2.6)
    camera.position.set(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)).multiplyScalar(dist)
    camera.lookAt(0, 0, 0)
    camera.rotateX(num('tilt', 0) * deg)
    camera.updateMatrixWorld()
    ctx.sun.copy(camera.position).applyAxisAngle(new THREE.Vector3(0, 1, 0), num('sun', 35) * deg).normalize()
    frames = 0
    page['__READY__'] = false
  }
  view(location.search)
  const layers: SceneLayer[] = []
  if (!q.has('plain')) {
    try { layers.push((await import('../three/globePlanet.ts')).createGlobePlanet()) } catch (e) { console.warn('planet layer unavailable', e) }
    if (q.has('sky')) try { layers.push((await import('../three/globeSky.ts')).createGlobeSky()) } catch (e) { console.warn('sky layer unavailable', e) }
  } else {
    const geometry = new THREE.BufferGeometry(), color = new Float32Array(g.count * 3)
    for (let c = 0; c < g.count; c++) color.set(world.planet.water[c] ? [0.012, 0.045, 0.08] : [0.12, 0.13, 0.06], c * 3)
    geometry.setAttribute('position', new THREE.BufferAttribute(g.pos, 3))
    geometry.setAttribute('color', new THREE.BufferAttribute(color, 3))
    geometry.setIndex(new THREE.BufferAttribute(g.triangles, 1))
    scene.add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ vertexColors: true })))
  }
  const overlays = createGlobeOverlays()
  layers.push(overlays)
  for (const l of layers) { l.init(scene, camera, ctx); l.setWorld(world, 1) }
  const t0 = performance.now()
  overlays.update(0.016, ctx, getState())
  const first = performance.now() - t0
  const ray = new THREE.Raycaster()
  renderer.setAnimationLoop(() => {
    ctx.time += 0.016
    for (const l of layers) l.update(0.1, ctx, getState())
    renderer.render(scene, camera)
    if (++frames !== 10) return
    let calls = 0
    scene.getObjectByName('globeOverlays')?.traverse((o) => { if (o instanceof THREE.Mesh && o.visible) calls++ })
    // Fixed points, then the latest battle and the marching army, to check picking.
    const c = [world.wars.all()[0]?.battles.at(-1)?.cell ?? 0, world.armies.all()[0]?.cell ?? 0].map((cell) => new THREE.Vector3().fromArray(g.pos, cell * 3).project(camera))
    const hits = [[0, 0], [0.15, 0.1], [-0.2, 0.2], [0.3, -0.2], ...c.map((v) => [v.x, v.y])].map(([x, y]) => { ray.setFromCamera(new THREE.Vector2(x, y), camera); const h = overlays.pick!(ray); return h ? `${h.selection.kind}:${h.selection.id}@${h.distance.toFixed(2)}` : '-' })
    page['__INFO__'] = { firstBuildMs: Math.round(first), overlayCalls: calls, triangles: renderer.info.render.triangles, hits, settlements: world.settlements.size, routes: world.tradeRoutes.size }
    page['__READY__'] = true
  })
  page['__VIEW__'] = view
}
void main().catch((e: unknown) => { console.error(e); page['__READY__'] = true })
