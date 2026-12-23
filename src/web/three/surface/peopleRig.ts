import * as THREE from 'three'
import { BONE, BONES, JOINTS } from './peopleBody.ts'

/** Turns a readable pose (where hands and feet are, how the back bends) into bone matrices with two-bone IK. */
export type V3 = [number, number, number]
export interface Pose {
  /** Pelvis offset from standing, then its lean forward, turn and sideways tilt. */
  at: V3; pitch: number; yaw: number; roll: number
  /** Spine: forward bend, twist, side lean. Head: nod down, turn, tilt. */
  bend: number; twist: number; side: number; nod: number; look: number; tilt: number
  /** Feet: x, height above the ground, z; then toe-down pitch, outward turn and knee splay. */
  fl: V3; fr: V3; pl: number; pr: number; tl: number; tr: number; kl: number; kr: number
  /** Wrists; elbow swing outward; forearm twist (palm down positive); wrist bend; grip 0 open .. 1 fist. */
  hl: V3; hr: V3; el: number; er: number; wl: number; wr: number; bl: number; br: number; gl: number; gr: number
  /** Shaft held by the right hand: grip point and direction toward the working end; distance along it to the left hand. */
  gp: V3; ga: V3; gd: number
  /** Up direction and offset of what the left hand carries. */
  lu: V3; lo: V3
}
export interface ClipOptions {
  /** 'chest': hands and shaft move with the chest. 'root': they are placed in the world. */
  hands?: 'chest' | 'root'
  pole?: 'right' | 'both'
  /** Left-hand prop: 'hand' follows the hand, 'up' stays level along `lu`, 'head' rides on the head, 'pose' sits at `lo`. */
  left?: 'hand' | 'up' | 'head' | 'pose'
}
export const STAND: Pose = {
  at: [0, -0.008, 0], pitch: 0, yaw: 0, roll: 0, bend: 0.02, twist: 0, side: 0, nod: 0.03, look: 0, tilt: 0,
  fl: [0.105, 0, 0.01], fr: [-0.105, 0, -0.01], pl: 0, pr: 0, tl: 0.16, tr: 0.16, kl: 0.12, kr: 0.12,
  hl: [0.232, 0.922, 0.025], hr: [-0.232, 0.922, 0.025], el: 0, er: 0, wl: 0.25, wr: 0.25, bl: 0.05, br: 0.05, gl: 0.3, gr: 0.3,
  gp: [-0.3, 0.96, 0.17], ga: [0, 1, 0], gd: 0.4, lu: [0, 1, 0], lo: [0, 0, 0],
}

type Q = THREE.Quaternion
const v = (): THREE.Vector3 => new THREE.Vector3()
const bind = JOINTS.map((j) => new THREE.Vector3(...j))
const m1 = new THREE.Matrix4(), e1 = new THREE.Euler()
/** Rotation that carries the orthonormal pair (a, b) onto (c, d). */
function align(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, out: Q): Q {
  const from = m1.makeBasis(a, b, v().crossVectors(a, b)).clone().transpose()
  return out.setFromRotationMatrix(m1.makeBasis(c, d, v().crossVectors(c, d)).multiply(from))
}
const perp = (a: THREE.Vector3, axis: THREE.Vector3): THREE.Vector3 => { a.addScaledVector(axis, -a.dot(axis)); return a.lengthSq() < 1e-8 ? a.set(axis.y, axis.z, axis.x).cross(axis).normalize() : a.normalize() }
const euler = (x: number, y: number, z: number): Q => new THREE.Quaternion().setFromEuler(e1.set(x, y, z, 'YXZ'))

export class Rig {
  readonly pos = BONES.map(v)
  readonly rot = BONES.map(() => new THREE.Quaternion())

  private joint(bone: number, parent: number, local: Q): void {
    this.pos[bone]!.copy(bind[bone]!).sub(bind[parent]!).applyQuaternion(this.rot[parent]!).add(this.pos[parent]!)
    this.rot[bone]!.copy(this.rot[parent]!).multiply(local)
  }
  /** Bends a limb so that its end reaches `target`, with the middle joint pointing along `pole`. Returns the lower bone's direction. */
  private reach(upper: number, target: THREE.Vector3, pole: THREE.Vector3, dir: THREE.Vector3, hinge: THREE.Vector3): { d: THREE.Vector3; k: THREE.Vector3 } {
    const s = this.pos[upper]!, a = bind[upper]!.distanceTo(bind[upper + 1]!), b = bind[upper + 1]!.distanceTo(bind[upper + 2]!)
    const to = target.clone().sub(s), len = Math.max(Math.abs(a - b) + 0.02, Math.min((a + b) * 0.9985, to.length()))
    to.normalize()
    const side = perp(pole.clone(), to), c = (a * a + len * len - b * b) / (2 * a * len), n = Math.sqrt(Math.max(0, 1 - c * c))
    const mid = s.clone().addScaledVector(to, a * c).addScaledVector(side, a * n), end = s.clone().addScaledVector(to, len)
    const d1 = mid.clone().sub(s).normalize(), d2 = end.clone().sub(mid).normalize()
    align(dir, hinge, d1, perp(side.clone(), d1), this.rot[upper]!)
    const k = perp(side.clone(), d2)
    align(dir, hinge, d2, k, this.rot[upper + 1]!)
    this.pos[upper + 1]!.copy(mid)
    this.pos[upper + 2]!.copy(end)
    return { d: d2, k }
  }

