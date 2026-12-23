import * as THREE from 'three'
import type { Species } from '../../../sim/types.ts'
import { Rng } from '../../../sim/core/rng.ts'
import { PART, Skin, ramp } from './faunaMesh.ts'
import type { Paint, Rig, Station } from './faunaMesh.ts'

/** How the vertex shader moves a body. */
export const RIG = { legged: 0, bird: 1, fish: 2, whale: 3, swarm: 4, reptile: 5 } as const

/** Metres, radians and metres per second, derived from body mass and plan. */
export interface Dims {
  rig: number
  /** Standing height of the back, overall length, half-width. */
  height: number; length: number; width: number
  /** Effective leg length; sets stride and natural speeds. */
  leg: number
  /** Neck and head rotation away from the built pose: alert, and feeding at the ground. */
  neckUp: number; headUp: number; neckDown: number; headDown: number
  /** Height of the body's origin above its feet: 0 for walkers, the leg length for birds. */
  stand: number
  /** How far the body sinks when lying down. */
  restDrop: number
  /** Fur, feather or scale strands per metre; 1 / length for swimmers. */
  grain: number
  /** Antlers and manes that females and young go without. */
  maleOnly: boolean
}
export interface Body { lods: [THREE.BufferGeometry, THREE.BufferGeometry]; dims: Dims }

const D = Math.PI / 180
const mix = (a: number, b: number, t: number): number => a + (b - a) * t
const cbrt = Math.cbrt

/** Linear RGB, with saturation held to what fur, feather and skin can show. */
function natural(hex: number): [number, number, number] {
  const c = new THREE.Color(hex), hsl = { h: 0, s: 0, l: 0 }
  c.getHSL(hsl)
  c.setHSL(hsl.h, Math.min(hsl.s, 0.52), Math.min(0.9, Math.max(0.06, hsl.l)))
  return [c.r, c.g, c.b]
}
const blend = (out: number[], a: readonly number[], b: readonly number[], t: number): void => { for (let i = 0; i < 3; i++) out[i] = mix(a[i]!, b[i]!, t) }
const shade = (c: readonly number[], k: number): [number, number, number] => [c[0]! * k, c[1]! * k, c[2]! * k]
const DARK = [0.012, 0.01, 0.009] as const, BONE = [0.5, 0.42, 0.3] as const, HORN = [0.075, 0.062, 0.05] as const, KERATIN = [0.05, 0.043, 0.038] as const

// ───────────────────────── animals on legs
interface Plan {
  /** Shoulder height in metres; every other length is a fraction of it. */
  h: number
  len: number; wid: number; belly: number; tuck: number
  /** Back line: rump, hip, loin, mid, withers, front. */
  top: [number, number, number, number, number, number]
  neck: { len: number; up: number; y: number; z: number; r0: number; r1: number; w: number }
  head: { len: number; skull: number; snout: number; drop: number; w: number; stop: number }
  /** Leg thickness, foot type, sideways reach. */
  leg: number; foot: 'hoof' | 'paw' | 'sole'; sprawl: number
  tail: { len: number; r: number; lift: number; kind: 'thin' | 'brush' | 'hair' | 'thick' }
  ear: { len: number; wid: number; out: number; back: number }
  horn: 'none' | 'antler' | 'bull' | 'swept' | 'curl' | 'spike' | 'tusk'
  hornLen: number; mane: number; shag: number; eye: number; hump?: number
  /** Extra thigh, for leapers. */
  haunch?: number
}
type Kind = 'deer' | 'cattle' | 'horse' | 'goat' | 'camel' | 'giraffe' | 'boar' | 'hippo' | 'canid' | 'giant' | 'cat' | 'bear' | 'rodent' | 'hare' | 'reptile'

/** Which proportions suit a species, from its body plan, diet, mass and look. */
export function legKind(s: Species): Kind {
  const m = s.bodyMassKg, l = s.look
  if (l.bodyPlan === 'cat') return 'cat'
  if (l.bodyPlan === 'bear') return 'bear'
  if (l.bodyPlan === 'reptile') return 'reptile'
  if (l.bodyPlan === 'rodent' || s.guild === 'small_mammal') return m > 1.2 && l.tail < 0.25 ? 'hare' : 'rodent'
  if (s.guild === 'predator' || s.guild === 'apex' || s.guild === 'scavenger') return 'canid'
  if (s.guild === 'omnivore') return l.tail > 0.42 ? 'canid' : 'boar'
  const bare = l.horns < 0.12
  if (m > 2400 || (m > 1200 && !bare)) return 'giant'
  if (m > 750 && bare) return 'hippo'
  if (l.mane > 0.5 && bare && m > 170) return 'horse'
  if (s.guild === 'browser') return !bare && l.horns > 0.35 ? 'deer' : m > 450 ? 'giraffe' : l.mane > 0.25 ? 'camel' : bare && m > 100 ? 'boar' : 'deer'
  if (bare && m > 170) return 'camel'
  if (m > 170) return 'cattle'
  return l.tail < 0.13 ? 'goat' : 'deer'
}

