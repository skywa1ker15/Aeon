import * as THREE from 'three'
import type { TerrainField } from '../types.ts'
import { SIZE, type SettlementPlan } from '../settlementLayout.ts'
import { BUILDINGS } from '../../../sim/constants.ts'
import type { Setting } from './buildingsLook.ts'
import { BUMP, type SharedUniforms } from './buildingsMaterial.ts'
import { LAYER, TILE } from './buildingsTextures.ts'
import { FLOOD, FLOOD_GLSL } from './flood.ts'

/**
 * Everything people have done to the ground: paths, streets, yards with soft contact shade, fields, rails, runways.
 * One transparent mesh draped on the terrain, painted in index order.
 * Pieces are baked once and reused by key, so a growing town only bakes what is new.
 */
const KIND = { path: 0, cobble: 1, asphalt: 2, field: 3, yard: 4, rail: 5, runway: 6, green: 7, paddock: 8, lamplight: 9 } as const

interface Piece { pos: Float32Array; nor: Float32Array; uv: Float32Array; mark: Float32Array; half: Float32Array; idx: Uint32Array; seen: number }
const n1 = new THREE.Vector3()

class Baker {
  private pos: number[] = []
  private nor: number[] = []
  private uv: number[] = []
  private mark: number[] = []
  private half: number[] = []
  private idx: number[] = []
  private f: TerrainField
  constructor(f: TerrainField) { this.f = f }
  private put(x: number, z: number, u: number, v: number, kind: number, s: number, t: number, seed: number, hw: number, hd: number): void {
    this.f.normalAt(x, z, n1)
    this.pos.push(x, this.f.heightAt(x, z) + 0.05, z); this.nor.push(n1.x, n1.y, n1.z); this.uv.push(u, v); this.mark.push(kind, s, t, seed); this.half.push(hw, hd)
  }
  /** Ribbon along a polyline, wider than the road so its edge can fray. */
  ribbon(p: readonly number[], width: number, kind: number, seed: number): this {
    const smooth = curve(p, kind === KIND.rail ? 5 : 3.4), n = smooth.length / 2, across = [-1.5, -0.8, 0, 0.8, 1.5]
    let t = 0
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1)
      let dx = smooth[b * 2]! - smooth[a * 2]!, dz = smooth[b * 2 + 1]! - smooth[a * 2 + 1]!
      const l = Math.hypot(dx, dz) || 1
      dx /= l; dz /= l
      if (i > 0) t += Math.hypot(smooth[i * 2]! - smooth[i * 2 - 2]!, smooth[i * 2 + 1]! - smooth[i * 2 - 1]!)
      const first = this.pos.length / 3
      for (const s of across) { const o = (s * width) / 2; this.put(smooth[i * 2]! - dz * o, smooth[i * 2 + 1]! + dx * o, o, t, kind, s, Math.min(i, n - 1 - i) * 3.4, seed, width / 2, t) }
      if (i > 0) for (let k = 0; k < 4; k++) { const q = first + k, r = q - 5; this.idx.push(r, r + 1, q + 1, r, q + 1, q) }
    }
    return this
  }
  /** Rectangle draped over the ground; s,t run -1..1 across it. */
  patch(x: number, z: number, w: number, d: number, rot: number, kind: number, seed: number, step: number, hw = w / 2, hd = d / 2): this {
    const nx = Math.max(2, Math.ceil(w / step)), nz = Math.max(2, Math.ceil(d / step)), c = Math.cos(rot), s = Math.sin(rot), first = this.pos.length / 3
    for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
      const a = (i / nx - 0.5) * w, b = (j / nz - 0.5) * d
      this.put(x + a * c + b * s, z - a * s + b * c, a, b, kind, (i / nx) * 2 - 1, (j / nz) * 2 - 1, seed, hw, hd)
      if (i > 0 && j > 0) { const q = first + j * (nx + 1) + i; this.idx.push(q - nx - 2, q - 1, q, q - nx - 2, q, q - nx - 1) }
    }
    return this
  }
  bake(): Piece { return { pos: new Float32Array(this.pos), nor: new Float32Array(this.nor), uv: new Float32Array(this.uv), mark: new Float32Array(this.mark), half: new Float32Array(this.half), idx: new Uint32Array(this.idx), seen: 0 } }
}

