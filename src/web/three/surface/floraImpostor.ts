import * as THREE from 'three'
import { quadIndex, setFrames, twigShade, type FloraUniforms, type GeometryTable } from './floraMaterial.ts'
import { len, type QuadMesh } from './floraMesh.ts'
import { CLUMPS, NEAR_QUADS, TREES } from './floraTrees.ts'

/** Camera heights at which each tree is photographed, in degrees. The billboard shader assumes the same steps. */
const ELEVATIONS = [6, 38, 70]
/** Horizontal and vertical reach of a tree around its middle. */
interface Bounds { r: number; h: number }

const VERT = /* glsl */ `
precision highp float; precision highp int; precision highp sampler2D;
uniform highp sampler2D uGeo;
uniform int uVerts, uVariant;
uniform float uTwig, uBare, uYaw, uHue, uShade;
uniform vec4 uAt; /* offset, scale */
uniform mat4 projectionMatrix, viewMatrix;
out vec3 vTex; out vec3 vN; out vec2 vAoHue; out float vShade;
vec3 unpackNormal24(float f) {
  float y = mod(f, 4096.), x = floor(f / 4096.);
  vec2 e = vec2(x, y) / 4095. * 2. - 1.;
  vec3 n = vec3(e.x, 1. - abs(e.x) - abs(e.y), e.y);
  if (n.y < 0.) n.xz = (1. - abs(n.zx)) * vec2(n.x < 0. ? -1. : 1., n.z < 0. ? -1. : 1.);
  return normalize(n);
}
void main() {
  int i = (uVariant * uVerts + gl_VertexID) * 2, w = textureSize(uGeo, 0).x;
  ivec2 t = ivec2(i % w, i / w);
  vec4 a = texelFetch(uGeo, t, 0), b = texelFetch(uGeo, t + ivec2(1, 0), 0);
  float layer = floor(b.z);
  bool card = layer > 3.5 && layer != 19.;
  vec3 p = a.xyz;
  if (uBare > .5 && card) { if (uTwig >= 0.) layer = uTwig; else p = vec3(0.); }
  float c = cos(uYaw), s = sin(uYaw);
  p = vec3(c * p.x + s * p.z, p.y, c * p.z - s * p.x) * uAt.w + uAt.xyz;
  vec3 n = unpackNormal24(a.w);
  vN = mat3(viewMatrix) * vec3(c * n.x + s * n.z, n.y, c * n.z - s * n.x);
  vTex = vec3(b.xy, layer);
  vAoHue = vec2(floor(b.w) / 255., uHue);
  vShade = card ? uShade : 1.;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}`
const FRAG = /* glsl */ `
precision highp float; precision highp sampler2DArray;
uniform highp sampler2DArray uAtlas;
uniform float uPass;
in vec3 vTex; in vec3 vN; in vec2 vAoHue; in float vShade;
out vec4 color;
void main() {
  vec4 t = texture(uAtlas, vTex);
  vec2 d = dFdx(vTex.xy) * float(textureSize(uAtlas, 0).x), e = dFdy(vTex.xy) * float(textureSize(uAtlas, 0).x);
  if (t.a * (1. + .1 * max(0., .5 * log2(max(dot(d, d), dot(e, e))))) < .46) discard;
  t.rgb /= max(t.a, .02);
  /* Darken the twig share only: brightness and leaf mask change together. */
  float k = mix(vShade, 1., t.g);
  t.r *= k; t.g /= max(k, .05);
  color = uPass < .5 ? vec4(t.rg, clamp(t.b * .7 + vAoHue.y, 0., 1.), 1.) : vec4(normalize(vN) * .5 + .5, vAoHue.x);
}`

/**
 * Photographs every tree, and every clump of trees, from three heights into two array textures: the same data
 * channels as the leaf atlas, and view-space normals with ambient light. Season, snow and sun stay live.
 */
