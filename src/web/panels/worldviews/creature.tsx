/** Side-on drawing of a species, built from its recorded body plan, mass, horns, tail, mane and colours. */
import { memo, useMemo } from 'react'
import type { Species } from '../../../sim/types.ts'

type P = [x: number, y: number, r: number]
type Tone = 'body' | 'shade' | 'accent' | 'eye'
/** x0, y0, x1, y1 */
type Box = [number, number, number, number]
interface Part { d: string; tone: Tone; box: Box }

/** Smooth outline around a centre line whose thickness varies from point to point. */
function tube(pts: P[]): { d: string; box: Box } {
  const c: P[] = []
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i - 1] ?? pts[i]!, b = pts[i]!, d = pts[i + 1]!, e = pts[i + 2] ?? d
    for (let k = 0; k < 6; k++) {
      const t = k / 6, t2 = t * t, t3 = t2 * t
      c.push([0, 1, 2].map((j) => 0.5 * (2 * b[j]! + (d[j]! - a[j]!) * t + (2 * a[j]! - 5 * b[j]! + 4 * d[j]! - e[j]!) * t2 + (3 * b[j]! - a[j]! - 3 * d[j]! + e[j]!) * t3)) as P)
    }
  }
  c.push(pts[pts.length - 1]!)
  const up: string[] = [], down: string[] = [], box: Box = [Infinity, Infinity, -Infinity, -Infinity]
  c.forEach(([x, y, r], i) => {
    const p = c[Math.max(0, i - 1)]!, q = c[Math.min(c.length - 1, i + 1)]!
    const dx = q[0] - p[0], dy = q[1] - p[1], L = Math.hypot(dx, dy) || 1, w = Math.max(0.3, r)
    box[0] = Math.min(box[0], x - w); box[1] = Math.min(box[1], y - w); box[2] = Math.max(box[2], x + w); box[3] = Math.max(box[3], y + w)
    up.push(`${(x + (dy / L) * w).toFixed(1)} ${(y - (dx / L) * w).toFixed(1)}`)
    down.push(`${(x - (dy / L) * w).toFixed(1)} ${(y + (dx / L) * w).toFixed(1)}`)
  })
  const r0 = Math.max(0.3, c[0]![2]).toFixed(1), r1 = Math.max(0.3, c[c.length - 1]![2]).toFixed(1)
  return { d: `M${up.join('L')}A${r1} ${r1} 0 0 1 ${down[down.length - 1]}L${down.reverse().slice(1).join('L')}A${r0} ${r0} 0 0 1 ${up[0]}Z`, box }
}
const clamp = (v: number): number => Math.max(0, Math.min(1, v))