/** Catmull-Rom through the points, resampled at about `step` metres. */
function curve(p: readonly number[], step: number): number[] {
  const n = p.length / 2, out: number[] = []
  if (n < 3) return [...p]
  const at = (i: number, k: number): number => p[Math.max(0, Math.min(n - 1, i)) * 2 + k]!
  for (let i = 0; i < n - 1; i++) {
    const len = Math.hypot(at(i + 1, 0) - at(i, 0), at(i + 1, 1) - at(i, 1)), m = Math.max(1, Math.round(len / step))
    for (let j = 0; j < m; j++) { const t = j / m; for (let k = 0; k < 2; k++) { const a = at(i - 1, k), b = at(i, k), c = at(i + 1, k), d = at(i + 2, k); out.push(0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t)) } }
  }
  out.push(at(n - 1, 0), at(n - 1, 1))
  return out
}

export interface GroundUniforms { uCropColor: { value: THREE.Color[] }; uCropCover: { value: number[] }; uFade: { value: number }; uPaved: { value: number }; /** How far the ground is worn round buildings: more where people live close. */ uTrod: { value: number } }

const COMMON_VERTEX = `
varying vec4 vMark; varying vec2 vPlace, vHalf; varying vec3 vSpot;`

function groundMaterial(shared: SharedUniforms, own: GroundUniforms): THREE.MeshStandardMaterial {
  // Custom blending keeps the mesh in the opaque pass, so it is painted right after the terrain and under everything.
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 })
  m.customProgramCacheKey = () => 'aeon-ground'
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, shared, own, { uFlood: FLOOD })
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec4 aMark; attribute vec2 aHalf;${COMMON_VERTEX}`)
      // Pull the depth toward the eye along the view ray: nothing moves on screen, but the terrain mesh cannot poke through.
      .replace('#include <project_vertex>', `#include <project_vertex>
