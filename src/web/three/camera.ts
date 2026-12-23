/** The two camera rigs. Both read ViewInput, smooth their motion and can be flown; WorldView joins them into one move. */
import * as THREE from 'three'
import type { ViewInput } from './view/input.ts'
import type { SettlementLayout, TerrainField } from './types.ts'

export const FOV = 45
const DEG = Math.PI / 180, TAU = Math.PI * 2, SPREAD = 2 * Math.tan((FOV / 2) * DEG)
const { clamp, lerp, smoothstep } = THREE.MathUtils
const damp = (a: number, b: number, rate: number, dt: number): number => a + (b - a) * (1 - Math.exp(-rate * dt))
const logLerp = (a: number, b: number, t: number): number => Math.exp(lerp(Math.log(a), Math.log(b), t))
/** Signed shortest way from one heading to another. */
const turnBetween = (a: number, b: number): number => ((((b - a + Math.PI) % TAU) + TAU) % TAU) - Math.PI
export const ease = {
  inOut: (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2),
  /** Gathers speed into the clouds. */
  into: (t: number): number => t * t * (1.6 - 0.6 * t),
  /** Leaves the clouds fast and settles. */
  out: (t: number): number => 1 - (1 - t) ** 3.4,
}
const IDENTITY = new THREE.Quaternion()
const q = new THREE.Quaternion(), q2 = new THREE.Quaternion()
const v = new THREE.Vector3(), v2 = new THREE.Vector3(), north = new THREE.Vector3(), east = new THREE.Vector3(), ahead = new THREE.Vector3()
const ray = new THREE.Raycaster()

function tangents(up: THREE.Vector3): void {
  north.set(0, 1, 0).addScaledVector(up, -up.y).normalize()
  east.crossVectors(north, up)
}
/** Where a screen point meets the unit sphere. */
export function sphereHit(camera: THREE.Camera, ndc: THREE.Vector2, out: THREE.Vector3): boolean {
  ray.setFromCamera(ndc, camera)
  const o = ray.ray.origin, d = ray.ray.direction, b = o.dot(d), h = b * b - o.lengthSq() + 1
  if (h < 0 || b > 0) return false
  out.copy(d).multiplyScalar(-b - Math.sqrt(h)).add(o)
  return true
}

// ───────── globe

/** Going closer than this (in planet radii above the surface) dives to the ground. */
export const DIVE_ALTITUDE = 0.085
export const MAX_ALTITUDE = 5.5
const MAX_SINE = Math.sin(84 * DEG)

export class GlobeRig {
  readonly camera = new THREE.PerspectiveCamera(FOV, 1, 0.01, 100)
  /** Unit vector to the ground point in the middle of the view. */
  readonly focus = new THREE.Vector3(1, 0, 0)
  altitude = 3.4
  /** Radians clockwise from north. */
  heading = 0
  /** Camera angle away from straight down. */
  tilt = 0
  goalAltitude = 2.3
  private goalHeading = 0
  private lean = 0
  private goalLean = 0
  private readonly goal = new THREE.Vector3(1, 0, 0)
  private readonly anchor = new THREE.Vector3()
  private anchored = false
  private flight: { from: THREE.Vector3; turn: THREE.Quaternion; a0: number; a1: number; hump: number; h0: number; dh: number; t: number; seconds: number; ease: (t: number) => number } | null = null

