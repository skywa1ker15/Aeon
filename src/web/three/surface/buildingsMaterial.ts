import * as THREE from 'three'
import { SAIL_HUB, WHEEL_HUB } from './buildingsKit.ts'
import { LAYER, TILE } from './buildingsTextures.ts'

/**
 * One material for every building and prop in a BatchedMesh. The vertex shader reads the instance's 4 texels
 *   0 wall rgb, wall layer   1 roof rgb, roof layer   2 trim rgb, wear   3 seed, inhabited, fire, bob
 * and turns part id + instance into flat material values, so the fragment shader is one path with one main texture.
 */
export interface SharedUniforms {
  uKit: { value: THREE.DataArrayTexture }
  uTime: { value: number }
  /** 0 day .. 1 night. */
  uNight: { value: number }
  /** Share of windows lit now. */
  uAwake: { value: number }
  uSnow: { value: number }
  uWet: { value: number }
  uWind: { value: number }
  uSky: { value: THREE.Color }
  uSoil: { value: THREE.Color }
  uSunDir: { value: THREE.Vector3 }
  uSunCol: { value: THREE.Color }
}
export interface BuildingUniforms {
  uInst: { value: THREE.DataTexture }
  uGlazed: { value: number }
  uElectric: { value: number }
  uCloth: { value: THREE.Color }
  uAccent: { value: THREE.Color }
}

const f = (x: number): string => (Number.isInteger(x) ? `${x}.` : String(x))
const TILES = `const float TILE[${TILE.length}] = float[${TILE.length}](${TILE.map(f).join(',')});`
/** Per layer: colour of the second tone and how strongly it shows; then darkening by it, roughness. */
const SECOND = [
  '.1,.08,.06,.12', '.2,.14,.09,.35', '.3,.28,.26,.35', '.2,.15,.1,.7', '.34,.3,.25,.6', '.2,.17,.14,.6', '.36,.33,.29,.75', '.1,.1,.09,.25', '.05,.06,.025,-.7', '.08,.085,.035,-.7',
  '.07,.08,.04,-.6', '.12,.08,.05,.5', '.2,.075,.03,-.8', '.62,.55,.42,.75', '.4,.36,.3,.4', '.05,.045,.035,.6', '.04,.04,.04,.5', '0.,0.,0.,0.',
]
const ROUGH = [0.95, 0.97, 0.88, 0.9, 0.92, 0.85, 0.9, 0.82, 1, 0.8, 0.82, 0.85, 0.42, 0.95, 1, 0.85, 0.9, 1]
const TABLES = `${TILES}
const vec4 SECOND[${SECOND.length}] = vec4[${SECOND.length}](${SECOND.map((s) => `vec4(${s})`).join(',')});
const float ROUGH[${ROUGH.length}] = float[${ROUGH.length}](${ROUGH.map(f).join(',')});`

/** Shared by buildings and ground: normal from the array texture, without tangents. */
export const BUMP = `
vec3 kitBump(vec3 n, vec3 viewPos, vec2 uv, vec2 slope, float amount) {
  vec3 q0 = dFdx(viewPos), q1 = dFdy(viewPos); vec2 t0 = dFdx(uv), t1 = dFdy(uv);
  vec3 a = cross(q1, n), b = cross(n, q0);
  vec3 T = a * t0.x + b * t1.x, B = a * t0.y + b * t1.y;
  float m = max(dot(T, T), dot(B, B));
  float s = m > 0. ? inversesqrt(m) : 0.;
  return normalize(n + (T * s * slope.x + B * s * slope.y) * amount);
}`

