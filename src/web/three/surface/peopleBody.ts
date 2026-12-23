import * as THREE from 'three'
import { blob, carve, compose, cone, emptyShell, finish, floor, gradient, lines, surfaceNets } from './peopleSdf.ts'
import type { Field, Prim, Shell, Steps } from './peopleSdf.ts'

/**
 * The human figure, 1.76 m tall, arms out, facing +Z, its left side at +X. It is modelled as blended volumes
 * (ribcage, muscles, skull, cartilage) and meshed once per level of detail. Women, body mass and age are
 * morphs on the same mesh, so every figure in the crowd shares three geometries.
 */
export const BONES = ['pelvis', 'spine', 'chest', 'neck', 'head', 'armL', 'foreL', 'handL', 'f1L', 'f2L', 'armR', 'foreR', 'handR', 'f1R', 'f2R', 'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR', 'propR', 'propL'] as const
export const BONE = Object.fromEntries(BONES.map((b, i) => [b, i])) as Record<(typeof BONES)[number], number>
const left: Record<string, [number, number, number]> = {
  armL: [0.178, 1.432, -0.025], foreL: [0.456, 1.432, -0.025], handL: [0.706, 1.432, -0.02], f1L: [0.796, 1.431, -0.02], f2L: [0.838, 1.428, -0.02],
  thighL: [0.093, 0.925, 0], shinL: [0.097, 0.505, 0], footL: [0.097, 0.085, -0.028],
}
/** Joint positions in the modelling pose. Prop bones are modelled at their grip, so they rest at the origin. */
export const JOINTS: [number, number, number][] = BONES.map((b) => {
  if (b === 'pelvis') return [0, 0.96, 0]
  if (b === 'spine') return [0, 1.07, -0.01]
  if (b === 'chest') return [0, 1.22, -0.02]
  if (b === 'neck') return [0, 1.475, -0.03]
  if (b === 'head') return [0, 1.565, -0.015]
  if (b.startsWith('prop')) return [0, 0, 0]
  const l = left[b.slice(0, -1) + 'L']!
  return b.endsWith('L') ? l : [-l[0], l[1], l[2]]
})

/** Wearable and hand-held pieces. The number is the bit that switches the piece on for a person. */
export const PART = {
  body: 0, top: 1, skirt: 2, hair: 3, longHair: 4, bun: 5, tail: 6, braids: 7, beard: 8, strawHat: 9, hood: 10, helmet: 11, scarf: 12, crown: 13, headband: 14,
  packBasket: 15, quiver: 16, cloak: 17, baby: 18, necklace: 19, belt: 20, apron: 21, cap: 22,
  spear: 24, staff: 25, hoe: 26, hammer: 27, pick: 28, axe: 29, knife: 30, sword: 31, bow: 32, rod: 33, book: 34, basket: 35, jar: 36, brush: 37, rifle: 38, shield: 39, sack: 40, ball: 41, bowl: 42, drum: 43, shovel: 44, armBasket: 45,
} as const
export type PartName = keyof typeof PART
export const MAT = { skin: 0, cloth: 1, hair: 2, leather: 3, wood: 4, metal: 5, straw: 6, clay: 7, paper: 8, accent: 9, fur: 10, gold: 11, swaddle: 12, babySkin: 13 } as const

type Weights = [bone: number, weight: number][]
const sm = (a: number, b: number, x: number): number => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t) }

