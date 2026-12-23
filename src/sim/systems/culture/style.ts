/** Building plan and colours. The renderer reads culture.style; the texts describe the same plan. */
import { clamp01, lerp } from '../../core/dmath.ts'
import type { Rng } from '../../core/rng.ts'
import type { Culture } from '../../types.ts'
import { AXIS, variant } from './means.ts'
import type { Means } from './means.ts'

export type Wall = 'hide' | 'bark' | 'brush' | 'wattle' | 'earth' | 'timber' | 'mudbrick' | 'fieldstone' | 'stone' | 'brick' | 'concrete'
export interface Plan { wall: Wall; roof: Culture['style']['roof'] }

/** Walls follow what is at hand and known; roofs follow snow, rain and heat, then rank and belief. */
export function buildingPlan(m: Means, axes: ArrayLike<number>): Plan {
  const { land } = m
  const dry = land.rainMm < 420, cold = land.winterC < 1
  if (!m.has('shelter')) return { wall: 'brush', roof: 'thatch' }
  if (m.mobile) return m.hides && land.tempC < 20 ? { wall: 'hide', roof: 'conical' } : land.forest > 0.3 ? { wall: 'bark', roof: cold ? 'conical' : 'thatch' } : { wall: 'brush', roof: dry && !cold ? 'thatch' : 'conical' }
  const timber = m.wood && land.forest > 0.22 && m.has('hafting')
  const wall: Wall = m.has('concrete') && m.has('factories') ? 'concrete'
    : m.has('masonry') && m.stone && !(timber && cold) ? 'stone'
      : m.has('brickmaking') ? (dry && !m.has('kiln') ? 'mudbrick' : timber && cold ? 'timber' : 'brick')
        : dry ? 'earth' : timber ? 'timber' : land.rugged > 0.3 && m.stone ? 'fieldstone' : 'wattle'
  const heavy = wall !== 'wattle' && wall !== 'earth'
  if (wall === 'concrete') return { wall, roof: cold ? 'gable' : 'flat' }
  if (dry) return { wall, roof: m.has('arch') && heavy && (axes[AXIS.spirituality]! > 0.5 || axes[AXIS.craft_pride]! > 0.55) ? 'dome' : 'flat' }
  if (heavy && land.rainMm > 800 && axes[AXIS.hierarchy]! > 0.5 && axes[AXIS.craft_pride]! > 0.45 && (m.has('kiln') || timber)) return { wall, roof: 'tiered' }
  if (heavy && (cold || land.rainMm > 650)) return { wall, roof: 'gable' }
  return { wall, roof: cold && !heavy ? 'conical' : 'thatch' }
}

const WALL_COLOR: Record<Wall, number> = {
  hide: 0xa9845c, bark: 0x7d6248, brush: 0x9a8a58, wattle: 0xb59a72, earth: 0xc29a68, timber: 0x8a6242, mudbrick: 0xc0935f, fieldstone: 0x8f8c84, stone: 0xb3ada0, brick: 0xa85a42, concrete: 0xbab8b2,
}
const TRIM_COLOR: Record<Wall, number> = {
  hide: 0x5e4630, bark: 0x4a3a2a, brush: 0x6b5a36, wattle: 0x6a4e34, earth: 0x7a5638, timber: 0x503826, mudbrick: 0x74502f, fieldstone: 0x5a4a3a, stone: 0x6e675c, brick: 0xd8cbb4, concrete: 0x5f6468,
}
const UNDYED = 0xb8a488, HIDE_BROWN = 0x8b6a48

const channel = (c: number, shift: number): number => (c >>> shift) & 255
export function mix(a: number, b: number, t: number): number {
  const at = (s: number): number => Math.round(lerp(channel(a, s), channel(b, s), clamp01(t))) << s
  return at(16) | at(8) | at(0)
}
/** Hue 0..1, saturation and lightness 0..1. */
export function hsl(h: number, s: number, l: number): number {
  const a = s * Math.min(l, 1 - l)
  const f = (n: number): number => {
    const k = (n + (h - Math.floor(h)) * 12) % 12
    return Math.round((l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255)
  }
  return (f(0) << 16) | (f(8) << 8) | f(4)
}
export function hueOf(color: number): number {
  const r = channel(color, 16), g = channel(color, 8), b = channel(color, 0)
  const hi = Math.max(r, g, b), d = hi - Math.min(r, g, b)
  if (d === 0) return 0
  const h = hi === r ? (g - b) / d : hi === g ? 2 + (b - r) / d : 4 + (r - g) / d
  return (h / 6 + 1) % 1
}
/** Identity colour: new peoples get the widest gap between existing hues, daughters stay near the parent. */
export function cultureColor(rng: Rng, used: readonly number[], parent?: number): number {
  let best = rng.next(), gap = -1
  for (let i = 0; i < 12; i++) {
    const h = parent === undefined ? rng.next() : hueOf(parent) + rng.range(0.05, 0.2) * (i % 2 ? 1 : -1)
    let near = 1
    for (const u of used) { const d = Math.abs(hueOf(u) - (h - Math.floor(h))); near = Math.min(near, d, 1 - d) }
    if (near > gap) { gap = near; best = h }
  }
  return hsl(best, rng.range(0.42, 0.62), rng.range(0.44, 0.58))
}

/** Plain names for dye colours, used in clothing texts. */
const HUES = ['red', 'orange', 'yellow', 'green', 'green', 'teal', 'blue', 'blue', 'violet', 'purple', 'crimson', 'red'] as const
export const colorName = (color: number): string => HUES[Math.floor(hueOf(color) * 12) % 12]!

export function styleFor(c: Culture, m: Means): Culture['style'] {
  const { wall, roof } = buildingPlan(m, c.axes)
  const dyed = m.has('dyeing'), woven = m.has('weaving')
  const base = woven ? UNDYED : m.hides ? HIDE_BROWN : 0x9c8a62
  const hue = hueOf(c.color)
  const accent = hsl(hue + (variant(c, 11, 2) ? 0.45 : 0.12), 0.55, 0.52)
  const lime = m.has('kiln') && wall !== 'timber' && wall !== 'concrete' && m.land.tempC > 17
  return {
    roof, wall: mix(mix(WALL_COLOR[wall], c.color, 0.08), 0xf0e9da, lime ? 0.6 : 0), trim: mix(TRIM_COLOR[wall], accent, dyed ? 0.35 : 0.08),
    cloth: dyed ? mix(base, c.color, woven ? 0.8 : 0.45) : base, clothAccent: dyed ? accent : mix(base, m.owns('copper') || m.owns('gold') ? 0xc98a3a : 0x5a4330, 0.55),
    ornament: clamp01(0.1 + 0.55 * c.axes[AXIS.craft_pride]! + 0.35 * m.prosperity - 0.35 * c.axes[AXIS.austerity]! + (m.has('stone_tools') ? 0.05 : 0)),
  }
}
