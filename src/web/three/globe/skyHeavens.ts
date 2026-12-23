/** Everything beyond the air: stars and the galaxy's band, the sun with its glare, one moon. */
import * as THREE from 'three'
import { hashInts, Rng } from '../../../sim/core/rng.ts'
import { ADDITIVE, GLSL_AIR, GLSL_OUT, skyMesh, type SkyUniforms } from './skyScatter.ts'

/** Blackbody colour in linear light, brightest channel 1. Fit by Tanner Helland, converted from sRGB. */
function starColor(kelvin: number, out: THREE.Color): THREE.Color {
  const t = kelvin / 100
  const r = t <= 66 ? 255 : 329.7 * (t - 60) ** -0.1332
  const g = t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * (t - 60) ** -0.0755
  const b = t >= 66 ? 255 : 138.52 * Math.log(t - 10) - 305.04
  const c = (v: number): number => Math.min(255, Math.max(0, v)) / 255
  return out.setRGB(c(r), c(g), c(b), THREE.SRGBColorSpace)
}

/** Stars in galactic coordinates: magnitudes follow the real count law (about three times as many per step), faint ones crowd the plane z = 0. */
function starGeometry(seed: number, count: number): THREE.BufferGeometry {
  const rng = new Rng(hashInts(seed, 0x57a4)), color = new THREE.Color()
  const pos = new Float32Array(count * 3), tint = new Float32Array(count * 4)
  for (let i = 0; i < count; i++) {
    const mag = Math.max(-1.4, 7.0 + Math.log10(rng.next() + 1e-9) / 0.5)
    const disc = rng.chance(0.18 + 0.07 * Math.max(0, mag))
    const z = disc ? Math.max(-1, Math.min(1, rng.normal(0, 0.14))) : rng.range(-1, 1)
    const a = rng.range(0, Math.PI * 2), r = Math.sqrt(1 - z * z)
    pos[i * 3] = r * Math.cos(a); pos[i * 3 + 1] = r * Math.sin(a); pos[i * 3 + 2] = z
    // Most stars seen by eye are white or blue-white, with a warm minority of giants.
    const kind = rng.next()
    starColor(kind < 0.30 ? rng.range(9500, 20000) : kind < 0.66 ? rng.range(6400, 9500) : kind < 0.86 ? rng.range(4900, 6400) : rng.range(3300, 4900), color)
    const flux = 10 ** (-0.4 * (mag - 2.2))
    // Brightness goes into intensity first, then into size, as a lens would show it.
    const size = 2.1 + 1.3 * Math.max(0, 3.4 - mag) ** 0.8
    const gain = Math.min(6, 0.16 + 1.25 * flux ** 0.6) / (1 + 0.08 * (size - 2.1) ** 2)
    tint[i * 4] = color.r * gain; tint[i * 4 + 1] = color.g * gain; tint[i * 4 + 2] = color.b * gain; tint[i * 4 + 3] = size
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  g.setAttribute('tint', new THREE.BufferAttribute(tint, 4))
  return g
}

/** Directions only: the sky is infinitely far, so the camera's position and far plane do not matter. */
const AT_INFINITY = /* glsl */ `vec4 far(vec3 d) { return (projectionMatrix * vec4(mat3(modelViewMatrix) * d, 1.0)).xyww; }`

const STAR_VERTEX = /* glsl */ `
attribute vec4 tint; uniform float uPixel; varying vec3 vTint; ${AT_INFINITY}
void main() { vTint = tint.rgb; gl_Position = far(position); gl_PointSize = max(2.0, tint.a * uPixel); }`
const STAR_FRAGMENT = /* glsl */ `
varying vec3 vTint;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0; float d = dot(p, p);
  gl_FragColor = vec4(vTint * (exp(-4.5 * d) * (1.0 - smoothstep(0.7, 1.0, d))), 1.0);
  ${GLSL_OUT}
}`

const BAND_VERTEX = /* glsl */ `varying vec3 vDir; ${AT_INFINITY} void main() { vDir = position; gl_Position = far(position); }`
const BAND_FRAGMENT = /* glsl */ `
varying vec3 vDir; uniform sampler3D uNoise;
void main() {
  vec3 d = normalize(vDir);
  // Three unbent layers down to a third of a degree: broad or warped noise would read as smoke in front of the stars.
  vec4 a = texture(uNoise, d * 1.9 + 0.13), b = texture(uNoise, d.zxy * 5.3 + 0.41), c = texture(uNoise, d.yzx * 13.0 + 0.77);
  float core = exp(-dot(d - vec3(1.0, 0.0, 0.0), d - vec3(1.0, 0.0, 0.0)) * 2.6);
  float lat = d.z + (a.g - 0.5) * 0.05, width = 0.060 + 0.060 * core;
  float band = exp(-lat * lat / (width * width)) * (0.30 + 1.2 * core);
  float clump = a.r * 0.36 + b.r * 0.34 + c.r * 0.30;
  float grain = 0.25 + 1.5 * smoothstep(0.36, 0.72, clump);
  // Dust lanes split the band along its middle.
  float dust = exp(-pow((lat + (b.g - 0.5) * 0.06) / 0.026, 2.0)) * smoothstep(0.42, 0.60, a.b * 0.36 + b.b * 0.34 + c.b * 0.30);
  vec3 tint = mix(vec3(0.66, 0.77, 1.0), vec3(1.0, 0.84, 0.66), clamp(core * 0.8 + dust * 0.3, 0.0, 1.0));
  gl_FragColor = vec4(tint * band * grain * (1.0 - 0.85 * dust) * 0.028, 1.0);
  ${GLSL_OUT}
}`

/** Angular radius of the disc and of the glare around it, as tangents. */
const DISC = 0.0088, GLARE = 0.42
const SUN_VERTEX = /* glsl */ `
varying vec2 vAt; flat varying float vSeen; flat varying vec3 vThrough;
${GLSL_AIR}
void main() {
  vAt = position.xy;
  vec3 c = mat3(viewMatrix) * uSun;
  gl_Position = (projectionMatrix * vec4(c + vec3(position.xy * ${GLARE.toFixed(3)}, 0.0) * abs(c.z), 1.0)).xyww;
  // How much of the disc clears the horizon, and what the air on the way leaves of it.
  float b = dot(cameraPosition, uSun), low = sqrt(max(dot(cameraPosition, cameraPosition) - b * b, 0.0));
  float half_ = max(${DISC.toFixed(4)} * abs(b), 1e-4);
  vSeen = b < 0.0 ? smoothstep(-half_, half_, low - 1.0) : 1.0;
  vThrough = b < 0.0 ? extinction(2.0 * columnTo(max(low - 1.0, 0.0), 0.0) * step(low - 1.0, uAir.x)) : vec3(1.0);
}`
const SUN_FRAGMENT = /* glsl */ `
varying vec2 vAt; flat varying float vSeen; flat varying vec3 vThrough;
uniform vec3 uSunLight;
void main() {
  if (vSeen <= 0.0) discard;
  float r = length(vAt), t = r * ${GLARE.toFixed(3)} / ${DISC.toFixed(4)};
  float px = fwidth(t), rim = sqrt(max(1.0 - t * t, 0.0));
  float disc = (1.0 - smoothstep(1.0 - px, 1.0 + px, t)) * (0.55 + 0.45 * rim);
  float fade = 1.0 - smoothstep(0.35, 1.0, r);
  float glare = (0.55 / (1.0 + t * t * t * 0.8) + 0.016 / (1.0 + t * 0.45)) * fade * fade;
  vec3 light = uSunLight * vThrough * (disc * 9.0 + glare * mix(vec3(1.0, 0.86, 0.68), vec3(1.0), exp(-t * 0.15))) * vSeen;
  gl_FragColor = vec4(light, 1.0);
  ${GLSL_OUT}
}`

/** Albedo and slopes of a cratered moon on a latitude-longitude map: R = brightness, G/B = tilt east and north. */
function moonTexture(seed: number): THREE.DataTexture {
  const w = 256, h = 128, rng = new Rng(hashInts(seed, 0x3007))
  const height = new Float32Array(w * h), albedo = new Float32Array(w * h).fill(0.62)
  const stamp = (fn: (d: number, at: number) => void, reach: number): void => {
    const z = rng.range(-1, 1), a = rng.range(0, Math.PI * 2), r = Math.sqrt(1 - z * z), x = r * Math.cos(a), y = r * Math.sin(a)
    const lat = Math.asin(z), j0 = Math.max(0, Math.floor(((lat - reach) / Math.PI + 0.5) * h)), j1 = Math.min(h - 1, Math.ceil(((lat + reach) / Math.PI + 0.5) * h))
    for (let j = j0; j <= j1; j++) {
      const b = ((j + 0.5) / h - 0.5) * Math.PI, cb = Math.cos(b), sb = Math.sin(b)
      for (let i = 0; i < w; i++) {
        const l = ((i + 0.5) / w) * Math.PI * 2
        const d = Math.acos(Math.min(1, x * cb * Math.cos(l) + y * cb * Math.sin(l) + z * sb))
        if (d < reach) fn(d / reach, j * w + i)
      }
    }
  }
  // Dark lava plains first, then craters from large to small, some with bright rays.
  for (let k = 0; k < 16; k++) { const deep = rng.range(0.07, 0.20); stamp((d, at) => { albedo[at]! -= deep * (1 - d * d) ** 1.5 * (albedo[at]! > 0.32 ? 1 : 0.15) }, rng.range(0.2, 0.62)) }
  for (let k = 0; k < 190; k++) {
    const size = 0.035 + 0.17 * rng.next() ** 4, fresh = rng.chance(0.14) ? 0.22 : 0.03
    stamp((d, at) => {
      const x = d * 2
      height[at]! += size * (x < 1 ? (x * x - 1) * 0.30 + 0.06 : 0.06 * (2 - x) ** 2)
      albedo[at]! += fresh * (1 - d) ** 1.6
    }, size)
  }
  const data = new Uint8Array(w * h * 4)
  for (let j = 0, o = 0; j < h; j++) for (let i = 0; i < w; i++, o += 4) {
    const at = j * w + i, cb = Math.max(0.2, Math.cos(((j + 0.5) / h - 0.5) * Math.PI))
    const east = (height[j * w + ((i + 1) % w)]! - height[j * w + ((i + w - 1) % w)]!) / ((4 * Math.PI) / w) / cb
    const north = (height[Math.min(h - 1, j + 1) * w + i]! - height[Math.max(0, j - 1) * w + i]!) / ((2 * Math.PI) / h)
    data[o] = Math.max(0, Math.min(255, albedo[at]! * 255))
    data[o + 1] = Math.max(0, Math.min(255, 128 + east * 90))
    data[o + 2] = Math.max(0, Math.min(255, 128 + north * 90))
    data[o + 3] = 255
  }
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat)
  t.wrapS = THREE.RepeatWrapping
  t.minFilter = THREE.LinearMipmapLinearFilter
  t.magFilter = THREE.LinearFilter
  t.generateMipmaps = true
  t.needsUpdate = true
  return t
}

