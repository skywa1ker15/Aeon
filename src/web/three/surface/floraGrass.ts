import * as THREE from 'three'
import { LAYER } from './floraAtlas.ts'
import { FRAG_GRASS, type FloraUniforms } from './floraMaterial.ts'
import { smooth } from './floraMesh.ts'
import { GRASS_BY_BIOME, GRAZED, noise2, NO_GRASS, type Site } from './floraPlacement.ts'

/** Square map around the camera, wrapped like a torus: only the strip that scrolls in is computed again. */
const TEXELS = 160, CELL = 0.8
export const GRASS_SPAN = TEXELS * CELL
const COARSE = 24, COARSE_CELL = 8
/** The wide ring is centred this far in front of the camera. */
const REACH = 34

/** Ground height, cover, blade length and dryness under the grass. */
export class GrassMap {
  readonly texture: THREE.DataTexture
  /** Subtracted from stored heights to keep them small. */
  datum = 0
  private readonly data = new Float32Array(TEXELS * TEXELS * 4)
  private readonly idX = new Int32Array(TEXELS * TEXELS).fill(0x7fffffff)
  private readonly idZ = new Int32Array(TEXELS * TEXELS)
  private readonly coarse = new Float32Array(COARSE * COARSE * 4)
  private readonly cX = new Int32Array(COARSE * COARSE).fill(0x7fffffff)
  private readonly cZ = new Int32Array(COARSE * COARSE)
  private readonly node = new Float32Array(16)
  private gx = NaN
  private gz = NaN
  private pending = false

  constructor(linear: boolean) {
    this.texture = new THREE.DataTexture(this.data, TEXELS, TEXELS, THREE.RGBAFormat, THREE.FloatType)
    this.texture.wrapS = this.texture.wrapT = THREE.RepeatWrapping
    this.texture.minFilter = this.texture.magFilter = linear ? THREE.LinearFilter : THREE.NearestFilter
    this.texture.needsUpdate = true
  }
  /** Forget everything, for a new place or changed ground. */
  reset(datum: number): void {
    this.datum = datum
    this.idX.fill(0x7fffffff); this.cX.fill(0x7fffffff)
    for (let i = 1; i < this.data.length; i += 4) this.data[i] = 0
    this.gx = NaN
  }
  private coarseAt(site: Site, i: number, j: number, out: number): void {
    const k = (((j % COARSE) + COARSE) % COARSE) * COARSE + (((i % COARSE) + COARSE) % COARSE), c = this.coarse
    if (this.cX[k] !== i || this.cZ[k] !== j) {
      this.cX[k] = i; this.cZ[k] = j
      const x = i * COARSE_CELL, z = j * COARSE_CELL, s = site.field.sample(x, z), g = GRASS_BY_BIOME[s.biome] ?? (s.biome === 3 ? null : GRASS_BY_BIOME[site.biome]!), w = site.woods(s.forest, x, z)
      const wet = s.moisture, tone = s.biome === 10 ? 0.62 : s.biome === 9 || s.biome === 12 ? 0.55 : s.biome === 4 || s.biome === 14 ? 0.4 : 0.12
      c[k * 4] = g ? (g[0] + (g[1] - g[0]) * w) * smooth(0.02, 0.45, s.vegetation) : 0
      c[k * 4 + 1] = g ? g[2] * (0.7 + 0.5 * wet) * (1 - 0.3 * w) : 0
      c[k * 4 + 2] = Math.max(0, Math.min(1, tone + (0.45 - wet) * 0.9))
      c[k * 4 + 3] = s.river > 0 || site.field.waterAt(x, z) > -1e4 ? 1 : 0
    }
    for (let q = 0; q < 4; q++) this.node[out + q] = c[k * 4 + q]!
  }
  private fill(site: Site, i: number, j: number, k: number): void {
    const x = (i + 0.5) * CELL, z = (j + 0.5) * CELL, d = this.data, n = this.node
    const u = x / COARSE_CELL, v = z / COARSE_CELL, ci = Math.floor(u), cj = Math.floor(v), fu = u - ci, fv = v - cj
    this.coarseAt(site, ci, cj, 0); this.coarseAt(site, ci + 1, cj, 4); this.coarseAt(site, ci, cj + 1, 8); this.coarseAt(site, ci + 1, cj + 1, 12)
    const at = (q: number): number => (n[q]! * (1 - fu) + n[4 + q]! * fu) * (1 - fv) + (n[8 + q]! * (1 - fu) + n[12 + q]! * fu) * fv
    const flags = site.mask?.at(x, z) ?? 0, y = site.field.heightAt(x, z), patch = noise2(x / 9, z / 9) * 0.6 + noise2(x / 2.6 + 9, z / 2.6) * 0.4
    let cover = flags & NO_GRASS ? 0 : at(0) * (0.55 + 0.75 * patch)
    if (cover > 0 && at(3) > 0 && site.field.waterAt(x, z) > -1e4) cover = 0
    d[k * 4] = y - this.datum
    d[k * 4 + 1] = cover
    d[k * 4 + 2] = at(1) * (0.6 + 0.8 * noise2(x / 17 + 40, z / 17)) * (flags & GRAZED ? 0.35 : 1)
    d[k * 4 + 3] = Math.max(0, Math.min(1, at(2) + (noise2(x / 23, z / 23 + 70) - 0.5) * 0.45))
  }
  /** Brings the map to a new centre, at most `budget` texels per call. Returns true while work is left. */
  update(site: Site, x: number, z: number, budget: number): boolean {
    const gx = Math.round(x / CELL / 4) * 4, gz = Math.round(z / CELL / 4) * 4
    if (gx === this.gx && gz === this.gz && !this.pending) return false
    this.gx = gx; this.gz = gz
    let left = budget
    const h = TEXELS / 2
    for (let j = gz - h; j < gz + h && left > 0; j++) {
      const row = (((j % TEXELS) + TEXELS) % TEXELS) * TEXELS
      for (let i = gx - h; i < gx + h; i++) {
        const k = row + (((i % TEXELS) + TEXELS) % TEXELS)
        if (this.idX[k] === i && this.idZ[k] === j) continue
        this.idX[k] = i; this.idZ[k] = j
        this.fill(site, i, j, k)
        if (--left <= 0) break
      }
    }
    this.pending = left <= 0
    if (left < budget) this.texture.needsUpdate = true
    return this.pending
  }
  dispose(): void { this.texture.dispose() }
}

