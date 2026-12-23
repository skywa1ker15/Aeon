import * as THREE from 'three'
import { FLOATS, type QuadMesh } from './floraMesh.ts'
import type { Batch } from './floraPlacement.ts'
import { CLASS, type Variant } from './floraTrees.ts'

/** Width of the geometry textures in texels; one vertex takes two. */
const GEO_W = 4096
/** Rows of the palette texture, one column per variant. */
const PAL_ROWS = 7

/** Uniform objects shared by reference between every flora material. */
export interface FloraUniforms extends Record<string, THREE.IUniform> {
  uAtlas: { value: THREE.DataArrayTexture }
  uAtlasSize: { value: number }
  uPal: { value: THREE.DataTexture }
  uTime: { value: number }
  /** xy direction, z strength. */
  uWind: { value: THREE.Vector3 }
  uCam: { value: THREE.Vector3 }
  /** 1 while the eye is above the heads of people, 0 when it walks among them. */
  uRoom: { value: number }
  /** Per class: x autumn or ripeness, y leaves left, z height grown, w fresh spring green. */
  uSeason: { value: THREE.Vector4[] }
  /** Local climate around the place: R snow, G dryness. */
  uClimate: { value: THREE.DataTexture }
  /** Origin and 1 / size of the climate map. */
  uClimRect: { value: THREE.Vector3 }
}

const COMMON_VERT = /* glsl */ `
uniform highp sampler2D uPal, uClimate;
uniform vec4 uSeason[6];
uniform vec3 uWind, uCam, uClimRect;
uniform float uRoom;
uniform float uTime;
attribute vec4 aPos, aInfo;
flat varying vec3 vTintA, vTintB, vWood;
varying vec4 vMisc; /* ambient, snow, fade out, fade in */
vec4 pal(int v, int row) { return texelFetch(uPal, ivec2(v, row), 0); }
vec4 climateAt(vec2 xz) { return texture(uClimate, (xz - uClimRect.xy) * uClimRect.z); }
/* Foliage and wood colour of one plant, from its species, season, own character and the local climate. */
void floraTint(int v, float hue, float state, vec4 sea, vec4 clim) {
  vec4 p0 = pal(v, 0), p1 = pal(v, 1), p2 = pal(v, 2), p3 = pal(v, 3), p4 = pal(v, 4), p6 = pal(v, 6);
  float aut = clamp(sea.x * 2.2 - hue * 1.2, 0., 1.), h2 = fract(hue * 7.31), h3 = fract(hue * 13.7);
  vec3 a = mix(p0.rgb, mix(p2.rgb, p3.rgb, h2 * .7), aut), b = mix(p1.rgb, mix(p2.rgb, p3.rgb, .3 + h2 * .7), aut);
  vec3 fresh = vec3(1.2, 1.2, .82);
  a *= mix(vec3(1.), fresh, sea.w); b *= mix(vec3(1.), fresh, sea.w);
  float dry = clamp(clim.g * p6.x, 0., 1.);
  a = mix(a, mix(vec3(dot(a, vec3(.3, .6, .1))), p2.rgb, .65), dry * .8); b = mix(b, mix(vec3(dot(b, vec3(.3, .6, .1))), p3.rgb, .65), dry * .8);
  float k = .8 + .4 * h3;
  vTintA = a * k * vec3(1. + (h2 - .5) * .16, 1., 1.); vTintB = b * k * vec3(1. + (h2 - .5) * .16, 1., 1.);
  vWood = p4.rgb * (state > 1.5 ? vec3(.09, .085, .08) : vec3(.86 + .28 * h2));
}
float gustAt(vec2 xz) { return .5 + .5 * sin(dot(xz, uWind.xy) * .05 - uTime * 1.15 + 1.7 * sin(dot(xz, vec2(-uWind.y, uWind.x)) * .035 + uTime * .13)); }
`

