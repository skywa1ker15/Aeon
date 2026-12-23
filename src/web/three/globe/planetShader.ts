/** Shaders of the globe surface: land, water, ice, crops and sunlight, all shaded per pixel from the baked cube maps. */
import * as THREE from 'three'
import { GLSL_PATCH } from './planetChunks.ts'
import { GLSL_NOISE } from './planetNoise.ts'

/** One object shared by reference between the planet, river and light materials. */
export function createPlanetUniforms() {
  const cube = (): { value: THREE.CubeTexture | null } => ({ value: null })
  return {
    uSun: { value: new THREE.Vector3(1, 0, 0) }, uSunColor: { value: new THREE.Color(1, 1, 1) }, uTime: { value: 0 },
    uSeed: { value: new THREE.Vector3() }, uSpacing: { value: 0.02 },
    tNoise: { value: null as THREE.Data3DTexture | null },
    tForm: cube(), tSlope: cube(), tGroundA: cube(), tGroundB: cube(), tLifeA: cube(), tLifeB: cube(), tTint: cube(),
    /** Crossfade from the A maps to the B maps. */
    uMix: { value: 0 },
    /** Strength of the climate overlay, and how much of it applies to water. */
    uTint: { value: 0 }, uTintSea: { value: 0 },
    /** Drawing size in pixels. */
    uView: { value: new THREE.Vector2(1, 1) },
  }
}
export type PlanetUniforms = ReturnType<typeof createPlanetUniforms>

/** Sunlight through the air and light from the sky at a place where the sun stands `mu` (sine) above the horizon. */
export const GLSL_LIGHT = /* glsl */ `
uniform vec3 uSun, uSunColor;
vec3 sunlight(float mu) {
  vec3 through = exp(-vec3(0.040, 0.092, 0.200) / (max(mu, 0.0) + 0.055));
  return 1.05 * uSunColor * through * smoothstep(-0.02, 0.06, mu);
}
vec3 skylight(float mu) {
  float band = (mu + 0.015) / 0.075;
  return vec3(0.055, 0.085, 0.150) * smoothstep(-0.18, 0.40, mu) + vec3(0.050, 0.024, 0.016) * exp(-band * band) + vec3(0.0050, 0.0072, 0.0125);
}`

/** Three's own output steps: they do nothing inside a composer and convert when drawing straight to the screen. */
const GLSL_OUTPUT = /* glsl */ `
#include <tonemapping_fragment>
#include <colorspace_fragment>`

const PLANET_VERTEX = /* glsl */ `
uniform samplerCube tForm;
varying vec3 vDir, vWorld;
${GLSL_PATCH}
void main() {
  vDir = patchDirection();
  vWorld = vDir * (1.0 + textureLod(tForm, vDir, 0.0).r - patchDrop());
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}`