function bodyWeights(x: number, y: number, z: number): Weights {
  const ax = Math.abs(x), arm = x >= 0 ? BONE.armL : BONE.armR, leg = x >= 0 ? BONE.thighL : BONE.thighR
  const w: Weights = []
  const armW = y > 1.3 ? sm(0.135, 0.225, ax) * sm(1.33, 1.39, y + Math.max(0, ax - 0.17)) : 0
  if (armW > 0) {
    const thumb = z > 0.022 && ax > 0.74
    const f = sm(0.41, 0.5, ax), h = sm(0.668, 0.722, ax), a = thumb ? 0 : sm(0.784, 0.808, ax), b = thumb ? 0 : sm(0.828, 0.848, ax)
    w.push([arm, armW * (1 - f)], [arm + 1, armW * f * (1 - h)], [arm + 2, armW * f * h * (1 - a)], [arm + 3, armW * f * h * a * (1 - b)], [arm + 4, armW * f * h * a * b])
  }
  const rest = 1 - armW
  if (rest > 0) {
    const head = sm(1.535, 1.585, y + 0.6 * (z + 0.01)), neck = sm(1.465, 1.515, y + 0.3 * (z + 0.03)), chest = sm(1.13, 1.25, y), spine = sm(0.99, 1.09, y)
    const thigh = sm(-0.05, 0.07, 0.925 + 0.35 * z - y) * (y > 0.8 ? sm(0, 0.035, ax) : 1), shin = 1 - sm(0.455, 0.55, y), foot = 1 - sm(0.065, 0.12, y - 0.25 * (z + 0.03))
    w.push([BONE.head, rest * head], [BONE.neck, rest * (1 - head) * neck], [BONE.chest, rest * (1 - neck) * chest * (1 - head)], [BONE.spine, rest * (1 - chest) * spine], [BONE.pelvis, rest * (1 - spine) * (1 - thigh)])
    w.push([leg, rest * (1 - spine) * thigh * (1 - shin)], [leg + 1, rest * thigh * shin * (1 - foot)], [leg + 2, rest * thigh * shin * foot])
  }
  return w
}
/** A skirt hangs between both legs: thighs above the knee, shins below, pelvis at the waist. */
function skirtWeights(x: number, y: number, z: number): Weights {
  const l = sm(-0.13, 0.13, x), t = sm(0.03, 0.16, 1.0 + 0.25 * z - y), s = 1 - sm(0.36, 0.6, y)
  return [[BONE.pelvis, 1 - t], [BONE.thighL, t * l * (1 - s)], [BONE.shinL, t * l * s], [BONE.thighR, t * (1 - l) * (1 - s)], [BONE.shinR, t * (1 - l) * s]]
}
const cloakWeights = (_x: number, y: number): Weights => {
  const c = sm(1.0, 1.35, y), t = 1 - sm(0.45, 0.95, y)
  return [[BONE.chest, c], [BONE.pelvis, (1 - c) * (1 - t)], [BONE.thighL, (1 - c) * t * 0.5], [BONE.thighR, (1 - c) * t * 0.5]]
}
/** Long hair follows the head at the scalp and the back lower down. */
const lockWeights = (_x: number, y: number): Weights => { const h = sm(1.47, 1.6, y); return [[BONE.head, h], [BONE.neck, (1 - h) * sm(1.38, 1.5, y)], [BONE.chest, (1 - h) * (1 - sm(1.38, 1.5, y))]] }
const fixed = (bone: number) => (): Weights => [[bone, 1]]

