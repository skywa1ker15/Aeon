/** The cloud deck: one shell that draws clouds, the shadows they throw on the ground, city haze and wildfire murk. */
import * as THREE from 'three'
import { CLOUD_RADIUS, GLSL_AIR, GLSL_OUT, PREMULTIPLIED, skyMesh, type SkyUniforms } from './skyScatter.ts'

const VERTEX = /* glsl */ `
varying vec3 vDir;
void main() { vDir = position; gl_Position = projectionMatrix * viewMatrix * vec4(position * ${CLOUD_RADIUS.toFixed(4)}, 1.0); }`

const FRAGMENT = /* glsl */ `
varying vec3 vDir;
uniform sampler3D uNoise; uniform samplerCube uWeather; uniform float uClouds;
${GLSL_AIR}
const float SHELL = ${CLOUD_RADIUS.toFixed(4)};
/** Turns the whole pattern slowly eastward. Shear bends large systems into the trade-wind and westerly belts. */
vec3 carried(vec3 p, float shear) {
  float a = shear * sin(p.y * 5.2) - uTime * 0.0032;
  float c = cos(a), s = sin(a);
  return vec3(p.x * c + p.z * s, p.y, p.z * c - p.x * s);
}
/** Displacement from the two smooth channels only: detail in a warp folds the pattern into oily streaks. */
vec3 bend(vec4 n) { return vec3(n.g - 0.5, n.b - 0.5, 0.7 - 0.7 * (n.g + n.b)); }
/** Turned between layers, so that no layer repeats the grain of the one above it. */
const mat3 TURN = mat3(0.00, 0.80, 0.60, -0.80, 0.36, -0.48, -0.60, -0.48, 0.64);
/** Weather systems swirl, cloud fields inside them less, single clouds hardly at all: a warp steeper than its layer combs round clouds into streaks. */
vec3 systems(vec3 q, vec3 warp) { return (q * vec3(1.0, 1.35, 1.0) + warp * 0.46) * 0.60; }
vec3 fields(vec3 q, vec3 warp) { return TURN * (q * 2.9) + warp * 0.42; }
/** Standard deviations above the level at which cloud begins here. The third part sums the centred finer octaves. */
float excess(float large, float mid, float detail, float level) { return ((large - 0.5) * 0.40 + (mid - 0.5) * 0.32 + detail) / 0.114 - level + 0.22; }
float opacityOf(float z) { float t = clamp(z / 2.5, 0.0, 1.0); return 1.0 - exp(-5.5 * t * sqrt(t)); }
void main() {
  vec3 p = normalize(vDir), toEye = normalize(cameraPosition - p * SHELL);
  float facing = dot(p, toEye), high = dot(p, uSun);
  vec3 q = carried(p, 0.0);
  vec4 w = texture(uNoise, q * vec3(0.55, 0.75, 0.55) + vec3(0.0, uTime * 0.0006, 0.31));
  vec3 warp = bend(w);
  vec4 weather = texture(uWeather, p + warp * 0.11);
  float level = (weather.r - 0.5) * 6.0, tall = weather.g, puffy = 0.10 + 0.42 * tall;

  float large = texture(uNoise, systems(carried(p, 0.2), warp)).r;
  vec3 mp = fields(q, warp), fp = TURN * TURN * (q * 9.6) + warp * 0.3;
  vec4 m = texture(uNoise, mp);
  fp += bend(m) * 0.09;
  vec4 f = texture(uNoise, fp);
  float fine = mix(f.r, f.a, puffy) - 0.5, detail = fine * 0.24;
  #ifdef RICH
  // Each finer layer is laid out afresh instead of inheriting the bends above it, which would comb it in one direction.
  vec3 ep = TURN * (q * 31.0) + bend(m) * 0.2;
  vec4 e = texture(uNoise, ep), t = texture(uNoise, q * 121.0);
  detail += (mix(e.r, e.a, puffy) - 0.5) * 0.15 + (t.a - 0.5) * 0.075;
  #endif
  float z = excess(large, m.r, detail, level);
  float cloud = opacityOf(z);

  // Tops lean on a second sample a little toward the sun: thicker cloud there means this point is in its shade.
  vec3 side = (uSun - p * high) * (0.010 + 0.014 * (1.0 - clamp(high, 0.0, 1.0)));
  float rise = (texture(uNoise, mp + side * 2.6).r - m.r) * 2.6;
  #ifdef RICH
  vec4 fs = texture(uNoise, fp + side * 5.0), es = texture(uNoise, ep + side * 9.0);
  rise += (mix(fs.r, fs.a, puffy) - 0.5 - fine) * 1.5 + (mix(es.r, es.a, puffy) - mix(e.r, e.a, puffy)) * 0.8;
  #endif
  // Thin edges let the darker ground light them; deep cloud returns nearly everything.
  float relief = (0.40 + 0.70 / (1.0 + exp(rise * (4.6 + 2.0 * tall) - 0.35))) * mix(0.72, 1.16, smoothstep(0.1, 3.6, z));

  vec3 sun = sunAt(p * SHELL);
  float day = smoothstep(-0.10, 0.25, high);
  float lit = pow(clamp((high + 0.12) / 1.12, 0.0, 1.0), 0.62) * smoothstep(-0.12, 0.10, high);
  vec3 sky = uSunLight * vec3(0.030, 0.043, 0.066) * day;
  vec3 colour = sun * vec3(0.300, 0.298, 0.292) * lit * relief + sky;
  // Starlight keeps the night deck just above black.
  colour += vec3(0.0016, 0.0021, 0.0030);

  #ifdef RICH
  // High ice cloud: long pale streaks along the wind, only where there is some moisture at all.
  float ice = texture(uNoise, q * vec3(1.6, 5.5, 1.6) + warp * 1.3).r * 0.6 + large * 0.4;
  float veil = 0.12 * smoothstep(0.58, 0.88, ice - 0.035 * level);
  cloud = cloud + (1.0 - cloud) * veil;
  #endif
  float slant = 1.0 - exp(-3.2 * max(facing, 0.0) / 0.35);
  float cover = cloud * uClouds * slant * mix(0.62, 0.97, day);

  // Low haze: soot and dust over industry, smoke over burning country.
  float path = min(2.2, 1.0 / max(facing, 0.3));
  float murk = 1.0 - exp(-path * (weather.b * 0.75 + weather.a * (0.45 + 1.2 * m.r)));
  murk *= slant * mix(0.45, 1.0, uClouds);
  vec3 murky = mix(vec3(0.150, 0.128, 0.104), vec3(0.176, 0.160, 0.142), weather.a / max(weather.a + weather.b, 0.004)) * (sun * lit + sky * 1.4);

  // Shadow on the ground seen through this point: the same deck, looked up along the way to the sun.
  float gb = dot(cameraPosition, toEye), gd = gb * gb - dot(cameraPosition, cameraPosition) + 1.0;
  vec3 g = cameraPosition - toEye * (gb - sqrt(max(gd, 0.0)));
  vec3 k = normalize(g + uSun * (SHELL - 1.0) * 1.5 / max(dot(g, uSun), 0.22));
  float sz = excess(texture(uNoise, systems(carried(k, 0.2), warp)).r, texture(uNoise, fields(carried(k, 0.0), warp)).r, 0.0, level);
  float shade = step(0.0, gd) * 0.62 * opacityOf(sz) * uClouds * smoothstep(0.0, 0.18, high) * slant;
  vec3 light = colour * cover + murky * murk * (1.0 - cover);
  gl_FragColor = vec4(light, 1.0 - (1.0 - cover) * (1.0 - murk) * (1.0 - shade));
  ${GLSL_OUT}
}`

export function createClouds(uniforms: SkyUniforms) {
  const material = new THREE.ShaderMaterial({ ...PREMULTIPLIED, uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT, defines: { RICH: 1 } })
  const mesh = skyMesh(new THREE.Mesh(new THREE.SphereGeometry(1, 128, 64), material), 3, 'sky:clouds')
  return {
    mesh,
    setRich(rich: boolean): void {
      if (rich === 'RICH' in material.defines) return
      if (rich) material.defines['RICH'] = 1
      else delete material.defines['RICH']
      material.needsUpdate = true
    },
    dispose(): void { mesh.geometry.dispose(); material.dispose() },
  }
}
