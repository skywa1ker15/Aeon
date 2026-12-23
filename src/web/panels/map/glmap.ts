/**
 * Draws the planet as triangles in projection space with WebGL 2. The graphics card interpolates
 * between cells at device resolution, so any zoom is sharp and a pan costs one uniform.
 */
import { HAZARD_KINDS } from '../../../sim/constants.ts'
import { bitHas } from '../../../sim/core/bitset.ts'
import { cellSizeKm } from '../../../sim/core/geo.ts'
import { MAX_NEIGHBORS } from '../../../sim/core/grid.ts'
import type { Planet, World } from '../../../sim/types.ts'
import { buildGeometry, lowerBound, VERTEX_WORDS } from './geometry.ts'
import type { MapGeometry } from './geometry.ts'
import { SEA_DEEP, SEA_SHALLOW } from './layers.ts'
import type { LayerView } from './layers.ts'
import { HAZARD_COLORS, hexRgb } from './palette.ts'
import type { Rgb } from './palette.ts'
import { FRAGMENT, VERTEX } from './shaders.ts'

const UNITS = { uGround: 0, uColor: 1, uInfo: 2 } as const
const UNIFORMS = ['uGround', 'uColor', 'uInfo', 'uView', 'uCentre', 'uShift', 'uCrisp', 'uLine', 'uNatural', 'uMasked', 'uCompare', 'uDetail', 'uCell', 'uDpr', 'uFocus', 'uShallow', 'uDeep', 'uTintA', 'uTintB', 'uHazard'] as const
/** Corners near the poles span a wide angle, so this much of each side is drawn again across the map edge. */
const SEAM = 1

export interface Surface {
  world: World
  layer: LayerView
  /** Map ids limiting the view: none, one viewer, or two to compare. */
  maps: number[]
  tints: [Rgb, Rgb]
  hazards: boolean
  /** Highlighted category of the layer, 0 = none. */
  focus: number
  detail: number
}
/** Camera in map units; `scale` is device pixels per unit. */
export interface Camera { x: number; y: number; scale: number; centre: number }

/** Where the coast runs between cells: positive on land, negative on water. Steep land pushes it outward, neighbours round it off. */
export function shoreLine(p: Planet): Float32Array {
  const g = p.grid, raw = new Float32Array(g.count), out = new Float32Array(g.count)
  for (let c = 0; c < g.count; c++) {
    const a = p.elevation[c]! - p.seaLevel
    raw[c] = p.water[c] === 0 ? Math.max(0.3, Math.min(1, a / 500)) : p.water[c] === 3 ? -0.6 : -Math.max(0.3, Math.min(1, -a / 900))
  }
  for (let c = 0; c < g.count; c++) {
    let sum = 0, n = 0
    for (let k = 0; k < MAX_NEIGHBORS; k++) { const o = g.neighbors[c * MAX_NEIGHBORS + k]!; if (o >= 0) { sum += raw[o]!; n++ } }
    const v = raw[c]! * 0.5 + (sum / n) * 0.5
    out[c] = p.water[c] === 0 ? Math.max(0.12, v) : Math.min(-0.12, v)
  }
  return out
}

