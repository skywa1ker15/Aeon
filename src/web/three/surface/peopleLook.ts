import * as THREE from 'three'
import { FLAG, N_NEEDS, N_TRAITS, OCCUPATIONS, TECH_INDEX, TRAITS } from '../../../sim/constants.ts'
import type { Occupation, Tech } from '../../../sim/constants.ts'
import { bitHas } from '../../../sim/core/bitset.ts'
import type { Settlement, World } from '../../../sim/types.ts'
import { PART } from './peopleBody.ts'
import type { PartName } from './peopleBody.ts'
import { LOOK_TEXELS } from './peopleMaterial.ts'

/** Turns a real person (body traits, age, sex, culture, work, standing) into the numbers the figure shader needs. */
export const OCC = Object.fromEntries(OCCUPATIONS.map((o, i) => [o, i])) as Record<Occupation, number>
const T = Object.fromEntries(TRAITS.map((t, i) => [t, i])) as Record<(typeof TRAITS)[number], number>
// Same palettes, grooming rules and hash as the painted portraits, so a face in the panel and on the ground agree.
const SKINS = [0xf0cfb6, 0xe3b590, 0xcf9a72, 0xb27d55, 0x8d5e3e, 0x68442e, 0x472d20].map((h) => new THREE.Color(h))
const HAIRS = [0xc9a566, 0xa5733c, 0x7a4a28, 0x4d3021, 0x2f211a, 0x1b1614, 0x121011].map((h) => new THREE.Color(h))
const EYES = [0x9db6c0, 0x7d9fb0, 0x6c8a84, 0x7a7540, 0x5f3c20, 0x422716, 0x2b1a11, 0x1f130d].map((h) => new THREE.Color(h))
const GREY = new THREE.Color(0xbebbb5), PALE = new THREE.Color(0xd9d0bd), EARTH = new THREE.Color(0x5b4a38), INK = new THREE.Color(0x2b2e36), FLESH = new THREE.Color(0x96927f)
const clamp = (v: number, a = 0, b = 1): number => Math.max(a, Math.min(b, v))
export function hash01(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35)
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296
}
const ramp = (stops: THREE.Color[], t: number, out: THREE.Color): THREE.Color => { const x = clamp(t, 0, 0.9999) * (stops.length - 1), i = Math.floor(x); return out.copy(stops[i]!).lerp(stops[i + 1]!, x - i) }
const curve = (points: readonly (readonly [number, number])[], x: number): number => {
  for (let i = 1; i < points.length; i++) { const [x1, y1] = points[i]!, [x0, y0] = points[i - 1]!; if (x <= x1) return y0 + (y1 - y0) * clamp((x - x0) / (x1 - x0)) }
  return points.at(-1)![1]
}
const GROWTH = [[0, 0.4], [1, 0.44], [2, 0.5], [4, 0.6], [6, 0.67], [8, 0.735], [10, 0.795], [12, 0.86], [14, 0.925], [16, 0.97], [18, 1]] as const
const HEAD = [[0, 1.6], [2, 1.48], [4, 1.32], [6, 1.24], [8, 1.18], [10, 1.13], [12, 1.09], [15, 1.04], [18, 1]] as const

/** What the whole settlement has in common this season. */
export interface Wardrobe {
  garment: 'hide' | 'woven' | 'tailored' | 'modern'; cloth: THREE.Color; accent: THREE.Color; ornament: number; metal: number; dyed: boolean
  /** Air temperature in C. */ temp: number; sunny: boolean; has(t: Tech): boolean
}
export function wardrobeOf(w: World, s: Settlement): Wardrobe {
  const has = (t: Tech): boolean => bitHas(s.known, TECH_INDEX[t]), style = w.cultures.get(s.cultureId)?.style
  return {
    has, garment: has('electricity') ? 'modern' : has('printing') ? 'tailored' : has('weaving') ? 'woven' : 'hide', dyed: has('dyeing'),
    cloth: new THREE.Color(style?.cloth ?? 0x6b5a48), accent: new THREE.Color(style?.clothAccent ?? 0xb08a58), ornament: style?.ornament ?? 0.2,
    metal: has('iron_smelting') ? 3 : has('bronze') ? 2 : has('copper_working') ? 1 : 0, temp: w.planet.temp[s.cell]! / 100, sunny: w.planet.rain[s.cell]! < 240,
  }
}
/** Adult height multiplier relative to the modelled figure of 1.76 m. */
export function statureOf(w: World, row: number): { scale: number; age: number } {
  const p = w.people, age = p.ageYears(row, w.tick), sex = p.sex[row]!
  const adult = 1.7 + (p.traits[row * N_TRAITS + T.height]! - 128) * 0.00165 + (sex ? 0.022 : -0.022)
  return { age, scale: (adult / 1.76) * curve(GROWTH, sex ? age : age * 1.07) * (1 - 0.03 * clamp((age - 55) / 30)) }
}
/** Infants are carried on the back of the one who cares for them. */
export const CARRIED_UNTIL = 1.25

