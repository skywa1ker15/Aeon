import * as THREE from 'three'
import type { Quality } from '../types.ts'
import { AIR, AIR_GLSL } from './skyFog.ts'
import { SKY_TABLE_GLSL, skyTextures } from './skyTable.ts'

const VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.);
  // Pinned to the far plane: hills and houses hide the sky before its shader runs.
  #ifdef USE_REVERSED_DEPTH_BUFFER
    gl_Position.z = 0.;
  #else
    gl_Position.z = gl_Position.w;
  #endif
}`

const FRAGMENT = /* glsl */ `
varying vec3 vDir;
uniform highp sampler3D uNoise;
uniform vec3 uSun, uMoon, uSunLight, uMoonLight, uSunDisc, uMoonDisc, uNightGlow;
uniform vec4 uCloud;      // threshold, storm darkness, base km, thickness km
uniform vec3 uCloudDir, uCloudSun, uCloudTop, uCloudBase;
uniform vec4 uCirrus;     // rgb light, amount
uniform vec4 uDrift;      // xy wind offset km, z time, w pixel size in radians
uniform mat3 uStarTurn;
uniform float uStars, uRainbow;
uniform vec4 uFlash;      // xyz direction, w light
uniform vec2 uBolt;       // seed, brightness
uniform vec4 uVeil;       // smoke, ash or dust: rgb, amount
${SKY_TABLE_GLSL}
${AIR_GLSL}
const float R = 6371.;
/* Distance in km to the shell h above the eye, with s = sine of the elevation. */
float shell(float s, float h) { float b = R * s; return sqrt(b * b + 2. * R * h + h * h) - b; }
vec3 hash3(vec3 p) { p = fract(p * vec3(.1031, .1030, .0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }

vec3 starField(vec3 d) {
  vec3 a = abs(d), sum = vec3(0.);
  vec2 uv; float face;
  if (a.z >= a.x && a.z >= a.y) { uv = d.xy / a.z; face = d.z > 0. ? 1. : 2.; }
  else if (a.x >= a.y) { uv = d.zy / a.x; face = d.x > 0. ? 3. : 4.; }
  else { uv = d.xz / a.y; face = d.y > 0. ? 5. : 6.; }
  float n = 26.;
  for (int i = 0; i < 3; i++) {
    vec2 g = (uv * .5 + .5) * n, id = floor(g);
    vec3 h = hash3(vec3(id, face + n)), k = hash3(vec3(id.yx, face * 7. + n));
    vec2 q = (fract(g) - .15 - .7 * h.xy) * 2. / n;
    float r2 = dot(q, q) / (uDrift.w * uDrift.w), mag = pow(k.x, i == 0 ? 5. : 3.) * (i == 0 ? 1.5 : i == 1 ? .42 : .16);
    float twinkle = 1. + .3 * sin(uDrift.z * (2. + 5. * k.z) + k.y * 40.) * smoothstep(.7, .1, d.y);
    sum += mag * exp(-r2 * 1.5) * twinkle * mix(vec3(1., .82, .64), vec3(.7, .82, 1.), k.y);
    n *= 2.3;
  }
  // The home galaxy seen edge-on: a faint band broken by dust.
  float x = dot(d, vec3(.45, .32, .834)), band = exp(-x * x * 34.);
  vec4 m = textureLod(uNoise, d * 1.7, 0.), k = textureLod(uNoise, d.zxy * 5.3, 0.);
  sum += band * vec3(.027, .029, .037) * (.25 + smoothstep(.34, .72, m.r * .5 + k.r * .5)) * (1. - .8 * smoothstep(.44, .62, m.b * .5 + k.b * .5) * exp(-x * x * 260.));
  return sum;
}

vec3 moonDisc(vec3 d, vec3 behind) {
  const float SIZE = .0125;
  vec3 e = normalize(cross(vec3(0., 1., 0.), uMoon)), u = cross(uMoon, e);
  vec2 q = vec2(dot(d, e), dot(d, u)) / SIZE;
  float r2 = dot(q, q);
  if (dot(d, uMoon) < 0. || r2 > 1.3) return behind;
  vec3 n = normalize(e * q.x + u * q.y - uMoon * sqrt(max(0., 1. - r2)));
  float lit = smoothstep(-.04, .35, dot(n, uSun));
  float sea = smoothstep(.42, .66, textureLod(uNoise, vec3(q * .16, .4), 0.).g), crater = textureLod(uNoise, vec3(q * .6, .8), 0.).a;
  vec3 c = uMoonDisc * (lit * mix(1., .5, sea) * (.8 + .4 * crater) + .012);
  return mix(behind, c, smoothstep(1., 1. - 3. * uDrift.w / SIZE, sqrt(r2)));
}

/* Cloud density at p (km, h = height share of the deck). blur is the sampling distance in km: detail finer than that is averaged out. */
float cloudAt(vec3 p, float h, bool fine, float blur) {
  float big = textureLod(uNoise, vec3(p.xz * .017, .31), 0.).g, lod = log2(max(blur, .02) * 5.3);
  vec4 n = textureLod(uNoise, vec3(p.x, p.y * 1.5, p.z) * .083, max(lod, 0.));
  float body = smoothstep(0., .2, h) * smoothstep(1., .42, h);
  float d = n.r * .55 + n.a * .45 + (big - .5) * .55 - uCloud.x - (1. - body) * .32;
#ifndef DECK_STEPS
  d += .07; // one sample stands for the whole depth of the deck
#endif
  if (d <= 0.) return 0.;
  if (fine) d -= (textureLod(uNoise, p * vec3(.41, .55, .41), max(lod + 2.8, 0.)).a - .3) * .22 * (1. - smoothstep(.0, .35, d));
  return clamp(d * 3.4, 0., 1.);
}
float lobe(float mu, float g) { return (1. - g * g) / pow(1. + g * g - 2. * g * mu, 1.5); }

/* Colour and remaining light of the cloud deck along d. */
vec4 cloudDeck(vec3 d, float jitter) {
  float s = d.y, t0 = shell(s, uCloud.z);
  if (s < .003 || uCloud.x > .97) return vec4(0., 0., 0., 1.);
  float mu = dot(d, uCloudDir), phase = min(mix(lobe(mu, .66), lobe(mu, -.2), .5), 2.4);
  float glow = uFlash.w * pow(max(dot(d, uFlash.xyz), 0.), 7.);
  vec3 drift = vec3(uDrift.x, 0., uDrift.y), sum = vec3(0.);
  float through = 1., reach = t0;
#ifdef DECK_STEPS
  float t1 = min(shell(s, uCloud.z + uCloud.w), t0 + 6.5), dt = (t1 - t0) / float(DECK_STEPS), t = t0 + dt * (.25 + .5 * jitter);
  for (int i = 0; i < DECK_STEPS; i++) {
    float h = (t * s + t * t / (2. * R) - uCloud.z) / uCloud.w;
    vec3 p = d * t + drift;
    p.y = h * uCloud.w;
    float a = cloudAt(p, h, true, dt);
    if (a > .004) {
      float od = 0., stride = .1;
      for (int j = 0; j < DECK_TAPS; j++) {
        vec3 q = p + uCloudDir * stride * 1.4;
        od += cloudAt(q, q.y / uCloud.w, false, stride) * stride; stride *= 2.4;
      }
      od *= 15.;
      vec3 lit = uCloudSun * (phase * exp(-od) + .55 * exp(-od * .22)) + mix(uCloudBase, uCloudTop, smoothstep(0., .9, h)) * (1. - .35 * a) + glow * (.4 + a);
      float cut = exp(-a * dt * 13.);
      sum += through * (1. - cut) * lit;
      through *= cut;
      if (through < .02) { through = 0.; break; }
    }
    t += dt;
  }
  reach = (t0 + t1) * .5;
#else
  vec3 p = d * t0 + drift;
  p.y = .5 * uCloud.w;
  float blur = t0 * .012, a = cloudAt(p, .5, true, blur), toward = cloudAt(p + vec3(uCloudDir.x, 0., uCloudDir.z) * .55, .5, false, blur);
  through = 1. - smoothstep(0., .55, a) * .96;
  vec3 lit = uCloudSun * (phase * exp(-toward * 3.) + .3) * (1. - .55 * a) + mix(uCloudTop, uCloudBase, a) + glow * (.4 + a);
  sum = lit * (1. - through);
#endif
  // A closed deck is never even: broad darker and lighter bellies.
  vec2 belly = (d.xz * t0 + drift.xz) * .055;
  float shade = textureLod(uNoise, vec3(belly, .7), 0.).r * .6 + textureLod(uNoise, vec3(belly * 3.1, .2), 1.).b * .4;
  sum *= mix(1., clamp(.1 + 1.8 * shade, .35, 1.7), smoothstep(.45, .1, uCloud.x) * (.45 + .4 * uCloud.y));
  float near = exp(-reach / 42.);
  return vec4(sum * near, mix(1., through, near));
}

/* A forked discharge at the horizon under the flash. */
float bolt(vec3 d) {
  vec2 b = normalize(uFlash.xz), dh = normalize(d.xz);
  float x = dh.x * b.y - dh.y * b.x, y = d.y / .3;
  if (dot(dh, b) < .9 || y < 0. || y > 1.) return 0.;
  float path = 0., amp = .034, f = 5.;
  for (int i = 0; i < 4; i++) {
    float k = y * f, c = floor(k);
    path += (mix(airHash(vec2(c, uBolt.x + float(i))), airHash(vec2(c + 1., uBolt.x + float(i))), k - c) - .5) * amp;
    amp *= .5; f *= 2.3;
  }
  float w = 1.3 * uDrift.w, main = abs(x - path), fork = abs(x - path * .4 - (y - .62) * .11 - .01);
  float v = w * w / (main * main + w * w) + .00035 / (main + .002);
  return (v + (y < .62 && y > .2 ? .4 * w * w / (fork * fork + w * w) : 0.)) * smoothstep(1., .85, y);
}

void main() {
  vec3 d = normalize(vDir), up = vec3(d.x, max(d.y, 0.), d.z);
  float jitter = airHash(gl_FragCoord.xy);
  vec3 c = uSunLight * skyRadiance(up, uSun) + uNightGlow * (1. + 1.3 * exp(-up.y * 6.));
  if (uMoonLight.b > 1e-4) c += uMoonLight * skyRadiance(up, uMoon);
  if (uStars > .001 && d.y > 0.) c += starField(uStarTurn * d) * uStars * smoothstep(0., .22, d.y);
  if (uMoonDisc.g > 1e-4) {
    c = moonDisc(d, c);
    float m = max(dot(d, uMoon), 0.);
    c += uMoonDisc * (.012 * pow(m, 900.) + .0035 * pow(m, 60.));
  }
  float mu = dot(d, uSun);
  float disc = smoothstep(.99996, .999978, mu);
  c += uSunDisc * (disc * (.55 + .45 * smoothstep(.99996, 1., mu)) + .02 * pow(max(mu, 0.), 3000.) + .004 * pow(max(mu, 0.), 160.));
  if (uCirrus.a > .003 && d.y > .01) {
    vec3 p = d * shell(d.y, 8.) + vec3(uDrift.x, 0., uDrift.y) * 1.6;
    vec2 q = mat2(.8, .6, -.6, .8) * p.xz;
    float wisp = textureLod(uNoise, vec3(q.x * .012, q.y * .05, .62), 0.).r * .6 + textureLod(uNoise, vec3(q.x * .05, q.y * .15, .17), 0.).b * .4;
    c = mix(c, uCirrus.rgb * (.55 + .5 * min(lobe(mu, .6), 1.7)), uCirrus.a * smoothstep(.42, .85, wisp) * smoothstep(.01, .16, d.y));
  }
  vec4 deck = cloudDeck(d, jitter);
  c = c * deck.a + deck.rgb;
  if (uRainbow > .003) {
    float r = (degrees(acos(clamp(-mu, -1., 1.))) - 40.4) / 2.1;
    vec3 bow = clamp(1. - abs(vec3(r - .86, r - .55, r - .24)) * vec3(3.4, 3.2, 3.4), 0., 1.);
    c += (bow + .06 * step(r, 0.)) * uRainbow * smoothstep(-.02, .06, d.y);
  }
  if (uFlash.w > .001) c += uFlash.w * (.05 * pow(max(dot(d, uFlash.xyz), 0.), 3.) + uBolt.y * bolt(d) * vec3(.82, .88, 1.));
  if (uVeil.a > .001) {
    vec2 q = d.xz / (max(d.y, 0.) + .22) + uDrift.xy * .5;
    float n = textureLod(uNoise, vec3(q * .16, .55), 0.).r * .6 + textureLod(uNoise, vec3(q * .5, .2), 0.).a * .4;
    c = mix(c, uVeil.rgb * (.55 + .9 * n), clamp(uVeil.a * (.55 + .9 * n) * mix(1.25, .8, up.y), 0., .985));
  }
  float reach = d.y < 0. ? min(6e4, max(cameraPosition.y - aeonAir[3].x, 1.) / -d.y) : 6e4;
  vec3 left, added;
  airAlong(d * reach, left, added);
  c = c * left + added;
  // Half a display step of noise keeps dusk and night gradients free of bands.
  gl_FragColor = vec4(max(c * (1. + (jitter - .5) * .018), 0.), 1.);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`

const color = (): { value: THREE.Color } => ({ value: new THREE.Color(0, 0, 0) })
const vec3 = (y = 0): { value: THREE.Vector3 } => ({ value: new THREE.Vector3(0, y, 0) })
const vec4 = (): { value: THREE.Vector4 } => ({ value: new THREE.Vector4() })

export function createDomeUniforms(noise: THREE.Data3DTexture) {
  const { air, haze } = skyTextures()
  return {
    aeonAir: { value: AIR }, uAir: { value: air }, uHaze: { value: haze }, uNoise: { value: noise },
    uSun: vec3(1), uMoon: vec3(1), uHazeTint: { value: new THREE.Color(1, 1, 1) }, uSunLight: color(), uMoonLight: color(), uSunDisc: color(), uMoonDisc: color(), uNightGlow: color(),
    uCloud: vec4(), uCloudDir: vec3(1), uCloudSun: color(), uCloudTop: color(), uCloudBase: color(), uCirrus: vec4(), uDrift: vec4(),
    uStarTurn: { value: new THREE.Matrix3() }, uStars: { value: 0 }, uRainbow: { value: 0 }, uFlash: vec4(), uBolt: { value: new THREE.Vector2() }, uVeil: vec4(),
  }
}
export type DomeUniforms = ReturnType<typeof createDomeUniforms>

const DEFINES: Record<Quality, Record<string, number>> = { low: {}, medium: { DECK_STEPS: 16, DECK_TAPS: 2 }, high: { DECK_STEPS: 26, DECK_TAPS: 3 } }

/** The whole sky in one draw call: air, sun, moon, stars, clouds, lightning, smoke. Drawn last among opaque things. */
export class SkyDome {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
  readonly uniforms: DomeUniforms
  constructor(noise: THREE.Data3DTexture, quality: Quality) {
    this.uniforms = createDomeUniforms(noise)
    const material = new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT, side: THREE.BackSide, depthWrite: false, defines: { ...DEFINES[quality] } })
    this.mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 2), material)
    this.mesh.name = 'sky dome'
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 1000
  }
  setQuality(quality: Quality): void {
    this.mesh.material.defines = { ...DEFINES[quality] }
    this.mesh.material.needsUpdate = true
  }
  dispose(): void {
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
    this.uniforms.uAir.value.dispose()
    this.uniforms.uHaze.value.dispose()
  }
}