  get flying(): boolean { return this.flight !== null }
  jump(dir: THREE.Vector3, altitude: number, heading = 0): void {
    this.flight = null
    this.anchored = false
    this.focus.copy(dir)
    this.goal.copy(dir)
    this.altitude = this.goalAltitude = altitude
    this.heading = this.goalHeading = heading
    this.lean = this.goalLean = 0
    this.place()
  }
  /** Great-circle flight; climbs a little on long ways. */
  fly(dir: THREE.Vector3, altitude: number, seconds: number, how = ease.inOut, heading = this.heading): void {
    const angle = this.focus.angleTo(dir)
    this.flight = { from: this.focus.clone(), turn: new THREE.Quaternion().setFromUnitVectors(this.focus, dir), a0: this.altitude, a1: altitude, hump: how === ease.inOut ? Math.min(0.9, angle * 0.35) : 0, h0: this.heading, dh: turnBetween(this.heading, heading), t: 0, seconds, ease: how }
    this.anchored = false
  }
  /** Seconds a flight to `dir` should take. */
  timeTo(dir: THREE.Vector3): number { return 1.3 + this.focus.angleTo(dir) * 0.8 }
  zoomBy(factor: number): void { this.goalAltitude = clamp(this.goalAltitude * factor, DIVE_ALTITUDE * 0.9, MAX_ALTITUDE); this.anchored = false }
  /** Turns the view with the sun so that the lit side stays in front. */
  drift(radians: number): void {
    q.setFromAxisAngle(v.set(0, 1, 0), -radians)
    this.goal.applyQuaternion(q)
    this.focus.applyQuaternion(q)
  }
  update(dt: number, input: ViewInput | null, viewHeight: number): void {
    const f = this.flight
    if (f && input && f.ease !== ease.into && (input.drag !== null || input.zoom !== 0)) this.settle()
    if (this.flight && f) {
      f.t = Math.min(1, f.t + dt / f.seconds)
      const e = f.ease(f.t)
      this.focus.copy(f.from).applyQuaternion(q.slerpQuaternions(IDENTITY, f.turn, e)).normalize()
      this.altitude = logLerp(f.a0, f.a1, e) + f.hump * Math.sin(Math.PI * e) * (1 - Math.abs(2 * e - 1) * 0.2)
      this.heading = f.h0 + f.dh * e
      if (f.t >= 1) this.settle()
      this.place()
      return
    }
    if (input) this.steer(dt, input, viewHeight)
    this.altitude = logLerp(this.altitude, this.goalAltitude, 1 - Math.exp(-7 * dt))
    this.heading = damp(this.heading, this.goalHeading, 9, dt)
    this.lean = damp(this.lean, this.goalLean, 9, dt)
    this.focus.lerp(this.goal, 1 - Math.exp(-16 * dt)).normalize()
    this.place()
    // Keep the ground point under the pointer while zooming.
    if (this.anchored && input && this.altitude < 3.2 && Math.abs(this.altitude / this.goalAltitude - 1) > 0.001 && sphereHit(this.camera, input.ndc, v)) {
      q2.setFromUnitVectors(v, this.anchor)
      if (v.angleTo(this.anchor) < 0.5) {
        this.focus.applyQuaternion(q2)
        this.goal.applyQuaternion(q2)
        this.bound(this.focus)
        this.bound(this.goal)
        this.place()
      }
    }
  }
  private settle(): void {
    this.flight = null
    this.goal.copy(this.focus)
    this.goalAltitude = this.altitude
    this.goalHeading = this.heading
  }
  private steer(dt: number, input: ViewInput, viewHeight: number): void {
    const k = input.keys, perPixel = Math.min(0.0055, (SPREAD * this.altitude) / viewHeight)
    const right = -input.pan.x * perPixel + k.x * this.altitude * 0.55 * dt, up = input.pan.y * perPixel + k.y * this.altitude * 0.55 * dt
    if (right !== 0 || up !== 0) {
      this.anchored = false
      tangents(this.goal)
      const s = Math.sin(this.goalHeading), c = Math.cos(this.goalHeading)
      this.goal.addScaledVector(east, right * c + up * s).addScaledVector(north, up * c - right * s).normalize()
      this.bound(this.goal)
    }
    this.goalHeading += input.turn.x * 0.004 + k.spin * 1.1 * dt
    this.goalLean = clamp(this.goalLean - input.turn.y * 0.004 + k.tilt * 0.8 * dt, -0.9, 0.9)
    const zoom = input.zoom + k.zoom * 1.4 * dt
    if (zoom === 0) return
    if (input.zoom !== 0 && (input.zoomFresh || !this.anchored)) this.anchored = sphereHit(this.camera, input.ndc, this.anchor)
    this.goalAltitude = clamp(this.goalAltitude * Math.exp(zoom), DIVE_ALTITUDE * 0.9, MAX_ALTITUDE)
  }
  private bound(p: THREE.Vector3): void {
    if (Math.abs(p.y) <= MAX_SINE) return
    const y = Math.sign(p.y) * MAX_SINE, r = Math.sqrt(1 - y * y) / Math.max(1e-6, Math.hypot(p.x, p.z))
    p.set(p.x * r, y, p.z * r)
  }
  private place(): void {
    const { camera, focus, altitude } = this
    // From afar the planet hangs in the middle; close in, the camera leans back until the horizon shows.
    const near = 1 - smoothstep(Math.log(altitude), Math.log(0.09), Math.log(1.3))
    this.tilt = clamp(0.92 * near + this.lean * smoothstep(3 - altitude, 0, 2), 0, 1.22)
    tangents(focus)
    ahead.copy(north).multiplyScalar(Math.cos(this.heading)).addScaledVector(east, Math.sin(this.heading))
    camera.position.copy(focus).multiplyScalar(1 + altitude * Math.cos(this.tilt)).addScaledVector(ahead, -altitude * Math.sin(this.tilt))
    camera.up.copy(ahead)
    camera.lookAt(focus)
    camera.near = clamp(altitude * 0.2, 0.006, 0.4)
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
  }
}