export function createImpostors(size: number, geo: GeometryTable, shared: FloraUniforms, palette: THREE.DataTexture, bounds: () => Bounds[]) {
  // Frame list: leafy views of all trees and clumps, bare views where leaves can fall. Evergreens borrow a bare snag when dead.
  const nT = TREES.length, frames: { trees: [number, number, number, number, number][]; variant: number; bare: boolean }[] = []
  const add = (variant: number, trees: [number, number, number, number, number][], twig: boolean): { leafy: number; bare: number } => {
    const leafy = frames.length * 3
    frames.push({ trees, variant, bare: false })
    if (!twig) return { leafy, bare: -1 }
    frames.push({ trees, variant, bare: true })
    return { leafy, bare: leafy + 3 }
  }
  const at = TREES.map((t, i) => add(i, [[i, 0, 0, 1, 0]], t.twig >= 0))
  const snag = at[TREES.findIndex((t) => t.name === 'snag')]!.leafy
  at.forEach((f) => { if (f.bare < 0) f.bare = snag })
  const clumps = CLUMPS.map((c, i) => add(nT + i, c.trees.map(([k, x, z, s], j) => [k, x, z, s, (j % 5) * 0.06]), TREES[c.of]!.twig >= 0))
  const layers = frames.length * 3
  const make = (): THREE.WebGLArrayRenderTarget => {
    const t = new THREE.WebGLArrayRenderTarget(size, size, layers, { minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false, depthBuffer: true })
    t.texture.wrapS = t.texture.wrapT = THREE.ClampToEdgeWrapping
    t.texture.anisotropy = 2
    return t
  }
  const targets = [make(), make()] as const
  const u = { uGeo: { value: geo.texture }, uAtlas: shared.uAtlas, uVerts: { value: geo.verts }, uVariant: { value: 0 }, uTwig: { value: -1 }, uBare: { value: 0 }, uYaw: { value: 0 }, uHue: { value: 0 }, uShade: { value: 1 }, uAt: { value: new THREE.Vector4(0, 0, 0, 1) }, uPass: { value: 0 } }
  const material = new THREE.RawShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: u, side: THREE.DoubleSide, glslVersion: THREE.GLSL3, blending: THREE.NoBlending })
  const geometry = new THREE.BufferGeometry()
  geometry.setIndex(quadIndex(NEAR_QUADS))
  const mesh = new THREE.Mesh(geometry, material)
  mesh.frustumCulled = false
  const scene = new THREE.Scene().add(mesh), camera = new THREE.OrthographicCamera()
  scene.matrixWorldAutoUpdate = true
  const clear = new THREE.Color()

  const size3 = (f: (typeof frames)[number], b: Bounds[]): Bounds => {
    let r = 0, h = 0
    for (const [k, x, z, s] of f.trees) { const q = b[k]!; r = Math.max(r, Math.hypot(x, z) + q.r * s); h = Math.max(h, q.h * s) }
    return { r, h }
  }
  /** Draws one frame (three heights, both targets). */
  const shoot = (renderer: THREE.WebGLRenderer, i: number): void => {
    const f = frames[i]!, b = size3(f, bounds()), halfW = b.r * 1.03, halfH = Math.hypot(b.h / 2, b.r * 0.72) * 1.03
    const old = { target: renderer.getRenderTarget(), alpha: renderer.getClearAlpha(), auto: renderer.autoClear, shadow: renderer.shadowMap.autoUpdate, reset: renderer.info.autoReset }
    renderer.getClearColor(clear)
    renderer.setClearColor(0, 0); renderer.autoClear = false; renderer.shadowMap.autoUpdate = false
    Object.assign(camera, { left: -halfW, right: halfW, top: halfH, bottom: -halfH, near: 0.1, far: (b.r + b.h) * 4 })
    camera.updateProjectionMatrix()
    u.uBare.value = f.bare ? 1 : 0
    ELEVATIONS.forEach((deg, e) => {
      const a = (deg * Math.PI) / 180, d = (b.r + b.h) * 2
      camera.position.set(0, b.h / 2 + Math.sin(a) * d, Math.cos(a) * d)
      camera.lookAt(0, b.h / 2, 0)
      for (const pass of [0, 1] as const) {
        const target = targets[pass]
        u.uPass.value = pass
        // Mip levels are made once, by the very last draw into each target.
        renderer.setRenderTarget(target, i * 3 + e)
        renderer.clear()
        f.trees.forEach(([k, x, z, s, hue], j) => {
          u.uVariant.value = k; u.uTwig.value = TREES[k]!.twig; u.uYaw.value = j * 2.1; u.uHue.value = hue; u.uShade.value = twigShade(TREES[k]!)
          u.uAt.value.set(x, 0, z, s)
          target.texture.generateMipmaps = i === frames.length - 1 && e === 2 && j === f.trees.length - 1
          material.uniformsNeedUpdate = true
          renderer.render(scene, camera)
        })
      }
    })
    renderer.setRenderTarget(old.target)
    renderer.setClearColor(clear, old.alpha); renderer.autoClear = old.auto; renderer.shadowMap.autoUpdate = old.shadow
    const slot = f.variant < nT ? at[f.variant]! : clumps[f.variant - nT]!
    if (!f.bare) setFrames(palette, f.variant, { halfW, halfH, leafy: slot.leafy, bare: slot.bare }, b.h)
  }
  return {
    color: { value: targets[0].texture as THREE.Texture }, normal: { value: targets[1].texture as THREE.Texture }, count: frames.length, shoot,
    /** Frees what only the camera work needed. */
    finish(): void { geometry.dispose(); material.dispose() },
    dispose(): void { geometry.dispose(); material.dispose(); for (const t of targets) t.dispose() },
  }
}

export function measure(m: QuadMesh): Bounds {
  let r = 0, h = 0
  for (let i = 0; i < m.quads * 4; i++) { r = Math.max(r, len([m.data[i * 8]!, 0, m.data[i * 8 + 2]!])); h = Math.max(h, m.data[i * 8 + 1]!) }
  return { r, h }
}
