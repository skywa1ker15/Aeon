/** Civ territories: a soft tint, stronger toward the border, crisp double borders, hatching where land is occupied, contested or fought over. */
import * as THREE from 'three'
import type { World } from '../../../sim/types.ts'
import { controlCells, PatchWriter, stencil } from './overlayField.ts'
import type { GroundShape } from './overlayShape.ts'
import { createNoiseTexture } from './planetNoise.ts'
import { GLSL_SHAPE, type PlanetShape } from './planetShape.ts'
import { GLSL_OUTPUT, hashArray, ORDER, overlayMaterial, overlayMesh, packColor, TONE, withAlpha, type SharedUniforms } from './overlayShared.ts'

/** Tension (0..100) from which a shared border is drawn as disputed. */
const DISPUTED_TENSION = 75
/** Unowned land counts a little less than owned land, so a territory of one cell is still visible. */
const WILD = 0.7
const TENSE = 1, OCCUPIED = 2, FRONT = 3
interface Zone { kind: number; color: number; center: number }

const vertex = /* glsl */ `
attribute vec4 aField, aA, aB, aC, aHatch; attribute vec2 aZone;
varying vec3 vPos; varying vec4 vField, vHatch; varying float vT, vLod; flat varying vec4 vA, vB, vC; flat varying float vKind;
void main() {
  vPos = (modelMatrix * vec4(position, 1.0)).xyz;
  vField = aField; vA = aA; vB = aB; vC = aC; vHatch = aHatch; vT = aZone.x; vKind = aZone.y;
  vLod = log2(9.0 * uDpr * pixelAt(max(uAlt, 0.02)));
  gl_Position = pulled(modelViewMatrix * vec4(position, 1.0));
}`
const fragment = GLSL_SHAPE + /* glsl */ `
uniform float uFill, uFocus;
varying vec3 vPos; varying vec4 vField, vHatch; varying float vT, vLod; flat varying vec4 vA, vB, vC; flat varying float vKind;
void main() {
  vec3 w = vField.xyz, gx = dFdx(w), gy = dFdy(w);
  float m = max(max(w.x, w.y), w.z);
  vec3 first = w.x >= m ? vec3(1, 0, 0) : w.y >= m ? vec3(0, 1, 0) : vec3(0, 0, 1);
  vec3 rest = mix(w, vec3(-1), first);
  float m2 = max(max(rest.x, rest.y), rest.z);
  vec3 second = rest.x >= m2 ? vec3(1, 0, 0) : rest.y >= m2 ? vec3(0, 1, 0) : vec3(0, 0, 1);
  vec4 own = vA * first.x + vB * first.y + vC * first.z, other = vA * second.x + vB * second.y + vC * second.z;
  float slot = floor(own.a * 255.0 + 0.5);
  if (slot < 0.5) discard;
  // Distance to the border in field units (0 at the border, about 1 deep inside) and in pixels.
  float depth = m - m2, px = depth / max(length(vec2(dot(gx, first - second), dot(gy, first - second))), 1e-6) / uDpr;
  vec3 n = normalize(vPos);
  float day = mix(0.4, 1.0, daylight(n));
  float focus = uFocus > 0.5 ? (abs(slot - uFocus) < 0.5 ? 1.0 : 0.0) : 0.5;
  float high = smoothstep(0.1, 1.4, uAlt), near = 1.0 - smoothstep(0.0, 0.85, depth);
  float fill = (mix(0.09, 0.22, high) + near * near * 0.3) * uFill * mix(0.65, 1.35, focus);
  vec3 color = own.rgb;
  float hatch = groundStripe(vT, vLod, vKind == ${OCCUPIED}.0 ? 0.42 : 0.26) * smoothstep(0.25, 0.55, vHatch.a) * step(0.5, vKind);
  color = mix(color, vHatch.rgb, hatch);
  float alpha = max(fill, hatch * 0.6);
  float width = focus > 0.9 ? 2.1 : 1.15;
  float line = 1.0 - smoothstep(width - 0.6, width + 0.6, px);
  // A dark hairline on each side keeps the border readable on bright ground.
  float casing = (1.0 - smoothstep(width + 0.4, width + 2.4, px)) * 0.35;
  color = mix(color, vec3(0.006, 0.008, 0.008), casing * (1.0 - line) * (1.0 - hatch));
  alpha = max(alpha, casing);
  color = mix(color, mix(own.rgb, vec3(1), 0.22) * 1.15, line);
  if (vKind == ${FRONT}.0) {
    // Front line: a glowing edge with teeth pointing into the land being fought over.
    float edge = (1.0 - smoothstep(1.6, 2.8, px)) * smoothstep(0.05, 0.3, vHatch.a);
    float teeth = (1.0 - smoothstep(6.5, 8.0, px)) * groundStripe(vT, vLod - 0.6, 0.35) * smoothstep(0.05, 0.3, vHatch.a);
    float glow = exp(-px * 0.14) * 0.3 * (0.75 + 0.25 * sin(uTime * 1.6));
    color = mix(color, vHatch.rgb * 1.5, max(max(edge, teeth), glow));
    alpha = max(alpha, max(max(edge, teeth), glow));
  }
  alpha = max(alpha, line * mix(0.8, 1.0, focus));
  // The same coastline the planet draws, inlets included.
  float coast = (vField.w - 0.5) * 6.0;
  if (abs(coast) < 0.45) coast = coastAt(n, coast);
  float shore = smoothstep(-0.03, 0.03, coast);
  alpha *= mix(mix(0.34 * smoothstep(-1.1, 0.0, coast) * smoothstep(0.0, 0.8, depth), 0.0, line), 1.0, shore) * limb(vPos);
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(color * day, alpha);
  ${GLSL_OUTPUT}
}`