// ───────── surface

/** Rising higher than this (metres from the point looked at) leaves for orbit. */
export const RISE_DISTANCE = 2600
const MIN_DISTANCE = 9, EYE = 1.66

export class SurfaceRig {
  readonly camera = new THREE.PerspectiveCamera(FOV, 1, 0.3, 40000)
  /** Point the camera orbits. */
  readonly target = new THREE.Vector3()
  distance = 300
  /** Heading of the view, radians clockwise from north (-Z). */
  yaw = 0
  /** Angle of the camera above the horizon. */
  pitch = 0.3
  goalDistance = 300
  /** Standing on the ground at eye height. */
  street = false
  /** Metres the reader has pushed past the edge of the stage, in x and z. */
  readonly push = new THREE.Vector2()
  private readonly goal = new THREE.Vector2()
  private goalYaw = 0
  private goalPitch = 0.3
  private gaze = 0
  private goalGaze = 0
  private blend = 0
  private lift = 0
  private groundY = 0
  private readonly anchor = new THREE.Vector3()
  private anchored = false
  private field: TerrainField | null = null
  private layout: SettlementLayout | null = null
  private limit = 2500
  private flight: { d0: number; d1: number; p0: number; p1: number; y0: number; dy: number; x0: number; z0: number; x1: number; z1: number; t: number; seconds: number; ease: (t: number) => number; user: boolean } | null = null

  get flying(): boolean { return this.flight !== null }
  setGround(field: TerrainField, layout: SettlementLayout | null): void {
    this.field = field
    this.layout = layout
    this.limit = field.extent * 0.86
  }
  jump(x: number, z: number, distance: number, pitch: number, yaw: number): void {
    this.flight = null
    this.anchored = this.street = false
    this.blend = this.lift = 0
    this.goal.set(x, z)
    this.distance = this.goalDistance = distance
    this.pitch = this.goalPitch = pitch
    this.yaw = this.goalYaw = yaw
    this.push.set(0, 0)
    this.groundY = this.floor(x, z)
    this.target.set(x, this.groundY + 1.4, z)
    this.place(1)
  }
  fly(x: number, z: number, distance: number, pitch: number, turn: number, seconds: number, how: (t: number) => number, user = true): void {
    this.street = false
    this.flight = { d0: this.distance, d1: distance, p0: this.pitch, p1: pitch, y0: this.yaw, dy: turn, x0: this.target.x, z0: this.target.z, x1: x, z1: z, t: 0, seconds, ease: how, user }
  }
  zoomBy(factor: number): void { this.anchored = false; this.zoom(factor) }
  /** Slides the view with something that moves; ignored while flying. */
  track(x: number, z: number): void { if (!this.flight) this.goal.set(x, z) }
  enterStreet(on = !this.street): void {
    if (on === this.street) return
    if (this.flight) this.settle()
    this.street = on
    this.anchored = false
    if (on) {
      const spot = this.freeSpot(this.goal.x, this.goal.y)
      this.goal.set(spot[0], spot[1])
      this.goalGaze = this.gaze = 0.02
    } else {
      this.goalDistance = Math.max(this.goalDistance, 34)
      this.goalPitch = Math.max(this.goalPitch, 0.3)
    }
  }
  orbit(radians: number): void { this.goalYaw += radians }

