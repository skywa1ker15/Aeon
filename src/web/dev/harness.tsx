/**
 * Workbench for building one piece in isolation. Not part of the production build.
 *   dev.html?layer=surfacePeople        a 3D layer alone (add &with=surfaceTerrain,surfaceSky to combine)
 *   dev.html?panel=PersonPanel&id=5     an interface piece alone
 * Options: dist, az, el (camera orbit, degrees), hour, season (0..4), rain, snow, fog, storm (0..1), world=real|bare, years
 */
import { createRoot } from 'react-dom/client'
import { createElement } from 'react'
import * as THREE from 'three'
import '@fontsource-variable/instrument-sans/index.css'
import '../ui/tokens.css'
import '../app.css'
import { actions, getState, setState } from '../state/store.ts'
import { bareWorld } from '../../../tests/helpers.ts'
import type { SceneLayer, SurfaceLayer, ViewContext } from '../three/types.ts'

const q = new URLSearchParams(location.search)
const num = (k: string, d: number): number => (q.has(k) ? Number(q.get(k)) : d)
const ready = (): void => { (window as unknown as Record<string, unknown>)['__READY__'] = true }

async function makeWorld() {
  if (q.get('world') === 'real') {
    try {
      const [{ createWorld }, { advance }] = await Promise.all([import('../../sim/world.ts'), import('../../sim/engine.ts')])
      const w = createWorld({ id: 'dev', name: 'Workbench', seed: q.get('seed') ?? 'workbench', config: { gridLevel: num('level', 5) } })
      advance(w, num('years', 0) * 4)
      return w
    } catch (e) { console.warn('real world unavailable, using the bare one', e) }
  }
  return bareWorld({ level: num('level', 5), size: num('size', 80), techs: ['fire', 'stone_tools', 'hafting', 'shelter', 'agriculture', 'pottery', 'weaving', 'masonry', 'animal_husbandry'] })
}