export class TerritoryOverlay {
  readonly mesh: THREE.Mesh
  /** Civ id to the slot used in the mesh, for highlighting. */
  readonly slots = new Map<number, number>()
  private readonly writer = new PatchWriter({ aField: ['u16', 4], aA: ['u8', 4], aB: ['u8', 4], aC: ['u8', 4], aHatch: ['u8', 4], aZone: ['f32', 2] })
  private readonly uniforms = { uFill: { value: 1 }, uFocus: { value: 0 }, tNoise: { value: createNoiseTexture() }, uSeed: { value: new THREE.Vector3() }, uSpacing: { value: 1 } }
  private readonly material: THREE.ShaderMaterial
  private key = 0
  constructor(shared: SharedUniforms) {
    this.material = overlayMaterial(shared, vertex, fragment, this.uniforms)
    this.mesh = overlayMesh(this.writer.geometry, this.material, ORDER.territory, 'territory')
  }
  get empty(): boolean { return this.writer.indices === 0 }
  /** fill scales the tint; focusCiv is drawn stronger and the others quieter. */
  style(fill: number, focusCiv: number): void {
    this.uniforms.uFill.value = fill
    this.uniforms.uFocus.value = this.slots.get(focusCiv) ?? 0
  }

  /** Rebuilds when owners, colours, occupations or conflicts changed. Returns true when it did. */
  rebuild(world: World, shape: GroundShape, fine: number): boolean {
    const pairs = conflicts(world), occupied = world.settlements.filter((s) => s.endedTick < 0 && s.occupierId > 0)
    let key = hashArray(world.planet.owner, shape.key ^ fine)
    for (const c of world.civs) if (c.endedTick < 0) key = hashArray([c.id, c.color], key)
    for (const [pair, war] of pairs) key = hashArray([pair, war ? 1 : 0], key)
    for (const s of occupied) key = hashArray([s.id, s.occupierId, s.cell], key)
    if (key === this.key) return false
    this.key = key

    const g = world.planet.grid, n = g.count, N = g.neighbors
    this.slots.clear()
    const colors: number[] = [0], owner = new Uint8Array(n)
    for (let c = 0; c < n; c++) {
      const id = world.planet.owner[c]!
      if (id === 0) continue
      let slot = this.slots.get(id)
      if (slot === undefined) {
        const civ = world.civs.get(id)
        if (!civ || colors.length > 255) continue
        slot = colors.push(civ.color) - 1
        this.slots.set(id, slot)
      }
      owner[c] = slot
    }
    const zones: Zone[] = [{ kind: 0, color: 0, center: 0 }], zone = new Uint16Array(n)
    if (occupied.length > 0) this.occupiedZones(world, occupied.map((s) => s.id), zones, zone)
    if (pairs.size > 0) {
      const ids = new Map<number, number>()
      for (let c = 0; c < n; c++) {
        const a = world.planet.owner[c]!
        if (a === 0 || zone[c]) continue
        for (let k = 0; k < 6; k++) {
          const m = N[c * 6 + k]!, b = m < 0 ? 0 : world.planet.owner[m]!
          if (b === 0 || b === a) continue
          const pair = pairKey(a, b), war = pairs.get(pair)
          if (war === undefined) continue
          let z = ids.get(pair)
          if (z === undefined) ids.set(pair, (z = zones.push({ kind: war ? FRONT : TENSE, color: war ? TONE.ember : TONE.bone, center: c }) - 1))
          zone[c] = z
          break
        }
      }
    }
    // Two rings of water take the owner of the shore, so the tint meets the coastline instead of stopping short of it.
    for (let ring = 0; ring < 2; ring++) {
      const before = owner.slice()
      for (let c = 0; c < n; c++) {
        if (before[c] || world.planet.water[c] === 0) continue
        for (let k = 0; k < 6; k++) { const m = N[c * 6 + k]!; if (m >= 0 && before[m]) { owner[c] = before[m]!; break } }
      }
    }
    this.uniforms.uSeed.value.fromArray(shape.form.seed)
    this.uniforms.uSpacing.value = shape.form.spacing
    this.write(shape, owner, colors, zone, zones, fine)
    this.mesh.geometry = this.writer.geometry
    return true
  }

