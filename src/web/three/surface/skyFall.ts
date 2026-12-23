import * as THREE from 'three'
import { Rng } from '../../../sim/core/rng.ts'
import type { Quality, TerrainField } from '../types.ts'

/** Rain, flakes (snow, ash, dust, sparks) and splashes: three instanced draws that travel with the camera. */
const COUNT: Record<Quality, { rain: number; flakes: number; splashes: number }> = {
  low: { rain: 1600, flakes: 1400, splashes: 0 }, medium: { rain: 4500, flakes: 3600, splashes: 260 }, high: { rain: 9000, flakes: 7000, splashes: 600 },
}
/** Ground heights around the camera, in a square of PATCH samples at PITCH metres. */
const PATCH = 32, PITCH = 1.5

const WRAP = /* glsl */ `
attribute vec4 aSeed;
uniform vec3 uForward, uTravel, uVelocity;
uniform float uPixel;
varying vec2 vUv;
varying float vAlpha;
/* Repeats the particle through a box ahead of the eye, so a few thousand fill any view. */
vec3 wrapped(float box, float pace, out float edge) {
  vec3 c = cameraPosition + uForward * box * .42, p = aSeed.xyz * box + uTravel * pace;
  p = mod(p - c + .5 * box, box) - .5 * box;
  edge = 1. - smoothstep(.36, .5, max(max(abs(p.x), abs(p.y)), abs(p.z)) / box);
  return c + p;
}`

const RAIN_VERTEX = /* glsl */ `${WRAP}
void main() {
  float far = step(.45, aSeed.w), box = mix(13., 58., far), k = fract(aSeed.w * 17.3), edge;
  vec3 p = wrapped(box, .84 + .3 * k, edge), v = uVelocity * (.84 + .3 * k);
  float dist = distance(p, cameraPosition), thin = .005 + .005 * far, wide = max(thin, dist * uPixel * 1.25);
  vec3 axis = normalize(v), side = normalize(cross(axis, p - cameraPosition));
  p += axis * position.y * length(v) * mix(.026, .05, far) + side * position.x * wide;
  vUv = uv;
  vAlpha = edge * smoothstep(.5, 2.2, dist) * mix(1., .8, far) * min(1., .5 + thin / wide);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}`
const RAIN_FRAGMENT = /* glsl */ `
uniform vec3 uLight;
uniform float uAmount;
varying vec2 vUv;
varying float vAlpha;
void main() {
  float x = vUv.x * 2. - 1.;
  gl_FragColor = vec4(uLight, vAlpha * uAmount * (1. - x * x) * smoothstep(0., .25, vUv.y) * smoothstep(1., .55, vUv.y));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`

const FLAKE_VERTEX = /* glsl */ `${WRAP}
uniform float uTime;
uniform vec4 uMix; // cumulative shares: snow, ash, dust, sparks
varying float vKind;
varying float vTurn;
void main() {
  float pick = fract(aSeed.w * 91.7), k = fract(aSeed.w * 17.3);
  vKind = pick < uMix.x ? 0. : pick < uMix.y ? 1. : pick < uMix.z ? 2. : 3.;
  float far = step(.35, aSeed.w), box = mix(8., 44., far), edge;
  float rise = vKind > 2.5 ? -.9 : vKind > 1.5 ? .12 : vKind > .5 ? .55 : 1.;
  vec3 v = vec3(uVelocity.x, uVelocity.y * rise, uVelocity.z) * (.75 + .5 * k);
  vec3 c = cameraPosition + uForward * box * .42;
  vec3 p = aSeed.xyz * box + vec3(uTravel.x, uTravel.y * rise, uTravel.z) * (.75 + .5 * k);
  float calm = 1. / (1. + length(uVelocity.xz) * .25);
  p += vec3(sin(uTime * (.7 + k) + aSeed.x * 40.), sin(uTime * .9 + aSeed.y * 50.) * .3, cos(uTime * (.6 + k) + aSeed.z * 40.)) * .35 * (.3 + calm);
  p = mod(p - c + .5 * box, box) - .5 * box;
  edge = 1. - smoothstep(.36, .5, max(max(abs(p.x), abs(p.y)), abs(p.z)) / box);
  p += c;
  vec3 look = p - cameraPosition;
  float dist = length(look), size = (vKind > 2.5 ? .008 : vKind > 1.5 ? .009 : vKind > .5 ? .012 : .014) * (.7 + .9 * k) * (1. + far * .8), wide = max(size, dist * uPixel * 1.5);
  // Fast flakes smear along their path, as they would in one exposure.
  vec3 axis = normalize(v + vec3(1e-3, 1e-3, 0.)), side = normalize(cross(axis, look)); axis = normalize(cross(look, side));
  p += axis * position.y * (wide + length(v) * .02) + side * position.x * wide;
  vUv = uv * 2. - 1.;
  vTurn = k * 6.283 + uTime * (k - .5) * 3.;
  vAlpha = edge * smoothstep(.35, 1.4, dist) * min(1., .3 + size / wide) * (vKind > 1.5 && vKind < 2.5 ? .3 : 1.);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}`
