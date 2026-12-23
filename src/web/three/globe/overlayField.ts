/**
 * Turns per-cell values into smooth areas. Cells are the control points of a Loop surface (quartic box spline), so
 * a border between two owners is a continuous curve instead of a hexagon outline. Only triangles near a change are
 * subdivided; everything else stays one triangle.
 */
import * as THREE from 'three'
import type { Grid } from '../../../sim/core/grid.ts'
import { acrossEdge, LIFT, radiusOf, type GroundShape } from './overlayShape.ts'

/** One subdivided triangle: barycentric corners, the 12 spline weights of every vertex and its small triangles. */
export interface Stencil { verts: number; bary: Float32Array; weights: Float32Array; index: Uint16Array }
const stencils = new Map<number, Stencil>()

export function stencil(n: number): Stencil {
  const hit = stencils.get(n)
  if (hit) return hit
  const bary: number[] = [], weights: number[] = [], index: number[] = []
  const inner = (u: number, v: number, w: number): number =>
    6 * u ** 4 + 24 * u ** 3 * (v + w) + 24 * u * u * (v * v + w * w) + 60 * u * u * v * w + 8 * u * (v ** 3 + w ** 3) + 36 * u * v * w * (v + w) + v ** 4 + w ** 4 + 6 * v * w * (v * v + w * w) + 12 * v * v * w * w
  const edge = (u: number, v: number, w: number): number =>
    u ** 4 + v ** 4 + 6 * u ** 3 * v + 6 * u * v ** 3 + 12 * u * u * v * v + 2 * u ** 3 * w + 2 * v ** 3 * w + 6 * u * u * v * w + 6 * u * v * v * w
  const corner = (u: number, v: number): number => u ** 4 + 2 * u ** 3 * v
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n - j; i++) {
    const v = i / n, w = j / n, u = 1 - v - w
    bary.push(u, v, w)
    for (const x of [
      inner(u, v, w), inner(v, w, u), inner(w, u, v), edge(u, v, w), edge(v, w, u), edge(w, u, v),
      corner(u, v), corner(u, w), corner(v, u), corner(v, w), corner(w, u), corner(w, v),
    ]) weights.push(x / 12)
  }
  const at = (i: number, j: number): number => j * (n + 1) - (j * (j - 1)) / 2 + i
  for (let j = 0; j < n; j++) for (let i = 0; i < n - j; i++) {
    index.push(at(i, j), at(i + 1, j), at(i, j + 1))
    if (i < n - j - 1) index.push(at(i + 1, j), at(i + 1, j + 1), at(i, j + 1))
  }
  const s: Stencil = { verts: bary.length / 3, bary: Float32Array.from(bary), weights: Float32Array.from(weights), index: Uint16Array.from(index) }
  stencils.set(n, s)
  return s
}

/** The 12 control cells of a triangle, in the order the stencil weights expect. */
export function controlCells(g: Grid, tri: number, out: Int32Array): void {
  const a = g.triangles[tri * 3]!, b = g.triangles[tri * 3 + 1]!, c = g.triangles[tri * 3 + 2]!
  const ab = acrossEdge(g, a, b, c), bc = acrossEdge(g, b, c, a), ca = acrossEdge(g, c, a, b)
  out[0] = a; out[1] = b; out[2] = c; out[3] = ab; out[4] = bc; out[5] = ca
  out[6] = acrossEdge(g, a, ab, b); out[7] = acrossEdge(g, a, ca, c)
  out[8] = acrossEdge(g, b, ab, a); out[9] = acrossEdge(g, b, bc, c)
  out[10] = acrossEdge(g, c, ca, a); out[11] = acrossEdge(g, c, bc, b)
}

const TYPES = { f32: Float32Array, u8: Uint8Array, u16: Uint16Array } as const
export type AttributeSpec = Record<string, [type: keyof typeof TYPES, size: number]>

/** Growable indexed geometry. Buffers are reused between rebuilds and only the used part is uploaded. */
export class PatchWriter {
  geometry = new THREE.BufferGeometry()
  verts = 0
  indices = 0
  private capacity = 0
  private indexCapacity = 0
  private readonly spec: AttributeSpec
  constructor(spec: AttributeSpec) { this.spec = spec }

  /** Starts a rebuild with room for this much. */
  begin(verts: number, indices: number): void {
    this.verts = this.indices = 0
    if (this.capacity > 0 && verts <= this.capacity && indices <= this.indexCapacity) return
    this.geometry.dispose()
    this.geometry = new THREE.BufferGeometry()
    this.capacity = Math.ceil(verts * 1.25) + 16
    this.indexCapacity = Math.ceil(indices * 1.25) + 16
    const all: AttributeSpec = { position: ['f32', 3], ...this.spec }
    for (const [name, [type, size]] of Object.entries(all)) this.geometry.setAttribute(name, new THREE.BufferAttribute(new TYPES[type](this.capacity * size), size, type !== 'f32'))
    this.geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(this.indexCapacity), 1))
  }
  array(name: string): THREE.TypedArray { return (this.geometry.getAttribute(name) as THREE.BufferAttribute).array }

  /** A four-byte attribute seen as one number per vertex, to write a packed colour at once. */
  words(name: string): Uint32Array { return new Uint32Array(this.array(name).buffer as ArrayBuffer) }

  /** Adds the subdivided triangle draped on the ground; returns its first vertex. */
  patch(shape: GroundShape, tri: number, s: Stencil, lift = LIFT): number {
    const g = shape.planet.grid, P = g.pos
    const a = g.triangles[tri * 3]!, b = g.triangles[tri * 3 + 1]!, c = g.triangles[tri * 3 + 2]!
    const ra = radiusOf(shape, a), rb = radiusOf(shape, b), rc = radiusOf(shape, c)
    const pos = this.array('position'), index = this.geometry.index!.array, base = this.verts
    for (let i = 0; i < s.verts; i++) {
      const u = s.bary[i * 3]!, v = s.bary[i * 3 + 1]!, w = s.bary[i * 3 + 2]!, o = (base + i) * 3
      const x = P[a * 3]! * u + P[b * 3]! * v + P[c * 3]! * w, y = P[a * 3 + 1]! * u + P[b * 3 + 1]! * v + P[c * 3 + 1]! * w, z = P[a * 3 + 2]! * u + P[b * 3 + 2]! * v + P[c * 3 + 2]! * w
      const k = (ra * u + rb * v + rc * w + lift) / Math.sqrt(x * x + y * y + z * z)
      pos[o] = x * k; pos[o + 1] = y * k; pos[o + 2] = z * k
    }
    for (let i = 0; i < s.index.length; i++) index[this.indices + i] = base + s.index[i]!
    this.verts += s.verts
    this.indices += s.index.length
    return base
  }
  /** Sends the used part of every buffer to the GPU. */
  commit(): void {
    this.geometry.setDrawRange(0, this.indices)
    for (const attribute of [this.geometry.index, ...Object.values(this.geometry.attributes)] as (THREE.BufferAttribute | null)[]) {
      if (!attribute) continue
      attribute.clearUpdateRanges()
      attribute.addUpdateRange(0, (attribute === this.geometry.index ? this.indices : this.verts) * attribute.itemSize)
      attribute.needsUpdate = true
    }
  }
  dispose(): void { this.geometry.dispose() }
}