const PLANT_VERT = /* glsl */ `
uniform highp sampler2D uGeo;
uniform int uVerts, uBase;
uniform vec4 uFade; /* fades in over x..y, out over z..w */
uniform float uLodIn;
varying vec3 vTex;
vec3 unpackNormal24(float f) {
  float y = mod(f, 4096.), x = floor(f / 4096.);
  vec2 e = vec2(x, y) / 4095. * 2. - 1.;
  vec3 n = vec3(e.x, 1. - abs(e.x) - abs(e.y), e.y);
  if (n.y < 0.) n.xz = (1. - abs(n.zx)) * vec2(n.x < 0. ? -1. : 1., n.z < 0. ? -1. : 1.);
  return normalize(n);
}
`
/** Fills fP and fN (world space) and the varyings. SHADOW skips distance fades. */
const PLANT_MAIN = /* glsl */ `
  float fPush = 0.;
  int fV = int(aInfo.y + .5), fI = ((fV - uBase) * uVerts + gl_VertexID) * 2;
  ivec2 fT = ivec2(fI % ${GEO_W}, fI / ${GEO_W});
  vec4 g0 = texelFetch(uGeo, fT, 0), g1 = texelFetch(uGeo, fT + ivec2(1, 0), 0);
  vec4 p0 = pal(fV, 0), p1 = pal(fV, 1), p2 = pal(fV, 2), p3 = pal(fV, 3), p4 = pal(fV, 4), p6 = pal(fV, 6);
  int fClass = int(p0.w + .5);
  vec4 sea = uSeason[fClass], clim = climateAt(aPos.xz);
  float hue = aInfo.z, state = floor(aInfo.w), crowd = fract(aInfo.w) / .98, scale = aPos.w;
  float layer = floor(g1.z), rnd = fract(g1.z) / .98, ao = floor(g1.w) / 255., sway = fract(g1.w) / .98;
  bool isCard = layer > 3.5 && layer != 19. && layer != 3.;
  bool gone = false;
  if (isCard) {
    float left = state > .5 ? -1. : p3.w >= 0. ? sea.y * 1.5 - hue * .5 : 1.;
    if (rnd > left) { if (p3.w >= 0.) layer = p3.w; else gone = true; }
    if (fClass == 2 && sea.z < .3 && rnd > .75) gone = true;
  }
  vec3 lp = g0.xyz, fN = unpackNormal24(g0.w);
  if (fClass >= 2 && fClass <= 4) {
    if (sea.z < .04) gone = true;
    lp.y *= sea.z * (.85 + .3 * hue); lp.xz *= fClass == 2 ? 1. : .45 + .55 * sea.z;
  }
  lp.y *= 1. - p6.y * .85 * smoothstep(.35, .9, clim.r);
  float hgt = p1.w * scale, dist = distance(uCam, aPos.xyz + vec3(0., hgt * .5, 0.)), dl = dist / p2.w;
  float c = cos(aInfo.x), s = sin(aInfo.x);
  vec3 fP = vec3(c * lp.x + s * lp.z, lp.y, c * lp.z - s * lp.x) * scale;
  fN = vec3(c * fN.x + s * fN.z, fN.y, c * fN.z - s * fN.x);
  float ph = hue * 6.283, amp = uWind.z * (.3 + .7 * gustAt(aPos.xz)), up = clamp(fP.y / max(hgt, .1), 0., 1.3);
  if (fClass == 5) {
    /* Falling leaves: scale carries the height they fall from. */
    float fall = fract(rnd * 7.13 + hue + uTime * (.035 + .03 * rnd));
    fP = vec3(c * g0.x + s * g0.z, g0.y + scale * (1. - fall), c * g0.z - s * g0.x);
    fP.xz += uWind.xy * uWind.z * fall * scale * .35 + vec2(sin(uTime * 1.9 + rnd * 40.), cos(uTime * 1.5 + rnd * 31.)) * .3;
    if (rnd > sea.y) gone = true;
  } else {
    fP.xz += uWind.xy * amp * up * up * hgt * p4.w * (.045 + .012 * sin(uTime * 1.6 + ph));
    vec3 q = vec3(sin(uTime * 2.1 + ph + lp.x * .9), .5 * sin(uTime * 2.6 + ph + lp.z), cos(uTime * 1.8 + ph + lp.y * .7));
    fP += q * sway * amp * p4.w * min(.16, hgt * .06);
    if (isCard) fP += fN * sin(uTime * (5. + rnd * 3.) + rnd * 40. + g1.x * 2.5) * g1.y * amp * p4.w * min(.045, hgt * .02);
  }
  fP += aPos.xyz;
  /* Leaves let light through, so only the depth of a crown lies in its own shadow. */
  if (isCard) fPush = min(1.5, hgt * .07);
  /* Trees inside a wood shade each other's lower halves. */
  ao *= mix(1., mix(.7, 1., smoothstep(.05, .8, up)), crowd * .8);
  floraTint(fV, hue, state, sea, clim);
  if (isCard) vWood *= p6.z;
  vTex = vec3(g1.xy, layer);
  float dIn = mix(dist, dl, uLodIn);
  vMisc = vec4(ao, clim.r, 1. - smoothstep(uFade.z, uFade.w, dl), 1. - smoothstep(uFade.x, uFade.y, dIn));
  /* An eye above the heads of people never looks out from inside a crown: the trees it passes through step aside. */
  if (uBase == 0) vMisc.w = max(vMisc.w, uRoom * (1. - smoothstep(hgt * .5, hgt * .5 + 7., dist)));
#ifdef FLORA_SHADOW
  /* A closed canopy still lets flecks of sun through to the forest floor. */
  if (isCard && rnd > mix(.95, .42, crowd)) gone = true;
#else
  if (vMisc.z <= 0. || vMisc.w >= 1.) gone = true;
#endif
  if (gone) fP = vec3(0., -1e5, 0.);
`