type Detail = 0 | 1 | 2
function torsoPrims(f: boolean): Prim[] {
  return f
    ? [
        blob([0, 1.29, -0.014], [0.131, 0.195, 0.099], 0), blob([0, 1.1, -0.008], [0.115, 0.135, 0.083], 0.07), blob([0, 0.955, -0.008], [0.16, 0.112, 0.103], 0.07), blob([0.074, 0.918, -0.052], [0.086, 0.1, 0.083], 0.045),
        blob([0.064, 1.322, 0.068], [0.056, 0.058, 0.05], 0.028, -0.2), cone([0.05, 1.452, -0.035], [0.155, 1.434, -0.028], 0.041, 0.043, 0.04), cone([0.022, 1.52, -0.043], [0.1, 1.458, -0.043], 0.03, 0.031, 0.04),
        blob([0.09, 1.29, -0.04], [0.054, 0.12, 0.056], 0.05), blob([0.176, 1.427, -0.025], [0.053, 0.05, 0.05], 0.035), cone([0, 1.46, -0.037], [0, 1.6, -0.01], 0.05, 0.0465, 0.035),
      ]
    : [
        blob([0, 1.285, -0.012], [0.15, 0.2, 0.108], 0), blob([0, 1.09, -0.006], [0.13, 0.14, 0.092], 0.06), blob([0, 0.965, -0.008], [0.15, 0.115, 0.1], 0.06), blob([0.07, 0.925, -0.05], [0.08, 0.096, 0.078], 0.04),
        blob([0.07, 1.348, 0.056], [0.084, 0.064, 0.04], 0.05), cone([0.05, 1.455, -0.035], [0.165, 1.437, -0.028], 0.047, 0.049, 0.04), cone([0.025, 1.525, -0.045], [0.11, 1.462, -0.045], 0.036, 0.036, 0.04),
        blob([0.105, 1.3, -0.045], [0.062, 0.13, 0.062], 0.05), blob([0.18, 1.424, -0.025], [0.058, 0.054, 0.056], 0.035), cone([0, 1.46, -0.035], [0, 1.6, -0.008], 0.0585, 0.0555, 0.035),
      ]
}
function armPrims(f: boolean): Prim[] {
  const s = f ? 0.87 : 1
  return [
    cone([0.19, 1.432, -0.025], [0.45, 1.432, -0.025], 0.047 * s, 0.036 * s, 0.03), blob([0.31, 1.432, -0.006], [0.085, 0.036 * s, 0.032 * s], 0.03), blob([0.3, 1.43, -0.045], [0.09, 0.036 * s, 0.028 * s], 0.03),
    cone([0.456, 1.432, -0.025], [0.7, 1.432, -0.02], 0.036 * s, 0.0245 * s, 0.03), blob([0.535, 1.432, -0.018], [0.08, 0.036 * s, 0.041 * s], 0.03),
  ]
}
function handPrims(detail: Detail): Prim[] {
  const y = 1.431, z0 = -0.02
  const out = [
    cone([0.7, y + 0.001, z0], [0.736, y, z0], 0.0245, 0.03, 0.02, { axis: 1, by: 0.62 }), cone([0.738, y, z0], [0.778, y, z0], 0.032, 0.036, 0.018, { axis: 1, by: 0.42 }), blob([0.742, y - 0.007, 0], [0.026, 0.012, 0.014], 0.014),
    cone([0.736, y - 0.004, 0.006], [0.764, y - 0.011, 0.03], 0.0125, 0.011, 0.012), cone([0.764, y - 0.011, 0.03], [0.797, y - 0.018, 0.045], 0.0106, 0.0082, 0.004),
  ]
  if (detail > 0) return [...out, cone([0.79, y, z0], [0.862, y - 0.008, z0], 0.037, 0.03, 0.01, { axis: 1, by: 0.3 })]
  for (const [dz, len] of [[0.0295, 0.072], [0.0095, 0.081], [-0.0108, 0.075], [-0.03, 0.058]] as const) {
    const z = z0 + dz, spread = dz * 0.18, mid = 0.792 + len * 0.55
    out.push(cone([0.782, y, z], [mid, y - 0.003, z + spread * 0.5], 0.0088, 0.0079, 0.005), cone([mid, y - 0.003, z + spread * 0.5], [0.794 + len, y - 0.012, z + spread], 0.0078, 0.0063, 0.002))
  }
  return out
}
function legPrims(f: boolean, detail: Detail): Prim[] {
  const s = f ? 0.94 : 1, x = 0.097
  const out = [
    cone([0.093, 0.9, -0.002], [x, 0.52, 0.004], f ? 0.086 : 0.079, 0.05 * s, 0.045), blob([0.099, 0.72, 0.022], [0.068, 0.17, 0.056], 0.04), blob([0.095, 0.73, -0.028], [0.062, 0.16, 0.052], 0.04),
    blob([x, 0.507, 0.014], [0.046 * s, 0.05, 0.042 * s], 0.025), cone([x, 0.49, -0.006], [x, 0.1, -0.026], 0.045 * s, 0.0305 * s, 0.03), blob([0.099, 0.375, -0.03], [0.047 * s, 0.1, 0.043 * s], 0.03),
    blob([x, 0.087, -0.026], [0.0365 * s, 0.018, 0.027], 0.015),
    blob([x, 0.036, -0.05], [0.031, 0.037, 0.037], 0.02), cone([x, 0.056, -0.022], [0.102, 0.03, 0.1], 0.034, 0.022, 0.025), blob([0.104, 0.022, 0.107], [0.0425, 0.022, 0.04], 0.02),
  ]
  if (detail > 0) out.push(blob([0.107, 0.016, 0.14], [0.04, 0.0155, 0.032], 0.02))
  else for (const [tx, tz, r] of [[0.0815, 0.166, 0.0125], [0.1035, 0.163, 0.009], [0.1185, 0.155, 0.0086], [0.1315, 0.146, 0.0082], [0.143, 0.135, 0.0078]] as const) out.push(cone([tx * 0.75 + 0.026, 0.018, 0.122], [tx, r * 0.98, tz], r * 1.1, r, 0.007))
  // Flat sole.
  out.push(floor(0.004))
  return out
}
function headPrims(f: boolean, detail: Detail): Prim[] {
  const j = f ? 0.92 : 1
  const out = [
    blob([0, 1.677, -0.018], [0.0745, 0.087, 0.0955], 0), blob([0, 1.692, 0.03], [0.061, 0.05, 0.044], 0.03), blob([0, 1.616, 0.025], [0.0545, 0.074, 0.059], 0.03),
    cone([0.0475 * j, 1.594, 0.002], [0.021 * j, 1.551, 0.061], 0.018 * j, 0.0172 * j, 0.034), blob([0, 1.55, 0.0705], [0.022 * j, 0.0165, 0.0185], 0.02), blob([0.043, 1.627, 0.05], [0.021, 0.0155, 0.0215], 0.03), blob([0.031, 1.597, 0.0455], [0.0265 * j, 0.034, 0.0315], 0.03),
    blob([0, 1.587, 0.076], [0.023, 0.022, 0.0155], 0.022),
  ]
  if (detail > 0) return [...out, cone([0, 1.652, 0.083], [0, 1.614, 0.1], 0.01, 0.0135, 0.022), blob([0.0765, 1.642, -0.012], [0.012, 0.03, 0.0175], 0.01, 0.2, -0.25)]
  out.push(
    cone([0.007, 1.6665, f ? 0.081 : 0.0825], [0.044, 1.6655, 0.0635], 0.0075, 0.0075, 0.02), carve(blob([0.0318, 1.6485, 0.0965], [0.0195, 0.0118, 0.0175], 0.016)), blob([0.0318, 1.6475, 0.0692], [0.0138, 0.013, 0.013], 0.006),
    cone([0, 1.6545, 0.0855], [0, 1.619, 0.1045], 0.0068, 0.0085, 0.013), blob([0, 1.6125, 0.1045], [0.0092, 0.0082, 0.0106], 0.011), blob([0.0102, 1.6092, 0.0955], [0.006, 0.0058, 0.0088], 0.008),
    // Lips are two soft rolls; the line between them is drawn by the shader.
    cone([0, 1.585, 0.0894], [0.0205, 1.5808, 0.0798], 0.0054, 0.0024, 0.009), cone([0, 1.5742, 0.0876], [0.0172, 1.5785, 0.0792], 0.0064, 0.0028, 0.009),
    blob([0.0762, 1.642, -0.012], [0.009, 0.03, 0.017], 0.009, 0.2, -0.25), carve(blob([0.0868, 1.6452, -0.007], [0.0066, 0.0192, 0.0095], 0.006, 0.2, -0.25)),
  )
  return out
}
const bodyPrims = (f: boolean, d: Detail): Prim[] => [...torsoPrims(f), ...armPrims(f), ...handPrims(d), ...legPrims(f, d), ...headPrims(f, d)]

