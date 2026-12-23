/** Owns the renderer, both scenes, the camera, the frame loop, picking and the dive between scales. */
import * as THREE from 'three'
import { hashArray } from './globe/overlayShared.ts'
import { SETTLEMENT_KINDS } from '../../sim/constants.ts'
import { eachNeighbor, nearestCell } from '../../sim/core/grid.ts'
import type { World } from '../../sim/types.ts'
import { hearWeather } from '../audio/bridge.ts'
import { actions, getState, setState } from '../state/store.ts'
import type { AppState, Selection } from '../state/store.ts'
import { armiesAt, armySignature } from './surface/armyCamp.ts'
import { DIVE_ALTITUDE, ease, GlobeRig, MAX_ALTITUDE, RISE_DISTANCE, sphereHit, SurfaceRig } from './camera.ts'
import { Film, TONE_MAPPING } from './post.ts'
import type { Place, Quality, ViewContext } from './types.ts'
import { detectQuality, Governor } from './view/governor.ts'
import { ViewInput } from './view/input.ts'
import { Stage } from './view/stage.ts'
import type { LayerLoader } from './view/stage.ts'
import { CloudVeil } from './view/veil.ts'
import { calmWeather, declination, globeSun, localHour, LocalWeather, sunTint, surfaceSun, universalHour, wrap24 } from './view/weather.ts'

const GLOBE_LAYERS: readonly LayerLoader[] = [
  ['globePlanet', () => import('./globePlanet.ts').then((m) => m.createGlobePlanet())],
  ['globeSky', () => import('./globeSky.ts').then((m) => m.createGlobeSky())],
  ['globeOverlays', () => import('./globeOverlays.ts').then((m) => m.createGlobeOverlays())],
]
/** Where a person stands on the ground in view. Known once the people layer has loaded. */
let personAt: ((id: number, out: THREE.Vector3) => boolean) | null = null
const SURFACE_LAYERS: readonly LayerLoader[] = [
  ['surfaceTerrain', () => import('./surfaceTerrain.ts').then((m) => m.createSurfaceTerrain())],
  ['surfaceSky', () => import('./surfaceSky.ts').then((m) => m.createSurfaceSky())],
  ['surfaceBuildings', () => import('./surfaceBuildings.ts').then((m) => m.createSurfaceBuildings())],
  ['surfaceFlora', () => import('./surfaceFlora.ts').then((m) => m.createSurfaceFlora())],
  ['surfacePeople', () => import('./surfacePeople.ts').then((m) => { personAt = m.getPersonPosition; return m.createSurfacePeople() })],
  ['surfaceFauna', () => import('./surfaceFauna.ts').then((m) => m.createSurfaceFauna())],
]
/** Real seconds per day on the ground, and how much slower the clock runs in orbit. */
const DAY_SECONDS = 360, ORBIT_SLOWDOWN = 4
/** Idle seconds before the camera starts to drift by itself. */
const IDLE_ORBIT = 14, IDLE_SURFACE = 25
/** The surface scene is freed after this long in orbit. */
const SURFACE_KEEP_MS = 150_000
/** Camera height, distance and time on both sides of the cloud. */
const CLOUD = { orbitAltitude: 0.05, distance: 2300, down: 2.1, up: 1.7, arrive: 3.4, hop: 1.2 }

/** Test and debugging readout, `window.__AEON_VIEW__`. */
export interface ViewStats {
  level: 'globe' | 'surface'; cell: number; settlement: number; fps: number; calls: number; triangles: number
  geometries: number; textures: number; quality: Quality; ratio: number; moving: boolean; street: boolean; layers: Record<string, 'ready' | 'failed'>
}
interface Transit { from: 'globe' | 'surface'; to: 'globe' | 'surface'; cell: number; phase: 'out' | 'hold' | 'in'; t: number; seconds: number; settled: number }
type Job = () => void | Promise<void>

const smooth = THREE.MathUtils.smoothstep
const ray = new THREE.Raycaster(), point = new THREE.Vector3(), dir = new THREE.Vector3()

let current: WorldView | null = null
/** The mounted view, for controls outside the canvas. */
export const currentView = (): WorldView | null => current

export class WorldView {
  /** Set while the canvas is hidden behind another page. */
  paused = false
  readonly stats: ViewStats
  private readonly canvas: HTMLCanvasElement
  private readonly renderer: THREE.WebGLRenderer
  private readonly input: ViewInput
  private readonly orbit = new GlobeRig()
  private readonly local = new SurfaceRig()
  private readonly globe: Stage
  private readonly surface: Stage
  private readonly veil = new CloudVeil(3)
  /** Nothing but cloud, drawn while a stage is being built. */
  private readonly cloud = new THREE.Scene()
  private readonly weather = new LocalWeather()
  private readonly off = new AbortController()
  private readonly resize: ResizeObserver
  private film: Film
  private governor: Governor
  private quality: Quality
  private qualityAsked: AppState['quality']
  private size = { width: 0, height: 0, stale: true }
  private request = 0
  private last = 0
  private lost = false
  private disposed = false
  /** Bumped when layers are thrown away, so late loads are dropped. */
  private epoch = 0
  private jobs: Job[] = []
  private busy = false
  private started = false
  private ready = false
  private settleFrames = 0

