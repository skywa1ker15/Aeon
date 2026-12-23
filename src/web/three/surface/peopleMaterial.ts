import * as THREE from 'three'
import { BONE, FEM_RANGE, JOINTS, MAT, PART } from './peopleBody.ts'
import { CLIP_NAMES, CLIP_ROWS, FRAMES } from './peopleClips.ts'

/** Texels per person: fixed looks, and what changes every frame. */
export const LOOK_TEXELS = 12
export const LIVE_TEXELS = 3

const num = (n: number): string => (Number.isInteger(n) ? `${n}.` : String(n))
const SHARED = /* glsl */ `
uniform highp sampler2D uLook;
vec4 look(int slot, int k) { return texelFetch(uLook, ivec2(k, slot), 0); }
float hash3(vec3 p) { p = fract(p * vec3(.1031, .1130, .1370)); p += dot(p, p.yzx + 33.33); return fract((p.x + p.y) * p.z); }
float noise3(vec3 p) {
  vec3 i = floor(p), f = p - i; f = f * f * (3. - 2. * f);
  return mix(mix(mix(hash3(i), hash3(i + vec3(1, 0, 0)), f.x), mix(hash3(i + vec3(0, 1, 0)), hash3(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hash3(i + vec3(0, 0, 1)), hash3(i + vec3(1, 0, 1)), f.x), mix(hash3(i + vec3(0, 1, 1)), hash3(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
/** Height of the hair's edge around the head: high over the brow, down before the ear, low at the nape. */
float hairline(vec3 b) {
  float a = atan(abs(b.x), b.z + .02);
  return 1.713 - .048 * smoothstep(.62, 1.05, a) - .052 * smoothstep(1.12, 1.36, a) * smoothstep(1.62, 1.42, a) - .078 * smoothstep(1.75, 2.35, a);
}
/** How far inside the upper garment a point of the modelling pose lies, in metres. Negative is bare. */
float topCover(vec3 b, float cut, float sleeve) {
  if (cut < .5) return -1.;
  float ax = abs(b.x), d;
  if (cut > 3.5 && cut < 4.5) d = 1.385 - b.y;
  else if (cut > 2.5 && cut < 3.5) d = (1.456 + .74 * b.x - b.y) * .8;
  else if (cut > 4.5) d = 1.528 - b.y;
  else {
    d = distance(b, vec3(0., 1.522, .004)) - .086;
    if (cut > 1.5 && b.z > 0.) d = min(d, (1.31 + ax * 2.3 - b.y) * .4);
  }
  d = min(d, 1.54 - b.y);
  return b.y > 1.33 || ax > .2 ? min(d, sleeve - ax) : d;
}
`