vMark = aMark; vPlace = uv; vHalf = aHalf; vSpot = position;
{ float d = length(mvPosition.xyz); vec4 near = projectionMatrix * vec4(mvPosition.xyz * (1. - min(.4, (.22 + d * .004) / d)), 1.); gl_Position.z = near.z / near.w * gl_Position.w; }`)
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>${COMMON_VERTEX}
uniform highp sampler2DArray uKit;
uniform float uSnow, uWet, uFade, uPaved, uTrod, uNight;
uniform vec3 uSoil, uCropColor[4];
uniform float uCropCover[4];
${FLOOD_GLSL}
${BUMP}
vec4 kit(vec2 p, float layer, float size) { return texture(uKit, vec3(p / size, layer)); }`)
      .replace('#include <normal_fragment_maps>', `
int kind = int(vMark.x + .5);
vec2 p = vPlace;
float soft = (texture(uKit, vec3((p + vMark.w * 31.) / 19., 0.), 2.).b * 2. - 1.) * 1.15, fine = kit(p, ${LAYER.earth}., 1.7).b * 2. - 1.;
vec4 tex = kit(p, ${LAYER.earth}., ${TILE[LAYER.earth]!.toFixed(1)});
vec3 col = uSoil * tex.b * 2. * (1. + soft * .9); float a = 0., bump = 1., rough = 1.;
float s = abs(vMark.y), furrow = 0.;
float ends = smoothstep(0., 7., vMark.z);
if (kind == 0) {
  float ragged = soft * 1.6 + fine * .5;
  a = smoothstep(1.28, .62, s + ragged * .5) * mix(.55, 1., ends);
  float rut = smoothstep(.2, .02, abs(s - .46)) * smoothstep(1., 1.6, vHalf.x);
  col *= mix(1.08, .78, rut); a *= mix(.86, 1., rut);
  a *= 1. - .45 * smoothstep(.3, .0, s) * smoothstep(1.1, 1.7, vHalf.x) * smoothstep(-.1, .3, soft);
} else if (kind == 1) {
  tex = kit(p, ${LAYER.cobble}., ${TILE[LAYER.cobble]!.toFixed(1)});
  vec3 stone = mix(vec3(.25, .235, .205), uSoil, .3) * tex.b * 2. * (1. + soft * .5);
  float paving = smoothstep(1.02, .7, s + soft * .5 + fine * .3) * mix(.2, 1., ends) * smoothstep(-.55, -.1, soft + fine * .3 + .35);
  col = mix(col, mix(stone, uSoil * .45, tex.a * .75), paving);
  a = smoothstep(1.4, .8, s + soft * .6 + fine * .2) * mix(.5, 1., ends); bump = 1.2; rough = mix(1., .82, paving);
} else if (kind == 2 || kind == 6) {
  tex = kit(p, ${LAYER.asphalt}., ${TILE[LAYER.asphalt]!.toFixed(1)});
  float walk = kind == 2 ? smoothstep(.8, .83, s) : 0.;
  col = mix(vec3(.052, .053, .055), vec3(.27, .262, .245), walk) * tex.b * 2. * (1. - tex.a * .3 * (1. - walk));
  float along = kind == 6 ? p.y : vHalf.y;
  float line = smoothstep(.09, .06, abs(p.x)) * step(fract(along / 6.), .5) * step(2., vHalf.x);
  if (kind == 6) { line = smoothstep(.5, .42, abs(p.x)) * step(fract(along / 60.), .5); float d = vHalf.y - abs(p.y); line = max(line, step(6., d) * step(d, 34.) * step(.5, fract(p.x / 3.4)) * step(abs(p.x), 11.)); }
  col = mix(col, vec3(.6), line * .75);
  a = kind == 6 ? smoothstep(1., .985, max(s, abs(vMark.z))) : smoothstep(1.1, 1.06, s); rough = .85; bump = .6;
} else if (kind == 3) {
  // Ploughed rows; crop colour closes over the soil as it grows.
  int crop = int(vMark.w * 4. + .1);
  float edge = min(vHalf.x - abs(p.x), vHalf.y - abs(p.y));
  a = smoothstep(.1, 1.7, edge + soft * 1.6 + fine * .4) * .96;
  float row = p.y / 1.15, ridge = cos(row * 6.2831853), wid = fwidth(row), keep = 1. - smoothstep(.25, .6, wid);
  float cover = uCropCover[crop], bed = floor(p.y / 4.6 + vMark.w * 9.); bed = fract(sin(bed * 12.9 + vMark.w * 40.) * 43.7);
  col = uSoil * .74 * tex.b * 2. * (1. + soft * .8) * (1. + ridge * .2 * keep);
  col = mix(col, uCropColor[crop] * (.62 + .28 * bed + .5 * fine + soft * .7) * (1. - .3 * keep * (.5 - ridge * .5)), cover * (.72 + .28 * ridge * keep));
  furrow = sin(row * 6.2831853) * .9 * keep;
} else if (kind == 4) {
  // Trodden earth round a building, darkest against its walls.
  vec2 q = max(abs(p) - vHalf, 0.); float d = length(q);
  float standing = step(.999, uFade), inside = step(d, 0.);
  float contact = exp(-d * 1.5) * mix(.2, mix(.62, .25, inside), standing), worn = smoothstep(2.9, .1, d / uTrod + soft * 2.6 + fine * .5) * .8;
  col *= .96 - contact * .9; a = max(worn, contact) * (1. - smoothstep(2.6, 3.4, d / uTrod)); a = max(a, inside * .85 * standing);
} else if (kind == 5) {
  tex = kit(p, ${LAYER.rubble}., 1.1);
  col = vec3(.2, .185, .165) * tex.b * 2.;
  float across = abs(p.x), tie = step(fract(vHalf.y / .68), .36) * step(across, 1.3);
  col = mix(col, vec3(.085, .06, .042) * (1.2 + fine), tie);
  float gauge = fwidth(p.x), steel = smoothstep(.06 + gauge, .035, abs(across - .74));
  col = mix(col, vec3(.4, .37, .34), steel); rough = mix(1., .35, steel); a = smoothstep(1.05, .8, s + soft * .3); bump = 1. - steel;
} else if (kind == 7) {
  float r = length(vMark.yz);
  if (uPaved > .5) { tex = kit(p, ${LAYER.cobble}., ${TILE[LAYER.cobble]!.toFixed(1)}); col = mix(vec3(.27, .255, .23) * tex.b * 2., uSoil * .45, tex.a * .7); a = smoothstep(.98, .9, r + soft * .08); }
  else a = smoothstep(1., .35, r + soft * .75 + fine * .1) * .88;
} else if (kind == 9) {
  // The pool of light under a street lamp, or round a hearth.
  float r = length(vMark.yz), pool = exp(-r * r * 4.2) * smoothstep(1., .6, r);
  a = pool * .46 * uNight; totalEmissiveRadiance += vMark.w > .7 ? vec3(.36, .13, .03) : vec3(.46, .28, .13);
  if (a < .01) discard;
} else {
  float edge = min(vHalf.x - abs(p.x), vHalf.y - abs(p.y));
  a = smoothstep(.05, .7, soft + .28 + .5 * smoothstep(3., 0., edge)) * .5 * smoothstep(-.2, .8, edge);
}
normal = kitBump(normal, -vViewPosition, p, tex.rg * 2. - 1. + vec2(0., furrow), bump);
roughnessFactor = mix(rough, rough * .42, uWet * .8); col *= 1. - .38 * uWet;
float drift = uSnow * smoothstep(-.35, .2, soft + uSnow * .5);
col = mix(col, vec3(.76, .79, .84), drift * .85); a *= 1. - drift * (kind == 4 ? .3 : .45);
// Flood water stands over paths and yards; the terrain draws it.
if (uFlood.w > 0.) a *= 1. - smoothstep(.02, .2, floodDepth(vSpot) + soft * .13);
diffuseColor = vec4(col, clamp(a, 0., 1.) * uFade);
if (diffuseColor.a < .01) discard;`)
  }
  return m
}

