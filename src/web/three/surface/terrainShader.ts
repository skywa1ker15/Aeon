import * as THREE from 'three'
import { FLOOD } from './flood.ts'
import { HALF, LEVEL_N, STEPS } from './terrainCore.ts'
import { MACRO_N, MACRO_STEP, V_SCALE } from './terrainMacro.ts'
import { DETAIL } from './terrainTextures.ts'

/** Regional ground height is packed into 8 bits over this range, metres either side of the origin. */
export const GROUND_RANGE = 3600
/** Water depth at which the packed depth saturates. */
export const DEPTH_MAX = 16

export interface StageUniforms {
  [name: string]: THREE.IUniform
  uHeight: THREE.IUniform<THREE.DataArrayTexture>; uNormal: THREE.IUniform<THREE.DataArrayTexture>; uWater: THREE.IUniform<THREE.DataArrayTexture>
  uEco: THREE.IUniform<THREE.DataArrayTexture>; uPatch: THREE.IUniform<THREE.DataTexture>; uDetail: THREE.IUniform<THREE.DataArrayTexture>; uPlan: THREE.IUniform<THREE.Texture>
  /** Centre x, z, half-size, on/off. */
  uPlanRect: THREE.IUniform<THREE.Vector4>
  uEye: THREE.IUniform<THREE.Vector4>
  /** 1 once the middle level is complete. */
  uFine: THREE.IUniform<number>
  /** Toward the sun; w switches the long shadows of hills. */
  uSun: THREE.IUniform<THREE.Vector4>
  /** Wetness, fresh snow, ash, wind. */
  uSky: THREE.IUniform<THREE.Vector4>
  /** Autumn, green growth, crop height, crop ripeness. */
  uSeason: THREE.IUniform<THREE.Vector4>
  uRock: THREE.IUniform<THREE.Color>
  /** Radius around the origin that people keep free of trees. */
  uClear: THREE.IUniform<number>
  /** Where the forest is painted instead of planted: start and end distance. */
  uWoods: THREE.IUniform<THREE.Vector2>
  uHorizon: THREE.IUniform<THREE.Color>
  uGlow: THREE.IUniform<THREE.Color>
  uZenith: THREE.IUniform<THREE.Color>
  /** 1 when the scene brings no fog of its own. */
  uHaze: THREE.IUniform<number>
  uTime: THREE.IUniform<number>
  uWind: THREE.IUniform<THREE.Vector2>
}

const f = (x: number): string => (Number.isInteger(x) ? `${x}.` : `${x}`)
const LEVEL_GLSL = /* glsl */ `
const vec3 STEP = vec3(${STEPS.map(f).join(', ')});
const vec3 REACH = vec3(${HALF.map(f).join(', ')});
`

const VERTEX_HEAD = /* glsl */ `
attribute vec4 aPatch;
uniform highp sampler2DArray uHeight;
uniform vec4 uEye;
uniform float uFine;
varying vec3 vW;
${LEVEL_GLSL}
/* Ground height and water level, bilinear, from the finest map that covers the point. */
vec2 stage(vec2 p) {
  float a = max(abs(p.x), abs(p.y));
  int l = a < REACH.z - 4. ? 2 : a < REACH.y - 16. && uFine > .5 ? 1 : 0;
  vec2 g = clamp(p / STEP[l] + ${f(LEVEL_N / 2)}, 0., ${f(LEVEL_N - 1.001)});
  ivec2 i = ivec2(g); vec2 t = g - vec2(i);
  vec2 a0 = texelFetch(uHeight, ivec3(i, l), 0).rg, b0 = texelFetch(uHeight, ivec3(i + ivec2(1, 0), l), 0).rg;
  vec2 a1 = texelFetch(uHeight, ivec3(i + ivec2(0, 1), l), 0).rg, b1 = texelFetch(uHeight, ivec3(i + ivec2(1, 1), l), 0).rg;
  return mix(mix(a0, b0, t.x), mix(a1, b1, t.x), t.y);
}
/* Level of the water sheet. A dry vertex takes the level of the water one or two vertices away, so the sheet runs flat into the
   bank instead of climbing it; far from any water it lies deep in the ground. */
float sheet(vec2 p, float s, float ground) {
  float a = max(abs(p.x), abs(p.y));
  int l = a < REACH.z - 4. ? 2 : a < REACH.y - 16. && uFine > .5 ? 1 : 0;
  vec2 g = clamp(p / STEP[l] + ${f(LEVEL_N / 2)}, 0., ${f(LEVEL_N - 1.001)});
  ivec2 i = ivec2(g); vec2 t = g - vec2(i);
  vec4 y = vec4(texelFetch(uHeight, ivec3(i, l), 0).g, texelFetch(uHeight, ivec3(i + ivec2(1, 0), l), 0).g, texelFetch(uHeight, ivec3(i + ivec2(0, 1), l), 0).g, texelFetch(uHeight, ivec3(i + ivec2(1, 1), l), 0).g);
  vec4 k = (vec4((1. - t.x) * (1. - t.y), t.x * (1. - t.y), (1. - t.x) * t.y, t.x * t.y) + 1e-3) * step(vec4(-5000.), y);
  float n = k.x + k.y + k.z + k.w;
  if (n > 0.) return dot(y, k) / n;
  float low = 1e5;
  for (int r = 1; r <= 2; r++) for (int d = 0; d < 9; d++) {
    if (d == 4) continue;
    ivec2 q = ivec2(clamp((p + vec2(d % 3 - 1, d / 3 - 1) * s * float(r)) / STEP[l] + ${f(LEVEL_N / 2 + 0.5)}, 0., ${f(LEVEL_N - 1)}));
    float w = texelFetch(uHeight, ivec3(q, l), 0).g;
    if (w > -5000.) low = min(low, w);
  }
  return low < 1e4 ? low : ground - 200.;
}
/* Patch corner to stage position; odd vertices slide onto the coarser grid as the patch nears its far limit. */
vec2 stagePoint() {
  vec2 g = position.xz; float s = aPatch.z / 32.;
  vec2 at = aPatch.xy + g * s;
  float d = length(vec3(at.x - uEye.x, uEye.z, at.y - uEye.y));
  float k = clamp((d - aPatch.z * (uEye.w + 1.42)) / (aPatch.z * (uEye.w - 1.42)), 0., 1.);
  return aPatch.xy + (g - mod(g, 2.) * k) * s;
}
`

