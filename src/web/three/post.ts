/** Film stage: MSAA scene target, soft bloom, and one final pass that adds bloom, grades, vignettes, tone maps and dithers. */
import * as THREE from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'
import type { Quality } from './types.ts'

const VERTEX = 'precision highp float; attribute vec3 position; attribute vec2 uv; varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }'
const raw = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>, blending: THREE.Blending = THREE.NoBlending): THREE.RawShaderMaterial =>
  new THREE.RawShaderMaterial({ vertexShader: VERTEX, fragmentShader: `precision highp float; varying vec2 vUv;\n${fragmentShader}`, uniforms, blending, depthTest: false, depthWrite: false, toneMapped: false, transparent: blending !== THREE.NoBlending })

/** 13 taps in five overlapping boxes; the first step also keeps only bright light and tames single hot pixels. */
const DOWN = /* glsl */ `
uniform sampler2D tMap; uniform vec2 uTexel; uniform float uFirst;
vec3 tap(float x, float y) { return min(texture2D(tMap, vUv + vec2(x, y) * uTexel).rgb, vec3(40.0)); }
vec3 bright(vec3 c) {
  float l = max(c.r, max(c.g, c.b)), knee = clamp(l - 0.75, 0.0, 0.7);
  return c * max(l - 1.1, knee * knee / 1.4) / max(l, 1e-4);
}
float weight(vec3 c) { return 1.0 / (1.0 + max(c.r, max(c.g, c.b))); }
void main() {
  vec3 a = tap(-2.0, 2.0), b = tap(0.0, 2.0), c = tap(2.0, 2.0), d = tap(-2.0, 0.0), e = tap(0.0, 0.0), f = tap(2.0, 0.0);
  vec3 g = tap(-2.0, -2.0), h = tap(0.0, -2.0), i = tap(2.0, -2.0), j = tap(-1.0, 1.0), k = tap(1.0, 1.0), l = tap(-1.0, -1.0), m = tap(1.0, -1.0);
  vec3 o;
  if (uFirst > 0.5) {
    vec3 p0 = bright((j + k + l + m) * 0.25), p1 = bright((a + b + d + e) * 0.25), p2 = bright((b + c + e + f) * 0.25), p3 = bright((d + e + g + h) * 0.25), p4 = bright((e + f + h + i) * 0.25);
    float w0 = 0.5 * weight(p0), w1 = 0.125 * weight(p1), w2 = 0.125 * weight(p2), w3 = 0.125 * weight(p3), w4 = 0.125 * weight(p4);
    o = (p0 * w0 + p1 * w1 + p2 * w2 + p3 * w3 + p4 * w4) / (w0 + w1 + w2 + w3 + w4);
  } else o = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  gl_FragColor = vec4(o, 1.0);
}`
const UP = /* glsl */ `
uniform sampler2D tMap; uniform vec2 uTexel; uniform float uGain;
vec3 tap(float x, float y) { return texture2D(tMap, vUv + vec2(x, y) * uTexel).rgb; }
void main() {
  vec3 o = tap(0.0, 0.0) * 4.0 + (tap(-1.0, 0.0) + tap(1.0, 0.0) + tap(0.0, 1.0) + tap(0.0, -1.0)) * 2.0 + tap(-1.0, 1.0) + tap(1.0, 1.0) + tap(-1.0, -1.0) + tap(1.0, -1.0);
  gl_FragColor = vec4(o / 16.0 * uGain, 1.0);
}`
const FINAL = /* glsl */ `
uniform sampler2D tScene, tBloom; uniform float uBloom, uVignette, uAspect;
#include <tonemapping_pars_fragment>
#include <colorspace_pars_fragment>
float hash(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  vec3 c = clamp(texture2D(tScene, vUv).rgb, 0.0, 64.0) + texture2D(tBloom, vUv).rgb * uBloom;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  // Film-like split: shadows a touch cool, highlights a touch warm, colour slightly held back.
  c = mix(vec3(l), c, 0.95) * mix(vec3(0.97, 0.995, 1.035), vec3(1.018, 1.0, 0.978), smoothstep(0.015, 0.6, l));
  vec2 q = (vUv - 0.5) * vec2(mix(1.0, uAspect, 0.5), 1.0);
  c *= 1.0 - uVignette * smoothstep(0.32, 0.95, length(q));
  c = sRGBTransferOETF(vec4(ACESFilmicToneMapping(c), 1.0)).rgb;
  gl_FragColor = vec4(c + (hash(gl_FragCoord.xy) - 0.5) / 255.0, 1.0);
}`

