/**
 * Turns per-cell values into smooth cube maps on the graphics card. Every cell is drawn as a soft round splat, so no
 * cell edge survives, and the ground shape gets its ridges and inlets here once instead of in every frame.
 */
import * as THREE from 'three'
import type { Grid } from '../../../sim/core/grid.ts'
import { GLSL_SHAPE, kernelReach, type PlanetShape } from './planetShape.ts'

type Axis = [number, number, number]
/** Centre, s and t axes of the six cube faces, as WebGL defines them. */
export const FACES: [Axis, Axis, Axis][] = [
  [[1, 0, 0], [0, 0, -1], [0, -1, 0]], [[-1, 0, 0], [0, 0, 1], [0, -1, 0]],
  [[0, 1, 0], [1, 0, 0], [0, 0, 1]], [[0, -1, 0], [1, 0, 0], [0, 0, -1]],
  [[0, 0, 1], [1, 0, 0], [0, -1, 0]], [[0, 0, -1], [-1, 0, 0], [0, -1, 0]],
]

const TEX_WIDTH = 256
export class CellTexture {
  readonly texture: THREE.DataTexture
  readonly data: Float32Array
  constructor(count: number) {
    const rows = Math.ceil(count / TEX_WIDTH)
    this.data = new Float32Array(TEX_WIDTH * rows * 4)
    this.texture = new THREE.DataTexture(this.data, TEX_WIDTH, rows, THREE.RGBAFormat, THREE.FloatType)
    this.texture.needsUpdate = true
  }
}

export function cubeTarget(size: number, mipmaps = false): THREE.WebGLCubeRenderTarget {
  const t = new THREE.WebGLCubeRenderTarget(size, {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, generateMipmaps: mipmaps,
    minFilter: mipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter, magFilter: THREE.LinearFilter,
  })
  t.texture.mipmapsAutoUpdate = false
  if (mipmaps) t.texture.anisotropy = 4
  return t
}

const SPLAT_VERTEX = /* glsl */ `
attribute float aCell;
uniform sampler2D tCells, tData; uniform vec3 uM, uS, uT; uniform float uReach;
varying vec3 vP; flat varying vec3 vC; flat varying vec4 vD;
void main() {
  int i = int(aCell); ivec2 at = ivec2(i % ${TEX_WIDTH}, i / ${TEX_WIDTH});
  vC = texelFetch(tCells, at, 0).xyz; vD = texelFetch(tData, at, 0);
  vec3 x = normalize(abs(vC.y) < 0.9 ? cross(vec3(0, 1, 0), vC) : cross(vec3(1, 0, 0), vC)), y = cross(vC, x);
  vP = vC + (x * position.x + y * position.y) * uReach * 1.03;
  gl_Position = vec4(dot(vP, uS), dot(vP, uT), 0.0, dot(vP, uM));
}`
/** WEIGHT: 0 = store the weights alone, 1 = three fields and the weight, 2 = four fields already divided by the weight. */
const SPLAT_FRAGMENT = /* glsl */ `
uniform float uReach; uniform samplerCube tWeight;
varying vec3 vP; flat varying vec3 vC; flat varying vec4 vD;
void main() {
  vec3 n = normalize(vP), d = n - vC;
  float t = 1.0 - dot(d, d) / (uReach * uReach);
  if (t <= 0.0) discard;
  float w = t * t * t;
#if WEIGHT == 0
  gl_FragColor = vec4(w);
#elif WEIGHT == 1
  gl_FragColor = vec4(vD.rgb, 1.0) * w;
#else
  gl_FragColor = vD * (w / texture(tWeight, n).r);
#endif
}`
const FACE_VERTEX = /* glsl */ `
uniform vec3 uM, uS, uT; varying vec3 vP;
void main() { vP = uM + uS * position.x + uT * position.y; gl_Position = vec4(position.xy, 0.0, 1.0); }`
/** rgba = surface height in radii, coast (+ land), ridge or valley, water depth in km. */
const FORM_FRAGMENT = /* glsl */ `
uniform samplerCube tField; uniform float uScale;
varying vec3 vP;
${GLSL_SHAPE}
void main() {
  vec3 n = normalize(vP);
  vec4 f = texture(tField, n); f.rgb /= f.a;
  // The sea is flat and its shores rise from zero; lakes keep the height of their surroundings.
  float c = coastAt(n, f.y), rd = ridges(n), lake = (1.0 - smoothstep(-0.4, -0.05, f.z)), km = max(f.x, 0.0) * mix(smoothstep(0.0, 0.16, c), 1.0, lake);
  float land = max(0.006, km + (0.03 + 0.75 * max(f.z, 0.0)) * rd * smoothstep(0.02, 0.55, c));
  float sea = min(f.x, 0.0) / 0.3, depth = (sea * sea * (1.0 + 0.35 * rd) + 0.045 + 0.22 * lake) * (1.0 - smoothstep(-0.32, 0.0, c));
  gl_FragColor = vec4((c > 0.0 ? land : km) * uScale, c, rd, depth);
}`
/** rgb = slope vector along the ground (height gained per unit of travel), a = ruggedness. */
const SLOPE_FRAGMENT = /* glsl */ `
uniform samplerCube tForm, tField; uniform float uTexel;
varying vec3 vP;
void main() {
  vec3 n = normalize(vP);
  vec3 x = normalize(abs(n.y) < 0.9 ? cross(vec3(0, 1, 0), n) : cross(vec3(1, 0, 0), n)), y = cross(n, x);
  float e = uTexel, l = texture(tForm, n - x * e).r, r = texture(tForm, n + x * e).r, d = texture(tForm, n - y * e).r, u = texture(tForm, n + y * e).r;
  vec4 f = texture(tField, n);
  gl_FragColor = vec4((x * (r - l) + y * (u - d)) / (2.0 * e), max(f.z, 0.0) / f.a);
}`