export class GlMap {
  private gl: WebGL2RenderingContext
  private at = {} as Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>
  private textures: WebGLTexture[] = []
  private buffer: WebGLBuffer
  private geometry: MapGeometry | null = null
  private surface: Surface | null = null

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, powerPreference: 'low-power', preserveDrawingBuffer: false })
    if (!gl) throw new Error('WebGL 2 is not available')
    this.gl = gl
    const program = gl.createProgram()
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const s = gl.createShader(type)!
      gl.shaderSource(s, source)
      gl.compileShader(s)
      gl.attachShader(program, s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s) ?? 'shader failed')
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(program) ?? 'link failed')
    gl.useProgram(program)
    for (const u of UNIFORMS) this.at[u] = gl.getUniformLocation(program, u)
    for (const [name, unit] of Object.entries(UNITS)) {
      const t = gl.createTexture()
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, t)
      for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST)
      gl.uniform1i(this.at[name as keyof typeof UNITS], unit)
      this.textures.push(t)
    }
    this.buffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
    gl.enableVertexAttribArray(0)
    gl.enableVertexAttribArray(1)
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, VERTEX_WORDS * 4, 0)
    gl.vertexAttribIPointer(1, 3, gl.UNSIGNED_INT, VERTEX_WORDS * 4, 16)
    const rgb = (u: 'uShallow' | 'uDeep', hex: string): void => gl.uniform3fv(this.at[u], hexRgb(hex).map((x) => x / 255))
    rgb('uShallow', SEA_SHALLOW)
    rgb('uDeep', SEA_DEEP)
    gl.uniform3fv(this.at.uHazard, HAZARD_COLORS.flatMap((h) => hexRgb(h).map((x) => x / 255)))
  }

  setSurface(s: Surface): void {
    const { gl } = this, p = s.world.planet, g = p.grid
    const geometry = buildGeometry(g)
    if (geometry !== this.geometry) {
      this.geometry = geometry
      gl.bufferData(gl.ARRAY_BUFFER, geometry.data, gl.STATIC_DRAW)
    }
    if (this.surface?.world !== s.world || this.surface.layer !== s.layer) {
      this.upload(UNITS.uGround, gl.RGBA32F, gl.RGBA, gl.FLOAT, groundOf(p), 4)
      this.upload(UNITS.uColor, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, s.layer.colors, 4)
    }
    const info = new Uint32Array(g.count * 2)
    const [a, b] = s.maps.map((id) => s.world.maps.get(id)?.cells)
    for (let c = 0; c < g.count; c++) {
      info[c * 2] = s.layer.category?.[c] ?? 0
      info[c * 2 + 1] = (p.water[c] === 0 ? 1 : 0) | (a && bitHas(a, c) ? 2 : 0) | (b && bitHas(b, c) ? 4 : 0)
    }
    if (s.hazards) for (const h of s.world.hazards) for (const c of h.cells) info[c * 2 + 1] = (info[c * 2 + 1]! & 7) | ((HAZARD_KINDS.indexOf(h.kind) + 1) << 4)
    this.upload(UNITS.uInfo, gl.RG32UI, gl.RG_INTEGER, gl.UNSIGNED_INT, info, 2)
    gl.uniform1i(this.at.uCrisp, +s.layer.crisp)
    gl.uniform1i(this.at.uLine, +s.layer.line)
    gl.uniform1i(this.at.uNatural, +s.layer.natural)
    gl.uniform1i(this.at.uMasked, +(s.maps.length > 0))
    gl.uniform1i(this.at.uCompare, +(s.maps.length > 1))
    gl.uniform1f(this.at.uDetail, s.detail)
    gl.uniform1ui(this.at.uFocus, s.focus)
    gl.uniform3fv(this.at.uTintA, s.tints[0].map((x) => x / 255))
    gl.uniform3fv(this.at.uTintB, s.tints[1].map((x) => x / 255))
    this.surface = s
  }

  private upload(unit: number, internal: number, format: number, type: number, data: Float32Array | Uint8Array | Uint32Array, parts: number): void {
    const { gl } = this, width = 256, height = Math.ceil(data.length / parts / width)
    const padded = data.length === width * height * parts ? data : new (data.constructor as Uint8ArrayConstructor)(width * height * parts)
    if (padded !== data) padded.set(data as Uint8Array)
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, width, height, 0, format, type, padded as Uint8Array<ArrayBuffer>)
  }

  draw(cam: Camera, dpr: number): void {
    const { gl, geometry, surface } = this
    if (!geometry || !surface) return
    const w = gl.canvas.width, h = gl.canvas.height
    gl.viewport(0, 0, w, h)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.uniform4f(this.at.uView, cam.x, cam.y, (2 * cam.scale) / w, (2 * cam.scale) / h)
    gl.uniform1f(this.at.uCentre, cam.centre)
    gl.uniform1f(this.at.uDpr, dpr)
    gl.uniform1f(this.at.uCell, (cam.scale / dpr) * (cellSizeKm(surface.world.planet) / surface.world.planet.radiusKm))
    gl.uniform1f(this.at.uShift, 0)
    gl.drawArrays(gl.TRIANGLES, 0, geometry.vertices)
    // The strip around the map edge again, moved to the other side.
    gl.uniform1f(this.at.uShift, 1)
    const edge = cam.centre + Math.PI
    for (const mid of [edge - 2 * Math.PI, edge, edge + 2 * Math.PI]) {
      const from = lowerBound(geometry.order, mid - SEAM), to = lowerBound(geometry.order, mid + SEAM)
      if (to > from) gl.drawArrays(gl.TRIANGLES, from * 3, (to - from) * 3)
    }
  }

  /** Blocks until the card has finished; used to measure. */
  finish(): void { this.gl.readPixels(0, 0, 1, 1, this.gl.RGBA, this.gl.UNSIGNED_BYTE, new Uint8Array(4)) }

  dispose(): void {
    for (const t of this.textures) this.gl.deleteTexture(t)
    this.gl.deleteBuffer(this.buffer)
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}

/** Altitude, slope toward east and north (rise over run), and the coast value of every cell. */
function groundOf(p: Planet): Float32Array {
  const g = p.grid, out = new Float32Array(g.count * 4), shore = shoreLine(p), metres = p.radiusKm * 1000
  for (let c = 0; c < g.count; c++) {
    const x = g.pos[c * 3]!, y = g.pos[c * 3 + 1]!, z = g.pos[c * 3 + 2]!
    // East is up x outward; north completes the frame. At the poles any direction will do.
    const r = Math.hypot(x, z) || 1, ex = z / r, ez = -x / r
    const nx = y * ez, nz = -y * ex
    let ee = 0, en = 0, nn = 0, he = 0, hn = 0
    for (let k = 0; k < MAX_NEIGHBORS; k++) {
      const o = g.neighbors[c * MAX_NEIGHBORS + k]!
      if (o < 0) continue
      const dx = g.pos[o * 3]! - x, dy = g.pos[o * 3 + 1]! - y, dz = g.pos[o * 3 + 2]! - z
      const e = (dx * ex + dz * ez) * metres, n = (dx * nx + dy * r + dz * nz) * metres, h = p.elevation[o]! - p.elevation[c]!
      ee += e * e; en += e * n; nn += n * n; he += h * e; hn += h * n
    }
    const det = ee * nn - en * en || 1
    out[c * 4] = p.elevation[c]! - p.seaLevel
    out[c * 4 + 1] = (he * nn - hn * en) / det
    out[c * 4 + 2] = (hn * ee - he * en) / det
    out[c * 4 + 3] = shore[c]!
  }
  return out
}
