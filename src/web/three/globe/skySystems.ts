/** Cyclones, ash plumes and wildfire smoke, one curved patch per real hazard, all in a single instanced draw. */
import * as THREE from 'three'
import type { Hazard, World } from '../../../sim/types.ts'
import { cellAngle } from '../../../sim/core/grid.ts'
import { hashInts, Rng } from '../../../sim/core/rng.ts'
import { CLOUD_RADIUS, GLSL_AIR, GLSL_OUT, PREMULTIPLIED, skyMesh, type SkyUniforms } from './skyScatter.ts'

const MAX = 24
const KIND = { hurricane: 0, storm: 1, eruption: 2, wildfire: 3 } as const
type Kind = keyof typeof KIND
const isKind = (k: string): k is Kind => k in KIND
/** Same vertical exaggeration as the planet mesh, so plumes start at the summit. */
export const RELIEF = 6

/** Reach of a hazard's cloud in radians: what its cells cover, within believable limits for its kind. */
export function systemSize(w: World, h: Hazard): number {
  const g = w.planet.grid
  let reach = 0
  for (const c of h.cells) reach = Math.max(reach, cellAngle(g, h.cell, c))
  switch (h.kind) {
    case 'hurricane': return Math.min(0.34, Math.max(0.17 + 0.09 * h.severity, reach * 1.5))
    case 'storm': return Math.min(0.28, Math.max(0.12 + 0.07 * h.severity, reach * 1.35))
    case 'eruption': return 0.14 + 0.30 * h.severity
    case 'wildfire': return Math.min(0.24, 0.07 + 0.09 * h.severity + reach * 0.4)
    default: return 0
  }
}

const VERTEX = /* glsl */ `
attribute vec3 iCenter, iWind; attribute vec4 iShape; attribute vec3 iExtra;
varying vec2 vAt; varying vec3 vWorld; flat varying vec3 vCenter, vWindward; flat varying vec4 vShape; flat varying vec2 vExtra;
void main() {
  float r0 = length(position.xy), kind = iShape.x;
  bool cyclone = kind < 1.5;
  // Cyclones fill the disc; plumes stretch it downwind from the source at the origin.
  vAt = cyclone ? position.xy : vec2(position.x * 0.62 + 0.50, position.y * 0.44);
  vec2 o = vAt * iShape.y;
  float r = length(o);
  vec3 side = cross(iCenter, iWind);
  vec3 dir = iCenter * cos(r) + (r > 1e-6 ? (iWind * o.x + side * o.y) / r : iWind) * sin(r);
  float lift = cyclone ? ${(CLOUD_RADIUS + 0.0015).toFixed(4)} + 0.0060 * exp(-r0 * r0 * 7.0)
    : kind < 2.5 ? iExtra.x + (0.010 + 0.026 * iShape.z) * smoothstep(-0.10, 0.07, vAt.x) * (1.0 - 0.45 * smoothstep(0.2, 1.1, vAt.x))
    : iExtra.x + 0.002 + 0.007 * smoothstep(-0.05, 0.6, vAt.x);
  vWorld = dir * lift;
  vCenter = iCenter; vWindward = iWind; vShape = iShape; vExtra = iExtra.yz;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}`

