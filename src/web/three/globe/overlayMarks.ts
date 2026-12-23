/** Places as small drawn signs of constant screen size: settlements, ruins, armies, battle sites, historical landmarks, and the rings around what is selected or followed. */
import * as THREE from 'three'
import type { Selection } from '../../state/store.ts'
import type { World } from '../../../sim/types.ts'
import { LIFT, radiusOf, type GroundShape } from './overlayShape.ts'
import { GLSL_OUTPUT, hashArray, ORDER, overlayMaterial, overlayMesh, TONE, writeColor, type SharedUniforms } from './overlayShared.ts'

const TENT = 0, CAMP = 1, VILLAGE = 2, TOWN = 3, CITY = 4, METROPOLIS = 5, RUIN = 6, BATTLE = 7, ARMY = 8, LANDMARK = 9, SELECTED = 10, FOLLOWED = 11
const KIND = { band: TENT, camp: CAMP, village: VILLAGE, town: TOWN, city: CITY, metropolis: METROPOLIS } as const
/** Index into the visibility uniform. */
export const GROUP = { places: 0, war: 1, history: 2, always: 3 } as const
const MAX_MARKS = 900
/** Years a battle site stays marked after its war. */
const BATTLE_YEARS = 12

const vertex = /* glsl */ `
uniform vec4 uShow;
attribute vec3 aPos; attribute vec4 aMark, aInfo, aTint;
varying vec2 vP; varying vec4 vTint; varying float vR; flat varying float vKind, vCapital, vSiege;
void main() {
  // aMark: kind, radius in px, distance to the nearest more important mark (radians), group. aInfo: offset in px, capital, besieged.
  vec4 mv = modelViewMatrix * vec4(aPos, 1.0);
  float zoom = mix(1.25, 0.72, smoothstep(0.15, 1.9, uAlt)), pixel = pixelAt(-mv.z) * uDpr, room = aMark.z / pixel;
  vR = aMark.y * zoom;
  vTint = aTint;
  vTint.a *= limb((modelMatrix * vec4(aPos, 1.0)).xyz) * smoothstep(vR * 1.9 + 3.0, vR * 1.9 + 8.0, room) * uShow[int(aMark.w)];
  vKind = aMark.x; vCapital = aInfo.z; vSiege = aInfo.w;
  float reach = vR * (vSiege > 0.5 ? 2.4 : 1.35) + 5.0;
  vP = position.xy * reach;
  vec4 clip = projectionMatrix * mv;
  clip.xy += (vP + aInfo.xy * zoom) * uDpr * 2.0 / uView * clip.w;
  gl_Position = vTint.a < 0.01 ? vec4(2.0, 2.0, 2.0, 1.0) : clip;
}`
const fragment = /* glsl */ `
varying vec2 vP; varying vec4 vTint; varying float vR; flat varying float vKind, vCapital, vSiege;
const vec3 INK = vec3(0.004, 0.006, 0.006), BONE = vec3(0.83, 0.81, 0.75), SUN = vec3(0.74, 0.37, 0.11), EMBER = vec3(0.69, 0.13, 0.07);
vec4 acc;
/** Paints over what is there. d is a signed distance in px. */
void paint(vec3 c, float d, float a) {
  a *= 1.0 - smoothstep(-0.6, 0.6, d);
  float under = acc.a * (1.0 - a), sum = a + under;
  acc = vec4((c * a + acc.rgb * under) / max(sum, 1e-4), sum);
}
float segment(vec2 p, vec2 a, vec2 b) { vec2 q = p - a, e = b - a; return length(q - e * clamp(dot(q, e) / dot(e, e), 0.0, 1.0)); }
float triangle(vec2 p, vec2 a, vec2 b, vec2 c) {
  vec2 e0 = b - a, e1 = c - b, e2 = a - c, v0 = p - a, v1 = p - b, v2 = p - c;
  float d = min(min(segment(p, a, b), segment(p, b, c)), segment(p, c, a)), s = sign(e0.x * e2.y - e0.y * e2.x);
  float side = min(min(s * (v0.x * e0.y - v0.y * e0.x), s * (v1.x * e1.y - v1.y * e1.x)), s * (v2.x * e2.y - v2.y * e2.x));
  return side > 0.0 ? -d : d;
}
float star(vec2 p, float r) {
  float a = atan(p.x, p.y), k = 6.2831853 / 5.0; a = abs(mod(a + k * 0.5, k) - k * 0.5);
  vec2 q = length(p) * vec2(sin(a), cos(a)), tip = vec2(0.0, r), dent = r * 0.46 * vec2(sin(k * 0.5), cos(k * 0.5)), e = dent - tip;
  return (q.x * e.y - q.y * e.x - (tip.x * e.y - tip.y * e.x)) / length(e) * -1.0;
}
void main() {
  vec2 p = vP; float r = length(p); vec3 tint = vTint.rgb;
  acc = vec4(INK, 0.0);
  if (vKind <= ${CAMP}.0) {
    // A tent; the larger, settled camp has a filled floor and a pole.
    vec2 top = vec2(0.0, vR), left = vec2(-vR, -vR * 0.75), right = vec2(vR, -vR * 0.75);
    float t = triangle(p, top, left, right);
    paint(INK, t - 1.8, 0.62);
    paint(BONE, t, 1.0);
    paint(INK, triangle(p, vec2(0.0, vR * 0.3), vec2(-vR * 0.34, -vR), vec2(vR * 0.34, -vR)), 0.85);
    if (vKind == ${CAMP}.0) paint(tint, abs(t - 0.4) - 0.7, 1.0);
  } else if (vKind <= ${METROPOLIS}.0) {
    float outer = vKind == ${METROPOLIS}.0 ? vR + 2.8 : vR;
    paint(INK, r - outer - 1.4, 0.6);
    if (vKind == ${METROPOLIS}.0) paint(tint, abs(r - outer) - 0.55, 1.0);
    paint(tint, abs(r - vR + 1.0) - (vKind >= ${CITY}.0 ? 1.1 : 0.8), 1.0);
    if (vCapital > 0.5) paint(BONE, star(p, vR * 0.92 - 0.8), 1.0);
    else paint(BONE, r - vR * (vKind == ${VILLAGE}.0 ? 0.42 : vKind == ${TOWN}.0 ? 0.48 : 0.54), 1.0);
  } else if (vKind == ${RUIN}.0) {
    float gap = step(0.35, fract(atan(p.y, p.x) / 6.2831853 * 3.0));
    paint(INK, abs(r - vR) - 1.6, 0.4 * gap);
    paint(BONE, abs(r - vR) - 0.55, 0.75 * gap);
    paint(BONE, r - 1.1, 0.75);
  } else if (vKind == ${BATTLE}.0) {
    float x = min(segment(p, vec2(-vR), vec2(vR)), segment(p, vec2(vR, -vR), vec2(-vR, vR)));
    float guard = min(segment(p, vec2(-0.75, -0.25) * vR, vec2(-0.25, -0.75) * vR), segment(p, vec2(0.75, -0.25) * vR, vec2(0.25, -0.75) * vR));
    float d = min(x - 0.75, guard - 0.6);
    paint(INK, d - 1.5, 0.7);
    paint(mix(EMBER, BONE, 0.25), d, 1.0);
  } else if (vKind == ${ARMY}.0) {
    // A shield in the colour of its people.
    vec2 q = vec2(abs(p.x), p.y);
    float d = max(max(q.x - vR * 0.78, q.y - vR * 0.85), length(q - vec2(-vR * 0.55, vR * 0.35)) - vR * 1.42);
    paint(INK, d - 1.7, 0.7);
    paint(BONE, d, 1.0);
    paint(tint, d + 1.4, 1.0);
    paint(BONE, max(d + 1.4, q.x - 0.6), 0.85);
  } else if (vKind == ${LANDMARK}.0) {
    float d = (abs(p.x) + abs(p.y) - vR) * 0.7071;
    paint(INK, d - 1.4, 0.55);
    paint(tint, abs(d + 0.6) - 0.55, 1.0);
    paint(tint, d + vR * 0.52, 1.0);
  } else {
    // Rings lie around the sign of whatever is selected (solid, breathing) or followed (four turning arcs).
    float turn = atan(p.y, p.x) / 6.2831853 + uTime * 0.02, breath = vKind == ${SELECTED}.0 ? sin(uTime * 2.2) * 0.8 : 0.0;
    float gap = vKind == ${SELECTED}.0 ? 1.0 : smoothstep(0.2, 0.24, abs(fract(turn * 4.0) - 0.5)) ;
    paint(INK, abs(r - vR - breath) - 2.4, 0.5 * gap);
    paint(tint * 1.4, abs(r - vR - breath) - 1.1, gap);
  }
  if (vSiege > 0.5) {
    float wave = fract(uTime * 0.35), d = abs(r - vR * (1.25 + wave * 0.95)) - 0.8;
    paint(EMBER * 1.4, d, 1.0 - wave);
  }
  acc.a *= vTint.a;
  if (acc.a < 0.004) discard;
  gl_FragColor = acc;
  ${GLSL_OUTPUT}
}`