/** How strongly body mass shows at a point: belly, hips and thighs most, hands and feet hardly. */
function fatness(x: number, y: number, z: number): number {
  const ax = Math.abs(x)
  if (ax > 0.215) return 0.42 * (1 - sm(0.55, 0.7, ax))
  if (y > 1.53) return y < 1.64 ? 0.22 * (1 - sm(1.6, 1.64, y)) * (z > -0.04 ? 1 : 0.6) : 0
  if (y > 1.42) return 0.3
  if (y > 0.8) return 0.5 + 0.5 * sm(-0.02, 0.09, z) * (1 - sm(0.12, 0.26, Math.abs(y - 1.07)))
  return 0.55 * sm(0.42, 0.8, y) + 0.18 * sm(0.12, 0.3, y)
}

/** Distance over which a body point looks for shade: millimetres in the face and hands, centimetres on the trunk. */
const shadeReach = (x: number, y: number): number => { const ax = Math.abs(x), near = Math.max(ax < 0.13 ? sm(1.47, 1.56, y) : 0, sm(0.62, 0.72, ax), 1 - sm(0.08, 0.16, y)); return 0.034 - 0.024 * near }

/** Collects pieces into one geometry with bones, material codes, occlusion and morph data per vertex. */
export class FigureBuilder {
  private pos: number[] = []
  private nrm: number[] = []
  private idx: number[] = []
  private bone: number[] = []
  private weight: number[] = []
  private info: number[] = []
  private fem: number[] = [];

