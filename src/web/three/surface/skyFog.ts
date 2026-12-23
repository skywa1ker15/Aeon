import * as THREE from 'three'

/**
 * Air between the eye and the ground. The stock fog of three.js knows one colour and one density; a landscape
 * needs haze that thins with height, mist that lies in the low ground and a glow toward the sun. This module
 * extends the shared fog shader chunks, so every built-in material with `fog: true` gets that air from one block
 * of numbers that surfaceSky writes each frame. It is active only while AIR[3] is 1; scenes without surfaceSky
 * and custom shaders that lack the uniform keep the stock behaviour.
 *
 *  0  xyz toward the sun or moon, w on/off
 *  1  rgb air colour away from the light, w haze per metre at the base height
 *  2  rgb air colour toward the light, w ground mist per metre at the base height
 *  3  x base height, y 1/haze scale height, z 1/mist scale height, w patchiness of the mist
 *  4  xy cloud drift in metres, z cloud threshold, w strength of cloud shadows on the ground
 */
export const AIR = new Float32Array(20)

const COMMON = /* glsl */ `
uniform vec4 aeonAir[5];
float airHash(vec2 p) { vec3 q = fract(p.xyx * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float airNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(airHash(i), airHash(i + vec2(1., 0.)), f.x), mix(airHash(i + vec2(0., 1.)), airHash(i + vec2(1., 1.)), f.x), f.y);
}
float airPath(float k, float y0, float y1, float len) {
  float d = k * (y1 - y0);
  return len * (abs(d) < 1e-3 ? exp(-k * y0) : (exp(-k * y0) - exp(-k * y1)) / d);
}
/* Light left after crossing the air along ray (metres, from the eye) and the light the air adds. */
void airAlong(vec3 ray, out vec3 left, out vec3 added) {
  float len = max(length(ray), 1e-3), y0 = max(cameraPosition.y - aeonAir[3].x, -20.), y1 = max(y0 + ray.y, -20.);
  vec3 dir = ray / len;
  float haze = aeonAir[1].w * airPath(aeonAir[3].y, y0, y1, len), mist = 0.;
  if (aeonAir[2].w > 1e-6) {
    vec2 q = cameraPosition.xz + aeonAir[4].xy, s = dir.xz * min(len, 260.);
    float n = airNoise((q + s * .3) / 23.) * .5 + airNoise((q + s) / 71.) * .5;
    mist = aeonAir[2].w * airPath(aeonAir[3].z, y0, y1, len) * (1. + aeonAir[3].w * (n * 2.4 - 1.2));
  }
  float g = .5 + .5 * dot(dir, aeonAir[0].xyz), g2 = g * g;
  left = exp(-(haze * vec3(.74, .98, 1.28) + max(mist, 0.)));
  added = mix(aeonAir[1].rgb, aeonAir[2].rgb, g2 * (.25 + .75 * g2 * g2)) * (1. - left);
}`

/** Declares the uniform `aeonAir` and `airAlong(ray, left, added)` for this module's own shaders. */
export const AIR_GLSL = COMMON

/** Sunlight left under drifting clouds at a point on the ground. */
const CLOUD_SHADOW = /* glsl */ `
float airCloud(vec3 at) {
  if (aeonAir[4].w <= 0.) return 1.;
  vec2 p = at.xz + aeonAir[4].xy + aeonAir[0].xz / max(aeonAir[0].y, .2) * max(1300. - at.y, 0.);
  float n = airNoise(p / 760.) * .6 + airNoise(p / 310. + 7.3) * .28 + airNoise(p / 120. + 3.1) * .12;
  return 1. - aeonAir[4].w * smoothstep(aeonAir[4].z, aeonAir[4].z + .16, n);
}`

let installed = false
/** Extends the fog chunks once per page. Must run before the first material compiles. */
export function installAir(): void {
  if (installed) return
  installed = true
  const c = THREE.ShaderChunk
  const inside = (chunk: string, code: string): string => chunk.replace(/#endif\s*$/, `${code}\n#endif\n`)
  c.fog_pars_vertex = inside(c.fog_pars_vertex, 'varying vec3 vAirRay;')
  c.fog_vertex = inside(c.fog_vertex, 'vAirRay = transpose(mat3(viewMatrix)) * mvPosition.xyz;')
  c.fog_pars_fragment = inside(c.fog_pars_fragment, `varying vec3 vAirRay;\n${COMMON}\n${CLOUD_SHADOW}`)
  // Air is mixed in before tone mapping, while colours are still light; the stock chunk runs after it.
  c.opaque_fragment += /* glsl */ `
#ifdef USE_FOG
  #define AEON_AIR_DONE
  if (aeonAir[0].w > .5) { vec3 airLeft, airAdded; airAlong(vAirRay, airLeft, airAdded); gl_FragColor.rgb = gl_FragColor.rgb * airLeft + airAdded; }
#endif
`
  // Custom shaders that only include the fog chunk get the same air there, encoded like the colour it joins.
  c.fog_fragment = c.fog_fragment.replace(/gl_FragColor\.rgb = mix\([^;]*;/, (mix) => /* glsl */ `if (aeonAir[0].w < .5) ${mix}
  #ifndef AEON_AIR_DONE
  else {
    vec3 airLeft, airAdded; airAlong(vAirRay, airLeft, airAdded);
    #ifdef TONE_MAPPING
      airAdded = toneMapping(airAdded);
    #endif
    gl_FragColor.rgb = gl_FragColor.rgb * airLeft + linearToOutputTexel(vec4(airAdded, 1.)).rgb;
  }
  #endif`)
  const shade = '\n#ifdef USE_FOG\n  directLight.color *= airCloud(cameraPosition + vAirRay);\n#endif'
  c.lights_fragment_begin = c.lights_fragment_begin.replace('getSunLightInfo( sunLight, directLight );', (line) => line + shade)
  // A typed array is shared by reference through every uniform clone, so one write reaches all materials.
  THREE.UniformsLib.fog = { ...THREE.UniformsLib.fog, aeonAir: { value: AIR } } as typeof THREE.UniformsLib.fog
  for (const lib of Object.values(THREE.ShaderLib)) if ('fogColor' in lib.uniforms) lib.uniforms['aeonAir'] = { value: AIR }
}