const FRAGMENT_HEAD = /* glsl */ `
uniform highp sampler2DArray uNormal, uWater, uEco, uDetail;
uniform sampler2D uPatch;
uniform vec4 uEye, uSun, uSky, uSeason;
uniform float uFine, uTime, uHaze;
uniform vec3 uHorizon, uGlow, uZenith;
varying vec3 vW;
${LEVEL_GLSL}
vec4 nested(highp sampler2DArray t, vec2 p, vec2 dx, vec2 dy) {
  float a = max(abs(p.x), abs(p.y)), w = 0.;
  int l = 0, c = 0;
  if (a < REACH.z - 6.) { l = 2; c = uFine > .5 ? 1 : 0; w = smoothstep(REACH.z - 160., REACH.z - 8., a); }
  else if (a < REACH.y - 24. && uFine > .5) { l = 1; w = smoothstep(REACH.y - 600., REACH.y - 30., a); }
  float s = 1. / (STEP[l] * ${f(LEVEL_N)});
  vec4 v = textureGrad(t, vec3(p * s + ${f(0.5 + 0.5 / LEVEL_N)}, l), dx * s, dy * s);
  if (w > 0.) { s = 1. / (STEP[c] * ${f(LEVEL_N)}); v = mix(v, textureGrad(t, vec3(p * s + ${f(0.5 + 0.5 / LEVEL_N)}, c), dx * s, dy * s), w); }
  return v;
}
vec4 det(int layer, vec2 uv, vec2 dx, vec2 dy) {
  vec4 v = textureGrad(uDetail, vec3(uv, layer), dx, dy);
  return vec4(v.r * 2., v.gb * 2. - 1.004, v.a);
}
vec4 eco(vec2 p, int layer) { return texture(uEco, vec3(p * ${f(1 / (MACRO_STEP * MACRO_N))} + .5, layer)); }
float depthOf(float e) { e = e * 2. - 1.004; return sign(e) * e * e * ${f(DEPTH_MAX)}; }
/* What still water returns of the sky. */
vec3 skyColour(vec3 r) {
  float g = .5 + .5 * dot(r, uSun.xyz);
  vec3 low = mix(uHorizon, uGlow, g * g * g * .8);
  return mix(low, uZenith, pow(clamp(r.y, 0., 1.), .5));
}
/* Air for scenes without fog, and a soft end to the world. */
vec3 airOver(vec3 c, float dist) {
  float k = max(uHaze * (1. - exp(-pow(dist / 9000., 1.25))), smoothstep(14500., 19800., length(vW.xz)));
  return mix(c, uHorizon, k);
}
`