  *add(s: Shell, part: number, mat: number, weights: (x: number, y: number, z: number) => Weights, o: { field?: Field; female?: Field; aoReach?: number | ((x: number, y: number) => number); shade?: number; fat?: boolean; bothSides?: boolean } = {}): Steps<void> {
    const g = [0, 0, 0]
    for (const side of o.bothSides ? [1, -1] : [1]) {
      const base = this.pos.length / 3
      for (let i = 0; i < s.pos.length; i += 3) {
        if (i % 750 === 0) yield
        const x = s.pos[i]!, y = s.pos[i + 1]!, z = s.pos[i + 2]!, nx = s.nrm[i]!, ny = s.nrm[i + 1]!, nz = s.nrm[i + 2]!
        this.pos.push(x * side, y, z)
        this.nrm.push(Math.round(nx * side * 127), Math.round(ny * 127), Math.round(nz * 127), 0)
        const w = weights(x * side, y, z).filter((e) => e[1] > 0.004).sort((a, b) => b[1] - a[1]).slice(0, 4)
        const sum = w.reduce((a, e) => a + e[1], 0) || 1
        let left = 255
        for (let k = 0; k < 4; k++) {
          const v = k < w.length ? (k === w.length - 1 ? left : Math.round((w[k]![1] / sum) * 255)) : 0
          left -= v
          this.bone.push(w[k]?.[0] ?? 0)
          this.weight.push(v)
        }
        let ao = 1
        if (o.field) {
          const r = typeof o.aoReach === 'function' ? o.aoReach(x, y) : o.aoReach ?? 0.03
          // Coarse vertices float a little off the surface, so distances are measured from where they are.
          const here = o.field(x, y, z), a = (o.field(x + nx * r, y + ny * r, z + nz * r) - here) / r, b = (o.field(x + nx * r * 2.4, y + ny * r * 2.4, z + nz * r * 2.4) - here) / (r * 2.4)
          ao = Math.max(o.shade ?? 0.2, Math.min(1, (a + b) * 0.5 + 0.05))
        }
        this.info.push(part, Math.round(ao * 255), mat, o.fat ? Math.round(fatness(x, y, z) * 255) : 0)
        let dx = 0, dy = 0, dz = 0
        if (o.female) {
          let px = x, py = y, pz = z
          for (let k = 0; k < 3; k++) { const d = Math.max(-0.02, Math.min(0.02, gradient(o.female, px, py, pz, g))); px -= g[0]! * d; py -= g[1]! * d; pz -= g[2]! * d }
          dx = px - x; dy = py - y; dz = pz - z
        }
        const q = (v: number): number => Math.max(-127, Math.min(127, Math.round((v / FEM_RANGE) * 127)))
        this.fem.push(q(dx) * side, q(dy), q(dz), 0)
      }
      for (let i = 0; i < s.idx.length; i += 3) {
        const [a, b, c] = [s.idx[i]! + base, s.idx[i + 1]! + base, s.idx[i + 2]! + base]
        if (side < 0) this.idx.push(a, c, b)
        else this.idx.push(a, b, c)
      }
    }
  }
  /** Adds an ordinary three.js geometry fixed to one bone, moved by `m` first. */
  solid(geo: THREE.BufferGeometry, m: THREE.Matrix4 | null, part: number, mat: number, weights: number | ((x: number, y: number, z: number) => Weights)): void {
    if (m) geo.applyMatrix4(m)
    const p = geo.getAttribute('position'), n = geo.getAttribute('normal'), s = emptyShell()
    for (let i = 0; i < p.count; i++) { s.pos.push(p.getX(i), p.getY(i), p.getZ(i)); s.nrm.push(n.getX(i), n.getY(i), n.getZ(i)) }
    const ix = geo.getIndex()
    for (let i = 0; i < (ix ? ix.count : p.count); i++) s.idx.push(ix ? ix.getX(i) : i)
    finish(this.add(s, part, mat, typeof weights === 'number' ? fixed(weights) : weights, {}))
    geo.dispose()
  }
  build(): THREE.InstancedBufferGeometry {
    const g = new THREE.InstancedBufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(this.nrm), 4, true))
    g.setAttribute('aBone', new THREE.BufferAttribute(new Uint8Array(this.bone), 4))
    g.setAttribute('aWeight', new THREE.BufferAttribute(new Uint8Array(this.weight), 4, true))
    g.setAttribute('aInfo', new THREE.BufferAttribute(new Uint8Array(this.info), 4))
    g.setAttribute('aFem', new THREE.BufferAttribute(new Int8Array(this.fem), 4, true))
    g.setIndex(this.idx)
    return g
  }
}
/** Largest sex-related offset stored in `aFem`, in metres. */
export const FEM_RANGE = 0.06

/** Grid lines placed evenly around zero, so that both halves of a face are meshed alike. */
function mirrored(hi: number, step: (v: number) => number): number[] {
  const right = [step(0) / 2]
  while (right.at(-1)! < hi) right.push(right.at(-1)! + step(right.at(-1)!))
  return [...right.map((v) => -v).reverse(), ...right]
}
type Box = { lo: [number, number, number]; hi: [number, number, number] }
const at = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): Box => ({ lo: [x0, y0, z0], hi: [x1, y1, z1] })
type Step = number | ((v: number) => number)
/** Grid lines over a box, one step wider on every side because the outermost cells stay open. */
const grid = (b: Box, sx: Step, sy: Step, sz: Step): [number[], number[], number[]] => [sx, sy, sz].map((s, i) => { const step = typeof s === 'number' ? (): number => s : s; return lines(b.lo[i]! - step(b.lo[i]!), b.hi[i]! + step(b.hi[i]!) * 0.5, step) }) as [number[], number[], number[]]