const VERTEX = /* glsl */ `
attribute vec4 aBone; attribute vec4 aWeight; attribute vec4 aInfo; attribute vec4 aFem; attribute float aSlot;
uniform highp sampler2D uAnim; uniform highp sampler2D uLive;
varying vec3 vBind; varying float vAo; flat varying ivec3 vCode;
${SHARED}
void pose(float clip, float phase, float w, inout vec4 r0, inout vec4 r1, inout vec4 r2) {
  float u = (phase * ${num(FRAMES)} + .5) / ${num(FRAMES + 1)};
  for (int i = 0; i < 4; i++) {
    float k = aWeight[i] * w;
    if (k <= 0.) continue;
    float v = (clip * ${num(CLIP_ROWS)} + aBone[i] * 3. + .5) / ${num(CLIP_ROWS * CLIP_NAMES.length)};
    r0 += k * texture(uAnim, vec2(u, v));
    r1 += k * texture(uAnim, vec2(u, v + ${(1 / (CLIP_ROWS * CLIP_NAMES.length)).toFixed(9)}));
    r2 += k * texture(uAnim, vec2(u, v + ${(2 / (CLIP_ROWS * CLIP_NAMES.length)).toFixed(9)}));
  }
}
/** Height of the pelvis and how upright it is, to tell sitting on the ground from lying and standing. */
vec2 seatOf(vec4 a, float blend) {
  float one = 1. / ${num(CLIP_ROWS * CLIP_NAMES.length)}, span = ${num(FRAMES)} / ${num(FRAMES + 1)}, half_ = .5 / ${num(FRAMES + 1)};
  vec4 r = mix(texture(uAnim, vec2(a.y * span + half_, (a.x * ${num(CLIP_ROWS)} + 1.5) * one)), texture(uAnim, vec2(a.w * span + half_, (a.z * ${num(CLIP_ROWS)} + 1.5) * one)), blend);
  return vec2(r.y * .96 + r.w, r.y);
}
/** A point of a robe spread over crossed legs: a around the body, len down the cloth from the waist. */
vec3 lapAt(float a, float len, float waist, float hem) {
  float ahead = smoothstep(-.35, .5, cos(a)), far = mix(.21, .39, max(ahead, abs(sin(a)) * .97)), raw = .145 + len * .6, spill = max(0., raw - far);
  float fold = sin(a * 9. + 1.) + .5 * sin(a * 14.), r = min(raw, far) + spill * .32 + .014 * fold * smoothstep(.25, .45, len);
  float y = mix(waist, .195, smoothstep(0., .13, len)) - .065 * smoothstep(.25, .43, r) - .035 * exp(-a * a * 5.) * smoothstep(.2, .36, r) - spill * .85 + .008 * fold * smoothstep(.15, .4, len) - .05 * smoothstep(hem - .1, hem, len);
  return vec3(sin(a) * r, max(y, .012), cos(a) * r + .03);
}
void lap(vec3 b, vec2 seat, float hem, float lift, inout vec3 p, inout vec3 n) {
  float on = (1. - smoothstep(.17, .3, seat.x)) * smoothstep(.6, .9, seat.y);
  if (on <= 0.) return;
  float len = max(0., 1.065 - b.y), a = atan(b.x, b.z + .012), waist = seat.x + .105;
  vec3 here = lapAt(a, len, waist, hem), n1 = normalize(cross(lapAt(a, len + .02, waist, hem) - here, lapAt(a + .06, len, waist, hem) - here) + vec3(0., 1e-6, 0.));
  p = mix(p, here + n1 * lift, on);
  n = normalize(mix(n, n1, on));
}
void figure(out vec3 p, out vec3 n) {
  int slot = int(aSlot + .5), part = int(aInfo.x + .5);
  vec4 wear = look(slot, 9), live2 = texelFetch(uLive, ivec2(2, slot), 0);
  int bits = part < 24 ? int(wear.x + .5) : int(live2.y + .5);
  vBind = position; vAo = aInfo.y / 255.; vCode = ivec3(slot, part, int(aInfo.z + .5));
  n = normal; p = vec3(0., -999., 0.);
  if (((bits >> (part < 24 ? part : part - 24)) & 1) == 0) return;
  vec4 fit = look(slot, 5), cut = look(slot, 6), form = look(slot, 7), size = look(slot, 8);
  p = position + aFem.xyz * ${num(FEM_RANGE)} * form.x;
  p += n * (aInfo.w / 255.) * form.y * (form.y > 0. ? .045 : .017);
  float ax = abs(position.x), y = position.y;
  if (part == 0) {
    // Close-fitting clothes are the body itself, swollen a little.
    if (ax < .25 && y < 1.06 && y > fit.z) {
      p += n * (.006 + .01 * cut.z);
      // Trousers hang as a tube from the thigh; hide leggings are wrapped closer.
      vec2 axis = vec2(sign(position.x) * .099, -.008), d = p.xz - axis;
      float r = length(d), tube = mix(.062, .083, smoothstep(.3, .85, y)) + (wear.w > .5 ? .008 : -.006);
      float hang = smoothstep(.86, .74, y);
      p.xz = axis + d * mix(1., max(r, tube) / max(r, 1e-4), hang);
      n = normalize(mix(n, vec3(d.x, .05 * r, d.y) / max(r, 1e-4), hang * .85));
    }
    if (y < fit.w && ax < .25) {
      p += n * (n.y < -.6 ? 0. : .0065);
      // A rounded toe cap instead of five toes.
      vec3 c = vec3(sign(position.x) * .106, .018, .1), size3 = vec3(.052, .036, .082), e = (p - c) / size3;
      float cap = smoothstep(.088, .118, position.z) * step(y, .07);
      vec3 q = c + e / max(length(e), 1e-3) * size3; q.y = max(q.y, 0.);
      p = mix(p, q, cap); n = normalize(mix(n, normalize(e / size3), cap)); vAo = mix(vAo, .95, cap);
    }
    #if LOD > 0
      if (topCover(position, cut.x, fit.y) > 0. && y > 1.) p += n * .015;
    #endif
    if (y > 1.54 && ax < .1) {
      float w = exp(-(ax * ax) / 5e-4 - pow(y - 1.613, 2.) / 7e-4) * smoothstep(.07, .095, position.z);
      p.x *= 1. + .3 * size.z * w; p.z -= .0055 * size.z * w;
      p.x *= 1. + .13 * size.w * smoothstep(1.64, 1.565, y);
      p.y += .007 * size.w * smoothstep(1.62, 1.54, y);
    }
  } else if (part == 1) p += n * .009 * cut.z;
  else if (part == 2 || part == 21) {
    float v = clamp((1. - y) / .95, 0., 1.), k = mix(1. - .3 * smoothstep(0., .6, v), 1., cut.y) + (part == 21 ? .04 : 0.) + .05 * max(0., form.y) - .045 * form.x * smoothstep(.95, 1.06, y);
    p.xz *= k;
  } else if (part == 3) p += n * ((wear.z + .003) * (.75 + .5 * noise3(position * 55.)) + .0015) * smoothstep(-.012, .02, y - hairline(position));
  else if (part == 4) p += n * wear.z * (.7 + .4 * noise3(position * 55.)) * smoothstep(1.3, 1.62, y);
  else if (part == 8) { float w = smoothstep(1.575, 1.535, y); p.y -= form.w * .15 * w; p.z -= form.w * .03 * w; }
  // Children keep a large head on a small body.
  float headW = 0.;
  for (int i = 0; i < 4; i++) if (abs(aBone[i] - ${num(BONE.head)}) < .5) headW += aWeight[i];
  vec3 pivot = vec3(${JOINTS[BONE.head]!.map(num).join(', ')});
  p = mix(p, pivot + (p - pivot) * form.z, headW);
  if (part == 18) p = pivot + (p - pivot) * .92;
  vec4 a = texelFetch(uLive, ivec2(1, slot), 0), r0 = vec4(0.), r1 = vec4(0.), r2 = vec4(0.);
  pose(a.x, a.y, 1. - live2.x, r0, r1, r2);
  if (live2.x > .001) pose(a.z, a.w, live2.x, r0, r1, r2);
  vec4 q = vec4(p, 1.);
  p = vec3(dot(r0, q), dot(r1, q), dot(r2, q));
  // Cloth between raised thighs sinks into the lap instead of standing like a lampshade.
  if (part == 2 || part == 21) p.y = max(.02, p.y - .34 * (1. - clamp(r1.y, 0., 1.)) * exp(-q.x * q.x / .008) * smoothstep(.98, .72, y));
  n = normalize(vec3(dot(r0.xyz, n), dot(r1.xyz, n), dot(r2.xyz, n)));
  if (part == 2 || part == 21) lap(position, seatOf(a, live2.x), 1.065 - fit.x, part == 21 ? .012 : 0., p, n);
  p *= vec3(size.x, size.y, size.x);
  vec4 where = texelFetch(uLive, ivec2(0, slot), 0);
  float c = cos(where.w), s = sin(where.w);
  p = vec3(c * p.x + s * p.z, p.y, c * p.z - s * p.x) + where.xyz;
  n = vec3(c * n.x + s * n.z, n.y, c * n.z - s * n.x);
}
`