const GROUND = /* glsl */ `
vec2 P = vW.xz, dx = dFdx(P), dy = dFdy(P);
float dist = length(vW - cameraPosition), grain = max(length(dx), length(dy));
vec4 nm = nested(uNormal, P, dx, dy), wt = nested(uWater, P, dx, dy);
vec3 N = vec3(nm.xy * 2. - 1.004, 0.).xzy;
N.y = sqrt(max(.04, 1. - dot(N.xz, N.xz)));
float steep = 1. - N.y, above = nm.w * 8., depth = depthOf(wt.r), river = wt.a;
gAO = clamp(nm.z * 2., .25, 1.35);
vec4 e0 = eco(P, 0), e1 = eco(P, 1), e2 = eco(P, 2);
// Two turned copies of the small noise, so its tiling does not show from the air.
vec2 Q = mat2(.86, .51, -.51, .86) * P;
vec4 pn = texture(uPatch, P / 2048.), pm = texture(uPatch, P / 517.), pf = clamp((texture(uPatch, P / 71.) + texture(uPatch, Q / 263.) - 1.) * .75 + .5, 0., 1.);
float lapse = (vW.y - (e2.w * 2. - 1.) * ${f(GROUND_RANGE)}) * ${f(0.0065 / V_SCALE)};
float now = e1.y * 90. - 40. - lapse, mean = e1.z * 90. - 40. - lapse, swing = e1.w * 30.;
vec4 plan = vec4(0.);
vec2 pq = (P - uPlanRect.xy) / uPlanRect.z;
if (uPlanRect.w > .5 && max(abs(pq.x), abs(pq.y)) < .995) plan = texture(uPlan, pq * .5 + .5);

// Forest: the same clumps the trees are planted in. Keep in step with StageField.forestAt.
float un = clamp((pn.r * .6 + pm.g * .4 - .5) * 1.7 + .5, 0., 1.);
float wood = smoothstep(un - .15, un + .15, e0.y * 1.12 - .05) * smoothstep(-3., .5, mean);
if (uClear > 0.) wood *= smoothstep(uClear, uClear * 1.7 + 25., length(P) / (.6 + .8 * pm.g));
wood *= 1. - smoothstep(.17, .4, steep);
float thawed = smoothstep(-2.5, .5, now), dry = mix(1., smoothstep(.2, .9, above), thawed);
float canopy = wood * dry * smoothstep(uWoods.x, uWoods.y, dist) * (1. - max(plan.r, plan.g));

// How much of each surface lies here.
float cover = clamp(e0.x * 1.45 + (pm.b - .5) * .7 + (pf.r - .5) * .55 - steep * 1.1 - .06, 0., 1.) * smoothstep(-9., -1., mean + pf.g * 3.);
float rock = smoothstep(.17, .34, steep + (pf.g - .5) * .16 + (pm.a - .5) * .08 + e2.z * .05);
float scree = smoothstep(.09, .2, steep + (pf.b - .5) * .1) * smoothstep(2., -5., mean) * (1. - rock);
float beach = smoothstep(3.4, 1.1, above + (pf.r - .5) * 2.6) * (1. - river) * step(.001, 1. - nm.w);
float bank = smoothstep(1.25, .5, above + (pf.b - .5) * 1.5) * step(.001, 1. - nm.w) * smoothstep(.0, .4, river);
float sand = max(beach, e2.x * (1. - cover * .75)) * (1. - rock);
float trodden = smoothstep(.12, .62, plan.r + (texture(uPatch, P / 11.).r - .5) * .7 * step(.02, plan.r));
float tilled = plan.g * (1. - trodden);
float open = max(max(trodden, tilled), bank);
float turf = cover * (1. - rock) * (1. - scree) * (1. - sand) * (1. - open);
float earth = (1. - cover) * (1. - rock) * (1. - scree) * (1. - sand) * (1. - open) + open;

// Distant farmland: a patchwork where this country is really farmed.
float farm = 0.; vec3 crop = vec3(0.);
if (e1.x > .004 && steep < .1) {
  vec2 fq = mat2(.94, .34, -.34, .94) * P + (pm.rg - .5) * 26.; float row = floor(fq.y / 96.);
  vec2 fc = vec2(floor(fq.x / 150. + fract(row * .37)), row), fr = vec2(fract(fq.x / 150. + fract(row * .37)), fract(fq.y / 96.));
  float h = fract(sin(dot(fc, vec2(12.9898, 78.233))) * 43758.5453), h2 = fract(h * 57.31);
  float hedge = smoothstep(.0, .025, min(min(fr.x, 1. - fr.x) * 1.5, min(fr.y, 1. - fr.y)));
  farm = smoothstep(.03, -.03, h * .3 + .85 - pm.r * .55 - pn.b * .45 - e1.x * 1.1) * hedge * smoothstep(.1, .05, steep) * (1. - smoothstep(.0, .2, plan.r + plan.g)) * (1. - rock) * dry;
  farm *= uPlanRect.w > .5 ? smoothstep(uPlanRect.z * .8, uPlanRect.z * 1.1, length(P - uPlanRect.xy)) : smoothstep(200., 500., length(P));
  crop = mix(mix(vec3(.15, .112, .074), vec3(.12, .095, .06), h2), mix(mix(vec3(.085, .118, .034), vec3(.066, .1, .042), h2), mix(vec3(.3, .215, .085), vec3(.22, .19, .1), h2), uSeason.w), smoothstep(.02, .4, uSeason.z * (.6 + h2 * .7)));
  turf *= 1. - farm; earth *= 1. - farm; canopy *= 1. - farm;
}

// Colours, linear.
float moist = clamp(e0.z * 1.15 + (pm.r - .5) * .35, 0., 1.), cold = smoothstep(9., 1., now);
vec3 straw = mix(vec3(.25, .197, .1), vec3(.19, .162, .085), pf.a);
vec3 green = mix(vec3(.105, .132, .04), vec3(.058, .1, .028), smoothstep(.35, .85, moist + (pf.b - .5) * .3));
green = mix(green, vec3(.075, .085, .035), smoothstep(3., -4., mean));
float lush = smoothstep(.16, .5, moist) * mix(.35, 1., uSeason.y) * (1. - cold * .55);
vec3 turfC = mix(straw, green, clamp(lush + (pf.g - .5) * .3, 0., 1.));
turfC = mix(turfC, mix(vec3(.074, .062, .036), vec3(.135, .08, .034), uSeason.x), wood * .7 * (1. - canopy));
vec3 earthC = mix(vec3(.19, .14, .092), vec3(.105, .076, .05), clamp(moist * .8 + pf.a * .3, 0., 1.));
earthC = mix(earthC, vec3(.215, .185, .14) * (.7 + pf.a * .6), bank * .8);
earthC = mix(earthC, vec3(.24, .125, .07), smoothstep(19., 25., mean) * smoothstep(.75, .3, moist) * .55);
vec3 sandC = mix(vec3(.42, .335, .215), vec3(.5, .345, .205), e2.x * smoothstep(12., 24., mean)) * (.9 + pm.b * .22);
vec3 rockC = uRock * (.72 + .5 * texture(uPatch, vec2(vW.y * .0125 + pm.r * .35, dot(P, vec2(.0011, .0007)))).g + (pf.a - .5) * .3);
rockC = mix(rockC, vec3(.07, .078, .045), smoothstep(.45, .9, moist) * .35 * pf.r);

// Detail: two sizes of each surface, chosen by how much ground one pixel covers.
vec3 bump = vec3(0.); float shine = .94, flatten = 1.;
#ifdef STAGE_LOW
float far = step(.035, grain * (.6 + .8 * pf.r));
#else
float far = smoothstep(.012, .09, grain);
#endif
float tex = 1. - smoothstep(.35, 2.2, grain);
vec3 albedo = vec3(0.); float total = 1e-4, best = 0.;
#define LAY(W, COL, ID, NEAR, FAR, BUMP, ROUGH) if (W > .012) { \\
  vec4 d = far < .99 ? det(ID, P / NEAR, dx / NEAR, dy / NEAR) : vec4(1., 0., 0., .5); \\
  if (far > .01) d = mix(d, det(ID, Q / FAR, dx / FAR, dy / FAR), far * .85); \\
  float k = pow(W * (.25 + d.a * 1.1), 1.7); vec3 c = COL; \\
  albedo += c * mix(1., d.r, .35 + .65 * tex) * k; bump += vec3(d.g, 0., d.b) * (BUMP) * tex * k; shine += (ROUGH - .94) * k; total += k; }
// Hummocks and tussocks: relief of a few metres, which keeps the middle distance from looking painted.
vec4 hum = det(${DETAIL.tussock}, Q / 39., (mat2(.86, .51, -.51, .86) * dx) / 39., (mat2(.86, .51, -.51, .86) * dy) / 39.), ps = texture(uPatch, P / 19.);
float wild = (1. - sand * .75) * (1. - trodden) * (1. - tilled), mottle = mix(1., (.56 + hum.a * .88) * (.74 + ps.r * .26 + ps.g * .26), .85 * wild);
LAY(turf, turfC, ${DETAIL.grass}, 2.6, 21., .55, .95)
LAY(earth, earthC, ${DETAIL.soil}, 3.1, 24., .5, .93)
LAY(sand, sandC, ${DETAIL.sand}, 3.4, 29., .4 * (1. - far * .6), .9)
LAY(scree, rockC * .95, ${DETAIL.gravel}, 4.2, 33., .75, .92)
if (rock > .012) {
  vec3 tw = pow(abs(N), vec3(3.)); tw /= tw.x + tw.y + tw.z;
  float sc = mix(1. / 7., 1. / 58., far); vec3 R = vW * sc, rx = dFdx(vW) * sc, ry = dFdy(vW) * sc;
#ifdef STAGE_LOW
  tw = tw.y > max(tw.x, tw.z) ? vec3(0., 1., 0.) : tw.x > tw.z ? vec3(1., 0., 0.) : vec3(0., 0., 1.);
#endif
  vec4 a = tw.x > .02 ? det(${DETAIL.rock}, R.zy, rx.zy, ry.zy) : vec4(1., 0., 0., .5), b = tw.y > .02 ? det(${DETAIL.rock}, R.xz, rx.xz, ry.xz) : vec4(1., 0., 0., .5), c = tw.z > .02 ? det(${DETAIL.rock}, R.xy, rx.xy, ry.xy) : vec4(1., 0., 0., .5);
  float h = dot(tw, vec3(a.a, b.a, c.a)), k = pow(rock * (.3 + h * 1.1), 1.7), l = dot(tw, vec3(a.r, b.r, c.r));
  albedo += rockC * mix(1., l, .4 + .6 * tex) * k; bump += (vec3(0., a.b, a.g) * tw.x + vec3(b.g, 0., b.b) * tw.y + vec3(c.g, c.b, 0.) * tw.z) * 1.1 * max(tex, .25) * k; shine += (.86 - .94) * k; total += k;
}
albedo *= mottle / total; bump = bump / total + vec3(hum.g, 0., hum.b) * .6 * wild; shine = .94 + (shine - .94) / total;
if (farm > .01) albedo = mix(albedo, crop * (.8 + pf.r * .4), farm);
if (tilled > .02 && grain < .5) {
  // Furrows along the field.
  float a = plan.b * 3.14159, s = dot(P, vec2(-sin(a), cos(a))) * 6.2832 / 1.1, w = tilled * (1. - smoothstep(.12, .5, grain));
  albedo *= 1. + sin(s) * .16 * w; bump.xz += vec2(-sin(a), cos(a)) * -cos(s) * .3 * w;
}
if (canopy > .01) {
  float conifer = smoothstep(6., 0., mean), bareT = smoothstep(6., 12., swing) * (1. - conifer) * smoothstep(7., 1., now);
  vec4 c = det(${DETAIL.canopy}, P / 92., dx / 92., dy / 92.);
  vec3 leaf = mix(vec3(.036, .058, .019), vec3(.05, .082, .02), pf.r);
  leaf = mix(leaf, vec3(.03, .062, .018), smoothstep(18., 24., mean));
  leaf = mix(leaf, mix(vec3(.16, .085, .022), vec3(.12, .045, .016), pf.b), uSeason.x * (1. - conifer) * smoothstep(5., 11., swing) * (.4 + .6 * pm.a));
  leaf = mix(leaf, vec3(.062, .054, .045), bareT * .85);
  leaf = mix(leaf, vec3(.02, .034, .018), conifer);
  float t = 1. - smoothstep(2.5, 14., grain);
  albedo = mix(albedo, leaf * mix(.82, c.r, t), canopy); bump = mix(bump, vec3(c.g, 0., c.b) * .9 * t, canopy); gAO *= mix(1., mix(.9, .55 + .5 * c.a, t), canopy);
}
// Bog: dark pools of moss between the tussocks.
albedo = mix(albedo, vec3(.046, .055, .022), e2.y * smoothstep(.42, .8, pf.g + (pm.a - .5) * .5) * (1. - rock) * .6);

// Rain darkens porous ground and leaves a sheen; banks and beaches stay damp by the water.
float shoreWet = smoothstep(.3, .02, above + (pf.r - .5) * .2) * step(.001, 1. - nm.w) * thawed, wet = max(uSky.x * (1. - canopy * .5), shoreWet);
float puddle = uSky.x * smoothstep(.965, .995, N.y) * smoothstep(.6, .7, texture(uPatch, P / 37.).b * .6 + ps.g * .25 + pf.g * .15 + trodden * .1 + tilled * .05) * (1. - turf * .6) * smoothstep(400., 60., dist);
albedo *= mix(1., mix(.68, .52, uSky.x), wet * mix(1., .6, rock));
shine = mix(shine, mix(.55, .4, rock), wet * .8);

// Snow lies where it is cold and not too steep, thins with height above the thaw line, and fills hollows first.
float white = clamp(max(e0.w * 1.25 * smoothstep(5., 0., now), smoothstep(-1., -8., now) * smoothstep(1., 5., lapse)) + uSky.y, 0., 1.4);
float lay = white * 1.5 - (pf.r * .45 + pm.g * .35) - max(0., steep - .1) * 2.6 - canopy * .28 - trodden * .3 - (1. - dry) * .4;
float snow = smoothstep(.02, .34, lay);
if (snow > .01) {
  vec4 d = det(${DETAIL.snow}, P / 17., dx / 17., dy / 17.);
  albedo = mix(albedo, vec3(.7, .745, .81) * mix(1., d.r * (.8 + hum.a * .4), .8), snow * mix(1., .72, canopy)); bump = mix(bump, vec3(d.g, 0., d.b) * .55 * tex + vec3(hum.g, 0., hum.b) * .3, snow); shine = mix(shine, .7, snow); gAO = mix(gAO, 1., snow * .4);
}
albedo = mix(albedo, vec3(.14, .135, .13), uSky.z * .85 * (1. - steep));

// Under water: silt, darker with depth. Far off, where the water mesh is too coarse for a river, the ground itself plays the water.
vec3 V = (cameraPosition - vW) / dist;
if (depth > 0.) {
  float deep = 1. - exp(-depth * .55);
  albedo = mix(albedo * mix(1., .7, smoothstep(0., .5, depth)), vec3(.012, .022, .02), deep);
  float play = smoothstep(500., 1100., dist) * smoothstep(.0, .25, depth);
  vec3 W = vec3(0., 1., 0.); float fr = .02 + .98 * pow(1. - max(dot(W, V), 0.), 5.);
  albedo = mix(albedo, vec3(.012, .024, .026), play); gGlow = skyColour(reflect(-V, W)) * fr * play; N = mix(N, W, play); bump *= 1. - play; shine = mix(shine, .16, play); gAO = mix(gAO, 1., play);
}
N = normalize(N + bump * flatten);
N = normalize(mix(N, vec3(0., 1., 0.), puddle));
if (puddle > 0.) { float fr = .02 + .98 * pow(1. - max(dot(N, V), 0.), 5.); gGlow += skyColour(reflect(-V, N)) * fr * puddle; shine = mix(shine, .08, puddle); albedo *= 1. - .45 * puddle; }
diffuseColor.rgb = albedo; gRough = clamp(shine, .05, 1.); gN = N;
`

