import * as THREE from 'three'
import { SPAN } from './terrainMacro.ts'

/** Quads along one side of a patch. */
export const PATCH = 32
const ROOT = SPAN * 2, LEAF = 80, MAX = 900
const MASK_N = 256, MASK_STEP = ROOT / MASK_N

/** Instance data: corner x, corner z, size, unused. */
export function makePatchGeometry(): THREE.InstancedBufferGeometry {
  const g = new THREE.InstancedBufferGeometry(), n = PATCH + 1
  const at = new Float32Array(n * n * 3), index = new Uint16Array(PATCH * PATCH * 6)
  for (let j = 0, i = 0; j < n; j++) for (let k = 0; k < n; k++, i += 3) { at[i] = k; at[i + 2] = j }
  for (let j = 0, o = 0; j < PATCH; j++) for (let k = 0; k < PATCH; k++) {
    const a = j * n + k, b = a + 1, c = a + n, d = c + 1
    // Alternate the diagonal, so coarse slopes show no slanted grain.
    index.set((j + k) & 1 ? [a, c, b, b, c, d] : [a, c, d, a, d, b], o)
    o += 6
  }
  g.setAttribute('position', new THREE.BufferAttribute(at, 3))
  g.setIndex(new THREE.BufferAttribute(index, 1))
  g.setAttribute('aPatch', new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4).setUsage(THREE.DynamicDrawUsage))
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity)
  g.instanceCount = 0
  return g
}

/** Marks which 160 m squares may hold water, with every coarser size above it. */
export class WaterMask {
  private readonly levels: Uint8Array[] = []
  constructor() { for (let n = MASK_N; n >= 1; n >>= 1) this.levels.push(new Uint8Array(n * n)) }
  clear(): void { for (const l of this.levels) l.fill(0) }
  mark(x: number, z: number, r = 0): void {
    const f = (v: number): number => Math.max(0, Math.min(MASK_N - 1, Math.floor((v + SPAN) / MASK_STEP)))
    for (let j = f(z - r); j <= f(z + r); j++) for (let i = f(x - r); i <= f(x + r); i++) this.levels[0]![j * MASK_N + i] = 1
  }
  build(): void {
    for (let l = 1; l < this.levels.length; l++) {
      const a = this.levels[l - 1]!, b = this.levels[l]!, n = MASK_N >> l, m = n * 2
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) b[j * n + i] = a[j * 2 * m + i * 2]! | a[j * 2 * m + i * 2 + 1]! | a[(j * 2 + 1) * m + i * 2]! | a[(j * 2 + 1) * m + i * 2 + 1]!
    }
  }
  has(x: number, z: number, size: number): boolean {
    const l = Math.max(0, Math.round(Math.log2(size / MASK_STEP))), n = MASK_N >> l, step = ROOT / n
    return this.levels[l]![Math.min(n - 1, Math.floor((z + SPAN) / step)) * n + Math.min(n - 1, Math.floor((x + SPAN) / step))] === 1
  }
}

/**
 * Quadtree of square patches, all drawn with one instanced mesh. A square splits when the eye is closer than `reach` times its
 * size; the vertex shader slides every other vertex onto the coarser grid before that distance, so no cracks and no popping.
 */
export class PatchTree {
  /** Eye x, z, height above ground, split distance in patch sizes. Shared with the shaders. */
  readonly eye = new THREE.Vector4(0, 0, 100, 2.2)
  lo = -100
  hi = 100
  private readonly stack = new Float32Array(256)
  private readonly frustum = new THREE.Frustum()
  private readonly view = new THREE.Matrix4()

  select(camera: THREE.PerspectiveCamera, land: THREE.InstancedBufferGeometry, water: THREE.InstancedBufferGeometry, mask: WaterMask): void {
    this.frustum.setFromProjectionMatrix(this.view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem, camera.reversedDepth)
    const { eye, stack } = this, reach = eye.w, a = land.getAttribute('aPatch') as THREE.InstancedBufferAttribute, b = water.getAttribute('aPatch') as THREE.InstancedBufferAttribute
    const la = a.array as Float32Array, wa = b.array as Float32Array
    let top = 0, nl = 0, nw = 0
    stack[top++] = -SPAN; stack[top++] = -SPAN; stack[top++] = ROOT
    while (top > 0) {
      const size = stack[--top]!, z = stack[--top]!, x = stack[--top]!
      if (!this.visible(x, z, size)) continue
      const dx = Math.max(x - eye.x, 0, eye.x - x - size), dz = Math.max(z - eye.y, 0, eye.y - z - size)
      const near = reach * size
      if (size > LEAF && dx * dx + dz * dz + eye.z * eye.z < near * near) {
        const h = size / 2
        for (let k = 0; k < 4; k++) { stack[top++] = x + (k & 1) * h; stack[top++] = z + (k >> 1) * h; stack[top++] = h }
        continue
      }
      if (nl < MAX) { la[nl * 4] = x; la[nl * 4 + 1] = z; la[nl * 4 + 2] = size; nl++ }
      if (nw < MAX && mask.has(x + 1, z + 1, size)) { wa[nw * 4] = x; wa[nw * 4 + 1] = z; wa[nw * 4 + 2] = size; nw++ }
    }
    land.instanceCount = nl
    water.instanceCount = nw
    a.clearUpdateRanges(); a.addUpdateRange(0, nl * 4); a.needsUpdate = true
    b.clearUpdateRanges(); b.addUpdateRange(0, nw * 4); b.needsUpdate = true
  }

  private visible(x: number, z: number, size: number): boolean {
    for (const p of this.frustum.planes) {
      const n = p.normal
      if (n.x * (n.x > 0 ? x + size : x) + n.y * (n.y > 0 ? this.hi : this.lo) + n.z * (n.z > 0 ? z + size : z) + p.constant < 0) return false
    }
    return true
  }
}
