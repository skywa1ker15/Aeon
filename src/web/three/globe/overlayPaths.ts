/**
 * Every line on the globe: trade routes with their traffic, journeys of people, marching armies. Each path is one row of a
 * float texture sampled at equal distances, so one instanced ribbon and one instanced dot follow it entirely on the GPU.
 */
import * as THREE from 'three'
import { distanceKm } from '../../../sim/core/geo.ts'
import { hashInts, Rng } from '../../../sim/core/rng.ts'
import type { HistoricalEvent, World } from '../../../sim/types.ts'
import { LIFT, radiusOf, type GroundShape } from './overlayShape.ts'
import { GLSL_OUTPUT, hashArray, ORDER, overlayMaterial, overlayMesh, TONE, writeColor, type SharedUniforms } from './overlayShared.ts'

const SAMPLES = 160, MAX_ROUTES = 260, MAX_JOURNEYS = 70, MAX_MARCHES = 60, MAX_ROWS = MAX_ROUTES + MAX_JOURNEYS + MAX_MARCHES, MAX_DOTS = 900
/** Years a migration stays visible. */
const JOURNEY_YEARS = 12
const LAND = 0, SEA = 1, JOURNEY = 2, MARCH = 3, PLAN = 4

const FETCH = /* glsl */ `
uniform sampler2D uPaths;
vec3 pathAt(float row, float t) {
  float x = clamp(t, 0.0, 1.0) * ${SAMPLES - 1}.0; int i = int(min(x, ${SAMPLES - 2}.0));
  return mix(texelFetch(uPaths, ivec2(i, int(row)), 0).xyz, texelFetch(uPaths, ivec2(i + 1, int(row)), 0).xyz, x - float(i));
}`
const lineVertex = FETCH + /* glsl */ `
attribute vec4 aLine, aTint; attribute vec2 aShift;
varying vec3 vPos; varying vec4 vTint; varying float vSide, vAlong, vHalf, vLod; flat varying float vStyle, vLength, vPhase;
void main() {
  // aLine: row, half width in px, style, length in planet radii. aShift: sideways offset in px, phase.
  float t = position.x; int i = int(t * ${SAMPLES - 1}.0 + 0.5), row = int(aLine.x);
  vec3 here = texelFetch(uPaths, ivec2(i, row), 0).xyz, back = texelFetch(uPaths, ivec2(max(i - 1, 0), row), 0).xyz, ahead = texelFetch(uPaths, ivec2(min(i + 1, ${SAMPLES - 1}), row), 0).xyz;
  vPos = (modelMatrix * vec4(here, 1.0)).xyz;
  vec4 clip = pulled(modelViewMatrix * vec4(here, 1.0)), a = projectionMatrix * modelViewMatrix * vec4(back, 1.0), b = projectionMatrix * modelViewMatrix * vec4(ahead, 1.0);
  vec2 along = (b.xy / b.w - a.xy / a.w) * uView;
  vec2 normal = length(along) > 1e-5 ? normalize(vec2(-along.y, along.x)) : vec2(0.0, 1.0);
  float zoom = mix(1.35, 0.85, smoothstep(0.2, 2.2, uAlt));
  float taper = aLine.z == ${JOURNEY}.0 ? mix(0.35, 1.0, t) : 1.0;
  vHalf = aLine.y * zoom * taper;
  float reach = (vHalf + 1.5) * uDpr;
  clip.xy += normal * (position.y * reach + aShift.x * zoom * uDpr) * 2.0 / uView * clip.w;
  gl_Position = clip;
  vSide = position.y * (vHalf + 1.5); vAlong = t; vTint = aTint; vStyle = aLine.z; vLength = aLine.w; vPhase = aShift.y;
  vLod = log2(uDpr * pixelAt(max(uAlt, 0.02)));
}`
const lineFragment = /* glsl */ `
varying vec3 vPos; varying vec4 vTint; varying float vSide, vAlong, vHalf, vLod; flat varying float vStyle, vLength, vPhase;
void main() {
  float d = abs(vSide), ink = 1.0 - smoothstep(vHalf - 0.5, vHalf + 0.5, d), alpha = vTint.a, run = vAlong * vLength;
  vec3 color = vTint.rgb;
  if (vStyle == ${SEA}.0) ink *= groundStripe(run, vLod + 3.6, 0.55);
  else if (vStyle == ${JOURNEY}.0) {
    // A slow pulse runs from the old home to the new one.
    float head = fract(uTime * 0.09 + vPhase), pulse = exp(-pow((vAlong - head) * 9.0, 2.0));
    ink *= max(groundStripe(run, vLod + 2.6, 0.4), smoothstep(0.3, 0.9, pulse));
    alpha *= smoothstep(0.0, 0.2, vAlong) * (0.5 + pulse * 0.9); color *= 1.0 + pulse * 0.15;
  } else if (vStyle == ${MARCH}.0) {
    float t = run - vSide * sign(vSide) * exp2(vLod) * 0.9 - uTime * exp2(floor(vLod + 3.6)) * 0.35;
    ink *= groundStripe(t, vLod + 3.6, 0.62);
  } else if (vStyle == ${PLAN}.0) ink *= groundStripe(run, vLod + 2.9, 0.36);
  float casing = (1.0 - smoothstep(vHalf, vHalf + 1.5, d)) * (vStyle == ${LAND}.0 ? 0.4 : 0.16);
  alpha *= limb(vPos);
  float a = max(ink, casing) * alpha;
  if (a < 0.004) discard;
  gl_FragColor = vec4(mix(vec3(0.006, 0.008, 0.008), color, ink / max(ink, casing + 1e-4)) * mix(0.55, 1.0, daylight(normalize(vPos))), a);
  ${GLSL_OUTPUT}
}`
const dotVertex = FETCH + /* glsl */ `
attribute vec4 aDot, aTint;
varying vec2 vUv; varying vec4 vTint;
void main() {
  // aDot: row, phase, laps per second (sign = direction), size in px.
  float t = fract(aDot.y + uTime * aDot.z);
  vec3 p = pathAt(aDot.x, t), q = pathAt(aDot.x, t + 0.01) - pathAt(aDot.x, t - 0.01);
  vec4 clip = pulled(modelViewMatrix * vec4(p, 1.0));
  vec4 a = projectionMatrix * modelViewMatrix * vec4(p + q, 1.0);
  vec2 along = (a.xy / a.w - clip.xy / clip.w) * uView * sign(aDot.z);
  along = length(along) > 1e-5 ? normalize(along) : vec2(1.0, 0.0);
  float size = aDot.w * mix(1.5, 0.8, smoothstep(0.15, 2.0, uAlt)) * uDpr;
  vec2 corner = position.xy;
  clip.xy += (along * corner.x * 1.9 + vec2(-along.y, along.x) * corner.y) * size * 2.0 / uView * clip.w;
  gl_Position = clip;
  vUv = corner; vTint = aTint; vTint.a *= smoothstep(0.0, 0.06, t) * smoothstep(1.0, 0.94, t) * limb((modelMatrix * vec4(p, 1.0)).xyz);
}`
const dotFragment = /* glsl */ `
varying vec2 vUv; varying vec4 vTint;
void main() {
  // Bright head with a short wake behind it.
  vec2 p = vec2(vUv.x < 0.35 ? (vUv.x - 0.35) * 0.62 : (vUv.x - 0.35) * 1.54, vUv.y);
  float r = length(p), core = 1.0 - smoothstep(0.3, 0.55, length(vec2((vUv.x - 0.35) * 1.9, vUv.y))), wake = pow(max(0.0, 1.0 - r), 2.0) * 0.5;
  float a = max(core, wake) * vTint.a;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vTint.rgb * (1.0 + core * 0.5), a);
  ${GLSL_OUTPUT}
}`