/** Cuts garments to length. Shared by the colour and the shadow pass so that both agree. */
const TRIM = /* glsl */ `
varying vec3 vBind; varying float vAo; flat varying ivec3 vCode;
${SHARED}
struct Fit { float cover; float hem; bool skirt; bool clothTop; bool legs; bool boot; };
Fit trim(vec4 fit, vec4 cut, int wear, float fabric) {
  Fit f; vec3 b = vBind; int part = vCode.y;
  bool limbless = abs(b.x) < .25;
  f.skirt = ((wear >> 2) & 1) == 1;
  f.hem = fit.x + (fabric < .5 ? (noise3(b * 22.) - .5) * .06 : 0.);
  f.cover = topCover(b, cut.x, fit.y + (fabric < .5 ? (noise3(b.zyx * 25.) - .5) * .03 : 0.));
  f.clothTop = false; f.legs = false; f.boot = false;
  if (part == 1 && f.cover < 0.) discard;
  if (part == 2 && (b.y < f.hem || (cut.x > .5 && b.y > 1.063))) discard;
  if (part == 3 && b.y < hairline(b) + (noise3(b * vec3(420., 60., 420.)) - .5) * .009) discard;
  if (part == 0) {
    bool hidden = (f.cover > .014 && b.y > 1.045) || (f.skirt && limbless && b.y < 1.05 && b.y > f.hem + .09);
    #if LOD == 0
      if (hidden) discard;
    #else
      f.clothTop = f.cover > 0. && b.y > 1.03;
      if (hidden && !f.clothTop) discard;
    #endif
    f.legs = limbless && b.y < 1.07 && b.y > fit.z;
    f.boot = limbless && b.y < fit.w;
  }
  return f;
}
`

