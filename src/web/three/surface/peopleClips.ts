import * as THREE from 'three'
import { BONES } from './peopleBody.ts'
import { Rig, STAND } from './peopleRig.ts'
import type { ClipOptions, Pose, V3 } from './peopleRig.ts'

/** Every movement in the crowd, written as poses and baked once into a texture the vertex shader reads. */
type P = Partial<Pose>
interface Clip extends ClipOptions { /** Seconds per loop, or metres walked per loop when `stride` is set. */ time: number; stride?: boolean; pose: (t: number) => P }

const TAU = Math.PI * 2, s = (t: number, k = 1, ph = 0): number => Math.sin((t * k + ph) * TAU), mix = (a: number, b: number, t: number): number => a + (b - a) * t
const ease = (t: number): number => t * t * (3 - 2 * t)
/** Smooth loop through poses at given times. Missing fields keep the base value. */
function keyed(base: P, keys: [t: number, pose: P][]): (t: number) => P {
  const full = keys.map(([t, p]) => [t, { ...STAND, ...base, ...p }] as [number, Pose])
  return (t) => {
    let i = full.length - 1
    while (i > 0 && full[i]![0] > t) i--
    const [t0, a] = full[i]!, last = i === full.length - 1, [t1, b] = last ? [1 + full[0]![0], full[0]![1]] : full[i + 1]!
    const k = ease(Math.max(0, Math.min(1, (t - t0) / (t1 - t0)))), out: Record<string, number | number[]> = {}
    for (const f of Object.keys(a) as (keyof Pose)[]) { const x = a[f], y = b[f]; out[f] = typeof x === 'number' ? mix(x, y as number, k) : x.map((e, j) => mix(e, (y as V3)[j]!, k)) }
    return out as unknown as P
  }
}
/** One foot through a gait cycle: `duty` is the share of time on the ground, `len` how far it travels there. */
function step(t: number, duty: number, len: number, lift: number, toe: number): { y: number; z: number; p: number } {
  t -= Math.floor(t)
  if (t < duty) { const u = t / duty; return { y: 0, z: len * (0.5 - u), p: u < 0.14 ? mix(-0.3, 0, u / 0.14) : u > 0.62 ? toe * ease((u - 0.62) / 0.38) : 0 } }
  const u = (t - duty) / (1 - duty)
  return { y: lift * Math.sin(Math.PI * Math.pow(u, 0.8)), z: len * (ease(u) - 0.5), p: u < 0.55 ? mix(toe, 0, ease(u / 0.55)) : mix(0, -0.3, ease((u - 0.55) / 0.45)) }
}
function walk(t: number, o: { len?: number; swing?: number; lean?: number; bob?: number; low?: number } = {}): P {
  const len = o.len ?? 0.7, l = step(t, 0.6, len, 0.05, 0.85), r = step(t + 0.5, 0.6, len, 0.05, 0.85), sw = o.swing ?? 1, c = Math.cos(t * TAU)
  return {
    at: [0.012 * s(t, 1, 0.02), -0.022 - (o.low ?? 0) - (o.bob ?? 0.016) * Math.cos(2 * t * TAU + 0.35), 0], yaw: -0.08 * c, roll: 0.035 * s(t), bend: 0.03 + (o.lean ?? 0), twist: 0.17 * c * sw, side: -0.03 * s(t), look: -0.06 * c * sw, nod: 0.02,
    fl: [0.088, l.y, l.z], fr: [-0.088, r.y, r.z], pl: l.p, pr: r.p, tl: 0.1, tr: 0.1, kl: 0.06, kr: 0.06,
    hl: [0.245, 0.93 + 0.03 * Math.max(0, -c) * sw, 0.04 - 0.2 * c * sw], hr: [-0.245, 0.93 + 0.03 * Math.max(0, c) * sw, 0.04 + 0.2 * c * sw],
  }
}
function run(t: number): P {
  const l = step(t, 0.36, 0.78, 0.2, 1.05), r = step(t + 0.5, 0.36, 0.78, 0.2, 1.05), c = Math.cos(t * TAU)
  return {
    at: [0, -0.06 + 0.035 * Math.cos(2 * t * TAU - 2.3), 0], pitch: 0.1, yaw: -0.13 * c, bend: 0.14, twist: 0.3 * c, nod: -0.14, look: -0.1 * c,
    fl: [0.075, l.y, l.z - 0.08], fr: [-0.075, r.y, r.z - 0.08], pl: l.p, pr: r.p, tl: 0.05, tr: 0.05, kl: 0.02, kr: 0.02,
    hl: [0.21, 1.13 - 0.07 * c, 0.13 - 0.21 * c], hr: [-0.21, 1.13 + 0.07 * c, 0.13 + 0.21 * c], gl: 0.7, gr: 0.7, wl: 0.1, wr: 0.1,
  }
}
const breathe = (t: number, k = 1): P => ({ at: [0.012 * s(t), -0.008, 0], roll: 0.012 * s(t), bend: 0.025 + 0.008 * s(t, 3 * k), look: 0.16 * s(t, 1, 0.3) * k, tilt: 0.03 * s(t, 1, 0.6) })
/** Feet and pelvis of the seated and kneeling poses. */
const CROSSED: P = { at: [0, -0.835, 0], pitch: -0.06, bend: 0.14, nod: 0.06, fl: [-0.1, 0.055, 0.24], fr: [0.12, 0.06, 0.17], pl: 1.4, pr: 1.4, tl: -0.9, tr: -0.9, kl: 1.15, kr: 1.15 }
const KNEEL: P = { at: [0, -0.63, -0.02], bend: 0.08, fl: [0.085, 0.045, -0.13], fr: [-0.085, 0.045, -0.13], pl: 2.75, pr: 2.75, tl: 0, tr: 0, kl: 0.22, kr: 0.22 }
const SQUAT: P = { at: [0, -0.56, -0.1], pitch: 0.22, bend: 0.3, nod: -0.1, fl: [0.16, 0, 0.02], fr: [-0.16, 0, -0.04], pl: 0.12, pr: 0.42, tl: 0.35, tr: 0.35, kl: 0.5, kr: 0.5 }
const WIDE: P = { fl: [0.14, 0, 0.2], fr: [-0.15, 0, -0.2], pl: 0, pr: 0.12, tl: 0.1, tr: 0.45, at: [0, -0.05, 0] }

