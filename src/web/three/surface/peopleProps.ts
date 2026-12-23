import * as THREE from 'three'
import { BONE, MAT, PART, cloakWeights, sm } from './peopleBody.ts'
import type { FigureBuilder } from './peopleBody.ts'
import { blob, carve, compose, cone, emptyShell, lines, surfaceNets } from './peopleSdf.ts'
import type { Prim, Shell, Steps } from './peopleSdf.ts'

/**
 * Things people wear on top of their clothes and things they hold. Held pieces are modelled around the grip:
 * +Y runs along the shaft toward the working end, +Z is the striking side.
 */
type V3 = [number, number, number]
const mat = (p: V3 = [0, 0, 0], r: V3 = [0, 0, 0], s: V3 | number = 1): THREE.Matrix4 =>
  new THREE.Matrix4().compose(new THREE.Vector3(...p), new THREE.Quaternion().setFromEuler(new THREE.Euler(...r)), typeof s === 'number' ? new THREE.Vector3(s, s, s) : new THREE.Vector3(...s))

export function* addProps(b: FigureBuilder, d: 0 | 1 | 2): Steps<void> {
  const seg = [12, 7, 4][d]!, round = [22, 12, 7][d]!
  const rod = (part: number, m: number, bone: number, y0: number, y1: number, r0: number, r1 = r0, at: V3 = [0, 0, 0], rot: V3 = [0, 0, 0]): void =>
    b.solid(new THREE.CylinderGeometry(r1, r0, y1 - y0, Math.max(4, seg >> 1), 1).translate(0, (y0 + y1) / 2, 0), mat(at, rot), part, m, bone)
  const lathe = (part: number, m: number, bone: number, profile: [r: number, y: number][], at: V3 = [0, 0, 0], rot: V3 = [0, 0, 0], s: V3 | number = 1): void =>
    b.solid(new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), round), mat(at, rot, s), part, m, bone)
  const box = (part: number, m: number, bone: number, w: number, h: number, dp: number, at: V3, rot: V3 = [0, 0, 0]): void => b.solid(new THREE.BoxGeometry(w, h, dp), mat(at, rot), part, m, bone)
  const spike = (part: number, m: number, bone: number, r: number, h: number, at: V3, rot: V3, s: V3 = [1, 1, 1]): void => b.solid(new THREE.ConeGeometry(r, h, Math.max(4, seg >> 1), 1), mat(at, rot, s), part, m, bone)
  const ring = (part: number, m: number, bone: number, r: number, tube: number, at: V3, rot: V3, s: V3 = [1, 1, 1]): void => b.solid(new THREE.TorusGeometry(r, tube, d === 0 ? 7 : 4, round), mat(at, rot, s), part, m, bone)
  const R = BONE.propR, L = BONE.propL, H = BONE.head, C = BONE.chest

  // Headwear
  lathe(PART.strawHat, MAT.straw, H, [[0.235, -0.028], [0.17, 0.012], [0.1, 0.046], [0.082, 0.085], [0.045, 0.108], [0, 0.114]], [0, 1.712, -0.014], [-0.06, 0, 0])
  const dome = (part: number, m: number, r: V3, at: V3, rot = 0): void => b.solid(new THREE.SphereGeometry(1, round, d === 0 ? 9 : 5, 0, Math.PI * 2, 0, Math.PI * 0.54), mat(at, [rot, 0, 0], r), part, m, H)
  dome(PART.cap, MAT.accent, [0.091, 0.085, 0.112], [0, 1.695, -0.018], -0.14)
  dome(PART.helmet, MAT.metal, [0.099, 0.108, 0.12], [0, 1.69, -0.016], -0.1)
  if (d < 2) {
    ring(PART.helmet, MAT.metal, H, 0.1, 0.0075, [0, 1.686, -0.016], [Math.PI / 2 - 0.1, 0, 0], [1, 1.2, 1])
    ring(PART.crown, MAT.gold, H, 0.0815, 0.0062, [0, 1.722, -0.013], [Math.PI / 2 - 0.2, 0, 0], [1, 1.22, 1.9])
    ring(PART.headband, MAT.accent, H, 0.0795, 0.0052, [0, 1.717, -0.013], [Math.PI / 2 - 0.2, 0, 0], [1, 1.22, 2.6])
    ring(PART.necklace, MAT.gold, C, 0.078, 0.0038, [0, 1.472, 0.014], [Math.PI / 2 + 0.62, 0, 0], [1, 1.16, 1])
    if (d === 0) for (const x of [-0.034, 0, 0.034]) b.solid(new THREE.SphereGeometry(x === 0 ? 0.0095 : 0.0065, 8, 6), mat([x, 1.421 + Math.abs(x) * 0.3, 0.09 - Math.abs(x) * 0.2]), PART.necklace, MAT.gold, C)
  }
  const cover = function* (part: number, m: number, prims: Prim[]): Steps<void> {
    if (d === 2) return
    const step = d === 0 ? 0.018 : 0.034, box = { lo: [-0.15, 1.44, -0.17] as V3, hi: [0.15, 1.82, 0.13] as V3 }, f = compose(prims, true), g = (i: number): number[] => lines(box.lo[i]!, box.hi[i]!, () => step)
    yield* b.add(yield* surfaceNets(f, g(0), g(1), g(2)), part, m, (_x, y) => { const t = sm(1.49, 1.6, y); return [[BONE.head, t], [BONE.chest, 1 - t]] }, { field: f, aoReach: 0.02 })
  }
  const face = (r: V3): Prim => carve(blob([0, 1.626, 0.115], r, 0.012))
  yield* cover(PART.hood, MAT.fur, [blob([0, 1.68, -0.024], [0.101, 0.112, 0.12], 0), cone([0, 1.6, -0.035], [0, 1.49, -0.035], 0.093, 0.118, 0.03, { axis: 2, by: 0.92 }), face([0.066, 0.092, 0.095])])
  yield* cover(PART.scarf, MAT.accent, [blob([0, 1.68, -0.022], [0.09, 0.1, 0.112], 0), cone([0, 1.6, -0.03], [0, 1.488, -0.03], 0.079, 0.108, 0.03, { axis: 2, by: 0.9 }), face([0.0585, 0.09, 0.095])])

  // Carried on the body
  lathe(PART.packBasket, MAT.straw, C, [[0, -0.19], [0.1, -0.19], [0.125, -0.05], [0.14, 0.17], [0.132, 0.175], [0.11, -0.02]], [0, 1.27, -0.265], [0.06, 0, 0])
  if (d < 2) for (const s of [-1, 1]) ring(PART.packBasket, MAT.leather, C, 0.13, 0.009, [s * 0.105, 1.335, -0.045], [0, Math.PI / 2, 0], [0.85, 1, 1])
  rod(PART.quiver, MAT.leather, C, -0.25, 0.22, 0.036, 0.046, [0.03, 1.31, -0.165], [0.08, 0, -0.42])
  if (d === 0) for (const [x, z] of [[-0.014, 0.01], [0.014, 0.008], [0, -0.014]] as const) rod(PART.quiver, MAT.paper, C, 0.2, 0.34, 0.004, 0.009, [0.03 + x, 1.31, -0.165 + z], [0.08, 0, -0.42])
  b.solid(new THREE.SphereGeometry(1, round, d === 0 ? 10 : 6), mat([0, 1.265, -0.2], [0.12, 0, 0], [0.105, 0.165, 0.088]), PART.baby, MAT.swaddle, C)
  b.solid(new THREE.SphereGeometry(1, round, d === 0 ? 11 : 6), mat([0.012, 1.452, -0.198], [0.1, 0, 0.1], [0.055, 0.062, 0.062]), PART.baby, MAT.babySkin, C)
  if (d < 2) ring(PART.baby, MAT.swaddle, C, 0.205, 0.02, [0, 1.29, -0.045], [Math.PI / 2 + 0.05, 0.28, 0], [0.92, 0.94, 2])
  box(PART.belt, MAT.leather, BONE.pelvis, 0.045, 0.085, 0.09, [-0.175, 0.975, 0.02], [0, 0, -0.12])
  yield* b.add(sheet(d, 0.93, [[1.075, 0.165, 0.128], [0.92, 0.212, 0.172], [0.5, 0.25, 0.225]], 1), PART.apron, MAT.leather, (_x, y, z) => { const t = sm(0.03, 0.16, 1 + 0.25 * z - y), l = sm(-0.13, 0.13, _x); return [[BONE.pelvis, 1 - t], [BONE.thighL, t * l], [BONE.thighR, t * (1 - l)]] })
  yield* b.add(sheet(d, 1.72, [[1.5, 0.13, 0.085], [1.455, 0.205, 0.135], [1.3, 0.27, 0.185], [0.95, 0.29, 0.225], [0.36, 0.34, 0.31]], -1), PART.cloak, MAT.accent, cloakWeights)

  yield
  // Long tools
  rod(PART.spear, MAT.wood, R, -0.95, 0.98, 0.0135, 0.0115)
  spike(PART.spear, MAT.metal, R, 0.033, 0.2, [0, 1.07, 0], [0, 0, 0], [1, 1, 0.38])
  if (d === 0) rod(PART.spear, MAT.leather, R, 0.9, 0.985, 0.0155)
  rod(PART.staff, MAT.wood, R, -1.0, 0.52, 0.015, 0.018)
  if (d === 0) b.solid(new THREE.SphereGeometry(0.027, 9, 7), mat([0, 0.53, 0]), PART.staff, MAT.wood, R)
  rod(PART.hoe, MAT.wood, R, -0.12, 1.06, 0.0145, 0.0135)
  box(PART.hoe, MAT.metal, R, 0.12, 0.014, 0.17, [0, 1.03, 0.085], [0.32, 0, 0])
  rod(PART.shovel, MAT.wood, R, -0.12, 0.88, 0.0145)
  box(PART.shovel, MAT.metal, R, 0.17, 0.26, 0.012, [0, 1.0, 0.012], [0.12, 0, 0])
  rod(PART.pick, MAT.wood, R, -0.1, 0.72, 0.0155, 0.0175)
  for (const s of [-1, 1]) spike(PART.pick, MAT.metal, R, 0.024, 0.27, [0, 0.685, s * 0.13], [s * (Math.PI / 2 + 0.22), 0, 0])
  rod(PART.rod, MAT.wood, R, -0.22, 2.05, 0.011, 0.003)
  if (d === 0) rod(PART.rod, MAT.paper, R, 0, 2.1, 0.0014, 0.0014, [0, 2.05, 0], [2.1, 0, 0])
  if (d === 2) return

  yield
  // Hand tools
  rod(PART.hammer, MAT.wood, R, -0.07, 0.27, 0.0125, 0.0135)
  box(PART.hammer, MAT.metal, R, 0.044, 0.048, 0.12, [0, 0.255, 0.008])
  rod(PART.axe, MAT.wood, R, -0.08, 0.56, 0.014, 0.0135)
  b.solid(new THREE.CylinderGeometry(0.085, 0.085, 0.022, 10, 1, false, -0.62, 1.24), mat([0, 0.5, 0.012], [0, 0, Math.PI / 2], [1, 0.8, 1]), PART.axe, MAT.metal, R)
  rod(PART.knife, MAT.wood, R, -0.05, 0.055, 0.0125, 0.011)
  spike(PART.knife, MAT.metal, R, 0.017, 0.15, [0, 0.13, 0], [0, 0, 0], [0.3, 1, 1])
  rod(PART.sword, MAT.leather, R, -0.07, 0.06, 0.013)
  box(PART.sword, MAT.metal, R, 0.018, 0.018, 0.15, [0, 0.068, 0])
  spike(PART.sword, MAT.metal, R, 0.031, 0.72, [0, 0.43, 0], [0, 0, 0], [0.26, 1, 1])
  rod(PART.brush, MAT.wood, R, -0.04, 0.12, 0.0055, 0.0045)
  spike(PART.brush, MAT.fur, R, 0.008, 0.035, [0, 0.135, 0], [0, 0, 0])
  rod(PART.rifle, MAT.metal, R, 0.05, 0.72, 0.0125, 0.0105, [0, 0, -0.03])
  box(PART.rifle, MAT.wood, R, 0.036, 0.62, 0.05, [0, 0.14, -0.012])
  box(PART.rifle, MAT.wood, R, 0.034, 0.26, 0.1, [0, -0.22, 0.03], [0.12, 0, 0])
  b.solid(new THREE.SphereGeometry(0.085, round, 9), null, PART.ball, MAT.leather, R)

  // Bow, relaxed in the hand and drawn. The drawn string runs through the right hand's grip.
  const limb = (part: number, bend: number): void => {
    const pts = Array.from({ length: 9 }, (_, i) => { const t = (i / 8) * 2 - 1; return new THREE.Vector3(0, t * 0.62 * (1 - bend * 0.35 * t * t), 0.02 - bend * t * t) })
    b.solid(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), d === 0 ? 16 : 8, 0.0115, 5), null, part, MAT.wood, L)
  }
  limb(PART.bow, 0.13)
  rod(PART.bow, MAT.paper, L, -0.592, 0.592, 0.0022, 0.0022, [0, 0, -0.11])
  limb(DRAWN, 0.24)
  for (const s of [-1, 1]) yield* b.add(string([0, s * 0.568, -0.22]), DRAWN, MAT.paper, (_x, y) => (Math.abs(y) > 0.1 ? [[L, 1]] : [[R, 1]]))
  rod(DRAWN, MAT.wood, R, 0, 0.72, 0.0042)
  spike(DRAWN, MAT.metal, R, 0.012, 0.05, [0, 0.74, 0], [0, 0, 0], [1, 1, 0.4])

  yield
  // Vessels, books, instruments
  const bowl = (part: number, bone: number, r: number, h: number, m: number, at: V3): void => lathe(part, m, bone, [[0, 0], [r * 0.68, 0.004], [r * 0.93, h * 0.5], [r, h], [r * 0.94, h], [r * 0.84, h * 0.5], [r * 0.55, h * 0.16], [0, h * 0.12]], at)
  bowl(PART.basket, L, 0.2, 0.17, MAT.straw, [0, -0.06, 0])
  if (d === 0) b.solid(new THREE.SphereGeometry(0.17, round, 6, 0, Math.PI * 2, 0, Math.PI / 2), mat([0, 0.055, 0], [0, 0, 0], [1, 0.42, 1]), PART.basket, MAT.fur, L)
  bowl(PART.armBasket, L, 0.155, 0.15, MAT.straw, [0, -0.36, 0])
  ring(PART.armBasket, MAT.straw, L, 0.15, 0.0085, [0, -0.21, 0], [0, 0, 0], [1, 1.32, 1])
  bowl(PART.bowl, L, 0.082, 0.06, MAT.clay, [0, 0, 0])
  lathe(PART.jar, MAT.clay, L, [[0, 0], [0.07, 0], [0.128, 0.1], [0.135, 0.18], [0.09, 0.265], [0.062, 0.29], [0.075, 0.33], [0.064, 0.33], [0.05, 0.29], [0, 0.27]])
  lathe(PART.drum, MAT.wood, L, [[0.13, 0], [0.15, 0.1], [0.13, 0.28]])
  lathe(PART.drum, MAT.paper, L, [[0.132, 0.28], [0, 0.284]])
  for (const s of [-1, 1]) { box(PART.book, MAT.leather, L, 0.15, 0.008, 0.21, [s * 0.074, 0.004 + 0.016, 0], [0, 0, s * 0.2]); box(PART.book, MAT.paper, L, 0.138, 0.014, 0.195, [s * 0.071, 0.031, 0], [0, 0, s * 0.2]) }
  b.solid(new THREE.SphereGeometry(1, round, 9), mat([0, 0, 0], [0.3, 0, 0], [0.16, 0.2, 0.15]), PART.sack, MAT.swaddle, L)
  lathe(PART.shield, MAT.wood, L, [[0, 0.055], [0.07, 0.048], [0.29, 0.012], [0.3, 0], [0.29, -0.006], [0, 0.03]], [0.035, 0, 0], [0, 0, -Math.PI / 2])
  lathe(PART.shield, MAT.metal, L, [[0, 0.075], [0.05, 0.064], [0.068, 0.045]], [0.035, 0, 0], [0, 0, -Math.PI / 2])
}
/** Bow at full draw; only used by the aiming pose. */
export const DRAWN = 46

