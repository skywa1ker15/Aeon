import * as THREE from 'three'
import type { World } from '../../sim/types.ts'
import type { AppState } from '../state/store.ts'
import { buildFigure } from './surface/peopleBody.ts'
import { bakeClips } from './surface/peopleClips.ts'
import { Crowd } from './surface/peopleCrowd.ts'
import type { Agent } from './surface/peopleCrowd.ts'
import { LIVE_TEXELS, LOOK_TEXELS, figureMaterials } from './surface/peopleMaterial.ts'
import type { FigureUniforms } from './surface/peopleMaterial.ts'
import { addProps } from './surface/peopleProps.ts'
import type { Place, Quality, SurfaceLayer, ViewContext } from './types.ts'

/**
 * Animated inhabitants: one figure per real resident of the settlement in view.
 *
 * Everyone shares three merged meshes (near, middle, far). A texture holds each person's fixed looks, a second one
 * where they are and which movement they are in; the vertex shader poses the body from baked bone matrices. The whole
 * crowd is three draw calls, three more for shadows and one for markers.
 */
const REACH: Record<Quality, { near: number; mid: number; nearMax: number; midMax: number; farShadows: boolean }> = {
  high: { near: 17, mid: 75, nearMax: 40, midMax: 320, farShadows: true },
  medium: { near: 11, mid: 50, nearMax: 22, midMax: 200, farShadows: false },
  low: { near: 6.5, mid: 28, nearMax: 9, midMax: 90, farShadows: false },
}
const SIGHT = 1500

let current: Crowd | null = null
/** Writes the ground position of a person in view to `out`. False when that person is not at the place shown. */
export function getPersonPosition(id: number, out: THREE.Vector3): boolean {
  const a = current?.byId.get(id)
  if (!a) return false
  out.set(a.x, a.y, a.z)
  return true
}
/** Standing height of a person in view in metres, or 0. Useful to aim a camera at the face. */
export function getPersonHeight(id: number): number { const a = current?.byId.get(id); return a ? a.scale * 1.76 : 0 }
/** True while the person is inside a building and therefore not visible. */
export function isPersonIndoors(id: number): boolean { return current?.byId.get(id)?.indoors ?? false }

class SurfacePeople implements SurfaceLayer {
  readonly name = 'surfacePeople'
  private readonly crowd = new Crowd()
  private scene: THREE.Scene | null = null
  private camera: THREE.PerspectiveCamera | null = null
  private meshes: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.MeshStandardMaterial>[] = []
  private anim: THREE.DataTexture | null = null
  private look: THREE.DataTexture | null = null
  private live: THREE.DataTexture | null = null
  private uniforms: FigureUniforms | null = null
  private marks: THREE.InstancedMesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null
  private rev = -1
  private pending: World | null = null
  private wait = 0
  /** Shrinks when too many people stand close, so that the costly meshes stay within budget. */
  private squeeze = [1, 1]
  private readonly frustum = new THREE.Frustum()
  private readonly matrix = new THREE.Matrix4()
  private readonly ball = new THREE.Sphere(new THREE.Vector3(), 1.5)
  private readonly eye = new THREE.Vector3()