const FRAGMENT = /* glsl */ `
varying vec2 vAt; varying vec3 vWorld; flat varying vec3 vCenter, vWindward; flat varying vec4 vShape; flat varying vec2 vExtra;
uniform sampler3D uNoise; uniform float uClouds, uPlumes;
${GLSL_AIR}
vec2 turned(vec2 v, float a) { float c = cos(a), s = sin(a); return vec2(v.x * c - v.y * s, v.x * s + v.y * c); }
/** Pattern space of a cyclone: winding by the logarithm of the radius turns plain noise into arms that trail the rotation. */
vec2 wound(vec2 v, float wind, float spin) { return turned(v, spin * (wind * log(length(v) + 0.045) - uTime * 0.045)); }
/** Texture of ash and smoke: mostly torn, a little billowed. */
float plume(vec4 n) { return mix(n.r, n.a, 0.28); }
void main() {
  float kind = vShape.x, power = vShape.z, seed = vShape.w, spin = vExtra.x, strength = vExtra.y;
  vec3 up = normalize(vWorld), toEye = normalize(cameraPosition - vWorld);
  float high = dot(up, uSun), day = smoothstep(-0.10, 0.25, high), lit = pow(clamp((high + 0.12) / 1.12, 0.0, 1.0), 0.62) * smoothstep(-0.12, 0.10, high);
  float slant = 1.0 - exp(-9.0 * max(dot(up, toEye), 0.0));
  vec3 sun = sunAt(vWorld), sky = uSunLight * vec3(0.030, 0.043, 0.066) * day;
  // Sun direction in the plane of the patch, for the shaded side of every ridge.
  vec2 lean = vec2(dot(uSun, vWindward), dot(uSun, cross(vCenter, vWindward)));
  vec3 colour = vec3(0.0), ember = vec3(0.0);
  float cover = 0.0;

  if (kind < 1.5) {
    bool hurricane = kind < 0.5;
    float r = length(vAt), wind = hurricane ? 2.15 : 1.5;
    vec2 u = wound(vAt, wind, spin), n = u / max(length(u), 1e-4);
    float n1 = texture(uNoise, vec3(u * 0.62, seed)).r;
    // Finer layers are wound less, so cloud tops stay round instead of turning into grooves.
    vec4 t2 = texture(uNoise, vec3(wound(vAt, wind * 0.45, spin) * 2.0, seed + 0.37));
    vec4 t3 = texture(uNoise, vec3(wound(vAt, wind * 0.12, spin) * 7.5, seed + 0.71) + vec3((t2.gb - 0.5) * 0.35, 0.0));
    float n2 = t2.r, n3 = mix(t3.r, t3.a, 0.55);
    // Two arms for a hurricane, one trailing comma for an ordinary storm.
    float arms = 0.5 + 0.5 * (hurricane ? n.x * n.x - n.y * n.y : n.x);
    float rough = (n1 - 0.5) * 0.55 + (n2 - 0.5) * 0.34 + (n3 - 0.5) * 0.16;
    float shield = 1.0 - smoothstep(0.24, hurricane ? 0.66 : 0.50, r + rough * 0.7);
    float bands = smoothstep(0.42, 0.92, arms * 0.62 + n1 * 0.42 + (n2 - 0.5) * 0.7) * (1.0 - smoothstep(0.42, 0.96, r + rough * 0.5));
    // The core is one dense overcast; streaks open up only toward the rim.
    float open = smoothstep(0.10, 0.62, r);
    float d = max(shield * mix(1.25, 0.95, open), bands * 0.78) * (0.86 + (n2 - 0.5) * mix(0.35, 1.15, open) + (n3 - 0.5) * mix(0.25, 1.0, open)) * (1.0 - smoothstep(0.78, 1.0, r));
    float eye = hurricane ? mix(0.022, 0.038, power) : 0.0;
    float wall = hurricane ? mix(0.12, 1.0, smoothstep(eye * 0.5, eye * 1.5, r + (n3 - 0.5) * 0.016)) : 1.0;
    d *= wall;
    cover = 1.0 - exp(-5.5 * d * d);
    vec2 nudged = vAt + lean * 0.022;
    float s2 = texture(uNoise, vec3(wound(nudged, wind * 0.45, spin) * 2.0, seed + 0.37)).r;
    // The rim of the eye rises like an amphitheatre: one side catches the sun, the other lies in shade.
    float bowl = hurricane ? dot(vAt / max(r, 1e-4), lean) * exp(-pow((r - eye * 1.1) / (eye * 0.7), 2.0)) : 0.0;
    float relief = clamp(0.88 - (s2 - n2) * mix(1.4, 2.2, open) - bowl * 0.55 - (n3 - 0.5) * 0.55 - (1.0 - d) * 0.10, 0.28, 1.0);
    colour = sun * vec3(0.302, 0.299, 0.293) * (hurricane ? 1.0 : 0.90) * lit * relief + sky + vec3(0.0016, 0.0021, 0.0030);
    cover *= uClouds * mix(0.66, 0.98, day);
  } else {
    float x = vAt.x, drift = uTime * (kind < 2.5 ? 0.010 : 0.014);
    float sway = (texture(uNoise, vec3(x * 0.7 - drift * 0.3, seed, 0.2)).g - 0.5) * 0.55 * max(x, 0.0);
    float y = vAt.y - sway;
    vec3 np = vec3(x * 1.7 - drift, vAt.y * 2.1, seed);
    vec4 t1 = texture(uNoise, np);
    vec4 t2 = texture(uNoise, np * 2.6 + vec3((t1.gb - 0.5) * 0.16, 0.0));
    float s2 = plume(texture(uNoise, np * 2.6 + vec3((t1.gb - 0.5) * 0.16 + lean * 0.05, 0.0))), lump = plume(t2);
    float edge = 1.0 - smoothstep(0.84, 1.0, length(vec2((x - 0.50) / 0.62, vAt.y / 0.44)));
    float lee = smoothstep(-0.02, 0.03, x);
    if (kind < 2.5) {
      float width = 0.045 + 0.30 * pow(max(x, 0.0), 0.8);
      float body = lee * (1.0 - smoothstep(0.35, 1.05, abs(y) / width + (t1.r - 0.5) * 1.5)) * exp(-x * 1.2);
      float cap = 1.0 - smoothstep(0.55, 1.05, length(vec2(x - 0.03, y)) / 0.105 + (t2.a - 0.5) * 0.9);
      float d = (body * (1.15 + (t2.r - 0.5) * 1.5) + cap * (1.15 + (t2.a - 0.5))) * edge;
      cover = 1.0 - exp(-6.5 * max(d, 0.0) * (0.55 + 0.75 * power));
      // Fresh ash is dark; it thins and pales as the coarse grains fall out, and steam whitens the crown.
      vec3 ash = mix(vec3(0.012, 0.0095, 0.008), vec3(0.074, 0.058, 0.043), smoothstep(0.0, 0.55, x + (t2.r - 0.5) * 0.25));
      ash = mix(ash, vec3(0.110, 0.098, 0.086), cap * smoothstep(0.5, 0.9, t2.a) * 0.5);
      float relief = clamp(0.88 - (s2 - lump) * 2.6, 0.35, 1.15);
      colour = ash * sun * lit * relief + sky * 0.3;
      // Lava light on the underside of the column, broken by the ash in front of it.
      float vent = length(vec2(x, y)) / 0.013;
      ember = vec3(1.5, 0.26, 0.030) * power * exp(-1.7 * vent) * smoothstep(0.30, 0.75, t2.r) * mix(1.0, 0.05, day);
    } else {
      // Several fronts burn at once, each trailing its own ribbon.
      float ribbon = 0.0;
      for (int i = 0; i < 3; i++) {
        float fi = float(i), oy = (fract(seed * (7.3 + fi * 3.1)) - 0.5) * 0.24, ox = fract(seed * (3.7 + fi * 5.3)) * 0.14;
        float lx = x - ox, w = 0.012 + 0.13 * pow(max(lx, 0.0), 0.85);
        ribbon += smoothstep(-0.005, 0.02, lx) * exp(-pow((y - oy * (1.0 - 0.4 * x)) / w, 2.0)) * exp(-lx * 2.3);
        vec2 e = vec2(lx, (y - oy) * 0.35) / 0.0045;
        ember += vec3(1.3, 0.27, 0.03) * exp(-dot(e, e)) * smoothstep(0.42, 0.72, texture(uNoise, vec3(vAt * 26.0, seed)).a);
      }
      ember *= power * mix(1.0, 0.06, day);
      float d = ribbon * (0.65 + (t1.r - 0.5) * 1.4 + (t2.r - 0.5) * 1.3) * edge;
      cover = (1.0 - exp(-2.2 * max(d, 0.0) * (0.6 + 0.7 * power))) * 0.86;
      vec3 smoke = mix(vec3(0.150, 0.134, 0.116), vec3(0.205, 0.200, 0.196), smoothstep(0.05, 0.5, x));
      colour = smoke * sun * lit * clamp(0.92 - (s2 - lump) * 1.4, 0.5, 1.1) + sky * 0.9;
    }
    colour += vec3(0.0008);
    cover *= uPlumes * mix(0.70, 1.0, day);
    ember *= slant;
  }
  cover *= slant * strength;
  gl_FragColor = vec4(colour * cover + ember * strength, cover);
  ${GLSL_OUT}
}`