function planOf(s: Species, rng: Rng): Plan {
  const m = Math.max(0.01, s.bodyMassKg), k = cbrt(m), l = s.look, horns = Math.min(1, Math.max(0, l.horns)), tail = Math.min(1, Math.max(0, l.tail)), mane = Math.min(1, Math.max(0, l.mane))
  const v = (a: number): number => 1 + rng.range(-a, a)
  const hornLen = horns > 0.08 ? 0.25 + horns * 0.75 : 0
  switch (legKind(s)) {
    case 'cattle': return {
      h: 0.172 * k, len: 1.26 * v(0.04), wid: 0.25 * v(0.06), belly: 0.44, tuck: 0.015, top: [0.85, 0.975, 0.95, 0.95, 1 + mane * 0.16, 0.9 + mane * 0.06],
      neck: { len: 0.36, up: 14, y: 0.75, z: 0.42, r0: 0.215, r1: 0.14, w: 0.62 }, head: { len: 0.4, skull: 0.118, snout: 0.078, drop: 48, w: 0.82, stop: 0.12 }, leg: 1.55, foot: 'hoof', sprawl: 1,
      tail: { len: 0.35 + tail * 0.4, r: 0.022, lift: -78, kind: 'thin' }, ear: { len: 0.17, wid: 0.085, out: 0.95, back: 0.2 }, horn: hornLen ? 'bull' : 'none', hornLen, mane: 0, shag: mane, eye: 0.02,
    }
    case 'horse': return {
      h: 0.2 * k, len: 1.06 * v(0.03), wid: 0.17, belly: 0.51, tuck: 0.05, top: [0.86, 0.99, 0.95, 0.94, 1.0, 0.86],
      neck: { len: 0.6, up: 46, y: 0.78, z: 0.35, r0: 0.165, r1: 0.092, w: 0.52 }, head: { len: 0.4, skull: 0.1, snout: 0.056, drop: 52, w: 0.62, stop: 0 }, leg: 1.22, foot: 'hoof', sprawl: 1,
      tail: { len: 0.56 + tail * 0.12, r: 0.042, lift: -80, kind: 'hair' }, ear: { len: 0.105, wid: 0.045, out: 0.22, back: -0.1 }, horn: 'none', hornLen: 0, mane: Math.max(0.5, mane), shag: 0, eye: 0.017,
    }
    case 'goat': return {
      h: 0.19 * k, len: 1.12 * v(0.05), wid: 0.19 * v(0.08) + (mane > 0.15 ? 0.035 : 0), belly: mane > 0.15 ? 0.41 : 0.45, tuck: 0.02, top: [0.86, 0.99, 0.97, 0.96, 1.0, 0.88],
      neck: { len: 0.4, up: 50, y: 0.78, z: 0.37, r0: 0.138, r1: 0.082, w: 0.68 }, head: { len: 0.31, skull: 0.086, snout: 0.046, drop: 38, w: 0.74, stop: 0.12 }, leg: 1.16, foot: 'hoof', sprawl: 1,
      tail: { len: 0.1 + tail * 0.2, r: 0.03, lift: -20, kind: 'brush' }, ear: { len: 0.15, wid: 0.06, out: 0.9, back: 0.25 }, horn: !hornLen ? 'none' : mane > 0.15 ? 'curl' : 'swept', hornLen, mane: 0, shag: mane * 2, eye: 0.02,
    }
    case 'camel': {
      // Llamas are the light, humpless form.
      const light = m < 220
      return {
        h: 0.215 * k, len: light ? 1.0 : 1.02, wid: 0.165, belly: 0.55, tuck: 0.05, top: [0.89, 0.96, 0.98, 1.0, 0.98, 0.84], hump: light ? 0 : 0.19,
        neck: { len: light ? 0.62 : 0.66, up: light ? 72 : 48, y: 0.77, z: 0.36, r0: 0.145, r1: 0.07, w: 0.66 }, head: { len: 0.27, skull: 0.066, snout: 0.042, drop: 12, w: 0.8, stop: 0.12 }, leg: 1.12, foot: 'paw', sprawl: 1,
        tail: { len: 0.2 + tail * 0.4, r: 0.026, lift: -72, kind: 'thin' }, ear: { len: light ? 0.12 : 0.07, wid: 0.04, out: 0.2, back: 0 }, horn: 'none', hornLen: 0, mane: 0, shag: 0.3 + mane, eye: 0.017,
      }
    }
    case 'giraffe': return {
      h: 0.27 * k, len: 0.86, wid: 0.13, belly: 0.62, tuck: 0.06, top: [0.8, 0.86, 0.88, 0.93, 1.0, 0.9],
      neck: { len: 0.92, up: 62, y: 0.84, z: 0.28, r0: 0.145, r1: 0.056, w: 0.62 }, head: { len: 0.23, skull: 0.052, snout: 0.028, drop: 22, w: 0.8, stop: 0.1 }, leg: 0.9, foot: 'hoof', sprawl: 1,
      tail: { len: 0.45, r: 0.014, lift: -80, kind: 'thin' }, ear: { len: 0.075, wid: 0.032, out: 0.7, back: 0.1 }, horn: hornLen ? 'spike' : 'none', hornLen: 0.22, mane: 0, shag: 0, eye: 0.012,
    }
    case 'hippo': return {
      h: 0.118 * k, len: 1.92, wid: 0.43, belly: 0.27, tuck: -0.01, top: [0.78, 0.98, 1.0, 1.0, 1.0, 0.9],
      neck: { len: 0.24, up: -2, y: 0.62, z: 0.82, r0: 0.34, r1: 0.27, w: 0.86 }, head: { len: 0.62, skull: 0.2, snout: 0.17, drop: 16, w: 0.95, stop: 0 }, leg: 2.3, foot: 'sole', sprawl: 1.05,
      tail: { len: 0.2, r: 0.03, lift: -75, kind: 'thin' }, ear: { len: 0.08, wid: 0.07, out: 0.5, back: 0 }, horn: 'none', hornLen: 0, mane: 0, shag: 0, eye: 0.02,
    }
    case 'boar': return {
      h: 0.185 * k, len: 1.36, wid: 0.215, belly: 0.39, tuck: 0.01, top: [0.8, 0.93, 0.95, 0.99, 1.03, 0.93],
      neck: { len: 0.2, up: -4, y: 0.72, z: 0.5, r0: 0.245, r1: 0.185, w: 0.66 }, head: { len: 0.46, skull: 0.15, snout: 0.05, drop: 24, w: 0.74, stop: 0.06 }, leg: 0.95, foot: 'hoof', sprawl: 1,
      tail: { len: 0.24, r: 0.018, lift: -55, kind: 'thin' }, ear: { len: 0.14, wid: 0.08, out: 0.35, back: 0.2 }, horn: hornLen ? 'tusk' : 'none', hornLen: 0.2, mane: 0, shag: Math.max(0.3, mane), eye: 0.018,
    }
    case 'canid': return {
      h: 0.205 * k, len: 1.08, wid: 0.135, belly: 0.5, tuck: 0.09, top: [0.9 - mane * 0.18, 0.98 - mane * 0.14, 0.96 - mane * 0.04, 0.97, 1.0 + mane * 0.05, 0.86],
      neck: { len: 0.32, up: 34, y: 0.8, z: 0.36, r0: 0.175, r1: 0.128, w: 0.8 }, head: { len: 0.35, skull: 0.104, snout: 0.05, drop: 12, w: 0.86, stop: 0.26 }, leg: 1.2, foot: 'paw', sprawl: 1,
      tail: { len: 0.34 + tail * 0.3, r: 0.04 + tail * 0.036, lift: -58, kind: 'brush' }, ear: { len: 0.105, wid: 0.09, out: 0.3, back: 0 }, horn: 'none', hornLen: 0, mane: 0, shag: 0.25 + mane * 0.4, eye: 0.017,
    }
    case 'giant': return {
      // Elephants, and their shaggy kin of the cold with a higher shoulder.
      h: 0.182 * k, len: 1.06, wid: 0.235, belly: 0.46, tuck: 0.0, top: mane > 0.25 ? [0.79, 0.87, 0.92, 0.99, 1.1, 0.95] : [0.86, 0.94, 0.99, 1.0, 0.97, 0.88],
      neck: { len: 0.2, up: 16, y: 0.74, z: 0.44, r0: 0.23, r1: 0.19, w: 0.72 }, head: { len: 0.3, skull: 0.175, snout: 0.075, drop: 56, w: 0.78, stop: 0 }, leg: 2.6, foot: 'sole', sprawl: 1,
      tail: { len: 0.45, r: 0.02, lift: -80, kind: 'thin' }, ear: { len: mane > 0.25 ? 0.13 : 0.3, wid: mane > 0.25 ? 0.12 : 0.34, out: 0.9, back: 0.55 }, horn: hornLen ? 'tusk' : 'none', hornLen, mane: 0, shag: mane, eye: 0.011,
    }
    case 'cat': return {
      h: 0.172 * k, len: 1.44, wid: 0.165, belly: 0.46, tuck: 0.05, top: [0.89, 0.96, 0.93, 0.93, 1.0, 0.88],
      neck: { len: 0.27, up: 24, y: 0.79, z: 0.5, r0: 0.165, r1: 0.125, w: 0.86 }, head: { len: 0.225, skull: 0.12, snout: 0.076, drop: 12, w: 0.98, stop: 0.42 }, leg: 1.62, foot: 'paw', sprawl: 1,
      tail: { len: 0.08 + tail * 0.95, r: 0.036, lift: -66, kind: 'thick' }, ear: { len: 0.07, wid: 0.085, out: 0.62, back: 0.1 }, horn: horns > 0.12 ? 'tusk' : 'none', hornLen: 0.3, mane, shag: 0.1, eye: 0.021,
    }
    case 'bear': return {
      h: 0.17 * k, len: 1.42, wid: 0.27, belly: 0.4, tuck: 0.01, top: [0.87, 0.95, 0.94, 0.97, 1.06, 0.88],
      neck: { len: 0.3, up: 6, y: 0.75, z: 0.5, r0: 0.24, r1: 0.175, w: 0.86 }, head: { len: 0.38, skull: 0.15, snout: 0.068, drop: 18, w: 0.92, stop: 0.34 }, leg: 2.35, foot: 'sole', sprawl: 1.1,
      tail: { len: 0.04 + tail * 0.6, r: 0.04 + tail * 0.05, lift: -60, kind: 'brush' }, ear: { len: 0.085, wid: 0.085, out: 0.55, back: 0.1 }, horn: 'none', hornLen: 0, mane: 0, shag: 0.7, eye: 0.015,
    }
    case 'hare': return {
      h: 0.13 * k, len: 1.24, wid: 0.235, belly: 0.3, tuck: 0.03, top: [0.72, 1.02, 1.12, 1.0, 0.9, 0.8],
      neck: { len: 0.22, up: 52, y: 0.74, z: 0.5, r0: 0.17, r1: 0.13, w: 0.85 }, head: { len: 0.4, skull: 0.15, snout: 0.085, drop: 20, w: 0.8, stop: 0.1 }, leg: 1.05, foot: 'paw', sprawl: 1.05, haunch: 1.5,
      tail: { len: 0.1 + tail * 0.6, r: 0.07, lift: 30, kind: 'brush' }, ear: { len: tail < 0.45 ? 0.6 : 0.2, wid: 0.16, out: 0.14, back: 0.45 }, horn: 'none', hornLen: 0, mane: 0, shag: 0.2, eye: 0.04,
    }
    case 'rodent': return {
      h: 0.115 * k, len: 1.55, wid: 0.36, belly: 0.22, tuck: 0.0, top: [0.72, 1.0, 1.08, 0.98, 0.84, 0.74],
      neck: { len: 0.14, up: 14, y: 0.58, z: 0.66, r0: 0.23, r1: 0.19, w: 0.9 }, head: { len: 0.56, skull: 0.2, snout: 0.07, drop: 12, w: 0.86, stop: 0.08 }, leg: 0.95, foot: 'paw', sprawl: 1.05, haunch: 1.4,
      tail: { len: 0.3 + tail * 1.35, r: tail > 0.7 ? 0.13 : 0.045, lift: tail > 0.7 ? 25 : -14, kind: tail > 0.7 ? 'brush' : 'thick' }, ear: { len: 0.2, wid: 0.2, out: 0.5, back: 0.2 }, horn: 'none', hornLen: 0, mane: 0, shag: 0.1, eye: 0.05,
    }
    case 'reptile': return {
      h: 0.068 * k, len: 3.2, wid: 0.62, belly: 0.24, tuck: 0.02, top: [0.82, 0.95, 1.0, 1.02, 0.95, 0.82],
      neck: { len: 0.55, up: 3, y: 0.6, z: 1.5, r0: 0.3, r1: 0.27, w: 1.35 }, head: { len: 1.15, skull: 0.24, snout: 0.12, drop: 4, w: 1.45, stop: 0.2 }, leg: 2.1, foot: 'paw', sprawl: 1.75,
      tail: { len: 2.4 + tail * 1.4, r: 0.3, lift: -9, kind: 'thick' }, ear: { len: 0, wid: 0, out: 0, back: 0 }, horn: 'none', hornLen: 0, mane: 0, shag: 0, eye: 0.06,
    }
    default: {
      // Beyond a red deer's weight the shoulders rise, the neck shortens and the muzzle lengthens, as in moose.
      const big = ramp(190, 380, m)
      return {
        h: 0.222 * k, len: 1.0 * v(0.04), wid: 0.145 + big * 0.02, belly: 0.55, tuck: 0.065 - big * 0.03, top: [0.88 - big * 0.05, 0.99 - big * 0.04, 0.96, 0.95 + big * 0.02, 0.985 + big * 0.075, 0.85 + big * 0.03],
        neck: { len: (0.47 - big * 0.07) * v(0.06), up: 56 - big * 32, y: 0.775, z: 0.35, r0: 0.145 + big * 0.03, r1: 0.072 + big * 0.03, w: 0.66 }, head: { len: 0.3 + big * 0.08, skull: 0.072 + big * 0.01, snout: 0.036 + big * 0.02, drop: 26 + big * 8, w: 0.8, stop: 0.1 }, leg: 0.98 + big * 0.12, foot: 'hoof', sprawl: 1,
        tail: { len: 0.1 + tail * 0.2, r: 0.032, lift: -50, kind: 'brush' }, ear: { len: 0.165, wid: 0.07, out: 0.62, back: 0.25 },
        horn: hornLen ? (s.guild === 'browser' ? 'antler' : 'spike') : 'none', hornLen, mane: 0, shag: mane, eye: 0.021,
      }
    }
  }
}

