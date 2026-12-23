import * as THREE from 'three'
import { hashInts, Rng } from '../../../sim/core/rng.ts'
import { eachNeighbor } from '../../../sim/core/grid.ts'
import type { World } from '../../../sim/types.ts'
import { CELL_SPACING, type Place, type Quality } from '../types.ts'
import { AIR, AIR_GLSL } from './skyFog.ts'

/**
 * Burning land and erupting volcanoes that are active right now, in the focus cell or the cells around it:
 * tongues of flame along the fire line and columns of lit smoke. One instanced, premultiplied draw.
 */
const MAX = 1000
interface Source { x: number; y: number; z: number; scale: number; volcano: boolean; strength: number; seed: number }

const VERTEX = /* glsl */ `
attribute vec4 aAt;    // metres, scale
attribute vec4 aKind;  // 0 flame 1 smoke 2 ash column, seed, phase, strength
uniform vec2 uWind;
uniform float uTime;
varying vec2 vUv;
varying vec4 vPuff;    // kind, seed, age, strength
varying vec3 vRay;
varying float vHigh;
void main() {
  float kind = aKind.x, s = aAt.w, seed = aKind.y;
  vec3 at = aAt.xyz, up = vec3(0., 1., 0.);
  float age = 0., wide, tall;
  if (kind < .5) {
    float beat = .8 + .35 * sin(uTime * (5. + 3. * seed) + seed * 40.) * sin(uTime * 3.1 + seed * 17.);
    wide = 17. * s * (.7 + .6 * seed); tall = 21. * s * beat * (.6 + .8 * aKind.z);
    at.y += tall * .42;
    vHigh = 0.;
  } else {
    age = fract(uTime * (kind > 1.5 ? .011 : .021) + aKind.z);
    float climb = kind > 1.5 ? pow(age, .8) : age * (.75 + .25 * age), grow = kind > 1.5 ? mix(170., 760., pow(age, .8)) : mix(46., 160., age);
    wide = tall = grow * s * (.8 + .5 * seed);
    float height = (kind > 1.5 ? 3600. : 420.) * s * climb;
    vHigh = climb;
    vec2 blow = uWind * (kind > 1.5 ? 2600. : 520.) * s * pow(age, 1.5);
    at += vec3(blow.x, height, blow.y);
    at.xz += (vec2(fract(seed * 13.7), fract(seed * 71.3)) - .5) * grow * s * (kind > 1.5 ? .7 + 2.2 * age * age : .8);
  }
  vec3 look = at - cameraPosition, side = normalize(vec3(look.z, 0., -look.x));
  if (kind > .5) up = normalize(cross(side, normalize(look)));
  if (up.y < 0.) up = -up;
  at += side * position.x * wide + up * position.y * tall;
  vUv = uv * 2. - 1.;
  vPuff = vec4(kind, seed, age, aKind.w);
  vRay = at - cameraPosition;
  gl_Position = projectionMatrix * viewMatrix * vec4(at, 1.);
}`

const FRAGMENT = /* glsl */ `
uniform highp sampler3D uNoise;
uniform float uTime;
uniform vec3 uSunLight, uFill, uLightDir;
uniform float uGlow;
varying vec2 vUv;
varying vec4 vPuff;
varying vec3 vRay;
varying float vHigh;
${AIR_GLSL}
void main() {
  vec4 c;
  if (vPuff.x < .5) {
    // Flame: noise climbs through a tapering tongue; the core is hottest near the ground.
    float y = vUv.y * .5 + .5, n = texture(uNoise, vec3(vUv.x * .22 + vPuff.y * 5., y * .3 - uTime * .32, vPuff.y + uTime * .05)).r;
    float body = 1. - abs(vUv.x + (n - .5) * 1.4 * y) / max(.05, pow(1. - y, .6) * .95), hot = clamp(body + (n - .5) * 2.4 - y * .55, 0., 1.);
    hot *= smoothstep(0., .1, y);
    vec3 fire = mix(vec3(1.3, .17, .015), vec3(3.4, 1.15, .16), hot * hot) * smoothstep(.04, .5, hot);
    c = vec4(fire * vPuff.w, smoothstep(.1, .7, hot) * .35 * vPuff.w);
  } else {
    float r2 = dot(vUv, vUv);
    if (r2 > 1.) discard;
    bool ash = vPuff.x > 1.5;
    vec3 n = vec3(vUv, sqrt(1. - r2));
    vec4 t = texture(uNoise, vec3(vUv * .2 + vPuff.y * 7., vPuff.y * 3. + uTime * .006));
    float dense = smoothstep(.12, .72, (1. - sqrt(r2)) * 1.25 + (t.a * .6 + t.r * .4 - .5) * 1.25);
    float a = dense * smoothstep(0., .06, vPuff.z) * (ash ? smoothstep(1., .4, vPuff.z) * .9 : pow(1. - vPuff.z, 1.4) * .62) * vPuff.w;
    if (a < .004) discard;
    // The billboard is shaded as a ball: sun from its side, sky from above, fire from below.
    vec3 fwd = normalize(-vRay), side = normalize(vec3(fwd.z, 0., -fwd.x)), up = cross(fwd, side);
    vec3 normal = normalize(side * -n.x + up * n.y + fwd * n.z + (t.gbr - .5) * 1.3);
    vec3 albedo = ash ? vec3(.17, .155, .15) : mix(vec3(.2, .17, .15), vec3(.5, .47, .45), smoothstep(0., .5, vHigh));
    vec3 light = uSunLight * clamp(dot(normal, uLightDir) * .6 + .4, 0., 1.) + uFill * (.65 + .35 * normal.y);
    vec3 glow = vec3(4.2, 1.55, .36) * uGlow * exp(-vHigh * (ash ? 7. : 8.)) * clamp(.7 - .6 * normal.y, .1, 1.3) * (.25 + 1.5 * smoothstep(.3, .75, t.b * .6 + vPuff.y * .4));
    c = vec4((albedo * light + glow * albedo) * a, a);
  }
  vec3 left, added;
  airAlong(vRay, left, added);
  gl_FragColor = vec4(c.rgb * left + added * c.a, c.a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`

