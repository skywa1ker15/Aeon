/** One scene with its camera, context and layers. A layer that throws is reported and dropped; the others carry on. */
import * as THREE from 'three'
import type { World } from '../../../sim/types.ts'
import type { AppState } from '../../state/store.ts'
import type { Place, SceneLayer, SurfaceLayer, ViewContext } from '../types.ts'

export type LayerLoader = readonly [name: string, load: () => Promise<SceneLayer>]
export type Pick = NonNullable<ReturnType<NonNullable<SceneLayer['pick']>>>
interface Slot { name: string; layer: SceneLayer; objects: THREE.Object3D[]; strikes: number; struckAt: number }

/** A layer that fails this often in quick succession is dropped. */
const STRIKES = 3, FORGIVE_MS = 10_000

export class Stage {
  readonly scene = new THREE.Scene()
  readonly camera: THREE.PerspectiveCamera
  readonly ctx: ViewContext
  readonly status: Record<string, 'ready' | 'failed'>
  private slots: Slot[] = []
  private world: World | null = null
  private rev = -1
  private place: Place | null = null
  private lights: { sun: THREE.DirectionalLight; sky: THREE.HemisphereLight } | null = null

  constructor(name: string, camera: THREE.PerspectiveCamera, ctx: ViewContext, status: Record<string, 'ready' | 'failed'>) {
    this.scene.name = name
    this.camera = camera
    this.ctx = ctx
    this.status = status
  }
  get loaded(): boolean { return this.slots.length > 0 }
  /** Steps that build the stage, one layer each, so that a frame can be drawn between them. */
  build(loaders: readonly LayerLoader[], alive: () => boolean): (() => void | Promise<void>)[] {
    const pending = loaders.map(([name, load]) => ({ name, promise: load().catch((e: unknown) => { this.fail(name, 'load', e); return null }) }))
    // All modules first: some change shared shader code when they load.
    return [async () => { await Promise.all(pending.map((x) => x.promise)) }, ...pending.map(({ name, promise }) => async () => {
      const layer = await promise
      if (!layer) return
      if (!alive()) { layer.dispose(); return }
      this.add(name, layer)
    }), () => this.light()]
  }
  private add(name: string, layer: SceneLayer): void {
    const before = new Set(this.scene.children)
    const slot: Slot = { name, layer, objects: [], strikes: 0, struckAt: 0 }
    const ok = this.guard(slot, 'init', () => {
      layer.init(this.scene, this.camera, this.ctx)
      if (this.world) layer.setWorld(this.world, this.rev)
      if (this.place) (layer as Partial<SurfaceLayer>).setPlace?.(this.place)
    })
    slot.objects = this.scene.children.filter((o) => !before.has(o))
    if (ok) { this.slots.push(slot); this.status[name] = 'ready' } else this.drop(slot)
  }
  /** Sky layers own the light. Without one the scene still has to be visible. */
  private light(): void {
    let lit = false
    this.scene.traverse((o) => { lit ||= (o as THREE.Light).isLight === true })
    if (lit) return
    this.lights = { sun: new THREE.DirectionalLight(0xffffff, 3), sky: new THREE.HemisphereLight(0xbfd4e6, 0x5a5040, 0.9) }
    this.scene.add(this.lights.sun, this.lights.sky)
  }
  /** Skips layers when they already hold this revision. */
  setWorld(world: World, rev: number): void {
    if (world === this.world && rev === this.rev) return
    this.world = world
    this.rev = rev
    for (const s of [...this.slots]) this.guard(s, 'setWorld', () => s.layer.setWorld(world, rev)) || this.strike(s)
  }
  /** One step per layer. */
  setPlace(place: Place): (() => void)[] {
    this.place = place
    return this.slots.map((s) => () => { if (this.slots.includes(s)) this.guard(s, 'setPlace', () => (s.layer as Partial<SurfaceLayer>).setPlace?.(place)) || this.strike(s) })
  }
  update(dt: number, state: AppState): void {
    if (this.lights) {
      const day = THREE.MathUtils.smoothstep(this.ctx.sun.y, -0.1, 0.25)
      this.lights.sun.position.copy(this.ctx.sun).multiplyScalar(300)
      this.lights.sun.color.copy(this.ctx.sunColor)
      this.lights.sun.intensity = 0.15 + 3 * day
      this.lights.sky.intensity = 0.12 + 0.8 * day
    }
    for (let i = this.slots.length - 1; i >= 0; i--) {
      const s = this.slots[i]!
      try { s.layer.update(dt, this.ctx, state) } catch (e) {
        console.error(`[view] ${s.name}.update`, e)
        this.strike(s)
      }
    }
  }
  /** Nearest entity under the pointer over all layers. */
  pick(ray: THREE.Raycaster): Pick | null {
    let best: Pick | null = null
    for (const s of this.slots) {
      if (!s.layer.pick) continue
      try {
        const hit = s.layer.pick(ray)
        if (hit && (!best || hit.distance < best.distance)) best = hit
      } catch (e) { console.error(`[view] ${s.name}.pick`, e); this.strike(s) }
    }
    return best
  }
  clear(): void {
    for (const s of this.slots) this.guard(s, 'dispose', () => s.layer.dispose()), this.scene.remove(...s.objects)
    this.slots = []
    if (this.lights) { this.scene.remove(this.lights.sun, this.lights.sky); this.lights.sun.dispose(); this.lights.sky.dispose(); this.lights = null }
    this.rev = -1
    this.world = null
    this.place = null
  }
  private guard(s: Slot, step: string, run: () => void): boolean {
    try { run(); return true } catch (e) { this.fail(s.name, step, e); return false }
  }
  private fail(name: string, step: string, e: unknown): void { console.error(`[view] ${name}.${step}`, e); if (step === 'load' || step === 'init') this.status[name] = 'failed' }
  private strike(s: Slot): void {
    const now = performance.now()
    s.strikes = now - s.struckAt < FORGIVE_MS ? s.strikes + 1 : 1
    s.struckAt = now
    if (s.strikes >= STRIKES) this.drop(s)
  }
  private drop(s: Slot): void {
    this.status[s.name] = 'failed'
    this.slots = this.slots.filter((x) => x !== s)
    try { s.layer.dispose() } catch (e) { console.error(`[view] ${s.name}.dispose`, e) }
    if (s.objects.length) this.scene.remove(...s.objects)
  }
}