/** Parts from back to front in a box 200 wide; the ground is at y = 120. */
function build(s: Species): Part[] {
  const { bodyPlan, horns, tail, mane } = s.look
  const out: Part[] = []
  const add = (tone: Tone, ...pts: P[]): void => { out.push({ ...tube(pts), tone }) }
  const eye = (x: number, y: number, r = 1.5): void => add('eye', [x, y, r], [x + 0.2, y, r])
  /** 0 slender .. 1 massive */
  const b = clamp((Math.log10(Math.max(0.01, s.bodyMassKg)) - 1.6) / 1.8)
  const hunter = s.guild === 'predator' || s.guild === 'apex' || s.guild === 'scavenger'
  if (bodyPlan === 'quadruped' && hunter) {
    // Dog-like: level back, pricked ears, long muzzle, brush.
    const leg = (tone: Tone, x: number): void => add(tone, [x, 70, 8], [x + 1, 88, 4.8], [x, 105, 3.4], [x, 114, 3], [x + 5, 117.8, 2.4])
    const hind = (tone: Tone, x: number): void => add(tone, [x, 70, 11], [x - 1, 87, 6.4], [x - 10, 100, 3.5], [x - 7, 113, 3], [x - 2, 117.8, 2.4])
    leg('shade', 109); hind('shade', 63)
    add('body', [42, 60, 4], [28, 70, 4 + 4.5 * tail], [17, 86, 3.6 + 4.6 * tail], [12, 101, 1.2])
    add('body', [46, 64, 12], [68, 65, 12], [92, 66, 14], [114, 64, 15.5])
    add('body', [112, 60, 13], [129, 48, 9.6], [139, 40, 8.6])
    if (mane > 0.12) add('accent', [92, 51, 0.6], [112, 45, 2 + 5 * mane], [131, 33, 1.5 + 3 * mane])
    add('shade', [136, 32, 3.6], [134, 21, 0.9]); add('body', [141, 32, 3.8], [141, 20, 0.9])
    add('body', [139, 39, 9], [151, 43, 6], [164, 47, 3.6], [168, 47.6, 3])
    leg('body', 118); hind('body', 51)
    eye(148, 39)
  } else if (bodyPlan === 'quadruped' && s.bodyMassKg >= 2500) {
    // Trunk, tusks and pillar legs.
    const leg = (tone: Tone, x: number): void => add(tone, [x, 76, 14], [x + 1, 94, 10], [x, 110, 9.6])
    leg('shade', 102); leg('shade', 64)
    add('shade', [34, 58, 2.6], [27, 72, 2], [27, 84 + 14 * tail, 1.4])
    add('body', [48, 58, 22], [76, 50, 27], [104, 48, 26], [120, 52, 20])
    if (mane > 0.12) add('accent', [48, 32, 0.6], [80, 21, 4 + 6 * mane], [112, 21, 5 + 6 * mane], [140, 21, 2 + 4 * mane], [154, 27, 0.8])
    add('body', [126, 44, 18], [146, 38, 16.5], [152, 46, 12])
    add('body', [155, 48, 9.5], [166, 66, 6.6], [168, 88, 4.8], [173, 104, 3.4], [181, 106, 2.4])
    if (horns > 0.05) add('accent', [156, 60, 3.4], [167, 74 + 4 * horns, 3], [182 + 6 * horns, 74 - 4 * horns, 1.8], [192, 62 - 8 * horns, 0.7])
    add('shade', [132, 34, 9], [126, 48, 12], [128, 60, 6])
    leg('body', 116); leg('body', 50)
    eye(154, 38, 1.7)
  } else if (bodyPlan === 'quadruped' && s.guild === 'omnivore') {
    // Boar-like: heavy shoulders, low head, snout.
    const leg = (tone: Tone, x: number): void => add(tone, [x, 80, 10], [x + 1, 96, 5], [x, 108, 3.6], [x + 2, 117.6, 2.8])
    leg('shade', 104); leg('shade', 62)
    add('accent', [38, 66, 2.6], [28, 72, 2], [26 - 8 * tail, 82 + 10 * tail, 1.2])
    add('body', [46, 72, 16], [72, 68, 19.5], [100, 66, 22], [118, 70, 17])
    if (mane > 0.12) add('accent', [62, 52, 0.6], [88, 44, 2 + 5 * mane], [112, 44, 2 + 5 * mane], [134, 58, 0.8])
    add('body', [116, 70, 17], [138, 76, 12], [156, 84, 6.6], [167, 88, 5.2])
    add('shade', [130, 60, 4], [126, 50, 1.2])
    if (horns > 0.05) add('accent', [156, 90, 2], [163, 87, 1.8], [165, 80 - 8 * horns, 0.6])
    leg('body', 116); leg('body', 52)
    eye(142, 71)
  } else if (bodyPlan === 'quadruped') {
    const R = 14 + 9 * b, k = 1 + 0.95 * b, hx = 150 + 6 * b, hy = 25 + 30 * b
    const leg = (tone: Tone, x: number): void => add(tone, [x, 68, R * 0.5], [x + 1, 85, 4.4 * k], [x + 1, 101, 2.8 * k], [x, 113, 2.5 * k], [x + 3, 118, 2.4 * k])
    const hind = (tone: Tone, x: number): void => add(tone, [x, 68, R * 0.66], [x - 3, 84, 6 * k], [x - 9, 98, 3 * k], [x - 5, 112, 2.5 * k], [x - 2, 118, 2.4 * k])
    leg('shade', 109); hind('shade', 67)
    add('accent', [40, 52, 3.5], [32, 58, 3], [29 - 3 * tail, 64 + 34 * tail, 1.2 + 2.2 * tail])
    add('body', [46, 58, R * 0.78], [62, 57, R * 0.98], [90, 60, R * 0.95], [113, 58, R * 1.04], [122, 57, R * 0.8])
    add('body', [114, 53, R * 0.82], [133, (50 + hy) / 2 + 2, 8 + 6 * b], [hx - 4, hy + 3, 6.6 + 4 * b])
    if (mane > 0.12) add('accent', [98, 45 - 6 * b, 0.6], [118, 41 - 4 * b, 2 + 5 * mane], [134, (34 + hy) / 2, 3 + 5 * mane], [hx - 7, hy - 6, 1.5 + 3 * mane])
    add('shade', [hx - 7, hy - 4, 2], [hx - 15, hy - 9, 3], [hx - 21, hy - 10, 0.8])
    add('body', [hx - 4, hy, 7.2 + 3.4 * b], [hx + 9, hy + 6, 5.8 + 2.6 * b], [hx + 21, hy + 13, 3.4 + 2 * b])
    if (horns > 0.05) {
      if (b < 0.62) {
        const h = 12 + 30 * horns
        add('accent', [hx - 3, hy - 6, 2], [hx - 10, hy - 6 - h * 0.45, 1.7], [hx - 4, hy - 6 - h, 0.7])
        if (s.guild === 'browser') { add('accent', [hx - 8, hy - 6 - h * 0.3, 1.4], [hx + 4, hy - 6 - h * 0.5, 0.6]); add('accent', [hx - 10, hy - 6 - h * 0.55, 1.4], [hx - 21, hy - 8 - h * 0.85, 0.6]) }
      } else for (const [tone, x] of [['shade', 9], ['accent', 0]] as const) add(tone, [hx - 7 + x, hy - 7, 3.4], [hx - 1 + x, hy - 13, 3.2], [hx + 5 + x + 5 * horns, hy - 17 - 5 * horns, 2.4], [hx + 3 + x + 5 * horns, hy - 20 - 19 * horns, 0.7])
    }
    leg('body', 119); hind('body', 55)
    eye(hx + 3, hy, 1.4 + 0.4 * b)
  } else if (bodyPlan === 'cat') {
    const leg = (tone: Tone, x: number): void => add(tone, [x, 74, 9], [x + 2, 91, 5.6], [x, 107, 4.2], [x + 1, 115, 3.8], [x + 6, 117.5, 3])
    const hind = (tone: Tone, x: number): void => add(tone, [x, 74, 11.5], [x - 2, 91, 7], [x - 11, 103, 4], [x - 7, 114, 3.8], [x - 1, 117.5, 3])
    leg('shade', 106); hind('shade', 60)
    add('body', [38, 66, 4.4], [24, 68 + 14 * tail, 3.6], [12, 74 + 18 * tail, 3], [4, 66 + 6 * tail, 2.4])
    add('body', [44, 70, 12], [64, 69, 13.5], [90, 72, 12.5], [113, 68, 14.5])
    if (mane > 0.12) add('accent', [116, 66, 11 + 9 * mane], [136, 52, 12 + 9 * mane])
    add('body', [113, 63, 11.5], [130, 54, 10], [141, 48, 10])
    add('shade', [134, 39, 3.6], [133, 34, 1.4])
    add('body', [140, 47, 10.4], [150, 51, 7.2], [156, 54, 5])
    leg('body', 116); hind('body', 49)
    eye(147, 46)
  } else if (bodyPlan === 'bear') {
    const leg = (tone: Tone, x: number): void => add(tone, [x, 80, 13], [x + 2, 99, 9], [x + 1, 112, 7.6], [x + 7, 115.5, 4.6])
    leg('shade', 104); leg('shade', 62)
    add('body', [34, 62, 4.5], [26, 66 + 8 * tail, 3.4])
    add('body', [46, 68, 19], [72, 62, 23], [102, 60, 23.5], [120, 66, 18])
    add('shade', [136, 51, 4], [136, 47, 3.4])
    if (mane > 0.12) add('accent', [66, 42, 0.6], [94, 40, 3 + 5 * mane], [122, 48, 3 + 5 * mane], [136, 53, 0.8])
    add('body', [116, 62, 17], [138, 63, 12.5], [150, 67, 9.5])
    add('body', [148, 67, 9], [161, 72, 5.6], [167, 73, 4.6])
    if (horns > 0.05) add('accent', [158, 78, 2.4], [166, 80, 2.2], [172, 72 - 16 * horns, 0.6])
    leg('body', 116); leg('body', 50)
    eye(152, 63)
  } else if (bodyPlan === 'rodent') {
    const hare = tail < 0.2 && s.bodyMassKg > 1, brush = tail > 0.85
    if (hare) add('accent', [40, 96, 5.5], [36, 93, 5])
    else if (brush) add('body', [48, 104, 6], [28, 96, 10], [22, 70, 12], [36, 50, 11], [30, 38, 3])
    else add('accent', [46, 104, 4], [28, 114, 2.6], [12, 112 - 10 * tail, 1.8], [2, 104 - 24 * tail, 0.8])
    add('shade', [112, 104, 4], [116, 113, 2.6], [122, 118, 2])
    add('body', [54, 98, 17], [82, 88, 24], [110, 94, 17])
    if (hare) { add('shade', [120, 80, 4.4], [112, 58, 5.4], [100, 38, 2]); add('body', [114, 80, 4.6], [102, 62, 5.8], [86, 46, 2]) } else add(brush ? 'body' : 'accent', [114, 76, brush ? 5 : 7.5], [113, 72, brush ? 3 : 7])
    add('body', [112, 92, 14], [130, 95, 9.6], [144, 101, 4.4])
    add('body', [68, 104, 12], [66, 114, 5], [82, 118, 2.8])
    add('body', [118, 104, 4.4], [121, 113, 2.7], [129, 118, 2])
    eye(130, 91, 1.9)
  } else if (bodyPlan === 'bird') {
    add('accent', [58, 68, 8], [34, 80 - 6 * tail, 6.5], [24 - 20 * tail, 90 - 10 * tail, 3.5])
    add('shade', [84, 80, 4.4], [88, 98, 2], [85, 117, 1.6], [95, 118.5, 1.1])
    add('body', [52, 68, 6], [74, 64, 15], [101, 58, 18], [119, 47, 12])
    add('body', [116, 46, 12], [130, 32, 9.6], [133, 31, 9.2])
    add('accent', [137, 31, 5], [147, 33, 3], [155 + 8 * horns, 35 + 5 * horns, 0.8])
    if (mane > 0.12) add('accent', [131, 24, 3], [122, 17 - 8 * mane, 2.4], [111, 14 - 8 * mane, 0.8])
    add('body', [96, 78, 5.4], [100, 97, 2.2], [97, 117, 1.8], [108, 118.5, 1.1])
    add('shade', [108, 54, 10], [83, 64, 11], [52, 78, 2.6])
    eye(135, 29, 1.7)
  } else if (bodyPlan === 'fish') {
    const swift = clamp((Math.log10(Math.max(0.01, s.bodyMassKg)) - 0.6) / 1.4), slim = 1 - 0.2 * swift
    add('accent', [40, 62, 4], [24, 46, 6 - 2.6 * swift], [12, 36 - 8 * tail - 8 * swift, 1.6]); add('accent', [40, 62, 4], [24, 78, 6 - 2.6 * swift], [12, 88 + 8 * tail + 6 * swift, 1.6])
    if (swift < 0.6) add('accent', [70, 46, 7], [92, 36 - 8 * horns, 7], [116, 44, 4]); else add('body', [104, 46, 9], [92, 32, 5], [82, 20, 0.8]); add('accent', [84, 78, 5], [76, 90, 3.4], [66, 94, 1])
    add('body', [32, 62, 3.6], [58, 62, 13 * slim], [96, 60, 21.5 * slim], [132, 62, 17 * slim], [162, 66, 6 - 2 * swift])
    add('shade', [122, 70, 4.6], [106, 80, 5], [94, 82, 1.4])
    eye(146, 60, 2.2)
  } else if (bodyPlan === 'whale') {
    add('shade', [20, 54, 3], [8, 42, 5], [0, 36, 1]); add('body', [20, 55, 3.4], [6, 58, 4.4], [-4, 62, 1])
    add('body', [16, 55, 3.6], [44, 59, 10], [86, 62, 23], [132, 62, 27], [168, 68, 18], [184, 74, 9])
    add('accent', [96, 82, 3], [130, 85, 6], [166, 82, 5], [184, 78, 2])
    if (tail > 0.5) add('body', [88, 44, 6], [78, 32, 3.4], [68, 26, 0.8])
    add('shade', [128, 80, 7], [114, 98, 5.6], [102, 106, 1.4])
    eye(164, 70, 1.9)
  } else if (bodyPlan === 'reptile') {
    add('shade', [98, 98, 5], [106, 108, 3.4], [102, 117, 2.6], [110, 118.5, 1.8]); add('shade', [68, 98, 6], [60, 108, 4], [66, 117, 2.8], [74, 118.5, 1.8])
    add('body', [60, 95, 9.5], [36, 103, 6.4], [16, 112, 3.8], [-2 + 10 * (1 - tail), 114, 1])
    add('body', [54, 95, 11], [82, 91, 13.5], [108, 93, 11])
    if (horns > 0.1 || mane > 0.12) for (let i = 0; i < 6; i++) { const x = 58 + i * 11, h = 7 + 14 * Math.max(horns, mane) * (1 - Math.abs(i - 2.5) / 5); add('accent', [x, 84, 3], [x - 3, 82 - h, 0.6]) }
    add('body', [108, 92, 10], [128, 89, 8.8], [146, 93, 5], [152, 94, 3.6])
    add('body', [110, 98, 5.4], [119, 107, 3.6], [114, 117, 2.8], [123, 118.5, 1.8]); add('body', [58, 98, 6.6], [48, 108, 4.4], [54, 117, 3], [63, 118.5, 1.8])
    eye(136, 86, 1.7)
  } else if (/worm/i.test(s.name)) {
    add('body', [4, 112, 3], [30, 106, 6.5], [58, 113, 7], [88, 104, 7.4], [120, 112, 7], [150, 104, 6], [172, 108, 3.4])
    add('accent', [100, 105, 8], [112, 109, 8])
  } else if (s.guild === 'plankton') {
    // Shrimp-like: curved body, fan tail, many small limbs.
    for (let i = 0; i < 7; i++) add('shade', [70 + i * 11, 70 - i * 2, 2], [64 + i * 12, 86 - i * 2, 1.3], [54 + i * 13, 94 - i, 0.6])
    add('accent', [34, 92, 3.4], [20, 100, 5], [8, 98, 1.4]); add('accent', [34, 92, 3.4], [22, 110, 4.6], [14, 118, 1.2])
    add('body', [34, 90, 4], [46, 72, 8], [74, 58, 12], [110, 52, 13], [138, 56, 9], [156, 60, 3])
    add('shade', [146, 54, 1.4], [170, 40, 1.1], [198, 42, 0.6]); add('shade', [146, 58, 1.4], [174, 62, 1.1], [196, 76, 0.6])
    eye(143, 51, 3)
  } else if (/moth|butterfly/i.test(s.name)) {
    add('shade', [104, 76, 6], [120, 40, 14], [142, 14, 6]); add('body', [98, 82, 6], [70, 56, 19], [44, 30, 16], [30, 14, 6]); add('body', [96, 88, 6], [72, 100, 15], [54, 112, 5])
    add('accent', [58, 44, 6], [62, 48, 6]); add('accent', [72, 96, 4], [74, 99, 4])
    add('shade', [84, 104, 3.4], [102, 86, 6.4], [118, 74, 6]); add('shade', [120, 70, 1.2], [136, 58, 1], [150, 56, 2])
    eye(120, 73, 1.8)
  } else if (s.guild === 'decomposer') {
    // Beetle: domed wing cases, short bent legs.
    for (const [x, k] of [[62, -12], [84, 2], [104, 14]] as const) add('shade', [x, 98, 2.6], [x + k * 0.8, 106, 2.2], [x + k * 1.7, 119, 1])
    add('shade', [120, 92, 1.3], [134, 78, 1.1], [146, 80, 2.4])
    add('body', [104, 92, 13], [120, 97, 8.6], [130, 101, 4])
    add('accent', [44, 98, 7], [68, 84, 20], [94, 84, 19], [106, 92, 11])
    add('shade', [46, 100, 0.6], [74, 92, 1], [108, 86, 0.6])
    eye(124, 95, 1.9)
  } else {
    for (const [x, k] of [[84, -14], [96, 0], [106, 12]] as const) add('shade', [x, 80, 2.4], [x + k * 0.6, 92, 1.9], [x + k * 1.6 - 4, 119, 0.8])
    add('body', [30, 82, 4], [50, 76, 14], [72, 78, 9]); add('body', [78, 78, 8.5], [96, 74, 11.5]); add('body', [110, 74, 8.6], [117, 77, 7])
    add('accent', [96, 64, 5], [66, 50, 9 + 4 * tail], [30, 54, 4])
    add('shade', [114, 66, 1.3], [128, 52, 1.1], [142 + 10 * horns, 50 - 8 * horns, 0.8]); if (horns > 0.3) add('accent', [120, 78, 2.6], [132, 80, 2], [138, 88, 0.7])
    eye(116, 73, 2.2)
  }
  return out
}