/** What a mark stands for, kept on the CPU for picking and label placement. */
export interface Mark { cell: number; x: number; y: number; z: number; kind: number; group: number; /** Radius in px before zoom. */ size: number; reach: number; weight: number; color: number; alpha: number; dx: number; dy: number; capital: boolean; besieged: boolean; selection: Selection }

/** Room in px a mark needs around it before it appears. Mirrors the vertex shader. */
export const roomFor = (size: number): number => size * 1.9 + 5.5
export const settlementSize = (population: number): number => Math.max(3.8, Math.min(13, 3 + 1.4 * Math.log2(1 + population / 30)))
export const markZoom = (altitude: number): number => { const t = Math.max(0, Math.min(1, (altitude - 0.15) / 1.75)); return 1.25 - 0.53 * t * t * (3 - 2 * t) }

function quads(max: number): THREE.InstancedBufferGeometry {
  const g = new THREE.InstancedBufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3))
  g.setIndex([0, 1, 2, 0, 2, 3])
  g.setAttribute('aPos', new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3))
  g.setAttribute('aMark', new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4))
  g.setAttribute('aInfo', new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4))
  g.setAttribute('aTint', new THREE.InstancedBufferAttribute(new Uint8Array(max * 4), 4, true))
  g.instanceCount = 0
  return g
}