const WATER = /* glsl */ `
vec2 P = vW.xz, dx = dFdx(P), dy = dFdy(P);
vec4 wt = nested(uWater, P, dx, dy);
float depth = depthOf(wt.r), dist = length(vW - cameraPosition);
if (depth <= .004) discard;
vec4 e1 = eco(P, 1), e2 = eco(P, 2);
float river = smoothstep(.1, .9, wt.a), lapse = (vW.y - (e2.w * 2. - 1.) * ${f(GROUND_RANGE)}) * ${f(0.0065 / V_SCALE)}, now = e1.y * 90. - 40. - lapse, mean = e1.z * 90. - 40. - lapse;
vec2 flow = (wt.gb * 2. - 1.004) * river; float speed = length(flow), wind = uSky.w, grain = max(length(dx), length(dy));
vec3 V = (cameraPosition - vW) / dist;

vec4 pf = texture(uPatch, P / 71. + uWind * uTime * .004), pm = texture(uPatch, P / 517.);
// Two copies of the ripples slide with the current and swap before they stretch; wind drives the open water.
vec2 slope = vec2(0.); float froth = 0.;
if (river > .02) {
  vec2 dir = flow / max(speed, 1e-3), side = vec2(-dir.y, dir.x);
  float t = uTime * .22, p0 = fract(t), p1 = fract(t + .5), m = abs(p0 * 2. - 1.);
  vec2 q = vec2(dot(P, dir) * .55, dot(P, side));
  mat2 rot = mat2(dir, side);
  vec2 uv0 = (q - vec2(p0 * 3.4, 0.)) / 11., uv1 = (q - vec2(p1 * 3.4, 0.)) / 11. + .37;
  vec2 gx = vec2(dot(dx, dir) * .55, dot(dx, side)) / 11., gy = vec2(dot(dy, dir) * .55, dot(dy, side)) / 11.;
  vec4 r = mix(det(${DETAIL.water}, uv0, gx, gy), det(${DETAIL.water}, uv1, gx, gy), m);
  slope += rot * r.gb * .24 * river / (1. + grain); froth = r.a;
}
if (river < .98) {
  vec2 wd = uWind, ws = vec2(-wd.y, wd.x); mat2 rot = mat2(wd, ws); vec2 q = vec2(dot(P, wd), dot(P, ws));
  vec2 gx = vec2(dot(dx, wd), dot(dx, ws)), gy = vec2(dot(dy, wd), dot(dy, ws));
  vec4 a = det(${DETAIL.water}, (q - vec2(uTime * 1.5, 0.)) / 13., gx / 13., gy / 13.);
  vec4 b = det(${DETAIL.water}, (mat2(.9, .43, -.43, .9) * q - vec2(uTime * 3.1, 0.)) / 47., gx / 47., gy / 47.);
  vec4 c = det(${DETAIL.water}, (mat2(.95, -.3, .3, .95) * q - vec2(uTime * 6.5, 0.)) / 211., gx / 211., gy / 211.);
  slope += rot * (a.gb * .34 / (1. + grain * 1.5) + b.gb * .45 / (1. + grain * .8) + c.gb * .3 / (1. + grain * .35)) * (.45 + pm.b * 1.1) * (.3 + wind * 1.1) * (1. - river) * smoothstep(0., 2.5, depth + .6); froth = mix(b.a * .6 + a.a * .4, froth, river);
}
if (uSky.x > .25) slope += (texture(uPatch, P * 1.9 + fract(uTime * 3.7) * 7.).rg - .5) * .35 * uSky.x * smoothstep(90., 20., dist);
vec3 N = normalize(vec3(slope.x, 1., slope.y));
// Looking along the surface, waves hide their far sides.
N = normalize(N + V * max(0., .04 - dot(N, V)));

float warm = smoothstep(14., 25., mean), clearness = mix(.32, .85, river * .8 + e2.y * .2);
vec3 shallow = mix(mix(vec3(.045, .105, .1), vec3(.045, .2, .185), warm), vec3(.075, .085, .05), river), deepC = mix(mix(vec3(.006, .026, .04), vec3(.005, .04, .062), warm), vec3(.018, .027, .02), river);
vec3 body = mix(shallow, deepC, 1. - exp(-depth * mix(.22, .5, river)));
float cosV = max(dot(N, V), 0.), fr = .02 + .98 * pow(1. - cosV, 5.) * (1. - .35 * smoothstep(1., 30., grain));
float seen = 1. - exp(-depth * clearness / max(.25, V.y));

// Foam: a lapping edge, lines of surf before the beach, and white horses in a strong wind.
float edge = depth + (pf.r - .5) * .35, surf = 0.;
if (river < .9) { float s = sin(depth * 5.5 + uTime * .85 + pf.g * 5.); surf = smoothstep(.55, 1., s) * smoothstep(1.7, .25, depth) * smoothstep(.42, .7, froth + pf.b * .25) * (.35 + wind); }
float foam = smoothstep(.2, .03, edge) * smoothstep(.3, .62, froth + .15) * .55 * (1. - river * .55) + surf * (1. - river);
foam += smoothstep(.72 - speed * .12, .95, froth) * smoothstep(.45, .95, speed) * river * .5;
foam += smoothstep(.6, 1.1, wind + uSky.x * .25) * smoothstep(.7, .86, froth * .75 + pf.r * .35) * (1. - river) * smoothstep(1.5, 5., depth) * .6;
foam = clamp(foam, 0., 1.) * (1. - smoothstep(.7, 6., grain) * .95);

// Ice over still water first; running water holds out longer.
float ice = smoothstep(0., .5, (-now - mix(1.4, 7., river)) * .22 + (pm.g - .5) * .5 + (.6 - min(depth, 6.) * .1) * .25) * step(now, -.4);
float crack = smoothstep(.035, .0, abs(pf.b - .5)) + smoothstep(.02, .0, abs(pm.r - .5));

float alpha = clamp(max(seen, fr), 0., 1.);
alpha = mix(max(alpha, foam * .9), .97, ice) * smoothstep(.0, .06, depth);
diffuseColor.rgb = mix(mix(body, vec3(.72, .76, .77), foam), mix(vec3(.5, .6, .66), vec3(.27, .38, .45), crack * .6) * (.85 + pf.r * .25), ice);
diffuseColor.a = alpha;
gRough = mix(mix(.07 + .1 * wind + .16 * smoothstep(.3, 12., grain), .85, foam), .38, ice);
N = normalize(mix(N, vec3(0., 1., 0.), ice * .92)); gN = N;
vec3 R = reflect(-V, N); R.y = abs(R.y);
gGlow = skyColour(R) * fr / max(alpha, .05) * (1. - foam) * mix(1., .55, ice);
gAO = 1.;
`