const VERT = /* glsl */ `
uniform highp sampler2D uGround, uClimate;
uniform vec4 uSeason[6];
uniform vec3 uWind, uCam, uClimRect;
uniform vec2 uCentre, uNear;
uniform float uTime, uStep, uSide, uDatum, uSpan;
varying vec3 vTex;
varying vec4 vMisc; /* light at the root, snow, tone, hue */
uvec3 pcg(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v; }
`
const MAIN = /* glsl */ `
  int gSide = int(uSide);
  vec2 gSpan = vec2(uSide * uStep), gCell = vec2(float(gl_InstanceID % gSide), float(gl_InstanceID / gSide)) * uStep;
  gCell += floor((uCentre - gCell) / gSpan + .5) * gSpan;
  ivec2 gId = ivec2(floor(gCell / uStep + .5));
  vec3 r = vec3(pcg(uvec3(gId.x + 100000, gId.y + 100000, 7))) / 4294967295.;
  vec3 q = vec3(pcg(uvec3(gId.x + 100000, gId.y + 100000, 19))) / 4294967295.;
  vec2 at = gCell + (r.xy - .5) * uStep;
  vec4 g = texture(uGround, at / uSpan), clim = texture(uClimate, (at - uClimRect.xy) * uClimRect.z), sea = uSeason[3];
  vec3 root = vec3(at.x, g.x + uDatum, at.y);
  float dist = distance(uCam, root), rim = length(at - uCentre) / (uSide * uStep * .5);
  float size = g.z * (.62 + .76 * q.x) * mix(.55, 1., sea.z) * (1. - smoothstep(.62, 1., rim + (q.y - .5) * .28)) * smoothstep(uNear.x, uNear.y, dist + (q.z - .5) * 3.);
  size *= 1. - .92 * smoothstep(.25, .75, clim.r);
  vec3 fP, fN;
#ifdef BLADES
  /* position: side, height along the blade, blade number */
  float t = position.y, ang = r.z * 6.28 + position.z * 2.4, br = fract(q.y * 17. + position.z * .618);
  vec2 dir = vec2(cos(ang), sin(ang));
  vec2 foot = dir * (.03 + .1 * br);
  float len = size * (.62 + .62 * fract(q.z * 9. + position.z * .381));
  /* Never thinner than a pixel, or distant blades would sparkle. */
  float wide = (.0042 + .0035 * br + dist * .00085) * (1. - t * t * .92);
  float bend = (.22 + .5 * br) * t * t;
  vec2 across = vec2(-dir.y, dir.x);
  fP = vec3(foot.x, 0., foot.y) + vec3(dir.x * bend * len + across.x * position.x * wide, len * (t - .3 * bend * t), dir.y * bend * len + across.y * position.x * wide);
  fN = normalize(vec3(-dir.x * (.25 + bend) + across.x * position.x * .5, .9, -dir.y * (.25 + bend) + across.y * position.x * .5));
  vTex = vec3(0., t, -1.);
#else
  float t = position.y, ang = r.z * 3.14 + position.z * 1.57;
  vec2 dir = vec2(cos(ang), sin(ang));
  float wide = (.42 + .3 * size) * (.8 + .4 * q.y);
  fP = vec3(dir.x * position.x * wide, t * size * 1.45, dir.y * position.x * wide);
  fN = normalize(vec3(dir.x * position.x * .4, 1., dir.y * position.x * .4));
  vTex = vec3(position.x * (q.x > .5 ? .49 : -.49) + .5, t * .985, ${LAYER.GRASS}.);
#endif
  float gust = .5 + .5 * sin(dot(at, uWind.xy) * .32 - uTime * 2.1 + 2. * sin(dot(at, vec2(-uWind.y, uWind.x)) * .11 + uTime * .2));
  float push = uWind.z * (.18 + .62 * gust) * t * t * size;
  fP.xz += uWind.xy * push + dir.yx * sin(uTime * 4. + r.x * 30.) * uWind.z * .07 * t * size;
  fP.y -= push * .35;
  if (r.z * .999 > g.y || size < .03) fP.y = -1e5;
  fP += root - vec3(0., .02, 0.);
  vMisc = vec4(t, clim.r, clamp(g.w + clim.g * .5, 0., 1.), q.z);
`