const FLAKE_FRAGMENT = /* glsl */ `
uniform vec3 uLight, uDust;
uniform float uAmount;
varying vec2 vUv;
varying float vAlpha, vKind, vTurn;
void main() {
  float r = length(vUv), a;
  vec3 c = uLight;
  if (vKind > .5 && vKind < 1.5) {
    float w = atan(vUv.y, vUv.x) + vTurn;
    a = smoothstep(1., .75, r * (1.15 + .22 * sin(w * 3.) + .15 * sin(w * 5. + vTurn)));
    c = vec3(dot(c, vec3(.1)));
  } else a = smoothstep(1., .15, r);
  if (vKind > 2.5) c = vec3(1.7, .34, .04); else if (vKind > 1.5) c *= uDust;
  gl_FragColor = vec4(c, a * vAlpha * uAmount);
  if (gl_FragColor.a < .004) discard;
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`

const SPLASH_VERTEX = /* glsl */ `
attribute vec4 aSeed;
uniform vec3 uForward;
uniform float uTime, uPixel;
uniform vec3 uPatch; // xz corner of the sampled square, w 1 when ready
uniform highp sampler2D uGround;
varying vec2 vUv;
varying float vAge, vAlpha, vCrown;
float ground(vec2 at) {
  vec2 q = clamp((at - uPatch.xy) / ${PITCH.toFixed(1)}, vec2(0.), vec2(${PATCH - 1}.001 - .002)), f = fract(q);
  ivec2 i = ivec2(q), j = min(i + 1, ivec2(${PATCH - 1}));
  return mix(mix(texelFetch(uGround, i, 0).r, texelFetch(uGround, ivec2(j.x, i.y), 0).r, f.x), mix(texelFetch(uGround, ivec2(i.x, j.y), 0).r, texelFetch(uGround, j, 0).r, f.x), f.y);
}
void main() {
  float beat = uTime * 2.6 + aSeed.w * 20., turn = floor(beat);
  vAge = beat - turn;
  vec2 c = cameraPosition.xz + uForward.xz * 13., p = fract(aSeed.xy + turn * vec2(.618, .414)) * 34.;
  p = c + mod(p - c + 17., 34.) - 17.;
  vCrown = step(.5, fract(aSeed.z * 7.));
  vec3 at = vec3(p.x, ground(p) + .012, p.y), look = at - cameraPosition;
  float dist = length(look), size = max((.03 + .1 * vAge) * (.7 + .6 * aSeed.z), dist * uPixel * 1.6);
  vec3 side = normalize(vec3(look.z, 0., -look.x));
  at += vCrown > .5 ? side * position.x * size * 1.1 + vec3(0., position.y + .5, 0.) * size * 1.3 : vec3(position.x, 0., position.y) * size * 2.;
  vUv = uv * 2. - 1.;
  vAlpha = uPatch.z * (1. - smoothstep(9., 17., length(p - c))) * smoothstep(.6, 1.6, dist);
  gl_Position = projectionMatrix * viewMatrix * vec4(at, 1.);
}`
const SPLASH_FRAGMENT = /* glsl */ `
uniform vec3 uLight;
uniform float uAmount;
varying vec2 vUv;
varying float vAge, vAlpha, vCrown;
void main() {
  float r = length(vUv), a;
  if (vCrown > .5) { vec2 q = vec2(abs(vUv.x), vUv.y * .5 + .5); a = smoothstep(.22, .0, abs(q.x - .25 - q.y * .55)) * smoothstep(1. - vAge * .7, .0, q.y); }
  else a = smoothstep(.3, 0., abs(r - .75));
  gl_FragColor = vec4(uLight, a * (1. - vAge) * (1. - vAge) * vAlpha * uAmount);
  if (gl_FragColor.a < .004) discard;
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`