const IMP_VERT = /* glsl */ `
uniform vec4 uFade;
uniform float uClump;
varying vec3 vTex;
flat varying vec3 vRight, vToCam;
`
const IMP_MAIN = /* glsl */ `
  float fPush = 0.;
  int fV = int(aInfo.y + .5);
  vec4 p0 = pal(fV, 0), p1 = pal(fV, 1), p2 = pal(fV, 2), p5 = pal(fV, 5);
  vec4 sea = uSeason[int(p0.w + .5)], clim = climateAt(aPos.xz);
  float hue = aInfo.z, state = floor(aInfo.w), crowd = fract(aInfo.w) / .98, scale = aPos.w, h2 = fract(hue * 17.3);
  /* p5: half width, half height, first leafy frame, first bare frame. */
  vec3 mid = aPos.xyz + vec3(0., p1.w * .5 * scale, 0.), to = uCam - mid;
  float dist = length(to), dl = dist / mix(p2.w, 1., uClump);
  to /= dist;
  vec3 right = normalize(vec3(to.z, 1e-5, -to.x)), upv = cross(to, right);
  vec2 k = vec2(gl_VertexID == 1 || gl_VertexID == 2 ? 1. : -1., gl_VertexID > 1 ? 1. : -1.);
  float el = degrees(asin(clamp(to.y, 0., 1.))), f = clamp((el - 6.) / 32., 0., 1.9999);
  float frame = floor(f) + step(h2, smoothstep(.2, .8, fract(f)));
  float left = state > .5 ? -1. : sea.y * 1.5 - hue * .5;
  float base = h2 < left * 1.2 - .1 || p5.w < 0. ? p5.z : p5.w;
  float flip = hue > .5 ? -1. : 1.;
  vec3 fP = mid + right * k.x * p5.x * scale + upv * k.y * p5.y * scale, fN = to;
  fP.xz += uWind.xy * uWind.z * (.3 + .7 * gustAt(aPos.xz)) * step(0., k.y) * p1.w * scale * .02;
  floraTint(fV, hue, state, sea, clim);
  vTex = vec3(k.x * flip * .5 + .5, k.y * .5 + .5, base + min(frame, 2.));
  vRight = right * flip; vToCam = to;
  vMisc = vec4(crowd, clim.r, 1. - smoothstep(uFade.z, uFade.w, dl), 1. - smoothstep(uFade.x, uFade.y, dl));
  if (vMisc.z <= 0. || vMisc.w >= 1.) fP = vec3(0., -1e5, 0.);
`