  /** Cells nearer to an occupied settlement than to any other one of the same owner. */
  private occupiedZones(world: World, occupied: number[], zones: Zone[], zone: Uint16Array): void {
    const g = world.planet.grid, owner = world.planet.owner, nearest = new Uint32Array(g.count)
    const queue: number[] = []
    for (const s of world.settlements) if (s.endedTick < 0 && owner[s.cell] && !nearest[s.cell]) { nearest[s.cell] = s.id; queue.push(s.cell) }
    for (let i = 0; i < queue.length; i++) {
      const c = queue[i]!
      for (let k = 0; k < 6; k++) {
        const m = g.neighbors[c * 6 + k]!
        if (m >= 0 && !nearest[m] && owner[m] === owner[c]) { nearest[m] = nearest[c]!; queue.push(m) }
      }
    }
    const ids = new Map<number, number>()
    for (const id of occupied) {
      const s = world.settlements.must(id), holder = world.civs.get(s.occupierId), home = world.civs.get(s.civId)
      // The hatch shows whichever side the tint does not.
      const other = owner[s.cell] === s.occupierId ? home : holder
      if (other) ids.set(id, zones.push({ kind: OCCUPIED, color: other.color, center: s.cell }) - 1)
    }
    for (let c = 0; c < g.count; c++) { const z = ids.get(nearest[c]!); if (z) zone[c] = z }
  }

