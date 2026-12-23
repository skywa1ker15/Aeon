/**
 * Workbench for surfaceFlora. Every view is one tile; options after ? apply to all, `views` overrides them per tile:
 *   src/web/dev/surfaceFlora.html?cols=2&quality=high&views=biome:6,season:2.5,dist:40|biome:10,forest:0.3
 * Options: biome, forest, veg, moist, temp, mean, snow, farmed, farms, river, wild (1 = no settlement), burn (0..1), season, hour, wind, fog,
 *   x, z, up (target), dist, az, el, fov, cost (1 = time a frame with and without plants), line (1 near, 2 simplified: species `from`.. in a row, `gap` apart), with=surfaceTerrain,surfaceSky
 */
import * as THREE from 'three'
import { bareWorld } from '../../../tests/helpers.ts'
import { eachNeighbor } from '../../sim/core/grid.ts'
import type { World } from '../../sim/types.ts'
import { actions, getState } from '../state/store.ts'
import { Film } from '../three/post.ts'
import { layoutSettlement } from '../three/settlementLayout.ts'
import { createSurfaceFlora } from '../three/surfaceFlora.ts'
import { createTerrainField } from '../three/terrainField.ts'
import type { SurfaceLayer, ViewContext } from '../three/types.ts'

type Options = (key: string, fallback: number) => number
const query = new URLSearchParams(location.search), global = window as unknown as Record<string, unknown>
const quality = (query.get('quality') as ViewContext['quality']) ?? 'high'

function makeWorld(num: Options, index: number): { world: World; cell: number; settlementId: number } {
  const world = bareWorld({ level: 5, size: num('size', 80), techs: ['fire', 'stone_tools', 'hafting', 'shelter', 'agriculture', 'pottery', 'weaving', 'masonry'] }), p = world.planet, s = world.settlements.get(1)!
  world.meta.id = `view ${index}`
  const wild = num('wild', 0) > 0, cell = wild ? p.settlementAt.findIndex((id, c) => id === 0 && p.water[c] === 0 && Math.abs(p.grid.lat[c]! - 0.6) < 0.1) : s.cell
  const near = new Set([cell])
  for (let k = 0; k < 4; k++) for (const c of [...near]) eachNeighbor(p.grid, c, (n) => near.add(n))
  for (const c of near) if (p.water[c] === 0) {
    p.biome[c] = num('biome', 6); p.forest[c] = num('forest', 0.55); p.vegetation[c] = num('veg', 0.75); p.moisture[c] = num('moist', 0.5)
    p.temp[c] = num('temp', 15) * 100; p.tempMean[c] = num('mean', 11) * 100; p.snow[c] = num('snow', 0) * 255; p.farmed[c] = num('farmed', 0.3)
  }
  if (num('river', 0) > 0) {
    const around: number[] = []
    eachNeighbor(p.grid, cell, (n) => around.push(n))
    const [from, to] = [around[0]!, around[3]!]
    p.downstream[from] = cell; p.downstream[cell] = to
    for (const c of [from, cell, to]) p.river[c] = num('river', 0)
  }
  s.buildings[6] = num('farms', 4); s.buildings[2] = 6; s.buildings[1] = 8
  if (num('burn', 0) > 0) world.hazards.create((id) => ({ id, kind: 'wildfire', cell, cells: [cell], startTick: world.tick, endTick: world.tick + 1, severity: num('burn', 0.5), eventId: 0, name: 'Workbench fire' }))
  return { world, cell, settlementId: wild ? 0 : s.id }
}

