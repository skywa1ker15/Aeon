import * as THREE from 'three'
import { Rng } from '../../../sim/core/rng.ts'

/** Adds one octave of tileable gradient noise (`period` lattice cells per side) to a cube of n³ samples. */
function addOctave(out: Float32Array, n: number, period: number, amp: number, rng: Rng): void {
  const grad = new Float32Array(period ** 3 * 3)
  for (let i = 0; i < grad.length; i += 3) {
    const z = rng.next() * 2 - 1, a = rng.next() * Math.PI * 2, r = Math.sqrt(1 - z * z)
    grad[i] = r * Math.cos(a); grad[i + 1] = r * Math.sin(a); grad[i + 2] = z
  }
  const lo = new Int32Array(n), hi = new Int32Array(n), f = new Float32Array(n), e = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const p = (i * period) / n, k = Math.floor(p), t = p - k
    lo[i] = k; hi[i] = (k + 1) % period; f[i] = t; e[i] = t * t * t * (t * (t * 6 - 15) + 10)
  }
  const dot = (x: number, y: number, z: number, dx: number, dy: number, dz: number): number => {
    const o = ((z * period + y) * period + x) * 3
    return grad[o]! * dx + grad[o + 1]! * dy + grad[o + 2]! * dz
  }
  let at = 0
  for (let k = 0; k < n; k++) {
    const z0 = lo[k]!, z1 = hi[k]!, fz = f[k]!, ez = e[k]!
    for (let j = 0; j < n; j++) {
      const y0 = lo[j]!, y1 = hi[j]!, fy = f[j]!, ey = e[j]!
      for (let i = 0; i < n; i++, at++) {
        const x0 = lo[i]!, x1 = hi[i]!, fx = f[i]!, ex = e[i]!
        const a = dot(x0, y0, z0, fx, fy, fz), b = dot(x1, y0, z0, fx - 1, fy, fz)
        const c = dot(x0, y1, z0, fx, fy - 1, fz), d = dot(x1, y1, z0, fx - 1, fy - 1, fz)
        const g = dot(x0, y0, z1, fx, fy, fz - 1), h = dot(x1, y0, z1, fx - 1, fy, fz - 1)
        const p = dot(x0, y1, z1, fx, fy - 1, fz - 1), q = dot(x1, y1, z1, fx - 1, fy - 1, fz - 1)
        const near = a + (b - a) * ex, near2 = c + (d - c) * ex, far = g + (h - g) * ex, far2 = p + (q - p) * ex
        const u = near + (near2 - near) * ey, v = far + (far2 - far) * ey
        out[at]! += (u + (v - u) * ez) * amp
      }
    }
  }
}

/** Distance to the nearest of one jittered point per lattice cell, inverted: round billows for convective cloud. */
function billows(n: number, period: number, rng: Rng): Float32Array {
  const pts = new Float32Array(period ** 3 * 3)
  for (let i = 0; i < pts.length; i++) pts[i] = rng.next()
  const out = new Float32Array(n ** 3)
  const wrap = (c: number): number => ((c + period) % period) * 3
  // The 27 lattice cells around each sample change only once per cell, so gather them per block.
  const near = new Float32Array(81)
  for (let cz = 0; cz < period; cz++) for (let cy = 0; cy < period; cy++) for (let cx = 0; cx < period; cx++) {
    let m = 0
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const o = (wrap(cz + dz) * period + wrap(cy + dy)) * period + wrap(cx + dx)
      near[m++] = cx + dx + pts[o]!; near[m++] = cy + dy + pts[o + 1]!; near[m++] = cz + dz + pts[o + 2]!
    }
    const from = (c: number): number => Math.ceil((c * n) / period)
    for (let k = from(cz), k1 = from(cz + 1); k < k1; k++) for (let j = from(cy), j1 = from(cy + 1); j < j1; j++) for (let i = from(cx), i1 = from(cx + 1); i < i1; i++) {
      const x = (i * period) / n, y = (j * period) / n, z = (k * period) / n
      let best = 9
      for (let o = 0; o < 81; o += 3) {
        const ax = near[o]! - x, ay = near[o + 1]! - y, az = near[o + 2]! - z
        const d = ax * ax + ay * ay + az * az
        if (d < best) best = d
      }
      out[(k * n + j) * n + i] = -Math.sqrt(best)
    }
  }
  return out
}

/**
 * The one noise source of the sky: a tileable cube, so a single texture read yields several octaves.
 * R = detailed fractal noise, G and B = smooth noise for warping, A = billows.
 * Every channel is normalised to mean 0.5, standard deviation 0.2, so shader thresholds map to cloud cover.
 */
export function bakeNoise(seed: number, size: number): THREE.Data3DTexture {
  const rng = new Rng(seed)
  const fractal = (octaves: number): Float32Array => {
    const f = new Float32Array(size ** 3)
    for (let o = 0, amp = 1; o < octaves; o++, amp *= 0.55) addOctave(f, size, 4 << o, amp, rng)
    return f
  }
  // No octave may have fewer than three samples per lattice cell: the gaps would show as a combed, furry grain.
  const channels = [fractal(size > 32 ? 3 : 2), fractal(2), fractal(2), billows(size, size > 32 ? 9 : 6, rng)]
  const data = new Uint8Array(size ** 3 * 4)
  channels.forEach((ch, k) => {
    let mean = 0, sq = 0
    for (const v of ch) { mean += v; sq += v * v }
    mean /= ch.length
    const scale = 0.2 / Math.sqrt(sq / ch.length - mean * mean)
    for (let i = 0; i < ch.length; i++) data[i * 4 + k] = Math.max(0, Math.min(255, Math.round((0.5 + (ch[i]! - mean) * scale) * 255)))
  })
  const t = new THREE.Data3DTexture(data, size, size, size)
  t.format = THREE.RGBAFormat
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping
  t.minFilter = THREE.LinearMipmapLinearFilter
  t.magFilter = THREE.LinearFilter
  t.generateMipmaps = true
  t.needsUpdate = true
  return t
}