function legged(s: Species, rng: Rng): Body {
  const p = planOf(s, rng), kind = legKind(s), k = new Skin(), { belly: B, len: Z, wid: W, top } = p, reptile = kind === 'reptile', cat = kind === 'cat'
  const soft = ['deer', 'horse', 'goat', 'canid', 'camel', 'giraffe'].includes(kind) ? 0.06 : 0.09

  // Torso from its side view: back line above, belly line below.
  const zs = [-0.43, -0.32, -0.12, 0.13, 0.33, 0.42], low = [Math.max(B + 0.15, top[0] - 0.27), B + 0.09, B + p.tuck, B + 0.012, B - 0.015, B + 0.12], wide = [0.5, 0.94, 0.9, 1.0, 0.88, 0.56]
  const torso = zs.map((z, i): Station => { const r = (top[i]! - low[i]!) / 2; return [0, low[i]! + r, z * Z, r, (wide[i]! * W) / r] })
  k.limb('torso', torso, (_u, _x, _y, _z, o) => { o[0] = PART.torso }, { rings: [17, 6], sides: [16, 8], cap: [1, 1], blend: soft })
  if (p.hump) k.limb('torso', [[0, 0.93, -0.14 * Z, 0.1, 1], [0, 0.93 + p.hump * 0.85, 0.02, 0.085, 0.95], [0, 0.95, 0.17 * Z, 0.1, 1]], (_u, _x, _y, _z, o) => { o[0] = PART.torso }, { rings: [8, 4], sides: [10, 6], blend: 0.12 })

  // Neck and head are built midway between alert and feeding, which halves the bend in both directions.
  const n = p.neck, h = p.head
  const reach = h.len * Math.sin(74 * D) + 0.02
  const downSin = Math.min(0.96, Math.max(-0.2, (n.y - reach) / n.len)), down = -Math.asin(downSin), up = n.up * D
  const canFeedLow = !reptile && !['cat', 'giant', 'giraffe'].includes(kind), a0 = canFeedLow ? mix(up, down, 0.36) : up
  const d0 = canFeedLow ? a0 - (80 * D) * 0.62 : -h.drop * D
  const px = Math.cos(a0) * n.len + n.z, py = Math.sin(a0) * n.len + n.y
  const neckRig: Rig = (u, _x, _y, _z, o) => { o[0] = PART.neck; o[1] = ramp(0.02, 0.62, u); o[4] = n.y; o[5] = n.z; o[6] = py; o[7] = px }
  /** Marks what the shader can leave off for females and young. */
  const ornament = (rig: Rig): Rig => (u, x, y, z, o) => { rig(u, x, y, z, o); o[2] = 9 }
  const headRig: Rig = (_u, _x, _y, _z, o) => { o[0] = PART.neck; o[1] = 1; o[3] = 1; o[4] = n.y; o[5] = n.z; o[6] = py; o[7] = px }
  k.limb('neck', [0, 0.33, 0.68, 1].map((t): Station => [0, n.y + Math.sin(a0) * n.len * t, n.z + Math.cos(a0) * n.len * t, mix(n.r0, n.r1, t ** 0.8), n.w]), neckRig, { rings: [8, 3], sides: [12, 6], cap: [0.4, 0.5], blend: soft })
  /** Point in head space: distance toward the muzzle, height above its axis, sideways. */
  const hd = (a: number, v: number, x: number): [number, number, number] => [x, py + Math.sin(d0) * a + Math.cos(d0) * v, px + Math.cos(d0) * a - Math.sin(d0) * v]
  const hs = (t: number, v: number, r: number, w: number): Station => { const q = hd(t * h.len, v, 0); return [q[0], q[1], q[2], r, w] }
  const drop = (h.skull - h.snout) * 0.42, brow = h.stop * (h.skull - h.snout)
  k.limb('head', [
    hs(-0.1, -0.1 * h.skull, h.skull * 0.86, h.w), hs(0.18, -drop * 0.35, h.skull, h.w), hs(0.42, -drop * 0.55 - brow * 0.4, mix(h.skull, h.snout, 0.42 + h.stop * 0.4), h.w * 0.94),
    hs(0.68, -drop * 0.75 - brow, mix(h.skull, h.snout, 0.84), h.w * 0.95), hs(0.93, -drop * 0.95 - brow, h.snout * 1.06, h.w * 1.02),
  ], (u, x, y, z, o) => { headRig(u, x, y, z, o); o[3] = ramp(0, 0.16, u) }, { rings: [10, 4], sides: [12, 6], cap: [0.5, 0.75], blend: soft * 0.55 })

  // Legs. Two joints each: shoulder and knee in front, hip and hock behind.
  const t = p.leg, tm = t ** 0.7, zf = 0.3 * Z, zh = -0.36 * Z, hoof = p.foot === 'hoof', footLen = p.foot === 'sole' ? 0.1 : p.foot === 'paw' ? 0.06 : 0.02
  const legRig = (idx: number, hy: number, hz: number, ky: number, kz: number): Rig => (_u, _x, y, _z, o) => {
    o[0] = PART.leg; o[1] = ramp(hy + 0.02, Math.min(hy - 0.05, B - 0.02), y); o[2] = idx; o[3] = ramp(ky + 0.035, ky - 0.035, y); o[4] = hy; o[5] = hz; o[6] = ky; o[7] = kz
  }
  k.pair((side) => {
    const x = (f: number): number => side * W * f, sp = p.sprawl
    const front = legRig(side > 0 ? 1 : 3, mix(B, top[4], 0.42), zf, 0.52 * B, zf), hind = legRig(side > 0 ? 0 : 2, mix(B, top[1], 0.5), zh, 0.6 * B, zh - 0.17 * B)
    k.limb('leg', [
      [x(0.5), mix(B, top[4], 0.58), zf - 0.01, Math.min(0.112 * tm, (top[4] - B) * 0.36), 0.8], [x(0.62 * sp), B + 0.05, zf - 0.035, 0.066 * tm, 0.95], [x(0.58 * sp * 1.02), 0.76 * B, zf - 0.012, 0.043 * t, 0.95],
      [x(0.55 * sp), 0.52 * B, zf + 0.004, 0.034 * t, 1], [x(0.54 * sp), 0.3 * B, zf - 0.004, 0.0245 * t, 1], [x(0.54 * sp), 0.13 * B, zf, 0.029 * t, 1], [x(0.54 * sp), 0.045, zf + 0.02, 0.028 * t, 1.05],
    ], front, { rings: [13, 5], sides: [9, 4], cap: [0.4, 0.4], blend: soft * 0.7 })
    k.limb('leg', [
      [x(0.42), mix(B, top[1], 0.62), zh + 0.015, Math.min(0.15 * tm * (p.haunch ?? 1), (top[1] - B) * 0.42), 0.62], [x(0.62 * sp), B + 0.045, zh + 0.055, 0.096 * tm * (p.haunch ?? 1), 0.8], [x(0.6 * sp), 0.79 * B, zh - 0.035 * B, 0.053 * tm, 0.9],
      [x(0.56 * sp), 0.6 * B, zh - 0.18 * B, 0.036 * t, 0.95], [x(0.55 * sp), 0.33 * B, zh - 0.155 * B, 0.026 * t, 1], [x(0.55 * sp), 0.135 * B, zh - 0.13 * B, 0.031 * t, 1], [x(0.55 * sp), 0.045, zh - 0.1 * B, 0.029 * t, 1.05],
    ], hind, { rings: [13, 5], sides: [9, 4], cap: [0.4, 0.4], blend: soft * 0.7 })
    for (const [rig, fz] of [[front, zf + 0.026], [hind, zh - 0.1 * B + 0.006]] as const) {
      if (hoof) k.limb('hoof', [[x(0.545 * sp), 0.052, fz, 0.029 * t, 1], [x(0.545 * sp), 0.0, fz + 0.012, 0.04 * t, 1]], rig, { rings: [1, 1], sides: [8, 4], cap: [0, 0] })
      else {
        const fr = Math.min(0.05, 0.027 * t)
        k.limb('foot', [[x(0.55 * sp), fr * 0.95, fz - 0.03, fr * 0.9, 1.1], [x(0.56 * sp), fr * 0.9, fz + footLen * 0.5, fr, 1.3], [x(0.57 * sp), fr * 0.62, fz + footLen + 0.02, fr * 0.66, 1.6]], rig, { rings: [4, 1], sides: [8, 4], cap: [0.5, 0.6], blend: 0.03 })
      }
    }
  })

  // Tail, then everything that sits on the head.
  const tl = p.tail, by = top[0] - 0.045, bz = -0.5 * Z
  const tailRig: Rig = (u, _x, _y, _z, o) => { o[0] = PART.tail; o[1] = u; o[4] = by; o[5] = bz; o[6] = tl.len }
  if (tl.len > 0.02) {
    const thick = tl.kind === 'thick', st: Station[] = []
    for (let i = 0; i <= 5; i++) {
      const u = i / 5
      // Starts along the back line, then hangs; long tails curve up again at the tip.
      const bend = reptile ? 0 : tl.lift < 0 ? tl.lift * D * ramp(0, 0.35, u) + (thick ? ramp(0.55, 1, u) * 55 * D : 0) : (tl.lift + (tl.len > 0.5 ? 105 * u : 0)) * D
      const prev = st.at(-1)
      const r = tl.kind === 'thin' ? tl.r * (1 - u * 0.5) + (u > 0.75 ? tl.r * 1.1 : 0) : tl.kind === 'brush' ? tl.r * (0.6 + Math.sin(Math.PI * Math.min(0.92, u * 0.9 + 0.1)) * 0.75) : tl.kind === 'hair' ? tl.r * (0.5 + 1.05 * Math.sin(Math.PI * u * 0.8)) * (1 - 0.6 * ramp(0.7, 1, u)) : tl.r * (1 - u * (reptile ? 0.93 : 0.42))
      st.push(prev ? [0, Math.max(r * 0.7, prev[1] + (Math.sin(bend) - (reptile ? (by - 0.12) / tl.len : 0)) * tl.len / 5), prev[2] - Math.cos(bend) * (tl.len / 5), r, 0.9] : [0, by, bz + 0.05, reptile ? tl.r * 1.02 : r, 0.9])
    }
    k.limb(tl.kind === 'hair' ? 'hair' : 'tail', st, tailRig, { rings: [10, 4], sides: [8, 4], cap: [0.3, 0.8], blend: reptile || thick ? soft : 0 })
  }
  k.pair((side) => {
    const e = hd(0.3 * h.len, h.skull * 0.3 - drop * 0.4, side * h.skull * h.w * 0.84)
    k.ball('eye', e[0], e[1], e[2], p.eye, headRig)
    if (kind === 'giant') {
      // Broad flaps hinged behind the eye, hanging back over the neck.
      const e2 = p.ear, q = hd(-0.02 * h.len, 0.1 * h.skull, side * h.skull * h.w * 0.9)
      k.sheet('ear', (u, v) => { const half = e2.wid * 0.62 * Math.sin(Math.PI * (0.13 + 0.8 * u)) ** 0.7, t2 = (v - 0.5) * 2; return [q[0] + side * (0.015 + 0.6 * e2.len * u * (1 - 0.25 * u)), q[1] - 0.02 - t2 * half - 0.05 * u, q[2] - e2.len * u * (0.9 - 0.25 * t2 * u)] }, (u, x, y, z, o) => { headRig(u, x, y, z, o); o[2] = side * u * 0.5 }, { nu: [8, 3], nv: [8, 3], thickness: 0.008 })
    } else if (p.ear.len > 0) {
      const er = p.ear, dir = new THREE.Vector3(side * er.out, 1 - er.out * 0.45, 0).normalize()
      k.sheet('ear', (u, v) => {
        const half = er.wid * 0.5 * Math.sin(Math.PI * (0.14 + u * 0.84)) ** 0.7, q = (v - 0.5) * 2, cup = (1 - q * q) * er.wid * 0.3
        const flat = er.out > 0.8
        // Upright ears are cupped and open half to the front, half to the side.
        return hd(-0.02 * h.len - u * er.len * er.back + (flat ? q * half : cup * 0.4 - q * half * 0.65), h.skull * 0.62 + dir.y * er.len * u - (flat ? cup : 0), side * (h.skull * h.w * 0.55 + (flat ? 0 : q * half * 0.76 - cup * 0.4)) + dir.x * er.len * u)
      }, (u, x, y, z, o) => { headRig(u, x, y, z, o); o[2] = side * u }, { nu: [6, 2], nv: [4, 2], thickness: 0.006 })
    }
    if (p.horn !== 'none') {
      const L = p.hornLen, x0 = side * h.skull * h.w * 0.5, y0 = h.skull * 0.72
      const beam = (pts: readonly (readonly [number, number, number, number])[], tag: string): void => k.limb(tag, pts.map(([a, v, x, r]): Station => { const q = hd(a, v, x); return [q[0], q[1], q[2], r, 1] }), ornament(headRig), { rings: [9, 3], sides: [6, 3], cap: [0, 1] })
      /** The same, but laid out level: forward, up and outward from a root on the head. For heads that hang. */
      const level = (a: number, v: number, x: number, pts: readonly (readonly [number, number, number, number])[]): void => { const q = hd(a, v, x); k.limb('horn', pts.map(([f, up2, out, r]): Station => [q[0] + side * out, q[1] + up2, q[2] + f, r, 1]), ornament(headRig), { rings: [10, 4], sides: [7, 4], cap: [0, 1] }) }
      if (p.horn === 'antler') {
        const a = 0.52 * L
        beam([[0, y0, x0, 0.02], [-0.18 * a, y0 + 0.36 * a, x0 + side * 0.24 * a, 0.017], [-0.16 * a, y0 + 0.78 * a, x0 + side * 0.44 * a, 0.014], [0.12 * a, y0 + 1.12 * a, x0 + side * 0.4 * a, 0.008]], 'antler')
        beam([[-0.03 * a, y0 + 0.1 * a, x0 + side * 0.05 * a, 0.012], [0.18 * a, y0 + 0.2 * a, x0 + side * 0.1 * a, 0.01], [0.3 * a, y0 + 0.4 * a, x0 + side * 0.1 * a, 0.005]], 'antler')
        beam([[-0.18 * a, y0 + 0.45 * a, x0 + side * 0.29 * a, 0.012], [0.02 * a, y0 + 0.6 * a, x0 + side * 0.32 * a, 0.009], [0.1 * a, y0 + 0.82 * a, x0 + side * 0.28 * a, 0.004]], 'antler')
        beam([[-0.16 * a, y0 + 0.76 * a, x0 + side * 0.43 * a, 0.011], [-0.28 * a, y0 + 0.98 * a, x0 + side * 0.5 * a, 0.008], [-0.3 * a, y0 + 1.16 * a, x0 + side * 0.5 * a, 0.004]], 'antler')
      } else if (p.horn === 'bull') {
        const a = 0.31 * L
        level(-0.02, y0 * 0.72, x0 * 1.1, [[0, 0, 0, 0.036], [0.02, 0.02 * a, 0.55 * a, 0.033], [0.2 * a, 0.28 * a, 1.0 * a, 0.023], [0.3 * a, 0.8 * a, 1.08 * a, 0.006]])
      } else if (p.horn === 'swept') {
        const a = 0.42 * L
        beam([[0.0, y0, x0, 0.03], [-0.1 * a, y0 + 0.5 * a, x0 + side * 0.1 * a, 0.027], [-0.5 * a, y0 + 0.8 * a, x0 + side * 0.2 * a, 0.02], [-0.95 * a, y0 + 0.68 * a, x0 + side * 0.34 * a, 0.006]], 'horn')
      } else if (p.horn === 'curl') {
        const a = 0.17 * (0.5 + L * 0.5), turnAt = (q: number, r: number): [number, number, number, number] => [-a * 0.5 + Math.cos(q) * a * 0.75, Math.sin(q) * a * 0.95 - a * 0.35, 0.02 + (1.6 - q) * 0.022 + (1.6 - q) ** 2 * 0.006, r]
        level(0.0, y0 * 0.9, x0, [turnAt(1.5, 0.034), turnAt(2.5, 0.033), turnAt(3.6, 0.028), turnAt(4.7, 0.021), turnAt(5.7, 0.013), turnAt(6.5, 0.005)])
      } else if (p.horn === 'tusk') {
        if (kind === 'giant') { const a = 0.52 * L; level(0.8 * h.len, -h.snout * 0.2, side * h.snout * 0.8, [[0, 0, 0, 0.026], [0.3 * a, -0.32 * a, 0.1 * a, 0.023], [0.72 * a, -0.36 * a, 0.16 * a, 0.017], [a, -0.12 * a, 0.08 * a, 0.006]]) }
        else if (cat) level(0.88 * h.len, -h.snout * 0.7, side * h.snout * 0.45, [[0, 0, 0, 0.011], [0.004, -0.045, 0, 0.009], [-0.006, -0.095, 0, 0.003]])
        else level(0.72 * h.len, -h.snout * 1.1 - brow, side * h.snout * 0.95, [[0, 0, 0, 0.012], [0.012, 0.015, 0.018, 0.01], [0.012, 0.075, 0.03, 0.003]])
      } else {
        const a = (kind === 'giraffe' ? 0.5 : 0.44) * L
        beam([[0.01, y0, x0, 0.018], [-0.12 * a, y0 + 0.4 * a, x0 + side * 0.16 * a, 0.016], [-0.3 * a, y0 + 0.75 * a, x0 + side * 0.18 * a, 0.012], [-0.32 * a, y0 + 1.1 * a, x0 + side * 0.1 * a, kind === 'giraffe' ? 0.016 : 0.004]], 'horn')
      }
    }
    if (p.mane > 0 && kind === 'horse') {
      // Hair falling from the crest and lying on the neck, longer on one side, with a ragged lower edge.
      const c = Math.cos(a0), si = Math.sin(a0), fall = (side > 0 ? 1.25 : 0.5) * (0.75 + 0.35 * p.mane)
      k.sheet('hair', (u, v) => {
        const q = mix(0.08, 1.04, u) * n.len, r = mix(n.r0, n.r1, Math.min(1, u) ** 0.8), rag = 0.82 + 0.18 * Math.sin(u * 31) * Math.sin(u * 13.7 + 1), a = v * fall * rag * (0.55 + 0.45 * Math.sin(Math.PI * Math.min(1, u * 0.7 + 0.25)))
        const lay = 1.09 + 0.06 * Math.sin(Math.PI * v), f = r * Math.cos(a) * lay + 0.012 * (1 - v)
        return [side * r * n.w * Math.sin(a) * lay * 1.06, n.y + si * q + c * f, n.z + c * q - si * f]
      }, neckRig, { nu: [18, 5], nv: [5, 2], thickness: 0.008 })
      k.limb('hair', [hs(-0.12, h.skull * 0.95, 0.03, 1.1), hs(0.12, h.skull * 0.98, 0.032, 1.2), hs(0.42, h.skull * 0.62, 0.012, 1.6)], headRig, { rings: [4, 2], sides: [6, 3], cap: [0.8, 0.8] })
    }
  })
  if (p.mane > 0.2 && kind === 'cat') {
    // Heavy hair from behind the ears to the chest, deeper below the neck than above it.
    k.limb('mane', [-0.75, -0.2, 0.35, 0.85, 1.12].map((f, i): Station => [0, n.y - [0.11, 0.09, 0.055, 0.02, 0.0][i]! + Math.sin(a0) * n.len * f, n.z - 0.02 + Math.cos(a0) * n.len * f, [0.17, 0.262, 0.275, 0.225, 0.16][i]! * (0.78 + 0.28 * p.mane), 0.74]), ornament(neckRig), { rings: [18, 5], sides: [28, 8], cap: [0.5, 0.05], ruffle: 0.13 })
  }
  if (kind === 'giant') {
    // The trunk hangs from the brow line and curls forward at the tip.
    const q = hd(0.62 * h.len, 0.02, 0), r = h.snout
    k.limb('trunk', [[0, q[1], q[2], r * 1.1, 0.95], [0, q[1] - 0.16, q[2] + 0.06, r * 0.86, 0.95], [0, q[1] * 0.45, q[2] + 0.055, r * 0.6, 1], [0, 0.13, q[2] + 0.03, r * 0.46, 1], [0, 0.085, q[2] + 0.1, r * 0.38, 1.1]], headRig, { rings: [14, 5], sides: [10, 5], cap: [0.5, 0.5], blend: 0.05 })
  }

  const base = natural(s.look.color), pale = natural(s.look.accent), points = kind === 'horse'
  const lum = base[0] * 0.3 + base[1] * 0.6 + base[2] * 0.1, under: number[] = [0, 0, 0]
  blend(under, base, pale, reptile ? 0.6 : ['cattle', 'bear', 'giant', 'hippo', 'camel', 'horse'].includes(kind) ? 0.22 : 0.72)
  const hair = lum < 0.05 ? pale : kind === 'cat' ? shade(base, 0.42) : shade(base, 0.2)
  const paint: Paint = (tag, u, x, y, z, _nx, ny, nz, o) => {
    if (tag === 'eye') { o[0] = o[1] = o[2] = 0.006; o[3] = 1; return }
    if (tag === 'hoof') { blend(o, KERATIN, shade(KERATIN, 0.6), u); o[3] = 0.45; return }
    if (tag === 'antler') { blend(o, shade(BONE, 0.35), BONE, u); o[3] = 0.25; return }
    if (tag === 'horn') { const ivory = p.horn === 'tusk'; blend(o, ivory ? BONE : HORN, ivory ? BONE : shade(HORN, 0.4), u); o[3] = 0.5; return }
    if (tag === 'hair') { blend(o, hair, shade(hair, 1.5), 0.5 + 0.5 * Math.sin((x + z) * 90 + y * 31)); return }
    if (tag === 'mane') { blend(o, shade(base, 0.75), shade(base, 0.12), 0.75 * ramp(0.95, 0.35, u) * ramp(0.95, -0.3, ny) + 0.3 * Math.sin(z * 61 + y * 47) * Math.sin(x * 70 + z * 23)); return }
    // Darker along the spine, paler below: the counter-shading most mammals share.
    blend(o, base, under, ramp(-0.05, -0.75, ny) * (y > 0.35 * B ? 1 : 0.4) * (y < mix(B, 1, 0.55) || tag === 'neck' || tag === 'head' ? 1 : 0.2))
    const back = 1 - 0.32 * ramp(0.5, 1, ny) * (tag === 'leg' ? 0 : 1) - 0.14 * ramp(0.3, -0.4, ny)
    for (let i = 0; i < 3; i++) o[i]! *= back
    if (tag === 'leg' || tag === 'foot') {
      const low2 = ramp(0.75 * B, 0.25 * B, y)
      if (points) blend(o, o, shade(base, 0.12), low2 * 0.92)
      else if (cat || kind === 'canid') blend(o, o, s.bodyMassKg < 14 ? shade(base, 0.15) : pale, low2 * (s.bodyMassKg < 14 ? 0.8 : 0.4))
      else blend(o, o, shade(base, 0.45), low2 * 0.55)
    }
    if ((kind === 'deer' || (kind === 'goat' && p.horn !== 'curl')) && tag !== 'head' && nz < 0) blend(o, o, pale, ramp(-0.43 * Z, -0.5 * Z, z) * ramp(-0.35, -0.8, nz) * ramp(1.02, 0.86, y) * 0.85)
    if (tag === 'tail') { if (tl.kind === 'thin' && u > 0.72) blend(o, o, shade(base, 0.15), 0.85); else if (tl.kind === 'brush') blend(o, o, kind === 'canid' ? shade(base, 0.35) : pale, ramp(0.55, 0.95, u) * 0.6) }
    if (tag === 'ear') { blend(o, base, kind === 'canid' || cat ? shade(base, 0.35) : shade(base, 0.7), u); if (kind !== 'giant' && (nz > 0.3 || ny < -0.3)) blend(o, o, [0.42, 0.29, 0.23], 0.35); return }
    if (tag === 'head') {
      if (hoof && !points && kind !== 'boar') blend(o, o, pale, ramp(0.62, 0.78, u) * 0.45)
      if (cat || kind === 'canid') blend(o, o, pale, ramp(0.55, 0.85, u) * ramp(0.2, -0.3, ny) * (cat ? 0.75 : 0.5))
      const nose = cat || kind === 'canid' || kind === 'bear' ? ramp(0.93, 0.99, u) * ramp(0.08, 0.35, ny + nz * 0.45) : ramp(0.88, 1, u) * (kind === 'horse' || kind === 'giant' ? 0.55 : 0.85)
      if (!reptile) { blend(o, o, DARK, nose * 0.88); o[3] = nose * 0.45 }
      if (kind === 'bear') blend(o, o, pale, ramp(0.4, 0.7, u) * (1 - nose) * 0.35)
    }
    if ((kind === 'giant' && p.shag < 0.25) || kind === 'hippo') o[3] = Math.max(o[3]!, 0.22)
    if (reptile) {
      const q = Math.sin(z * 4.3 + Math.sin(x * 7) * 0.7)
      blend(o, o, shade(base, 0.35), ramp(0.35, 0.8, q) * ramp(-0.2, 0.4, ny) * 0.55)
      o[3] = 0.32
    }
  }

  const lods: Body['lods'] = [k.build(0, p.h, paint), k.build(1, p.h, paint)]
  const headBuilt = d0, upHead = -h.drop * D
  return {
    lods, dims: {
      rig: reptile ? RIG.reptile : RIG.legged, height: p.h, length: p.h * (Z + n.len + h.len * 0.6), width: p.h * W, stand: 0, leg: p.h * mix(B, 1, 0.35),
      neckUp: up - a0, headUp: upHead - headBuilt - (up - a0), neckDown: canFeedLow ? down - a0 : -12 * D, headDown: canFeedLow ? -74 * D - headBuilt - (down - a0) : -10 * D,
      restDrop: p.h * (B - 0.02) * (reptile ? 0.7 : 1), grain: ((reptile ? 26 : 34) / p.h) * (1 - p.shag * 0.35), maleOnly: p.horn === 'antler' || (cat && p.mane > 0.2),
    },
  }
}