export class MarkOverlay {
  readonly mesh: THREE.Mesh
  readonly rings: THREE.Mesh
  marks: Mark[] = []
  readonly show = new THREE.Vector4(1, 1, 1, 1)
  private readonly material: THREE.ShaderMaterial
  private key = 0
  private ringKey = ''
  constructor(shared: SharedUniforms) {
    this.material = overlayMaterial(shared, vertex, fragment, { uShow: { value: this.show } })
    this.material.depthTest = false
    this.mesh = overlayMesh(quads(MAX_MARKS), this.material, ORDER.marks, 'marks')
    this.rings = overlayMesh(quads(2), this.material, ORDER.rings, 'rings')
  }

  rebuild(world: World, shape: GroundShape): boolean {
    const capitals = new Set<number>()
    for (const c of world.civs) if (c.endedTick < 0 && c.capitalId) capitals.add(c.capitalId)
    let key = hashArray([Math.floor(world.tick / 4), world.history.landmarks.length], shape.key)
    for (const s of world.settlements) key = hashArray([s.id, s.endedTick < 0 ? s.cell : -1, s.population >> 2, s.civId, s.besiegedBy, s.occupierId, KIND[s.kind], capitals.has(s.id) ? 1 : 0], key)
    for (const c of world.civs) if (c.endedTick < 0) key = hashArray([c.id, c.color], key)
    for (const a of world.armies) key = hashArray([a.id, a.cell, a.soldiers.length], key)
    for (const w of world.wars) key = hashArray([w.id, w.battles.length, w.endTick], key)
    if (key === this.key) return false
    this.key = key

    const marks: Mark[] = [], P = shape.planet.grid.pos
    const add = (cell: number, m: Omit<Mark, 'cell' | 'x' | 'y' | 'z' | 'reach' | 'dx' | 'dy' | 'capital' | 'besieged'> & Partial<Mark>): void => {
      if (cell < 0 || cell >= shape.planet.grid.count) return
      const k = radiusOf(shape, cell) + LIFT * 2
      marks.push({ cell, x: P[cell * 3]! * k, y: P[cell * 3 + 1]! * k, z: P[cell * 3 + 2]! * k, reach: 9, dx: 0, dy: 0, capital: false, besieged: false, ...m })
    }
    for (const s of world.settlements) {
      if (s.endedTick < 0) {
        const civ = world.civs.get(s.civId), capital = capitals.has(s.id), size = settlementSize(s.population)
        add(s.cell, { kind: KIND[s.kind], group: GROUP.places, size: capital ? Math.max(7, size) : size, weight: s.population + (capital ? 1e6 : 0), color: civ && civ.endedTick < 0 ? civ.color : TONE.bone, alpha: 1, capital, besieged: s.besiegedBy > 0, selection: { kind: 'settlement', id: s.id } })
      }
    }
    // Ruins of places that once mattered, and the turning points of history.
    for (const s of world.settlements.filter((x) => x.endedTick >= 0 && x.peakPopulation >= 120).sort((a, b) => b.peakPopulation - a.peakPopulation).slice(0, 40)) {
      if (!world.planet.settlementAt[s.cell]) add(s.cell, { kind: RUIN, group: GROUP.history, size: 4.5, weight: s.peakPopulation / 1000, color: TONE.bone, alpha: 0.8, selection: { kind: 'settlement', id: s.id } })
    }
    for (const e of world.history.landmarks.filter((x) => x.cell >= 0).sort((a, b) => b.importance - a.importance || b.tick - a.tick).slice(0, 80)) {
      const busy = world.planet.settlementAt[e.cell]! > 0
      add(e.cell, { kind: LANDMARK, group: GROUP.history, size: e.importance >= 5 ? 5.5 : 4.2, weight: e.importance / 10, color: TONE.sun, alpha: 0.95, dx: busy ? -14 : 0, dy: busy ? 11 : 0, selection: { kind: 'event', id: e.id } })
    }
    for (const w of world.wars) {
      const age = w.endTick < 0 ? 0 : (world.tick - w.endTick) / 4 / BATTLE_YEARS
      if (age >= 1) continue
      const seen = new Set<number>()
      for (let i = w.battles.length - 1; i >= 0 && seen.size < 12; i--) {
        const cell = w.battles[i]!.cell
        if (seen.has(cell)) continue
        seen.add(cell)
        add(cell, { kind: BATTLE, group: GROUP.war, size: 5.2, weight: 2e6 + w.battles[i]!.tick, color: TONE.ember, alpha: 1 - age * 0.8, dy: world.planet.settlementAt[cell] ? 17 : 0, selection: { kind: 'war', id: w.id } })
      }
    }
    for (const a of world.armies) {
      const civ = world.civs.get(a.civId)
      add(a.cell, { kind: ARMY, group: GROUP.war, size: Math.min(10, 5.5 + Math.log2(1 + a.soldiers.length / 10)), weight: 3e6 + a.soldiers.length, color: civ?.color ?? TONE.bone, alpha: 1, dx: world.planet.settlementAt[a.cell] ? 17 : 0, selection: a.warId ? { kind: 'war', id: a.warId } : { kind: 'civ', id: a.civId } })
    }
    // Isolation decides at which zoom a mark appears: the distance to the nearest more important one of its group.
    marks.sort((a, b) => b.weight - a.weight)
    marks.length = Math.min(marks.length, MAX_MARKS)
    marks.forEach((m, i) => {
      for (let j = 0; j < i; j++) { const o = marks[j]!; if (o.group === m.group) m.reach = Math.min(m.reach, Math.hypot(m.x - o.x, m.y - o.y, m.z - o.z)) }
    })
    this.marks = marks
    const g = this.mesh.geometry as THREE.InstancedBufferGeometry
    // Painted from least to most important.
    marks.forEach((m, i) => writeMark(g, marks.length - 1 - i, m))
    this.flush(g, marks.length)
    return true
  }