const CLIPS = {
  idle: { time: 9, pose: (t) => ({ ...breathe(t) }) },
  idlePole: { time: 10, hands: 'root', pole: 'right', pose: (t) => ({ ...breathe(t, 0.8), hl: [0.236, 0.925, 0.02], gp: [-0.29, 0.965, 0.17], ga: [0, 1, 0.02] }) },
  idleClasp: { time: 9, pose: (t) => ({ ...breathe(t), hl: [0.075, 1.02, 0.165], hr: [-0.06, 1.035, 0.185], wl: 0.75, wr: 0.7, gl: 0.4, gr: 0.45, el: 0.5, er: 0.5 }) },
  huddle: { time: 5, pose: (t) => ({ ...breathe(t, 0.4), bend: 0.16 + 0.012 * s(t, 6), nod: 0.22, hl: [-0.075, 1.2, 0.165], hr: [0.07, 1.165, 0.195], wl: 0.9, wr: 0.9, el: 0.55, er: 0.55, gl: 0.5, gr: 0.5 }) },
  walk: { time: 1.17, stride: true, pose: (t) => walk(t) },
  walkPole: { time: 1.17, stride: true, pole: 'right', pose: (t) => ({ ...walk(t, { swing: 0.6 }), gp: [-0.255, 1.05, 0.14 + 0.05 * Math.cos(t * TAU)], ga: [0.05, 1, 0.24] }) },
  walkLoad: { time: 1.0, stride: true, left: 'pose', pose: (t) => ({ ...walk(t, { len: 0.6, swing: 0, lean: -0.05 }), hl: [0.165, 1.075, 0.255], hr: [-0.165, 1.075, 0.255], lo: [0, 1.06, 0.315], wl: 0.1, wr: 0.1, gl: 0.55, gr: 0.55, el: 0.1, er: 0.1 }) },
  walkHead: { time: 1.0, stride: true, left: 'head', pose: (t) => ({ ...walk(t, { len: 0.6, swing: 0.5, bob: 0.008 }), look: 0, nod: 0, hl: [0.165, 1.79, 0.0], wl: -0.2, bl: -0.2, gl: 0.35, el: 0.6 }) },
  walkOld: { time: 0.72, stride: true, hands: 'root', pole: 'right', pose: (t) => { const w = walk(t, { len: 0.43, swing: 0.4, low: 0.02, bob: 0.008 }), z = step(t, 0.6, 0.43, 0.04, 0); return { ...w, bend: 0.42, nod: -0.24, hl: [0.24, 0.87, 0.16], gp: [-0.27, 0.94 + z.y, 0.3 + z.z * 0.55], ga: [0, 1, z.z * 0.45] } } },
  idleOld: { time: 10, hands: 'root', pole: 'both', pose: (t) => ({ ...breathe(t, 0.7), bend: 0.44 + 0.01 * s(t, 3), nod: -0.22, at: [0.008 * s(t), -0.03, -0.03], gp: [-0.02, 0.93, 0.3], ga: [0, 1, 0], gd: 0.07 }) },
  run: { time: 2.17, stride: true, pose: run },
  flee: { time: 2.17, stride: true, pose: (t) => ({ ...run(t), look: 0.75 * Math.max(0, s(t, 1, 0.1)), bend: 0.2, hl: [0.24, 1.3 + 0.05 * s(t), 0.22], hr: [-0.24, 1.32 - 0.05 * s(t), 0.2], gl: 0.15, gr: 0.15 }) },
  forage: { time: 5, hands: 'root', left: 'pose', pose: keyed({ ...SQUAT, lo: [0.36, 0.06, 0.2], hl: [0.3, 0.36, 0.3], gl: 0.4 }, [
    [0, { hr: [-0.12, 0.2, 0.48], gr: 0.2, bend: 0.42, look: -0.1 }], [0.22, { hr: [-0.06, 0.13, 0.52], gr: 0.75, bend: 0.46, look: -0.05 }], [0.45, { hr: [0.17, 0.4, 0.34], gr: 0.8, bend: 0.3, look: 0.35, twist: 0.2 }], [0.58, { hr: [0.27, 0.27, 0.27], gr: 0.15, bend: 0.36, look: 0.45, twist: 0.25 }], [0.8, { hr: [-0.05, 0.34, 0.46], gr: 0.2, bend: 0.36 }],
  ]) },
  pickBush: { time: 4.4, left: 'up', pose: keyed({ bend: 0.2, nod: 0.1, hl: [0.19, 1.05, 0.2], gl: 0.7, wl: 0, el: 0.1 }, [
    [0, { hr: [-0.1, 1.24, 0.42], gr: 0.2 }], [0.25, { hr: [-0.03, 1.2, 0.46], gr: 0.8, bend: 0.25 }], [0.5, { hr: [0.12, 1.02, 0.24], gr: 0.7, look: 0.25, nod: 0.3 }], [0.62, { hr: [0.14, 0.96, 0.22], gr: 0.1, look: 0.25, nod: 0.3 }], [0.82, { hr: [-0.14, 1.32, 0.4], gr: 0.15 }],
  ]) },
  aimBow: { time: 7, hands: 'root', left: 'hand', pose: (t) => { const hold = 0.008 * s(t, 2); return { ...WIDE, at: [0, -0.03, 0], yaw: -1.15, twist: -0.05, look: 1.2, tilt: -0.05, nod: 0.02, fl: [0.02, 0, 0.23], fr: [-0.03, 0, -0.21], tl: 0.9, tr: 0, kl: 0, kr: 0.05, pr: 0, hl: [-0.0, 1.43 + hold, 0.56], hr: [-0.06, 1.475 + hold, -0.09], wl: 0, bl: 0, gl: 1, gr: 0.85, er: 0.9, wr: 0.2, gp: [-0.06, 1.47 + hold, 0.0], ga: [0, 0, 1] } }, pole: 'right' },
  aimSpear: { time: 6, hands: 'root', pole: 'right', pose: (t) => ({ ...WIDE, at: [0, -0.07, -0.04], yaw: -0.55, twist: -0.25, look: 0.75, bend: 0.02 + 0.01 * s(t, 2), hl: [0.12, 1.42, 0.5], gl: 0.1, wl: 0.8, gp: [-0.3, 1.62 + 0.01 * s(t, 2), -0.14 + 0.02 * s(t)], ga: [0.06, -0.06, 1], er: 0.9 }) },
  hoe: { time: 2.3, hands: 'root', pole: 'both', pose: keyed({ ...WIDE, gd: 0.42, bend: 0.4, nod: 0.12 }, [
    [0, { gp: [-0.13, 1.02, 0.16], ga: [0.12, 0.42, 1], bend: 0.22, nod: 0.1 }], [0.3, { gp: [-0.13, 1.2, 0.12], ga: [0.12, 0.75, 0.9], bend: 0.12, at: [0, -0.04, -0.02], nod: 0.18 }], [0.5, { gp: [-0.12, 0.83, 0.24], ga: [0.12, -0.86, 0.72], bend: 0.52, at: [0, -0.1, 0.02], nod: 0.05 }], [0.74, { gp: [-0.12, 0.88, 0.12], ga: [0.12, -0.92, 0.55], bend: 0.46, at: [0, -0.09, -0.05], nod: 0.05 }],
  ]) },
  craftSit: { time: 1.9, hands: 'root', pole: 'right', pose: keyed({ ...CROSSED, bend: 0.3, nod: 0.32, hl: [0.07, 0.29, 0.4], gl: 0.7, wl: 0.9, el: 0.35, er: 0.25 }, [[0, { gp: [-0.13, 0.42, 0.41], ga: [0.2, 0.8, 0.7] }], [0.4, { gp: [-0.14, 0.49, 0.38], ga: [0.2, 1, 0.25] }], [0.58, { gp: [-0.1, 0.35, 0.42], ga: [0.35, 0.06, 1], bend: 0.33 }], [0.7, { gp: [-0.1, 0.365, 0.42], ga: [0.32, 0.2, 1], bend: 0.33 }]]) },
  carveSit: { time: 3.2, hands: 'root', left: 'hand', pose: (t) => ({ ...CROSSED, bend: 0.36, nod: 0.36, hl: [0.1, 0.36 + 0.015 * s(t), 0.29], gl: 0.75, wl: 0.3, hr: [-0.09 + 0.05 * s(t, 2), 0.4 + 0.02 * s(t, 2, 0.25), 0.31], gr: 0.85, wr: 0.7, el: 0.3, er: 0.3, look: 0.08 }) },
  craftStand: { time: 1.6, pole: 'right', pose: keyed({ bend: 0.2, nod: 0.24, hl: [0.1, 1.0, 0.33], gl: 0.6, wl: 1.0, el: 0.4, er: 0.3 }, [[0, { gp: [-0.14, 1.17, 0.36], ga: [0.15, 0.8, 0.7] }], [0.42, { gp: [-0.15, 1.24, 0.33], ga: [0.15, 1, 0.15] }], [0.6, { gp: [-0.11, 1.06, 0.38], ga: [0.3, 0.05, 1], bend: 0.24 }], [0.72, { gp: [-0.11, 1.08, 0.38], ga: [0.3, 0.2, 1], bend: 0.23 }]]) },
  hammer: { time: 1.35, pole: 'right', pose: keyed({ ...WIDE, at: [0, -0.03, 0], hl: [0.13, 1.33, 0.43], gl: 0.25, wl: 1.0, bl: -0.5, nod: 0.02, er: 0.4 }, [[0, { gp: [-0.27, 1.55, 0.13], ga: [0.1, 0.85, -0.3], twist: -0.22 }], [0.34, { gp: [-0.29, 1.6, 0.06], ga: [0.1, 0.75, -0.65], twist: -0.3 }], [0.55, { gp: [-0.07, 1.36, 0.46], ga: [0.1, 1, 0.12], twist: 0.08 }], [0.68, { gp: [-0.1, 1.38, 0.43], ga: [0.1, 1, 0], twist: 0.03 }]]) },
  swing: { time: 2.5, hands: 'root', pole: 'both', pose: keyed({ ...WIDE, gd: 0.28 }, [
    [0, { gp: [-0.12, 1.2, 0.26], ga: [0.1, 0.6, 0.75], bend: 0.08 }], [0.3, { gp: [-0.1, 1.68, 0.1], ga: [0.06, 0.55, -0.85], bend: -0.08, at: [0, -0.02, -0.04], nod: 0.05, gd: 0.16 }], [0.42, { gp: [-0.1, 1.7, 0.08], ga: [0.06, 0.45, -0.9], bend: -0.1, at: [0, -0.02, -0.04], nod: 0.05, gd: 0.16 }], [0.58, { gp: [-0.09, 0.98, 0.42], ga: [0.06, -0.42, 0.9], bend: 0.52, at: [0, -0.11, 0.02], nod: 0, gd: 0.2 }], [0.72, { gp: [-0.09, 0.95, 0.38], ga: [0.06, -0.38, 0.9], bend: 0.5, at: [0, -0.11, 0], nod: 0, gd: 0.24 }],
  ]) },
  talk: { time: 6.5, pose: keyed({ hl: [0.21, 0.96, 0.08], gl: 0.35 }, [
    [0, { hr: [-0.17, 1.1, 0.27], gr: 0.2, wr: 0.1, look: 0.05 }], [0.14, { hr: [-0.24, 1.2, 0.33], gr: 0.05, wr: -0.6, look: 0.1, nod: -0.02 }], [0.28, { hr: [-0.16, 1.14, 0.3], gr: 0.2, wr: 0.1, nod: 0.1 }], [0.42, { hr: [-0.28, 1.17, 0.3], gr: 0.05, wr: -0.7, look: -0.12, tilt: 0.06 }], [0.6, { hr: [-0.13, 1.08, 0.24], gr: 0.4, wr: 0.3, look: 0, nod: 0.12 }], [0.8, { hr: [-0.2, 1.02, 0.16], gr: 0.3, wr: 0.3, look: 0.1 }],
  ]) },
  talkBoth: { time: 7.5, pose: keyed({}, [
    [0, { hl: [0.14, 1.08, 0.24], hr: [-0.14, 1.08, 0.24], gl: 0.25, gr: 0.25, wl: 0.1, wr: 0.1, el: 0.2, er: 0.2 }], [0.16, { hl: [0.29, 1.2, 0.27], hr: [-0.29, 1.2, 0.27], gl: 0, gr: 0, wl: -0.8, wr: -0.8, nod: -0.05, look: 0.12 }], [0.34, { hl: [0.12, 1.12, 0.29], hr: [-0.12, 1.12, 0.29], gl: 0.15, gr: 0.15, nod: 0.12 }], [0.52, { hl: [0.13, 1.09, 0.22], hr: [-0.27, 1.27, 0.32], gl: 0.3, gr: 0, wr: -0.6, look: -0.14 }], [0.72, { hl: [0.22, 1.0, 0.14], hr: [-0.2, 1.0, 0.15], nod: 0.06 }],
  ]) },
  listen: { time: 8, pose: (t) => ({ ...breathe(t, 0.5), nod: 0.05 + 0.06 * Math.max(0, s(t, 3)) * (t < 0.5 ? 1 : 0), tilt: 0.07 * s(t, 1, 0.2), hl: [0.07, 1.05, 0.165], hr: [-0.09, 1.03, 0.19], wl: 0.75, wr: 0.7, el: 0.5, er: 0.5, gl: 0.4, gr: 0.4 }) },
  teach: { time: 8, left: 'up', pose: keyed({ hl: [0.15, 1.1, 0.24], gl: 0.35, wl: -1.1, lu: [0, 0.8, -0.6] }, [
    [0, { hr: [-0.25, 1.22, 0.36], gr: 0.1, wr: -0.5, look: 0.2 }], [0.2, { hr: [-0.34, 1.5, 0.36], gr: 0.2, wr: 0, look: -0.25, nod: -0.08 }], [0.42, { hr: [-0.3, 1.42, 0.42], gr: 0.1, wr: 0.2, look: 0.25 }], [0.62, { hr: [-0.12, 1.12, 0.28], gr: 0.25, wr: 0.2, look: 0.1, nod: 0.25 }], [0.8, { hr: [-0.2, 1.1, 0.26], gr: 0.3, wr: -0.2, look: -0.1 }],
  ]) },
  pray: { time: 9, hands: 'root', pose: keyed({ ...KNEEL }, [
    [0, { hl: [0.04, 0.655, 0.235], hr: [-0.04, 0.655, 0.235], wl: 0, wr: 0, gl: 0, gr: 0, el: 0.45, er: 0.45, nod: 0.3 }], [0.35, { hl: [0.04, 0.67, 0.235], hr: [-0.04, 0.67, 0.235], wl: 0, wr: 0, gl: 0, gr: 0, el: 0.45, er: 0.45, nod: 0.22 }], [0.55, { hl: [0.13, 0.07, 0.62], hr: [-0.13, 0.07, 0.62], wl: 1.5, wr: 1.5, gl: 0, gr: 0, pitch: 0.55, bend: 0.8, nod: 0.25, at: [0, -0.66, -0.06], el: 0.4, er: 0.4 }], [0.75, { hl: [0.13, 0.07, 0.62], hr: [-0.13, 0.07, 0.62], wl: 1.5, wr: 1.5, gl: 0, gr: 0, pitch: 0.55, bend: 0.82, nod: 0.25, at: [0, -0.66, -0.06], el: 0.4, er: 0.4 }],
  ]) },
  invoke: { time: 10, pose: (t) => { const k = 0.5 - 0.5 * Math.cos(t * TAU); return { bend: -0.02 - 0.05 * k, nod: -0.05 - 0.3 * k, hl: [0.2 + 0.22 * k, 1.12 + 0.66 * k, 0.28 - 0.1 * k], hr: [-0.2 - 0.22 * k, 1.12 + 0.66 * k, 0.28 - 0.1 * k], wl: -0.7, wr: -0.7, gl: 0.05, gr: 0.05, el: 0.4, er: 0.4 } } },
  dance: { time: 2.2, pose: (t) => { const c = s(t), b = Math.abs(s(t, 1, 0.25)), l = Math.max(0, c), r = Math.max(0, -c); return { at: [0.07 * c, -0.05 - 0.03 * b, 0], roll: -0.07 * c, yaw: 0.14 * c, twist: -0.22 * c, side: 0.1 * c, look: 0.1 * c, nod: 0.04, fl: [0.13, 0.11 * r, 0.03 + 0.06 * r], fr: [-0.13, 0.11 * l, 0.03 + 0.06 * l], pl: 0.45 * r, pr: 0.45 * l, kl: 0.25, kr: 0.25, hl: [0.4, 1.52 + 0.1 * c, 0.2], hr: [-0.4, 1.52 - 0.1 * c, 0.2], el: 0.5, er: 0.5, wl: 0.6, wr: 0.6, bl: -0.2, br: -0.2, gl: 0.1, gr: 0.1 } } },
  clap: { time: 1.1, pose: (t) => { const o = 0.045 + 0.13 * (0.5 + 0.5 * Math.cos(t * TAU)), w = s(t, 1); return { at: [0.02 * w, -0.02 - 0.012 * Math.abs(w), 0], roll: 0.02 * w, nod: 0.03, hl: [o, 1.24, 0.3], hr: [-o, 1.24, 0.3], wl: 0.1, wr: 0.1, gl: 0, gr: 0, el: 0.5, er: 0.5 } } },
  jump: { time: 1.0, pose: (t) => { const air = Math.max(0, Math.sin((t - 0.25) * TAU * 0.8)) * (t > 0.25 && t < 0.875 ? 1 : 0), low = t < 0.25 ? s(t, 2) : t > 0.875 ? s(t - 0.875, 4) * 0.5 : 0; return { at: [0, 0.22 * air - 0.16 * low, 0], bend: 0.05 + 0.25 * low, nod: -0.1, fl: [0.11, 0.2 * air, 0.02 - 0.05 * air], fr: [-0.11, 0.2 * air, -0.02 + 0.05 * air], pl: 0.7 * air, pr: 0.7 * air, kl: 0.3, kr: 0.3, hl: [0.3 + 0.08 * air, 1.0 + 0.55 * air, 0.12], hr: [-0.3 - 0.08 * air, 1.0 + 0.55 * air, 0.12], gl: 0.1, gr: 0.1, el: 0.4, er: 0.4 } } },
  groundPlay: { time: 5.5, hands: 'root', pose: keyed({ ...SQUAT, bend: 0.45, nod: 0.2 }, [[0, { hl: [0.14, 0.18, 0.42], hr: [-0.1, 0.16, 0.44], gl: 0.4, gr: 0.6 }], [0.3, { hl: [0.1, 0.2, 0.4], hr: [0.05, 0.14, 0.5], gl: 0.4, gr: 0.3, look: 0.1 }], [0.55, { hl: [0.2, 0.32, 0.38], hr: [-0.2, 0.36, 0.38], gl: 0.1, gr: 0.1, nod: -0.05, bend: 0.3 }], [0.78, { hl: [0.16, 0.16, 0.45], hr: [-0.14, 0.18, 0.4], look: -0.15 }]]) },
  sit: { time: 9, hands: 'root', pose: (t) => ({ ...CROSSED, bend: 0.2 + 0.01 * s(t, 3), look: 0.2 * s(t, 1, 0.1), tilt: 0.04 * s(t), hl: [0.24, 0.33, 0.24], hr: [-0.24, 0.33, 0.24], wl: 1.2, wr: 1.2, gl: 0.3, gr: 0.3, el: 0.3, er: 0.3 }) },
  sitTalk: { time: 7, hands: 'root', pose: keyed({ ...CROSSED, bend: 0.16, hl: [0.24, 0.33, 0.24], wl: 1.2, gl: 0.3, el: 0.3 }, [[0, { hr: [-0.17, 0.44, 0.3], gr: 0.2, wr: 0.2 }], [0.2, { hr: [-0.26, 0.62, 0.36], gr: 0, wr: -0.6, look: 0.15, nod: 0 }], [0.45, { hr: [-0.12, 0.55, 0.34], gr: 0.2, wr: 0, look: -0.15 }], [0.7, { hr: [-0.24, 0.36, 0.26], gr: 0.3, wr: 1, nod: 0.12 }]]) },
  sitEat: { time: 6, hands: 'root', left: 'up', pose: keyed({ ...CROSSED, bend: 0.24, hl: [0.09, 0.42, 0.25], wl: -1.1, gl: 0.45, el: 0.35 }, [[0, { hr: [-0.03, 0.46, 0.3], gr: 0.5, wr: 0.4, nod: 0.25 }], [0.3, { hr: [-0.09, 0.59, 0.3], gr: 0.55, wr: -0.9, nod: 0.12, br: 0.95 }], [0.44, { hr: [-0.088, 0.6, 0.29], gr: 0.55, wr: -0.9, nod: 0.1, br: 1.0 }], [0.7, { hr: [-0.05, 0.47, 0.29], gr: 0.5, wr: 0.4, nod: 0.2 }]]) },
  drum: { time: 0.9, hands: 'root', left: 'pose', pose: (t) => ({ ...CROSSED, bend: 0.2, nod: 0.12 + 0.05 * s(t, 2), lo: [0, 0.1, 0.33], hl: [0.13, 0.46 + 0.08 * Math.max(0, s(t)), 0.33], hr: [-0.13, 0.46 + 0.08 * Math.max(0, -s(t)), 0.33], wl: 1.4, wr: 1.4, gl: 0.1, gr: 0.1, el: 0.4, er: 0.4 }) },
  sleepSide: { time: 6, pose: (t) => ({ at: [0, -0.8 + 0.004 * s(t), 0], roll: Math.PI / 2, bend: 0.3, nod: 0.25, tilt: -0.28, fl: [0.62, 0.2, 0.2], fr: [0.66, 0.05, 0.05], pl: 1.45, pr: 1.45, tl: 1.3, tr: -1.3, kl: 0, kr: 0, hl: [0.13, 1.12, 0.26], hr: [-0.05, 1.58, 0.24], wl: 1.2, wr: 0, gl: 0.4, gr: 0.2, el: 0.3 }) },
  sleepBack: { time: 6, pose: (t) => ({ at: [0, -0.852 + 0.004 * s(t), 0], pitch: -Math.PI / 2, bend: 0.04, nod: 0.12, look: 0.35, fl: [0.12, 0.085, 0.83], fr: [-0.14, 0.085, 0.82], pl: -1.25, pr: -1.25, tl: 0.5, tr: 0.5, kl: 0.4, kr: 0.4, hl: [0.07, 1.08, 0.135], hr: [-0.3, 0.96, -0.05], wl: 1.1, wr: -0.6, gl: 0.3, gr: 0.3, el: 0.6 }) },
  thrust: { time: 1.8, hands: 'root', pole: 'both', pose: keyed({ ...WIDE, at: [0, -0.1, 0], yaw: -0.5, look: 0.5, gd: 0.5 }, [[0, { gp: [-0.24, 1.1, -0.06], ga: [0.12, 0.1, 1] }], [0.35, { gp: [-0.26, 1.13, -0.16], ga: [0.12, 0.08, 1], at: [0, -0.1, -0.07], twist: -0.15 }], [0.52, { gp: [-0.12, 1.2, 0.26], ga: [0.06, 0.03, 1], at: [0, -0.15, 0.12], twist: 0.25, bend: 0.2, gd: 0.3 }], [0.68, { gp: [-0.16, 1.17, 0.14], ga: [0.08, 0.05, 1], at: [0, -0.13, 0.06], gd: 0.38 }]]) },
  slash: { time: 1.7, left: 'hand', pose: keyed({ ...WIDE, at: [0, -0.1, 0], hl: [0.12, 1.24, 0.34], gl: 1, wl: 0.4, gr: 1, look: 0.1, el: 0.3 }, [[0, { hr: [-0.28, 1.4, 0.18], wr: 0.1, twist: -0.15 }], [0.32, { hr: [-0.24, 1.72, -0.02], wr: 0.1, twist: -0.35, er: 0.6 }], [0.5, { hr: [-0.02, 1.24, 0.5], wr: 1.2, twist: 0.3, bend: 0.2, at: [0, -0.14, 0.08] }], [0.66, { hr: [0.1, 1.08, 0.4], wr: 1.45, twist: 0.35, bend: 0.2, at: [0, -0.13, 0.06] }]]) },
  aimRifle: { time: 6, hands: 'root', pole: 'both', pose: (t) => ({ ...WIDE, at: [0, -0.05, 0], yaw: -0.6, look: 0.6, tilt: -0.14, nod: 0.1, bend: 0.08, gp: [-0.1, 1.43 + 0.004 * s(t, 2), 0.2], ga: [0.06, 0, 1], gd: 0.38, er: 0.7 }) },
  guard: { time: 12, hands: 'root', pole: 'right', pose: (t) => ({ at: [0, 0, 0], bend: -0.02 + 0.006 * s(t, 4), look: 0.3 * s(t) * Math.abs(s(t)), fl: [0.13, 0, 0], fr: [-0.13, 0, 0], tl: 0.25, tr: 0.25, hl: [0.24, 0.92, 0], gp: [-0.31, 0.965, 0.14], ga: [0, 1, 0] }) },
  mourn: { time: 7, hands: 'root', pose: (t) => ({ ...KNEEL, bend: 0.42 + 0.04 * s(t, 3), nod: 0.5, hl: [0.075, 0.735 + 0.01 * s(t, 3), 0.37], hr: [-0.07, 0.73 + 0.01 * s(t, 3), 0.375], wl: -1.3, wr: -1.3, bl: 0.7, br: 0.7, gl: 0.15, gr: 0.15, el: 0.15, er: 0.15, look: 0.06 * s(t) }) },
  fish: { time: 7, hands: 'root', pole: 'both', pose: (t) => ({ ...WIDE, at: [0, -0.03, 0], bend: 0.06, gp: [-0.1, 0.99, 0.2], ga: [0.06, 0.52 + 0.04 * s(t) + 0.03 * Math.max(0, s(t, 2) - 0.8) * 5, 0.86], gd: 0.3, look: 0.08 * s(t), nod: 0.06 }) },
  tend: { time: 5, hands: 'root', pose: keyed({ ...KNEEL, bend: 0.5, nod: 0.28, el: 0.3, er: 0.3 }, [[0, { hl: [0.12, 0.32, 0.5], hr: [-0.12, 0.34, 0.5], wl: 1.2, wr: 1.2, gl: 0.2, gr: 0.3 }], [0.3, { hl: [0.14, 0.3, 0.5], hr: [0.02, 0.36, 0.52], wl: 1.2, wr: 0.8, gl: 0.2, gr: 0.4 }], [0.6, { hl: [0.1, 0.34, 0.48], hr: [-0.18, 0.42, 0.42], wl: 1.1, wr: 0.4, gl: 0.3, gr: 0.5, look: -0.1 }]]) },
  read: { time: 10, left: 'pose', pose: (t) => ({ ...breathe(t, 0.2), nod: 0.36, look: 0.05 * s(t, 3), hl: [0.085, 1.14, 0.265], hr: [-0.085, 1.14, 0.265], lo: [0, 1.18, 0.33], lu: [0, 0.72, -0.7], wl: -0.9, wr: -0.9, gl: 0.5, gr: 0.5, el: 0.15, er: 0.15 }) },
  paint: { time: 4, pose: (t) => ({ ...breathe(t, 0.3), nod: 0.02, hl: [0.17, 1.03, 0.2], wl: -0.8, gl: 0.4, hr: [-0.08 + 0.09 * s(t), 1.42 + 0.07 * s(t, 2), 0.42], gr: 0.6, wr: 0.7, er: 0.5, look: -0.08 + 0.05 * s(t) }), left: 'up' },
  sway: { time: 4.5, pose: (t) => ({ at: [0.05 * s(t), -0.02, 0], roll: -0.05 * s(t), side: 0.06 * s(t), twist: 0.1 * s(t), tilt: 0.07 * s(t), fl: [0.12, 0, 0.02], fr: [-0.12, 0, -0.02], hl: [0.26, 1.0, 0.12 + 0.03 * s(t)], hr: [-0.26, 1.0, 0.12 - 0.03 * s(t)] }) },
} satisfies Record<string, Clip>
export type ClipName = keyof typeof CLIPS
export const CLIP_NAMES = Object.keys(CLIPS) as ClipName[]
export const CLIP = Object.fromEntries(CLIP_NAMES.map((n, i) => [n, i])) as Record<ClipName, number>
const list: Clip[] = Object.values(CLIPS)
/** Loops per second, or per metre walked for gaits. */
export const CLIP_RATE = Float32Array.from(list, (c) => 1 / c.time)
export const CLIP_IS_GAIT = list.map((c) => c.stride === true)

export const FRAMES = 40
export const CLIP_ROWS = BONES.length * 3
/** Bone matrices of all clips: one column per frame (the first repeated at the end so filtering wraps), three rows per bone. */
export function bakeClips(): THREE.DataTexture {
  const w = FRAMES + 1, h = CLIP_ROWS * list.length, data = new Float32Array(w * h * 4), rig = new Rig()
  list.forEach((c, k) => {
    for (let f = 0; f < w; f++) {
      rig.solve({ ...STAND, ...c.pose((f % FRAMES) / FRAMES) }, c)
      rig.write(data, (k * CLIP_ROWS * w + f) * 4, w * 4)
    }
  })
  const half = new Uint16Array(data.length)
  for (let i = 0; i < data.length; i++) half[i] = THREE.DataUtils.toHalfFloat(data[i]!)
  const t = new THREE.DataTexture(half, w, h, THREE.RGBAFormat, THREE.HalfFloatType)
  t.minFilter = t.magFilter = THREE.LinearFilter
  t.generateMipmaps = false
  t.needsUpdate = true
  return t
}