// ───────────────────────── birds
/** Eagles and vultures soar; geese and herons fly in lines; the very heavy ones only walk; the rest flock. */
export function birdKind(s: Species): 'raptor' | 'large' | 'small' | 'runner' {
  const m = s.bodyMassKg
  if (m > 22) return 'runner'
  if (m > 1.2 && (s.guild === 'apex' || s.guild === 'predator' || s.guild === 'scavenger' || (s.prey.length > 0 && s.aggression > 0.05))) return 'raptor'
  return m > 1.1 && s.mobility > 0.65 ? 'large' : 'small'
}

function bird(s: Species): Body {
  const kind = birdKind(s), m = Math.max(0.008, s.bodyMassKg), span = 1.12 * m ** 0.39, bl = kind === 'runner' ? 0.33 * cbrt(m) : span * (kind === 'small' ? 0.6 : 0.42), k = new Skin()
  const runner = kind === 'runner', long = kind === 'large' || runner, legLen = runner ? 0.95 : long ? 0.34 : 0.2, wide = kind === 'raptor' ? 1.25 : 1
  const nose = runner ? 0.5 : long ? 0.7 : 0.4, headY = runner ? 0.72 : long ? 0.2 : 0.05, hipY = -0.1, hipZ = 0.0
  const bodyRig: Rig = (_u, _x, _y, _z, o) => { o[0] = PART.torso; o[4] = hipY; o[5] = hipZ }
  const neckRig: Rig = (u, _x, _y, _z, o) => { o[0] = PART.neck; o[1] = ramp(0.1, 0.7, u); o[4] = 0.02; o[5] = 0.24; o[6] = headY; o[7] = nose }
  const headRig: Rig = (_u, _x, _y, _z, o) => { o[0] = PART.neck; o[1] = 1; o[3] = 1; o[4] = 0.02; o[5] = 0.24; o[6] = headY; o[7] = nose }
  k.limb('body', [[0, 0.03, -0.42, 0.03, 1.3], [0, 0.015, -0.24, 0.085, 1.08], [0, 0, -0.02, 0.135, 1], [0, 0.0, 0.17, 0.128, 0.95], [0, 0.02, 0.3, 0.075, 0.9]], bodyRig, { rings: [10, 5], sides: [12, 6], cap: [0.6, 0.6], blend: 0.05 })
  const hr = runner ? 0.045 : long ? 0.05 : 0.082
  k.limb('neck', [[0, 0.02, 0.22, 0.1, 0.9], [0, mix(0.02, headY, 0.3), mix(0.24, nose, 0.55), long ? 0.05 : 0.09, 0.95], [0, mix(0.02, headY, 0.8), mix(0.24, nose, 0.86), long ? 0.036 : 0.084, 1], [0, headY, nose, hr * 0.95, 1]], neckRig, { rings: [7, 3], sides: [10, 5], cap: [0.4, 0.4], blend: 0.05 })
  k.limb('head', [[0, headY, nose - 0.01, hr, 0.95], [0, headY + 0.004, nose + 0.05, hr * 0.94, 0.92], [0, headY - 0.006, nose + 0.1, hr * 0.5, 0.85]], headRig, { rings: [4, 2], sides: [10, 5], cap: [0.7, 0.4], blend: 0.03 })
  const bk = kind === 'raptor' ? 0.1 : long ? 0.15 : 0.085
  k.limb('beak', [[0, headY - 0.004, nose + 0.1, hr * 0.42, 0.8], [0, headY - 0.006, nose + 0.1 + bk * 0.6, hr * 0.27, 0.9], [0, headY - (kind === 'raptor' ? 0.045 : 0.014), nose + 0.1 + bk, hr * 0.07, 1]], headRig, { rings: [4, 1], sides: [6, 4], cap: [0, 0.6] })
  k.pair((side) => { k.ball('eye', side * hr * 0.8, headY + hr * 0.22, nose + 0.055, hr * 0.2, headRig) })

  // Wing planform: shoulder, wrist, tip; raptors get separated primaries.
  const half = runner ? 0.32 : (span / bl) * 0.5 - 0.09, sx = 0.09, sy = 0.065
  k.pair((side) => {
    const rig: Rig = (_u, x, _y, _z, o) => { o[0] = PART.wing; o[1] = Math.max(0, Math.abs(x) - sx) / half; o[2] = side; o[4] = sx; o[5] = sy; o[6] = half; o[7] = 0.2 }
    k.sheet('wing', (v, f) => {
      const lead = 0.22 + 0.1 * wide * Math.sin(Math.min(1, v / 0.42) * Math.PI * 0.5) - ramp(0.4, 1.05, v) * (kind === 'raptor' ? 0.16 : 0.42), chord = (0.36 * wide - 0.05 * v) * (1 - ramp(kind === 'raptor' ? 0.75 : 0.35, 1.08, v) * 0.86)
      const slot = kind === 'raptor' && v > 0.7 ? 1 - 0.35 * f * (0.5 + 0.5 * Math.sin(v * 75)) : 1
      return [side * (sx + half * v), sy + Math.sin(f * Math.PI) * 0.022 * (1 - v * 0.7) + 0.004, lead - chord * f * slot]
    }, rig, { nu: [18, 6], nv: [5, 2], thickness: 0.012 })
    k.limb('shin', [[side * 0.06, hipY + 0.02, hipZ, runner ? 0.075 : 0.045, 1], [side * 0.065, hipY - legLen * 0.42, hipZ + 0.02, runner ? 0.03 : 0.014, 1], [side * 0.065, hipY - legLen * 0.96, hipZ, runner ? 0.018 : 0.009, 1], [side * 0.065, hipY - legLen, hipZ + 0.03, runner ? 0.02 : 0.01, 1.8], [side * 0.065, hipY - legLen, hipZ + 0.1, runner ? 0.014 : 0.006, 2.2]],
      (u, _x, _y, _z, o) => { o[0] = PART.leg; o[1] = 1; o[2] = side > 0 ? 0 : 2; o[3] = ramp(0.2, 0.32, u); o[4] = hipY; o[5] = hipZ; o[6] = hipY - legLen * 0.42; o[7] = hipZ + 0.02 }, { rings: [8, 3], sides: [6, 3], cap: [0.4, 0.8] })
  })
  k.sheet('fan', (u, v) => { const a = (v - 0.5) * (kind === 'raptor' ? 0.95 : 0.6), r = 0.12 + u * (runner ? 0.12 : kind === 'large' ? 0.16 : 0.27) * (1 - 0.12 * Math.abs(v - 0.5)); return [Math.sin(a) * r, 0.035 - Math.abs(v - 0.5) * 0.03, -0.3 - Math.cos(a) * r] }, (_u, _x, _y, _z, o) => { bodyRig(0, 0, 0, 0, o) }, { nu: [3, 1], nv: [8, 3], thickness: 0.01 })

  const base = natural(s.look.color), pale = natural(s.look.accent), legC = [0.2, 0.13, 0.06] as const
  const paint: Paint = (tag, u, x, _y, z, _nx, ny, nz, o) => {
    if (tag === 'eye') { o[0] = o[1] = o[2] = 0.006; o[3] = 1; return }
    if (tag === 'beak') { blend(o, kind === 'raptor' ? [0.42, 0.28, 0.06] : [0.12, 0.1, 0.07], DARK, u); o[3] = 0.5; return }
    if (tag === 'shin') { blend(o, base, legC, ramp(0.12, 0.3, u)); o[3] = u > 0.3 ? 0.3 : 0; return }
    if (tag === 'wing') {
      const v = (Math.abs(x) - sx) / half
      blend(o, base, shade(base, 0.2), ramp(0.3, 0.95, v) * 0.75 + 0.25 * ramp(0.05, -0.2, z))
      if (ny < 0) blend(o, o, pale, 0.62 * (1 - ramp(0.55, 1, v)))
      return
    }
    if (tag === 'fan') { blend(o, shade(base, 0.6), shade(base, 0.22), ramp(0.5, 0.9, u)); if (ny < 0) blend(o, o, pale, 0.4); return }
    blend(o, base, pale, ramp(0.15, -0.55, ny + Math.max(0, nz) * -0.25) * 0.9)
    const back = 1 - 0.25 * ramp(0.4, 1, ny)
    for (let i = 0; i < 3; i++) o[i]! *= back
  }
  return {
    lods: [k.build(0, bl, paint), k.build(1, bl, paint)],
    dims: { rig: RIG.bird, height: bl * (legLen - hipY + headY), stand: bl * (legLen - hipY), length: bl, width: runner ? bl * 0.2 : span * 0.5, leg: bl * legLen, neckUp: runner ? 0.12 : long ? 0.55 : 0, headUp: runner ? -0.1 : long ? -0.55 : 0, neckDown: runner ? -2.0 : long ? -0.75 : -0.7, headDown: runner ? 0.6 : -0.35, restDrop: bl * legLen * 0.8, grain: 26 / bl, maleOnly: false },
  }
}

