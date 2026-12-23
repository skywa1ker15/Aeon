/**
 * Workbench for the flat map: src/web/dev/mapView.html?do=<steps>
 * Steps are separated by "|": click:<button text>, select:<option text>@<select index>, hover:<x>,<y>, tap:<x>,<y>, key:<key>, wheel:<x>,<y>,<delta>.
 * window.__STEP__(text) runs one more step. Options: seed, level, real=1 (world made by the engine), years.
 */
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/instrument-sans/index.css'
import '../ui/tokens.css'
import '../app.css'
import { actions } from '../state/store.ts'
import { MapView } from '../panels/MapView.tsx'
import { buildLayer, LAYER_GROUPS } from '../panels/map/layers.ts'
import { MapStage } from '../panels/map/stage.ts'
import { populatedWorld } from './mapViewWorld.ts'

const q = new URLSearchParams(location.search)
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const level = Number(q.get('level') ?? 6), seed = q.get('seed') ?? 'workbench'

async function makeWorld() {
  if (!q.has('real')) return populatedWorld(seed, level)
  const [{ createWorld }, { advance }] = await Promise.all([import('../../sim/world.ts'), import('../../sim/engine.ts')])
  const w = createWorld({ id: 'dev', name: 'Workbench', seed, config: { gridLevel: level } })
  advance(w, Number(q.get('years') ?? 0) * 4)
  return w
}

async function step(text: string): Promise<void> {
  const [verb, arg = ''] = [text.slice(0, text.indexOf(':')), text.slice(text.indexOf(':') + 1)]
  const host = document.querySelector<HTMLElement>('.mv-host')!, box = host.getBoundingClientRect()
  const [x = 0, y = 0, d = 0] = arg.split(',').map(Number)
  const at = { clientX: box.left + x, clientY: box.top + y, bubbles: true, pointerId: 1, pointerType: 'mouse' }
  if (verb === 'click') [...document.querySelectorAll('button')].find((b) => b.textContent!.trim() === arg)!.click()
  if (verb === 'mark') [...document.querySelectorAll('label')].find((b) => b.textContent!.includes(arg))!.click()
  if (verb === 'select') {
    const [name, index] = arg.split('@'), el = document.querySelectorAll('select')[Number(index ?? 0)]!
    const value = [...el.options].find((o) => o.text.startsWith(name!))!.value
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }
  if (verb === 'hover' || verb === 'tap') host.dispatchEvent(new PointerEvent('pointermove', at))
  if (verb === 'tap') { host.setPointerCapture = () => {}; host.dispatchEvent(new PointerEvent('pointerdown', at)); host.dispatchEvent(new PointerEvent('pointerup', at)) }
  if (verb === 'key') { host.focus(); host.dispatchEvent(new KeyboardEvent('keydown', { key: arg, bubbles: true })) }
  if (verb === 'wheel') host.dispatchEvent(new WheelEvent('wheel', { ...at, deltaY: d, cancelable: true }))
  if (verb === 'scroll') document.querySelector(arg)!.scrollTop = 1e6
  await wait(450)
}

const world = await makeWorld()
actions.setWorld(world, 'live')
document.getElementById('root')!.style.height = '100%'
createRoot(document.getElementById('root')!).render(<MapView />)
await document.fonts.ready
await wait(900)
for (const s of q.get('do')?.split('|') ?? []) await step(s)
if (q.has('time')) {
  // Build and draw times of every layer on a separate stage of the same size.
  const box = document.createElement('div')
  box.style.cssText = 'position:fixed;inset:0;visibility:hidden'
  document.body.append(box)
  const stage = new MapStage(box, { aim() {}, pick() {}, zoom() {}, lost() {} }), out: Record<string, string> = {}
  for (const l of LAYER_GROUPS.flatMap((g) => g.layers)) {
    const t0 = performance.now(), layer = buildLayer(world, l.id, l.variants?.[0]?.id ?? '', () => true), t1 = performance.now()
    stage.setSurface({ world, layer, maps: [], tints: [[0, 0, 0], [0, 0, 0]], hazards: true, focus: 0, detail: 1 })
    const t2 = performance.now()
    await wait(60)
    out[l.id] = `data ${(t1 - t0).toFixed(0)} upload ${(t2 - t1).toFixed(0)} frame ${stage.measure().toFixed(0)}`
  }
  stage.dispose()
  box.remove()
  Object.assign(window, { __INFO__: out })
}
/** Draws n frames of the terrain layer while panning; returns wall milliseconds. */
async function bench(n: number): Promise<number> {
  const box = document.createElement('div')
  box.style.cssText = 'position:fixed;inset:0;visibility:hidden'
  document.body.append(box)
  const stage = new MapStage(box, { aim() {}, pick() {}, zoom() {}, lost() {} }), layer = buildLayer(world, 'terrain', '', () => true)
  stage.setSurface({ world, layer, maps: [], tints: [[0, 0, 0], [0, 0, 0]], hazards: true, focus: 0, detail: 1 })
  await wait(100)
  let sum = 0
  for (let i = 0; i < n; i++) sum += stage.measure()
  stage.dispose()
  box.remove()
  return sum
}
/** Builds every layer n times. */
const layersBench = (n: number): void => { for (let i = 0; i < n; i++) for (const l of LAYER_GROUPS.flatMap((g) => g.layers)) buildLayer(world, l.id, l.variants?.[0]?.id ?? '', () => true) }
Object.assign(window, { __BENCH__: bench, __LAYERS__: layersBench, __STEP__: step, __READY__: true })