const ADDITIVE = {
  blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
  depthTest: false, depthWrite: false, transparent: true, side: THREE.DoubleSide,
} as const

/** Owns the shaders and per-face splat lists for one grid. Draws only when asked. */
export class PlanetBaker {
  private readonly renderer: THREE.WebGLRenderer
  private readonly cells: CellTexture
  private readonly quad = new THREE.PlaneGeometry(2, 2)
  private readonly faces: THREE.InstancedBufferGeometry[]
  private readonly mesh = new THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>()
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.Camera()
  private readonly weight = cubeTarget(256)
  private readonly face = { uM: { value: new THREE.Vector3() }, uS: { value: new THREE.Vector3() }, uT: { value: new THREE.Vector3() } }
  private readonly splats: THREE.ShaderMaterial[]
  private readonly form: THREE.ShaderMaterial
  private readonly slope: THREE.ShaderMaterial
  private weighted = false

  constructor(renderer: THREE.WebGLRenderer, grid: Grid, noise: THREE.Data3DTexture) {
    this.renderer = renderer
    this.cells = new CellTexture(grid.count)
    for (let c = 0; c < grid.count; c++) for (let k = 0; k < 3; k++) this.cells.data[c * 4 + k] = grid.pos[c * 3 + k]!
    const reach = kernelReach(grid)
    const uniforms = { ...this.face, tCells: { value: this.cells.texture }, tData: { value: this.cells.texture }, uReach: { value: reach }, tWeight: { value: null as THREE.Texture | null } }
    this.splats = [0, 1, 2].map((w) => new THREE.ShaderMaterial({ ...ADDITIVE, defines: { WEIGHT: w }, uniforms: { ...uniforms, tData: { value: this.cells.texture }, tWeight: { value: w === 2 ? this.weight.texture : null } }, vertexShader: SPLAT_VERTEX, fragmentShader: SPLAT_FRAGMENT }))
    const flat = { depthTest: false, depthWrite: false, side: THREE.DoubleSide, vertexShader: FACE_VERTEX } as const
    this.form = new THREE.ShaderMaterial({ ...flat, uniforms: { ...this.face, tField: { value: null }, tNoise: { value: noise }, uSeed: { value: new THREE.Vector3() }, uSpacing: { value: 1 }, uScale: { value: 1 } }, fragmentShader: FORM_FRAGMENT })
    this.slope = new THREE.ShaderMaterial({ ...flat, uniforms: { ...this.face, tForm: { value: null }, tField: { value: null }, uTexel: { value: 1 } }, fragmentShader: SLOPE_FRAGMENT })
    this.mesh.frustumCulled = false
    this.scene.add(this.mesh)
    this.scene.matrixWorldAutoUpdate = false
    // A splat belongs to every face its square may touch.
    this.faces = FACES.map(([m, s, t]) => {
      const P = grid.pos, ids: number[] = []
      for (let c = 0; c < grid.count; c++) {
        const x = P[c * 3]!, y = P[c * 3 + 1]!, z = P[c * 3 + 2]!
        const d = m[0] * x + m[1] * y + m[2] * z
        if (d > 0.3 && Math.max(Math.abs(s[0] * x + s[1] * y + s[2] * z), Math.abs(t[0] * x + t[1] * y + t[2] * z)) < d + reach * 2.2) ids.push(c)
      }
      const g = new THREE.InstancedBufferGeometry()
      g.setAttribute('position', this.quad.getAttribute('position'))
      g.setIndex(this.quad.index)
      g.setAttribute('aCell', new THREE.InstancedBufferAttribute(Float32Array.from(ids), 1))
      g.instanceCount = ids.length
      return g
    })
  }