const FRAG_PARS = /* glsl */ `
flat varying vec3 vTintA, vTintB, vWood;
varying vec4 vMisc;
varying vec3 vTex;
float gLeaf = 0.;
float ditherNoise() { return fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))); }
/* t: brightness, leaf mask, leaf hue. */
vec3 floraColor(vec3 t) { return mix(vWood, mix(vTintA, vTintB, clamp(t.b, 0., 1.)), clamp(t.g, 0., 1.)) * t.r * 1.32; }
vec3 snowOn(vec3 c, float up, float detail) {
  /* Needles and leaves hold broken patches, wood a clean line along its top. */
  float s = smoothstep(mix(.12, .3, gLeaf), mix(.6, .95, gLeaf), up * .8 + detail * .5 - .25) * smoothstep(.08, .6, vMisc.y);
  gLeaf *= 1. - s;
  return mix(c, vec3(.8, .85, .92), s * .9);
}
`
/** Leaves scatter light: wrapped diffuse plus a warm glow when the sun is behind them. */
const LIGHT_PARS = /* glsl */ `
#include <lights_lambert_pars_fragment>
void RE_Direct_Flora(const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in LambertMaterial material, inout ReflectedLight reflectedLight) {
  float nl = dot(geometryNormal, directLight.direction);
  float front = mix(saturate(nl), saturate(nl * .68 + .32), gLeaf);
  float back = (pow(saturate(dot(geometryViewDir, -directLight.direction)), 5.) * .7 + saturate(.25 - nl * .5) * .4) * gLeaf;
  vec3 through = material.diffuseColor * vec3(1.35, 1.3, .55);
  reflectedLight.directDiffuse += directLight.color * (front * BRDF_Lambert(material.diffuseColor) + back * BRDF_Lambert(through));
}
#undef RE_Direct
#define RE_Direct RE_Direct_Flora
`
const AO = /* glsl */ `
  /* Light bounces between leaves many times, so shaded crowns stay readable. */
  reflectedLight.indirectDiffuse *= fAo * mix(1.15, 1.5, gLeaf);
  reflectedLight.directDiffuse *= mix(.6, 1., fAo);
`

const PLANT_TEXEL = /* glsl */ `
  vec4 t = texture(uAtlas, vTex);
  vec2 fDx = dFdx(vTex.xy) * uAtlasSize, fDy = dFdy(vTex.xy) * uAtlasSize;
  float fMip = max(0., .5 * log2(max(dot(fDx, fDx), dot(fDy, fDy))));
  /* Smaller mips average leaves with air; lift coverage back up so crowns do not thin out with distance. */
  float cover = t.a * (1. + fMip * .13);
`
const CUT = /* glsl */ `
#ifdef FLORA_A2C
  diffuseColor.a = clamp((cover - .5) / max(fwidth(cover), 1e-3) + .5, 0., 1.);
  if (diffuseColor.a < .03) discard;
#else
  if (cover < .5) discard;
#endif
`
/**
 * Change of detail. With several samples per pixel both versions stand solid in the middle of the change, and only then the old one
 * thins out sample by sample, so nothing shows as a pattern. With one sample per pixel they share the pixels between them.
 */
const DITHER = /* glsl */ `
#ifdef FLORA_A2C
  float fShow = min(1., 2. * min(vMisc.z, 1. - vMisc.w));
  if (fShow < .1) discard;
#else
  float fD = ditherNoise(); if (fD >= vMisc.z || fD < vMisc.w) discard;
#endif
`
/** Follows CUT wherever DITHER came before it. */
const THIN = /* glsl */ `
#ifdef FLORA_A2C
  diffuseColor.a *= fShow;
#endif
`

export interface Tier { geo: THREE.DataTexture; verts: number; base: number; fade: THREE.Vector4; lodIn: number }