type Extras = (b: FigureBuilder, detail: Detail) => Steps<void>
export const buildFigure = (d: Detail, extras: Extras): THREE.InstancedBufferGeometry => finish(growFigure(d, extras))
/** Builds one level of detail step by step; the nearest one takes about a second of work in all. */
export function* growFigure(d: Detail, extras: Extras): Steps<THREE.InstancedBufferGeometry> {
  const out = new FigureBuilder()
  if (d === 2) yield* simpleBody(out)
  else yield* grownBody(out, d)
  yield* out.add(skirt([44, 16, 8][d]!, [17, 7, 3][d]!), PART.skirt, MAT.cloth, skirtWeights, { fat: true })
  yield* hair(out, d)
  yield* extras(out, d)
  return out.build()
}
/** Farthest figures: a handful of rings along each limb. */
function* simpleBody(out: FigureBuilder): Steps<void> {
  const tube = function* (segs: number, rings: V[], both: boolean, along: 'x' | 'y'): Steps<void> {
    const s = emptyShell()
    for (const [t, ra, rb, ca, cb] of rings) for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2, u = Math.sin(a), v = Math.cos(a)
      if (along === 'y') s.pos.push((ca ?? 0) + u * ra, t, (cb ?? 0) + v * rb)
      else s.pos.push(t, 1.431 + u * ra, -0.022 + v * rb)
    }
    smoothNormals(s, segs, rings.length - 1)
    yield* out.add(s, PART.body, MAT.skin, bodyWeights, { fat: true, bothSides: both })
  }
  yield* tube(8, [[1.51, 0.07, 0.056, 0, -0.03], [1.465, 0.12, 0.066, 0, -0.03], [1.41, 0.178, 0.1, 0, -0.015], [1.26, 0.158, 0.115, 0, -0.01], [1.08, 0.132, 0.095], [0.94, 0.17, 0.12, 0, -0.015], [0.82, 0.14, 0.1, 0, -0.01]], false, 'y')
  yield* tube(8, [[1.768, 0.004, 0.004, 0, -0.02], [1.745, 0.05, 0.062, 0, -0.02], [1.69, 0.075, 0.1, 0, -0.012], [1.62, 0.07, 0.092], [1.565, 0.052, 0.072, 0, 0.018], [1.49, 0.054, 0.052, 0, -0.03]], false, 'y')
  yield* tube(6, [[0.93, 0.082, 0.09, 0.093], [0.7, 0.072, 0.078, 0.096], [0.5, 0.05, 0.054, 0.097], [0.37, 0.05, 0.056, 0.098, -0.015], [0.1, 0.034, 0.04, 0.097, -0.026], [0.05, 0.036, 0.12, 0.1, 0.045], [0.004, 0.036, 0.12, 0.1, 0.045]], true, 'y')
  yield* tube(6, [[0.15, 0.05, 0.05], [0.3, 0.046, 0.046], [0.45, 0.037, 0.037], [0.54, 0.038, 0.04], [0.7, 0.025, 0.026], [0.78, 0.017, 0.038], [0.875, 0.008, 0.02]], true, 'x')
}
type V = [along: number, across: number, depth: number, x?: number, z?: number]
function* grownBody(out: FigureBuilder, d: 0 | 1): Steps<void> {
  const male = compose(bodyPrims(false, d), true), female = compose(bodyPrims(true, d), true), pick = (a: number, b: number): number => (d ? b : a)
  const region = function* (g: [number[], number[], number[]], both = false): Steps<void> { yield* out.add(yield* surfaceNets(male, ...g), PART.body, MAT.skin, bodyWeights, { field: male, female, aoReach: shadeReach, shade: fine ? 0.2 : 0.6, fat: true, bothSides: both }) }
  const face = (xs: number[], g: [number[], number[], number[]]): Steps<void> => region([xs, g[1], g[2]])
  // Sampling is dense where the shape is: across limbs, at joints, in the front of the face.
  const across = pick(0.0145, 0.027), along = pick(0.036, 0.09), fine = d === 0
  let b = at(-0.215, 0.215, 0.76, 1.525, -0.165, 0.165)
  yield* region(grid(b, pick(0.024, 0.048), pick(0.027, 0.06), pick(0.021, 0.046)))
  b = at(0.172, 0.722, 1.36, 1.505, -0.095, 0.05)
  yield* region(grid(b, (x) => (fine && Math.abs(x - 0.456) < 0.05 ? 0.019 : along), across, across), true)
  b = fine ? at(0.7, 0.892, 1.4, 1.462, -0.075, 0.066) : at(0.69, 0.91, 1.39, 1.47, -0.08, 0.07)
  yield* region(grid(b, pick(0.0105, 0.034), pick(0.0052, 0.016), pick(0.0045, 0.023)), true)
  b = at(-0.012, 0.215, 0.075, 0.79, -0.13, 0.125)
  yield* region(grid(b, across * 1.08, (y) => (fine && Math.abs(y - 0.505) < 0.06 ? 0.021 : along), across * 1.08), true)
  b = at(0.045, 0.165, -0.02, 0.118, -0.1, 0.19)
  yield* region(grid(b, pick(0.0076, 0.028), pick(0.0105, 0.028), (z) => (fine ? (z > 0.115 ? 0.0085 : 0.02) : pick(0, 0.045))), true)
  if (fine) {
    b = at(-0.1, 0.1, 1.51, 1.76, -0.036, 0.13)
    yield* face(mirrored(0.1, (x) => (x < 0.052 ? 0.0055 : 0.0068)), grid(b, 1, (y) => (y < 1.69 && y > 1.535 ? 0.0055 : 0.012), (z) => (z > 0.05 ? 0.0056 : 0.0098)))
    b = at(-0.1, 0.1, 1.495, 1.79, -0.135, -0.018)
    yield* face(mirrored(0.1, () => 0.0155), grid(b, 1, 0.0145, 0.0135))
  } else {
    b = at(-0.1, 0.1, 1.495, 1.79, -0.135, 0.135)
    yield* face(mirrored(0.1, () => 0.0185), grid(b, 1, (y) => (y > 1.53 && y < 1.68 ? 0.017 : 0.026), (z) => (z > 0.045 ? 0.0165 : 0.025)))
  }

  // Loose upper garment: the body, slightly inflated, with easy sleeves. Lower detail levels swell the body itself instead.
  if (fine) {
    // Cloth bridges the chest and falls from it instead of clinging to every hollow.
    const drape = (f: boolean): Prim[] => f ? [blob([0, 1.318, 0.074], [0.052, 0.05, 0.034], 0.05), blob([0, 1.19, 0.03], [0.104, 0.12, 0.068], 0.07)] : [blob([0, 1.33, 0.046], [0.125, 0.1, 0.052], 0.05), blob([0, 1.18, 0.022], [0.122, 0.14, 0.08], 0.07)]
    const shell = (f: boolean): Prim[] => [...torsoPrims(f), ...drape(f), ...armPrims(f), cone([0.2, 1.43, -0.025], [0.71, 1.43, -0.02], 0.038, 0.043, 0.05)]
    const grown = (f: boolean): Field => { const g = compose(shell(f), true); return (x, y, z) => g(x, y, z) - 0.0095 }, f = grown(false), female = grown(true)
    for (const [box, g, both] of [
      [at(-0.225, 0.225, 1.03, 1.535, -0.18, 0.18), [0.031, 0.034, 0.029], false], [at(0.165, 0.71, 1.33, 1.53, -0.125, 0.08), [0.046, 0.0195, 0.0195], true],
    ] as [Box, [number, number, number], boolean][]) {
      yield* out.add(yield* surfaceNets(f, ...grid(box, ...g)), PART.top, MAT.cloth, bodyWeights, { field: f, female, aoReach: 0.035, fat: true, bothSides: both })
    }
  }
}

