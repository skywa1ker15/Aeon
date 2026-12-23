import * as THREE from 'three'
import type { Quality } from '../types.ts'
import { Rng } from '../../../sim/core/rng.ts'
import type { SharedUniforms } from './buildingsMaterial.ts'
import { LAYER } from './buildingsTextures.ts'

/** Smoke, flames and the few real lights. All motion is computed from time in the vertex shader: nothing is simulated per frame. */
export interface SmokeSource { x: number; y: number; z: number; kind: 'hearth' | 'chimney' | 'stack' | 'tower' | 'blaze'; seed: number }
export interface FireSource { x: number; y: number; z: number; size: number; seed: number; blaze: boolean }

/** puffs, start size, growth, rise m/s, life s, density, grey */
const SMOKE: Record<SmokeSource['kind'], readonly [number, number, number, number, number, number, number]> = {
  hearth: [10, 0.32, 2.3, 0.95, 10, 0.27, 0.42], chimney: [7, 0.36, 2.6, 1.05, 10, 0.25, 0.36], stack: [24, 1.9, 9, 2, 18, 0.24, 0.2], tower: [20, 7, 14, 2.2, 18, 0.26, 0.8], blaze: [18, 1.8, 8, 2.9, 11, 0.46, 0.05],
}
const PUFFS: Record<Quality, number> = { low: 260, medium: 700, high: 1300 }
export const LIGHTS: Record<Quality, number> = { low: 1, medium: 3, high: 4 }

/** How far a fire is from what the eye looks at: the ground in view counts like the place of the eye, and what lies behind the eye comes last. */
export function fireDistance(h: { x: number; y: number; z: number }, eye: THREE.Vector3, gaze: THREE.Vector3): number {
  const dx = h.x - eye.x, dy = h.y - eye.y, dz = h.z - eye.z, ahead = dx * gaze.x + dy * gaze.y + dz * gaze.z
  const reach = Math.min(160, Math.max(6, (eye.y - h.y) / Math.max(0.02, -gaze.y)))
  const seen = (dx - gaze.x * reach) ** 2 + (dy - gaze.y * reach) ** 2 + (dz - gaze.z * reach) ** 2
  return Math.min(dx * dx + dy * dy + dz * dz, seen * 1.5) * (ahead < -4 ? 6 : 1)
}

const quad = (): THREE.InstancedBufferGeometry => {
  const g = new THREE.InstancedBufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3))
  g.setIndex([0, 1, 2, 0, 2, 3])
  return g
}
const FOG = (): Record<string, THREE.IUniform> => ({ fogColor: { value: new THREE.Color() }, fogNear: { value: 1 }, fogFar: { value: 2000 }, fogDensity: { value: 0.00025 } })

export interface Effects {
  group: THREE.Group
  build(smoke: SmokeSource[], fires: FireSource[], quality: Quality): void
  /** `cook` 0..1: how many hearths are smoking now. */
  update(camera: THREE.Camera, night: number, cook: number, time: number): void
  dispose(): void
}

