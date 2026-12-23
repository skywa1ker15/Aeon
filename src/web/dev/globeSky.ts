/**
 * Workbench for the globe sky on a generated planet with sample hazards, through a composer as in the app.
 *   src/web/dev/globeSky.html?az&el&dist (camera, degrees), saz&sel (sun), look=sun|moon, yaw&pitch (look away from the planet, degrees),
 *   hazards=0, haz (longitude the hazards gather around), aerosol=0..8, quality=low|medium|high, seed, level, time (seconds already passed), ground=plain (stand-in planet)
 */
import * as THREE from 'three'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { bareWorld } from '../../../tests/helpers.ts'
import { cellsWithin, getGrid } from '../../sim/core/grid.ts'
import { hashString, Rng } from '../../sim/core/rng.ts'
import type { HazardKind } from '../../sim/constants.ts'
import type { World } from '../../sim/types.ts'
import { assignBiomes, computeClimateNormals, refreshWater, routeRivers } from '../../sim/worldgen/hydrology.ts'
import { generateTerrain } from '../../sim/worldgen/terrain.ts'
import { getState } from '../state/store.ts'
import { createGlobePlanet } from '../three/globePlanet.ts'
import { createGlobeSky } from '../three/globeSky.ts'
import type { SceneLayer, ViewContext } from '../three/types.ts'

const q = new URLSearchParams(location.search)
const num = (k: string, d: number): number => (q.has(k) ? Number(q.get(k)) : d)
const rad = Math.PI / 180

function makeWorld(): World {
  const level = num('level', 6), w = bareWorld({ level: 4, seed: q.get('seed') ?? 'sky' })
  const rng = new Rng(hashString(w.meta.seed))
  const p = generateTerrain(level, rng.fork('terrain'), w.rules)
  refreshWater(p)
  computeClimateNormals(p, w.rules, rng.fork('climate'))
  routeRivers(p)
  assignBiomes(p)
  w.planet = p
  for (let c = 0; c < p.grid.count; c++) {
    p.temp[c] = p.tempMean[c]!
    p.rain[c] = p.precip[c]! / 4
    p.moisture[c] = Math.min(1, p.precip[c]! / 2000)
  }
  if (num('hazards', 1)) {
    const g = getGrid(level), at = (lat: number, lon: number, want: (c: number) => boolean): number => {
      let best = 0, bd = 9
      for (let c = 0; c < g.count; c++) if (want(c)) { const d = Math.hypot(g.lat[c]! - lat * rad, Math.sin((g.lon[c]! - lon * rad) / 2) * 2); if (d < bd) { bd = d; best = c } }
      return best
    }
    const az = num('haz', num('az', 0)), wet = (c: number): boolean => p.water[c]! > 0, dry = (c: number): boolean => p.water[c] === 0
    const add = (kind: HazardKind, cell: number, rings: number, severity: number): void => { w.hazards.create((id) => ({ id, kind, cell, cells: cellsWithin(g, cell, rings), startTick: 0, endTick: 9e9, severity, eventId: 0, name: '' })) }
    add('hurricane', at(16, az - 14, wet), 6, 0.9)
    add('storm', at(-38, az + 12, wet), 5, 0.6)
    add('eruption', at(8, az + 12, dry), 2, 0.8)
    add('wildfire', at(38, az + 6, dry), 3, 0.7)
    p.pollution.fill(0)
    for (const c of cellsWithin(g, at(-8, az - 30, dry), 5)) p.pollution[c] = 0.7
  }
  w.climate.aerosol = num('aerosol', 0)
  return w
}

/** Coloured cells, enough to judge the sky against land and sea. */
function plainPlanet(w: World): SceneLayer {
  return {
    name: 'plain',
    init(scene) {
      const p = w.planet, g = p.grid, geo = new THREE.BufferGeometry(), pos = g.pos.slice(), col = new Float32Array(pos.length), c3 = new THREE.Color()
      const tints = [0x0a2a42, 0x12465c, 0x1a4a5c, 0xdfe6ea, 0x84846e, 0x2f4a30, 0x3c5a30, 0x2c5232, 0x7d8646, 0x857a4c, 0x9a8a4c, 0x23491f, 0xb89a68, 0x46603c, 0x77716a]
      for (let c = 0; c < g.count; c++) {
        c3.setHex(tints[p.biome[c]!]!).toArray(col, c * 3)
        const r = 1 + (Math.max(0, p.elevation[c]! - p.seaLevel) * 6) / (p.radiusKm * 1000)
        for (let k = 0; k < 3; k++) pos[c * 3 + k]! *= r
      }
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3))
      geo.setIndex(new THREE.BufferAttribute(g.triangles, 1))
      geo.computeVertexNormals()
      scene.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 })))
    },
    setWorld() {}, update() {}, dispose() {},
  }
}

const world = makeWorld()
const canvas = document.createElement('canvas')
canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;display:block'
document.body.append(canvas)
const renderer = new THREE.WebGLRenderer({ canvas })
renderer.setSize(innerWidth, innerHeight, false)
renderer.toneMapping = THREE.ACESFilmicToneMapping
const scene = new THREE.Scene()
scene.background = new THREE.Color(0x000000)
const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.01, 100)
const az = num('az', 0) * rad, el = num('el', 15) * rad, dist = num('dist', 3.2), saz = num('saz', num('az', 0) + 40) * rad, sel = num('sel', 12) * rad
camera.position.set(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)).multiplyScalar(dist)
camera.lookAt(0, 0, 0)
const looking = q.get('look')
camera.rotateY(num('yaw', 0) * rad)
camera.rotateX(num('pitch', 0) * rad)
const ctx: ViewContext = {
  renderer, quality: (q.get('quality') as ViewContext['quality']) ?? 'high', sun: new THREE.Vector3(Math.cos(sel) * Math.cos(saz), Math.sin(sel), Math.cos(sel) * Math.sin(saz)), sunColor: new THREE.Color(0xfff4e6),
  hour: 12, seasonPhase: 1, time: num('time', 0), weather: { rain: 0, snow: 0, fog: 0, wind: 0, cloud: 0, storm: 0, smoke: 0, ash: 0 }, reducedMotion: false,
}
const layers = [q.get('ground') === 'plain' ? plainPlanet(world) : createGlobePlanet(), createGlobeSky()]
for (const l of layers) { l.init(scene, camera, ctx); l.setWorld(world, 1) }
const composer = new EffectComposer(renderer)
composer.addPass(new RenderPass(scene, camera))
composer.addPass(new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.35, 0.6, 1.0))
composer.addPass(new OutputPass())
let frames = 0
renderer.info.autoReset = false
renderer.setAnimationLoop(() => {
  renderer.info.reset()
  ctx.time += 0.016
  for (const l of layers) l.update(0.016, ctx, getState())
  if (looking) camera.lookAt(looking === 'sun' ? ctx.sun.clone().multiplyScalar(20) : scene.getObjectByName('sky:moon')!.position)
  composer.render()
  if (++frames === 3) {
    Object.assign(window, { __INFO__: { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, textures: renderer.info.memory.textures }, __READY__: true })
    renderer.setAnimationLoop(null)
  }
})