  update(dt: number, input: ViewInput | null, viewHeight: number): void {
    let f = this.flight
    if (f?.user && input && (input.drag !== null || input.zoom !== 0)) { this.settle(); f = null }
    if (f) {
      f.t = Math.min(1, f.t + dt / f.seconds)
      const e = f.ease(f.t)
      this.distance = logLerp(f.d0, f.d1, e)
      this.pitch = lerp(f.p0, f.p1, e)
      this.yaw = f.y0 + f.dy * e
      this.target.x = lerp(f.x0, f.x1, e)
      this.target.z = lerp(f.z0, f.z1, e)
      if (f.t >= 1) this.settle()
    } else {
      if (input) {
        if (this.street) this.walk(dt, input)
        else this.steer(dt, input, viewHeight)
      }
      const k = 1 - Math.exp(-(this.street ? 11 : 8) * dt)
      // One rate for distance and position keeps the anchored point still on screen.
      this.distance += (this.goalDistance - this.distance) * k
      this.target.x += (this.goal.x - this.target.x) * k
      this.target.z += (this.goal.y - this.target.z) * k
      this.yaw = damp(this.yaw, this.goalYaw, 10, dt)
      this.pitch = damp(this.pitch, this.goalPitch, 10, dt)
      this.gaze = damp(this.gaze, this.goalGaze, 12, dt)
    }
    this.blend = clamp(this.blend + (this.street ? dt : -dt) / 1.1, 0, 1)
    this.place(dt)
  }
  /** Where a screen point meets the terrain. */
  hit(ndc: THREE.Vector2, out: THREE.Vector3): boolean {
    const field = this.field
    if (!field) return false
    ray.setFromCamera(ndc, this.camera)
    const o = ray.ray.origin, d = ray.ray.direction
    let near = 0, far = 0
    for (let i = 0; i < 120 && far < 9000; i++) {
      const gap = o.y + d.y * far - this.ground(o.x + d.x * far, o.z + d.z * far)
      if (gap < 0.02) {
        for (let j = 0; j < 12; j++) {
          const mid = (near + far) / 2
          if (o.y + d.y * mid > this.ground(o.x + d.x * mid, o.z + d.z * mid)) near = mid
          else far = mid
        }
        out.copy(d).multiplyScalar(far).add(o)
        return true
      }
      near = far
      far += Math.max(0.6, gap * 0.55)
    }
    return false
  }
  /** Terrain or water, whichever is higher. */
  ground(x: number, z: number): number {
    const f = this.field
    return f ? Math.max(f.heightAt(x, z), f.waterAt(x, z)) : 0
  }