interface Row { points: Float32Array; width: number; style: number; color: number; alpha: number; shift: number; length: number }

export class PathOverlay {
  readonly routes: THREE.Mesh
  readonly traffic: THREE.Mesh
  readonly moves: THREE.Mesh
  routeCount = 0
  moveCount = 0
  private readonly data = new Float32Array(SAMPLES * MAX_ROWS * 4)
  private readonly texture = new THREE.DataTexture(this.data, SAMPLES, MAX_ROWS, THREE.RGBAFormat, THREE.FloatType)
  private readonly lineMaterial: THREE.ShaderMaterial
  private readonly dotMaterial: THREE.ShaderMaterial
  private keys = { routes: 0, moves: 0 }
  constructor(shared: SharedUniforms) {
    const paths = { uPaths: { value: this.texture } }
    this.lineMaterial = overlayMaterial(shared, lineVertex, lineFragment, paths)
    this.dotMaterial = overlayMaterial(shared, dotVertex, dotFragment, paths)
    this.routes = overlayMesh(ribbon(MAX_ROUTES), this.lineMaterial, ORDER.lines, 'routes')
    this.moves = overlayMesh(ribbon(MAX_JOURNEYS + MAX_MARCHES), this.lineMaterial, ORDER.lines, 'moves')
    const dots = new THREE.InstancedBufferGeometry()
    dots.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3))
    dots.setIndex([0, 1, 2, 0, 2, 3])
    dots.setAttribute('aDot', new THREE.InstancedBufferAttribute(new Float32Array(MAX_DOTS * 4), 4))
    dots.setAttribute('aTint', new THREE.InstancedBufferAttribute(new Uint8Array(MAX_DOTS * 4), 4, true))
    dots.instanceCount = 0
    this.traffic = overlayMesh(dots, this.dotMaterial, ORDER.traffic, 'traffic')
  }

  rebuildRoutes(world: World, shape: GroundShape): boolean {
    const open = world.tradeRoutes.filter((r) => r.closedTick < 0 && world.settlements.has(r.from) && world.settlements.has(r.to)).sort((a, b) => b.volume - a.volume || a.id - b.id).slice(0, MAX_ROUTES)
    let key = shape.key
    // Volume in quarter octaves: small swings do not trigger a rebuild.
    for (const r of open) key = hashArray([r.id, Math.round(Math.log2(1 + r.volume) * 4), r.blockedBy, r.path.length, world.settlements.must(r.from).cell, world.settlements.must(r.to).cell], key)
    if (key === this.keys.routes) return false
    this.keys.routes = key
    const top = Math.max(1, open[0]?.volume ?? 1), dots = this.traffic.geometry as THREE.InstancedBufferGeometry
    const dot = dots.getAttribute('aDot').array as Float32Array, tint = dots.getAttribute('aTint').array as Uint8Array
    let nDots = 0
    const rows = open.map((r, row): Row => {
      const share = Math.sqrt(Math.max(0, r.volume) / top), blocked = r.blockedBy > 0
      const points = samplePath(shape, joined(world.settlements.must(r.from).cell, r.path, world.settlements.must(r.to).cell)), length = lengthOf(points)
      const rng = new Rng(hashInts(world.meta.seedHash, r.id, 71))
      const n = blocked || r.volume <= 0 ? 0 : Math.min(9, 1 + Math.round(share * (2 + length * 9)))
      for (let i = 0; i < n && nDots < MAX_DOTS; i++, nDots++) {
        dot.set([row, (i + rng.next() * 0.6) / n, ((r.bySea ? 0.016 : 0.009) / Math.max(length, 0.04)) * (i % 2 ? -1 : 1) * rng.range(0.85, 1.15), 2.3 + share * 2.1], nDots * 4)
        writeColor(tint, nDots * 4, r.bySea ? 0xdff0f4 : 0xffe2ae, 0.95)
      }
      return { points, length, width: 0.45 + share * 0.7, style: r.bySea ? SEA : LAND, color: blocked ? TONE.ember : r.bySea ? TONE.water : TONE.road, alpha: blocked ? 0.5 : 0.36 + share * 0.38, shift: rng.range(-1.2, 1.2) }
    })
    dots.instanceCount = nDots
    dots.getAttribute('aDot').needsUpdate = dots.getAttribute('aTint').needsUpdate = true
    this.routeCount = rows.length
    this.write(this.routes, rows, 0)
    return true
  }

  rebuildMoves(world: World, shape: GroundShape, show: { journeys: boolean; marches: boolean }): boolean {
    const rows: Row[] = [], tick = world.tick
    let key = hashArray([tick, show.journeys ? 1 : 0, show.marches ? 1 : 0], shape.key)
    const journeys: { a: number; b: number; alpha: number; plan: boolean; id: number }[] = []
    for (let i = world.history.recent.length - 1; show.journeys && i >= 0 && journeys.length < MAX_JOURNEYS / 2; i--) {
      const e = world.history.recent[i]!, age = (tick - e.tick) / 4
      if (age > JOURNEY_YEARS) break
      if (e.type !== 'migration' && e.type !== 'settlement_founded') continue
      const ends = journeyEnds(world, e)
      if (ends) journeys.push({ a: ends[0], b: ends[1], alpha: 1 - age / JOURNEY_YEARS, plan: false, id: e.id })
    }
    if (show.journeys) for (const s of world.settlements) {
      if (journeys.length >= MAX_JOURNEYS) break
      if (s.endedTick < 0 && s.mobile && s.destCell >= 0 && s.destCell !== s.cell) journeys.push({ a: s.cell, b: s.destCell, alpha: 0.9, plan: true, id: s.id })
    }
    for (const j of journeys) {
      key = hashArray([j.a, j.b, j.id], key)
      const points = arc(shape, j.a, j.b, j.plan ? 0.1 : 0.2)
      rows.push({ points, length: lengthOf(points), width: j.plan ? 0.8 : 1.05, style: j.plan ? PLAN : JOURNEY, color: j.plan ? TONE.bone : TONE.path, alpha: 0.25 + j.alpha * 0.6, shift: 0 })
    }
    if (show.marches) for (const army of world.armies) {
      if (rows.length >= MAX_JOURNEYS + MAX_MARCHES) break
      if (army.targetCell < 0 || army.targetCell === army.cell || army.state === 'occupying' || army.state === 'mustering') continue
      key = hashArray([army.id, army.cell, army.targetCell, army.path.length], key)
      const points = samplePath(shape, joined(army.cell, army.path, army.targetCell))
      rows.push({ points, length: lengthOf(points), width: 1.6, style: MARCH, color: army.state === 'returning' ? TONE.bone : TONE.ember, alpha: army.state === 'returning' ? 0.5 : 0.95, shift: 0 })
    }
    if (key === this.keys.moves) return false
    this.keys.moves = key
    this.moveCount = rows.length
    this.write(this.moves, rows, MAX_ROUTES)
    return true
  }

  private write(mesh: THREE.Mesh, rows: Row[], firstRow: number): void {
    const g = mesh.geometry as THREE.InstancedBufferGeometry, line = g.getAttribute('aLine').array as Float32Array, tint = g.getAttribute('aTint').array as Uint8Array, shift = g.getAttribute('aShift').array as Float32Array
    rows.forEach((r, i) => {
      this.data.set(r.points, (firstRow + i) * SAMPLES * 4)
      line.set([firstRow + i, r.width, r.style, r.length], i * 4)
      writeColor(tint, i * 4, r.color, r.alpha)
      shift[i * 2] = r.shift
      shift[i * 2 + 1] = (i * 0.618) % 1
    })
    for (const name of ['aLine', 'aTint', 'aShift']) g.getAttribute(name).needsUpdate = true
    g.instanceCount = rows.length
    if (rows.length > 0) this.texture.needsUpdate = true
  }
  dispose(): void {
    for (const m of [this.routes, this.traffic, this.moves]) m.geometry.dispose()
    this.lineMaterial.dispose(); this.dotMaterial.dispose(); this.texture.dispose()
  }
}