// ───────────────────────── swimmers
export const isShark = (s: Species): boolean => s.look.bodyPlan === 'fish' && s.bodyMassKg > 30 && s.aggression > 0.35

function swimmer(s: Species): Body {
  const whale = s.look.bodyPlan === 'whale', m = Math.max(0.02, s.bodyMassKg), L = whale ? cbrt(m / (m < 2000 && s.look.tail < 0.45 ? 22 : 11.5)) : cbrt(m / 10), big = whale && m > 2000, hunter = !whale && isShark(s), seal = whale && !big && s.look.tail < 0.45, k = new Skin()
  const rig: Rig = (_u, _x, _y, _z, o) => { o[0] = PART.torso }
  const st: Station[] = big
    ? [[0, 0.01, -0.44, 0.018, 0.9], [0, 0, -0.3, 0.045, 0.8], [0, -0.005, -0.1, 0.092, 0.95], [0, -0.01, 0.12, 0.118, 1], [0, -0.012, 0.3, 0.1, 1], [0, -0.012, 0.42, 0.066, 1.02], [0, -0.012, 0.485, 0.028, 1.1]]
    : seal
      ? [[0, 0, -0.44, 0.03, 1.1], [0, 0, -0.28, 0.07, 1.05], [0, 0, -0.04, 0.115, 1.05], [0, 0.01, 0.16, 0.105, 1], [0, 0.022, 0.3, 0.068, 1], [0, 0.028, 0.41, 0.058, 0.95], [0, 0.016, 0.475, 0.03, 1.1]]
    : whale
      ? [[0, 0, -0.44, 0.016, 0.8], [0, 0, -0.28, 0.05, 0.85], [0, 0, -0.05, 0.098, 0.95], [0, 0, 0.14, 0.104, 0.95], [0, 0.004, 0.3, 0.075, 0.95], [0, -0.012, 0.4, 0.03, 0.9], [0, -0.016, 0.49, 0.014, 1.2]]
      : [[0, 0.002, -0.38, 0.026, 0.4], [0, 0, -0.24, 0.056, 0.5], [0, 0, -0.02, hunter ? 0.088 : 0.118, 0.52], [0, -0.002, 0.16, hunter ? 0.1 : 0.128, 0.54], [0, -0.004, 0.33, 0.088, 0.6], [0, -0.004, 0.46, 0.034, 0.7]]
  k.limb('body', st, rig, { rings: [14, 6], sides: [12, 6], cap: [0.4, 0.8], blend: 0.03 })
  const fin = (tag: string, at: (u: number, v: number) => readonly [number, number, number], fat = 0.006): void => k.sheet(tag, at, rig, { nu: [6, 2], nv: [3, 1], thickness: fat })
  /** Swept triangle: root chord, span, sweep; v runs front to back. */
  const swept = (u: number, v: number, chord: number, reach: number, sweep: number): [number, number] => { const c = chord * (1 - u) ** 0.75 + 0.012; return [reach * u, -sweep * u ** 1.3 - c * v] }
  if (whale) {
    k.pair((side) => {
      fin('fin', (u, v) => { const [a, b] = swept(u, v, 0.12, 0.16, 0.09); return [side * a, 0.004, -0.41 + b + v * 0.03 * (1 - u)] }, 0.008)
      fin('fin', (u, v) => { const [a, b] = swept(u, v, big ? 0.075 : 0.09, big ? 0.22 : 0.15, 0.1); return [side * (0.07 + a * 0.86), -0.05 - a * 0.5, (big ? 0.24 : 0.2) + b] }, 0.01)
      k.ball('eye', side * (big ? 0.082 : 0.068), -0.01, big ? 0.35 : 0.3, 0.006, rig)
    })
    if (!seal) fin('fin', (u, v) => { const [a, b] = swept(u, v, big ? 0.06 : 0.12, big ? 0.03 : 0.1, big ? 0.03 : 0.07); return [0, (big ? 0.07 : 0.088) + a, (big ? -0.16 : 0.04) + b] }, 0.008)
  } else {
    fin('fin', (u, v) => { const q = (u - 0.5) * 2, e = Math.abs(q); return [0, q * (hunter ? 0.17 : 0.125), -0.375 - e ** 1.4 * 0.1 - v * (0.035 + 0.07 * (1 - e) * 0.6) * (1.02 - e * 0.7)] })
    fin('fin', (u, v) => { const [a, b] = swept(u, v, hunter ? 0.12 : 0.24, hunter ? 0.12 : 0.075, hunter ? 0.1 : 0.05); return [0, (hunter ? 0.085 : 0.108) + a, (hunter ? 0.1 : 0.12) + b] })
    fin('fin', (u, v) => { const [a, b] = swept(u, v, 0.1, 0.055, 0.05); return [0, -(hunter ? 0.06 : 0.072) - a, -0.1 + b] })
    k.pair((side) => {
      fin('fin', (u, v) => { const [a, b] = swept(u, v, 0.06, hunter ? 0.17 : 0.1, 0.07); return [side * (0.05 + a * 0.8), -0.04 - a * 0.55, 0.2 + b] })
      k.ball('eye', side * 0.043, 0.022, 0.375, 0.013, rig)
    })
  }
  const base = natural(s.look.color), pale = natural(s.look.accent)
  const paint: Paint = (tag, u, _x, _y, _z, _nx, ny, _nz, o) => {
    if (tag === 'eye') { o[0] = o[1] = o[2] = 0.008; o[3] = 1; return }
    if (tag === 'fin') { blend(o, shade(base, 0.7), shade(base, 0.45), u); o[3] = whale ? 0.62 : 0.45; return }
    blend(o, shade(base, 0.62), pale, ramp(0.35, -0.45, ny))
    o[3] = whale ? 0.66 : 0.6
  }
  return {
    lods: [k.build(0, L, paint), k.build(1, L, paint)],
    dims: { rig: whale ? RIG.whale : RIG.fish, height: L * 0.22, stand: 0, length: L, width: L * 0.12, leg: L * 0.5, neckUp: 0, headUp: 0, neckDown: 0, headDown: 0, restDrop: 0, grain: 1 / L, maleOnly: false },
  }
}