/** Cloth tube from waist to ankle at full flare; the shader narrows and shortens it per person. */
function skirt(segs: number, rows: number): Shell {
  const s = emptyShell()
  const rings: [y: number, rx: number, rz: number, cz: number][] = [[1.065, 0.151, 0.115, -0.006], [1.0, 0.168, 0.127, -0.012], [0.92, 0.194, 0.148, -0.016], [0.8, 0.203, 0.163, -0.012], [0.5, 0.242, 0.212, -0.006], [0.05, 0.298, 0.276, -0.012]]
  const ring = (y: number): [number, number, number] => {
    let i = 0
    while (i < rings.length - 2 && rings[i + 1]![0] > y) i++
    const a = rings[i]!, b = rings[i + 1]!, t = (a[0] - y) / (a[0] - b[0])
    return [a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t]
  }
  for (let r = 0; r <= rows; r++) {
    const v = r / rows, y = 1.065 - 1.015 * Math.pow(v, 0.9), [rx, rz, cz] = ring(y), folds = 0.035 * sm(0.12, 1, v)
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2, wave = 1 + folds * (Math.sin(a * 7 + 0.6) + 0.6 * Math.sin(a * 11 + 2))
      s.pos.push(Math.sin(a) * rx * wave, y, Math.cos(a) * rz * wave + cz)
    }
  }
  smoothNormals(s, segs, rows)
  return s
}
/** Indexes and normals for a (segs+1) x (rows+1) sheet whose first and last columns coincide. */
function smoothNormals(s: Shell, segs: number, rows: number): void {
  const w = segs + 1
  for (let r = 0; r < rows; r++) for (let i = 0; i < segs; i++) { const a = r * w + i, b = a + w; s.idx.push(a, b, a + 1, a + 1, b, b + 1) }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(s.pos, 3))
  g.setIndex(s.idx)
  g.computeVertexNormals()
  const n = g.getAttribute('normal')
  for (let r = 0; r <= rows; r++) for (let i = 0; i < w; i++) {
    const k = r * w + i, o = i === 0 ? r * w + segs : i === segs ? r * w : k
    const v = [n.getX(k) + n.getX(o), n.getY(k) + n.getY(o), n.getZ(k) + n.getZ(o)], l = Math.hypot(...v) || 1
    s.nrm.push(v[0]! / l, v[1]! / l, v[2]! / l)
  }
  g.dispose()
}

