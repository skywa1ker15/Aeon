/** The two canvases of the map with their camera: pan, zoom, pinch, keyboard, hover and click. No React here. */
import { nearestCell } from '../../../sim/core/grid.ts'
import type { World } from '../../../sim/types.ts'
import { GlMap } from './glmap.ts'
import type { Camera, Surface } from './glmap.ts'
import { MAP_HEIGHT, MAP_WIDTH, Marks } from './marks.ts'
import type { Hit, MarkData } from './marks.ts'
import { HALF_HEIGHT, HALF_WIDTH, inverse } from './projection.ts'

/** What the pointer or the keyboard mark is on. Coordinates are CSS pixels inside the stage. */
export interface Aim { cell: number; hit: Hit | null; x: number; y: number; byKey: boolean }
export interface StageEvents {
  aim(a: Aim | null): void
  pick(a: Aim): void
  /** Zoom relative to the whole planet, for the buttons. */
  zoom(z: number): void
  /** The graphics card dropped the map; a new stage is needed. */
  lost(): void
}

export class MapStage {
  private gl: GlMap
  private marks = new Marks()
  private glCanvas = document.createElement('canvas')
  private top = document.createElement('canvas')
  private ctx = this.top.getContext('2d')!
  private world: World | null = null
  /** Centre in map units and zoom relative to the fit; kept through resizing. */
  private x = 0
  private y = 0
  private zoom = 1
  private centre = 0
  private width = 1
  private height = 1
  private dpr = 1
  private frame = 0
  private motion = 0
  private gliding = false
  private stale = true
  private keyboard = false
  /** Cell a narrow first view opens over, -1 = the whole planet. */
  start = -1
  private pointers = new Map<number, { x: number; y: number }>()
  private moved = 0
  private lastCell = 0
  private observer: ResizeObserver
  private abort = new AbortController()
  reducedMotion = false
  maxDpr = 2

  private host: HTMLElement
  private events: StageEvents

  constructor(host: HTMLElement, events: StageEvents) {
    this.host = host
    this.events = events
    this.gl = new GlMap(this.glCanvas)
    this.glCanvas.className = this.top.className = 'mv-canvas'
    for (const c of [this.glCanvas, this.top]) { c.setAttribute('aria-hidden', 'true'); host.append(c) }
    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(host)
    void document.fonts.ready.then(() => { this.marks.forgetText(); this.invalidate() })
    this.listen()
  }

  setSurface(s: Surface): void { this.world = s.world; this.gl.setSurface(s); this.invalidate() }
  setMarks(d: MarkData): void { this.marks.setData(d); this.invalidate() }
  setCentre(centre: number): void { if (centre !== this.centre) { this.centre = centre; this.invalidate() } }
  getView(): { x: number; y: number; zoom: number } { return { x: this.x, y: this.y, zoom: this.zoom } }
  setView(v: { x: number; y: number; zoom: number }): void { this.x = v.x; this.y = v.y; this.zoom = v.zoom; this.clamp(); this.invalidate() }

  private get fit(): number { return Math.min((this.width - 2 * this.margin) / MAP_WIDTH, (this.height - 2 * this.margin) / MAP_HEIGHT) }
  private get margin(): number { return this.width < 600 ? 10 : 44 }
  private get scale(): number { return this.fit * this.zoom }
  /** Closest view: one cell about 90 pixels wide. */
  private get maxZoom(): number { return Math.max(4, 90 / (this.fit * Math.sqrt((4 * Math.PI) / (this.world?.planet.grid.count ?? 40962)))) }

  private resize(): void {
    const r = this.host.getBoundingClientRect()
    if (r.width < 2 || r.height < 2) return
    const first = this.width === 1
    this.width = r.width; this.height = r.height
    this.dpr = Math.min(this.maxDpr, window.devicePixelRatio || 1)
    for (const c of [this.glCanvas, this.top]) { c.width = Math.round(r.width * this.dpr); c.height = Math.round(r.height * this.dpr) }
    if (first && this.start >= 0 && r.width < 600 && this.world) {
      // A tall, narrow stage starts closer, over the people, so the planet is not a thin strip.
      this.zoom = Math.max(1, Math.min(2, (0.9 * r.height) / MAP_HEIGHT / this.fit))
      this.x = this.marks.position(this.start, this.centre)[0]
    }
    this.clamp()
    this.invalidate()
  }