const PLANET_FRAGMENT = /* glsl */ `
uniform samplerCube tForm, tSlope, tGroundA, tGroundB, tLifeA, tLifeB, tTint;
uniform float uTime, uMix, uTint, uTintSea, uSpacing; uniform vec3 uSeed;
varying vec3 vDir, vWorld;
${GLSL_NOISE}
${GLSL_LIGHT}
float luma(vec3 c) { return dot(c, vec3(0.27, 0.65, 0.08)); }
float hash(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
/** Turns a cover share 0..1 into patches: noise t (about -1..1) decides which spots are covered first. */
float patches(float share, float t, float soft) { return smoothstep(0.5 - soft, 0.5 + soft, share + t * min(1.0, 5.0 * share * (1.0 - share))); }

/** Long soft shadows of mountains when the sun is low. */
float shadowOf(vec3 n, float height, float mu) {
#if SHADOWS
  if (mu > 0.55 || mu < -0.05) return 1.0;
  float shade = 1.0; vec3 from = n * (1.0 + height + 0.0002);
  for (int i = 0; i < 7; i++) {
    float t = 0.0022 * pow(1.62, float(i)); vec3 q = from + uSun * t; float r = length(q);
    shade = min(shade, 0.5 + 14.0 * (r - 1.0 - textureLod(tForm, q, 0.0).r) / t);
  }
  return mix(1.0, clamp(shade, 0.0, 1.0), 0.85);
#else
  return 1.0;
#endif
}

void main() {
  vec3 n = normalize(vDir), V = normalize(cameraPosition - vWorld);
  float px = length(fwidth(n));
  // Four octaves of detail, each turned so the noise tile never repeats visibly. Slopes turn back with "* TURN".
  vec3 p1 = TURN * n, p2 = TURN * p1, p3 = TURN * p2;
  vec4 a = noise(n * (0.50 / uSpacing) + uSeed), b = noise(p1 * 78.0 + uSeed), c = noise(p2 * 215.0 + uSeed), d = noise(p3 * 600.0 + uSeed);
#if FINE
  vec4 e = noise(p3 * 1700.0 + uSeed.zxy), f = noise(p2 * 5200.0 + uSeed.zxy);
#else
  vec4 e = vec4(0.0), f = vec4(0.0);
#endif
  vec3 gb = b.yzw * TURN, gc = c.yzw * TURN * TURN, gd = d.yzw * TURN * TURN * TURN, ge = e.yzw * TURN * TURN * TURN + f.yzw * TURN * TURN * 0.8;
  float grain = b.x * 0.42 + c.x * 0.38 + d.x * 0.34 + e.x * 0.32 + f.x * 0.28;

  vec4 form = texture(tForm, n), slope = texture(tSlope, n);
  // Ground values are looked up slightly off the true spot, which frays every border between cells.
  vec3 q = n + uSpacing * (a.yzw * 0.80 + gb * 0.55 + gc * 0.25);
  vec4 ground = texture(tGroundA, q), life = texture(tLifeA, q);
#if FADE
  if (uMix > 0.0) { ground = mix(ground, texture(tGroundB, q), uMix); life = mix(life, texture(tLifeB, q), uMix); }
#endif
  ground = max(ground, 0.0);
  float rugged = clamp(slope.a, 0.0, 1.0), ridge = form.b, warmth = life.b;
  float shore = form.g + (c.x * 0.18 + d.x * 0.095 + e.x * 0.05 + f.x * 0.02) * (1.0 - 0.8 * smoothstep(0.12, 0.4, abs(form.g)));
  float soft = max(fwidth(shore) * 0.75, 1e-5), land = smoothstep(-soft, soft, shore);

  float mu = dot(n, uSun);
  vec3 sun = sunlight(mu), sky = skylight(mu), color = vec3(0.0);
  vec4 tint = uTint > 0.0 ? texture(tTint, q) : vec4(0.0);

  if (land > 0.0) {
    vec3 g = slope.rgb * 1.7 + (gb * 0.17 + gc * 0.17 + gd * 0.15 + ge * 0.12) * (0.24 + 1.05 * rugged) * smoothstep(0.0, 0.12, shore);
    g -= n * dot(g, n);
    // Steep faces are eased so that exaggerated relief does not fall into black.
    g /= 1.0 + 0.45 * length(g);
    vec3 N = normalize(n - g);
    float steep = length(g), bright = luma(ground.rgb);
    vec3 albedo = ground.rgb * (1.0 + 0.42 * grain + 0.16 * a.x) * mix(vec3(1.0), vec3(1.10, 0.99, 0.84), 0.5 * c.x + 0.4 * b.x);
    // Bare rock on steep faces, pale gravel and moist ground in the valleys.
    float rock = smoothstep(0.28, 0.78, steep + 0.25 * grain) * (0.35 + 0.65 * rugged);
    albedo = mix(albedo, mix(vec3(bright), vec3(0.165, 0.145, 0.125), 0.6) * (1.0 + 0.5 * grain), rock * 0.75);
    // High country is thin and grey-brown.
    albedo = mix(albedo, vec3(0.170, 0.142, 0.112) * (1.0 + 0.6 * grain), 0.6 * smoothstep(0.009, 0.020, form.r + 0.003 * grain));
    albedo *= 1.0 + 0.20 * clamp(ridge, -1.0, 1.0) * rugged;

    // Forest gathers in patches, prefers valleys and leaves steep rock bare.
    float trees = patches(clamp(life.r, 0.0, 1.0) * 1.06, grain * 0.95 + a.x * 0.30 - 0.22 * ridge * rugged - 0.4 * rock, 0.34);
    vec3 leaf = mix(vec3(0.0175, 0.0345, 0.0165), vec3(0.0300, 0.0560, 0.0160), smoothstep(2.0, 13.0, warmth));
    leaf = mix(leaf, vec3(0.0140, 0.0480, 0.0110), smoothstep(18.0, 26.0, warmth));
    leaf = mix(leaf, vec3(0.0700, 0.0470, 0.0220), 0.40 * (1.0 - smoothstep(3.0, 9.0, warmth)) * smoothstep(-8.0, 0.0, warmth));
    albedo = mix(albedo, leaf * (1.0 + 0.7 * grain + 0.45 * (e.x + f.x)), trees * 0.90);

    // Fields: a slanted lattice cut by the globe gives irregular plots.
    if (life.g > 0.004) {
      vec3 plot = p2 * vec3(1300.0, 850.0, 1050.0) + gb * 1.6; float kind = hash(floor(plot)), near = 1.0 - smoothstep(0.25, 0.7, px * 1150.0);
      vec3 crop = kind < 0.45 ? vec3(0.078, 0.112, 0.034) : kind < 0.75 ? vec3(0.205, 0.172, 0.080) : vec3(0.138, 0.104, 0.062);
      crop = mix(vec3(0.130, 0.132, 0.054), crop * (0.85 + 0.3 * hash(floor(plot) + 7.0)), near);
      float field = patches(clamp(life.g, 0.0, 1.0), b.x * 0.38 + c.x * 0.42 + (kind - 0.5) * 0.16 * near - rock, 0.16);
      albedo = mix(albedo, crop * (1.0 + 0.35 * grain), field * 0.80);
    }
    // Pale beaches along warm, gentle shores.
    albedo = mix(albedo, vec3(0.40, 0.335, 0.225), 0.5 * smoothstep(-0.1, 0.4, a.x + b.x) * (1.0 - smoothstep(0.0, 0.06, shore)) * smoothstep(4.0, 16.0, warmth) * (1.0 - smoothstep(0.1, 0.35, rugged)));

    float snow = patches(ground.a, 0.42 * ridge * (0.3 + rugged) + 0.40 * grain - 0.45 * smoothstep(0.5, 1.3, steep), 0.2);
    snow *= 1.0 - 0.42 * trees;
    albedo = mix(albedo, vec3(0.80, 0.835, 0.875) * (1.0 + 0.06 * grain), snow);

    float veil = tint.a * uTint * 0.88;
    albedo = mix(albedo, tint.rgb * (0.94 + 0.16 * grain), veil);
    // A little sunlight reaches shaded slopes by way of the ground around them.
    float facing = 0.86 * max(dot(N, uSun), 0.0) * (sun.r > 0.0 ? shadowOf(n, form.r, mu) : 1.0) + 0.14 * max(mu, 0.0);
    color = albedo * (sun * facing + sky * (0.92 + 0.22 * clamp(ridge, -1.0, 1.0) * rugged) * (0.75 + 0.25 * dot(N, n)) * 3.0) + tint.rgb * veil * 0.030;
  }
  if (land < 1.0) {
    float km = form.a * (1.0 + 0.25 * b.x) + max(-shore, 0.0) * 0.012, warm = smoothstep(4.0, 24.0, warmth);
    // Light that reaches the bottom and returns: red goes first, blue last. Cold water is murkier.
    vec3 lit = exp(-km * mix(vec3(90.0, 38.0, 34.0), vec3(75.0, 21.0, 16.0), warm));
    vec3 body = mix(vec3(0.0050, 0.0165, 0.0300), vec3(0.0030, 0.0150, 0.0400), warm) * (1.0 + 0.18 * a.x + 0.10 * b.x);
    body += mix(vec3(0.0050, 0.0170, 0.0190), vec3(0.0030, 0.0200, 0.0270), warm) * exp(-km * 5.0);
    vec3 albedo = body + lit * mix(vec3(0.070, 0.085, 0.070), vec3(0.17, 0.20, 0.155), warm) * (1.0 + 0.3 * grain);
    // Two crossing wave trains; explicit gradients because this is a branch.
    vec3 w1 = p1 * 1500.0 + vec3(0.11, 0.07, -0.09) * uTime, w2 = p3 * 3900.0 - vec3(0.05, 0.16, 0.12) * uTime;
    vec4 r1 = textureGrad(tNoise, w1 / 12.0, dFdx(w1) / 12.0, dFdy(w1) / 12.0) * 2.0 - 1.0, r2 = textureGrad(tNoise, w2 / 12.0, dFdx(w2) / 12.0, dFdy(w2) / 12.0) * 2.0 - 1.0;
    vec3 w = r1.yzw * TURN * 0.045 + r2.yzw * TURN * TURN * TURN * 0.055 + gb * 0.012;
    vec3 N = normalize(n - w + n * dot(w, n));

    // Sea and lake ice: solid in deep cold, broken into floes at its edge.
    float cold = (1.0 - smoothstep(-10.0, -2.0, warmth + 2.5 * b.x)), ice = patches(cold, 0.24 * b.x + 0.42 * c.x + 0.42 * d.x + 0.25 * e.x, 0.10);
    float cracks = 1.0 - smoothstep(0.0, 0.05 + 0.02 * a.x, abs(c.x + 0.55 * d.x + 0.3 * e.x));
    ice *= 1.0 - 0.55 * cracks * (1.0 - 0.6 * cold);
    vec3 iceColor = mix(vec3(0.42, 0.56, 0.64), vec3(0.74, 0.79, 0.84), clamp(cold + 0.4 * grain, 0.0, 1.0));

    float near = 1.0 - smoothstep(0.0004, 0.0016, px), out_ = max(-shore, 0.0), open_ = smoothstep(0.0, 0.05, -form.g);
    float swash = smoothstep(0.35, 0.95, 0.5 + 0.5 * sin(out_ * 170.0 + uTime * 0.7 + c.x * 7.0 + d.x * 4.0)) * exp(-out_ * 22.0) + 0.6 * exp(-out_ * 90.0) * smoothstep(-0.3, 0.4, b.x + c.x);
    float foam = near * open_ * swash * (0.45 + 0.55 * clamp(0.6 + r1.x * 1.6 + d.x, 0.0, 1.0)) * (1.0 - ice);
    albedo = mix(albedo, vec3(0.70), foam * 0.45);
    albedo = mix(albedo, iceColor, ice);
    float veil = tint.a * uTint * uTintSea * 0.80;
    albedo = mix(albedo, tint.rgb * 0.78, veil);

    float nl = max(dot(N, uSun), 0.0), nv = max(dot(N, V), 0.04), open = (1.0 - ice) * (1.0 - veil);
    vec3 H = normalize(uSun + V); float nh = max(dot(N, H), 0.0), vh = max(dot(V, H), 0.0);
    float fresnel = 0.02 + 0.98 * pow(1.0 - vh, 5.0);
    // A broad glitter field with a brighter core; slicks of calmer water break it up.
    float rough = 0.052 * (1.0 + 0.7 * a.x + 0.5 * b.x), k = nh * nh * (rough - 1.0) + 1.0, core = 0.010, j = nh * nh * (core - 1.0) + 1.0;
    float glint = (0.80 * rough / (3.1416 * k * k) + 0.20 * core / (3.1416 * j * j)) * fresnel / (4.0 * max(nl, nv));
    vec3 mirror = sky * 2.2 * (0.02 + 0.98 * pow(1.0 - nv, 5.0));
    vec3 sea = albedo * (sun * max(nl, 0.0) + sky * 3.0) + (sun * nl * glint * 3.0 + mirror) * open + tint.rgb * veil * 0.030;
    color = mix(sea, color, land);
  }
  // Smoke and smog dull and brown the view.
  float smog = clamp(life.a, 0.0, 1.0) * 0.45 * (0.8 + 0.4 * b.x);
  color = mix(color, vec3(0.20, 0.165, 0.125) * (sun * max(mu, 0.0) + sky * 2.0), smog);
  gl_FragColor = vec4(color, 1.0);
  ${GLSL_OUTPUT}
}`