interface Live { id: number; strength: number; alive: boolean; kind: number; center: [number, number, number]; wind: [number, number, number]; size: number; severity: number; seed: number; base: number; spin: number }

export function createSystems(uniforms: SkyUniforms) {
  // Rings let the patch follow the curve of the globe; a plain fan would cut through it.
  const rings = new THREE.RingGeometry(0, 1, 48, 10)
  const geometry = new THREE.InstancedBufferGeometry()
  geometry.index = rings.index
  geometry.setAttribute('position', rings.attributes['position']!)
  const buffer = (name: string, size: number): THREE.InstancedBufferAttribute => {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(MAX * size), size)
    a.setUsage(THREE.DynamicDrawUsage)
    geometry.setAttribute(name, a)
    return a
  }
  const aCenter = buffer('iCenter', 3), aWind = buffer('iWind', 3), aShape = buffer('iShape', 4), aExtra = buffer('iExtra', 3)
  geometry.instanceCount = 0
  const material = new THREE.ShaderMaterial({ ...PREMULTIPLIED, uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT, side: THREE.DoubleSide })
  const mesh = skyMesh(new THREE.Mesh(geometry, material), 4, 'sky:systems')
  mesh.visible = false
  let live: Live[] = [], moving = false

  function describe(w: World, h: Hazard, kind: Kind): Live {
    const g = w.planet.grid, rng = new Rng(hashInts(w.meta.seedHash, h.id, 0x57a))
    const x = g.pos[h.cell * 3]!, y = g.pos[h.cell * 3 + 1]!, z = g.pos[h.cell * 3 + 2]!
    // Prevailing wind: easterlies in the tropics and near the poles, westerlies between, with a local bend.
    const lat = Math.abs(g.lat[h.cell]!), along = lat > 0.5 && lat < 1.1 ? 1 : -1, bend = rng.range(-0.45, 0.45)
    const flat = Math.max(1e-4, Math.hypot(x, z)), ex = -z / flat, ez = x / flat
    const nx = -y * ez, ny = ez * x - ex * z, nz = y * ex
    // Longitude grows toward +Z, which is leftward on a globe with north up, so eastward is the opposite tangent.
    const c = -Math.cos(bend) * along, s = Math.sin(bend)
    const up = Math.max(0, w.planet.elevation[h.cell]! - w.planet.seaLevel) * RELIEF / (w.planet.radiusKm * 1000)
    return {
      id: h.id, strength: 0, alive: true, kind: KIND[kind], center: [x, y, z], wind: [ex * c + nx * s, ny * s, ez * c + nz * s], size: systemSize(w, h), severity: h.severity,
      seed: rng.next(), base: 1.0015 + up, spin: y >= 0 ? 1 : -1,
    }
  }
  function write(): void {
    live.forEach((v, i) => {
      aCenter.setXYZ(i, ...v.center)
      aWind.setXYZ(i, ...v.wind)
      aShape.setXYZW(i, v.kind, v.size, v.severity, v.seed)
      aExtra.setXYZ(i, v.base, v.spin, v.strength)
    })
    for (const a of [aCenter, aWind, aShape, aExtra]) a.needsUpdate = true
    geometry.instanceCount = live.length
    mesh.visible = live.length > 0
  }

  return {
    mesh,
    /** `sudden` skips the fade, for the first look at a world. */
    setWorld(w: World, sudden: boolean): void {
      const before = new Map(live.map((v) => [v.id, v]))
      const next: Live[] = []
      const active = w.hazards.filter((h) => isKind(h.kind)).sort((a, b) => b.severity - a.severity).slice(0, MAX)
      for (const h of active) {
        const v = describe(w, h, h.kind as Kind), old = before.get(h.id)
        v.strength = sudden ? 1 : old?.strength ?? 0
        next.push(v)
        before.delete(h.id)
      }
      if (!sudden) for (const v of before.values()) if (next.length < MAX && v.strength > 0.02) next.push({ ...v, alive: false })
      if (next.length === 0 && live.length === 0) return
      live = next
      moving = true
      write()
    },
    /** New systems gather and spent ones dissolve instead of popping. */
    update(dt: number): void {
      if (!moving) return
      moving = false
      for (let i = 0; i < live.length; i++) {
        const v = live[i]!, goal = v.alive ? 1 : 0
        if (v.strength === goal) continue
        v.strength = goal > v.strength ? Math.min(1, v.strength + dt / 1.8) : Math.max(0, v.strength - dt / 1.8)
        aExtra.setZ(i, v.strength)
        aExtra.needsUpdate = true
        moving = true
      }
      if (live.some((v) => !v.alive && v.strength === 0)) { live = live.filter((v) => v.alive || v.strength > 0); write() }
    },
    dispose(): void { rings.dispose(); geometry.dispose(); material.dispose() },
  }
}
