/** The cloud layer the camera passes through between orbit and ground. Drawn as the last object of a scene, so it needs no extra pass. */
import * as THREE from 'three'

const FRAGMENT = /* glsl */ `
uniform float uAmount, uRush, uTime, uAspect; uniform vec3 uLit, uShade;
varying vec2 vUv;
float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { s += a * noise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 7.1; a *= 0.5; }
  return s;
}
void main() {
  vec2 p = (vUv - vec2(0.5, 0.46)) * vec2(uAspect, 1.0);
  float d = 0.0, light = 0.0, sum = 0.0;
  // Four sheets of cloud, each growing past the camera and handing over to the next.
  for (int i = 0; i < 4; i++) {
    float fi = float(i), z = fract(uRush + fi * 0.25), w = sin(3.14159 * z);
    vec2 q = p * mix(4.2, 0.55, z) + fi * 19.7 + uTime * 0.03;
    float n = fbm(q);
    d += w * n; sum += w;
    light += w * (n - fbm(q + vec2(0.05, 0.22)));
  }
  d /= sum; light /= sum;
  d = clamp((d - 0.48) * 2.6 + 0.5, 0.0, 1.0);
  float edge = mix(1.0, -0.42, uAmount);
  float a = max(smoothstep(edge, edge + 0.42, d), smoothstep(0.8, 1.0, uAmount));
  // Thick parts catch light on their upper side; thin parts let the haze behind them show.
  vec3 c = mix(uShade, uLit, clamp(0.5 + light * 3.4 + (d - 0.5) * 0.45 + (vUv.y - 0.5) * 0.4, 0.0, 1.0));
  gl_FragColor = vec4(c, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`

const DAY_LIT = new THREE.Color(0.86, 0.87, 0.87), DAY_SHADE = new THREE.Color(0.36, 0.41, 0.46)
const LOW_LIT = new THREE.Color(0.86, 0.6, 0.42), LOW_SHADE = new THREE.Color(0.26, 0.21, 0.21)
const NIGHT_LIT = new THREE.Color(0.03, 0.038, 0.055), NIGHT_SHADE = new THREE.Color(0.006, 0.009, 0.016)

/** One look shared by both scenes, each with its own mesh. */
export class CloudVeil {
  readonly meshes: THREE.Mesh[]
  private readonly geometry = new THREE.BufferGeometry()
  private readonly material: THREE.ShaderMaterial
  private readonly u = { uAmount: { value: 0 }, uRush: { value: 0 }, uTime: { value: 0 }, uAspect: { value: 1 }, uLit: { value: DAY_LIT.clone() }, uShade: { value: DAY_SHADE.clone() } }

  constructor(count: number) {
    this.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3))
    this.material = new THREE.ShaderMaterial({
      uniforms: this.u, fragmentShader: FRAGMENT, transparent: true, depthTest: false, depthWrite: false,
      vertexShader: 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    })
    this.meshes = Array.from({ length: count }, () => {
      const m = new THREE.Mesh(this.geometry, this.material)
      m.name = 'cloudVeil'
      m.frustumCulled = false
      m.renderOrder = 1e6
      m.visible = false
      m.raycast = () => {}
      return m
    })
  }
  /** `rush` advances the clouds past the camera; `height` is the sine of the sun's height. */
  update(amount: number, rush: number, dt: number, aspect: number, height: number): void {
    for (const m of this.meshes) m.visible = amount > 0.002
    if (amount <= 0.002) return
    const u = this.u, day = THREE.MathUtils.smoothstep(height, 0.02, 0.35), dark = THREE.MathUtils.smoothstep(-height, 0.02, 0.2)
    u.uAmount.value = amount
    u.uRush.value = (u.uRush.value + rush * dt) % 1
    u.uTime.value = (u.uTime.value + dt) % 1000
    u.uAspect.value = aspect
    u.uLit.value.copy(LOW_LIT).lerp(DAY_LIT, day).lerp(NIGHT_LIT, dark)
    u.uShade.value.copy(LOW_SHADE).lerp(DAY_SHADE, day).lerp(NIGHT_SHADE, dark)
  }
  dispose(): void { this.geometry.dispose(); this.material.dispose() }
}
