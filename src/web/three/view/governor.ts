/** Picks a quality for the machine, then trades resolution against frame time. */
import type { Quality } from '../types.ts'

/** Reads the graphics adapter from a throwaway context. */
export function detectQuality(): Quality {
  const gl = document.createElement('canvas').getContext('webgl2')
  if (!gl) return 'low'
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
  gl.getExtension('WEBGL_lose_context')?.loseContext()
  if (/swiftshader|llvmpipe|software|basic render/i.test(name)) return 'low'
  const phone = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820
  if (/nvidia|geforce|rtx|gtx|quadro|radeon (rx|pro)|apple m\d|arc\(tm\) a/i.test(name)) return 'high'
  if (/apple gpu/i.test(name)) return phone ? 'medium' : 'high'
  if (/adreno \(tm\) [1-5]\d\d|mali-[4t]|mali-g[357]\d\b|powervr|hd graphics|uhd graphics/i.test(name)) return 'low'
  return 'medium'
}

const WINDOW = 1100
export class Governor {
  /** Resolution now, as a pixel ratio. */
  ratio: number
  private readonly max: number
  private readonly min: number
  private sum = 0
  private count = 0
  private slow = 0
  private good = 0
  private starved = 0
  private retryAt = 0
  private quiet = 0

  constructor(max: number, min: number) {
    this.max = max
    this.min = Math.min(min, max)
    this.ratio = max
  }
  /** Ignore the next moments: something heavy is being built. */
  rest(ms = 1500): void { this.quiet = ms; this.sum = this.count = 0 }
  /** Feed one frame time. 'resize' = `ratio` changed; 'starved' = still slow at the lowest resolution. */
  sample(ms: number, now: number): 'resize' | 'starved' | null {
    if (ms > 1000) return null
    if (this.quiet > 0) { this.quiet -= ms; return null }
    this.sum += ms
    this.count++
    if (this.sum < WINDOW) return null
    const mean = this.sum / this.count
    this.sum = this.count = 0
    if (mean > 23) {
      this.good = 0
      if (++this.slow < 2) return null
      this.slow = 0
      if (this.ratio > this.min) {
        this.ratio = Math.max(this.min, this.ratio * (mean > 34 ? 0.76 : 0.87))
        this.retryAt = now + 45_000
        return 'resize'
      }
      return ++this.starved >= 3 && mean > 30 ? 'starved' : null
    }
    this.slow = this.starved = 0
    if (mean > 18.5 || this.ratio >= this.max || now < this.retryAt || ++this.good < 5) return null
    this.good = 0
    this.ratio = Math.min(this.max, this.ratio * 1.15)
    this.retryAt = now + 12_000
    return 'resize'
  }
}
