/**
 * Workbench for the planet surface on a generated world. Shows one or more views side by side, drawn one after the other:
 *   src/web/dev/globePlanet.html?views=dist:3,lon:40;find:coast,dist:1.15,tilt:50&cols=2&quality=medium
 * Page options: seed, level, towns=0, season=-1..1 (northern winter to summer), quality, cols, sky=1, steps (world updates before the pictures).
 * View options: lat, lon, dist (degrees, planet radii), tilt (degrees away from straight down), saz, sel (sun, degrees from the camera's meridian and equator),
 *   climate=temperature|rain|biome|vegetation, find=river|peak|coast|desert|ice|town|port (look at such a place instead of lat, lon)
 */
import * as THREE from 'three'
import { bareWorld } from '../../../tests/helpers.ts'
import { BIOMES, SETTLEMENT_KINDS, TECH_INDEX } from '../../sim/constants.ts'
import { bitSet } from '../../sim/core/bitset.ts'
import { cellsWithin, eachNeighbor } from '../../sim/core/grid.ts'
import { hashString, Rng } from '../../sim/core/rng.ts'
import type { Settlement, World } from '../../sim/types.ts'
import { assignBiomes, computeClimateNormals, refreshWater, routeRivers } from '../../sim/worldgen/hydrology.ts'
import { generateTerrain } from '../../sim/worldgen/terrain.ts'
import { actions, getState } from '../state/store.ts'
import { createGlobePlanet } from '../three/globePlanet.ts'
import { cellPosition } from '../three/globe/planetShape.ts'
import type { Quality, SceneLayer, ViewContext } from '../three/types.ts'

const q = new URLSearchParams(location.search)
const num = (k: string, d: number): number => (q.has(k) ? Number(q.get(k)) : d)
const rad = Math.PI / 180

/** Real relief, climate and rivers; the season is imposed, and towns of every size stand on good river land. */
function makeWorld(season: number): World {
  const w = bareWorld({ level: 4, seed: q.get('seed') ?? 'workbench' }), rng = new Rng(hashString(w.meta.seed))
  const p = generateTerrain(num('level', 6), rng.fork('terrain'), w.rules), g = p.grid
  refreshWater(p)
  computeClimateNormals(p, w.rules, rng.fork('climate'))
  routeRivers(p)
  assignBiomes(p)
  w.planet = p
  for (let c = 0; c < g.count; c++) {
    p.temp[c] = p.tempMean[c]! + p.tempSwing[c]! * season * Math.sign(g.lat[c]!)
    p.rain[c] = p.precip[c]! / 4
    if (p.water[c] === 0) p.snow[c] = Math.round(255 * Math.max(0, Math.min(1, (200 - p.temp[c]!) / 900)))
  }
  const good = Array.from({ length: g.count }, (_, c) => c).filter((c) => p.water[c] === 0 && p.river[c]! > 3 && p.tempMean[c]! > 800)
  const model = w.settlements.get(1)!
  const place = (cell: number, population: number, electric: boolean): void => {
    const s = w.settlements.create((id) => ({ ...model, id, cell, population, known: model.known.slice(), kind: SETTLEMENT_KINDS[population > 1500 ? 5 : population > 500 ? 4 : population > 200 ? 3 : 2]! }) as Settlement)
    if (electric) bitSet(s.known, TECH_INDEX.electricity)
    p.settlementAt[cell] = s.id
    for (const c of cellsWithin(g, cell, 2)) if (p.water[c] === 0) { p.farmed[c] = Math.max(p.farmed[c]!, c === cell ? 0.7 : 0.45); p.forest[c]! *= 0.4 }
  }
  const pr = rng.fork('places')
  if (num('towns', 1)) for (let i = 0; i < 70 && good.length; i++) place(pr.pick(good), Math.round(80 + 2600 * pr.next() ** 3), i % 4 !== 0)
  // The two camps of the bare world stand on cells of another grid.
  w.settlements.remove(1); w.settlements.remove(2)
  return w
}

// Let the page finish loading before the long work starts.
await new Promise((done) => setTimeout(done, 100))
const world = makeWorld(num('season', 0.4)), p = world.planet, g = p.grid
const wants: Record<string, (c: number) => number> = {
  river: (c) => (p.water[c] === 0 && p.tempMean[c]! > 500 ? p.river[c]! : -1), peak: (c) => p.elevation[c]!,
  coast: (c) => { let sea = 0; eachNeighbor(g, c, (n) => { if (p.water[n]) sea++ }); return p.water[c] === 0 && sea === 3 && p.tempMean[c]! > 1800 ? p.precip[c]! : -1 },
  desert: (c) => (p.biome[c] === BIOMES.indexOf('desert') ? p.tempMean[c]! : -9999), ice: (c) => (p.water[c] === 1 && p.temp[c]! < -300 && p.temp[c]! > -900 ? 1 : 0),
  town: (c) => world.settlements.get(p.settlementAt[c]!)?.population ?? 0,
  port: (c) => { let sea = 0; eachNeighbor(g, c, (n) => { if (p.water[n]) sea++ }); return sea >= 2 ? world.settlements.get(p.settlementAt[c]!)?.population ?? 0 : 0 },
}

