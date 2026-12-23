/**
 * Workbench for the whole 3D view: node scripts/shot.mjs "src/web/dev/worldView.html?quality=high" out.png
 * Options: veil=0..1 (the cloud between orbit and ground, alone), state=URL (an encoded world, as saved by the runner), at=largest|ID (settlement to stand in), quality, hour, level (grid), size, surface=1 (start on the ground), years (real engine), reduced=1, layers=temperature|rain|biome|vegetation (that map, with its controls beside it).
 * window.__STORE__ exposes the store so a test can fly, select and follow.
 */
import { createRoot } from 'react-dom/client'
import '../ui/tokens.css'
import '../app.css'
import '../ui/kit.css'
import '../shell/shell.css'
import { bareWorld } from '../../../tests/helpers.ts'
import { actions, getState, setState } from '../state/store.ts'
import type { AppState } from '../state/store.ts'
import type { World } from '../../sim/types.ts'
import * as THREE from 'three'
import { CloudVeil } from '../three/view/veil.ts'
import { LayerControls } from '../shell/Menus.tsx'
import { WorldCanvas } from '../three/WorldCanvas.tsx'
import { currentView } from '../three/WorldView.ts'

const q = new URLSearchParams(location.search)
const num = (k: string, d: number): number => (q.has(k) ? Number(q.get(k)) : d)
const glob = window as unknown as Record<string, unknown>

async function makeWorld(): Promise<World> {
  const state = q.get('state')
  if (state) return (await import('../../sim/persist/codec.ts')).decodeWorld(new Uint8Array(await (await fetch(state)).arrayBuffer()))
  if (q.has('years')) {
    try {
      const [{ createWorld }, { advance }] = await Promise.all([import('../../sim/world.ts'), import('../../sim/engine.ts')])
      const w = createWorld({ id: 'dev', name: 'Workbench', seed: q.get('seed') ?? 'workbench', config: { gridLevel: num('level', 5) } })
      advance(w, num('years', 0) * 4)
      return w
    } catch (e) { console.warn('real world unavailable, using the bare one', e) }
  }
  return bareWorld({ level: num('level', 5), size: num('size', 80), techs: ['fire', 'stone_tools', 'hafting', 'shelter', 'agriculture', 'pottery', 'weaving'] })
}

/** ?veil=0.5 : the cloud alone, a quarter of the screen each for day, low sun, night and full cover. */
function showVeil(amount: number): void {
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%'
  document.body.append(canvas)
  const renderer = new THREE.WebGLRenderer({ canvas }), scene = new THREE.Scene(), veil = new CloudVeil(1), camera = new THREE.Camera(), w = innerWidth / 2, h = innerHeight / 2
  renderer.setSize(innerWidth, innerHeight, false)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.setScissorTest(true)
  scene.background = new THREE.Color(0x40503a)
  scene.add(veil.meshes[0]!)
  ;[[amount, 0.7], [amount, 0.08], [amount, -0.4], [1, 0.7]].forEach(([a, sun], i) => {
    veil.update(a!, 1.4, 0.3, w / h, sun!)
    renderer.setViewport((i % 2) * w, (i >> 1) * h, w, h)
    renderer.setScissor((i % 2) * w, (i >> 1) * h, w, h)
    renderer.render(scene, camera)
  })
  glob['__READY__'] = glob['__SCENE_READY__'] = true
}
if (q.has('veil')) { showVeil(num('veil', 0.5)); await new Promise(() => {}) }

const world = await makeWorld()
function home() {
  const live = world.settlements.filter((s) => s.endedTick < 0), at = q.get('at')
  return (at === 'largest' ? live.reduce((a, b) => (b.population > a.population ? b : a)) : live.find((s) => s.id === Number(at))) ?? live[0]!
}
actions.setWorld(world, 'live')
setState({ quality: (q.get('quality') as AppState['quality']) ?? 'high', hour: num('hour', 10), reducedMotion: q.has('reduced') })
if (q.has('layers')) actions.overlay({ climate: q.get('layers') as AppState['overlays']['climate'] })
if (q.has('surface')) setState({ camera: { level: 'surface', cell: num('cell', home().cell) } })
Object.assign(glob, { __STORE__: { getState, setState, actions }, __VIEW__: currentView })
createRoot(document.getElementById('root')!).render(<div style={{ position: 'fixed', inset: 0 }}><WorldCanvas />{q.has('layers') && <div className="sh-pop-panel" style={{ right: 12, top: 12 }}><LayerControls /></div>}</div>)
const wait = setInterval(() => {
  if (!glob['__SCENE_READY__']) return
  clearInterval(wait)
  setTimeout(() => { glob['__INFO__'] = glob['__AEON_VIEW__']; glob['__READY__'] = true }, 1400)
}, 100)