async function main(): Promise<void> {
  const canvas = document.getElementById('c') as HTMLCanvasElement
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true })
  renderer.setSize(innerWidth, innerHeight, false)
  renderer.shadowMap.enabled = quality !== 'low'
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.info.autoReset = false
  renderer.debug.onShaderError = (gl, program, vs, fs) => console.error('shader', gl.getProgramInfoLog(program), gl.getShaderInfoLog(vs), gl.getShaderInfoLog(fs))
  const views = (query.get('views') ?? '').split('|').map((v) => new Map(v.split(',').filter(Boolean).map((kv) => kv.split(':') as [string, string])))
  const cols = Number(query.get('cols') ?? Math.min(2, views.length)), rows = Math.ceil(views.length / cols), W = Math.floor(innerWidth / cols), H = Math.floor(innerHeight / rows)
  const film = new Film(renderer, quality)
  film.setSize(W, H)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(45, W / H, 0.3, 30000)
  const ctx: ViewContext = { renderer, quality, sun: new THREE.Vector3(0, 1, 0), sunColor: new THREE.Color(0xfff3e2), hour: 10, seasonPhase: 1.5, time: 3, reducedMotion: false, weather: { rain: 0, snow: 0, fog: 0.05, wind: 0.35, cloud: 0.2, storm: 0, smoke: 0, ash: 0 } }
  const names = (query.get('with') ?? '').split(',').filter(Boolean), factories = import.meta.glob('../three/surface*.ts'), layers: SurfaceLayer[] = []
  for (const n of names) layers.push(((await factories[`../three/${n}.ts`]!()) as Record<string, () => SurfaceLayer>)[`create${n[0]!.toUpperCase()}${n.slice(1)}`]!())
  layers.push(createSurfaceFlora())
  for (const l of layers) l.init(scene, camera, ctx)
  const light = new THREE.DirectionalLight(0xfff0dc, 3), ground = new THREE.Group()
  if (!names.includes('surfaceSky')) {
    scene.background = new THREE.Color(0xa9bfcc)
    scene.fog = new THREE.FogExp2(0xa9bfcc, 0.00028)
    light.castShadow = quality !== 'low'
    light.shadow.mapSize.set(2048, 2048)
    light.shadow.normalBias = 0.05
    Object.assign(light.shadow.camera, { left: -90, right: 90, top: 90, bottom: -90, far: 1200 })
    scene.add(light, light.target, new THREE.HemisphereLight(0xbfd4e6, 0x5a5040, 1))
  }
  scene.add(ground)
  const info: unknown[] = []
  for (const [index, view] of views.entries()) {
    const num: Options = (k, d) => Number(view.get(k) ?? query.get(k) ?? d)
    const { world, cell, settlementId } = makeWorld(num, index), field = createTerrainField(world, cell), layout = settlementId ? layoutSettlement(world, settlementId, field) : null
    actions.setWorld(world, 'live')
    const hour = num('hour', 9.5), a = ((hour - 6) / 12) * Math.PI
    ctx.hour = hour; ctx.sun.set(Math.cos(a), Math.sin(a) * 0.85, 0.4).normalize(); ctx.seasonPhase = num('season', 1.5); ctx.weather.wind = num('wind', 0.35); ctx.weather.fog = num('fog', 0.05)
    const tx = num('x', layout ? layout.center.x : 0), tz = num('z', layout ? layout.center.z : 0), target = new THREE.Vector3(tx, field.heightAt(tx, tz), tz)
    light.position.copy(ctx.sun).multiplyScalar(400).add(target); light.target.position.copy(target)
    for (const m of ground.children.splice(0) as THREE.Mesh[]) m.geometry.dispose()
    if (!names.includes('surfaceTerrain')) for (const [size, n] of [[400, 160], [7000, 200]] as const) {
      const g = new THREE.PlaneGeometry(size, size, n, n).rotateX(-Math.PI / 2), v = g.attributes['position']!
      for (let i = 0; i < v.count; i++) { const x = v.getX(i) + tx, z = v.getZ(i) + tz; v.setXYZ(i, x, field.heightAt(x, z) - (size > 400 ? 1.2 : 0), z) }
      g.computeVertexNormals()
      const mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: num('snow', 0) > 0.5 ? 0xe4e9f0 : [10, 12].includes(num('biome', 6)) ? 0x9a8558 : 0x5a6236 }))
      mesh.receiveShadow = true
      ground.add(mesh)
    }
    for (const l of layers) { l.setWorld(world, getState().rev); l.setPlace({ world, cell, settlementId, field, layout }) }
    target.y += num('up', 2)
    const r = Math.PI / 180, dist = num('dist', 60), az = num('az', 35) * r, el = num('el', 10) * r
    camera.fov = num('fov', 45); camera.updateProjectionMatrix()
    camera.position.set(target.x + dist * Math.cos(el) * Math.cos(az), target.y + dist * Math.sin(el), target.z + dist * Math.cos(el) * Math.sin(az))
    camera.position.y = Math.max(camera.position.y, field.heightAt(camera.position.x, camera.position.z) + 1.7)
    camera.lookAt(target)
    camera.updateMatrixWorld()
    // Let the layers stream everything in, then draw and report.
    let work = 0, longest = 0
    for (let i = 0; i < num('steps', 500); i++) {
      const t = performance.now()
      for (const l of layers) l.update(0.016, ctx, getState())
      const d = performance.now() - t
      work += d; longest = Math.max(longest, d)
      if (i > 5 && d < 0.6) break
      if (i % 40 === 39) await new Promise((ok) => setTimeout(ok))
    }
    if (num('line', 0) > 0) {
      const row = scene.getObjectByName(num('line', 1) === 1 ? 'flora near trees' : 'flora middle trees') as THREE.Mesh, g = row.geometry as THREE.InstancedBufferGeometry, n = num('n', 6), gap = num('gap', 14)
      const wood = [...scene.getObjectByName('surfaceFlora')!.children].filter((o) => /trees|horizon|plants/.test(o.name))
      for (const o of wood) o.visible = o === row
      for (let i = 0; i < n; i++) {
        const x = tx + Math.sin(az) * (i - (n - 1) / 2) * gap, z = tz - Math.cos(az) * (i - (n - 1) / 2) * gap
        g.getAttribute('aPos').setXYZW(i, x, field.heightAt(x, z), z, 1); g.getAttribute('aInfo').setXYZW(i, i * 1.3, num('from', 0) + i, 0.5, 0)
      }
      g.instanceCount = n
      for (const k of ['aPos', 'aInfo']) { const at = g.getAttribute(k) as THREE.InstancedBufferAttribute; at.clearUpdateRanges(); at.needsUpdate = true }
    } else for (const o of scene.getObjectByName('surfaceFlora')!.children) o.visible = true
    renderer.info.reset()
    renderer.setViewport((index % cols) * W, innerHeight - (Math.floor(index / cols) + 1) * H, W, H)
    renderer.setScissor((index % cols) * W, innerHeight - (Math.floor(index / cols) + 1) * H, W, H)
    renderer.setScissorTest(true)
    film.render(scene, camera)
    renderer.setScissorTest(false)
    // Cost of the plants alone: the same picture again with and without them, waiting for the card each time.
    const flora = scene.getObjectByName('surfaceFlora')!, cost = [0, 0], pixel = new Uint8Array(4), gl = renderer.getContext()
    if (num('cost', 0) > 0) for (const on of [0, 1, 0, 1]) {
      flora.visible = on === 1
      const t = performance.now()
      film.render(scene, camera)
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
      cost[on] = Math.round(performance.now() - t)
    }
    const list: Record<string, number> = {}
    scene.getObjectByName('surfaceFlora')?.traverse((o) => { const g = (o as THREE.Mesh).geometry as THREE.InstancedBufferGeometry | undefined; if (g?.isInstancedBufferGeometry) list[o.name.replace('flora ', '')] = g.instanceCount })
    info.push({ without: cost[0], with: cost[1], calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, work: Math.round(work), longest: Math.round(longest), ...list })
  }
  // Ready means drawn: wait for the graphics card.
  const gl = renderer.getContext()
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
  global['__INFO__'] = info
  global['__READY__'] = true
}
void main().catch((e: unknown) => { console.error(e); global['__READY__'] = true })