  init(scene: THREE.Scene, camera: THREE.PerspectiveCamera, ctx: ViewContext): void {
    this.scene = scene
    this.camera = camera
    current = this.crowd
    this.anim = bakeClips()
    const blank = new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType)
    this.uniforms = { uAnim: { value: this.anim }, uLook: { value: blank }, uLive: { value: blank }, uTime: { value: 0 }, uWet: { value: 0 }, uSnow: { value: 0 } }
    for (const lod of [0, 1, 2] as const) {
      const geometry = buildFigure(lod, addProps), { surface, depth } = figureMaterials(lod, this.uniforms)
      geometry.instanceCount = 0
      const mesh = new THREE.Mesh(geometry, surface)
      mesh.name = `people-${lod}`
      mesh.customDepthMaterial = depth
      mesh.frustumCulled = false
      mesh.castShadow = lod < 2 || REACH[ctx.quality].farShadows
      mesh.receiveShadow = true
      // Picking is done per person below; the shared mesh has no meaningful surface of its own.
      mesh.raycast = () => {}
      this.meshes.push(mesh)
      scene.add(mesh)
    }
    this.marks = markers()
    scene.add(this.marks)
  }

  setPlace(place: Place): void {
    this.crowd.setPlace(place)
    this.pending = null
    this.fit()
  }
  setWorld(world: World, rev: number): void {
    if (rev === this.rev) return
    this.rev = rev
    this.pending = world
  }

  /** Makes room for the current number of people in the textures and slot lists. */
  private fit(): void {
    const { crowd, uniforms } = this
    if (!uniforms || crowd.capacity === 0) return
    if (this.look?.image.height !== crowd.capacity || this.look.image.data !== crowd.look) {
      this.look?.dispose(); this.live?.dispose()
      const table = (data: Float32Array, width: number): THREE.DataTexture => { const t = new THREE.DataTexture(data as Float32Array<ArrayBuffer>, width, crowd.capacity, THREE.RGBAFormat, THREE.FloatType); t.needsUpdate = true; return t }
      uniforms.uLook.value = this.look = table(crowd.look, LOOK_TEXELS)
      uniforms.uLive.value = this.live = table(crowd.live, LIVE_TEXELS)
      for (const m of this.meshes) {
        const slots = new THREE.InstancedBufferAttribute(new Float32Array(crowd.capacity), 1)
        slots.setUsage(THREE.DynamicDrawUsage)
        // A changed instance attribute needs a fresh geometry binding.
        m.geometry.dispose()
        m.geometry.setAttribute('aSlot', slots)
      }
      crowd.lookDirty = false
    } else if (crowd.lookDirty) { this.look.needsUpdate = true; crowd.lookDirty = false }
  }

  update(dt: number, ctx: ViewContext, state: AppState): void {
    const { crowd, camera, uniforms } = this
    if (!camera || !uniforms) return
    this.wait -= dt
    if (this.pending && this.wait <= 0) {
      // A running sandbox may change the world many times a second; people are matched to it a few times.
      crowd.sync(this.pending)
      this.pending = null
      this.wait = 0.35
      this.fit()
    }
    camera.getWorldPosition(this.eye)
    crowd.update(ctx.reducedMotion ? 0 : dt, ctx, this.eye)
    uniforms.uTime.value = ctx.time
    uniforms.uWet.value = Math.min(1, ctx.weather.rain * 1.3)
    uniforms.uSnow.value = Math.min(0.8, ctx.weather.snow)
    this.sort(ctx)
    if (this.live && crowd.agents.length > 0) this.live.needsUpdate = true
    this.mark(state, ctx)
  }

  /** Splits the visible people over the three levels of detail by distance. */
  private sort(ctx: ViewContext): void {
    const { crowd, meshes, camera, frustum, eye, squeeze } = this, reach = REACH[ctx.quality], counts = [0, 0, 0]
    frustum.setFromProjectionMatrix(this.matrix.multiplyMatrices(camera!.projectionMatrix, camera!.matrixWorldInverse.copy(camera!.matrixWorld).invert()))
    const near = (reach.near * squeeze[0]!) ** 2, mid = (reach.mid * squeeze[1]!) ** 2
    const lists = meshes.map((m) => (m.geometry.getAttribute('aSlot') as THREE.InstancedBufferAttribute | undefined)?.array as Float32Array | undefined)
    if (lists[0]) for (const a of crowd.agents) {
      if (a.indoors) continue
      const d = (a.x - eye.x) ** 2 + (a.y + 1 - eye.y) ** 2 + (a.z - eye.z) ** 2
      if (d > SIGHT * SIGHT) continue
      this.ball.center.set(a.x, a.y + 0.9, a.z)
      this.ball.radius = d < 1600 ? 3.5 : 1.6
      if (!frustum.intersectsSphere(this.ball)) continue
      const lod = d < near && counts[0]! < reach.nearMax ? 0 : d < mid && counts[1]! < reach.midMax ? 1 : 2
      lists[lod]![counts[lod]!++] = a.slot
    }
    for (let i = 0; i < 2; i++) squeeze[i] = Math.max(0.15, Math.min(1, squeeze[i]! * (counts[i]! >= (i ? reach.midMax : reach.nearMax) ? 0.93 : 1.01)))
    for (let i = 0; i < 3; i++) {
      const g = meshes[i]!.geometry, slots = g.getAttribute('aSlot') as THREE.InstancedBufferAttribute | undefined
      g.instanceCount = counts[i]!
      meshes[i]!.visible = counts[i]! > 0
      if (slots && counts[i]! > 0) { slots.clearUpdateRanges(); slots.addUpdateRange(0, counts[i]!); slots.needsUpdate = true }
    }
  }

  /** A thin ring on the ground under the followed and the selected person. */
  private mark(state: AppState, ctx: ViewContext): void {
    const m = this.marks!, ids = [state.follow, state.selection].map((s) => (s?.kind === 'person' ? s.id : 0))
    let n = 0
    for (let i = 0; i < 2; i++) {
      const a = ids[i] ? this.crowd.byId.get(ids[i]!) : undefined
      if (!a || (i === 1 && ids[1] === ids[0])) continue
      const d = this.eye.distanceTo(this.ball.center.set(a.x, a.y, a.z)), size = (0.5 + d * 0.006) * (a.clip.startsWith('sleep') ? 1.9 : 1)
      m.setMatrixAt(n, this.matrix.makeScale(size, 1, size).setPosition(a.x, a.y, a.z))
      m.setColorAt(n++, i === 0 ? FOLLOWED : SELECTED)
    }
    m.count = n
    m.visible = n > 0
    if (n === 0) return
    m.instanceMatrix.needsUpdate = true
    if (m.instanceColor) m.instanceColor.needsUpdate = true
    m.material.uniforms['uPulse']!.value = 0.78 + 0.12 * Math.sin(ctx.time * 1.6)
  }

  pick(ray: THREE.Raycaster): { selection: { kind: 'person'; id: number }; distance: number; point: THREE.Vector3 } | null {
    const { origin, direction } = ray.ray
    let best: Agent | null = null, bestAt = Infinity, missOf = Infinity
    for (const a of this.crowd.agents) {
      if (a.indoors) continue
      const h = a.clip.startsWith('sleep') || a.clip.startsWith('sit') || a.clip.startsWith('craftSit') ? 0.6 : a.scale * 1.7
      const ox = a.x - origin.x, oy = a.y + h * 0.5 - origin.y, oz = a.z - origin.z, along = ox * direction.x + oy * direction.y + oz * direction.z
      if (along < 0 || along > Math.min(ray.far, SIGHT)) continue
      // Distance from the ray to the standing axis, with a little help for small distant figures.
      const px = origin.x + direction.x * along - a.x, pz = origin.z + direction.z * along - a.z, py = Math.max(0, Math.abs(origin.y + direction.y * along - (a.y + h * 0.5)) - h * 0.45)
      const miss = Math.hypot(px, py, pz), allow = 0.3 * a.scale + along * 0.006
      if (miss > allow || along > bestAt + 1.5 || (along > bestAt - 1.5 && miss > missOf)) continue
      best = a; bestAt = along; missOf = miss
    }
    return best ? { selection: { kind: 'person', id: best.id }, distance: bestAt, point: new THREE.Vector3().copy(direction).multiplyScalar(bestAt).add(origin) } : null
  }

  dispose(): void {
    for (const m of this.meshes) { this.scene?.remove(m); m.geometry.dispose(); m.material.dispose(); (m.customDepthMaterial as THREE.Material).dispose() }
    if (this.marks) { this.scene?.remove(this.marks); this.marks.geometry.dispose(); this.marks.material.dispose(); this.marks.dispose() }
    this.anim?.dispose(); this.look?.dispose(); this.live?.dispose()
    this.meshes = []
    this.crowd.clear()
    if (current === this.crowd) current = null
  }
}
const FOLLOWED = new THREE.Color(0xf2e3bd), SELECTED = new THREE.Color(0xe9eef0)

function markers(): THREE.InstancedMesh<THREE.BufferGeometry, THREE.ShaderMaterial> {
  const g = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2)
  const m = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6, uniforms: { uPulse: { value: 1 } },
    vertexShader: 'varying vec2 vP; varying vec3 vC; void main() { vP = position.xz; vC = instanceColor; vec4 w = instanceMatrix * vec4(position, 1.); w.y += .07; gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: 'uniform float uPulse; varying vec2 vP; varying vec3 vC; void main() { float r = length(vP), w = fwidth(r); float a = smoothstep(.86 - w, .86 + w, r) * smoothstep(.95 + w, .95 - w, r) + .12 * smoothstep(.95, .2, r); gl_FragColor = vec4(vC, a * uPulse); }',
  })
  const out = new THREE.InstancedMesh(g, m, 2)
  out.name = 'people-marks'
  out.frustumCulled = false
  out.count = 0
  out.visible = false
  out.setColorAt(0, FOLLOWED)
  out.raycast = () => {}
  return out
}
export function createSurfacePeople(): SurfaceLayer { return new SurfacePeople() }