/** Thin two-triangle strand from a bow tip to the origin of the other hand. */
function string(tip: V3): Shell {
  const s = emptyShell(), w = 0.0022
  s.pos.push(tip[0] - w, tip[1], tip[2], tip[0] + w, tip[1], tip[2], -w, 0, 0, w, 0, 0)
  for (let i = 0; i < 4; i++) s.nrm.push(0, 0, -1)
  s.idx.push(0, 1, 2, 1, 3, 2)
  return s
}
/** Open sheet wrapped part-way round the body: apron in front (side 1), cloak behind (side -1). */
function sheet(d: 0 | 1 | 2, spread: number, rings: [y: number, rx: number, rz: number][], side: 1 | -1): Shell {
  const segs = [18, 9, 5][d]!, rows = [12, 6, 3][d]!, s = emptyShell(), top = rings[0]![0], bottom = rings.at(-1)![0]
  const p = (i: number, r: number): V3 => {
    const y = top + (bottom - top) * (r / rows), a = ((i / segs) * 2 - 1) * spread
    let k = 0
    while (k < rings.length - 2 && rings[k + 1]![0] > y) k++
    const [y0, x0, z0] = rings[k]!, [y1, x1, z1] = rings[k + 1]!, t = (y0 - y) / (y0 - y1), fold = 1 + (side < 0 ? 0.05 : 0.02) * sm(0, 1, r / rows) * Math.sin(a * 8)
    return [Math.sin(a) * (x0 + (x1 - x0) * t) * fold, y, side * Math.cos(a) * (z0 + (z1 - z0) * t) * fold - 0.012]
  }
  for (let r = 0; r <= rows; r++) for (let i = 0; i <= segs; i++) {
    const q = p(i, r), u = p(Math.min(segs, i + 1), r), v = p(Math.max(0, i - 1), r), n = p(i, Math.min(rows, r + 1)), m = p(i, Math.max(0, r - 1))
    const ax = u[0] - v[0], ay = u[1] - v[1], az = u[2] - v[2], bx = n[0] - m[0], by = n[1] - m[1], bz = n[2] - m[2]
    let nx = by * az - bz * ay, ny = bz * ax - bx * az, nz = bx * ay - by * ax
    const l = Math.hypot(nx, ny, nz) * (nz * side < 0 ? -1 : 1) || 1
    nx /= l; ny /= l; nz /= l
    s.pos.push(...q); s.nrm.push(nx, ny, nz)
  }
  for (let r = 0; r < rows; r++) for (let i = 0; i < segs; i++) {
    const a = r * (segs + 1) + i, c = a + segs + 1
    if (side > 0) s.idx.push(a, c, a + 1, a + 1, c, c + 1)
    else s.idx.push(a, a + 1, c, a + 1, c + 1, c)
  }
  return s
}