const c1 = new THREE.Color(), c2 = new THREE.Color(), hsl = { h: 0, s: 0, l: 0 }
export function writeLook(w: World, row: number, dress: Wardrobe, out: Float32Array, slot: number): void {
  const p = w.people, id = p.id[row]!, sex = p.sex[row]!, trait = (i: number): number => p.traits[row * N_TRAITS + i]!, t = (i: number): number => (trait(i) - 128) / 128
  const { age, scale } = statureOf(w, row), r = (k: number): number => hash01(id, k), o = slot * LOOK_TEXELS * 4, culture = p.culture[row]!
  const put = (texel: number, a: number, b: number, c: number, d: number): void => { out[o + texel * 4] = a; out[o + texel * 4 + 1] = b; out[o + texel * 4 + 2] = c; out[o + texel * 4 + 3] = d }
  const male = sex === 1 ? clamp((age - 12) / 8) : 0, grown = clamp((age - 11) / 7), old = clamp((age - 44) / 34), adult = age >= 14, seed = r(40)
  const occ = p.occupation[row]!, flags = p.flags[row]!, rank = clamp(p.status[row]! + (flags & FLAG.leader ? 0.6 : 0) + (flags & FLAG.noble ? 0.3 : 0)), health = p.health[row]!, fed = p.needs[row * N_NEEDS]! / 255
  let wear = 1
  const on = (...parts: PartName[]): void => { for (const n of parts) wear |= 1 << PART[n] }

  // ── body
  ramp(SKINS, trait(T.skin_tone) / 255, c1).lerp(FLESH, clamp((0.55 - health) * 0.5)).multiplyScalar(0.9)
  c1.getHSL(hsl)
  c1.setHSL(hsl.h, hsl.s * 0.9, hsl.l)
  put(0, c1.r, c1.g, c1.b, seed)
  const grey = clamp((age - 32 - r(7) * 14) / 32), form = trait(T.hair_form) / 255, kind = form < 0.4 ? 0 : form < 0.61 ? 1 : form < 0.76 ? 2 : 3
  ramp(HAIRS, trait(T.hair_color) / 255 - clamp(1 - age / 17) * 0.06, c1).lerp(GREY, grey * 0.88)
  put(1, c1.r, c1.g, c1.b, form)
  ramp(EYES, trait(T.eye_color) / 255, c1)
  put(4, c1.r, c1.g, c1.b, old)
  const gaunt = clamp(0.9 - Math.min(fed * 1.6, health * 1.4)), build = clamp(t(T.build) * 1.15 + (adult ? 0.12 * clamp((age - 28) / 25) : age < 5 ? 0.35 : -0.15) - gaunt * 1.3, -1, 1)
  // ── hair, following the portrait's rules
  const custom = hash01(culture, 3 + sex) * 0.7 + r(4) * 0.3
  const long = age < 2 ? 0 : sex === 0 ? (custom < 0.2 ? 0.35 : 1) : age < 14 ? 0.15 : custom > 0.62 ? 0.8 : 0.1
  const recede = male * clamp((age - 28 - r(5) * 34) / 30) * (r(6) < 0.6 ? 1 : 0.25), bald = recede > 0.62
  const way = hash01(culture, 30 + sex) * 0.55 + r(31) * 0.45
  if (!bald && age > 1) on('hair')
  if (long > 0.3 && !bald) on(kind === 3 ? (way < 0.5 ? 'braids' : 'bun') : long < 0.5 || way < 0.4 ? 'longHair' : way < 0.56 ? 'braids' : way < 0.76 ? 'tail' : 'bun')
  const volume = (long < 0.3 ? [0.002, 0.005, 0.01, 0.014] : [0.004, 0.009, 0.02, 0.03])[kind]! * (1 - recede * 0.6)
  const beardy = male > 0.9 && age > 19 ? hash01(culture, 21) * 0.55 + r(22) * 0.6 : 0
  if (beardy > 0.52) on('beard')
  put(11, beardy > 0.3 ? 0.9 : male * 0.35 * r(23), age < 2 ? 0.5 : bald ? 0.22 : 1, 0, 0)
  put(7, sex === 0 ? 0.25 + 0.75 * grown : 0.3 * (1 - grown), build, curve(HEAD, age), beardy > 0.86 ? 0.35 + 0.65 * old : beardy > 0.52 ? 0.08 : 0)
  put(8, scale * (1 + 0.035 * build + 0.03 * (1 - grown)), scale * (1 - 0.02 * (1 - grown)), clamp(t(T.nose_shape) * 1.2, -1, 1), clamp(t(T.face_shape) * 1.2, -1, 1))

  // ── clothes
  const { garment, temp } = dress, cold = temp < 7, freezing = temp < -2, hot = temp > 21
  const priest = occ === OCC.priest || (flags & FLAG.clergy) !== 0, soldier = occ === OCC.soldier || (flags & FLAG.soldier) !== 0, learned = occ === OCC.scholar || occ === OCC.official || occ === OCC.healer
  const outdoors = occ === OCC.farmer || occ === OCC.forager || occ === OCC.fisher || occ === OCC.herder || occ === OCC.laborer
  let cut = 1, sleeve = 0.4, hem = 0.6, legs = 2, shoe = 0, flare = 0.35, loose = 0.4, belt = 0.2, pattern = 0, fabric = 1
  if (garment === 'hide') {
    fabric = 0
    if (cold) { cut = 5; sleeve = 0.69; hem = 0.66 - r(50) * 0.12; legs = 0.1; shoe = 0.3; loose = 0.9 }
    else if (hot || age < 6) { cut = sex || !adult ? 0 : 4; hem = 0.6 + r(51) * 0.14; sleeve = 0.19 }
    else { cut = r(52) < 0.55 ? 3 : 1; sleeve = 0.19; hem = 0.55 + r(51) * 0.12 - (sex ? 0 : 0.08); shoe = r(53) < 0.5 ? 0.13 : 0 }
  } else if (garment === 'woven') {
    hem = sex ? 0.56 + r(51) * 0.12 : 0.16 + r(51) * 0.24; sleeve = hot ? 0.19 : 0.36 + r(54) * 0.3; shoe = cold ? 0.3 : -1; legs = cold && sex ? 0.1 : 2; flare = sex ? 0.3 : 0.55; loose = 0.45
    if (cold) sleeve = 0.69
    if (hot && sex && adult && outdoors && r(55) < 0.45) cut = 0
    if (rank > 0.62 || priest || learned) { cut = 2; hem = 0.1; sleeve = 0.66; flare = 0.65; loose = 1; belt = 0.8 }
    pattern = r(56) < 0.12 + dress.ornament * 0.5 ? (r(57) < 0.62 ? 1 + Math.round(hash01(culture, 57)) : 3 + Math.floor(hash01(culture, 58) * 2 + r(59) * 2)) : 0
  } else if (garment === 'tailored') {
    const dress2 = sex === 0
    cut = dress2 ? 1 : 2; sleeve = 0.69; hem = dress2 ? 0.1 + r(51) * 0.08 : 0.6 + r(51) * 0.16; legs = dress2 ? 2 : 0.12; shoe = dress2 ? 0.12 : 0.36; flare = dress2 ? 0.95 : 0.3; loose = 0.3; belt = dress2 ? 0.8 : 0.2
    if (hot && !dress2) hem = 0.86
    pattern = r(56) < 0.3 ? 3 + Math.floor(r(57) * 2) : 0
    if (priest) { hem = 0.1; flare = 0.4; legs = 2; belt = 0.8 }
  } else {
    fabric = 2; shoe = 0.115; sleeve = hot ? 0.36 : 0.69; belt = 0; loose = 0.15; flare = 0.05; hem = 0.9; legs = age < 12 && hot ? 0.52 : 0.1
    cut = cold || rank > 0.6 || learned ? 2 : 1
    if (sex === 0 && r(58) < 0.4) { hem = 0.42 + r(51) * 0.14; legs = 2; flare = 0.3 }
    if (cold) { hem = Math.min(hem, 0.72); cut = 5; loose = 1; belt = 0 }
    pattern = r(56) < 0.3 ? 3 + Math.floor(r(57) * 3) : 0
  }
  if (soldier && adult && garment !== 'modern') { cut = garment === 'hide' ? cut : 1; hem = 0.55 + r(51) * 0.05; flare = 0.3; belt = 0.2; pattern = 0; if (garment === 'woven') sleeve = cold ? 0.69 : 0.36 }
  if (cut > 0) on('top')
  on('skirt')
  // Headwear, ornaments and working dress follow cold, sun, calling and rank.
  const hideHair = (): void => { for (const n of ['bun', 'tail', 'longHair', 'hair'] as const) wear &= ~(1 << PART[n]) }
  if (soldier && dress.metal > 0) { on('helmet'); hideHair() }
  else if (freezing || (cold && garment === 'hide' && r(60) < 0.7)) { on('hood'); hideHair() }
  else if (cold && r(60) < 0.6) { on('cap'); wear &= ~(1 << PART.bun) }
  else if ((priest || (sex === 0 && hash01(culture, 61) < 0.35 && r(61) < 0.75)) && garment !== 'hide' && garment !== 'modern' && adult) { on('scarf'); hideHair() }
  else if (outdoors && dress.sunny && temp > 15 && garment !== 'modern' && dress.has('basketry') && r(62) < 0.55 && adult) { on('strawHat'); wear &= ~(1 << PART.bun) }
  else if (flags & FLAG.leader && adult) on(dress.metal > 0 ? 'crown' : 'headband')
  else if (garment === 'hide' && adult && r(63) < 0.1 + dress.ornament * 0.5) on('headband')
  if (adult && (rank > 0.55 || r(64) < dress.ornament * 0.45)) on('necklace')
  if (adult && garment !== 'modern' && (flags & (FLAG.leader | FLAG.noble | FLAG.commander) || (cold && garment === 'woven' && r(65) < 0.5))) on('cloak')
  if (occ === OCC.crafter && garment !== 'hide' && garment !== 'modern') on('apron')
  if (occ === OCC.hunter && dress.has('bow')) on('quiver')
  if (occ === OCC.forager && dress.has('basketry') && r(66) < 0.4 && !(wear & (1 << PART.cloak))) on('packBasket')
  if (belt === 0.2 && adult && r(67) < 0.4) on('belt')
  if (age < CARRIED_UNTIL) wear = 1 << PART.baby
  if (rank > 0.6 && belt > 0) belt = 0.8

  // ── colours: the culture's cloth, varied from person to person; undyed and earthy where there is no dye
  dress.cloth.getHSL(hsl)
  const jitter = r(70) - 0.5, own = garment === 'modern' || garment === 'tailored' ? 1 : dress.dyed ? 0.45 : 0.12
  c1.setHSL((hsl.h + jitter * 0.24 * own + (r(71) < 0.3 * own ? r(72) : 0) + 1) % 1, clamp(hsl.s * (0.55 + 0.6 * r(73)) * (own === 1 ? 0.75 : 1)), clamp(hsl.l * (0.72 + 0.6 * r(74)), 0.05, 0.8))
  if (priest) c1.lerp(PALE, 0.65)
  else if (rank < 0.25 && garment !== 'hide') c1.lerp(EARTH, 0.35)
  if (garment === 'modern' && r(75) < 0.45) c1.lerp(r(76) < 0.5 ? INK : PALE, 0.65)
  put(2, c1.r, c1.g, c1.b, pattern)
  dress.accent.getHSL(hsl)
  c2.setHSL((hsl.h + (r(77) - 0.5) * 0.08 + 1) % 1, clamp(hsl.s * (0.5 + 0.4 * rank)), clamp(hsl.l * (0.72 + 0.35 * r(78))))
  put(3, c2.r, c2.g, c2.b, dress.metal)
  put(5, hem, sleeve, legs, shoe)
  put(6, cut, flare, loose, belt)
  c1.lerp(garment === 'hide' ? EARTH : INK, garment === 'modern' ? 0.7 : 0.5).multiplyScalar(0.85)
  put(10, c1.r, c1.g, c1.b, garment === 'tailored' || garment === 'modern' ? 1 : 0)
  put(9, wear, 1.6 - 0.31 * long + 0.05 * r(80), volume, fabric)
}