const views = (q.get('views') ?? 'dist:3.1').split(';').map((v) => Object.fromEntries(v.split(',').map((x) => x.split(':') as [string, string])))
const cols = num('cols', Math.ceil(Math.sqrt(views.length))), rows = Math.ceil(views.length / cols), W = Math.floor(innerWidth / cols), H = Math.floor(innerHeight / rows)
const sheet = document.createElement('canvas')
sheet.width = innerWidth; sheet.height = innerHeight
sheet.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;display:block'
document.body.append(sheet)
const renderer = new THREE.WebGLRenderer({ antialias: true })
renderer.setSize(W, H, false)
renderer.toneMapping = THREE.ACESFilmicToneMapping
const scene = new THREE.Scene()
scene.background = new THREE.Color(0x000000)
const camera = new THREE.PerspectiveCamera(45, W / H, 0.002, 100)
const ctx: ViewContext = {
  renderer, quality: (q.get('quality') as Quality) ?? 'medium', sun: new THREE.Vector3(1, 0, 0), sunColor: new THREE.Color(0xfff4e6),
  hour: 12, seasonPhase: 1, time: 3, weather: { rain: 0, snow: 0, fog: 0, wind: 0, cloud: 0, storm: 0, smoke: 0, ash: 0 }, reducedMotion: false,
}
const planet = createGlobePlanet(), layers: SceneLayer[] = [planet]
if (num('sky', 0)) layers.push((await import('../three/globeSky.ts')).createGlobeSky())
for (const l of layers) { l.init(scene, camera, ctx); l.setWorld(world, 1) }

const way = (a: number, b: number): THREE.Vector3 => new THREE.Vector3(Math.cos(a) * Math.cos(b), Math.sin(a), Math.cos(a) * Math.sin(b))
function aim(v: Record<string, string>): void {
  const n = (k: string, d: number): number => (v[k] === undefined ? d : Number(v[k]))
  let lat = n('lat', 20) * rad, lon = n('lon', 0) * rad
  const want = wants[v['find'] ?? '']
  if (want) { let best = 0; for (let c = 1; c < g.count; c++) if (want(c) > want(best)) best = c; lat = g.lat[best]!; lon = g.lon[best]! }
  const up = way(lat, lon), north = new THREE.Vector3(0, 1, 0).addScaledVector(up, -up.y).normalize(), tilt = n('tilt', 0) * rad, high = n('dist', 3.1) - 1
  camera.position.copy(up).multiplyScalar(1 + high * Math.cos(tilt)).addScaledVector(north, -high * Math.sin(tilt))
  camera.up.copy(north)
  camera.lookAt(tilt ? up : new THREE.Vector3())
  ctx.sun.copy(way(n('sel', 15) * rad, lon + n('saz', -40) * rad))
  actions.overlay({ climate: (v['climate'] as 'none') ?? 'none' })
}
const step = (dt: number): void => { for (const l of layers) l.update(dt, ctx, getState()) }
const info: unknown[] = []
views.forEach((v, i) => {
  aim(v)
  step(1)
  for (let k = 0; k < num('steps', 0); k++) { for (const l of layers) l.setWorld(world, 2 + k); for (let j = 0; j < 6; j++) step(1) }
  step(1)
  renderer.render(scene, camera)
  sheet.getContext('2d')!.drawImage(renderer.domElement, (i % cols) * W, Math.floor(i / cols) * H)
  // The picked cell must be the one under the camera, and its drawn height the one other layers are told.
  const ray = new THREE.Raycaster()
  ray.setFromCamera(new THREE.Vector2(), camera)
  const hit = planet.pick!(ray), at = hit ? cellPosition(world, hit.selection.kind === 'cell' ? hit.selection.id : world.settlements.get(hit.selection.id)!.cell, 0, new THREE.Vector3()) : null
  info.push({ calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, pick: hit && `${hit.selection.kind} ${hit.selection.id}`, distance: hit?.distance, offCentre: at?.distanceTo(hit!.point) })
})
Object.assign(window, { __INFO__: { views: info, textures: renderer.info.memory.textures, geometries: renderer.info.memory.geometries }, __READY__: true })