  /** Puts the two rings around their targets; null hides one. */
  ring(selected: Mark | null, followed: Mark | null): void {
    const key = [selected, followed].map((m) => (m ? `${m.x},${m.y},${m.z},${m.size}` : '')).join('|')
    if (key === this.ringKey) return
    this.ringKey = key
    const g = this.rings.geometry as THREE.InstancedBufferGeometry
    let n = 0
    if (selected) writeMark(g, n++, { ...selected, kind: SELECTED, group: GROUP.always, size: selected.size + 8, reach: 9, color: TONE.sun, alpha: 1, capital: false, besieged: false })
    if (followed) writeMark(g, n++, { ...followed, kind: FOLLOWED, group: GROUP.always, size: followed.size + 13, reach: 9, color: TONE.bone, alpha: 1, capital: false, besieged: false })
    this.flush(g, n)
    this.rings.visible = n > 0
  }
  private flush(g: THREE.InstancedBufferGeometry, n: number): void {
    g.instanceCount = n
    for (const name of ['aPos', 'aMark', 'aInfo', 'aTint']) g.getAttribute(name).needsUpdate = true
  }
  dispose(): void { this.mesh.geometry.dispose(); this.rings.geometry.dispose(); this.material.dispose() }
}

function writeMark(g: THREE.InstancedBufferGeometry, i: number, m: Mark): void {
  ;(g.getAttribute('aPos').array as Float32Array).set([m.x, m.y, m.z], i * 3)
  ;(g.getAttribute('aMark').array as Float32Array).set([m.kind, m.size, m.reach, m.group], i * 4)
  ;(g.getAttribute('aInfo').array as Float32Array).set([m.dx, m.dy, m.capital ? 1 : 0, m.besieged ? 1 : 0], i * 4)
  writeColor(g.getAttribute('aTint').array as Uint8Array, i * 4, m.color, m.alpha)
}