async function main(): Promise<void> {
  const world = await makeWorld()
  actions.setWorld(world, 'live')
  actions.addEvents([...world.history.pending])
  const root = document.getElementById('root')!
  const panel = q.get('panel')
  if (panel) {
    const mods = import.meta.glob(['../panels/*.tsx', '../shell/*.tsx', '../audio/*.tsx'])
    for (const load of Object.values(mods)) {
      // A neighbour's half-written file must not stop this one.
      const m = (await load().catch(() => ({}))) as Record<string, React.FC<Record<string, unknown>>>
      if (m[panel]) {
        document.body.style.overflow = 'auto'
        const wide = /View$|Timeline/.test(panel)
        createRoot(root).render(createElement('div', { className: wide ? '' : 'k-panel', style: wide ? { minHeight: '100%' } : { width: num('width', 420), margin: 24, padding: 20 } }, createElement(m[panel], { id: num('id', 1) })))
      }
    }
    await document.fonts.ready
    setTimeout(ready, 600)
    return
  }
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;display:block'
  root.append(canvas)
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
  renderer.setSize(innerWidth, innerHeight, false)
  renderer.shadowMap.enabled = true
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  const names = [q.get('layer') ?? 'globePlanet', ...(q.get('with')?.split(',') ?? [])]
  const surface = names[0]!.startsWith('surface')
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(surface ? 0x9fb4c0 : 0x050607)
  const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, surface ? 0.3 : 0.01, surface ? 40000 : 100)
  const hour = num('hour', 10)
  const a = ((hour - 6) / 12) * Math.PI
  const sun = surface ? new THREE.Vector3(Math.cos(a), Math.sin(a), 0.35).normalize() : new THREE.Vector3(0.7, 0.25, 0.65).normalize()
  const ctx: ViewContext = {
    renderer, quality: (q.get('quality') as ViewContext['quality']) ?? 'high', sun, sunColor: new THREE.Color(0xfff0dc), hour, seasonPhase: num('season', 1.5), time: 0,
    weather: { rain: num('rain', 0), snow: num('snow', 0), fog: num('fog', 0.1), wind: num('wind', 0.4), cloud: num('cloud', 0.3), storm: num('storm', 0), smoke: num('smoke', 0), ash: num('ash', 0) }, reducedMotion: false,
  }
  if (!names.includes('surfaceSky') && !names.includes('globeSky')) {
    const light = new THREE.DirectionalLight(0xfff0dc, 3)
    light.position.copy(sun).multiplyScalar(300)
    light.castShadow = true
    light.shadow.mapSize.set(2048, 2048)
    Object.assign(light.shadow.camera, { left: -200, right: 200, top: 200, bottom: -200, far: 1200 })
    scene.add(light, new THREE.HemisphereLight(0xbfd4e6, 0x5a5040, 0.9))
  }
  const layers: SceneLayer[] = []
  const factories = import.meta.glob('../three/*.ts')
  for (const n of names) {
    const m = (await factories[`../three/${n}.ts`]!()) as Record<string, () => SceneLayer>
    layers.push(m[`create${n[0]!.toUpperCase()}${n.slice(1)}`]!())
  }
  const s = world.settlements.get(num('settlement', 1))!
  const cell = num('cell', s.cell)
  const [{ createTerrainField }, { layoutSettlement }] = await Promise.all([import('../three/terrainField.ts'), import('../three/settlementLayout.ts')])
  const field = createTerrainField(world, cell)
  const layout = surface ? layoutSettlement(world, s.id, field) : null
  if (surface && !names.includes('surfaceTerrain')) {
    const g = new THREE.PlaneGeometry(1200, 1200, 120, 120).rotateX(-Math.PI / 2)
    const p = g.attributes['position']!
    for (let i = 0; i < p.count; i++) p.setY(i, field.heightAt(p.getX(i), p.getZ(i)))
    g.computeVertexNormals()
    const ground = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x6d7350, roughness: 1 }))
    ground.receiveShadow = true
    scene.add(ground)
  }
  for (const l of layers) {
    l.init(scene, camera, ctx)
    l.setWorld(world, getState().rev)
    if ('setPlace' in l) (l as SurfaceLayer).setPlace({ world, cell, settlementId: s.id, field, layout })
  }
  setState({ camera: { level: surface ? 'surface' : 'globe', cell } })
  const target = surface ? new THREE.Vector3(layout!.center.x, field.heightAt(layout!.center.x, layout!.center.z) + 2, layout!.center.z) : new THREE.Vector3()
  let az = num('az', surface ? 35 : Math.round((world.planet.grid.lon[s.cell]! * 180) / Math.PI)), el = num('el', surface ? 14 : 25), dist = num('dist', surface ? 90 : 3.2)
  const place = (): void => {
    const r = Math.PI / 180
    camera.position.set(target.x + dist * Math.cos(el * r) * Math.cos(az * r), target.y + dist * Math.sin(el * r), target.z + dist * Math.cos(el * r) * Math.sin(az * r))
    camera.lookAt(target)
  }
  place()
  canvas.addEventListener('pointermove', (e) => { if (e.buttons) { az += e.movementX * 0.3; el = Math.max(-5, Math.min(88, el + e.movementY * 0.3)); place() } })
  canvas.addEventListener('wheel', (e) => { dist *= 1 + Math.sign(e.deltaY) * 0.08; place() }, { passive: true })
  let frames = 0
  let last = performance.now()
  renderer.setAnimationLoop((now) => {
    const dt = Math.min(0.1, (now - last) / 1000)
    last = now
    ctx.time += dt
    for (const l of layers) l.update(dt, ctx, getState())
    renderer.render(scene, camera)
    if (++frames === num('frames', 6)) {
      ;(window as unknown as Record<string, unknown>)['__INFO__'] = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures }
      ready()
    }
  })
}
void main().catch((e: unknown) => { console.error(e); ready() })