const MOON_VERTEX = /* glsl */ `
varying vec3 vLocal, vWorld, vNormal2;
void main() {
  vLocal = position;
  vNormal2 = mat3(modelMatrix) * position;
  vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
  // Just inside the far plane, whatever the camera's range: in front of the stars, behind everything else.
  gl_Position.z = gl_Position.w * 0.99999;
}`
const MOON_FRAGMENT = /* glsl */ `
varying vec3 vLocal, vWorld, vNormal2; uniform sampler2D uMoon; uniform vec3 uSun, uSunLight;
void main() {
  vec3 p = normalize(vLocal), n = normalize(vNormal2);
  vec4 m = textureGrad(uMoon, vec2(atan(p.z, p.x) / 6.28318 + (p.z < 0.0 ? 1.0 : 0.0), asin(clamp(p.y, -1.0, 1.0)) / 3.14159 + 0.5), dFdx(p.xy) * 0.3, dFdy(p.xy) * 0.3);
  vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), n) + 1e-4), north = cross(n, east);
  vec2 tilt = (m.gb - 0.502) * 2.0;
  vec3 b = normalize(n + east * tilt.x * 1.1 - north * tilt.y * 1.1);
  float l = max(dot(b, uSun), 0.0) * smoothstep(-0.02, 0.06, dot(n, uSun)), v = max(dot(n, normalize(cameraPosition - vWorld)), 0.05);
  // Dust scatters light back the way it came, so a full moon looks flat rather than like a ball.
  float shade = l / (l + v) * 1.5;
  // Inside the planet's shadow only the light bent through its air arrives: a dim copper moon.
  float behind = -dot(vWorld, uSun), off = length(vWorld + uSun * behind);
  float eclipse = behind > 0.0 ? 1.0 - smoothstep(0.80, 1.10, off) : 0.0;
  vec3 sun = uSunLight * mix(vec3(1.0), vec3(0.060, 0.016, 0.006), eclipse);
  gl_FragColor = vec4((sun * shade * 0.30 + vec3(0.0012, 0.0015, 0.0020)) * m.r * vec3(1.02, 1.0, 0.95), 1.0);
  ${GLSL_OUT}
}`