export interface FallState {
  rain: number; snow: number; ash: number; dust: number; sparks: number
  /** Metres per second, +X east, +Z south. */
  windX: number; windZ: number
  /** Light that reaches small things in the air. */
  light: THREE.Color
  /** Tint of blown dust. */
  dustColor: THREE.Color
}

export class SkyFall {
  readonly group = new THREE.Group()
  private readonly geometry: THREE.InstancedBufferGeometry[] = []
  private readonly rain: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>
  private readonly flakes: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>
  private readonly splashes: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>
  private readonly heights = new Float32Array(PATCH * PATCH)
  private readonly pending = new Float32Array(PATCH * PATCH)
  private readonly ground = new THREE.DataTexture(this.heights, PATCH, PATCH, THREE.RedFormat, THREE.FloatType)
  private row = PATCH
  private cornerX = 0
  private cornerZ = 0
  private field: TerrainField | null = null
  private readonly shared = { uForward: { value: new THREE.Vector3() }, uTime: { value: 0 }, uPixel: { value: 0.001 }, uLight: { value: new THREE.Color() } }
  private readonly u = {
    rainTravel: new THREE.Vector3(), rainVelocity: new THREE.Vector3(), flakeTravel: new THREE.Vector3(), flakeVelocity: new THREE.Vector3(),
    rainAmount: { value: 0 }, flakeAmount: { value: 0 }, splashAmount: { value: 0 }, mix: new THREE.Vector4(), dust: new THREE.Color(), patch: new THREE.Vector3(),
  }