/** Flood water: brown, ruffled by the wind, with the drowned ground showing through where it is shallow. */
const FLOODED = /* glsl */ `
if (vDeep < .01) discard;
vec2 P = vW.xz, Q = mat2(.86, .51, -.51, .86) * P, dx = dFdx(P), dy = dFdy(P);
float dist = length(vW - cameraPosition), grain = max(length(dx), length(dy));
vec3 V = (cameraPosition - vW) / dist;
vec4 a = det(${DETAIL.water}, (P - uWind * uTime * .5) / 9., dx / 9., dy / 9.), b = det(${DETAIL.water}, (Q - uWind.yx * uTime * .3) / 31., dx / 31., dy / 31.);
vec3 N = normalize(vec3((a.g + b.g) * .16 / (1. + grain), 1., (a.b + b.b) * .16 / (1. + grain)));
float fr = .02 + .98 * pow(1. - max(dot(N, V), 0.), 5.), silt = texture(uPatch, P / 71. - uWind * uTime * .003).r;
diffuseColor.rgb = mix(vec3(.165, .118, .07), vec3(.115, .084, .05), silt);
diffuseColor.a = clamp(max(mix(.5, .95, smoothstep(0., .9, vDeep)), fr), 0., 1.) * smoothstep(.01, .12, vDeep) * smoothstep(1., .72, length(P - uFlood.xy) / uFlood.w);
gRough = .12; gN = N; gAO = 1.;
vec3 R = reflect(-V, N); R.y = abs(R.y);
gGlow = skyColour(R) * fr;
`
/** Laid out as a square of side 2 around the middle of the flood. */
const FLOODED_VERTEX = /* glsl */ `
vec2 at = uFlood.xy + position.xz * uFlood.w;
vec3 transformed = vec3(at.x, uFlood.z, at.y);
vDeep = uFlood.z - stage(at).x;
vW = transformed;`

