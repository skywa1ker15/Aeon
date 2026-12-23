/** Rivers as one ribbon mesh: smooth curves through the cells they drain, meandering, merging and widening downstream. */
import * as THREE from 'three'
import { hashInts } from '../../../sim/core/rng.ts'
import type { Planet } from '../../../sim/types.ts'
import { noiseAt } from './planetNoise.ts'
import { cellSpacing, hashInto, type PlanetShape } from './planetShape.ts'

/** Discharge below which a river is too small to draw from space. */
const LEAST = 1
const STEPS = 10

/** Changes when a course moves or a discharge changes noticeably; small seasonal wobble is ignored. */
export function riverKey(p: Planet): number {
  let h = hashInto(0x811c9dc5, p.downstream)
  for (let c = 0; c < p.river.length; c++) { const r = p.river[c]!; if (r >= LEAST) h = Math.imul(h ^ (c * 32 + Math.round(Math.log2(r) * 2)), 0x01000193) }
  return h
}
/** Half width in planet radii: larger than life, so that great rivers can be followed from orbit. */
const halfWidth = (discharge: number): number => Math.min(0.00085, 0.00008 + 0.00006 * Math.sqrt(discharge))

export function buildRivers(shape: PlanetShape, geometry: THREE.BufferGeometry): void {
  const p = shape.planet, g = p.grid, P = g.pos, spacing = cellSpacing(g)
  const drawn: number[] = [], fed = new Uint8Array(g.count)
  for (let c = 0; c < g.count; c++) {
    if (p.river[c]! < LEAST || p.water[c] !== 0 || p.downstream[c]! < 0) continue
    drawn.push(c)
    fed[p.downstream[c]!] = 1
  }
  const position: number[] = [], side: number[] = [], width: number[] = [], index: number[] = []
  // Bends come from moving whole control points and from a sideways swing that vanishes at both ends of a piece,
  // so pieces always join smoothly.
  const f = 1.7 / spacing, bend = spacing * 0.45
  const bent = (c: number): number[] => {
    const x = P[c * 3]!, y = P[c * 3 + 1]!, z = P[c * 3 + 2]!
    return [x + noiseAt(x * f + 3, y * f, z * f) * bend, y + noiseAt(x * f, y * f + 5, z * f) * bend, z + noiseAt(x * f, y * f, z * f + 7) * bend]
  }
  const mid = (a: number[], b: number[]): number[] => [(a[0]! + b[0]!) / 2, (a[1]! + b[1]!) / 2, (a[2]! + b[2]!) / 2]
  const spot = [0, 0, 0], tail = [0, 0, 0], head = [0, 0, 0]
  /** Quadratic curve a-b-c with the half width going from wa to wc; swing is its extra meander. */
  const curve = (a: number[], b: number[], c: number[], wa: number, wc: number, swing: number): void => {
    const base = position.length / 3
    // Across the chord, along the ground.
    let nx = a[1]! * (c[2]! - a[2]!) - a[2]! * (c[1]! - a[1]!), ny = a[2]! * (c[0]! - a[0]!) - a[0]! * (c[2]! - a[2]!), nz = a[0]! * (c[1]! - a[1]!) - a[1]! * (c[0]! - a[0]!)
    const nl = swing / Math.max(1e-12, Math.hypot(nx, ny, nz))
    nx *= nl; ny *= nl; nz *= nl
    const point = (t: number, out: number[]): void => {
      const s = 1 - t, sin = Math.sin(Math.PI * t), k = sin * sin * Math.sin(3 * Math.PI * t)
      const x = a[0]! * s * s + 2 * b[0]! * s * t + c[0]! * t * t + nx * k, y = a[1]! * s * s + 2 * b[1]! * s * t + c[1]! * t * t + ny * k, z = a[2]! * s * s + 2 * b[2]! * s * t + c[2]! * t * t + nz * k
      const l = 1 / Math.sqrt(x * x + y * y + z * z)
      out[0] = x * l; out[1] = y * l; out[2] = z * l
    }
    for (let i = 0; i <= STEPS; i++) {
      const t = i / STEPS
      point(t, spot); point(Math.max(0, t - 0.03), tail); point(Math.min(1, t + 0.03), head)
      const dx = head[0]! - tail[0]!, dy = head[1]! - tail[1]!, dz = head[2]! - tail[2]!
      const sx = spot[1]! * dz - spot[2]! * dy, sy = spot[2]! * dx - spot[0]! * dz, sz = spot[0]! * dy - spot[1]! * dx
      const l = 1 / Math.max(1e-12, Math.hypot(sx, sy, sz)), w = wa + (wc - wa) * t
      for (const e of [w, -w]) { position.push(spot[0]!, spot[1]!, spot[2]!); side.push(sx * l, sy * l, sz * l); width.push(e) }
      if (i < STEPS) { const o = base + i * 2; index.push(o, o + 1, o + 2, o + 2, o + 1, o + 3) }
    }
  }
  /** Meander of a piece, seeded by its cell: to one side or the other. */
  const swing = (c: number): number => spacing * 0.16 * ((hashInts(shape.seedHash, c) % 2000) / 1000 - 1)
  for (const c of drawn) {
    const d = p.downstream[c]!, from = bent(c), to = bent(d), half = mid(from, to), w = halfWidth(p.river[c]!)
    if (!fed[c]) curve(from, mid(from, half), half, w * 0.3, w, swing(c) / 2)
    // Continue through the next cell, or run out into the sea or lake; the shader fades it at the real shore.
    const next = p.water[d] === 0 && p.river[d]! >= LEAST ? p.downstream[d]! : -1
    if (next >= 0) curve(half, to, mid(to, bent(next)), w, Math.max(w, halfWidth(p.river[d]!)), swing(d))
    else curve(half, mid(half, to), to, w, w * 1.3, 0)
  }
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3))
  geometry.setAttribute('aSide', new THREE.Float32BufferAttribute(side, 3))
  geometry.setAttribute('aWidth', new THREE.Float32BufferAttribute(width, 1))
  geometry.setIndex(index)
}