  constructor(seed: number) {
    const rng = new Rng(seed), max = COUNT.high, seeds = new Float32Array(max.rain * 4)
    for (let i = 0; i < seeds.length; i++) seeds[i] = rng.next()
    const attribute = new THREE.InstancedBufferAttribute(seeds, 4), quad = new THREE.PlaneGeometry(1, 1)
    const u = this.u, s = this.shared
    const layer = (name: string, order: number, vertexShader: string, fragmentShader: string, uniforms: Record<string, THREE.IUniform>): THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial> => {
      const g = new THREE.InstancedBufferGeometry()
      g.setIndex(quad.index)
      g.setAttribute('position', quad.attributes['position']!)
      g.setAttribute('uv', quad.attributes['uv']!)
      g.setAttribute('aSeed', attribute)
      this.geometry.push(g)
      const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms, transparent: true, depthWrite: false, side: THREE.DoubleSide }))
      mesh.name = name
      mesh.frustumCulled = false
      mesh.renderOrder = order
      mesh.visible = false
      this.group.add(mesh)
      return mesh
    }
    this.rain = layer('rain', 1012, RAIN_VERTEX, RAIN_FRAGMENT, { ...s, uTravel: { value: u.rainTravel }, uVelocity: { value: u.rainVelocity }, uAmount: u.rainAmount })
    this.flakes = layer('flakes', 1011, FLAKE_VERTEX, FLAKE_FRAGMENT, { ...s, uTravel: { value: u.flakeTravel }, uVelocity: { value: u.flakeVelocity }, uAmount: u.flakeAmount, uMix: { value: u.mix }, uDust: { value: u.dust } })
    this.splashes = layer('splashes', 1010, SPLASH_VERTEX, SPLASH_FRAGMENT, { ...s, uAmount: u.splashAmount, uPatch: { value: u.patch }, uGround: { value: this.ground } })
  }

  setField(field: TerrainField): void {
    this.field = field
    this.row = PATCH
    this.u.patch.z = 0
  }

  update(step: number, time: number, camera: THREE.PerspectiveCamera, quality: Quality, pixel: number, f: FallState): void {
    const s = this.shared, u = this.u, max = COUNT[quality], wind = Math.hypot(f.windX, f.windZ)
    camera.getWorldDirection(s.uForward.value)
    s.uTime.value = time
    s.uPixel.value = pixel
    s.uLight.value.copy(f.light)

    this.rain.visible = f.rain > 0.01
    if (this.rain.visible) {
      u.rainVelocity.set(f.windX * 0.55, -(8.2 + 2 * f.rain), f.windZ * 0.55)
      u.rainTravel.addScaledVector(u.rainVelocity, step)
      u.rainAmount.value = 0.3 + 0.3 * f.rain
      this.rain.geometry.instanceCount = Math.round(max.rain * Math.min(1, 0.12 + f.rain * 0.88))
    }
    const total = f.snow + f.ash + f.dust + f.sparks
    this.flakes.visible = total > 0.01
    if (this.flakes.visible) {
      u.flakeVelocity.set(f.windX * 0.8, -(1.05 + 0.05 * wind), f.windZ * 0.8)
      u.flakeTravel.addScaledVector(u.flakeVelocity, step)
      u.mix.set(f.snow / total, (f.snow + f.ash) / total, (f.snow + f.ash + f.dust) / total, 1)
      u.dust.copy(f.dustColor)
      u.flakeAmount.value = 0.9
      this.flakes.geometry.instanceCount = Math.round(max.flakes * Math.min(1, total))
    }
    const field = this.field, above = field ? camera.position.y - Math.max(field.heightAt(camera.position.x, camera.position.z), field.waterAt(camera.position.x, camera.position.z)) : Infinity
    this.splashes.visible = max.splashes > 0 && f.rain > 0.03 && above < 28
    if (this.splashes.visible && field) {
      this.sample(field, camera.position.x + s.uForward.value.x * 13, camera.position.z + s.uForward.value.z * 13)
      u.splashAmount.value = 0.5 * Math.min(1, 0.3 + f.rain) * (1 - above / 28)
      this.splashes.geometry.instanceCount = Math.round(max.splashes * Math.min(1, 0.15 + f.rain))
    }
  }

  /** Refreshes the height patch a few rows per frame, then swaps it in whole. */
  private sample(field: TerrainField, x: number, z: number): void {
    const half = (PATCH * PITCH) / 2
    if (this.row >= PATCH) {
      if (this.u.patch.z === 1 && Math.hypot(x - half - this.u.patch.x, z - half - this.u.patch.y) < 6) return
      this.cornerX = x - half
      this.cornerZ = z - half
      this.row = 0
    }
    for (const end = Math.min(PATCH, this.row + 8); this.row < end; this.row++) for (let i = 0; i < PATCH; i++) {
      const px = this.cornerX + i * PITCH, pz = this.cornerZ + this.row * PITCH
      this.pending[this.row * PATCH + i] = Math.max(field.heightAt(px, pz), field.waterAt(px, pz))
    }
    if (this.row < PATCH) return
    this.heights.set(this.pending)
    this.ground.needsUpdate = true
    this.u.patch.set(this.cornerX, this.cornerZ, 1)
  }

  dispose(): void {
    this.group.removeFromParent()
    for (const g of this.geometry) g.dispose()
    for (const m of [this.rain, this.flakes, this.splashes]) m.material.dispose()
    this.ground.dispose()
  }
}