export function buildingMaterial(shared: SharedUniforms, own: BuildingUniforms): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 })
  m.customProgramCacheKey = () => 'aeon-buildings'
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, shared, own)
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec4 aKit;
uniform highp sampler2D uInst;
uniform float uTime, uWind, uElectric;
uniform vec3 uCloth, uAccent, uSoil;
varying vec4 vMap;
flat varying vec4 vTint, vSecond, vProp, vId, vMore;
${TABLES}
vec4 kitTexel(int i, int k) { int w = textureSize(uInst, 0).x, j = i * 4 + k; return texelFetch(uInst, ivec2(j % w, j / w), 0); }
mat2 kitTurn = mat2(1.); float kitSpin = 0.;`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
int kitId = int(getIndirectIndex(gl_DrawID));
vec4 k0 = kitTexel(kitId, 0), k1 = kitTexel(kitId, 1), k2 = kitTexel(kitId, 2), k3 = kitTexel(kitId, 3);
int part = int(aKit.x + .5);
kitSpin = aKit.z;
if (kitSpin > .5 && kitSpin < 2.5) {
  float a = kitSpin < 1.5 ? uTime * (.25 + uWind * 1.1) + k3.x * 6. : -uTime * .55 + k3.x * 6.;
  kitTurn = mat2(cos(a), sin(a), -sin(a), cos(a));
  if (kitSpin < 1.5) objectNormal.xy = kitTurn * objectNormal.xy; else objectNormal.yz = kitTurn * objectNormal.yz;
}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
if (kitSpin > .5 && kitSpin < 1.5) transformed.xy = kitTurn * (transformed.xy - vec2(${f(SAIL_HUB[0])}, ${f(SAIL_HUB[1])})) + vec2(${f(SAIL_HUB[0])}, ${f(SAIL_HUB[1])});
else if (kitSpin > 1.5 && kitSpin < 2.5) transformed.yz = kitTurn * (transformed.yz - vec2(${f(WHEEL_HUB[1])}, ${f(WHEEL_HUB[2])})) + vec2(${f(WHEEL_HUB[1])}, ${f(WHEEL_HUB[2])});
else if (kitSpin > 2.5) transformed += vec3(0., .4, 1.) * sin(uTime * 2.3 + position.x * 1.7 + position.y * 2.1 + k3.x * 40.) * (.02 + uWind * .07);
if (k3.w > 0.) { float r = sin(uTime * .8 + k3.x * 30.) * .035 * k3.w; transformed.xy += vec2(-transformed.y, transformed.x) * r; transformed.y += sin(uTime * .63 + k3.x * 17.) * .07 * k3.w; }
vec4 tint = vec4(1.); float metal = 0., wear = k2.w;
if (part == 0) tint = k0;
else if (part == 1) tint = k1;
else if (part == 2) tint = vec4(mix(vec3(.185, .11, .06), vec3(.27, .225, .175), wear) * (.75 + k3.x * .5), ${LAYER.planks}.);
else if (part == 4) tint = vec4(vec3(.29, .262, .215) * (.85 + k3.x * .25), ${LAYER.rubble}.);
else if (part == 5) tint = vec4(k2.rgb, uElectric > .5 ? ${LAYER.concrete}. : ${LAYER.daub}.);
else if (part == 6) tint = vec4(uCloth, ${LAYER.cloth}.);
else if (part == 7) { tint = vec4(.3, .31, .32, ${LAYER.metal}.); metal = .55; }
else if (part == 8) tint = vec4(uSoil * .9, ${LAYER.earth}.);
else if (part == 9) tint = vec4(.014, .012, .01, ${LAYER.daub}.);
else if (part == 10) tint = vec4(.5, .36, .13, ${LAYER.thatch}.);
else if (part == 11) tint = vec4(uAccent, ${LAYER.cloth}.);
else if (part == 12) tint = vec4(.36, .35, .33, ${LAYER.concrete}.);
else if (part == 14) tint = vec4(.05, .04, .035, ${LAYER.earth}.);
else if (part == 16) tint = vec4(.62, .56, .46, ${LAYER.daub}.);
else if (part == 17) tint = vec4(.27, .085, .045, ${LAYER.brick}.);
else if (part == 18) tint = vec4(vec3(.16, .085, .04) * (.7 + k3.x * .7), ${LAYER.planks}.);
else if (part == 19) { tint = vec4(.012, .02, .05, ${LAYER.concrete}.); metal = .2; }
if (part == 3 || part == 13 || part == 15) tint = vec4(k2.rgb, ${LAYER.concrete}.);
int layer = int(tint.w + .5);
vec4 second = SECOND[layer];
if (part == 11) second.rgb = mix(uAccent, vec3(.75), .35);
vTint = tint;
vSecond = vec4(second.rgb, second.a < 0. ? min(second.a * wear, -.001) : second.a);
vProp = vec4(part == 19 ? .15 : ROUGH[layer], metal, TILE[layer], wear);
vId = vec4(aKit.x, aKit.y / 255., k3.x, k3.z);
vMore = vec4(k3.y, k2.rgb);
vMap = vec4(uv, position.y, aKit.w / 255.);`)
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform highp sampler2DArray uKit;
uniform float uTime, uNight, uAwake, uSnow, uWet, uGlazed, uElectric;
uniform vec3 uSky, uSoil;
varying vec4 vMap;
flat varying vec4 vTint, vSecond, vProp, vId, vMore;
float kitHash(vec2 p) { p = fract(p * vec2(.1031, .1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x * 57.); }
${BUMP}`)
      .replace('#include <normal_fragment_maps>', `
int part = int(vId.x + .5);
vec2 kuv = vMap.xy;
vec3 kitGlow = vec3(0.);
vec3 flatN = normal;
float up = (vec4(normal, 0.) * viewMatrix).y;
float blotch = (texture(uKit, vec3(kuv * .09 + vId.z * 7.3, 0.), 3.).b * 2. - 1.) * 1.3;
float hearthLight = .82 + .18 * sin(uTime * 7. + vId.z * 60.) * sin(uTime * 3.1 + vId.z * 21.);
if (part == 3) {
  // Window: glazing bars and sky reflection where people make glass, a dark opening where they do not.
  vec2 w = kuv, aa = fwidth(w) + 1e-4;
  vec2 bar = abs(w - vec2(.5, .62));
  float bars = 1. - min(smoothstep(.028, .028 + aa.x, bar.x), smoothstep(.024, .024 + aa.y, bar.y));
  float rim = 1. - smoothstep(0., .1, min(min(w.x, 1. - w.x), min(w.y, 1. - w.y)));
  float lit = step(kitHash(vec2(vId.y * 251., vId.z * 977.)), uAwake) * vMore.x * uNight;
  vec3 view = normalize(vViewPosition);
  float fres = pow(1. - abs(dot(view, normal)), 3.);
  diffuseColor.rgb = mix(vec3(.016, .015, .014), vMore.yzw * .7, bars * uGlazed) * (1. - rim * .5);
  roughnessFactor = mix(.95, .16, uGlazed * (1. - bars));
  kitGlow = uSky * uGlazed * (1. - bars) * (.1 + .7 * fres);
  float room = mix(.35, 1., smoothstep(.0, .9, w.y)) * (.7 + .6 * kitHash(vec2(vId.y * 13., 3.)));
  vec3 lamp = mix(vec3(1., .36, .09) * hearthLight * .8, vec3(1., .7, .4) * 1.1, uElectric);
  kitGlow = mix(kitGlow, lamp * room * (1. - bars * uGlazed) * (1. - rim * .6), lit);
} else if (part == 13) {
  // Curtain wall, one storey per 3 m. The building's seed picks bay width, how solid the bands are, and the finish.
  float make = fract(vId.z * 7.7), pick = fract(vId.z * 23.1);
  vec2 g = kuv / vec2(mix(1.3, 3.1, step(.6, make)), 3.), id = floor(g), w = fract(g), aa = fwidth(g) + 1e-4;
  float frame = 1. - smoothstep(.025, .025 + aa.x, min(w.x, 1. - w.x)) * smoothstep(.015, .015 + aa.y, min(w.y, 1. - w.y));
  float sill = mix(.12, .42, fract(vId.z * 51.3)), span = 1. - smoothstep(sill, sill + aa.y, w.y);
  float solid = max(frame * .85, span);
  vec3 finish = mix(vec3(.31, .29, .26), mix(vec3(.075, .08, .085), vec3(.17, .12, .085), step(.75, pick)), step(.45, pick)) * (.85 + blotch);
  vec3 pane = mix(vec3(.018, .026, .03), mix(vec3(.02, .034, .03), vec3(.04, .03, .02), step(.7, make)), step(.4, make));
  float h = kitHash(id + vId.z * 91.);
  vec3 view = normalize(vViewPosition);
  float fres = pow(1. - abs(dot(view, normal)), 3.);
  diffuseColor.rgb = mix(pane * (.7 + h * .6), finish, solid);
  roughnessFactor = mix(.12, .7, solid); metalnessFactor = .1;
  kitGlow = uSky * (1. - solid) * (.17 + .7 * fres) * (.75 + .5 * h) * (pane * 14. + .55);
  kitGlow = mix(kitGlow, mix(vec3(1., .74, .46), vec3(.85, .92, 1.), step(.75, kitHash(id * 1.7 + 5.))) * (.45 + h * .5) * (1. - solid), step(h, uAwake * .8) * vMore.x * uNight);
} else {
  vec4 kx = texture(uKit, vec3(kuv / vProp.z, vTint.w));
  vec3 col = vTint.rgb * kx.b * 2.;
  // On roofs the second tone is moss: it gathers in large uneven patches, never per tile.
  float patchy = vSecond.a > 0. ? 1. : smoothstep(-.05, .3, blotch + (kx.a - .6) * .5);
  col = mix(col, vSecond.rgb, kx.a * abs(vSecond.a) * patchy);
  col *= 1. + blotch * (.55 + vProp.w * 1.1);
  normal = kitBump(normal, -vViewPosition, kuv, kx.rg * 2. - 1., 1.);
  roughnessFactor = vProp.x; metalnessFactor = vProp.y * (1. - kx.a * .8);
  // Splashed earth at the foot of walls, moss and damp under eaves with age.
  float foot = smoothstep(.95, -.05, vMap.z + blotch * 1.6) * (1. - smoothstep(.5, .9, up));
  col = mix(col, uSoil * .55, foot * (.3 + .4 * vProp.w) * step(vTint.w, 14.5));
  if (part == 19) { vec2 c = fract(kuv / vec2(1., .55)); col = mix(col, vec3(.25), step(.95, max(c.x, c.y))); kitGlow = uSky * .12; }
  if (part == 14) { float e = smoothstep(.45, .75, kx.b + .18 * sin(uTime * 1.7 + kuv.x * 9.) * sin(uTime * 1.1 + kuv.y * 7.)); kitGlow = vec3(1., .22, .03) * e * 2.4 * vMore.x; }
  if (part == 15) { col = vec3(.7); kitGlow = vec3(1., .78, .5) * 4. * uNight * uElectric; }
  diffuseColor.rgb = col;
}
diffuseColor.rgb *= vMap.w;
kitGlow *= mix(1., vMap.w, .5);
// Rain darkens and slicks; snow settles on what faces up.
diffuseColor.rgb *= 1. - .3 * uWet; roughnessFactor = mix(roughnessFactor, roughnessFactor * .5, uWet * smoothstep(-.1, .8, up));
float snowy = uSnow * smoothstep(.3, .62, up + blotch * .5) * step(.6, vMap.w);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.78, .81, .86), snowy); normal = normalize(mix(normal, flatN, snowy * .8));
roughnessFactor = mix(roughnessFactor, .75, snowy);
// Char, and the glowing cracks of a building on fire.
if (vId.w > 0.) {
  float scorch = clamp(vId.w * 1.2 + blotch * 1.5, 0., 1.) * min(1., vId.w * 1.5);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.014, .012, .011), scorch * .92);
  if (vId.w > .8) {
    float roar = .75 + .25 * sin(uTime * 6. + vId.z * 40.) * sin(uTime * 3.7 + kuv.x);
    if (part == 3) kitGlow = vec3(1., .24, .03) * 1.3 * roar;
    else { float seam = texture(uKit, vec3(kuv / vProp.z, vTint.w)).b, spot = smoothstep(.12, .3, blotch + .1 * sin(uTime * .9 + kuv.y * 2.)); kitGlow += vec3(1., .19, .02) * spot * smoothstep(.56, .4, seam) * .7 * roar; }
  }
}`)
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += kitGlow;')
  }
  return m
}
