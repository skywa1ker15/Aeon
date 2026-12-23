/** One tileable block of gradient noise, read by the shaders as a 3D texture and by the processor for matching ground heights. */
import * as THREE from 'three'
import { Rng } from '../../../sim/core/rng.ts'

const N = 64
/** Lattice cells per tile. Noise coordinates count lattice cells. */
const PERIOD = 12

let block: Uint8Array | null = null
/** RGBA per voxel: value, then its slope along x, y and z (divided by 3), each stored as -1..1 in a byte. */
function noiseBlock(): Uint8Array {
  if (block) return block
  const rng = new Rng(0x5eed)
  const grad = new Float32Array(PERIOD ** 3 * 3)
  for (let i = 0; i < grad.length; i += 3) {
    const z = rng.range(-1, 1), a = rng.next() * Math.PI * 2, r = Math.sqrt(1 - z * z)
    grad[i] = r * Math.cos(a); grad[i + 1] = r * Math.sin(a); grad[i + 2] = z
  }
  const lo = new Int32Array(N), hi = new Int32Array(N), f = new Float32Array(N), e = new Float32Array(N)
  for (let i = 0; i < N; i++) {
    const p = (i * PERIOD) / N, k = Math.floor(p), t = p - k
    lo[i] = k; hi[i] = (k + 1) % PERIOD; f[i] = t; e[i] = t * t * t * (t * (t * 6 - 15) + 10)
  }
  const dot = (x: number, y: number, z: number, dx: number, dy: number, dz: number): number => {
    const o = ((z * PERIOD + y) * PERIOD + x) * 3
    return grad[o]! * dx + grad[o + 1]! * dy + grad[o + 2]! * dz
  }
  const mix = (a: number, b: number, t: number): number => a + (b - a) * t
  const value = new Float32Array(N ** 3)
  for (let k = 0, at = 0; k < N; k++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++, at++) {
    const x0 = lo[i]!, x1 = hi[i]!, y0 = lo[j]!, y1 = hi[j]!, z0 = lo[k]!, z1 = hi[k]!, x = f[i]!, y = f[j]!, z = f[k]!, u = e[i]!, v = e[j]!
    const near = mix(mix(dot(x0, y0, z0, x, y, z), dot(x1, y0, z0, x - 1, y, z), u), mix(dot(x0, y1, z0, x, y - 1, z), dot(x1, y1, z0, x - 1, y - 1, z), u), v)
    const far = mix(mix(dot(x0, y0, z1, x, y, z - 1), dot(x1, y0, z1, x - 1, y, z - 1), u), mix(dot(x0, y1, z1, x, y - 1, z - 1), dot(x1, y1, z1, x - 1, y - 1, z - 1), u), v)
    value[at] = 1.55 * mix(near, far, e[k]!)
  }
  const out = new Uint8Array(N ** 3 * 4)
  const byte = (v: number): number => Math.round(127.5 + 127.5 * Math.max(-1, Math.min(1, v)))
  const at = (i: number, j: number, k: number): number => value[((k & (N - 1)) * N + (j & (N - 1))) * N + (i & (N - 1))]!
  const slope = N / (PERIOD * 2 * 3)
  for (let k = 0, o = 0; k < N; k++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++, o += 4) {
    out[o] = byte(at(i, j, k))
    out[o + 1] = byte((at(i + 1, j, k) - at(i - 1, j, k)) * slope)
    out[o + 2] = byte((at(i, j + 1, k) - at(i, j - 1, k)) * slope)
    out[o + 3] = byte((at(i, j, k + 1) - at(i, j, k - 1)) * slope)
  }
  return (block = out)
}

export function createNoiseTexture(): THREE.Data3DTexture {
  const t = new THREE.Data3DTexture(noiseBlock(), N, N, N)
  t.format = THREE.RGBAFormat
  t.type = THREE.UnsignedByteType
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping
  t.magFilter = THREE.LinearFilter
  t.minFilter = THREE.LinearMipmapLinearFilter
  t.generateMipmaps = true
  t.unpackAlignment = 1
  t.needsUpdate = true
  return t
}

/** The value channel at a point, filtered exactly as the graphics card does. */
export function noiseAt(x: number, y: number, z: number): number {
  const data = noiseBlock()
  const s = N / PERIOD
  const px = x * s - 0.5, py = y * s - 0.5, pz = z * s - 0.5
  const i = Math.floor(px), j = Math.floor(py), k = Math.floor(pz), u = px - i, v = py - j, w = pz - k
  const M = N - 1
  const x0 = i & M, x1 = (i + 1) & M, y0 = (j & M) * N, y1 = ((j + 1) & M) * N, z0 = (k & M) * N * N, z1 = ((k + 1) & M) * N * N
  const a = data[(z0 + y0 + x0) * 4]! * (1 - u) + data[(z0 + y0 + x1) * 4]! * u, b = data[(z0 + y1 + x0) * 4]! * (1 - u) + data[(z0 + y1 + x1) * 4]! * u
  const c = data[(z1 + y0 + x0) * 4]! * (1 - u) + data[(z1 + y0 + x1) * 4]! * u, d = data[(z1 + y1 + x0) * 4]! * (1 - u) + data[(z1 + y1 + x1) * 4]! * u
  return ((a * (1 - v) + b * v) * (1 - w) + (c * (1 - v) + d * v) * w) / 127.5 - 1
}

/** Turns the lattice between octaves so the tile never lines up with itself. Column-major, as GLSL reads it. */
export const TURN = [0.8, 0.36, -0.48, -0.6, 0.48, -0.64, 0, 0.8, 0.6] as const

/** noise(p).x is the value, .yzw its slope / 3. A slope read from a turned domain (TURN * p) turns back with `slope * TURN`. */
export const GLSL_NOISE = /* glsl */ `
uniform sampler3D tNoise;
const mat3 TURN = mat3(${TURN.map((v) => v.toFixed(3)).join(', ')});
vec4 noise(vec3 p) { return texture(tNoise, p / ${PERIOD.toFixed(1)}) * 2.0 - 1.0; }`
