/** Two kinds of ground cover: footprints of natural events, and the veil over what a people has not explored. */
import * as THREE from 'three'
import type { HazardKind } from '../../../sim/constants.ts'
import type { World } from '../../../sim/types.ts'
import { controlCells, PatchWriter, stencil } from './overlayField.ts'
import { LIFT, trianglesOf, type GroundShape } from './overlayShape.ts'
import { GLSL_OUTPUT, hashArray, ORDER, overlayMaterial, overlayMesh, packColor, type SharedUniforms } from './overlayShared.ts'
import { GLSL_NOISE } from './planetNoise.ts'

const CRACKS = 0, WAVES = 1, EMBERS = 2, SWIRL = 3, RINGS = 4, STIPPLE = 5
export const HAZARD_LOOK: Record<HazardKind, [color: number, pattern: number]> = {
  drought: [0xcf9f58, CRACKS], flood: [0x6aa6cc, WAVES], wildfire: [0xe8702f, EMBERS], storm: [0xc4d2da, SWIRL], hurricane: [0xe2eaee, SWIRL], eruption: [0xd9512f, EMBERS],
  earthquake: [0xe0b08e, RINGS], heatwave: [0xd9785f, STIPPLE], coldwave: [0xa9cfe6, STIPPLE], tsunami: [0x7fc0d8, RINGS], locusts: [0xa8a84f, STIPPLE], blight: [0x97913f, STIPPLE],
}

const hazardVertex = /* glsl */ `
attribute vec3 aArea; attribute vec4 aTint; attribute vec2 aLocal;
varying vec3 vPos; varying vec2 vLocal; varying float vWeight, vLod; flat varying vec4 vTint; flat varying float vPattern, vSeed;
void main() {
  // aArea: weight, pattern, seed. aLocal: position from the centre in planet radii.
  vPos = (modelMatrix * vec4(position, 1.0)).xyz; vLocal = aLocal; vWeight = aArea.x; vPattern = aArea.y; vSeed = aArea.z; vTint = aTint;
  vLod = log2(uDpr * pixelAt(max(uAlt, 0.02)));
  gl_Position = pulled(modelViewMatrix * vec4(position, 1.0));
}`
const hazardFragment = /* glsl */ `
varying vec3 vPos; varying vec2 vLocal; varying float vWeight, vLod; flat varying vec4 vTint; flat varying float vPattern, vSeed;
vec2 hash22(vec2 p) { vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973) + vSeed * 0.37); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }
/** Distance to the nearest edge between scattered cells: the lines of dried mud. */
float crackle(vec2 p) {
  vec2 i = floor(p), f = fract(p); float a = 9.0, b = 9.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 o = vec2(x, y); float d = length(o + 0.15 + 0.7 * hash22(i + o) - f); if (d < a) { b = a; a = d; } else b = min(b, d); }
  return b - a;
}
/** Scattered glowing points, each flickering in its own rhythm. x = core, y = glow. */
vec2 sparks(vec2 p, float share) {
  vec2 i = floor(p), h = hash22(i), q = fract(p) - (0.12 + 0.76 * h);
  float lit = step(fract(h.x * 7.3 + h.y * 3.1), share) * (0.55 + 0.45 * sin(uTime * (1.5 + h.x * 3.0) + h.y * 40.0)), d = length(q);
  return vec2(1.0 - smoothstep(0.05, 0.13, d), exp(-d * 9.0)) * lit;
}
void main() {
  // unit is a ground length of 8 to 16 px, so patterns keep their grain at every zoom.
  float edge = 0.3, severity = vTint.a, away = length(vLocal), unit = exp2(floor(vLod + 4.0));
  float px = (vWeight - edge) / max(fwidth(vWeight), 1e-5) / uDpr, inside = smoothstep(edge - 0.05, 0.75, vWeight);
  vec3 color = vTint.rgb;
  vec2 q = vLocal / unit;
  float ink = 0.0, glow = mix(0.45, 1.0, daylight(normalize(vPos))), body = mix(0.1, 0.24, severity) * (vPattern == ${SWIRL}.0 ? 0.35 : 1.0);
  if (vPattern == ${CRACKS}.0) ink = (1.0 - smoothstep(0.03, 0.09, crackle(q * 0.55))) * 0.42;
  else if (vPattern == ${WAVES}.0) ink = stripe(q.y * 0.8 + sin(q.x * 1.1 + uTime * 0.6) * 0.12, 0.16) * 0.55;
  else if (vPattern == ${EMBERS}.0) {
    // Scorched ground with points of fire, denser where it burns hardest.
    vec2 s = sparks(q * 0.9, inside * mix(0.3, 0.6, severity)) + sparks(q * 1.7 + 7.3, inside * 0.25);
    color = mix(vec3(0.05, 0.022, 0.012), color, min(1.0, s.x + s.y * 0.9)); color += vec3(1.0, 0.42, 0.1) * s.x * 0.9;
    ink = min(1.0, s.x + s.y * 0.6); glow = max(glow, ink); body *= 1.3;
  } else if (vPattern == ${SWIRL}.0) {
    // Three hairline arms. Dividing by the slope of the spiral gives the distance to the nearest arm in px.
    float t = atan(vLocal.y, vLocal.x) / 6.2831853 * 3.0 + log(away * 60.0 + 0.35) * 0.9 + uTime * 0.03, slope = length(vec2(0.4775 / max(away, 1e-4), 54.0 / (away * 60.0 + 0.35)));
    ink = (1.0 - smoothstep(0.5, 1.5, abs(fract(t + 0.5) - 0.5) / slope / exp2(vLod))) * smoothstep(0.004, 0.02, away) * 0.55;
  } else if (vPattern == ${RINGS}.0) ink = stripe((away / unit - uTime * 0.25) * 0.55, 0.12) * 0.6;
  else ink = (1.0 - smoothstep(0.13, 0.22, length(fract(mat2(0.8, 0.6, -0.6, 0.8) * q * 1.2) - 0.5))) * 0.5;
  float line = 1.0 - smoothstep(0.4, 1.4, abs(px));
  if (line > ink) color = vTint.rgb;
  float alpha = max(inside * max(body, ink * mix(0.6, 1.0, severity)), line * (vPattern == ${SWIRL}.0 ? 0.35 : 0.8)) * limb(vPos);
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(color * glow, alpha);
  ${GLSL_OUTPUT}
}`