/** How far each crop hides its soil and in what colour, by season. The plants themselves belong to the flora layer; crops are in its order. */
export function growCrops(own: GroundUniforms, seasonPhase: number, southern: boolean): void {
  const p = (seasonPhase + (southern ? 2 : 0)) % 4
  const ramp = (a: number, b: number): number => { const t = Math.max(0, Math.min(1, (p - a) / (b - a))); return t * t * (3 - 2 * t) }
  const grown = ramp(0.25, 1.5), cut = 1 - ramp(2.35, 2.6), ripe = ramp(1.45, 2.05)
  const [grain, maize, roots, flax] = own.uCropColor.value, h = own.uCropCover.value
  grain!.setRGB(0.1, 0.19, 0.035).lerp(GOLD, ripe); h[0] = grown * (0.3 + 0.65 * cut)
  maize!.setRGB(0.07, 0.16, 0.03).lerp(STRAW, ramp(1.8, 2.4)); h[1] = grown * (0.25 + 0.6 * cut)
  roots!.setRGB(0.06, 0.15, 0.03).lerp(DULL, ramp(2.2, 3)); h[2] = grown * (0.12 + 0.6 * cut)
  flax!.setRGB(0.12, 0.2, 0.06).lerp(STRAW, ramp(1.7, 2.2)); h[3] = grown * (0.2 + 0.65 * cut)
}
const GOLD = new THREE.Color(0.5, 0.34, 0.1), DULL = new THREE.Color(0.17, 0.12, 0.055), STRAW = new THREE.Color(0.42, 0.32, 0.14)

