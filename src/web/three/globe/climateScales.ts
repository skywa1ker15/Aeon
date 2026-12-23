/** Colour scales of the climate maps, shared by the globe that paints them and the key that explains them. Plain data. */
import type { Biome } from '../../../sim/constants.ts'
import type { Overlays } from '../../state/store.ts'

export type ClimateMode = Exclude<Overlays['climate'], 'none'>
/** Scales of the ranked overlays: evenly spaced colours between min and max, mixed in OKLab so equal steps look equal. */
export const CLIMATE_SCALES: Record<Exclude<ClimateMode, 'biome'>, { unit: string; min: number; max: number; colors: readonly number[] }> = {
  temperature: { unit: '°C', min: -32, max: 42, colors: [0x2d2f63, 0x3f64a0, 0x74a7c2, 0xc9d8cf, 0xe6d59a, 0xd9994f, 0xb3482f, 0x6d1d22] },
  rain: { unit: 'mm this season', min: 0, max: 800, colors: [0xe9ddbf, 0xc3cfa4, 0x86b79c, 0x4595a0, 0x2a6794, 0x24386f] },
  vegetation: { unit: 'share of the ground', min: 0, max: 1, colors: [0xe6d8b4, 0xc6c483, 0x8fab5b, 0x4f8644, 0x215a35, 0x0f3527] },
}
export const BIOME_COLORS: Record<Biome, number> = {
  ocean: 0x1f3f5c, shallow_sea: 0x3a6d86, lake: 0x4a86a0, ice: 0xe2e9ec, tundra: 0xa9a68e, boreal_forest: 0x3f6656, temperate_forest: 0x5c8a4c, temperate_rainforest: 0x2f6f58,
  grassland: 0xb5b865, shrubland: 0xb99a63, savanna: 0xd3a94e, tropical_forest: 0x1f6b36, desert: 0xe3c791, wetland: 0x5b8f8a, alpine: 0x8d8791,
}
/** Place of a value on its scale, 0..1. Rain is spread by its square root, so dry lands can still be told apart. */
export function scalePlace(mode: Exclude<ClimateMode, 'biome'>, v: number): number {
  const { min, max } = CLIMATE_SCALES[mode], t = Math.max(0, Math.min(1, (v - min) / (max - min)))
  return mode === 'rain' ? Math.sqrt(t) : t
}
/** The value shown at a place on the scale: the inverse of scalePlace. */
export function valueAt(mode: Exclude<ClimateMode, 'biome'>, place: number): number {
  const { min, max } = CLIMATE_SCALES[mode]
  return min + (max - min) * (mode === 'rain' ? place * place : place)
}