function ribbon(max: number): THREE.InstancedBufferGeometry {
  const g = new THREE.InstancedBufferGeometry(), at = new Float32Array(SAMPLES * 6), index: number[] = []
  for (let i = 0; i < SAMPLES; i++) {
    at.set([i / (SAMPLES - 1), -1, 0, i / (SAMPLES - 1), 1, 0], i * 6)
    if (i < SAMPLES - 1) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2)
  }
  g.setAttribute('position', new THREE.BufferAttribute(at, 3))
  g.setIndex(index)
  g.setAttribute('aLine', new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4))
  g.setAttribute('aTint', new THREE.InstancedBufferAttribute(new Uint8Array(max * 4), 4, true))
  g.setAttribute('aShift', new THREE.InstancedBufferAttribute(new Float32Array(max * 2), 2))
  g.instanceCount = 0
  return g
}

/** Start, path and end as one list without repeats. */
function joined(from: number, path: number[], to: number): number[] {
  const out = [from]
  for (const c of path) if (c !== out[out.length - 1]) out.push(c)
  if (out[out.length - 1] !== to) out.push(to)
  return out
}

/**
 * Where a journey began and ended. Events record the cell people left as `fromCellId`. Older ones only name the place they
 * came from, which may have moved since: it counts as long as it still lies at the recorded distance. Null when the start is unknown.
 */