  private clamp(): void {
    this.zoom = Math.max(1, Math.min(this.maxZoom, this.zoom))
    const s = this.scale
    const mx = Math.max(0, HALF_WIDTH - (this.width / 2 - this.margin) / s), my = Math.max(0, HALF_HEIGHT - (this.height / 2 - this.margin) / s)
    this.x = Math.max(-mx, Math.min(mx, this.x))
    this.y = Math.max(-my, Math.min(my, this.y))
  }

  invalidate(): void {
    this.stale = true
    this.frame ||= requestAnimationFrame(() => { this.frame = 0; this.render() })
  }
  private render(): void {
    if (!this.stale || !this.world || this.width === 1) return
    this.stale = false
    const cam: Camera = { x: this.x, y: this.y, scale: this.scale * this.dpr, centre: this.centre }
    this.gl.draw(cam, this.dpr)
    this.marks.draw(this.ctx, cam, this.width, this.height, this.dpr, this.fit * this.dpr, this.keyboard)
    this.events.zoom(this.zoom)
    // The keyboard mark stays in the middle, so what it points at changes with the view, but not while gliding.
    if (this.keyboard) this.events.aim(this.gliding ? null : this.aimCentre())
  }
  /** Milliseconds for one complete frame including the graphics card. */
  measure(): number { const t = performance.now(); this.stale = true; this.render(); this.gl.finish(); return performance.now() - t }

  /** Zooms keeping the point under (px, py) in place. */
  zoomAt(factor: number, px = this.width / 2, py = this.height / 2): void {
    const before = this.scale, dx = px - this.width / 2, dy = this.height / 2 - py
    this.zoom = Math.max(1, Math.min(this.maxZoom, this.zoom * factor))
    this.x += dx / before - dx / this.scale
    this.y += dy / before - dy / this.scale
    this.clamp()
    this.invalidate()
  }
  private pan(dx: number, dy: number): void { this.x -= dx / this.scale; this.y += dy / this.scale; this.clamp(); this.invalidate() }