/** Mixes a stored colour toward bone until it can be read on the dark panel. */
export function readable(color: number, min = 0.16): string {
  let rgb = [(color >> 16) & 255, (color >> 8) & 255, color & 255]
  const lum = (c: number[]): number => c.reduce((sum, v, i) => sum + [0.2126, 0.7152, 0.0722][i]! * (v / 255) ** 2.2, 0)
  for (let i = 0; i < 12 && lum(rgb) < min; i++) rgb = rgb.map((v, k) => v + ([236, 233, 226][k]! - v) * 0.12)
  return `rgb(${rgb.map(Math.round).join(' ')})`
}
/** Fills a box of the given size, standing on its lower edge. */
export const Creature = memo(function Creature({ species: s, width, height, title }: { species: Species; width: number; height: number; title?: string }) {
  const { parts, view } = useMemo(() => {
    const parts = build(s), b = parts.reduce<Box>((a, p) => [Math.min(a[0], p.box[0]), Math.min(a[1], p.box[1]), Math.max(a[2], p.box[2]), Math.max(a[3], p.box[3])], [Infinity, Infinity, -Infinity, -Infinity])
    return { parts, view: `${b[0] - 1} ${b[1] - 1} ${b[2] - b[0] + 2} ${b[3] - b[1] + 2}` }
  }, [s])
  const body = readable(s.look.color), accent = readable(s.look.accent, 0.2)
  const fill: Record<Tone, string> = { body, shade: `color-mix(in oklab, ${body} 66%, #0a0c0d)`, accent, eye: '#0a0c0d' }
  return (
    <svg className="wv-creature" viewBox={view} width={width} height={height} preserveAspectRatio="xMidYMax meet" role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true}>
      {parts.map((p, i) => <path key={i} d={p.d} fill={fill[p.tone]} stroke={fill[p.tone]} strokeWidth="0.8" />)}
    </svg>
  )
})