const pale = new THREE.Color()

export class SkyPlume {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>
  /** Horizontal direction from the settlement to the strongest fire, and how strongly it lights the scene, 0..1. */
  readonly glowDir = new THREE.Vector3(1, 0.15, 0)
  glow = 0
  private readonly at = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4)
  private readonly kind = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4)
  private sources: Source[] = []
  private key = ''
  private quality: Quality = 'high'

  constructor(noise: THREE.Data3DTexture) {
    const quad = new THREE.PlaneGeometry(1, 1), g = new THREE.InstancedBufferGeometry()
    g.setIndex(quad.index)
    g.setAttribute('position', quad.attributes['position']!)
    g.setAttribute('uv', quad.attributes['uv']!)
    g.setAttribute('aAt', this.at)
    g.setAttribute('aKind', this.kind)
    g.instanceCount = 0
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
      vertexShader: VERTEX, fragmentShader: FRAGMENT, transparent: true, depthWrite: false, premultipliedAlpha: true, side: THREE.DoubleSide,
      uniforms: { aeonAir: { value: AIR }, uNoise: { value: noise }, uTime: { value: 0 }, uWind: { value: new THREE.Vector2() }, uSunLight: { value: new THREE.Color() }, uFill: { value: new THREE.Color() }, uLightDir: { value: new THREE.Vector3(0, 1, 0) }, uGlow: { value: 1 } },
    }))
    this.mesh.name = 'smoke and fire'
    this.mesh.frustumCulled = false
    this.mesh.visible = false
    this.mesh.renderOrder = 1005
  }

  /** Reads active hazards again; rebuilds only when the set of fires changed. */
  observe(world: World, place: Place, quality: Quality): void {
    const near = new Map<number, [number, number]>([[place.cell, [0, 0]]]), g = world.planet.grid, p = g.pos, o = place.cell * 3
    // East is north x up: the globe is right-handed with +Y north, so longitude grows westward on the stage.
    const x = p[o]!, y = p[o + 1]!, z = p[o + 2]!, flat = Math.max(1e-6, Math.hypot(x, z))
    eachNeighbor(g, place.cell, (n) => {
      const dx = p[n * 3]! - x, dy = p[n * 3 + 1]! - y, dz = p[n * 3 + 2]! - z
      const east = (dx * z - dz * x) / flat, north = dy * flat - ((dx * x + dz * z) * y) / flat, l = Math.max(1e-9, Math.hypot(east, north))
      near.set(n, [(east / l) * CELL_SPACING, (-north / l) * CELL_SPACING])
    })
    const active = world.hazards.filter((h) => (h.kind === 'wildfire' || h.kind === 'eruption') && h.startTick <= world.tick && h.endTick >= world.tick && (near.has(h.cell) || h.cells.some((c) => near.has(c))))
    const key = `${place.cell}:${quality}:${active.map((h) => `${h.id}/${h.severity.toFixed(2)}/${h.cells.length}`).join()}`
    if (key === this.key) return
    this.key = key
    this.quality = quality
    this.sources = []
    const centre = place.layout?.center ?? { x: 0, z: 0 }, radius = place.layout?.radius ?? 80
    for (const h of active) {
      if (h.kind === 'eruption') {
        const spot = near.get(h.cell) ?? near.get(h.cells.find((c) => near.has(c))!)!
        const own = spot[0] === 0 && spot[1] === 0, a = new Rng(hashInts(world.meta.seedHash, h.cell)).next() * Math.PI * 2
        const x = own ? Math.cos(a) * 2600 : spot[0], z = own ? Math.sin(a) * 2600 : spot[1]
        this.sources.push({ x, y: place.field.heightAt(x, z), z, scale: 0.5 + 0.5 * h.severity, volcano: true, strength: 0.6 + 0.4 * h.severity, seed: hashInts(h.id, 1) })
      } else for (const cell of new Set([h.cell, ...h.cells])) {
        const spot = near.get(cell)
        if (spot) this.fireLine(world, place, h.id, cell, spot, h.severity, centre, radius)
      }
    }
    this.fill()
    let best: Source | null = null, power = 0
    for (const s of this.sources) {
      const d = Math.hypot(s.x - centre.x, s.z - centre.z), w = (s.strength * (s.volcano ? 2.2 : 1) * 700) / (700 + d)
      if (w > power) { power = w; best = s }
    }
    this.glow = Math.min(1, power * 1.6)
    if (best) this.glowDir.set(best.x - centre.x, 0, best.z - centre.z).normalize().setY(0.16).normalize()
  }

  /** A front along the most wooded flank of the settlement, or a line through a burning neighbour cell. */
  private fireLine(world: World, place: Place, hazard: number, cell: number, spot: [number, number], severity: number, centre: { x: number; z: number }, radius: number): void {
    const rng = new Rng(hashInts(world.meta.seedHash, hazard, cell)), f = place.field, own = cell === place.cell
    let ox = spot[0], oz = spot[1], across = rng.next() * Math.PI
    if (own) {
      let best = -1
      for (let i = 0; i < 24; i++) {
        const a = rng.next() * Math.PI * 2, r = radius + rng.range(260, 620), x = centre.x + Math.cos(a) * r, z = centre.z + Math.sin(a) * r
        if (f.waterAt(x, z) > f.heightAt(x, z)) continue
        const s = f.sample(x, z), score = s.forest + 0.3 * s.vegetation + rng.next() * 0.15
        if (score > best) { best = score; ox = x; oz = z; across = a + Math.PI / 2 }
      }
      if (best < 0) return
    }
    const n = own ? 9 : 5, gap = own ? 62 : 260
    for (let i = 0; i < n; i++) {
      const t = (i - (n - 1) / 2) * gap + rng.range(-0.3, 0.3) * gap, bend = rng.range(-0.35, 0.35) * gap
      const x = ox + Math.cos(across) * t - Math.sin(across) * bend, z = oz + Math.sin(across) * t + Math.cos(across) * bend
      if (f.waterAt(x, z) > f.heightAt(x, z)) continue
      this.sources.push({ x, y: f.heightAt(x, z), z, scale: own ? 0.75 + 0.5 * rng.next() : 2.4, volcano: false, strength: 0.55 + 0.45 * severity, seed: hashInts(hazard, cell, i) })
    }
  }

  private fill(): void {
    const at = this.at.array as Float32Array, kind = this.kind.array as Float32Array, thin = this.quality === 'low' ? 0.5 : 1
    let n = 0
    const put = (s: Source, k: number, spread: number, rng: Rng, phase: number): void => {
      if (n >= MAX) return
      at[n * 4] = s.x + rng.range(-spread, spread); at[n * 4 + 1] = s.y; at[n * 4 + 2] = s.z + rng.range(-spread, spread); at[n * 4 + 3] = s.scale
      kind[n * 4] = k; kind[n * 4 + 1] = rng.next(); kind[n * 4 + 2] = phase; kind[n * 4 + 3] = s.strength
      n++
    }
    // Smoke first, flames after, so that fire shows in front of the haze it makes.
    for (const s of this.sources) {
      const rng = new Rng(s.seed), puffs = Math.round((s.volcano ? 90 : 30) * thin)
      for (let i = 0; i < puffs; i++) put(s, s.volcano ? 2 : 1, s.volcano ? 40 : 14 * s.scale, rng, i / puffs)
    }
    for (const s of this.sources) {
      const rng = new Rng(s.seed + 1), tongues = s.volcano ? 5 : 8
      for (let i = 0; i < tongues; i++) put(s.volcano ? { ...s, scale: 14 * s.scale } : s, 0, s.volcano ? 60 : 24 * s.scale, rng, rng.next())
    }
    this.mesh.geometry.instanceCount = n
    this.mesh.visible = n > 0
    this.at.needsUpdate = this.kind.needsUpdate = true
  }

  update(time: number, windX: number, windZ: number, sun: THREE.Color, fill: THREE.Color, lightDir: THREE.Vector3, dark: number): void {
    if (!this.mesh.visible) return
    const u = this.mesh.material.uniforms
    u['uTime']!.value = time
    ;(u['uWind']!.value as THREE.Vector2).set(windX / 14, windZ / 14)
    ;(u['uSunLight']!.value as THREE.Color).copy(sun).lerp(pale.setScalar(0.3 * sun.r + 0.5 * sun.g + 0.2 * sun.b), 0.65).multiplyScalar(1 / Math.PI)
    ;(u['uFill']!.value as THREE.Color).copy(fill)
    ;(u['uLightDir']!.value as THREE.Vector3).copy(lightDir)
    u['uGlow']!.value = 0.05 + 0.95 * dark
  }
  dispose(): void {
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
  }
}
