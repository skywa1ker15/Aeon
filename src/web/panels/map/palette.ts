/** Colours of the flat map: muted pigments that sit on a dark sheet, one job per ramp. */
export type Rgb = [number, number, number]
export type Stop = [at: number, color: string]
export const hexRgb = (h: string): Rgb => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]
export const numRgb = (n: number): Rgb => [(n >> 16) & 255, (n >> 8) & 255, n & 255]
/** Pulls a vivid colour toward grey of the same weight, so territories sit on the sheet like pigment. */
export const muted = (c: Rgb): Rgb => { const y = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]; return c.map((v) => Math.min(255, v * 0.72 + y * 0.28 + 4)) as Rgb }
export const rgbCss = (c: Rgb): string => `rgb(${Math.round(c[0])} ${Math.round(c[1])} ${Math.round(c[2])})`

/** Ramp sampler with a 256-step table. */
export function ramp(stops: Stop[]): (v: number) => Rgb {
  const lo = stops[0]![0], hi = stops.at(-1)![0]
  const colors = stops.map(([at, c]) => [at, hexRgb(c)] as const)
  const table: Rgb[] = Array.from({ length: 256 }, (_, i) => {
    const v = lo + ((hi - lo) * i) / 255
    let k = 0
    while (k < colors.length - 2 && v > colors[k + 1]![0]) k++
    const [a, ca] = colors[k]!, [b, cb] = colors[k + 1]!
    const t = Math.max(0, Math.min(1, (v - a) / (b - a)))
    return [ca[0] + (cb[0] - ca[0]) * t, ca[1] + (cb[1] - ca[1]) * t, ca[2] + (cb[2] - ca[2]) * t]
  })
  return (v) => table[Math.max(0, Math.min(255, Math.round(((v - lo) / (hi - lo)) * 255)))]!
}

export const HEIGHT: Stop[] = [[0, '#46543f'], [350, '#5e6747'], [1000, '#7e7650'], [2100, '#967c58'], [3600, '#a8957d'], [6000, '#d9d2c5']]
export const TEMPERATURE: Stop[] = [[-40, '#d5e3ea'], [-20, '#83a9c0'], [-5, '#51758b'], [6, '#5b6668'], [15, '#8f8260'], [25, '#cf9448'], [35, '#c05c3a'], [45, '#8c2f28']]
export const RAIN: Stop[] = [[0, '#443a2b'], [0.1, '#625a42'], [0.25, '#5f7466'], [0.45, '#55909d'], [0.72, '#83bacf'], [1, '#d8ebf1']]
export const PLANTS: Stop[] = [[0, '#4b4032'], [0.25, '#625e3d'], [0.5, '#5f7a48'], [0.75, '#6d9f62'], [1, '#b3dba4']]
export const PEOPLE: Stop[] = [[0, '#5a4527'], [0.35, '#a87539'], [0.7, '#e6b56f'], [1, '#fff1d8']]
export const WILDLIFE: Stop[] = [[0, '#33403d'], [0.5, '#5f978b'], [1, '#d6ece4']]
export const DEVELOPMENT: Stop[] = [[0, '#443d52'], [0.5, '#8f7db0'], [1, '#ece4f7']]
export const STRESS: Stop[] = [[0, '#3b3230'], [0.5, '#9c5546'], [1, '#f3c3ad']]

/** Index = BIOMES. Water biomes are drawn as water and never use theirs. */
export const BIOME_COLORS = [
  '#1b3440', '#25434f', '#2d4f5c', '#dfe7ea', '#a3a593', '#48655a', '#64895a', '#3d7a66', '#a9a75f', '#8a7c50', '#bf9b57', '#356b3c', '#d6b887', '#5b928e', '#8d8985',
] as const
/** Distinct at a glance on the dark sheet; the ninth and later entries become lighter and darker shades. */
const SERIES = ['#dfa45c', '#79a9bd', '#8fb98a', '#c98a9b', '#b9a7d6', '#c9c06a', '#d9785f', '#7fb8ab'].map(hexRgb)
/** Colour of member `shade` of the group ranked `rank`. Related entries share a hue. */
export function seriesColor(rank: number, shade: number): Rgb {
  const base = SERIES[rank % SERIES.length]!
  const step = shade + Math.floor(rank / SERIES.length) * 2
  const t = step === 0 ? 0 : (step % 2 ? 1 : -1) * Math.min(0.62, 0.32 * Math.ceil(step / 2))
  return base.map((v) => (t > 0 ? v + (245 - v) * t : v * (1 + t))) as Rgb
}

export const INK = { bone: '236 233 226', sun: '223 164 92', water: '121 169 189', bad: '217 120 95', ground: '10 12 13' }
/** Resource kinds in four families; the family gives the colour, the label gives the kind. */
export const DEPOSIT_FAMILIES = [
  { name: 'Stone and clay', color: '#c4bfb2', kinds: ['stone', 'clay', 'flint'] },
  { name: 'Metals', color: '#dfa45c', kinds: ['copper', 'tin', 'iron', 'gold', 'rare_earth'] },
  { name: 'Salt', color: '#9cc6d6', kinds: ['salt'] },
  { name: 'Fuels', color: '#c98a9b', kinds: ['coal', 'oil', 'uranium'] },
] as const
/** Hatching colour per hazard kind, HAZARD_KINDS order: dry, wet, burning, cold, shaking, living. */
export const HAZARD_COLORS = [
  '#d8a868', '#79a9bd', '#e07a4d', '#a9b6bd', '#a9b6bd', '#e2643f', '#c9beb0', '#e08a4d', '#b9d6e2', '#79a9bd', '#c9c06a', '#a5a05c',
] as const