  /** Runs `draw` with the renderer's own state put back afterwards. */
  private guarded(draw: () => void): void {
    const r = this.renderer, target = r.getRenderTarget(), face = r.getActiveCubeFace(), level = r.getActiveMipmapLevel()
    const auto = r.autoClear, shadows = r.shadowMap.autoUpdate, color = r.getClearColor(new THREE.Color()), alpha = r.getClearAlpha()
    r.autoClear = true
    r.shadowMap.autoUpdate = false
    r.setClearColor(0x000000, 0)
    draw()
    r.setRenderTarget(target, face, level)
    r.setClearColor(color, alpha)
    r.autoClear = auto
    r.shadowMap.autoUpdate = shadows
  }
  private render(target: THREE.WebGLCubeRenderTarget, material: THREE.ShaderMaterial, geometry?: THREE.BufferGeometry[]): void {
    this.mesh.material = material
    for (let i = 0; i < 6; i++) {
      const [m, s, t] = FACES[i]!
      this.face.uM.value.set(...m); this.face.uS.value.set(...s); this.face.uT.value.set(...t)
      this.mesh.geometry = geometry ? geometry[i]! : this.quad
      target.texture.mipmapsAutoUpdate = i === 5
      this.renderer.setRenderTarget(target, i)
      this.renderer.render(this.scene, this.camera)
    }
    target.texture.mipmapsAutoUpdate = false
  }

  /** Everything drawn so far is gone (lost context). */
  forget(): void { this.weighted = false }

  /** Blends four per-cell values into a cube map. */
  splat(source: CellTexture, target: THREE.WebGLCubeRenderTarget): void {
    this.guarded(() => {
      if (!this.weighted) this.render(this.weight, this.splats[0]!, this.faces)
      this.weighted = true
      this.splats[2]!.uniforms['tData']!.value = source.texture
      this.render(target, this.splats[2]!, this.faces)
    })
  }

  /** Ground height, coast, ridges and depth into `form`; slopes and ruggedness into `slope`. */
  sculpt(shape: PlanetShape, form: THREE.WebGLCubeRenderTarget, slope: THREE.WebGLCubeRenderTarget): void {
    const n = shape.height.length, source = new CellTexture(n), field = cubeTarget(form.width)
    for (let c = 0; c < n; c++) { source.data[c * 4] = shape.height[c]!; source.data[c * 4 + 1] = shape.coast[c]!; source.data[c * 4 + 2] = shape.rugged[c]! }
    this.guarded(() => {
      this.splats[1]!.uniforms['tData']!.value = source.texture
      this.render(field, this.splats[1]!, this.faces)
      const f = this.form.uniforms, s = this.slope.uniforms
      f['tField']!.value = field.texture
      ;(f['uSeed']!.value as THREE.Vector3).fromArray(shape.seed)
      f['uSpacing']!.value = shape.spacing
      f['uScale']!.value = shape.scale
      this.render(form, this.form)
      s['tForm']!.value = form.texture
      s['tField']!.value = field.texture
      s['uTexel']!.value = (Math.PI / 2 / form.width) * 0.9
      this.render(slope, this.slope)
      f['tField']!.value = s['tForm']!.value = s['tField']!.value = null
    })
    this.splats[1]!.uniforms['tData']!.value = this.cells.texture
    source.texture.dispose()
    field.dispose()
  }

  dispose(): void {
    this.cells.texture.dispose()
    this.weight.dispose()
    this.quad.dispose()
    for (const g of this.faces) g.dispose()
    for (const m of [...this.splats, this.form, this.slope]) m.dispose()
  }
}