function patch(m: THREE.Material, uniforms: Record<string, THREE.IUniform>, vertPars: string, vertMain: string, frag: ((src: string) => string) | null, key: string): void {
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uniforms)
    s.vertexShader = s.vertexShader.replace('void main() {', `${vertPars}\nvoid main() {\n${vertMain}`)
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = fN;').replace('#include <begin_vertex>', 'vec3 transformed = fP;')
      .replace('#include <shadowmap_vertex>', '#ifdef USE_SHADOWMAP\n worldPosition.xyz += fN * fPush;\n#endif\n#include <shadowmap_vertex>')
    if (frag) s.fragmentShader = frag(s.fragmentShader)
  }
  m.customProgramCacheKey = () => key
}
const lit = (main: string, normal: string) => (src: string): string => src
  .replace('#include <common>', `#include <common>\n${FRAG_PARS}\n${main.includes('uImpA') ? 'uniform highp sampler2DArray uImpA, uImpN; uniform float uImpSize; flat varying vec3 vRight, vToCam;' : 'uniform highp sampler2DArray uAtlas; uniform float uAtlasSize;'}`)
  .replace('#include <map_fragment>', main).replace('#include <normal_fragment_begin>', normal).replace('#include <lights_lambert_pars_fragment>', LIGHT_PARS).replace('#include <aomap_fragment>', AO)

const PLANT_NORMAL = /* glsl */ `
  float faceDirection = 1.;
  vec3 normal = normalize(vNormal);
`
const IMP_NORMAL = PLANT_NORMAL.replace('normalize(vNormal)', 'normalize(mat3(viewMatrix) * fWorld)')

/** Trees and small plants drawn as real geometry. */
export function plantMaterial(shared: FloraUniforms, tier: Tier, a2c: boolean): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide })
  m.defines = {}
  if (a2c) { m.alphaToCoverage = true; m.defines['FLORA_A2C'] = '' }
  const u = { ...shared, uGeo: { value: tier.geo }, uVerts: { value: tier.verts }, uBase: { value: tier.base }, uFade: { value: tier.fade }, uLodIn: { value: tier.lodIn } }
  patch(m, u, COMMON_VERT + PLANT_VERT, PLANT_MAIN, lit(/* glsl */ `
${DITHER}
${PLANT_TEXEL}
${CUT}
${THIN}
  t.rgb /= max(t.a, .02);
  float fAo = vMisc.x;
  gLeaf = clamp(t.g, 0., 1.);
  diffuseColor.rgb = snowOn(floraColor(t.rgb), dot(normalize(vNormal), mat3(viewMatrix) * vec3(0., 1., 0.)), t.r);
`, PLANT_NORMAL), 'flora-plant')
  return m
}
/** Depth pass for the same geometry. */
export function plantDepthMaterial(shared: FloraUniforms, tier: Tier): THREE.MeshDepthMaterial {
  const m = new THREE.MeshDepthMaterial()
  m.defines = { FLORA_SHADOW: '' }
  const u = { ...shared, uGeo: { value: tier.geo }, uVerts: { value: tier.verts }, uBase: { value: tier.base }, uFade: { value: tier.fade }, uLodIn: { value: tier.lodIn } }
  patch(m, u, COMMON_VERT + PLANT_VERT, PLANT_MAIN, (src) => src
    .replace('void main() {', 'varying vec3 vTex; uniform highp sampler2DArray uAtlas; uniform float uAtlasSize;\nvoid main() {')
    .replace('#include <map_fragment>', `${PLANT_TEXEL}\nif (cover < .42) discard;`), 'flora-depth')
  return m
}
/** Far trees and clumps: one quad each, lit from baked normals. */
export function impostorMaterial(shared: FloraUniforms, o: { color: THREE.IUniform; normal: THREE.IUniform; size: number; fade: THREE.Vector4; clump: boolean; a2c: boolean }): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide })
  m.defines = {}
  if (o.a2c) { m.alphaToCoverage = true; m.defines['FLORA_A2C'] = '' }
  const u = { ...shared, uImpA: o.color, uImpN: o.normal, uImpSize: { value: o.size }, uFade: { value: o.fade }, uClump: { value: o.clump ? 1 : 0 } }
  patch(m, u, COMMON_VERT + IMP_VERT, IMP_MAIN, lit(/* glsl */ `
${DITHER}
  vec4 t = texture(uImpA, vTex), tn = texture(uImpN, vTex);
  vec2 fDx = dFdx(vTex.xy) * uImpSize, fDy = dFdy(vTex.xy) * uImpSize;
  float cover = t.a * (1. + .3 * max(0., .5 * log2(max(dot(fDx, fDx), dot(fDy, fDy)))));
${CUT}
${THIN}
  float inv = 1. / max(t.a, .02);
  t.rgb *= inv; tn *= inv;
  vec3 bn = tn.xyz * 2. - 1.;
  vec3 fWorld = normalize(vRight * bn.x + cross(vToCam, normalize(vRight)) * bn.y + vToCam * bn.z);
  float fAo = tn.a * mix(1., mix(.52, 1., smoothstep(.1, .8, vTex.y)), vMisc.x * .8);
  gLeaf = clamp(t.g, 0., 1.);
  diffuseColor.rgb = snowOn(floraColor(t.rgb), fWorld.y, t.r);
`, IMP_NORMAL), 'flora-impostor')
  return m
}