function* hair(out: FigureBuilder, d: Detail): Steps<void> {
  if (d === 2) return
  const fine = d === 0 ? 1.12 : 2.5
  const put = function* (prims: Prim[], b: Box, step: number, part: number, mat: number, weights: (x: number, y: number, z: number) => Weights, both = false): Steps<void> {
    const f = compose(prims, !both)
    yield* out.add(yield* surfaceNets(f, ...grid(b, step * fine, step * fine, step * fine)), part, mat, weights, { field: f, aoReach: 0.02, bothSides: both })
  }
  const headW = fixed(BONE.head)
  // The cap sits just inside the skin below the hairline and just outside it above, so the hairline is where they cross.
  const cap = [blob([0, 1.681, -0.0215], [0.082, 0.0935, 0.1035], 0), blob([0, 1.638, -0.05], [0.0735, 0.075, 0.066], 0.03)]
  yield* put(cap, at(-0.098, 0.098, 1.55, 1.795, -0.14, 0.1), 0.0135, PART.hair, MAT.hair, headW)
  yield* put([blob([0, 1.665, -0.052], [0.084, 0.09, 0.078], 0), cone([0, 1.62, -0.075], [0, 1.33, -0.128], 0.09, 0.074, 0.05, { axis: 2, by: 0.5 }), cone([0.079, 1.655, -0.02], [0.092, 1.45, -0.012], 0.0185, 0.024, 0.04)], at(-0.14, 0.14, 1.24, 1.77, -0.2, 0.05), 0.018, PART.longHair, MAT.hair, lockWeights)
  yield* put([blob([0, 1.715, -0.128], [0.038, 0.036, 0.032], 0)], at(-0.05, 0.05, 1.66, 1.77, -0.175, -0.08), 0.0125, PART.bun, MAT.hair, headW)
  yield* put([blob([0, 1.7, -0.118], [0.021, 0.021, 0.021], 0), cone([0, 1.695, -0.128], [0, 1.6, -0.15], 0.018, 0.028, 0.02), cone([0, 1.6, -0.15], [0, 1.4, -0.152], 0.028, 0.012, 0.03)], at(-0.045, 0.045, 1.36, 1.74, -0.2, -0.085), 0.0135, PART.tail, MAT.hair, lockWeights)
  const braid: Prim[] = Array.from({ length: d === 0 ? 9 : 4 }, (_, i, n = d === 0 ? 9 : 4) => {
    const t = i / (n - 1), x = 0.078 + 0.02 * t, y = 1.6 - 0.27 * t, z = -0.035 + 0.085 * sm(0.1, 0.7, t)
    return blob([x, y, z], [0.0155 - 0.005 * t, (0.024 * 9) / n, 0.0145 - 0.004 * t], 0.006, 0, i % 2 ? 0.5 : -0.5)
  })
  yield* put(braid, at(0.05, 0.125, 1.28, 1.64, -0.065, 0.08), 0.0088, PART.braids, MAT.hair, lockWeights, true)
  yield* put(
    [cone([0.0665, 1.625, -0.003], [0.05, 1.578, 0.035], 0.009, 0.0165, 0.01), cone([0.05, 1.578, 0.035], [0.014, 1.548, 0.076], 0.0165, 0.0195, 0.014), blob([0, 1.543, 0.079], [0.026, 0.021, 0.021], 0.014), cone([0.004, 1.5925, 0.0945], [0.027, 1.58, 0.0855], 0.0052, 0.0052, 0.006)],
    at(-0.085, 0.085, 1.5, 1.66, -0.025, 0.115), d === 0 ? 0.0085 : 0.011, PART.beard, MAT.hair, headW,
  )
}
export { cloakWeights, sm }