export class HazardOverlay {
  readonly mesh: THREE.Mesh
  private readonly writer = new PatchWriter({ aArea: ['f32', 3], aLocal: ['f32', 2], aTint: ['u8', 4] })
  private readonly material: THREE.ShaderMaterial
  private key = 0
  constructor(shared: SharedUniforms) {
    this.material = overlayMaterial(shared, hazardVertex, hazardFragment)
    this.mesh = overlayMesh(this.writer.geometry, this.material, ORDER.hazards, 'hazards')
  }
  get empty(): boolean { return this.writer.indices === 0 }

  rebuild(world: World, shape: GroundShape, fine: number): boolean {
    let key = shape.key ^ fine
    for (const h of world.hazards) key = hashArray(h.cells, hashArray([h.id, h.cell, Math.round(h.severity * 50)], key))
    if (key === this.key) return false
    this.key = key
    const g = world.planet.grid, touching = trianglesOf(g), s = stencil(fine), P = g.pos
    const jobs: { tris: number[]; inside: Set<number>; hazard: World['hazards'] extends Iterable<infer H> ? H : never }[] = []
    let count = 0
    for (const hazard of world.hazards) {
      const inside = new Set(hazard.cells.length > 0 ? hazard.cells : [hazard.cell]), tris = new Set<number>(), gaps = new Map<number, number>()
      // Single untouched cells surrounded by struck ones would each get an outline of their own.
      for (const c of inside) for (let k = 0; k < 6; k++) { const m = g.neighbors[c * 6 + k]!; if (m >= 0 && !inside.has(m)) gaps.set(m, (gaps.get(m) ?? 0) + 1) }
      for (const [c, n] of gaps) if (n >= 5) inside.add(c)
      for (const c of inside) for (let k = -1; k < 6; k++) {
        const cell = k < 0 ? c : g.neighbors[c * 6 + k]!
        if (cell >= 0) for (let j = 0; j < 6; j++) { const t = touching[cell * 6 + j]!; if (t >= 0) tris.add(t) }
      }
      jobs.push({ tris: [...tris], inside, hazard })
      count += tris.size
    }
    const out = this.writer, cells = new Int32Array(12)
    out.begin(count * s.verts, count * s.index.length)
    const area = out.array('aArea') as Float32Array, local = out.array('aLocal') as Float32Array, tint = out.words('aTint')
    for (const { tris, inside, hazard } of jobs) {
      const look = HAZARD_LOOK[hazard.kind] ?? HAZARD_LOOK.drought, c = hazard.cell * 3, color = packColor(look[0], hazard.severity)
      const nx = P[c]!, ny = P[c + 1]!, nz = P[c + 2]!, flat = Math.hypot(nx, nz) || 1, ex = -nz / flat, ez = nx / flat, ux = -ny * nx / flat, uz = -ny * nz / flat
      for (const t of tris) {
        controlCells(g, t, cells)
        const base = out.patch(shape, t, s, LIFT * 0.7), pos = out.array('position')
        for (let i = 0; i < s.verts; i++) {
          const v = base + i
          let w = 0
          for (let k = 0; k < 12; k++) if (inside.has(cells[k]!)) w += s.weights[i * 12 + k]!
          area[v * 3] = w; area[v * 3 + 1] = look[1]; area[v * 3 + 2] = hazard.id % 17
          local[v * 2] = pos[v * 3]! * ex + pos[v * 3 + 2]! * ez
          local[v * 2 + 1] = pos[v * 3]! * ux + pos[v * 3 + 1]! * flat + pos[v * 3 + 2]! * uz
          tint[v] = color
        }
      }
    }
    out.commit()
    this.mesh.geometry = out.geometry
    return true
  }
  dispose(): void { this.writer.dispose(); this.material.dispose() }
}