export function createHeavens(uniforms: SkyUniforms) {
  /** Turns with the sun, because the planet stands still and its sky goes round. */
  const sphere = new THREE.Group()
  const galaxy = new THREE.Group()
  sphere.name = 'sky:heavens'
  sphere.add(galaxy)

  const uPixel = { value: 1 }
  const starMaterial = new THREE.ShaderMaterial({ ...ADDITIVE, uniforms: { uPixel }, vertexShader: STAR_VERTEX, fragmentShader: STAR_FRAGMENT })
  const stars = skyMesh(new THREE.Points(new THREE.BufferGeometry(), starMaterial), -9, 'sky:stars')
  const bandMaterial = new THREE.ShaderMaterial({ ...ADDITIVE, uniforms: { uNoise: uniforms.uNoise }, vertexShader: BAND_VERTEX, fragmentShader: BAND_FRAGMENT, side: THREE.BackSide })
  const band = skyMesh(new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), bandMaterial), -10, 'sky:galaxy')
  galaxy.add(band, stars)

  const sunMaterial = new THREE.ShaderMaterial({ ...ADDITIVE, uniforms, vertexShader: SUN_VERTEX, fragmentShader: SUN_FRAGMENT, depthTest: false })
  const sun = skyMesh(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), sunMaterial), 7, 'sky:sun')

  const uMoon = { value: null as THREE.DataTexture | null }
  const moonMaterial = new THREE.ShaderMaterial({ uniforms: { ...uniforms, uMoon }, vertexShader: MOON_VERTEX, fragmentShader: MOON_FRAGMENT })
  const moon = skyMesh(new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), moonMaterial), 0, 'sky:moon')

  const size = new THREE.Vector2()
  let seed = -1, count = 0, phase = 0, tilt = 0, reach = 24
  return {
    objects: [sphere, sun, moon] as THREE.Object3D[],
    setSeed(next: number, stars_: number): void {
      if (next !== seed) {
        const rng = new Rng(hashInts(next, 0x3e4))
        galaxy.rotation.set(rng.range(0.6, 1.5), rng.range(0, Math.PI * 2), rng.range(0, Math.PI * 2))
        phase = rng.range(0.7, 5.6); tilt = rng.range(-0.22, 0.22); reach = rng.range(21, 28)
        moon.scale.setScalar(rng.range(0.30, 0.44))
        uMoon.value?.dispose()
        uMoon.value = moonTexture(next)
      }
      if (next !== seed || stars_ !== count) { stars.geometry.dispose(); stars.geometry = starGeometry(next, stars_) }
      seed = next; count = stars_
    },
    update(time: number, seasonPhase: number, renderer: THREE.WebGLRenderer): void {
      const s = uniforms.uSun.value, noon = Math.atan2(s.z, s.x)
      sphere.rotation.y = -noon + (seasonPhase * Math.PI) / 2
      // One lunar orbit takes about an hour of watching. The same face stays turned to the planet.
      const a = noon + phase + time * 0.0018
      moon.position.set(Math.cos(a) * Math.cos(tilt), Math.sin(tilt) * Math.sin(a - noon), Math.sin(a) * Math.cos(tilt)).normalize().multiplyScalar(reach)
      moon.rotation.y = -a
      uPixel.value = renderer.getDrawingBufferSize(size).y / 1080
    },
    dispose(): void {
      stars.geometry.dispose(); band.geometry.dispose(); sun.geometry.dispose(); moon.geometry.dispose()
      starMaterial.dispose(); bandMaterial.dispose(); sunMaterial.dispose(); moonMaterial.dispose(); uMoon.value?.dispose()
    },
  }
}