  private write(shape: GroundShape, owner: Uint8Array, colors: number[], zone: Uint16Array, zones: Zone[], fine: number): void {
    const g = shape.planet.grid, T = g.triangles, N = g.neighbors, coast = shape.form.coast
    /** 1 when a neighbour differs in owner or zone, or lies across the shoreline. The 12 control cells of a triangle are the rings of its corners. */
    const mixed = new Uint8Array(g.count)
    for (let c = 0; c < g.count; c++) for (let k = 0; k < 6; k++) {
      const m = N[c * 6 + k]!
      if (m >= 0 && (owner[m] !== owner[c] || zone[m] !== zone[c] || coast[m]! * coast[c]! < 0)) { mixed[c] = 1; break }
    }
    const one = stencil(1), some = stencil(2), many = stencil(fine)
    let plain = 0, split = 0
    for (let t = 0; t < T.length; t += 3) {
      const a = T[t]!, b = T[t + 1]!, c = T[t + 2]!
      if (mixed[a] || mixed[b] || mixed[c]) split++
      else if (owner[a]) plain++
    }
    const out = this.writer
    out.begin(plain * one.verts + split * many.verts, plain * 3 + split * many.index.length)
    const field = out.array('aField') as Uint16Array, hatch = out.words('aHatch'), stripes = out.array('aZone') as Float32Array
    const A = out.words('aA'), B = out.words('aB'), C = out.words('aC'), tint = colors.map((c, i) => packColor(c, i / 255)), mark = zones.map((x) => packColor(x.color))
    const cells = new Int32Array(12), total = new Float32Array(colors.length), picked = [0, 0, 0], P = g.pos
    const part = new Uint8Array(12), inZone = new Uint8Array(12), shares = new Float32Array(4)
    for (let t = 0; t < T.length; t += 3) {
      const a = T[t]!, b = T[t + 1]!, c = T[t + 2]!
      const border = mixed[a] || mixed[b] || mixed[c]
      if (!border && !owner[a]) continue
      let s = one, z = border ? 0 : zone[a]!
      picked[0] = owner[a]!; picked[1] = picked[2] = 0
      if (border) {
        controlCells(g, t / 3, cells)
        // The three owners with most influence here; more than three meeting in one triangle is rare.
        total.fill(0)
        for (let k = 0; k < 12; k++) { total[owner[cells[k]!]!]! += k < 3 ? 6 : k < 6 ? 2 : 1; if (!z || k < 3) z = zone[cells[k]!] || z }
        for (let i = 0; i < 3; i++) { let best = 0; for (let k = 0; k < 12; k++) { const o = owner[cells[k]!]!; if (total[o]! > total[best]! || (total[best]! <= 0 && total[o]! > 0)) best = o } picked[i] = total[best]! > 0 ? best : 0; total[best] = 0 }
        if (picked[0] === 0 && picked[1] === 0) continue
        s = closeToBorder(cells, owner, picked) ? many : coast[a]! * coast[b]! < 0 || coast[a]! * coast[c]! < 0 ? some : one
      }
      const base = out.patch(shape, t / 3, s)
      const zoneInfo = zones[z]!, q = zoneInfo.center * 3, ny = P[q + 1]!, nx = P[q]!, nz = P[q + 2]!
      // Stripe coordinate: distance along a diagonal in the plane tangent to the zone's centre.
      const flat = Math.hypot(nx, nz) || 1, ex = -nz / flat, ez = nx / flat, ux = -ny * nx / flat, uy = flat, uz = -ny * nz / flat
      const pos = out.array('position')
      // Which of the three owners each control cell counts for, and whether it lies in the zone.
      if (border) for (let k = 0; k < 12; k++) {
        const o = owner[cells[k]!]!
        part[k] = o === picked[0] ? 0 : o === picked[1] ? 1 : o === picked[2] ? 2 : 3
        inZone[k] = z && zone[cells[k]!] === z ? 1 : 0
      }
      const word0 = tint[picked[0]!]!, word1 = tint[picked[1]!]!, word2 = tint[picked[2]!]!, k0 = picked[0] ? 65535 : 65535 * WILD, k1 = picked[1] ? 65535 : 65535 * WILD, k2 = picked[2] ? 65535 : 65535 * WILD
      for (let i = 0; i < s.verts; i++) {
        const v = base + i
        let share = zone[a] ? 1 : 0
        shares[0] = 1; shares[1] = shares[2] = 0
        if (border) {
          shares[0] = share = 0
          for (let k = 0, w = i * 12; k < 12; k++, w++) { shares[part[k]!]! += s.weights[w]!; share += inZone[k]! * s.weights[w]! }
        }
        field[v * 4] = shares[0]! * k0; field[v * 4 + 1] = shares[1]! * k1; field[v * 4 + 2] = shares[2]! * k2
        field[v * 4 + 3] = Math.max(0, Math.min(1, 0.5 + shoreAt(shape.form, coast, border ? cells : null, a, pos, v * 3) / 6)) * 65535
        A[v] = word0; B[v] = word1; C[v] = word2
        hatch[v] = withAlpha(mark[z]!, share)
        if (z) stripes[v * 2] = (pos[v * 3]! * (ex + ux) + pos[v * 3 + 1]! * uy + pos[v * 3 + 2]! * (ez + uz)) * 0.7071
        stripes[v * 2 + 1] = zoneInfo.kind
      }
    }
    out.commit()
  }
  dispose(): void { this.writer.dispose(); this.material.dispose(); this.uniforms.tNoise.value.dispose() }
}