export function createEffects(shared: SharedUniforms, wind: THREE.Vector2, quality: Quality): Effects {
  const uCook = { value: 1 }, uDrift = { value: wind }
  const smokeMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, fog: true, uniforms: { ...FOG(), ...shared, uCook, uDrift },
    vertexShader: `
attribute vec4 aFrom, aRun, aLook;
uniform float uTime, uWind, uCook; uniform vec2 uDrift;
varying vec2 vQuad; varying vec4 vInk; varying float vSeed;
#include <fog_pars_vertex>
void main() {
  // aRun: phase, life, rise, density   aLook: start size, growth, grey, home fire
  float t = fract(uTime / aRun.y + aRun.x), age = t * aRun.y;
  float gust = .35 + uWind * 2.1;
  vec3 at = aFrom.xyz;
  at.y += age * aRun.z * (1. - t * .35);
  at.xz += uDrift * gust * age * (.25 + t * .9);
  at.xz += vec2(sin(aFrom.w * 40. + age * .7), cos(aFrom.w * 23. + age * .6)) * (.12 + t * aLook.y * .35);
  float size = aLook.x + aLook.y * pow(t, .8);
  vec4 mvPosition = viewMatrix * vec4(at, 1.);
  float a = aFrom.w * 50. + age * (fract(aFrom.w * 7.) - .5) * .5, c = cos(a), s = sin(a);
  mvPosition.xy += mat2(c, s, -s, c) * position.xy * size;
  float home = mix(1., step(fract(aFrom.w * 91.7), uCook), aLook.w);
  vInk = vec4(vec3(aLook.z), aRun.w * smoothstep(0., .08, t) * pow(1. - t, 1.9) * home);
  if (vInk.a < .002) mvPosition.xy = vec2(0.);
  vQuad = position.xy; vSeed = aFrom.w;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`,
    fragmentShader: `
uniform highp sampler2DArray uKit; uniform vec3 uSky, uSunCol; uniform float uNight;
varying vec2 vQuad; varying vec4 vInk; varying float vSeed;
#include <common>
#include <fog_pars_fragment>
void main() {
  float r = length(vQuad);
  float n = texture(uKit, vec3(vQuad * .16 + vSeed * 9., ${LAYER.daub}.)).b * 2. + texture(uKit, vec3(vQuad * .33 - vSeed * 5., ${LAYER.daub}.)).b - 1.5;
  float a = vInk.a * smoothstep(1., .15, r + n * .55);
  if (a < .004) discard;
  vec3 col = vInk.rgb * (uSunCol * (.5 + .25 * vQuad.y) + uSky * 1.1 + .012);
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`,
  })
  const flameMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: { uKit: shared.uKit, uTime: shared.uTime, uNight: shared.uNight },
    vertexShader: `
attribute vec4 aFrom, aRun;
uniform float uTime; varying vec2 vQuad; varying float vSeed, vGain;
void main() {
  // Upright card that turns to the eye; aRun: width, height, seed, lean
  vec4 mvPosition = viewMatrix * vec4(aFrom.xyz, 1.);
  vec3 up = (viewMatrix * vec4(0., 1., 0., 0.)).xyz;
  vec3 side = normalize(cross(up, vec3(0., 0., 1.)));
  float h = position.y * .5 + .5;
  mvPosition.xyz += side * (position.x * aRun.x + aRun.w * h * sin(uTime * 2.1 + aRun.z * 50.)) + up * h * aRun.y * (.85 + .15 * sin(uTime * 9. + aRun.z * 90.));
  vQuad = vec2(position.x, h); vSeed = aRun.z; vGain = aFrom.w;
  gl_Position = projectionMatrix * mvPosition;
}`,
    fragmentShader: `
uniform highp sampler2DArray uKit; uniform float uTime, uNight; varying vec2 vQuad; varying float vSeed, vGain;
void main() {
  vec2 q = vec2(vQuad.x * .22 + vSeed * 7., vQuad.y * .3 - uTime * .55 - vSeed * 3.);
  float n = texture(uKit, vec3(q, ${LAYER.daub}.)).b * 2. - 1., m = texture(uKit, vec3(q * 2.3 + .4, ${LAYER.daub}.)).b * 2. - 1.;
  float h = vQuad.y, w = abs(vQuad.x + n * h * 1.7);
  float body = 1. - smoothstep(0., .9, w / (.12 + .72 * pow(1. - h, .75) * smoothstep(-.12, .2, h)));
  float heat = body * (1.15 - h) + (n + m) * .9 * h;
  if (heat < .06) discard;
  vec3 col = mix(vec3(.85, .12, .01), vec3(1., .5, .1), smoothstep(.15, .5, heat)); col = mix(col, vec3(1., .68, .26), smoothstep(.6, 1.05, heat));
  gl_FragColor = vec4(col * smoothstep(.06, .4, heat) * vGain * mix(1.3, 1.6, uNight), 1.);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  })
  const smoke = new THREE.Mesh(quad(), smokeMat), flame = new THREE.Mesh(quad(), flameMat)
  smoke.frustumCulled = flame.frustumCulled = false
  smoke.renderOrder = 20; flame.renderOrder = 19
  const group = new THREE.Group()
  group.add(smoke, flame)
  // Always present, so that dusk does not recompile every material in the scene.
  const lights = Array.from({ length: LIGHTS[quality] }, () => { const l = new THREE.PointLight(0xff8a3c, 0, 46, 1.8); l.position.set(0, -500, 0); group.add(l); return l })
  let hot: FireSource[] = []
  const near = lights.map(() => -1)
  const gaze = new THREE.Vector3()
  let clock = 0

  const set = (mesh: THREE.Mesh, data: Record<string, number[]>, count: number): void => {
    mesh.geometry.dispose()
    const g = quad()
    for (const k in data) g.setAttribute(k, new THREE.InstancedBufferAttribute(new Float32Array(data[k]!), 4))
    g.instanceCount = count
    mesh.geometry = g
    mesh.visible = count > 0
  }
  smoke.visible = flame.visible = false

  return {
    group,
    build(sources, fires, q) {
      const from: number[] = [], run: number[] = [], look: number[] = []
      let left = PUFFS[q]
      // Shared fires and works first; private chimneys take what remains of the budget.
      const rank = { blaze: 0, stack: 1, tower: 1, hearth: 2, chimney: 3 }
      for (const s of [...sources].sort((a, b) => rank[a.kind] - rank[b.kind])) {
        const [puffs, start, growth, rise, life, density, grey] = SMOKE[s.kind], n = q === 'low' ? Math.ceil(puffs * 0.6) : puffs
        if (left < n) break
        left -= n
        const rng = new Rng(s.seed)
        const home = rng.next()
        for (let i = 0; i < n; i++) {
          // The fraction .w seeds shape; for home fires its chance must be the same for all puffs of one fire.
          from.push(s.x, s.y, s.z, s.kind === 'chimney' ? home : rng.next())
          run.push((i + rng.range(0, 0.5)) / n, life * (s.kind === 'chimney' ? 1 : rng.range(0.9, 1.15)), rise * rng.range(0.85, 1.15), density)
          look.push(start * rng.range(0.8, 1.2), growth * rng.range(0.8, 1.25), grey * rng.range(0.85, 1.1), s.kind === 'chimney' ? 1 : 0)
        }
      }
      set(smoke, { aFrom: from, aRun: run, aLook: look }, from.length / 4)
      const f: number[] = [], r: number[] = []
      for (const s of fires) {
        const rng = new Rng(s.seed ^ 0x5151), n = s.blaze ? 8 : 3
        for (let i = 0; i < n; i++) {
          const o = s.blaze ? s.size * 0.62 : s.size * 0.1, k = s.size * rng.range(0.55, 1)
          f.push(s.x + rng.range(-o, o), s.y - (s.blaze ? rng.range(0.4, 3.4) : 0), s.z + rng.range(-o, o), s.blaze ? 0.62 : 1)
          r.push(k * 0.5, k * (s.blaze ? 1.5 : 1.35), rng.next(), k * 0.08)
        }
      }
      set(flame, { aFrom: f, aRun: r }, f.length / 4)
      hot = fires
      clock = 0
    },
    update(camera, night, cook, time) {
      uCook.value = cook
      // Twice a second, hand the lights to the fires that matter to the eye.
      if (--clock <= 0) {
        clock = 30
        const p = camera.position
        camera.getWorldDirection(gaze)
        near.fill(-1)
        for (let k = 0; k < near.length; k++) {
          let best = 26000
          for (let i = 0; i < hot.length; i++) {
            const h = hot[i]!, d = fireDistance(h, p, gaze) / (h.blaze ? 4 : 1)
            if (d < best && !near.includes(i)) { best = d; near[k] = i }
          }
        }
      }
      for (let k = 0; k < lights.length; k++) {
        const l = lights[k]!, h = near[k]! >= 0 ? hot[near[k]!] : undefined
        if (!h) { l.intensity = 0; continue }
        const flick = 0.86 + 0.14 * Math.sin(time * 9.1 + h.seed) * Math.sin(time * 5.3 + h.seed * 0.7)
        l.position.set(h.x, h.y + (h.blaze ? 2.5 : 1), h.z)
        l.intensity = (h.blaze ? 420 : 62) * flick * (0.05 + 0.95 * night)
        l.distance = h.blaze ? 80 : 34
      }
    },
    dispose() { smoke.geometry.dispose(); flame.geometry.dispose(); smokeMat.dispose(); flameMat.dispose(); for (const l of lights) l.dispose(); group.removeFromParent() },
  }
}
