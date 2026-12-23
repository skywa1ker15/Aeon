/** The globe mesh: one square patch drawn many times over a cube-sphere, finer where the camera is near. One draw call. */
import * as THREE from 'three'
import { MAX_NEIGHBORS } from '../../../sim/core/grid.ts'
import { FACES } from './planetBake.ts'
import type { PlanetShape } from './planetShape.ts'

const SEGMENTS = 32
const MAX_LEVEL = 6
const CAPACITY = 512
/** Finest level that knows its own highest ground; smaller patches use their ancestor's. */
const TOP_LEVEL = 4
const WARP = Math.PI / 4

/** First node of each level in the flat node list. */
const START = Array.from({ length: MAX_LEVEL + 2 }, (_, l) => 2 * (4 ** l - 1))

/** Centre direction and angular radius of every possible patch. */
function patchBounds(): Float32Array {
  const out = new Float32Array(START[MAX_LEVEL + 1]! * 4), v = new THREE.Vector3(), c = new THREE.Vector3()
  const direction = (face: number, a: number, b: number, to: THREE.Vector3): THREE.Vector3 => {
    const [m, s, t] = FACES[face]!, x = Math.tan(a * WARP), y = Math.tan(b * WARP)
    return to.set(m[0] + s[0] * x + t[0] * y, m[1] + s[1] * x + t[1] * y, m[2] + s[2] * x + t[2] * y).normalize()
  }
  for (let l = 0; l <= MAX_LEVEL; l++) {
    const n = 2 ** l, size = 2 / n
    for (let f = 0; f < 6; f++) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = -1 + i * size, b = -1 + j * size, o = (START[l]! + (f * n + j) * n + i) * 4
      direction(f, a + size / 2, b + size / 2, c)
      let r = 0
      for (let k = 0; k < 4; k++) r = Math.max(r, c.angleTo(direction(f, a + (k & 1) * size, b + (k >> 1) * size, v)))
      out[o] = c.x; out[o + 1] = c.y; out[o + 2] = c.z; out[o + 3] = r
    }
  }
  return out
}