export function createPlanetMaterial(uniforms: PlanetUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({ uniforms, vertexShader: PLANET_VERTEX, fragmentShader: PLANET_FRAGMENT, defines: { SHADOWS: 1, FINE: 1, FADE: 1 } })
}

/** Everything drawn on the ground shares these: the ground height, and a nudge toward the eye against depth fighting. */
const GLSL_ON_GROUND = /* glsl */ `
uniform samplerCube tForm; uniform vec2 uView;
/** World size of one pixel at a view-space depth. */
float pixelAt(float depth) { return 2.0 * depth / (projectionMatrix[1][1] * uView.y); }
vec4 onGround(vec3 world) {
  vec4 mv = viewMatrix * vec4(world, 1.0), clip = projectionMatrix * mv, near = projectionMatrix * vec4(mv.xyz * (1.0 - min(0.5, 0.016 / length(mv.xyz))), 1.0);
  clip.z = near.z / near.w * clip.w;
  return clip;
}`
const RIVER_VERTEX = /* glsl */ `
attribute vec3 aSide; attribute float aWidth;
uniform samplerCube tLifeA;
varying vec3 vDir, vWorld; varying vec2 vEdge; varying float vCold;
${GLSL_ON_GROUND}
void main() {
  vec3 n = position; vec4 form = textureLod(tForm, n, 0.0);
  // Bridge the small dips and bumps between ribbon and ground mesh.
  vec3 at = n * (1.0003 + max(form.r, textureLod(tForm, n, 1.5).r));
  float half_ = abs(aWidth), pixel = 0.75 * pixelAt(-(viewMatrix * vec4(at, 1.0)).z), wide = max(half_, pixel);
  vWorld = at + aSide * sign(aWidth) * wide; vDir = n;
  vEdge = vec2(sign(aWidth), min(1.0, half_ / pixel) * smoothstep(-0.02, 0.05, form.g));
  vCold = (1.0 - smoothstep(-9.0, 0.0, textureLod(tLifeA, n, 0.0).b));
  gl_Position = onGround(vWorld);
}`
const RIVER_FRAGMENT = /* glsl */ `
uniform float uTime, uTint;
varying vec3 vDir, vWorld; varying vec2 vEdge; varying float vCold;
${GLSL_NOISE}
${GLSL_LIGHT}
void main() {
  vec3 n = normalize(vDir), V = normalize(cameraPosition - vWorld);
  // Banks: ragged where the river is wide enough to show them.
  float blur = min(0.9, 1.6 * fwidth(vEdge.x)), edge = abs(vEdge.x) + 0.5 * (noise(TURN * n * 1500.0).x + 0.35) * (1.0 - blur);
  float alpha = vEdge.y * (1.0 - smoothstep(0.92 - blur, 1.0, edge));
  if (alpha < 0.004) discard;
  float mu = dot(n, uSun);
  vec3 sun = sunlight(mu), sky = skylight(mu), w = noise(TURN * n * 2600.0 + uTime * 0.12).yzw, N = normalize(n + (w - n * dot(w, n)) * 0.05), H = normalize(uSun + V);
  float nh = max(dot(N, H), 0.0), k = nh * nh * (0.06 - 1.0) + 1.0;
  vec3 color = mix(mix(vec3(0.020, 0.048, 0.055), vec3(0.075, 0.085, 0.060), smoothstep(0.3, 1.0, edge)), vec3(0.62, 0.69, 0.76), vCold) * (sun * max(mu, 0.0) + sky * 3.0);
  color += (sky * 0.22 + sun * max(mu, 0.0) * 0.06 / (3.1416 * k * k) * 0.10) * (1.0 - vCold);
  gl_FragColor = vec4(color, alpha * (1.0 - 0.45 * uTint));
  ${GLSL_OUTPUT}
}`
export function createRiverMaterial(uniforms: PlanetUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({ uniforms, vertexShader: RIVER_VERTEX, fragmentShader: RIVER_FRAGMENT, transparent: true, depthWrite: false, side: THREE.DoubleSide })
}