/** What the renderer applies when a scene is drawn straight to the screen; the film stage matches it. */
export const TONE_MAPPING = THREE.ACESFilmicToneMapping

export class Film {
  /** Where scenes are drawn. Null = straight to the screen (low quality, or no float targets). */
  readonly target: THREE.WebGLRenderTarget | null
  bloom = 0.16
  vignette = 0.24
  private readonly renderer: THREE.WebGLRenderer
  private readonly chain: THREE.WebGLRenderTarget[] = []
  private readonly down = raw(DOWN, { tMap: { value: null }, uTexel: { value: new THREE.Vector2() }, uFirst: { value: 0 } })
  private readonly up = raw(UP, { tMap: { value: null }, uTexel: { value: new THREE.Vector2() }, uGain: { value: 1 } }, THREE.AdditiveBlending)
  private readonly final = raw(FINAL, { tScene: { value: null }, tBloom: { value: null }, uBloom: { value: 0 }, uVignette: { value: 0 }, uAspect: { value: 1 }, toneMappingExposure: { value: 1 } })
  private readonly quad = new FullScreenQuad(this.down)

  constructor(renderer: THREE.WebGLRenderer, quality: Quality) {
    this.renderer = renderer
    const float = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float')
    if (quality === 'low' || !float) { this.target = null; return }
    this.target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: quality === 'high' ? 4 : 2 })
    this.target.texture.name = 'film'
    for (let i = 0; i < (quality === 'high' ? 6 : 5); i++) this.chain.push(new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false }))
  }
  /** Drawing-buffer pixels. */
  setSize(width: number, height: number): void {
    this.target?.setSize(width, height)
    this.chain.forEach((t, i) => t.setSize(Math.max(2, width >> (i + 1)), Math.max(2, height >> (i + 1))))
    this.final.uniforms['uAspect']!.value = width / Math.max(1, height)
  }
  render(scene: THREE.Scene, camera: THREE.Camera): void {
    const { renderer, target, chain, down, up, final } = this
    renderer.setRenderTarget(target)
    renderer.render(scene, camera)
    if (!target) return
    const auto = renderer.autoClear
    renderer.autoClear = false
    let from: THREE.WebGLRenderTarget = target
    for (let i = 0; i < chain.length; i++) {
      this.draw(down, from, chain[i]!, i === 0 ? 1 : 0)
      from = chain[i]!
    }
    for (let i = chain.length - 2; i >= 0; i--) this.draw(up, chain[i + 1]!, chain[i]!, 0)
    const u = final.uniforms
    u['tScene']!.value = target.texture
    u['tBloom']!.value = chain[0]!.texture
    u['uBloom']!.value = this.bloom
    u['uVignette']!.value = this.vignette
    u['toneMappingExposure']!.value = renderer.toneMappingExposure
    renderer.setRenderTarget(null)
    this.quad.material = final
    this.quad.render(renderer)
    renderer.autoClear = auto
  }
  private draw(material: THREE.RawShaderMaterial, from: THREE.WebGLRenderTarget, to: THREE.WebGLRenderTarget, first: number): void {
    const u = material.uniforms
    u['tMap']!.value = from.texture
    ;(u['uTexel']!.value as THREE.Vector2).set(1 / from.width, 1 / from.height)
    if (material === this.down) u['uFirst']!.value = first
    this.renderer.setRenderTarget(to)
    this.quad.material = material
    this.quad.render(this.renderer)
  }
  dispose(): void {
    this.target?.dispose()
    for (const t of this.chain) t.dispose()
    this.down.dispose(); this.up.dispose(); this.final.dispose(); this.quad.dispose()
  }
}
