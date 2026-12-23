import * as THREE from 'three'
import { createFaunaMaterial } from './faunaMaterial.ts'
import type { FaunaMaterial } from './faunaMaterial.ts'
import { writePose } from './faunaLife.ts'
import type { Animal, Group } from './faunaLife.ts'
import type { Body } from './faunaBodies.ts'

const matrix = new THREE.Matrix4(), at = new THREE.Vector3(), turn = new THREE.Quaternion(), size = new THREE.Vector3(), euler = new THREE.Euler(0, 0, 0, 'YXZ')

/**
 * Draws every animal of the stage in one multi-draw call (plus one per shadow map): all bodies, near and
 * far versions, share one vertex buffer and one material.
 */
export class FaunaBatch {
  readonly mesh: THREE.BatchedMesh
  private readonly look: FaunaMaterial
  private readonly ids = new Map<Body, [number, number]>()

  constructor(bodies: readonly Body[], animals: number) {
    let verts = 0, tris = 0
    for (const b of bodies) for (const g of b.lods) { verts += g.getAttribute('position').count; tris += g.index!.count }
    this.look = createFaunaMaterial(animals)
    this.mesh = new THREE.BatchedMesh(animals, verts, tris, this.look.material)
    this.mesh.name = 'fauna'
    this.mesh.customDepthMaterial = this.look.depth
    this.mesh.castShadow = this.mesh.receiveShadow = true
    this.mesh.frustumCulled = false
    // Paddocks, yards and paths are painted over the terrain at order 1; animals stand on top of them.
    this.mesh.renderOrder = 3
    this.mesh.sortObjects = false
    for (const b of bodies) this.ids.set(b, [this.mesh.addGeometry(b.lods[0]), this.mesh.addGeometry(b.lods[1])])
    const first = this.ids.get(bodies[0]!)![0]
    for (let i = 0; i < animals; i++) this.mesh.setVisibleAt(this.mesh.addInstance(first), false)
  }

  /** `scale` is screen height over twice the tangent of half the view angle; `near` the pixel size that earns the detailed body. */
  write(groups: readonly Group[], eye: THREE.Vector3, scale: number, near: number, time: number): void {
    const mesh = this.mesh, pose = this.look.pose
    for (const g of groups) {
      const d = g.body.dims, ids = this.ids.get(g.body)!, extent = Math.max(d.length, d.height, d.width * 1.4)
      for (const a of g.animals) {
        const px = a.on ? (extent * a.size * scale) / Math.max(0.1, Math.hypot(a.x - eye.x, a.y - eye.y, a.z - eye.z)) : 0
        const lod = px < 1.4 ? 2 : px > near * (a.lod === 0 ? 0.85 : 1.1) ? 0 : 1
        if (lod !== a.lod) {
          mesh.setVisibleAt(a.slot, lod < 2)
          if (lod < 2) mesh.setGeometryIdAt(a.slot, ids[lod as 0 | 1])
          a.lod = lod
        }
        if (lod === 2) continue
        mesh.setMatrixAt(a.slot, matrix.compose(at.set(a.x, a.y, a.z), turn.setFromEuler(euler.set(-a.pitch, a.yaw, a.bank)), size.setScalar(a.size)))
        writePose(pose, g, a)
      }
    }
    this.look.flush(time)
  }
  dispose(): void {
    this.mesh.removeFromParent()
    this.mesh.dispose()
    this.look.dispose()
  }
}

/** Nearest visible animal along a ray, by a sphere around its body that never gets smaller than a few pixels. */
export function pickAnimal(groups: readonly Group[], ray: THREE.Ray): { group: Group; animal: Animal; distance: number; point: THREE.Vector3 } | null {
  let best: { group: Group; animal: Animal; distance: number; point: THREE.Vector3 } | null = null
  for (const g of groups) for (const a of g.animals) {
    if (!a.on || a.lod === 2) continue
    const d = g.body.dims
    at.set(a.x, a.y + d.height * a.size * 0.55, a.z).sub(ray.origin)
    const along = at.dot(ray.direction)
    if (along <= 0 || (best && along > best.distance)) continue
    const r = Math.max(d.length * a.size * 0.5, along * 0.007), off = at.lengthSq() - along * along
    if (off < r * r) best = { group: g, animal: a, distance: along, point: ray.at(along, new THREE.Vector3()) }
  }
  return best
}