/** Grass shares the leaf lighting; colour runs from shaded root to pale tip and from lush to straw. */
export const FRAG_GRASS = (src: string): string => src
  .replace('#include <common>', `#include <common>
varying vec3 vTex;
varying vec4 vMisc;
uniform highp sampler2DArray uAtlas;
uniform float uAtlasSize;
uniform vec4 uSeason[6];
float gLeaf = 1.;`)
  .replace('#include <map_fragment>', /* glsl */ `
  vec3 t = vec3(.62 + .5 * vMisc.x, 1., vMisc.w);
  if (vTex.z > 0.) {
    ${PLANT_TEXEL.replace('vec4 t = ', 'vec4 tx = ').replace('t.a *', 'tx.a *')}
    ${CUT}
    t = tx.rgb / max(tx.a, .02);
  }
  float straw = clamp(vMisc.z * 1.15 + uSeason[3].x * .55 + (t.b - .5) * .35 + (vMisc.w - .5) * .3, 0., 1.);
  vec3 lush = mix(vec3(.056, .08, .025), vec3(.13, .155, .055), t.b) * mix(vec3(1.), vec3(1.12, 1.2, .8), uSeason[3].w);
  diffuseColor.rgb = mix(lush, mix(vec3(.19, .158, .082), vec3(.32, .275, .16), t.b), straw * straw) * t.r * 1.2;
  float fAo = mix(vTex.z > 0. ? .62 : .4, 1., smoothstep(0., .7, vMisc.x));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.78, .83, .9), smoothstep(.1, .7, vMisc.y) * .85);
`).replace('#include <normal_fragment_begin>', PLANT_NORMAL).replace('#include <lights_lambert_pars_fragment>', LIGHT_PARS).replace('#include <aomap_fragment>', AO)

// ───────── data textures

const floatTexture = (data: Float32Array, w: number, h: number): THREE.DataTexture => {
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType)
  t.needsUpdate = true
  return t
}
/** Room for every variant of a tier; meshes are copied in as they are built. */
export class GeometryTable {
  readonly texture: THREE.DataTexture
  readonly verts: number
  private readonly data: Float32Array
  constructor(variants: number, quads: number) {
    this.verts = quads * 4
    const texels = variants * this.verts * 2, h = Math.ceil(texels / GEO_W)
    this.data = new Float32Array(GEO_W * h * 4)
    this.texture = floatTexture(this.data, GEO_W, h)
  }
  set(variant: number, mesh: QuadMesh): void { this.data.set(mesh.data.subarray(0, mesh.quads * 4 * FLOATS), variant * this.verts * FLOATS) }
}
export interface Frames { halfW: number; halfH: number; leafy: number; bare: number }
const color = new THREE.Color()
/** Twigs of white-barked trees are dark. */
export const twigShade = (v: Variant): number => (v.cls === CLASS.DECIDUOUS && v.bark > 0xd00000 ? 0.16 : 1)
export function createPalette(variants: readonly (Variant & { buried?: number })[]): THREE.DataTexture {
  const n = variants.length, d = new Float32Array(n * PAL_ROWS * 4)
  variants.forEach((v, i) => {
    const put = (row: number, hex: number, w: number): void => { color.setHex(hex); d.set([color.r, color.g, color.b, w], (row * n + i) * 4) }
    put(0, v.tint[0], v.cls); put(1, v.tint[1], v.height); put(2, v.tint[2], v.lod); put(3, v.tint[3], v.twig); put(4, v.bark, v.flex)
    d.set([v.radius, v.height / 2, 0, -1], (5 * n + i) * 4)
    d.set([v.dry, v.buried ?? 0, twigShade(v), 0], (6 * n + i) * 4)
  })
  return floatTexture(d, n, PAL_ROWS)
}
/** Writes the billboard frame and the measured height of a variant. */
export function setFrames(palette: THREE.DataTexture, variant: number, f: Frames, height: number): void {
  const n = palette.image.width, d = palette.image.data as Float32Array
  d.set([f.halfW, f.halfH, f.leafy, f.bare], (5 * n + variant) * 4)
  d[(n + variant) * 4 + 3] = height
  palette.needsUpdate = true
}