export function journeyEnds(world: World, e: HistoricalEvent): [number, number] | null {
  const p = world.planet, n = p.grid.count, cell = e.cell, from = e.data['fromCellId']
  if (cell < 0 || cell >= n) return null
  if (typeof from === 'number') return from >= 0 && from < n && from !== cell ? [from, cell] : null
  // A founding names the new place first and the old one second, a flight the other way round.
  const old = world.settlements.get(e.settlements[e.type === 'settlement_founded' ? 1 : 0] ?? 0)?.cell ?? -1, km = e.data['distanceKm']
  if (e.settlements.length < 2 || old < 0 || old === cell || typeof km !== 'number') return null
  return Math.abs(distanceKm(p, old, cell) - km) <= 1 ? [old, cell] : null
}

/** Smooths a cell path into a flowing line along the ground, sampled at equal distances (xyz + unused w). */
function samplePath(shape: GroundShape, cells: number[]): Float32Array {
  const P = shape.planet.grid.pos, n = cells.length
  let x = new Float64Array(n * 4)
  cells.forEach((c, i) => x.set([P[c * 3]!, P[c * 3 + 1]!, P[c * 3 + 2]!, radiusOf(shape, c)], i * 4))
  // Averaging passes remove the zigzag of walking from cell to cell; the ends stay put.
  for (let pass = 0; pass < 3; pass++) {
    const y = x.slice()
    for (let i = 1; i < n - 1; i++) for (let k = 0; k < 4; k++) y[i * 4 + k] = x[i * 4 + k]! * 0.5 + (x[(i - 1) * 4 + k]! + x[(i + 1) * 4 + k]!) * 0.25
    x = y
  }
  const total = new Float64Array(n)
  for (let i = 1; i < n; i++) total[i] = total[i - 1]! + Math.hypot(x[i * 4]! - x[i * 4 - 4]!, x[i * 4 + 1]! - x[i * 4 - 3]!, x[i * 4 + 2]! - x[i * 4 - 2]!)
  const out = new Float32Array(SAMPLES * 4)
  for (let s = 0, i = 0; s < SAMPLES; s++) {
    const d = (total[n - 1]! * s) / (SAMPLES - 1)
    while (i < n - 2 && total[i + 1]! < d) i++
    const t = n < 2 ? 0 : Math.max(0, Math.min(1, (d - total[i]!) / (total[i + 1]! - total[i]! || 1)))
    // Catmull-Rom through the smoothed points.
    const at = (j: number, k: number): number => x[Math.max(0, Math.min(n - 1, j)) * 4 + k]!
    const v = [0, 1, 2, 3].map((k) => { const p0 = at(i - 1, k), p1 = at(i, k), p2 = at(i + 1, k), p3 = at(i + 2, k); return p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0))) })
    const k = (v[3]! + LIFT * 1.6) / Math.hypot(v[0]!, v[1]!, v[2]!)
    out.set([v[0]! * k, v[1]! * k, v[2]! * k, 0], s * 4)
  }
  return out
}