  solve(p: Pose, o: ClipOptions): void {
    const { pos, rot } = this, B = BONE
    pos[B.pelvis]!.copy(bind[B.pelvis]!).add(v().set(...p.at))
    rot[B.pelvis]!.copy(euler(p.pitch, p.yaw, p.roll))
    this.joint(B.spine, B.pelvis, euler(p.bend * 0.45, p.twist * 0.4, p.side * 0.5))
    this.joint(B.chest, B.spine, euler(p.bend * 0.55, p.twist * 0.6, p.side * 0.5))
    this.joint(B.neck, B.chest, euler(p.nod * 0.45, p.look * 0.45, p.tilt * 0.5))
    this.joint(B.head, B.neck, euler(p.nod * 0.55, p.look * 0.55, p.tilt * 0.5))
    const down = v().set(0, -1, 0), fwd = v().set(0, 0, 1)
    for (const s of [1, -1] as const) {
      const thigh = s > 0 ? B.thighL : B.thighR, f = s > 0 ? p.fl : p.fr, pitch = s > 0 ? p.pl : p.pr, turn = s > 0 ? p.tl : p.tr, splay = s > 0 ? p.kl : p.kr
      pos[thigh]!.copy(bind[thigh]!).sub(bind[0]!).applyQuaternion(rot[0]!).add(pos[0]!)
      const goal = v().set(...f), sp = Math.sin(pitch), cp = Math.cos(pitch)
      // A planted foot rolls over its ball or heel; the ankle rises to match.
      if (pitch < 1.3 && pitch > -1) { goal.y += 0.085 * cp + (sp > 0 ? 0.135 : -0.045) * sp; goal.z += -0.028 + (sp > 0 ? 0.135 * (1 - cp) + 0.085 * sp : 0.085 * sp) }
      this.reach(thigh, goal, v().set(s * Math.sin(splay), 0, Math.cos(splay)).applyQuaternion(rot[0]!), down, fwd)
      rot[thigh + 2]!.copy(euler(pitch, s * turn + p.yaw, 0))
    }
    const chest = (x: V3): THREE.Vector3 => o.hands === 'root' ? v().set(...x) : v().set(...x).sub(bind[B.chest]!).applyQuaternion(rot[B.chest]!).add(pos[B.chest]!)
    const axis = v().set(...p.ga).normalize()
    if (o.hands !== 'root') axis.applyQuaternion(rot[B.chest]!)
    const grip = chest(p.gp)
    this.arm(-1, p, chest(p.hr), o.pole ? { at: grip, axis } : null)
    this.arm(1, p, chest(p.hl), o.pole === 'both' ? { at: grip.clone().addScaledVector(axis, p.gd), axis } : null)
    // Props: the frame is thumb = +Y, fingers = +Z unless the clip says otherwise.
    if (o.pole) {
      // Shafts swing in the plane in front of the body, so the striking side stays turned toward the ground.
      const x = perp(v().set(1, 0, 0), axis)
      pos[B.propR]!.copy(grip)
      rot[B.propR]!.setFromRotationMatrix(m1.makeBasis(x, axis, v().crossVectors(x, axis)))
    } else this.held(B.handR, B.propR, -1)
    this.held(B.handL, B.propL, 1)
    const up = v().set(...p.lu).normalize()
    if (o.left === 'up') this.frame(rot[B.propL]!, up, v().set(0, 0, 1))
    if (o.left === 'pose') { pos[B.propL]!.copy(chest(p.lo)); this.frame(rot[B.propL]!, up, v().set(0, 0, 1)) }
    if (o.left === 'head') { pos[B.propL]!.set(0, 1.757, -0.012).sub(bind[B.head]!).applyQuaternion(rot[B.head]!).add(pos[B.head]!); this.frame(rot[B.propL]!, up, v().set(0, 0, 1)) }
  }
  private frame(out: Q, y: THREE.Vector3, forward: THREE.Vector3): void {
    const z = perp(forward, y)
    out.setFromRotationMatrix(m1.makeBasis(v().crossVectors(y, z), y, z))
  }
  private held(hand: number, prop: number, s: 1 | -1): void {
    const f = v().set(s, 0, 0).applyQuaternion(this.rot[hand]!), t = v().set(0, 0, 1).applyQuaternion(this.rot[hand]!), u = v().set(0, 1, 0).applyQuaternion(this.rot[hand]!)
    this.pos[prop]!.copy(this.pos[hand]!).addScaledVector(f, 0.084).addScaledVector(u, -0.032)
    this.frame(this.rot[prop]!, t, f)
  }
  private arm(s: 1 | -1, p: Pose, target: THREE.Vector3, pole: { at: THREE.Vector3; axis: THREE.Vector3 } | null): void {
    const { pos, rot } = this, l = s > 0, arm = l ? BONE.armL : BONE.armR, hand = arm + 2, qc = rot[BONE.chest]!
    const swing = l ? p.el : p.er, twist = l ? p.wl : p.wr, flex = l ? p.bl : p.br, curl = pole ? 1 : l ? p.gl : p.gr
    const shoulder = bind[arm]!.clone().sub(bind[BONE.chest]!)
    pos[arm]!.copy(shoulder).applyQuaternion(qc).add(pos[BONE.chest]!)
    // The collarbone lifts and follows an arm that reaches up or across.
    const goal = pole ? pole.at.clone() : target, rel = goal.clone().sub(pos[arm]!), upDir = v().set(0, 1, 0).applyQuaternion(qc)
    const lift = Math.max(0, Math.min(1, (rel.dot(upDir) + 0.05) / 0.45)), fwdDir = v().set(0, 0, 1).applyQuaternion(qc), ahead = Math.max(0, Math.min(1, rel.dot(fwdDir) / 0.5))
    pos[arm]!.addScaledVector(upDir, 0.05 * lift).addScaledVector(fwdDir, 0.028 * ahead).addScaledVector(v().set(-s, 0, 0).applyQuaternion(qc), 0.03 * lift)
    const elbow = v().set(s * (0.3 + swing), -0.55, -0.75).applyQuaternion(qc), dir = v().set(s, 0, 0), hinge = v().set(0, 0, -1)
    const f = v(), t = v(), u = v()
    if (pole) {
      f.copy(rel)
      for (let i = 0; i < 4; i++) {
        perp(f, pole.axis)
        t.copy(pole.axis)
        u.crossVectors(t, f).multiplyScalar(s)
        this.reach(arm, goal.clone().addScaledVector(f, -0.084).addScaledVector(u, 0.032), elbow, dir, hinge)
        // The hand continues the forearm as far as the shaft allows.
        f.copy(pos[hand]!).sub(pos[arm + 1]!).normalize()
      }
      perp(f, pole.axis)
      u.crossVectors(t, f).multiplyScalar(s)
    } else {
      const r = this.reach(arm, goal, elbow, dir, hinge)
      f.copy(r.d)
      t.copy(r.k).negate().applyAxisAngle(f, s * twist)
      f.applyAxisAngle(t, -s * flex)
    }
    align(dir, v().set(0, 0, 1), f, t, rot[hand]!)
    // Half of the wrist's turn is taken by the forearm, as in life.
    const d2 = pos[hand]!.clone().sub(pos[arm + 1]!).normalize(), half = perp(t.clone(), d2).add(v().set(0, 0, 1).applyQuaternion(rot[arm + 1]!))
    if (half.lengthSq() > 0.05) align(dir, v().set(0, 0, 1), d2, perp(half, d2), rot[arm + 1]!)
    const bendBy = (a: number): Q => new THREE.Quaternion().setFromAxisAngle(v().set(0, 0, 1), -s * a)
    this.joint(arm + 3, arm + 2, bendBy(curl * 1.15))
    this.joint(arm + 4, arm + 3, bendBy(curl * 1.45))
  }

  /** Writes three rows (3x4 matrix) per bone. */
  write(out: Float32Array, offset: number, rowStride: number): void {
    for (let b = 0; b < BONES.length; b++) {
      const e = m1.makeRotationFromQuaternion(this.rot[b]!).elements, j = bind[b]!, p = this.pos[b]!
      for (let r = 0; r < 3; r++) {
        const x = e[r]!, y = e[r + 4]!, z = e[r + 8]!, o = offset + (b * 3 + r) * rowStride
        out[o] = x; out[o + 1] = y; out[o + 2] = z
        out[o + 3] = p.getComponent(r) - (x * j.x + y * j.y + z * j.z)
      }
    }
  }
}
