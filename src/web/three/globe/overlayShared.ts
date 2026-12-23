/** Pieces every globe overlay shares: draw order, uniforms, GLSL helpers and colours. */
import * as THREE from 'three'

/** Drawn after the planet, from the ground up. */
export const ORDER = { territory: 10, hazards: 11, lines: 12, traffic: 13, marks: 14, veil: 15, rings: 16, labels: 17 } as const

/** Restrained signal colours (sRGB), matched to the interface tokens. */
export const TONE = { sun: 0xdfa45c, bone: 0xece9e2, ember: 0xd9674a, water: 0x9cc3d2, ink: 0x101312, road: 0xd9b67e, path: 0xd8e0cf } as const

/** One object shared by reference between all overlay materials, so each value is written once per frame. */
export function createSharedUniforms() {
  return {
    uView: { value: new THREE.Vector2(1, 1) }, uDpr: { value: 1 }, uTime: { value: 0 }, uSun: { value: new THREE.Vector3(1, 0, 0) },
    /** Distance the overlays are pulled toward the eye before the depth test; hides small differences with the finer planet mesh. */
    uPull: { value: 0.012 },
    /** Camera height above the mean surface, in planet radii. */
    uAlt: { value: 2 },
  }
}
export type SharedUniforms = ReturnType<typeof createSharedUniforms>

export const GLSL_COMMON = /* glsl */ `
uniform vec2 uView; uniform float uDpr, uTime, uPull, uAlt; uniform vec3 uSun;
/** 1 facing the eye, fading to 0 at the edge of the disc and behind it. */
float limb(vec3 p) { return smoothstep(0.02, 0.2, dot(normalize(p), normalize(cameraPosition - p))); }
float daylight(vec3 n) { return smoothstep(-0.2, 0.3, dot(n, uSun)); }
/** World size of one pixel at a view-space depth. */
float pixelAt(float depth) { return 2.0 * depth / (projectionMatrix[1][1] * uView.y); }
vec4 pulled(vec4 mv) {
  vec4 clip = projectionMatrix * mv;
  vec4 near = projectionMatrix * vec4(mv.xyz * (1.0 - min(0.5, uPull / length(mv.xyz))), 1.0);
  clip.z = near.z / near.w * clip.w;
  return clip;
}`
/** pixelAt and pulled need the projection matrix, which only the vertex stage has. */
export const GLSL_FRAGMENT = /* glsl */ `
uniform float uDpr, uTime, uAlt; uniform vec3 uSun;
float limb(vec3 p) { return smoothstep(0.02, 0.2, dot(normalize(p), normalize(cameraPosition - p))); }
float daylight(vec3 n) { return smoothstep(-0.2, 0.3, dot(n, uSun)); }
float hash31(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
float noise3(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash31(i), hash31(i + vec3(1, 0, 0)), f.x), mix(hash31(i + vec3(0, 1, 0)), hash31(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hash31(i + vec3(0, 0, 1)), hash31(i + vec3(1, 0, 1)), f.x), mix(hash31(i + vec3(0, 1, 1)), hash31(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
/** Anti-aliased repeating line centred on whole t; w = share of the period that is ink. */
float stripe(float t, float w) { float d = abs(fract(t + 0.5) - 0.5) * 2.0, a = max(fwidth(t) * 2.0, 1e-5); return (1.0 - smoothstep(w - a, w + a, d)) * (1.0 - smoothstep(0.5, 1.2, fwidth(t))); }
/** Stripes that stay fixed to the ground and thin out by whole octaves as the camera rises. lod = log2 of the wanted period. */
float groundStripe(float t, float lod, float w) { float o = floor(lod); return mix(stripe(t * exp2(-o), w), stripe(t * exp2(-o - 1.0), w * 0.7), smoothstep(0.35, 0.65, lod - o)); }`
/** Three's own output steps: they do nothing inside a composer and convert when drawing straight to the screen. */
export const GLSL_OUTPUT = /* glsl */ `
#include <tonemapping_fragment>
#include <colorspace_fragment>`

export function overlayMaterial(shared: SharedUniforms, vertexShader: string, fragmentShader: string, uniforms: Record<string, THREE.IUniform> = {}): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({ uniforms: { ...shared, ...uniforms }, vertexShader: GLSL_COMMON + vertexShader, fragmentShader: GLSL_FRAGMENT + fragmentShader, transparent: true, depthWrite: false, side: THREE.DoubleSide })
}

/** Mesh that is never frustum culled as a whole (it wraps the globe) and starts hidden. */
export function overlayMesh(geometry: THREE.BufferGeometry, material: THREE.Material, order: number, name: string): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = name
  mesh.renderOrder = order
  mesh.frustumCulled = false
  mesh.matrixAutoUpdate = false
  mesh.visible = false
  return mesh
}

const scratch = new THREE.Color()
/** Writes an sRGB hex as linear bytes. Dark steps are coarse in linear bytes, which overlays never show. */
export function writeColor(out: Uint8Array, at: number, hex: number, alpha = 1): void {
  scratch.setHex(hex)
  out[at] = Math.round(scratch.r * 255)
  out[at + 1] = Math.round(scratch.g * 255)
  out[at + 2] = Math.round(scratch.b * 255)
  out[at + 3] = Math.round(Math.max(0, Math.min(1, alpha)) * 255)
}
const bytes = new Uint8Array(4), word = new Uint32Array(bytes.buffer)
/** The same colour as one 32-bit word. */
export function packColor(hex: number, alpha = 1): number { writeColor(bytes, 0, hex, alpha); return word[0]! }
/** Replaces the alpha byte of a packed colour. */
export function withAlpha(packed: number, alpha: number): number { word[0] = packed; bytes[3] = Math.max(0, Math.min(255, Math.round(alpha * 255))); return word[0]! }
const other = new THREE.Color()
/** Blend of two sRGB hex colours in linear light. */
export function mixHex(a: number, b: number, t: number): number {
  return scratch.setHex(a).lerp(other.setHex(b), t).getHex()
}

/** FNV-1a over an integer array, to notice changes without keeping copies. */
export function hashArray(a: ArrayLike<number>, h = 0x811c9dc5): number {
  for (let i = 0; i < a.length; i++) h = Math.imul(h ^ a[i]!, 0x01000193)
  return h
}