interface GrassTier { side: number; step: number; near: [number, number]; blades: boolean }
const TIERS: Record<'high' | 'medium' | 'low', GrassTier[]> = {
  high: [{ side: 170, step: 0.165, near: [-9, -8], blades: true }, { side: 232, step: 0.49, near: [7, 12], blades: false }],
  medium: [{ side: 110, step: 0.19, near: [-9, -8], blades: true }, { side: 160, step: 0.6, near: [5, 9], blades: false }],
  low: [{ side: 96, step: 0.8, near: [-9, -8], blades: false }],
}

/** Two rings of grass that travel with the camera without any per-blade data. */
export class Grass {
  readonly map: GrassMap
  readonly meshes: THREE.Mesh[] = []
  private readonly rings: { centre: THREE.Vector2; geometry: THREE.InstancedBufferGeometry; count: number; reach: number; blades: boolean }[] = []
  private readonly datum = { value: 0 }

  constructor(shared: FloraUniforms, quality: 'high' | 'medium' | 'low', a2c: boolean, linear: boolean) {
    this.map = new GrassMap(linear)
    for (const t of TIERS[quality]) {
      const g = new THREE.InstancedBufferGeometry(), pos: number[] = [], idx: number[] = []
      if (t.blades) for (let b = 0; b < 6; b++) {
        const o = pos.length / 3
        for (let s = 0; s < 3; s++) pos.push(-1, s / 3, b, 1, s / 3, b)
        pos.push(0, 1, b)
        for (let s = 0; s < 2; s++) idx.push(o + s * 2, o + s * 2 + 1, o + s * 2 + 3, o + s * 2, o + s * 2 + 3, o + s * 2 + 2)
        idx.push(o + 4, o + 5, o + 6)
      } else for (let b = 0; b < 2; b++) { const o = pos.length / 3; pos.push(-1, 0, b, 1, 0, b, 1, 1, b, -1, 1, b); idx.push(o, o + 1, o + 2, o, o + 2, o + 3) }
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
      g.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(pos.length), 3))
      g.setIndex(idx)
      g.instanceCount = 0
      g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6)
      const m = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide }), centre = new THREE.Vector2()
      m.defines = t.blades ? { BLADES: '' } : {}
      if (a2c && !t.blades) { m.alphaToCoverage = true; m.defines['FLORA_A2C'] = '' }
      const u = { ...shared, uGround: { value: this.map.texture }, uCentre: { value: centre }, uNear: { value: new THREE.Vector2(...t.near) }, uStep: { value: t.step }, uSide: { value: t.side }, uDatum: this.datum, uSpan: { value: GRASS_SPAN } }
      m.onBeforeCompile = (s) => {
        Object.assign(s.uniforms, u)
        s.vertexShader = s.vertexShader.replace('void main() {', `${VERT}\nvoid main() {\n${MAIN}`).replace('#include <beginnormal_vertex>', 'vec3 objectNormal = fN;').replace('#include <begin_vertex>', 'vec3 transformed = fP;')
        s.fragmentShader = FRAG_GRASS(s.fragmentShader)
      }
      m.customProgramCacheKey = () => `flora-grass-${t.blades}`
      const mesh = new THREE.Mesh(g, m)
      mesh.frustumCulled = false
      mesh.receiveShadow = true
      mesh.name = t.blades ? 'grass blades' : 'grass tufts'
      this.rings.push({ centre, geometry: g, count: t.side * t.side, reach: t.blades ? 8 : REACH, blades: t.blades })
      this.meshes.push(mesh)
    }
  }
  /** Grass gathers where the camera looks: from the feet of a walker to the middle of the view from a rooftop. Returns true while the map is filling. */
  update(site: Site, camera: THREE.Vector3, ahead: THREE.Vector3, budget: number, show: boolean): boolean {
    this.datum.value = this.map.datum
    const up = camera.y - site.field.heightAt(camera.x, camera.z), on = show && up < 70
    for (const r of this.rings) {
      r.centre.set(camera.x + ahead.x * r.reach, camera.z + ahead.z * r.reach)
      // From above head height the wide ring alone reaches everything in view.
      r.geometry.instanceCount = on && (!r.blades || up < 7.5) ? r.count : 0
    }
    return on && this.map.update(site, camera.x + ahead.x * REACH, camera.z + ahead.z * REACH, budget)
  }
  dispose(): void {
    this.map.dispose()
    for (const m of this.meshes) { m.geometry.dispose(); (m.material as THREE.Material).dispose() }
  }
}