const TOWN_VERTEX = /* glsl */ `
attribute vec4 aSpot, aTown;
varying vec2 vAt; varying vec3 vDir, vSpot; varying vec4 vTown; varying float vDim;
${GLSL_ON_GROUND}
void main() {
  vec3 n = aSpot.xyz, x = normalize(abs(n.y) < 0.9 ? cross(vec3(0, 1, 0), n) : cross(vec3(1, 0, 0), n)), y = cross(n, x);
  vec3 at = n * (1.0 + textureLod(tForm, n, 0.0).r);
  float least = 2.2 * pixelAt(-(viewMatrix * vec4(at, 1.0)).z), real = aSpot.w * mix(0.38, 1.0, smoothstep(0.06, 0.30, length(cameraPosition) - 1.0)), size = max(real, least);
  vAt = position.xy; vDir = n; vSpot = n + (x * position.x + y * position.y) * size; vTown = aTown; vDim = min(1.0, pow(real / least, 1.5));
  gl_Position = onGround(at + (x * position.x + y * position.y) * size);
}`
/** aTown = electric 0/1, brightness, seed, built-up share seen by day. Premultiplied: lights add, buildings cover. */
const TOWN_FRAGMENT = /* glsl */ `
uniform float uTime; uniform vec3 uSeed; uniform samplerCube tForm;
varying vec2 vAt; varying vec3 vDir, vSpot; varying vec4 vTown; varying float vDim;
${GLSL_NOISE}
${GLSL_LIGHT}
void main() {
  float r = length(vAt);
  if (r >= 1.0) discard;
  // Nobody builds on the sea: the same shoreline the ground is drawn with ends the town.
  vec3 spot = normalize(vSpot), turned = TURN * TURN * spot;
  float shore = texture(tForm, spot).g;
  shore += (noise(turned * 215.0 + uSeed).x * 0.18 + noise(TURN * turned * 600.0 + uSeed).x * 0.095) * (1.0 - 0.8 * smoothstep(0.12, 0.4, abs(shore)));
  float ashore = smoothstep(0.0, 0.05, shore);
  if (ashore <= 0.0) discard;
  float mu = dot(normalize(vDir), uSun), dark = (1.0 - smoothstep(-0.09, 0.05, mu)), turn = vTown.z * 6.2832;
  vec3 at = vec3(vAt, vTown.z * 4.0);
  vec4 big = noise(at * vec3(1.7, 1.7, 7.0));
  float small = noise(at * vec3(9.0, 9.0, 13.0)).x, spark = noise(at * vec3(31.0, 31.0, 29.0)).x;
  // Districts fray outward along the roads that leave town; streets show as a loose grid.
  float arms = pow(abs(cos(atan(vAt.y, vAt.x) * 2.5 + turn + 2.6 * big.x)), 14.0), rim = 1.0 - smoothstep(0.55, 1.0, r);
  float town = rim * smoothstep(0.08, 0.60, exp(-3.4 * r) * (1.0 + 1.1 * big.x) + 0.42 * arms * exp(-1.9 * r));
  vec2 lot = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * (vAt + big.yz * 0.09) * 8.0, line = abs(fract(lot) - 0.5) / max(fwidth(lot) * 1.4, vec2(0.10));
  float streets = max(1.0 - min(line.x, line.y), 0.0), core = exp(-7.0 * r);
  vec3 light;
  if (vTown.x > 0.5) {
    float lit = town * (0.30 * streets + 0.85 * smoothstep(-0.02, 0.50, spark + 0.45 * small) + 0.10) + rim * smoothstep(0.34, 0.52, spark) * exp(-2.2 * r) * 0.7;
    light = mix(vec3(1.0, 0.52, 0.18), vec3(1.0, 0.80, 0.55), clamp(1.6 * core + 0.25 * small, 0.0, 1.0)) * (0.42 * lit + 0.75 * core * (0.7 + 0.6 * small));
  } else light = vec3(1.0, 0.36, 0.09) * exp(-4.0 * r) * rim * smoothstep(0.0, 0.5, spark + 0.4 * small + 0.12) * (0.92 + 0.08 * sin(uTime * 3.1 + vTown.z * 40.0));
  float built = vTown.w * smoothstep(0.12, 0.55, town) * (0.50 + 0.35 * smoothstep(-0.2, 0.3, small + spark) + 0.25 * streets) * (1.0 - dark);
  vec3 grey = vec3(0.205, 0.183, 0.158) * (1.0 + 0.6 * small + 0.5 * spark) * (sunlight(mu) * max(mu, 0.0) + skylight(mu) * 2.0);
  built *= ashore;
  gl_FragColor = vec4((light * ashore * vTown.y * dark + grey * built) * vDim, built * vDim);
  ${GLSL_OUTPUT}
}`
export function createTownMaterial(uniforms: PlanetUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms, vertexShader: TOWN_VERTEX, fragmentShader: TOWN_FRAGMENT, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
  })
}