const FRAGMENT_DECL = /* glsl */ `
uniform float uTime; uniform float uWet; uniform float uSnow;
${TRIM}
float gLift = 0., gRough = .8, gMetal = 0., gSkin = 0., gBump = 0.;
vec3 gAlbedo = vec3(1.);
float soft(float d, float w) { return smoothstep(-w, w, d); }
float bell(float x) { return exp(-x * x); }

vec3 clothColor(vec3 base, vec3 accent, float pattern, float fabric, vec3 b, float edge, float seed) {
  bool arm = abs(b.x) > .22 && b.y > 1.3;
  // Coordinates that run along and around the cloth.
  float along = arm ? abs(b.x) : b.y, round = arm ? atan(b.y - 1.43, b.z + .02) * .055 : atan(b.x, b.z + .01) * .2;
  vec3 c = base * (.86 + .28 * noise3(b * 9. + seed * 40.));
  float w = max(fwidth(along), fwidth(round)) + 1e-4;
  if (fabric < .5) {
    // Hide: blotched, short fur.
    c = base * (.58 + .45 * noise3(b * vec3(26., 14., 26.) + seed * 90.) + .25 * noise3(b * 7. + seed * 13.) + .2 * noise3(b * vec3(95., 40., 95.)));
    #if LOD == 0
      gBump = (noise3(vec3(round * 420., along * 90., 3.)) - .5) * .0016 * (1. - smoothstep(.0008, .0026, w));
    #endif
    gRough = .95;
  } else {
    #if LOD == 0
      float weave = sin(along * 2100.) * sin(round * 2100.) * .0002 * (1. - smoothstep(.00025, .0007, w));
      float folds = (noise3(vec3(round * 34., along * 5., seed * 9.)) - .5) * .009 + (noise3(vec3(round * 17. + along * 6., along * 9. - round * 8., seed * 5.)) - .5) * .005;
      gBump = weave + folds * (fabric > 1.5 ? .6 : 1.);
    #endif
    gRough = fabric > 1.5 ? .72 : .88;
  }
  // The relief dies out where the coordinates start over: at the shoulder seam and down the back.
  if (b.y > 1.3) gBump *= smoothstep(0., .014, abs(abs(b.x) - .22));
  gBump *= arm ? smoothstep(0., .01, b.z < -.02 ? abs(b.y - 1.43) : 1.) : smoothstep(0., .014, b.z < 0. ? abs(b.x) : 1.);
  float band = 0.;
  if (pattern > .5 && pattern < 1.5) band = soft(edge - .012, w) * soft(.034 - edge, w);
  else if (pattern < 2.5) band = max(soft(edge - .010, w) * soft(.022 - edge, w), soft(edge - .034, w) * soft(.058 - edge, w));
  else if (pattern < 3.5) band = soft(sin(round * 95.) - .72, w * 95.) * .85;
  else if (pattern < 4.5) band = .5 * soft(sin(round * 70.) - .55, w * 70.) + .5 * soft(sin(along * 70.) - .55, w * 70.);
  else if (pattern < 5.5) band = soft(sin(along * 62.) - .5, w * 62.) * .9;
  else if (pattern < 6.5) { vec2 g = vec2(round, along) * 26.; band = soft(.24 - abs(fract(g.x) - .5) - abs(fract(g.y) - .5), w * 26.) * soft(.12 - edge, w); }
  if (pattern < .5) band = 0.;
  // All-over patterns stay close to the ground colour; only borders show the accent in full.
  c = mix(c, pattern > 2.5 ? mix(base, accent, .38) * .82 : accent * (.85 + .3 * noise3(b * 30.)), clamp(band, 0., 1.) * .85);
  // Cloth darkens where dust and sweat gather and in the turned edge.
  return c * mix(.72, 1., smoothstep(0., .008, edge));
}

vec3 face(vec3 skin, vec3 hairC, vec3 b, vec4 eye, float fem, float seed, float adult, float closed, float talk, float stubble) {
  float ax = abs(b.x), px = fwidth(b.y) + fwidth(b.x) + 1e-5, old = eye.w;
  vec3 c = skin;
  float front = smoothstep(.03, .06, b.z);
  // Blood close to the surface: cheeks, nose, ears, chin.
  c *= mix(vec3(1.), vec3(1.05, .9, .87), front * (.55 * bell((ax - .043) / .016) * bell((b.y - 1.612) / .016) + .5 * bell(ax / .012) * bell((b.y - 1.61) / .012)));
  c *= mix(vec3(1.), vec3(1.03, .92, .89), smoothstep(.074, .08, ax));
  c *= 1. - .2 * front * bell((ax - .028) / .016) * bell((b.y - 1.634) / .006) * (.45 + old);
  c = mix(c, mix(skin, hairC, .5) * .8, stubble * smoothstep(1.6, 1.575, b.y + ax * .15) * smoothstep(1.51, 1.54, b.y) * smoothstep(-.03, .02, b.z));
  // Lips.
  float mx = ax / .0245, m = 1. - mx * mx, my = b.y - 1.5797;
  float up = .0066 * m * (1. - .28 * bell(ax / .0045)), lo = -.0088 * m;
  float lips = m > 0. ? soft(up - my, px) * soft(my - lo, px) * front : 0.;
  c = mix(c, skin * mix(vec3(.88, .62, .58), vec3(.95, .5, .5), fem * adult), lips * .85);
  float gape = talk * .0042 * m;
  if (m > -.1) c = mix(c, skin * vec3(.16, .07, .06), front * soft(.0007 + gape - abs(my + gape * .5), px * .7) * smoothstep(-.1, .1, m) * .9);
  // Nostrils.
  c *= 1. - .72 * front * (1. - smoothstep(.55, 1.25, length(vec2((ax - .0064) / .0036, (b.y - 1.6032) / .0026)))) ;
  // Eyes: lids open and close over a painted eyeball.
  vec2 e = vec2(ax - .0318, b.y - 1.6472 - (ax - .0318) * .07);
  float u = e.x / .0148, lid = max(0., 1. - u * u), open = 1. - closed;
  float hi = .0058 * pow(lid, .7) * open - .0022 * closed * lid, lw = -.0044 * lid;
  float inEye = lid > 0. ? soft(hi - e.y, px * .7) * soft(e.y - lw, px * .7) * front : 0.;
  vec2 gaze = vec2(sin(floor(uTime * .45 + seed * 17.) * 12.9) * .0019, sin(floor(uTime * .45 + seed * 17.) * 7.7) * .0009);
  float r = length(vec2(b.x - sign(b.x) * .0318 - gaze.x, e.y - gaze.y - .0006));
  vec3 ball = mix(vec3(.60, .565, .53), vec3(.50, .37, .33), smoothstep(.6, 1., abs(u)));
  vec3 iris = eye.rgb * (.4 + .6 * smoothstep(.0022, .0052, r)) * (1. - .6 * smoothstep(.0052, .0067, r));
  ball = mix(ball, iris, soft(.0067 - r, px * .5));
  ball = mix(ball, vec3(.012), soft(.0026 - r, px * .5));
  ball += .5 * (1. - smoothstep(.0007, .0016 + px * .3, length(vec2(b.x - sign(b.x) * .0318 - gaze.x + .0019, e.y - gaze.y - .0024))));
  ball *= .62 + .38 * smoothstep(0., .0042, hi - e.y);
  c = mix(c, ball, inEye);
  gRough = mix(gRough, .12, inEye); gSkin *= 1. - inEye;
  if (abs(u) < 1.18 && front > .5) {
    float edge = abs(e.y - (lid > 0. ? hi : 0.));
    c = mix(c, vec3(.05, .03, .025), (1. - smoothstep(.0006, .0016 + fem * adult * .0008 + px * .5, edge)) * smoothstep(1.18, .85, abs(u)) * .85);
    c = mix(c, skin * vec3(.6, .42, .38), (1. - smoothstep(.0004, .0014 + px * .5, abs(e.y - lw))) * smoothstep(1.05, .8, abs(u)) * .45);
    c = mix(c, skin * vec3(.62, .48, .44), (1. - smoothstep(.0005, .0018 + px * .5, abs(e.y - .0094 * sqrt(max(0., 1.1 - u * u * .8))))) * .5 * smoothstep(1.15, .7, abs(u)));
  }
  // Brows: hairs along an arch.
  float t = clamp((ax - .0105) / .043, 0., 1.), by = 1.6638 + .0062 * sin(t * 2.5) - .0022 * t, thick = mix(.0036, .0014, t) * mix(1.15, .8, fem) * (.55 + .45 * adult);
  float brow = front * soft(thick - abs(b.y - by), px * .8 + .0007) * smoothstep(.0085, .0125, ax) * smoothstep(.057, .05, ax);
  c = mix(c, hairC * .55, brow * (.55 + .4 * noise3(vec3(b.x * 900., b.y * 500. + b.x * 500., 2.))));
  // Age: folds beside the nose, forehead lines, crow's feet, spots.
  if (old > .02) {
    float lines = bell((ax - .021 - (1.603 - b.y) * .45) / .0017) * smoothstep(1.612, 1.603, b.y) * smoothstep(1.578, 1.59, b.y);
    lines += .7 * pow(.5 + .5 * sin(b.y * 820. + sin(b.x * 60.) * .8), 8.) * smoothstep(1.683, 1.69, b.y) * smoothstep(1.718, 1.708, b.y) * smoothstep(.055, .03, ax);
    lines += .6 * pow(.5 + .5 * sin((e.y - e.x * .2) * 1500.), 6.) * smoothstep(.0155, .018, e.x) * smoothstep(.03, .022, e.x) * smoothstep(.011, .006, abs(e.y));
    c *= 1. - .34 * old * front * clamp(lines, 0., 1.);
    c = mix(c, c * vec3(.8, .68, .6), old * .5 * smoothstep(.7, .85, noise3(b * 130.)));
  }
  return c;
}

void shadeFigure() {
  int slot = vCode.x, part = vCode.y, mat = vCode.z;
  vec3 b = vBind;
  vec4 s0 = look(slot, 0), s5 = look(slot, 5), s6 = look(slot, 6), s9 = look(slot, 9);
  float seed = s0.w, fabric = s9.w;
  Fit f = trim(s5, s6, int(s9.x + .5), fabric);
  vec3 skin = s0.rgb, c = vec3(1.);
  if (mat == ${MAT.skin}) {
    if (f.legs || f.boot || f.clothTop) {
      vec4 leg = look(slot, 10);
      if (f.boot) {
        // Shoes: an upper with a darker sole, seam and top edge.
        c = leg.w > .5 ? vec3(.075, .058, .045) : vec3(.23, .145, .085) * (.8 + .4 * noise3(b * 40. + seed * 9.));
        c *= b.y < .014 ? .45 : 1.; c *= smoothstep(0., .006, s5.w - b.y) * .4 + .6; gRough = .62;
      } else if (f.clothTop) c = clothColor(look(slot, 2).rgb, look(slot, 3).rgb, look(slot, 2).w, fabric, b, min(f.cover, 1.), seed);
      else { gLift = .7; c = clothColor(leg.rgb, look(slot, 3).rgb, 0., fabric, b, b.y - s5.z, seed + .3); }
    } else {
      vec4 s1 = look(slot, 1), s4 = look(slot, 4), s7 = look(slot, 7), live = texelFetch(uLiveF, ivec2(2, slot), 0);
      gRough = .58; gSkin = 1.;
      c = skin * (.93 + .14 * noise3(b * 38. + seed * 77.));
      c *= mix(vec3(1.), vec3(1.05, .84, .8), smoothstep(.77, .8, abs(b.x)) * .5 + smoothstep(.05, .02, b.y) * .4);
      // The palm is paler than the back of the hand.
      if (abs(b.x) > .72 && gl_FrontFacing) c = mix(c, min(c * 1.25 + vec3(.07, .035, .025), vec3(.86)), smoothstep(1.43, 1.421, b.y) * .55);
      if (b.y > 1.52 && abs(b.x) < .1) {
        #if LOD < 2
          float blink = step(.965, fract(uTime * .21 + seed * 7.3)) ;
          c = face(c, s1.rgb, b, s4, s7.x, seed, step(1.12, 2.24 - s7.z), max(live.z, blink * .95), live.w * (.4 + .6 * abs(sin(uTime * 9. + seed * 30.))), look(slot, 11).x);
        #else
          c = mix(c, skin * .35, step(.052, b.z) * bell((abs(b.x) - .032) / .016) * bell((b.y - 1.65) / .012) * .7);
        #endif
        // Scalp under and between the hair.
        float scalp = smoothstep(-.006, .005, b.y - hairline(b) + (noise3(b * 260.) - .5) * .008) * look(slot, 11).y;
        c = mix(c, s1.rgb * .8, scalp); gRough = mix(gRough, .7, scalp); gSkin *= 1. - scalp;
      } else if (abs(b.x) > .78) {
        #if LOD == 0
          // Fingernails.
          float nail = smoothstep(.0035, .001, abs(b.y - 1.4265)) * smoothstep(.852, .856, abs(b.x));
          c = mix(c, c * 1.08 + vec3(.05, .025, .025), nail * .5);
        #endif
      }
      // Sandal straps for those with a sole but no boot.
      if (s5.w < 0. && b.y < .1 && abs(b.x) < .25) {
        float strap = max(soft(.007 - abs(b.z - .075 + (b.y - .03) * .4), .001), soft(.007 - abs(b.y - .083), .001));
        strap = max(strap, soft(.007 - b.y, .001));
        c = mix(c, vec3(.2, .12, .07), strap);
      }
    }
  } else if (mat == ${MAT.cloth}) {
    vec4 s2 = look(slot, 2), s3 = look(slot, 3);
    float edge = part == ${PART.skirt} ? b.y - f.hem : f.cover;
    c = clothColor(s2.rgb, s3.rgb, s2.w, fabric, b, edge, seed);
    if (s6.w > .001 && b.y < 1.2) gBump *= smoothstep(0., .012, max(1.034 - b.y, b.y - 1.078));
    if (fabric > 1.5 && part == ${PART.top} && b.z > 0. && s6.x > .5) { float w = fwidth(b.x) + 1e-4; c *= 1. - .35 * soft(.0012 - abs(b.x - .008), w); }
    if (b.y < 1.078 && b.y > 1.034 && s6.w > .001) {
      // Belt or sash.
      c = s6.w > .6 ? s3.rgb * (.85 + .3 * noise3(b * vec3(60., 160., 60.))) : vec3(.19, .115, .065) * (.8 + .4 * noise3(b * 50.));
      c *= smoothstep(0., .006, min(b.y - 1.034, 1.078 - b.y)) * .55 + .45; gRough = .7; gBump = 0.;
    }
  } else if (mat == ${MAT.hair}) {
    vec4 s1 = look(slot, 1);
    #if LOD == 0
      float fine = 1. - smoothstep(.0008, .004, fwidth(b.y) + fwidth(b.x));
      float swirl = s1.w > .66 ? noise3(b * 240.) : noise3(vec3(atan(b.x, b.z + .02) * 38. + b.y * 9. * s1.w, b.y * (9. + 60. * s1.w), 1.) * vec3(2.4, 1., 1.));
      swirl = mix(.5, swirl, .25 + .75 * fine);
      c = s1.rgb * (.55 + .85 * swirl); gBump = swirl * (s1.w > .66 ? .0028 : .0014) * fine;
      float tip = part == ${PART.hair} ? 0. : (noise3(vec3(b.x * 300., 1., b.z * 300.)) - .5) * .05;
      if (part == ${PART.longHair} && b.y < s9.y + tip) discard;
      if (part == ${PART.beard} && noise3(b * 520.) < .55 * smoothstep(.012, -.004, 1.606 - b.y)) discard;
    #else
      c = s1.rgb * (.7 + .5 * noise3(b * 60.));
      if (part == ${PART.longHair} && b.y < s9.y) discard;
    #endif
    gRough = .52;
  } else if (mat == ${MAT.leather}) { c = vec3(.21, .125, .07) * (.7 + .6 * noise3(b * 45. + seed * 9.)); gRough = .68; }
  else if (mat == ${MAT.wood}) { c = vec3(.27, .175, .1) * (.65 + .7 * noise3(vec3(b.x * 160., b.y * 9., b.z * 160.) + seed * 30.)); gRough = .75; }
  else if (mat == ${MAT.metal}) {
    float kind = look(slot, 3).w;
    c = kind < .5 ? vec3(.2, .19, .18) * (.6 + .8 * noise3(b * 70.)) : kind < 1.5 ? vec3(.62, .3, .17) : kind < 2.5 ? vec3(.56, .38, .17) : vec3(.42, .42, .43);
    gMetal = kind < .5 ? 0. : .85; gRough = kind < .5 ? .8 : .36 + .2 * noise3(b * 60.);
  } else if (mat == ${MAT.straw}) {
    float weave = sin(b.y * 420.) * sin(atan(b.x, b.z) * 44.);
    c = vec3(.5, .37, .19) * (.72 + .22 * weave + .3 * noise3(b * 60.)); gBump = weave * .0012; gRough = .92;
  } else if (mat == ${MAT.clay}) { c = vec3(.42, .22, .13) * (.8 + .35 * noise3(b * 26.)); c = mix(c, vec3(.12, .07, .05), soft(.012 - abs(b.y - .19), .002) * .8); gRough = .85; }
  else if (mat == ${MAT.paper}) { c = vec3(.66, .59, .45); gRough = .9; }
  else if (mat == ${MAT.accent}) { c = clothColor(look(slot, 3).rgb, look(slot, 2).rgb, 0., max(fabric, 1.), b, 1., seed); }
  else if (mat == ${MAT.fur}) {
    float h = mix(.5, noise3(b * vec3(210., 90., 210.)), 1. - .8 * smoothstep(.001, .004, fwidth(b.y) + fwidth(b.x)));
    c = mix(look(slot, 2).rgb * .75, vec3(.4, .34, .27), part == ${PART.hood} ? smoothstep(.055, .08, b.z + (1.626 - b.y) * .1) : .8) * (.55 + .8 * h); gBump = h * .003; gRough = 1.;
  } else if (mat == ${MAT.gold}) { c = s6.w > .6 ? vec3(.78, .52, .18) : vec3(.6, .56, .48); gMetal = s6.w > .6 ? .9 : 0.; gRough = .36; }
  else if (mat == ${MAT.swaddle}) { c = mix(look(slot, 2).rgb, vec3(.55, .48, .38), .5) * (.7 + .5 * noise3(b * vec3(18., 50., 18.))); gBump = noise3(b * vec3(18., 60., 18.)) * .006; gRough = .92; }
  else if (mat == ${MAT.babySkin}) {
    // Infants sleep against the back of the one who carries them.
    c = skin; gSkin = 1.; gRough = .6;
    c = mix(c, look(slot, 1).rgb, smoothstep(1.47, 1.482, b.y + .35 * (b.z + .198) + (noise3(b * 200.) - .5) * .012) * .8);
  }
  float ao = mix(vAo, 1., gLift);
  if (!gl_FrontFacing) ao *= .45;
  c *= mix(vec3(ao), vec3(1.), gSkin * .2 * vec3(1., .6, .5) * (1. - ao)) ;
  gRough = mix(gRough, gRough * .55, uWet * (1. - gSkin * .3));
  gAlbedo = c * (1. - .32 * uWet * (1. - gSkin));
}
`
const FRAGMENT_NORMAL = /* glsl */ `
#if LOD == 0
if (gBump != 0.) {
  vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition), r1 = cross(sy, normal), r2 = cross(normal, sx);
  float det = dot(sx, r1);
  vec3 g = sign(det) * (dFdx(gBump) * r1 + dFdy(gBump) * r2);
  // Slopes are kept gentle, and a jump between two seams of the pattern is no slope at all.
  float slope = length(g) / max(abs(det), 1e-12);
  if (slope < 4.) normal = normalize(abs(det) * normal - g * min(1., 1. / max(slope, 1e-6)));
}
#endif
if (uSnow > 0. && vCode.y < 24) {
  float up = (vec4(normal, 0.) * viewMatrix).y;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.86, .89, .93), uSnow * smoothstep(.55, .85, up + noise3(vBind * 60.) * .3 - .15) * (1. - gSkin));
}
`
/** Light that has travelled through skin reddens the edge of shadow. */
const FRAGMENT_SKIN = /* glsl */ `
// The sky lights the world with a SunLight; a plain directional light stands in for it on the workbench.
#if NUM_SUN_LIGHTS > 0
  #define KEY_LIGHT sunLights[0]
#elif NUM_DIR_LIGHTS > 0
  #define KEY_LIGHT directionalLights[0]
#endif
#ifdef KEY_LIGHT
if (gSkin > 0.) {
  float nl = dot(normal, KEY_LIGHT.direction);
  reflectedLight.directDiffuse += gSkin * KEY_LIGHT.color * gAlbedo * vec3(.075, .028, .018) * smoothstep(-.35, .08, nl) * smoothstep(.6, .1, nl) * RECIPROCAL_PI * 2.;
}
#endif
`