/** The planet's blended coast value at a vertex. Inland triangles, whose surroundings share one owner, take the cell's own. */
function shoreAt(form: PlanetShape, coast: Float32Array, cells: Int32Array | null, inland: number, pos: ArrayLike<number>, at: number): number {
  if (!cells) return coast[inland]!
  const P = form.planet.grid.pos, R2 = form.reach * form.reach, l = 1 / Math.hypot(pos[at]!, pos[at + 1]!, pos[at + 2]!), x = pos[at]! * l, y = pos[at + 1]! * l, z = pos[at + 2]! * l
  let sum = 0, value = 0
  for (let k = 0; k < 12; k++) {
    const c = cells[k]! * 3, t = 1 - ((P[c]! - x) ** 2 + (P[c + 1]! - y) ** 2 + (P[c + 2]! - z) ** 2) / R2
    if (t > 0) { const w = t * t * t; sum += w; value += w * coast[cells[k]!]! }
  }
  return sum > 0 ? value / sum : coast[inland]!
}

/** True when two owners are close to balanced at a corner, or the corners disagree: the border runs through or near. */
function closeToBorder(cells: Int32Array, owner: Uint8Array, picked: number[]): boolean {
  const w = stencil(1).weights
  let winner = -1
  for (let i = 0; i < 3; i++) {
    let first = 0, second = 0, who = 0
    for (let j = 0; j < 3; j++) {
      if (j > 0 && picked[j] === picked[0]) continue
      let x = 0
      for (let k = 0; k < 12; k++) if (owner[cells[k]!] === picked[j]) x += w[i * 12 + k]!
      if (picked[j] === 0) x *= WILD
      if (x > first) { second = first; first = x; who = j } else if (x > second) second = x
    }
    if (first - second < 0.3 || (winner >= 0 && winner !== who)) return true
    winner = who
  }
  return false
}

export const pairKey = (a: number, b: number): number => (a < b ? a * 65536 + b : b * 65536 + a)
/** Pairs of living civs in conflict; true = at war, false = badly strained. */
export function conflicts(world: World): Map<number, boolean> {
  const out = new Map<number, boolean>()
  for (const r of world.relations) if (r.atWar > 0 || r.tension >= DISPUTED_TENSION) out.set(pairKey(r.a, r.b), r.atWar > 0)
  for (const w of world.wars) if (w.endTick < 0) for (const a of w.attackers) for (const d of w.defenders) out.set(pairKey(a, d), true)
  return out
}
