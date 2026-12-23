/** Turns mouse, touch, pen and keyboard into camera intent. The rigs read it once per frame; nothing here knows about the world. */
import * as THREE from 'three'

const CLICK_TRAVEL = 6, CLICK_MS = 600
const HELD = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyR', 'KeyF', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Equal', 'Minus', 'NumpadAdd', 'NumpadSubtract', 'PageUp', 'PageDown', 'ShiftLeft', 'ShiftRight'])

export class ViewInput {
  /** Pixels moved since the last frame: pan drags the ground, turn swings the camera. */
  readonly pan = new THREE.Vector2()
  readonly turn = new THREE.Vector2()
  /** Natural-log change of distance since the last frame, negative = closer. */
  zoom = 0
  /** A new zoom gesture began, so the point under the pointer must be found again. */
  zoomFresh = false
  /** Pointer in normalised device coordinates. */
  readonly ndc = new THREE.Vector2()
  hovering = false
  /** The pointer moved since the hover was last checked. */
  moved = false
  drag: 'pan' | 'turn' | null = null
  /** Held keys as axes, -1..1: east, north, spin, tilt, zoom. */
  readonly keys = { x: 0, y: 0, spin: 0, tilt: 0, zoom: 0, fast: false }
  /** performance.now() of the last deliberate action. */
  lastActive = performance.now()
  onClick: (touch: boolean) => void = () => {}
  onDouble: () => void = () => {}
  onKey: (code: string) => boolean = () => false