  private level: 'globe' | 'surface' = 'globe'
  private world: World | null = null
  private worldId = ''
  private rev = -1
  private cell = 0
  private place: Place | null = null
  private placeKey = 0
  private placeCheckedAt = 0
  private placeRev = -1
  private leftSurfaceAt = 0
  private transit: Transit | null = null
  private wish: { cell: number; level: 'globe' | 'surface' } | null = null
  private followed: Selection | null = null
  private followCell = -1
  /** The visitor has moved the camera away from whom they follow. It stays there until they go back. */
  private loose = false

  /** Hours at lon 0. */
  private universal = 10
  private hourWritten = -1
  private hourWrittenAt = 0
  private cameraWrittenAt = 0
  /** Hours still to slip in during a flight, so that arrivals see daylight. */
  private slip = 0
  private hoverAt = 0

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    const s = getState()
    this.qualityAsked = s.quality
    this.quality = s.quality === 'auto' ? detectQuality() : s.quality
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: this.quality === 'low', alpha: false, stencil: false, powerPreference: 'high-performance' })
    this.renderer.toneMapping = TONE_MAPPING
    this.renderer.info.autoReset = false
    this.governor = this.newGovernor()
    this.applyQuality()
    this.film = new Film(this.renderer, this.quality)
    this.stats = { level: 'globe', cell: 0, settlement: 0, fps: 0, calls: 0, triangles: 0, geometries: 0, textures: 0, quality: this.quality, ratio: 1, moving: false, street: false, layers: {} }
    const context = (): ViewContext => ({
      renderer: this.renderer, quality: this.quality, sun: new THREE.Vector3(1, 0.4, 0.3).normalize(), sunColor: new THREE.Color(0xfff3e2), hour: 10, seasonPhase: 0.5, time: 0, weather: calmWeather(), reducedMotion: s.reducedMotion,
    })
    this.globe = new Stage('globe', this.orbit.camera, context(), this.stats.layers)
    this.surface = new Stage('surface', this.local.camera, context(), this.stats.layers)
    this.surface.ctx.weather = this.globe.ctx.weather
    this.globe.scene.background = new THREE.Color(0x020305)
    this.surface.scene.background = new THREE.Color(0x9fb4c0)
    this.globe.scene.add(this.veil.meshes[0]!)
    this.surface.scene.add(this.veil.meshes[1]!)
    this.cloud.add(this.veil.meshes[2]!)

    this.input = new ViewInput(canvas)
    this.input.onClick = this.click
    this.input.onDouble = this.doubleClick
    this.input.onKey = this.key
    this.resize = new ResizeObserver(() => { this.size.stale = true })
    this.resize.observe(canvas)
    const o = { signal: this.off.signal }
    document.addEventListener('visibilitychange', () => { this.last = 0 }, o)
    // Everything is freed while the context is gone, when that costs nothing, and built again when it returns.
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; this.clear() }, o)
    canvas.addEventListener('webglcontextrestored', () => { this.lost = false; this.rebuild() }, o)
    ;(window as unknown as Record<string, unknown>)['__AEON_VIEW__'] = this.stats
    current = this
    this.request = requestAnimationFrame(this.frame)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    hearWeather(null)
    this.epoch++
    cancelAnimationFrame(this.request)
    this.off.abort()
    this.resize.disconnect()
    this.input.dispose()
    this.globe.clear()
    this.surface.clear()
    this.veil.dispose()
    this.film.dispose()
    this.renderer.dispose()
    this.renderer.forceContextLoss()
    if (current === this) current = null
    const w = window as unknown as Record<string, unknown>
    if (w['__AEON_VIEW__'] === this.stats) { delete w['__AEON_VIEW__']; delete w['__SCENE_READY__'] }
  }

  // ───────── controls for the interface

  /** Below 1 moves closer. */
  zoomBy(factor: number): void { if (this.level === 'globe') this.orbit.zoomBy(factor); else this.local.zoomBy(factor) }
  /** Leaves the ground, or shows the whole planet when already in orbit. */
  rise(): void {
    if (this.level === 'surface') this.begin('globe', this.cell)
    else if (!this.transit) this.orbit.fly(this.orbit.focus, this.farAltitude(), 1.6, ease.inOut, 0)
  }
  /** Stand on the ground at eye height, or step back out. Only on the surface. */
  toggleStreet(on?: boolean): void { if (this.level === 'surface' && !this.transit) this.local.enterStreet(on) }

  // ───────── frame

  private readonly frame = (now: number): void => {
    if (this.disposed) return
    this.request = requestAnimationFrame(this.frame)
    if (this.lost || this.paused || document.hidden) { this.last = 0; return }
    if (this.size.stale) this.measure()
    if (this.size.width === 0 || this.size.height === 0) { this.last = 0; return }
    const gap = this.last === 0 ? 16 : now - this.last
    this.last = now
    // Flights keep real time on slow machines; layers get smaller steps.
    const dt = Math.min(0.1, gap / 1000), flightDt = Math.min(0.3, gap / 1000), state = getState()
    this.syncQuality(state)
    if (!state.world) return
    this.syncWorld(state.world, state.rev)
    if (!this.started) this.start(state)
    this.runJobs()
    this.input.begin(flightDt)
    this.syncRequests(state)
    this.advanceTransit(flightDt)
    this.moveCamera(flightDt, state)
    this.advanceClock(dt, now, state)
    this.hover(now)
    this.input.end()

    const stage = this.level === 'globe' ? this.globe : this.surface
    this.renderer.info.reset()
    const covered = this.transit?.phase === 'hold' ? this.transit.settled === 0 : !this.ready && (this.busy || this.jobs.length > 0)
    if (!covered) stage.update(dt, state)
    const exposure = this.exposure(stage), k = this.transit?.phase === 'hold' || !this.ready ? 1 : 1 - Math.exp(-1.6 * dt)
    this.renderer.toneMappingExposure += (exposure - this.renderer.toneMappingExposure) * k
    this.film.bloom = this.level === 'globe' ? 0.13 : 0.16
    this.film.render(covered ? this.cloud : stage.scene, stage.camera)
    this.report(gap, now)
    if (!this.ready && !this.busy && this.jobs.length === 0 && this.transit?.phase !== 'hold' && ++this.settleFrames > 1) {
      this.ready = true
      ;(window as unknown as Record<string, unknown>)['__SCENE_READY__'] = true
      this.canvas.dispatchEvent(new Event('sceneready'))
      if (this.level === 'globe' && !state.reducedMotion && !this.transit) this.orbit.fly(this.orbit.focus, this.farAltitude(), 4.5, ease.out)
    }
    if (!this.surface.loaded || this.level === 'surface' || this.transit || now - this.leftSurfaceAt < SURFACE_KEEP_MS) return
    this.surface.clear()
    this.place = null
    this.placeKey = 0
  }

  /** Follows the sky's wish and opens up further in the dark, as an eye does, so that nights and downpours stay readable. */
  private exposure(stage: Stage): number {
    const wish = Number(stage.scene.userData['exposure'] ?? 1), base = wish > 0 ? wish : 1
    if (stage !== this.surface) return base
    const { sun, weather: w } = stage.ctx, night = 1 - smooth(sun.y, -0.14, 0.06), gloom = w.cloud * Math.max(w.rain, w.snow, w.storm)
    // Moonlight needs little help, an overcast night much.
    const sky = stage.scene.userData['sky'] as { light: THREE.Color; lightDir: THREE.Vector3 } | undefined
    const moon = sky ? smooth(sky.light.g * Math.max(0, sky.lightDir.y), 0, 0.2) : 0
    return base * (1 + (0.6 - 0.4 * moon) * night) * (1 + 0.3 * gloom)
  }
  private report(gap: number, now: number): void {
    const s = this.stats, i = this.renderer.info
    s.level = this.level
    s.cell = this.cell
    s.settlement = this.level === 'surface' ? (this.place?.settlementId ?? 0) : 0
    s.fps += (1000 / Math.max(1, gap) - s.fps) * (s.fps === 0 ? 1 : 0.05)
    s.calls = i.render.calls
    s.triangles = i.render.triangles
    s.geometries = i.memory.geometries
    s.textures = i.memory.textures
    s.ratio = this.governor.ratio
    s.moving = this.transit !== null || (this.level === 'globe' ? this.orbit : this.local).flying
    s.street = this.local.street
    if (this.busy || this.jobs.length > 0 || this.transit) { this.governor.rest(); return }
    const verdict = this.governor.sample(gap, now)
    if (verdict === 'resize') { this.renderer.setPixelRatio(this.governor.ratio); this.size.stale = true }
    else if (verdict === 'starved' && this.qualityAsked === 'auto' && this.quality !== 'low') this.changeQuality(this.quality === 'high' ? 'medium' : 'low')
  }

  private measure(): void {
    const box = this.canvas.parentElement ?? this.canvas, width = Math.round(box.clientWidth), height = Math.round(box.clientHeight)
    this.size = { width, height, stale: false }
    if (width === 0 || height === 0) return
    this.renderer.setPixelRatio(this.governor.ratio)
    this.renderer.setSize(width, height, false)
    this.film.setSize(this.canvas.width, this.canvas.height)
    for (const c of [this.orbit.camera, this.local.camera]) { c.aspect = width / height; c.updateProjectionMatrix() }
  }

  // ───────── quality

  private newGovernor(): Governor {
    const best = Math.min(this.quality === 'low' ? 1.25 : 2, devicePixelRatio || 1)
    return new Governor(best, this.qualityAsked === 'auto' ? Math.min(0.65, best) : Math.min(1, best))
  }
  private applyQuality(): void {
    this.renderer.shadowMap.enabled = this.quality !== 'low'
    this.renderer.setPixelRatio(this.governor.ratio)
  }
  private syncQuality(state: AppState): void {
    if (state.quality === this.qualityAsked) return
    this.qualityAsked = state.quality
    this.changeQuality(state.quality === 'auto' ? detectQuality() : state.quality)
  }
  private changeQuality(to: Quality): void {
    const same = to === this.quality
    this.quality = this.stats.quality = this.globe.ctx.quality = this.surface.ctx.quality = to
    this.governor = this.newGovernor()
    this.applyQuality()
    this.size.stale = true
    if (!same) this.rebuild()
  }
  private clear(): void {
    this.epoch++
    this.jobs = []
    this.busy = false
    this.film.dispose()
    this.globe.clear()
    this.surface.clear()
    this.place = null
    this.placeKey = 0
  }
  /** Throws away everything on the graphics card and builds it again in place. */
  private rebuild(): void {
    this.clear()
    this.film = new Film(this.renderer, this.quality)
    this.measure()
    if (!this.started) return
    this.transit = { from: 'globe', to: this.level, cell: this.cell, phase: 'hold', t: 0, seconds: 1.6, settled: 0 }
    this.queueLevel(this.level, this.cell)
  }

  // ───────── world

  private syncWorld(world: World, rev: number): void {
    if (world === this.world && rev === this.rev) return
    const other = this.worldId !== '' && this.worldId !== world.meta.id
    this.world = world
    this.rev = rev
    this.worldId = world.meta.id
    if (this.cell >= world.planet.grid.count) this.cell = 0
    if (!this.started) return
    if (other) {
      // Another planet: the old ground means nothing here.
      this.place = null
      this.placeKey = 0
      this.cell = this.homeCell(world)
      if (this.level === 'surface') this.begin('globe', this.cell)
      else this.orbit.fly(this.cellDir(this.cell, dir), this.farAltitude(), 1.8)
    }
    if (this.level === 'globe') this.globe.setWorld(world, rev)
    else if (!other) this.surface.setWorld(world, rev)
  }
  /** Largest inhabited place, or the first land cell. */
  private homeCell(world: World): number {
    let best: { cell: number; population: number } | null = null
    for (const s of world.settlements.all()) if (s.endedTick < 0 && (!best || s.population > best.population)) best = s
    return best ? best.cell : Math.max(0, world.planet.water.indexOf(0))
  }
  private start(state: AppState): void {
    this.started = true
    const world = state.world!, c = state.camera, known = c.cell > 0 && c.cell < world.planet.grid.count
    this.cell = known ? c.cell : this.homeCell(world)
    this.cellDir(this.cell, dir)
    this.universal = universalHour(state.hour, world.planet.grid.lon[this.cell]!)
    this.hourWritten = state.hour
    this.orbit.jump(dir, this.farAltitude() * 1.35)
    this.enter(c.level === 'surface' && known ? 'surface' : 'globe')
    this.queueLevel(this.level, this.cell)
    if (this.level === 'surface') this.transit = { from: 'globe', to: 'surface', cell: this.cell, phase: 'hold', t: 0, seconds: 1.6, settled: 0 }
    else if (state.reducedMotion) this.orbit.jump(dir, this.farAltitude())
  }
  /** The sound follows the weather that is drawn, as long as there is any. */
  private enter(level: 'globe' | 'surface'): void {
    this.level = level
    hearWeather(level === 'surface' ? this.surface.ctx.weather : null)
  }
  private cellDir(cell: number, out: THREE.Vector3): THREE.Vector3 { return out.fromArray(this.world!.planet.grid.pos, cell * 3).normalize() }
  /** Shows the whole planet with room around it, also on a narrow screen. */
  private farAltitude(): number { return Math.min(MAX_ALTITUDE, 2.25 / Math.min(1, (this.size.width / Math.max(1, this.size.height)) * 0.92)) }

  // ───────── building stages, one step per frame

  private runJobs(): void {
    if (this.busy || this.jobs.length === 0) return
    const epoch = this.epoch
    let r: void | Promise<void>
    try { r = this.jobs.shift()!() } catch (e) { console.error('[view] build', e); return }
    if (!r) return
    this.busy = true
    r.catch((e: unknown) => console.error('[view] build', e)).finally(() => { if (epoch === this.epoch) this.busy = false })
  }
  private queueLevel(level: 'globe' | 'surface', cell: number): void {
    const epoch = this.epoch, alive = (): boolean => epoch === this.epoch
    const stage = level === 'globe' ? this.globe : this.surface
    const fresh = !stage.loaded
    this.jobs.push(() => { if (this.world) stage.setWorld(this.world, this.rev) })
    if (level === 'surface') this.jobs.push(() => this.queuePlace(cell))
    if (fresh) this.jobs.push(...stage.build(level === 'globe' ? GLOBE_LAYERS : SURFACE_LAYERS, alive), () => this.warm(stage))
  }
  /** Compiles shaders without blocking, for the target they will be drawn to. */
  private warm(stage: Stage): Promise<void> {
    this.renderer.setRenderTarget(this.film.target)
    const done = this.renderer.compileAsync(stage.scene, stage.camera)
    this.renderer.setRenderTarget(null)
    return Promise.race([done.then(() => {}), new Promise<void>((r) => setTimeout(r, 5000))])
  }
  private async queuePlace(cell: number): Promise<void> {
    const world = this.world!, key = this.placeSignature(world, cell), epoch = this.epoch
    if (this.place?.cell === cell && this.placeKey === key) { this.aimCloud(); return }
    const [{ createTerrainField }, { layoutSettlement }] = await Promise.all([import('./terrainField.ts'), import('./settlementLayout.ts')])
    if (epoch !== this.epoch) return
    const settlementId = this.settlementOn(world, cell)
    const field = createTerrainField(world, cell)
    let layout = null
    if (settlementId > 0 || armiesAt(world, cell).length > 0) try { layout = layoutSettlement(world, settlementId, field) } catch (e) { console.error('[view] settlementLayout', e) }
    const moved = this.place?.cell !== cell
    this.place = { world, cell, settlementId, field, layout }
    this.placeKey = key
    this.placeRev = this.rev
    this.local.setGround(field, layout)
    this.jobs.unshift(...this.surface.setPlace(this.place))
    if (moved || this.transit) this.aimCloud()
  }
  private settlementOn(world: World, cell: number): number {
    const id = world.planet.settlementAt[cell]!
    return id > 0 && (world.settlements.get(id)?.endedTick ?? 0) < 0 ? id : 0
  }
  /** Changes when something you would see on the ground changed. Weather and snow travel through the context instead. */
  private placeSignature(world: World, cell: number): number {
    const p = world.planet, id = this.settlementOn(world, cell), s = world.settlements.get(id)
    let h = hashArray([cell, id, Math.round(p.seaLevel * 2), s ? Math.round(Math.log2(1 + s.population) * 4) : 0, s ? SETTLEMENT_KINDS.indexOf(s.kind) : -1, s?.cultureId ?? 0, s?.besiegedBy ?? 0, armySignature(world, cell)])
    const add = (c: number): void => { h = hashArray([p.elevation[c]!, p.water[c]!, p.biome[c]!, Math.round(p.forest[c]! * 10), Math.round(p.farmed[c]! * 14), Math.round(Math.log2(1 + p.river[c]!) * 2)], h) }
    add(cell)
    eachNeighbor(p.grid, cell, add)
    return s ? hashArray(s.buildings, h) : h
  }

  // ───────── moving between scales

  /** Starts a crossing. Runs again later when one is already under way. */
  private begin(to: 'globe' | 'surface', cell: number): void {
    if (this.transit) { this.wish = { cell, level: to }; return }
    const reduced = getState().reducedMotion
    let seconds = 0.4
    if (this.level === 'globe') {
      this.cellDir(cell, dir)
      if (!reduced) {
        seconds = CLOUD.down + this.orbit.focus.angleTo(dir) * 0.9 + Math.log(Math.max(1, this.orbit.altitude / 0.3)) * 0.35
        this.orbit.fly(dir, CLOUD.orbitAltitude, seconds, ease.into)
      }
      this.seekDaylight(cell)
    } else {
      const up = to === 'globe'
      if (!reduced) {
        seconds = up ? CLOUD.up : CLOUD.hop
        this.local.fly(this.local.target.x, this.local.target.z, up ? CLOUD.distance * 1.15 : Math.max(500, this.local.distance * 1.6), up ? 0.65 : 0.5, 0, seconds, ease.into, false)
      }
      if (!up) this.seekDaylight(cell)
    }
    this.transit = { from: this.level, to, cell, phase: 'out', t: 0, seconds, settled: 0 }
  }
  private advanceTransit(dt: number): void {
    const x = this.transit
    if (!x) {
      if (this.wish) { const w = this.wish; this.wish = null; this.goTo(w.cell, w.level) }
      return
    }
    if (x.phase === 'hold') {
      if (this.busy || this.jobs.length > 0 || ++x.settled < 3) return
      x.phase = 'in'
      x.t = 0
      this.arrive()
      return
    }
    x.t = Math.min(1, x.t + dt / x.seconds)
    if (x.t < 1) return
    if (x.phase === 'in') { this.transit = null; return }
    x.phase = 'hold'
    x.settled = 0
    this.cell = x.cell
    if (this.level === 'surface' && x.to === 'globe') this.leftSurfaceAt = performance.now()
    this.enter(x.to)
    this.queueLevel(x.to, x.cell)
    if (x.to === 'globe') this.orbit.jump(this.cellDir(x.cell, dir), CLOUD.orbitAltitude, this.local.yaw)
    this.writeCamera(performance.now(), true)
  }
  /** Puts the ground camera high in the cloud, looking the way the camera looked before. */
  private aimCloud(): void {
    if (!this.transit || this.transit.phase !== 'hold') return
    const c = this.place?.layout?.center, x = c?.x ?? 0, z = c?.z ?? 0
    if (this.transit.from === 'surface') this.local.jump(x, z, 900, 0.5, this.local.yaw)
    else this.local.jump(x, z, CLOUD.distance, Math.PI / 2 - this.orbit.tilt, this.orbit.heading)
  }
  /** The second half of the move: out of the cloud and into place. */
  private arrive(): void {
    const x = this.transit!, reduced = getState().reducedMotion
    if (x.to === 'globe') {
      if (reduced) this.orbit.jump(this.cellDir(x.cell, dir), 0.6)
      else this.orbit.fly(this.cellDir(x.cell, dir), 0.6, x.seconds = CLOUD.arrive, ease.out, 0)
      return
    }
    const f = this.framing()
    if (reduced) this.local.jump(f.x, f.z, f.distance, f.pitch, this.local.yaw)
    else this.local.fly(f.x, f.z, f.distance, f.pitch, 0.55, x.seconds = CLOUD.arrive, ease.out)
  }
  private veilAmount(): number {
    const x = this.transit
    if (!x) return 0
    return x.phase === 'hold' ? 1 : x.phase === 'out' ? smooth(x.t, 0.42, 0.97) : 1 - smooth(x.t, 0.02, 0.5)
  }

  // ───────── requests from the interface

  private syncRequests(state: AppState): void {
    const f = state.flyTo, world = state.world!
    if (f) {
      setState({ flyTo: null })
      if (f.cell >= 0 && f.cell < world.planet.grid.count) this.goTo(f.cell, f.level)
    }
    const at = this.followTarget(state)
    if (f) this.loose = f.cell !== at
    if (state.follow !== this.followed) {
      const fresh = state.follow !== null && (state.follow.kind !== this.followed?.kind || state.follow.id !== this.followed.id)
      this.followed = state.follow
      this.followCell = at
      if (fresh && !f) this.loose = false
      if (fresh && at >= 0 && !f) this.goTo(at, this.level === 'surface' || state.follow!.kind === 'person' ? 'surface' : 'globe')
    } else if (at >= 0 && at !== this.followCell) {
      this.followCell = at
      if (!this.loose) this.goTo(at, this.transit?.to ?? this.level)
    }
    if (this.level !== 'surface' || this.transit) return
    // The same ground can change under the reader: new houses, felled forest, a rising sea.
    const now = performance.now()
    if (this.placeRev === this.rev || this.busy || this.jobs.length > 0 || now - this.placeCheckedAt < 2500) return
    this.placeCheckedAt = now
    this.placeRev = this.rev
    if (this.placeSignature(world, this.cell) !== this.placeKey) this.jobs.push(() => this.queuePlace(this.cell))
  }
  /** Moves the view to a cell at the wanted scale. */
  private goTo(cell: number, level: 'globe' | 'surface'): void {
    // A drag still gliding must neither fight the flight nor part the camera from whom it follows.
    this.input.stopGlide()
    if (this.transit || level !== this.level || (level === 'surface' && cell !== this.cell)) { this.begin(level, cell); return }
    if (level === 'surface') {
      const f = this.framing()
      this.local.fly(f.x, f.z, f.distance, f.pitch, 0, 1.6, ease.inOut)
      return
    }
    this.cellDir(cell, dir)
    const altitude = Math.min(this.orbit.altitude, 0.75)
    if (getState().reducedMotion) { this.orbit.jump(dir, altitude); return }
    this.orbit.fly(dir, altitude, this.orbit.timeTo(dir))
    this.seekDaylight(cell)
  }
  /** Cell of the followed entity, or -1 when there is none to be found. */
  private followTarget(state: AppState): number {
    const f = state.follow, w = state.world!
    if (!f) return -1
    let id = 0
    if (f.kind === 'person') {
      const row = w.people.row(f.id)
      if (row >= 0 && w.people.isAlive(f.id)) id = w.people.settlement[row]!
      // A soldier is with the army, not at home.
      const army = row >= 0 && id > 0 ? w.armies.get(w.people.army[row]!) : undefined
      if (army) return army.cell
    }
    else if (f.kind === 'settlement') id = f.id
    else if (f.kind === 'civ') id = w.civs.get(f.id)?.capitalId ?? 0
    const s = w.settlements.get(id)
    return s && s.endedTick < 0 ? s.cell : -1
  }
  /** Puts the followed person's place on the ground into `point`. */
  private followedPerson(state: AppState): boolean { return state.follow?.kind === 'person' && personAt?.(state.follow.id, point) === true }
  /** The view a place opens with: the whole settlement, or the followed person at a few steps' distance. */
  private framing(): { x: number; z: number; distance: number; pitch: number } {
    if (this.followedPerson(getState())) return { x: point.x, z: point.z, distance: 17, pitch: 0.2 }
    const l = this.place?.layout, x = l?.center.x ?? 0, z = l?.center.z ?? 0, distance = l ? THREE.MathUtils.clamp(l.radius * 1.3, 48, 720) : 260
    return { x, z, distance, pitch: this.overWoods(x, z, distance, l ? 0.19 : 0.17) }
  }
  /** Raises a view that would otherwise look at a clearing through the crowns of the trees around it. */
  private overWoods(x: number, z: number, distance: number, pitch: number): number {
    const field = this.place?.field
    let woods = 0
    // The ground on the side the eye will be on; an arrival turns the view a little.
    for (let i = 0; field && i < 15; i++) { const a = this.local.yaw - 0.3 + (i % 5) * 0.3, r = distance * (0.62 + 0.18 * Math.floor(i / 5)); woods += field.sample(x + Math.sin(a) * r, z + Math.cos(a) * r).forest / 15 }
    // Tall trees reach some 32 metres; the line of sight clears them from two thirds of the way out.
    return woods < 0.1 ? pitch : Math.max(pitch, Math.min(0.75, Math.asin(Math.min(1, 33 / (0.68 * distance)))))
  }
  /** Lets the clock run on during a flight when the destination lies in the dark. */
  private seekDaylight(cell: number): void {
    const hour = localHour(this.universal, this.world!.planet.grid.lon[cell]!)
    this.slip = hour > 7.2 && hour < 17 ? 0 : wrap24(8 - hour) < wrap24(hour - 16) ? wrap24(8 - hour) : -wrap24(hour - 16)
  }

  // ───────── camera, clock, light

  private moveCamera(dt: number, state: AppState): void {
    const { input, orbit, local } = this, free = this.transit === null || this.transit.phase === 'in'
    if (state.follow && free && input.pan.lengthSq() > 9 && !local.street) this.loose = true
    if (this.level === 'globe') {
      if (this.drifting(state)) orbit.drift((dt * this.pace(state) * Math.PI * 2) / DAY_SECONDS)
      orbit.update(dt, free ? input : null, this.size.height)
      if (!this.transit && orbit.goalAltitude < DIVE_ALTITUDE && !orbit.flying) this.begin('surface', this.diveCell())
      return
    }
    if (free && !this.loose && !local.street && !local.flying && this.followedPerson(state)) local.track(point.x, point.z)
    if (!state.reducedMotion && !this.transit && performance.now() - input.lastActive > IDLE_SURFACE * 1000 && !local.flying && !local.street) local.orbit(dt * 0.012)
    local.update(dt, free ? input : null, this.size.height)
    if (this.transit) return
    if (local.goalDistance > RISE_DISTANCE) this.begin('globe', this.cell)
    else if (local.push.length() > Math.max(260, local.distance * 0.6)) {
      const next = this.neighbourToward(local.push.x, -local.push.y)
      local.push.set(0, 0)
      if (next >= 0) this.begin('surface', next)
    }
  }
  /** Where a dive lands: the nearest inhabited place or army within about two cells of the view, else the cell itself. */
  private diveCell(): number {
    const w = this.world!, g = w.planet.grid, f = this.orbit.focus, reach = Math.cos(2.3 * Math.sqrt((4 * Math.PI) / g.count))
    let best = -1, bd = reach
    const near = (cell: number): void => {
      const d = g.pos[cell * 3]! * f.x + g.pos[cell * 3 + 1]! * f.y + g.pos[cell * 3 + 2]! * f.z
      if (d > bd) { bd = d; best = cell }
    }
    for (const s of w.settlements.all()) if (s.endedTick < 0) near(s.cell)
    for (const a of w.armies.all()) near(a.cell)
    return best >= 0 ? best : nearestCell(g, f.x, f.y, f.z, this.cell)
  }
  private neighbourToward(eastward: number, northward: number): number {
    const g = this.world!.planet.grid, up = this.cellDir(this.cell, dir), north = new THREE.Vector3(0, 1, 0).addScaledVector(up, -up.y).normalize(), east = new THREE.Vector3().crossVectors(north, up)
    const want = east.multiplyScalar(eastward).addScaledVector(north, northward).normalize()
    let best = -1, bd = 0
    eachNeighbor(g, this.cell, (n) => {
      const d = point.fromArray(g.pos, n * 3).sub(up).normalize().dot(want)
      if (d > bd) { bd = d; best = n }
    })
    return best
  }

  /** Nobody is steering: the globe may turn by itself. */
  private drifting(state: AppState): boolean {
    return this.level === 'globe' && !state.reducedMotion && !state.selection && !state.follow && !this.orbit.flying && !this.transit && performance.now() - this.input.lastActive > IDLE_ORBIT * 1000
  }
  /** Speed of the day clock: quicker while history plays, slow in orbit unless the globe is turning. */
  private pace(state: AppState): number {
    const playing = state.playback.playing ? 1 + Math.min(3, Math.log2(1 + state.playback.speed)) : 1
    return this.level === 'globe' && !this.drifting(state) ? playing / ORBIT_SLOWDOWN : playing
  }
  private advanceClock(dt: number, now: number, state: AppState): void {
    const p = this.world!.planet, g = p.grid, still = state.reducedMotion, onGlobe = this.level === 'globe'
    if (onGlobe && !this.transit) this.cell = nearestCell(g, this.orbit.focus.x, this.orbit.focus.y, this.orbit.focus.z, this.cell)
    const lon = onGlobe ? Math.atan2(this.orbit.focus.z, this.orbit.focus.x) : g.lon[this.cell]!
    const lat = onGlobe ? Math.asin(THREE.MathUtils.clamp(this.orbit.focus.y, -1, 1)) : g.lat[this.cell]!
    // Someone else moved the clock.
    if (state.hour !== this.hourWritten) { this.universal = universalHour(state.hour, lon); this.hourWritten = state.hour }
    if (!still) {
      this.universal = wrap24(this.universal + (dt * 24 * this.pace(state)) / DAY_SECONDS)
    }
    if (this.slip !== 0) {
      const step = still ? this.slip : this.slip * Math.min(1, dt * 1.8)
      this.universal = wrap24(this.universal + step)
      this.slip = Math.abs(this.slip) < 0.02 ? 0 : this.slip - step
    }
    const hour = localHour(this.universal, lon), a = this.globe.ctx, b = this.surface.ctx
    // Seasons glide forward even when the world advances in whole ones.
    const season = (this.world!.tick % 4) + 0.5, behind = (((season - a.seasonPhase) % 4) + 4) % 4
    a.seasonPhase = b.seasonPhase = this.ready ? (a.seasonPhase + Math.min(behind, dt * Math.min(0.7, 0.05 + behind * 1.2))) % 4 : season
    const decl = declination(this.world!.rules.axialTilt, a.seasonPhase)
    globeSun(a.sun, this.universal, decl)
    surfaceSun(b.sun, lat, hour, decl)
    sunTint(b.sunColor, b.sun.y)
    a.hour = b.hour = hour
    a.reducedMotion = b.reducedMotion = still
    if (!still) a.time = b.time = a.time + dt
    this.weather.observe(this.world!, this.cell, this.rev)
    this.weather.update(a.weather, dt, a.time, hour)
    this.veil.update(this.veilAmount(), still ? 0 : this.transit?.phase === 'hold' ? 0.16 : 0.34, still ? 0 : dt, this.size.width / this.size.height, b.sun.y)
    if (now - this.hourWrittenAt > 500 && Math.abs(hour - this.hourWritten) > 0.004) {
      this.hourWrittenAt = now
      this.hourWritten = hour
      setState({ hour })
    }
    this.writeCamera(now, false)
  }
  private writeCamera(now: number, force: boolean): void {
    const c = getState().camera
    if ((c.level === this.level && c.cell === this.cell) || (!force && now - this.cameraWrittenAt < 250)) return
    this.cameraWrittenAt = now
    setState({ camera: { level: this.level, cell: this.cell } })
  }

  // ───────── pointing

  private pick(): { selection: Selection; point: THREE.Vector3 } | null {
    const stage = this.level === 'globe' ? this.globe : this.surface
    ray.setFromCamera(this.input.ndc, stage.camera)
    const hit = stage.pick(ray)
    // Marks on the far side of the planet cannot be reached.
    if (hit && this.level === 'globe' && sphereHit(stage.camera, this.input.ndc, point) && hit.distance > point.distanceTo(stage.camera.position) + 0.12) return null
    return hit
  }
  private readonly click = (): void => {
    if (!this.world || this.transit?.phase === 'hold') return
    const hit = this.pick()
    if (hit) { actions.select(hit.selection); return }
    const g = this.world.planet.grid
    if (this.level === 'globe' && sphereHit(this.orbit.camera, this.input.ndc, point)) actions.select({ kind: 'cell', id: nearestCell(g, point.x, point.y, point.z, this.cell) })
    else if (getState().selection) actions.select(null)
    else if (this.level === 'surface') actions.select({ kind: 'cell', id: this.cell })
  }
  private readonly doubleClick = (): void => {
    if (!this.world || this.transit) return
    const hit = this.pick()
    if (this.level === 'globe') {
      const id = hit?.selection.kind === 'settlement' ? hit.selection.id : 0, s = this.world.settlements.get(id)
      if (s) this.begin('surface', s.cell)
      else if (sphereHit(this.orbit.camera, this.input.ndc, point)) this.orbit.fly(point.normalize(), Math.max(DIVE_ALTITUDE * 1.4, this.orbit.altitude * 0.45), 1.1)
    } else if (!this.local.street && this.local.hit(this.input.ndc, point)) this.local.fly(point.x, point.z, Math.max(18, this.local.distance * 0.5), this.local.pitch, 0, 1.1, ease.inOut)
  }
  private readonly key = (code: string): boolean => {
    if (this.transit) return false
    if (code === 'Enter') { if (this.level === 'globe') this.begin('surface', this.diveCell()); else this.local.enterStreet(true); return true }
    if (code === 'KeyV' && this.level === 'surface') { this.local.enterStreet(); return true }
    if (code === 'Escape' && this.local.street && this.level === 'surface') { this.local.enterStreet(false); return true }
    if (code === 'Home') { this.rise(); return true }
    return false
  }
  private hover(now: number): void {
    const { input } = this
    const want = input.drag === 'pan' || input.drag === 'turn' ? 'grabbing' : null
    if (want) { this.canvas.style.cursor = want; return }
    if (!input.hovering || !input.moved || this.transit || now - this.hoverAt < 80) return
    this.hoverAt = now
    input.moved = false
    this.canvas.style.cursor = this.pick() ? 'pointer' : 'grab'
  }
}