/** Built-in lighting, fed with our own surface. `terrain` also gets the long shadows of hills. */
export function stageMaterial(kind: 'ground' | 'water' | 'flood', uniforms: StageUniforms, low: boolean): THREE.MeshStandardMaterial {
  const ground = kind === 'ground'
  const m = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0, transparent: !ground, dithering: true })
  if (low) m.defines = { ...m.defines, STAGE_LOW: 1 }
  m.customProgramCacheKey = () => `aeon-${kind}-${low}`
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uniforms, kind === 'flood' ? { uFlood: FLOOD } : {})
    const swap = (src: string, chunk: string, code: string): string => src.replace(`#include <${chunk}>`, code)
    let v = s.vertexShader.replace('#include <common>', `#include <common>\n${VERTEX_HEAD}\n${ground ? 'uniform vec4 uSun; varying float vShade;' : 'uniform float uTime; uniform vec4 uSky, uFlood; uniform vec2 uWind; varying float vDeep;'}`)
    v = swap(v, 'beginnormal_vertex', 'vec3 objectNormal = vec3(0., 1., 0.);')
    v = swap(v, 'begin_vertex', kind === 'flood' ? FLOODED_VERTEX : ground ? /* glsl */ `
vec2 at = stagePoint(), hw = stage(at);
vec3 transformed = vec3(at.x, hw.x, at.y);
float away = length(at - uEye.xy);
// Depth buffers are coarse far away: sink the bed so the water above it does not flicker.
if (hw.y > hw.x) transformed.y -= min(away * .004, 60.);
vShade = 1.;
if (uSun.w > .5) {
  float flatSun = length(uSun.xz), rise = uSun.y / max(flatSun, 1e-3), t = 45.; vec2 dir = uSun.xz / max(flatSun, 1e-3);
  for (int i = 0; i < SHADE_STEPS && rise < 1.6; i++) { t *= 1.5; float over = hw.x + 2. + rise * t - stage(at + dir * t).x; vShade = min(vShade, .5 + over / (t * .07 + 6.)); }
  vShade = clamp(vShade, 0., 1.);
}
vW = transformed;`.replace('SHADE_STEPS', low ? '8' : '13') : /* glsl */ `
vec2 at = stagePoint(), hw = stage(at);
float level = sheet(at, aPatch.z / 32., hw.x), deep = clamp((level - hw.x) * .4 - .4, 0., 1.);
float ph = dot(at, uWind), swell = sin(ph * .11 - uTime * .9) * .6 + sin(ph * .067 + at.x * .05 - uTime * .63) * .8;
vec3 transformed = vec3(at.x, level + swell * deep * .22 * uSky.w * step(length(at - uEye.xy), 1500.), at.y);
vW = transformed;`)
    let p = s.fragmentShader.replace('#include <common>', `#include <common>\n${FRAGMENT_HEAD}\n${ground ? 'uniform sampler2D uPlan; uniform vec4 uPlanRect; uniform vec3 uRock; uniform float uClear; uniform vec2 uWoods; varying float vShade;' : 'uniform vec2 uWind; uniform vec4 uFlood; varying float vDeep;'}`)
    p = p.replace('void main() {', 'void main() {\n  float gRough, gAO; vec3 gN, gGlow = vec3(0.);')
    p = swap(p, 'map_fragment', ground ? GROUND : kind === 'flood' ? FLOODED : WATER)
    p = swap(p, 'roughnessmap_fragment', 'float roughnessFactor = gRough;')
    p = swap(p, 'normal_fragment_begin', 'vec3 normal = normalize((viewMatrix * vec4(gN, 0.)).xyz); vec3 nonPerturbedNormal = normal;')
    p = swap(p, 'emissivemap_fragment', 'totalEmissiveRadiance += gGlow;')
    p = swap(p, 'aomap_fragment', 'reflectedLight.indirectDiffuse *= gAO; reflectedLight.directDiffuse *= mix(1., min(gAO, 1.), .35);')
    // Read the chunk now: the sky module may have extended it.
    let lights = THREE.ShaderChunk.lights_fragment_begin
    if (ground) for (const line of ['getSunLightInfo( sunLight, directLight );', 'getDirectionalLightInfo( directionalLight, directLight );']) lights = lights.replace(line, `${line}\n directLight.color *= vShade;`)
    p = swap(p, 'lights_fragment_begin', lights)
    p = p.replace('#include <opaque_fragment>', 'outgoingLight = airOver(outgoingLight, length(vViewPosition));\n#include <opaque_fragment>')
    s.vertexShader = v
    s.fragmentShader = p
  }
  return m
}