  /** Moves the camera, gliding unless motion is reduced. */
  private glide(to: { x: number; y: number; zoom: number }): void {
    this.halt()
    if (this.reducedMotion) { this.setView(to); return }
    const from = this.getView(), start = performance.now()
    this.gliding = true
    const step = (now: number): void => {
      const t = Math.min(1, (now - start) / 420), e = 1 - (1 - t) ** 3
      this.gliding = t < 1
      this.setView({ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, zoom: from.zoom * (to.zoom / from.zoom) ** e })
      if (t < 1) this.motion = requestAnimationFrame(step)
    }
    this.motion = requestAnimationFrame(step)
  }
  private halt(): void { cancelAnimationFrame(this.motion); this.gliding = false }
  zoomBy(factor: number): void { this.glide({ x: this.x, y: this.y, zoom: Math.max(1, Math.min(this.maxZoom, this.zoom * factor)) }) }
  home(): void { this.glide({ x: 0, y: 0, zoom: 1 }) }
  /** Fits a group of cells into view, leaving out the farthest few when they are scattered over the planet. */
  frameCells(cells: number[]): void {
    if (cells.length === 0) return
    const at = cells.map((c) => this.marks.position(c, this.centre))
    const middle = (k: 0 | 1): number => { const v = at.map((p) => p[k]).sort((a, b) => a - b); return v[v.length >> 1]! }
    const mx = middle(0), my = middle(1)
    const near = at.sort((a, b) => Math.hypot(a[0] - mx, a[1] - my) - Math.hypot(b[0] - mx, b[1] - my)).slice(0, Math.ceil(at.length * 0.9))
    const xs = near.map((p) => p[0]), ys = near.map((p) => p[1])
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys)
    const zoom = Math.min((0.7 * this.width) / Math.max(0.12, x1 - x0), (0.7 * this.height) / Math.max(0.12, y1 - y0)) / this.fit
    this.glide({ x: (x0 + x1) / 2, y: (y0 + y1) / 2, zoom: Math.max(1, Math.min(this.maxZoom, zoom)) })
  }
  /** Brings a cell to the middle, at least at the given zoom. */
  focus(cell: number, zoom = 3): void {
    const [x, y] = this.marks.position(cell, this.centre)
    this.glide({ x, y, zoom: Math.max(this.zoom, Math.min(zoom, this.maxZoom)) })
  }

  /** Cell and mark at a point of the stage, or null outside the planet. */
  private aimAt(px: number, py: number, reach: number, byKey = false): Aim | null {
    if (!this.world) return null
    const at = inverse(this.x + (px - this.width / 2) / this.scale, this.y - (py - this.height / 2) / this.scale)
    if (!at) return null
    const lon = -(at.lon + this.centre), r = Math.cos(at.lat)
    const g = this.world.planet.grid
    this.lastCell = nearestCell(g, r * Math.cos(lon), Math.sin(at.lat), r * Math.sin(lon), this.lastCell < g.count ? this.lastCell : 0)
    return { cell: this.lastCell, hit: this.marks.hit(px, py, reach), x: px, y: py, byKey }
  }
  private aimCentre(): Aim | null { return this.aimAt(this.width / 2, this.height / 2, 12, true) }

  private listen(): void {
    const { host } = this, o = { signal: this.abort.signal }
    this.glCanvas.addEventListener('webglcontextlost', () => this.events.lost(), o)
    const local = (e: PointerEvent | WheelEvent | MouseEvent): { x: number; y: number } => { const r = host.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top } }
    host.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      this.halt()
      host.setPointerCapture(e.pointerId)
      this.pointers.set(e.pointerId, local(e))
      if (this.pointers.size === 1) this.moved = 0
      this.setKeyboard(false)
    }, o)
    host.addEventListener('pointermove', (e) => {
      const p = local(e), old = this.pointers.get(e.pointerId)
      if (!old) { if (e.pointerType !== 'touch') this.events.aim(this.aimAt(p.x, p.y, 7)); return }
      const other = [...this.pointers].find(([id]) => id !== e.pointerId)?.[1]
      if (other) {
        const before = Math.hypot(old.x - other.x, old.y - other.y), after = Math.hypot(p.x - other.x, p.y - other.y)
        this.pan((p.x - old.x) / 2, (p.y - old.y) / 2)
        if (before > 8) this.zoomAt(after / before, (p.x + other.x) / 2, (p.y + other.y) / 2)
        this.moved = 99
      } else {
        this.moved += Math.hypot(p.x - old.x, p.y - old.y)
        if (this.moved > 5) { this.pan(p.x - old.x, p.y - old.y); this.events.aim(null); host.dataset['drag'] = '' }
        else return
      }
      this.pointers.set(e.pointerId, p)
    }, o)
    const up = (e: PointerEvent): void => {
      if (!this.pointers.delete(e.pointerId)) return
      delete host.dataset['drag']
      if (e.type !== 'pointerup' || this.moved > 5 || this.pointers.size > 0) return
      const p = local(e), a = this.aimAt(p.x, p.y, e.pointerType === 'mouse' ? 7 : 18)
      if (a) this.events.pick(a)
    }
    host.addEventListener('pointerup', up, o)
    host.addEventListener('pointercancel', up, o)
    host.addEventListener('pointerleave', () => { if (!this.keyboard) this.events.aim(null) }, o)
    host.addEventListener('dblclick', (e) => { const p = local(e); this.zoomAt(1.8, p.x, p.y) }, o)
    host.addEventListener('wheel', (e) => {
      e.preventDefault()
      this.halt()
      const p = local(e), lines = e.deltaMode === 1 ? 18 : 1
      this.zoomAt(Math.exp(-Math.max(-160, Math.min(160, e.deltaY * lines)) * (e.ctrlKey ? 0.01 : 0.0022)), p.x, p.y)
      this.events.aim(this.aimAt(p.x, p.y, 7))
    }, { ...o, passive: false })
    host.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      const far = e.shiftKey ? 0.4 : 0.1, dx = this.width * far, dy = this.height * far
      const move: Record<string, () => void> = {
        ArrowLeft: () => this.pan(dx, 0), ArrowRight: () => this.pan(-dx, 0), ArrowUp: () => this.pan(0, dy), ArrowDown: () => this.pan(0, -dy),
        '+': () => this.zoomAt(1.35), '=': () => this.zoomAt(1.35), '-': () => this.zoomAt(1 / 1.35), '0': () => this.home(), Home: () => this.home(),
        Enter: () => { const a = this.aimCentre(); if (a) this.events.pick(a) },
      }
      const act = move[e.key]
      if (!act) return
      e.preventDefault()
      this.setKeyboard(true)
      act()
      this.invalidate()
    }, o)
    host.addEventListener('blur', () => { if (this.keyboard) { this.setKeyboard(false); this.events.aim(null) } }, o)
  }
  private setKeyboard(on: boolean): void { if (this.keyboard !== on) { this.keyboard = on; this.invalidate() } }

  dispose(): void {
    this.abort.abort()
    this.observer.disconnect()
    cancelAnimationFrame(this.frame)
    this.halt()
    this.gl.dispose()
    this.glCanvas.remove()
    this.top.remove()
  }
}