/** One shared index buffer: every tier draws quads with ids 0..n. */
export function quadIndex(quads: number): THREE.BufferAttribute {
  const a = new Uint16Array(quads * 6)
  for (let q = 0; q < quads; q++) a.set([q * 4, q * 4 + 1, q * 4 + 2, q * 4, q * 4 + 2, q * 4 + 3], q * 6)
  return new THREE.BufferAttribute(a, 1)
}
/** Growable instance list: position + scale, then yaw, variant, hue, state + crowding. */
export class Instances {
  readonly geometry = new THREE.InstancedBufferGeometry()
  readonly a: Float32Array
  readonly b: Float32Array
  readonly capacity: number
  n = 0
  private readonly pa: THREE.InstancedBufferAttribute
  private readonly pb: THREE.InstancedBufferAttribute
  constructor(quads: number, capacity: number) {
    this.capacity = capacity
    this.a = new Float32Array(capacity * 4); this.b = new Float32Array(capacity * 4)
    this.pa = new THREE.InstancedBufferAttribute(this.a, 4).setUsage(THREE.DynamicDrawUsage)
    this.pb = new THREE.InstancedBufferAttribute(this.b, 4).setUsage(THREE.DynamicDrawUsage)
    this.geometry.setIndex(quadIndex(quads))
    // Unused by the shader; without it three.js would switch to flat shading.
    this.geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(3), 3))
    this.geometry.setAttribute('aPos', this.pa); this.geometry.setAttribute('aInfo', this.pb)
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6)
    this.geometry.instanceCount = 0
  }
  push(src: Batch, i: number): void {
    if (this.n >= this.capacity) return
    const o = this.n++ * 4, s = i * 4, { a, b } = this
    a[o] = src.a[s]!; a[o + 1] = src.a[s + 1]!; a[o + 2] = src.a[s + 2]!; a[o + 3] = src.a[s + 3]!
    b[o] = src.b[s]!; b[o + 1] = src.b[s + 1]!; b[o + 2] = src.b[s + 2]!; b[o + 3] = src.b[s + 3]!
  }
  /** Eight floats in a row: position, scale, yaw, variant, hue, state. */
  pushRecord(r: Float32Array, at: number): void {
    if (this.n >= this.capacity) return
    const o = this.n++ * 4, { a, b } = this
    for (let q = 0; q < 4; q++) { a[o + q] = r[at + q]!; b[o + q] = r[at + 4 + q]! }
  }
  append(src: Batch): void {
    const n = Math.min(src.n, this.capacity - this.n)
    if (n <= 0) return
    this.a.set(n === src.n ? src.a : src.a.subarray(0, n * 4), this.n * 4); this.b.set(n === src.n ? src.b : src.b.subarray(0, n * 4), this.n * 4)
    this.n += n
  }
  /** Uploads what was pushed. */
  flush(): void {
    this.geometry.instanceCount = this.n
    if (this.n === 0) return
    for (const p of [this.pa, this.pb]) { p.clearUpdateRanges(); p.addUpdateRange(0, this.n * 4); p.needsUpdate = true }
  }
}