export interface Ground { mesh: THREE.Mesh; own: GroundUniforms; build(plan: SettlementPlan, set: Setting, f: TerrainField): void; dispose(): void }
export function createGround(shared: SharedUniforms): Ground {
  const own: GroundUniforms = { uCropColor: { value: [0, 1, 2, 3].map(() => new THREE.Color()) }, uCropCover: { value: [0, 0, 0, 0] }, uFade: { value: 1 }, uPaved: { value: 0 }, uTrod: { value: 1 } }
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), groundMaterial(shared, own))
  mesh.receiveShadow = true
  mesh.frustumCulled = false
  mesh.renderOrder = 1
  let pieces = new Map<string, Piece>(), source: TerrainField | null = null, stamp = 0

  return {
    mesh, own,
    build(plan, set, f) {
      if (source !== f) { pieces = new Map(); source = f }
      stamp++
      const order: Piece[] = []
      const need = (key: string, make: (b: Baker) => Baker): void => {
        let q = pieces.get(key)
        if (!q) pieces.set(key, (q = make(new Baker(f)).bake()))
        q.seen = stamp
        order.push(q)
      }
      const at = (q: { x: number; z: number }): string => `${q.x.toFixed(1)},${q.z.toFixed(1)}`
      for (const q of plan.fields) need(`f${at(q)}`, (b) => b.patch(q.x, q.z, q.w, q.d, q.rot, KIND.field, (q.crop + 0.2) / 4, 5.2))
      for (const q of plan.paddocks) need(`g${at(q)}`, (b) => b.patch(q.x, q.z, q.w, q.d, q.rot, KIND.paddock, 0.4, 5.5))
      for (const q of plan.runways) need(`r${at(q)}`, (b) => b.patch(q.x, q.z, q.w, q.d, q.rot, KIND.runway, 0, 9))
      const paved = plan.roads.length > 0 && set.knows('roads') && plan.mainRoads.length > 0
      const kind = set.knows('automobile') ? KIND.asphalt : paved ? KIND.cobble : KIND.path
      own.uPaved.value = paved && set.tier >= 2 ? 1 : 0
      const trod = plan.buildings.length > 220 ? 2.3 : plan.buildings.length > 90 ? 1.8 : 1, margin = 7 * trod
      own.uTrod.value = trod
      plan.buildings.forEach((q) => {
        const [w, d] = SIZE[BUILDINGS[q.kind]!], within = w < 2.6 ? 0.25 : BUILDINGS[q.kind] === 'spaceport' ? 0.32 : BUILDINGS[q.kind] === 'market' || BUILDINGS[q.kind] === 'mine' ? 0.34 : 0.49
        need(`y${trod}${q.kind}:${at(q)}`, (b) => b.patch(q.x, q.z, q.w + margin, q.d + margin, q.rot, KIND.yard, (q.seed & 255) / 255, Math.max(3.4, Math.min(w, d) / 2.4), q.w * within, q.d * within))
      })
      for (const q of plan.fixtures) if (q.type === 'tent' || q.type === 'campfire' || q.type === 'haystack') { const r = q.type === 'tent' ? 2.1 * q.size : 0.8; need(`t${at(q)}`, (b) => b.patch(q.x, q.z, r * 2 + 7, r * 2 + 7, q.rot, KIND.yard, (q.seed & 255) / 255, 3, r, r)) }
      for (const q of plan.plazas) need(`p${at(q)}`, (b) => b.patch(q.x, q.z, q.r * 2.5, q.r * 2.5, 0.4, KIND.green, 0.3, 4))
      plan.roads.forEach((r, i) => {
        // Side streets stay earth until the town is industrial.
        const k = r.width < 1.7 || (!plan.mainRoads[i] && kind === KIND.cobble && set.tier < 4) ? KIND.path : kind
        need(`s${k}:${r.width.toFixed(1)}:${r.points[0]!.toFixed(0)},${r.points[1]!.toFixed(0)}:${r.points.length}:${r.points.at(-1)!.toFixed(0)}`, (b) => b.ribbon(r.points, r.width, k, (i * 0.173) % 1))
      })
      plan.rails.forEach((r, i) => need(`l${i}`, (b) => b.ribbon(r, 4.4, KIND.rail, 0.5)))
      for (const q of plan.fixtures) if (q.type === 'lamp') need(`e${at(q)}`, (b) => b.patch(q.x + Math.sin(q.rot) * 0.95, q.z + Math.cos(q.rot) * 0.95, 17, 17, q.rot, KIND.lamplight, 0.5, 2.8))
      // Only the fires nearest the eye are real lights; the glow of the others lies on the ground.
      if (set.inhabited) for (const q of [...plan.buildings.filter((b) => BUILDINGS[b.kind] === 'hearth'), ...plan.fixtures.filter((x) => x.type === 'campfire')]) need(`h${at(q)}`, (b) => b.patch(q.x, q.z, 13, 13, 0, KIND.lamplight, 0.9, 2.6))
      for (const [k, q] of pieces) if (q.seen !== stamp) pieces.delete(k)

      let nv = 0, ni = 0
      for (const q of order) { nv += q.pos.length / 3; ni += q.idx.length }
      const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), uv = new Float32Array(nv * 2), mark = new Float32Array(nv * 4), half = new Float32Array(nv * 2), idx = new Uint32Array(ni)
      let v = 0, k = 0
      for (const q of order) {
        pos.set(q.pos, v * 3); nor.set(q.nor, v * 3); uv.set(q.uv, v * 2); mark.set(q.mark, v * 4); half.set(q.half, v * 2)
        for (let i = 0; i < q.idx.length; i++) idx[k + i] = q.idx[i]! + v
        v += q.pos.length / 3; k += q.idx.length
      }
      mesh.geometry.dispose()
      const g = (mesh.geometry = new THREE.BufferGeometry())
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
      g.setAttribute('aMark', new THREE.BufferAttribute(mark, 4)); g.setAttribute('aHalf', new THREE.BufferAttribute(half, 2)); g.setIndex(new THREE.BufferAttribute(idx, 1))
      mesh.visible = ni > 0
      // The land takes roads and yards back within about two centuries.
      own.uFade.value = set.ended ? Math.max(0.12, 0.98 - set.yearsEmpty / 200) : 1
    },
    dispose() { mesh.geometry.dispose(); mesh.material.dispose(); mesh.removeFromParent(); pieces.clear() },
  }
}