export interface FigureUniforms { uAnim: { value: THREE.Texture }; uLook: { value: THREE.Texture }; uLive: { value: THREE.Texture }; uTime: { value: number }; uWet: { value: number }; uSnow: { value: number } }

/** Colour and shadow materials for one level of detail. All levels share the same uniforms. */
export function figureMaterials(lod: 0 | 1 | 2, uniforms: FigureUniforms): { surface: THREE.MeshStandardMaterial; depth: THREE.MeshDepthMaterial } {
  const surface = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide })
  surface.defines = { ...surface.defines, LOD: lod }
  const liveInFragment = (s: string): string => s.replaceAll('uLiveF', 'uLive')
  const need = (src: string, chunk: string, by: string): string => { if (!src.includes(chunk)) throw new Error(`people shader: ${chunk} is missing`); return src.replace(chunk, by) }
  surface.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms)
    let v = need(sh.vertexShader, '#include <common>', `#include <common>\n${VERTEX}`)
    v = need(v, '#include <beginnormal_vertex>', 'vec3 figureP, objectNormal; figure(figureP, objectNormal);')
    sh.vertexShader = need(v, '#include <begin_vertex>', 'vec3 transformed = figureP;')
    let f = need(sh.fragmentShader, '#include <common>', `#include <common>\nuniform highp sampler2D uLive;\n${liveInFragment(FRAGMENT_DECL)}`)
    f = need(f, '#include <color_fragment>', 'shadeFigure(); diffuseColor.rgb = gAlbedo;')
    f = need(f, '#include <roughnessmap_fragment>', 'float roughnessFactor = gRough;')
    f = need(f, '#include <metalnessmap_fragment>', 'float metalnessFactor = gMetal;')
    f = need(f, '#include <normal_fragment_maps>', FRAGMENT_NORMAL)
    sh.fragmentShader = need(f, '#include <lights_fragment_end>', `#include <lights_fragment_end>\n${FRAGMENT_SKIN}`)
  }
  surface.customProgramCacheKey = () => `aeon-people-${lod}`
  const depth = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide })
  depth.defines = { LOD: lod }
  depth.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms)
    const v = need(sh.vertexShader, '#include <common>', `#include <common>\n${VERTEX}`)
    sh.vertexShader = need(v, '#include <begin_vertex>', 'vec3 transformed, figureN; figure(transformed, figureN);')
    const f = need(sh.fragmentShader, '#include <common>', `#include <common>\n${TRIM}`)
    sh.fragmentShader = need(f, '#include <map_fragment>', 'vec4 wearBits = look(vCode.x, 9); trim(look(vCode.x, 5), look(vCode.x, 6), int(wearBits.x + .5), wearBits.w);')
  }
  depth.customProgramCacheKey = () => `aeon-people-depth-${lod}`
  return { surface, depth }
}