// ───────────────────────── insects
/** One geometry is a whole swarm: each insect is a pair of beating wings, moved by the shader. */
function swarm(s: Species, rng: Rng): Body {
  const size = Math.min(0.045, Math.max(0.014, 0.05 * cbrt(Math.max(1e-6, s.bodyMassKg) / 0.0005))), base = natural(s.look.color), pale = natural(s.look.accent)
  const lod = (n: number): THREE.BufferGeometry => {
    const pos = new Float32Array(n * 18), nrm = new Float32Array(n * 18), rig = new Float32Array(n * 24), joint = new Float32Array(n * 24), coat = new Uint8Array(n * 24), index: number[] = []
    const r = rng.fork('motes')
    for (let i = 0; i < n; i++) {
      const a = r.range(0, Math.PI * 2), q = Math.sqrt(r.next()) * 0.95, hx = Math.cos(a) * q, hy = r.range(-0.55, 0.65) * (1 - q * 0.5), hz = Math.sin(a) * q, seed = r.next(), k = r.range(0.7, 1.3)
      const wings: [number, number][] = [[0, 0.3], [0, -0.35], [-1, 0.12], [0, 0.3], [0, -0.35], [1, 0.12]]
      wings.forEach(([wx, wz], j) => {
        const v = i * 6 + j
        pos.set([hx, hy, hz], v * 3)
        nrm[v * 3 + 1] = 1
        rig.set([PART.mote, wx * size * k, wz * size * k * 1.6, seed], v * 4)
        joint.set([hx, hy, hz, 0], v * 4)
        const c = wx === 0 ? shade(base, 0.6) : pale
        for (let e = 0; e < 3; e++) coat[v * 4 + e] = 255 * Math.sqrt(c[e]!)
      })
      const v = i * 6
      index.push(v, v + 1, v + 2, v, v + 2, v + 1, v + 3, v + 4, v + 5, v + 3, v + 5, v + 4)
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)).setAttribute('normal', new THREE.BufferAttribute(nrm, 3)).setAttribute('aRig', new THREE.BufferAttribute(rig, 4)).setAttribute('aJoint', new THREE.BufferAttribute(joint, 4)).setAttribute('aCoat', new THREE.BufferAttribute(coat, 4, true)).setIndex(index)
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2)
    return g
  }
  return { lods: [lod(64), lod(26)], dims: { rig: RIG.swarm, height: 1.2, stand: 0, length: 1.6, width: 0.8, leg: 1, neckUp: 0, headUp: 0, neckDown: 0, headDown: 0, restDrop: 0, grain: 1, maleOnly: false } }
}

/** Coat pattern drawn by the fragment shader: 0 plain, 2 spotted, 3 striped. Maneless cats and giraffe-like browsers carry one. */
export const patternOf = (s: Species): number => (s.look.bodyPlan === 'cat' ? (s.look.mane >= 0.1 ? 0 : s.bodyMassKg > 100 ? 3 : 2) : s.look.bodyPlan === 'quadruped' && legKind(s) === 'giraffe' ? 2 : 0)

/** Procedural body for a species, the same for everyone: the only inputs are the species' own traits. */
export function buildBody(s: Species): Body {
  const rng = new Rng(s.id * 7919 + 17)
  switch (s.look.bodyPlan) {
    case 'bird': return bird(s)
    case 'fish': case 'whale': return swimmer(s)
    case 'insect': return swarm(s, rng)
    default: return legged(s, rng)
  }
}