  private settle(): void {
    this.flight = null
    this.goal.set(this.target.x, this.target.z)
    this.goalDistance = this.distance
    this.goalPitch = this.pitch
    this.goalYaw = this.yaw
  }
  private zoom(factor: number): void {
    const to = clamp(this.goalDistance * factor, MIN_DISTANCE * 0.9, RISE_DISTANCE * 1.1), f = to / this.goalDistance
    if (this.anchored) this.goal.set(this.anchor.x + (this.goal.x - this.anchor.x) * f, this.anchor.z + (this.goal.y - this.anchor.z) * f)
    this.goalDistance = to
    this.confine()
  }
  private steer(dt: number, input: ViewInput, viewHeight: number): void {
    const k = input.keys, s = Math.sin(this.yaw), c = Math.cos(this.yaw)
    const perPixel = (SPREAD * this.distance) / viewHeight, pace = this.distance * (k.fast ? 1.5 : 0.7) * dt
    const right = -input.pan.x * perPixel + k.x * pace, forward = (input.pan.y * perPixel) / Math.max(0.35, Math.sin(this.pitch)) + k.y * pace
    if (right !== 0 || forward !== 0) {
      this.anchored = false
      this.goal.x += c * right + s * forward
      this.goal.y += s * right - c * forward
      this.confine()
    } else this.push.multiplyScalar(Math.exp(-2 * dt))
    this.goalYaw += input.turn.x * 0.0045 + k.spin * 1.2 * dt
    this.goalPitch = clamp(this.goalPitch + input.turn.y * 0.0035 - k.tilt * 0.8 * dt, 0.03, 1.5)
    const zoom = input.zoom + k.zoom * 1.4 * dt
    if (zoom === 0) return
    if (input.zoom !== 0 && (input.zoomFresh || !this.anchored)) this.anchored = this.hit(input.ndc, this.anchor)
    this.zoom(Math.exp(zoom))
    // Pulling closer than the nearest orbit steps down to the street.
    if (this.goalDistance < MIN_DISTANCE && zoom < 0) { this.goalDistance = MIN_DISTANCE; this.enterStreet(true) }
  }
  private walk(dt: number, input: ViewInput): void {
    const k = input.keys
    this.goalYaw += -input.pan.x * 0.0032 + input.turn.x * 0.0032 + k.spin * 1.4 * dt
    this.goalGaze = clamp(this.goalGaze + (input.pan.y + input.turn.y) * 0.0026 + k.tilt * dt, -0.9, 1.1)
    if (input.zoom > 0.02 || k.zoom > 0) { this.enterStreet(false); return }
    const pace = (k.fast ? 9 : 2.8) * dt, forward = k.y * pace - input.zoom * 14, right = k.x * pace
    if (forward === 0 && right === 0) return
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw), dx = c * right + s * forward, dz = s * right - c * forward
    // Slide along walls: try both axes, then each alone.
    if (!this.blocked(this.goal.x + dx, this.goal.y + dz)) this.goal.set(this.goal.x + dx, this.goal.y + dz)
    else if (!this.blocked(this.goal.x + dx, this.goal.y)) this.goal.x += dx
    else if (!this.blocked(this.goal.x, this.goal.y + dz)) this.goal.y += dz
    this.confine()
  }
  private confine(): void {
    const r = Math.hypot(this.goal.x, this.goal.y)
    if (r <= this.limit) return
    const k = this.limit / r
    this.push.x += this.goal.x * (1 - k)
    this.push.y += this.goal.y * (1 - k)
    this.goal.multiplyScalar(k)
  }
  /** Height of the roof above a point, or 0 outside every building. */
  private roof(x: number, z: number, margin: number): number {
    if (!this.layout) return 0
    for (const b of this.layout.buildings) {
      const dx = x - b.x, dz = z - b.z, r = b.w + b.d
      if (dx > r || dx < -r || dz > r || dz < -r) continue
      const c = Math.cos(b.rot), s = Math.sin(b.rot)
      if (Math.abs(dx * c - dz * s) < b.w / 2 + margin && Math.abs(dx * s + dz * c) < b.d / 2 + margin) return b.y + b.h
    }
    return 0
  }
  private blocked(x: number, z: number): boolean { return this.roof(x, z, 0.45) !== 0 || this.deep(x, z) }
  private deep(x: number, z: number): boolean { const f = this.field; return f !== null && f.waterAt(x, z) > f.heightAt(x, z) + 0.9 }
  private freeSpot(x: number, z: number): [number, number] {
    for (let i = 0; i < 160; i++) {
      const a = i * 2.39996, r = 0.9 * Math.sqrt(i), px = x + r * Math.cos(a), pz = z + r * Math.sin(a)
      if (!this.blocked(px, pz)) return [px, pz]
    }
    return [x, z]
  }
  private floor(x: number, z: number): number { return Math.max(this.ground(x, z), this.roof(x, z, 1.2) || -Infinity) }

  private place(dt: number): void {
    const { camera, target } = this
    this.groundY = damp(this.groundY, this.ground(target.x, target.z), this.street ? 9 : 5, dt)
    target.y = this.groundY + 1.4
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw), flat = Math.cos(this.pitch) * this.distance, high = Math.sin(this.pitch) * this.distance
    const x = target.x - s * flat, z = target.z + c * flat, clear = 1.2 + this.distance * 0.012
    // Rise over hills that stand between the camera and what it looks at.
    let need = Math.max(0, this.floor(x, z) + clear - (target.y + high))
    for (let i = 1; i < 6; i++) {
      const t = i / 6, h = this.ground(target.x + (x - target.x) * t, target.z + (z - target.z) * t) + clear * 0.5 - (target.y + high * t)
      if (h > 0) need = Math.max(need, h / t)
    }
    this.lift = damp(this.lift, Math.min(need, this.distance), need > this.lift ? 12 : 2.5, dt)
    v.set(x, Math.max(target.y + high + this.lift, this.ground(x, z) + 0.8), z)
    camera.up.set(0, 1, 0)
    camera.position.copy(v)
    camera.lookAt(target)
    const b = this.blend * this.blend * (3 - 2 * this.blend)
    if (b > 0) {
      q.copy(camera.quaternion)
      const cg = Math.cos(this.gaze)
      camera.position.set(target.x, this.groundY + EYE, target.z)
      camera.lookAt(v2.set(target.x + s * cg, this.groundY + EYE + Math.sin(this.gaze), target.z - c * cg))
      q2.copy(camera.quaternion)
      camera.position.lerpVectors(v, v2.copy(camera.position), b)
      camera.quaternion.slerpQuaternions(q, q2, b)
    }
    const near = b > 0.5 ? 0.12 : clamp((camera.position.y - this.groundY) * 0.03, 0.25, 6), fov = FOV + 13 * b
    if (Math.abs(near / camera.near - 1) > 0.04 || camera.fov !== fov) {
      camera.near = near
      camera.fov = fov
      camera.updateProjectionMatrix()
    }
    camera.updateMatrixWorld()
  }
}