export class PlanetChunks {
  readonly geometry = new THREE.InstancedBufferGeometry()
  /** Highest ground above sea level, planet radii. */
  top = 0.03
  /** Patch size over distance above which a patch is split; smaller is finer. */
  detail = 0.2
  private readonly bounds = patchBounds()
  private readonly tops = new Float32Array(START[TOP_LEVEL + 1]!).fill(0.03)
  private readonly patches = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4).setUsage(THREE.DynamicDrawUsage)
  private readonly frustum = new THREE.Frustum()
  private readonly matrix = new THREE.Matrix4()
  private readonly seen = new THREE.Matrix4()
  private readonly eye = new THREE.Vector3()
  private readonly sphere = new THREE.Sphere()
  private horizon = 0
  private count = 0

  constructor() {
    // The outermost ring repeats the edge and is pushed inward as a skirt that hides cracks between sizes.
    const side = SEGMENTS + 3, position = new Float32Array(side * side * 3), index = new Uint16Array((side - 1) ** 2 * 6)
    for (let j = 0, o = 0; j < side; j++) for (let i = 0; i < side; i++, o += 3) {
      const edge = i === 0 || j === 0 || i === side - 1 || j === side - 1
      position[o] = Math.max(0, Math.min(SEGMENTS, i - 1)) / SEGMENTS
      position[o + 1] = Math.max(0, Math.min(SEGMENTS, j - 1)) / SEGMENTS
      position[o + 2] = edge ? 1 : 0
    }
    for (let j = 0, o = 0; j < side - 1; j++) for (let i = 0; i < side - 1; i++) {
      const a = j * side + i, b = a + 1, c = a + side, d = c + 1
      index[o++] = a; index[o++] = c; index[o++] = b; index[o++] = b; index[o++] = c; index[o++] = d
    }
    this.geometry.setAttribute('position', new THREE.BufferAttribute(position, 3))
    this.geometry.setAttribute('aPatch', this.patches)
    this.geometry.setIndex(new THREE.BufferAttribute(index, 1))
    this.geometry.instanceCount = 0
  }

  /** Learns how high the ground can reach in every patch, so views cull and refine tightly. */
  setHeights(shape: PlanetShape): void {
    const g = shape.planet.grid, P = g.pos, H = shape.height, T = this.tops, n = 1 << TOP_LEVEL
    T.fill(0)
    for (let c = 0; c < g.count; c++) {
      let km = H[c]!, face = 0, best = -1
      for (let k = 0; k < MAX_NEIGHBORS; k++) { const m = g.neighbors[c * MAX_NEIGHBORS + k]!; if (m >= 0 && H[m]! > km) km = H[m]! }
      const x = P[c * 3]!, y = P[c * 3 + 1]!, z = P[c * 3 + 2]!, along = (a: readonly number[]): number => a[0]! * x + a[1]! * y + a[2]! * z
      for (let f = 0; f < 6; f++) { const d = along(FACES[f]![0]); if (d > best) { best = d; face = f } }
      const place = (a: readonly number[]): number => Math.min(n - 1, Math.floor(((Math.atan2(along(a), best) / WARP + 1) / 2) * n))
      const o = START[TOP_LEVEL]! + (face * n + place(FACES[face]![2])) * n + place(FACES[face]![1])
      // Ridges may add most of a kilometre to rough ground.
      T[o] = Math.max(T[o]!, km > 0 ? (km + 0.75) * shape.scale : 0)
    }
    for (let l = TOP_LEVEL - 1; l >= 0; l--) for (let i = 0, m = 1 << l; i < 6 * m * m; i++) {
      const x = i % m, y = Math.floor(i / m) % m, f = Math.floor(i / (m * m)), k = START[l + 1]! + (f * m * 2 + y * 2) * m * 2 + x * 2
      T[START[l]! + i] = Math.max(T[k]!, T[k + 1]!, T[k + m * 2]!, T[k + m * 2 + 1]!)
    }
    this.top = Math.max(...T.subarray(0, 6))
  }

  /** Chooses the patches for this view. Returns at once while the camera rests. */
  update(camera: THREE.PerspectiveCamera, force: boolean): void {
    camera.updateMatrixWorld()
    this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    if (!force && this.matrix.equals(this.seen)) return
    this.seen.copy(this.matrix)
    this.frustum.setFromProjectionMatrix(this.matrix)
    this.eye.setFromMatrixPosition(camera.matrixWorld)
    this.horizon = Math.acos(Math.min(1, 1 / Math.max(1, this.eye.length()))) + Math.acos(1 / (1 + this.top))
    this.count = 0
    for (let f = 0; f < 6; f++) this.visit(0, f, 0, 0, 0)
    this.patches.clearUpdateRanges()
    this.patches.addUpdateRange(0, this.count * 4)
    this.patches.needsUpdate = true
    this.geometry.instanceCount = this.count
  }
  private visit(level: number, face: number, i: number, j: number, inherited: number): void {
    const n = 1 << level, o = (START[level]! + (face * n + j) * n + i) * 4, B = this.bounds, e = this.eye
    const x = B[o]!, y = B[o + 1]!, z = B[o + 2]!, r = B[o + 3]!, D = e.length()
    if (Math.acos(Math.max(-1, Math.min(1, (x * e.x + y * e.y + z * e.z) / D))) - r > this.horizon) return
    const top = level > TOP_LEVEL ? inherited : this.tops[o / 4]!, wide = 2 * Math.sin(r / 2), mid = 1 + top / 2
    this.sphere.center.set(x * mid, y * mid, z * mid)
    // Generous margin: the camera may still move a little before this frame is drawn.
    this.sphere.radius = Math.sqrt(wide * wide + (top * top) / 4) * 1.12
    if (!this.frustum.intersectsSphere(this.sphere)) return
    const size = Math.PI / 2 / n, distance = Math.max(this.sphere.center.distanceTo(e) - wide, D - 1 - top, 1e-3)
    if (level < MAX_LEVEL && size / distance > this.detail && this.count < CAPACITY - 64) {
      for (let k = 0; k < 4; k++) this.visit(level + 1, face, i * 2 + (k & 1), j * 2 + (k >> 1), top)
      return
    }
    if (this.count >= CAPACITY) return
    this.patches.setXYZW(this.count++, face, -1 + (i * 2) / n, -1 + (j * 2) / n, 2 / n)
  }
  dispose(): void { this.geometry.dispose() }
}

/** direction = where a patch vertex lies on the unit sphere; drop = how far a skirt vertex hangs down. */
export const GLSL_PATCH = /* glsl */ `
attribute vec4 aPatch;
vec3 patchDirection() {
  vec2 t = tan((aPatch.yz + position.xy * aPatch.w) * ${WARP.toFixed(8)});
  int f = int(aPatch.x);
  vec3 m = f == 0 ? vec3(1, 0, 0) : f == 1 ? vec3(-1, 0, 0) : f == 2 ? vec3(0, 1, 0) : f == 3 ? vec3(0, -1, 0) : f == 4 ? vec3(0, 0, 1) : vec3(0, 0, -1);
  vec3 s = f == 0 ? vec3(0, 0, -1) : f == 1 ? vec3(0, 0, 1) : f == 5 ? vec3(-1, 0, 0) : vec3(1, 0, 0);
  vec3 u = f == 2 ? vec3(0, 0, 1) : f == 3 ? vec3(0, 0, -1) : vec3(0, -1, 0);
  return normalize(m + s * t.x + u * t.y);
}
float patchDrop() { return position.z * aPatch.w * 0.03; }`