const veilVertex = /* glsl */ `
attribute float aKnown;
varying vec3 vPos; varying float vKnown;
void main() { vPos = (modelMatrix * vec4(position, 1.0)).xyz; vKnown = aKnown; gl_Position = pulled(modelViewMatrix * vec4(position, 1.0)); }`
const veilFragment = GLSL_NOISE + /* glsl */ `
uniform float uSpacing;
varying vec3 vPos; varying float vKnown;
void main() {
  vec3 n = normalize(vPos);
  float ragged = noise(n * 0.45 / uSpacing).x * 0.6 + noise(n * 1.2 / uSpacing).x * 0.4;
  float k = vKnown + ragged * 0.2, hidden = 1.0 - smoothstep(0.3, 0.62, k);
  if (hidden < 0.004) discard;
  // Old paper: broad stains, fine fibre, a darker scorched rim and a few survey lines along the edge of the known.
  float stain = 0.5 + noise(n * 7.0).x * 0.4 + noise(n * 19.0).x * 0.22 + noise(n * 61.0).x * 0.12;
  float fibre = 0.5 + noise(n * vec3(330.0, 110.0, 330.0)).x * 0.5;
  vec3 paper = mix(vec3(0.036, 0.028, 0.019), vec3(0.092, 0.073, 0.05), stain) * (0.9 + fibre * 0.2);
  float rim = smoothstep(0.62, 0.42, k) * smoothstep(0.12, 0.36, k), lines = stripe(k * 11.0, 0.16) * smoothstep(0.03, 0.25, vKnown) * (1.0 - smoothstep(0.3, 0.42, k));
  paper = mix(paper, vec3(0.3, 0.23, 0.14), lines * 0.4) * (1.0 - rim * 0.35);
  gl_FragColor = vec4(paper * mix(0.5, 1.15, daylight(n)), hidden * 0.93 * smoothstep(-0.05, 0.12, dot(n, normalize(cameraPosition - vPos))));
  ${GLSL_OUTPUT}
}`

/** Knowledge from which signs and names are shown. */
export const KNOWN = 115
export class VeilOverlay {
  readonly mesh: THREE.Mesh
  /** Softened knowledge per cell, 0..255; below KNOWN the veil covers the ground. */
  known = new Uint8Array(0)
  private readonly material: THREE.ShaderMaterial
  private readonly uniforms = { uSpacing: { value: 1 } }
  private groundKey = 0
  private key = 0
  constructor(shared: SharedUniforms) {
    this.material = overlayMaterial(shared, veilVertex, veilFragment, this.uniforms)
    this.mesh = overlayMesh(new THREE.BufferGeometry(), this.material, ORDER.veil, 'veil')
  }
  /** maps: the knowledge to show; several are united. */
  rebuild(shape: GroundShape, maps: Uint32Array[]): boolean {
    const g = shape.planet.grid, n = g.count
    let key = shape.key
    for (const m of maps) key = hashArray(m, key)
    if (key === this.key && this.groundKey === shape.key) return false
    this.key = key
    if (this.groundKey !== shape.key) {
      this.groundKey = shape.key
      this.uniforms.uSpacing.value = shape.form.spacing
      this.mesh.geometry.dispose()
      const geometry = (this.mesh.geometry = new THREE.BufferGeometry()), pos = new Float32Array(n * 3)
      for (let c = 0; c < n; c++) {
        const r = 1 + Math.max(0, shape.form.height[c]!) * shape.form.scale + LIFT * 3
        for (let k = 0; k < 3; k++) pos[c * 3 + k] = g.pos[c * 3 + k]! * r
      }
      geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3))
      this.known = new Uint8Array(n)
      geometry.setAttribute('aKnown', new THREE.BufferAttribute(this.known, 1, true))
      geometry.setIndex(new THREE.BufferAttribute(g.triangles, 1))
    }
    let known = new Float32Array(n)
    for (let c = 0; c < n; c++) for (const m of maps) if (m[c >>> 5]! & (1 << (c & 31))) { known[c] = 1; break }
    for (let pass = 0; pass < 2; pass++) {
      const next = new Float32Array(n)
      for (let c = 0; c < n; c++) {
        let sum = known[c]! * 2, w = 2
        for (let k = 0; k < 6; k++) { const m = g.neighbors[c * 6 + k]!; if (m >= 0) { sum += known[m]!; w++ } }
        next[c] = sum / w
      }
      known = next
    }
    for (let c = 0; c < n; c++) this.known[c] = Math.round(known[c]! * 255)
    this.mesh.geometry.getAttribute('aKnown').needsUpdate = true
    return true
  }
  dispose(): void { this.mesh.geometry.dispose(); this.material.dispose() }
}