/** Great circle between two cells, raised in the middle in proportion to its length. */
function arc(shape: GroundShape, from: number, to: number, height: number): Float32Array {
  const P = shape.planet.grid.pos, out = new Float32Array(SAMPLES * 4)
  const a = new THREE.Vector3().fromArray(P, from * 3), b = new THREE.Vector3().fromArray(P, to * 3), angle = Math.max(a.angleTo(b), 1e-5), v = new THREE.Vector3()
  const r0 = radiusOf(shape, from), r1 = radiusOf(shape, to)
  for (let s = 0; s < SAMPLES; s++) {
    const t = s / (SAMPLES - 1)
    v.copy(a).multiplyScalar(Math.sin((1 - t) * angle)).addScaledVector(b, Math.sin(t * angle)).normalize()
    v.multiplyScalar(r0 * (1 - t) + r1 * t + LIFT * 1.6 + 4 * t * (1 - t) * Math.min(0.055, angle * height))
    out.set([v.x, v.y, v.z, 0], s * 4)
  }
  return out
}
function lengthOf(p: Float32Array): number {
  let d = 0
  for (let i = 1; i < SAMPLES; i++) d += Math.hypot(p[i * 4]! - p[i * 4 - 4]!, p[i * 4 + 1]! - p[i * 4 - 3]!, p[i * 4 + 2]! - p[i * 4 - 2]!)
  return d
}