  private readonly held = new Set<string>()
  private readonly pointers = new Map<number, { x: number; y: number }>()
  private readonly flick = new THREE.Vector2()
  private readonly off = new AbortController()
  private travel = 0
  private downAt = 0
  private lastMove = 0
  private lastZoom = 0
  private span = 0
  private angle = 0
  private readonly canvas: HTMLCanvasElement

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    canvas.style.touchAction = 'none'
    const o = { signal: this.off.signal }
    canvas.addEventListener('pointerdown', this.down, o)
    canvas.addEventListener('pointermove', this.move, o)
    canvas.addEventListener('pointerup', this.up, o)
    canvas.addEventListener('pointercancel', this.up, o)
    canvas.addEventListener('pointerleave', () => { this.hovering = false }, o)
    canvas.addEventListener('contextmenu', (e) => e.preventDefault(), o)
    canvas.addEventListener('dblclick', (e) => { this.locate(e); this.lastActive = performance.now(); this.onDouble() }, o)
    canvas.addEventListener('wheel', this.wheel, { ...o, passive: false })
    window.addEventListener('keydown', this.keydown, o)
    window.addEventListener('keyup', (e) => { this.held.delete(e.code) }, o)
    window.addEventListener('blur', () => this.held.clear(), o)
  }
  dispose(): void { this.off.abort(); this.held.clear(); this.pointers.clear() }

  /** Call before the rigs read: turns held keys into axes and lets a released drag glide on. */
  begin(dt: number): void {
    const on = (...codes: string[]): number => (codes.some((c) => this.held.has(c)) ? 1 : 0)
    const k = this.keys
    k.x = on('KeyD', 'ArrowRight') - on('KeyA', 'ArrowLeft')
    k.y = on('KeyW', 'ArrowUp') - on('KeyS', 'ArrowDown')
    k.spin = on('KeyE') - on('KeyQ')
    k.tilt = on('KeyR') - on('KeyF')
    k.zoom = on('Minus', 'NumpadSubtract', 'PageDown') - on('Equal', 'NumpadAdd', 'PageUp')
    k.fast = this.held.has('ShiftLeft') || this.held.has('ShiftRight')
    if (k.x || k.y || k.spin || k.tilt || k.zoom) this.lastActive = performance.now()
    if (this.drag === null && this.flick.lengthSq() > 4) {
      this.pan.addScaledVector(this.flick, dt)
      this.flick.multiplyScalar(Math.exp(-3.6 * dt))
    }
  }
  end(): void { this.pan.set(0, 0); this.turn.set(0, 0); this.zoom = 0; this.zoomFresh = false }
  stopGlide(): void { this.flick.set(0, 0) }

  private locate(e: { clientX: number; clientY: number }): void {
    const r = this.canvas.getBoundingClientRect()
    this.ndc.set(((e.clientX - r.left) / Math.max(1, r.width)) * 2 - 1, 1 - ((e.clientY - r.top) / Math.max(1, r.height)) * 2)
  }
  private readonly down = (e: PointerEvent): void => {
    this.canvas.focus({ preventScroll: true })
    this.canvas.setPointerCapture(e.pointerId)
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    this.locate(e)
    this.stopGlide()
    this.lastActive = this.lastMove = performance.now()
    if (this.pointers.size === 1) {
      this.travel = 0
      this.downAt = performance.now()
      this.drag = e.button === 2 || e.button === 1 || e.shiftKey || e.ctrlKey || e.metaKey ? 'turn' : 'pan'
    } else if (this.pointers.size === 2) {
      this.travel = 1e3
      this.measure()
    }
  }
  private readonly move = (e: PointerEvent): void => {
    this.hovering = e.pointerType !== 'touch'
    this.moved = true
    const p = this.pointers.get(e.pointerId)
    if (!p) { this.locate(e); return }
    const dx = e.clientX - p.x, dy = e.clientY - p.y
    p.x = e.clientX
    p.y = e.clientY
    const now = performance.now()
    this.lastActive = now
    if (this.pointers.size === 1) {
      this.locate(e)
      this.travel += Math.abs(dx) + Math.abs(dy)
      if (this.travel < CLICK_TRAVEL) return
      ;(this.drag === 'turn' ? this.turn : this.pan).add(scratch.set(dx, dy))
      const ms = Math.max(4, now - this.lastMove)
      this.lastMove = now
      if (this.drag === 'pan') this.flick.lerp(scratch.set((dx / ms) * 1000, (dy / ms) * 1000), 0.35)
      return
    }
    // Two fingers: pinch to zoom, twist to turn, slide up or down to tilt.
    const span = this.span, angle = this.angle
    this.measure()
    if (span > 0 && this.span > 0) this.addZoom(Math.log(span / this.span))
    let twist = this.angle - angle
    if (twist > Math.PI) twist -= 2 * Math.PI
    if (twist < -Math.PI) twist += 2 * Math.PI
    this.turn.x -= twist * 260
    this.turn.y += dy * 0.35
  }
  private readonly up = (e: PointerEvent): void => {
    if (!this.pointers.delete(e.pointerId)) return
    const now = performance.now()
    if (this.pointers.size === 1) { this.drag = 'pan'; this.stopGlide(); return }
    if (this.pointers.size > 0) return
    const wasTurn = this.drag === 'turn'
    this.drag = null
    if (now - this.lastMove > 70 || wasTurn) this.stopGlide()
    if (e.type === 'pointerup' && !wasTurn && this.travel < (e.pointerType === 'touch' ? CLICK_TRAVEL * 2 : CLICK_TRAVEL) && now - this.downAt < CLICK_MS) this.onClick(e.pointerType === 'touch')
  }
  /** Finger distance, angle and midpoint. */
  private measure(): void {
    const [a, b] = [...this.pointers.values()]
    if (!a || !b) return
    this.span = Math.hypot(a.x - b.x, a.y - b.y)
    this.angle = Math.atan2(b.y - a.y, b.x - a.x)
    this.locate({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 })
  }
  private readonly wheel = (e: WheelEvent): void => {
    e.preventDefault()
    this.locate(e)
    this.lastActive = performance.now()
    const px = e.deltaY * (e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? 400 : 1)
    this.addZoom(THREE.MathUtils.clamp(px * (e.ctrlKey ? 0.01 : 0.0014), -0.4, 0.4))
  }
  private addZoom(amount: number): void {
    const now = performance.now()
    if (now - this.lastZoom > 250) this.zoomFresh = true
    this.lastZoom = now
    this.stopGlide()
    this.zoom += amount
  }
  private readonly keydown = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const at = document.activeElement
    if (at && at !== document.body && at !== this.canvas) return
    if (this.onKey(e.code)) { this.lastActive = performance.now(); e.preventDefault(); return }
    if (!HELD.has(e.code)) return
    this.held.add(e.code)
    if (e.code.startsWith('Arrow') || e.code.startsWith('Page')) e.preventDefault()
  }
}
const scratch = new THREE.Vector2()
