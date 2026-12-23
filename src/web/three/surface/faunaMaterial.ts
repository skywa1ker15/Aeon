import * as THREE from 'three'

/** Per-animal pose, four texels wide, read by the vertex shader:
 *  0 stride phase (cycles), stride amplitude (rad), gait 0 walk .. 1 trot .. 2 gallop, ground slope to the side
 *  1 neck turn, head turn, tail lift (rad), wing beat amplitude (rad) or swim effort
 *  2 rig kind, seed 0..1, brightness, coat pattern: 0 plain, 1 pied, 2 spotted, 3 striped; + 4 without antlers or mane
 *  3 lying down 0..1 (birds: wings folded), look to the side (rad), wing dihedral, strands per metre (swimmers: 1 / length) */
export const POSE_FLOATS = 16
const TEXELS = 4, ROW = 64

const POSE = /* glsl */`
attribute vec4 aRig;
attribute vec4 aJoint;
attribute vec4 aCoat;
uniform highp sampler2D uPose;
uniform float uPoseTime;
/** Rotates in the vertical plane of the body; positive lifts what lies ahead of the pivot. */
void faunaTurn(inout vec3 p, inout vec3 n, vec2 pivot, float a) {
  float c = cos(a), s = sin(a);
  vec2 d = p.yz - pivot;
  p.yz = pivot + vec2(c * d.x + s * d.y, c * d.y - s * d.x);
  n.yz = vec2(c * n.y + s * n.z, c * n.z - s * n.y);
}
void faunaRoll(inout vec3 p, inout vec3 n, vec2 pivot, float a) {
  float c = cos(a), s = sin(a);
  vec2 d = p.xy - pivot;
  p.xy = pivot + vec2(c * d.x - s * d.y, s * d.x + c * d.y);
  n.xy = vec2(c * n.x - s * n.y, s * n.x + c * n.y);
}
void faunaYaw(inout vec3 p, inout vec3 n, float z0, float a) {
  float c = cos(a), s = sin(a), z = p.z - z0;
  p.xz = vec2(c * p.x + s * z, z0 + c * z - s * p.x);
  n.xz = vec2(c * n.x + s * n.z, c * n.z - s * n.x);
}
vec4 faunaTexel(int id, int k) { return texelFetch(uPose, ivec2((id % ${ROW}) * ${TEXELS} + k, id / ${ROW}), 0); }
void faunaPose(int id, inout vec3 p, inout vec3 n) {
  vec4 g = faunaTexel(id, 0), h = faunaTexel(id, 1), k = faunaTexel(id, 2), r = faunaTexel(id, 3);
  float part = aRig.x, w = aRig.y, t = uPoseTime + k.y * 97.0;
  bool isBird = k.x > 0.5 && k.x < 1.5;
  if (k.x > 3.5 && k.x < 4.5) {
    // Every insect wanders around its own place in the swarm on a different closed path.
    float q = aRig.w * 6.2831, v = 0.7 + aRig.w;
    vec3 off = vec3(sin(t * 1.9 * v + q * 3.0) + 0.5 * sin(t * 5.3 + q * 7.0), 0.7 * sin(t * 2.3 * v + q * 5.0) + 0.35 * sin(t * 7.1 + q), cos(t * 1.7 * v + q * 2.0) + 0.5 * sin(t * 4.7 + q * 11.0)) * 0.22;
    float yaw = t * 0.8 * v + q, beat = sin(t * 42.0 + q * 9.0) * 0.8;
    vec3 c = vec3(aRig.y * cos(beat), abs(aRig.y) * sin(beat), aRig.z);
    p = p + off + vec3(cos(yaw) * c.x + sin(yaw) * c.z, c.y, cos(yaw) * c.z - sin(yaw) * c.x);
    return;
  }
  if (k.x > 1.5 && k.x < 3.5) {
    // Swimmers pass a wave down the body: sideways in fish, up and down in whales.
    float e = smoothstep(0.35, -0.5, p.z * r.w) * h.w, a = sin(g.x * 6.2831 + p.z * r.w * 5.0);
    if (k.x < 2.5) p.x += a * e / r.w; else p.y += a * e / r.w;
    return;
  }
  if (part > 0.5 && part < 1.5) {
    vec2 poll = aJoint.zw;
    float c = cos(h.x), s = sin(h.x);
    vec2 d = poll - aJoint.xy;
    poll = aJoint.xy + vec2(c * d.x + s * d.y, c * d.y - s * d.x);
    float chew = 0.02 * sin(t * 7.0) * step(h.x, -0.2);
    if (aRig.z > 8.0 && k.w > 3.5) p = vec3(0.0, aJoint.zw);
    // Ears flick now and then.
    else if (abs(aRig.z) > 0.0 && aRig.z < 8.0) p.z -= abs(aRig.z) * 0.12 * (p.y - aJoint.z) * step(0.96, sin(t * 0.9 + sign(aRig.z))) * sin(t * 30.0);
    faunaTurn(p, n, aJoint.xy, h.x * w);
    faunaTurn(p, n, poll, (h.y + chew) * aRig.w);
    faunaYaw(p, n, aJoint.y, r.y * w);
  } else if (part > 1.5 && part < 2.5) {
    float leg = aRig.z, front = mod(leg, 2.0), right = step(1.5, leg);
    float walk = front < 0.5 ? right * 0.5 : 0.25 + right * 0.5;
    float trot = abs(front - right) > 0.5 ? 0.5 : right;
    float run = front < 0.5 ? right * 0.12 : 0.46 + right * 0.12;
    float gait = g.z, cyc = fract(g.x + (gait < 1.0 ? mix(walk, trot, gait) : mix(trot, run, gait - 1.0)));
    float duty = gait < 1.0 ? mix(0.63, 0.46, gait) : mix(0.46, 0.3, gait - 1.0);
    float s = cyc < duty ? 1.0 - 2.0 * cyc / duty : -cos(3.14159 * (cyc - duty) / (1.0 - duty));
    float lift = cyc < duty ? 0.0 : sin(3.14159 * (cyc - duty) / (1.0 - duty));
    float hip = g.y * s, knee = -lift * g.y * (front < 0.5 ? 1.7 : 2.3);
    if (isBird) {
      // In flight the legs trail under the tail.
      hip += (1.0 - r.x) * -1.5 + 0.12; knee += (1.0 - r.x) * 0.25 - 0.2;
    } else {
      hip += r.x * (front < 0.5 ? 1.12 : 1.3); knee += -r.x * (front < 0.5 ? 2.35 : 2.6);
    }
    faunaTurn(p, n, aJoint.zw, knee * aRig.w);
    faunaTurn(p, n, aJoint.xy, hip * w);
    p.y += g.w * p.x * w;
  } else if (part > 2.5 && part < 3.5) {
    faunaTurn(p, n, aJoint.xy, -h.z * w);
    float swing = k.x > 4.5 ? 0.35 * sin(g.x * 6.2831 - w * 3.0) * min(1.0, g.y * 3.0) : 0.22 * sin(t * 1.7 - w * 1.6) + 0.35 * step(0.8, sin(t * 0.31)) * sin(t * 6.0 - w * 2.0);
    faunaYaw(p, n, aJoint.y, swing * w);
  } else if (part > 3.5) {
    float side = aRig.z, beat = g.x * 6.2831;
    // Outer wing lags the shoulder and folds on the way up.
    float a = (h.w * sin(beat) + r.z) * min(1.0, w * 4.0) , outer = max(0.0, w - 0.38) * (h.w * 1.15 * sin(beat - 1.0) - r.z * 0.7);
    float tuck = r.x, reach = max(0.0, abs(p.x) - aJoint.x) / aJoint.z, bl = aJoint.x * 11.1;
    p.z -= max(0.0, cos(beat)) * h.w * 0.22 * w * w * aJoint.z * (1.0 - tuck);
    // Folded: the span lies back along the flank and the chord hangs down it.
    vec3 folded = vec3(side * aJoint.x * 1.78 * (1.0 - 0.62 * reach) * (1.0 - 0.75 * aRig.w), aJoint.y + 0.035 * bl - (aJoint.w + 0.1 * bl - p.z) * 0.38 * (1.0 - 0.4 * reach), aJoint.w - reach * 0.6 * bl - (aJoint.w + 0.1 * bl - p.z) * 0.12);
    faunaRoll(p, n, vec2(side * aJoint.x, aJoint.y), side * (a + outer));
    p = mix(p, folded, tuck);
    n = normalize(mix(n, vec3(side * 0.9, 0.45, 0.0), tuck * 0.9));
  } else {
    // Quiet breathing.
    p.x *= 1.0 + 0.014 * sin(t * 1.6);
  }
  // Standing birds hold the body up at an angle.
  if (isBird && !(part > 1.5 && part < 2.5)) faunaTurn(p, n, vec2(0.0), r.x * 0.42);
  if (k.x > 4.5) {
    // Sprawling walkers swing the whole spine.
    p.x += sin(g.x * 6.2831 + p.z * r.w * 0.03) * min(1.0, g.y * 3.0) * 5.0 / r.w;
  }
}
`

const COAT = /* glsl */`
varying vec4 vCoat;
varying vec3 vRest;
varying vec4 vBeast;
float faunaHash(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
float faunaNoise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(faunaHash(i), faunaHash(i + vec3(1, 0, 0)), f.x), mix(faunaHash(i + vec3(0, 1, 0)), faunaHash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(faunaHash(i + vec3(0, 0, 1)), faunaHash(i + vec3(1, 0, 1)), f.x), mix(faunaHash(i + vec3(0, 1, 1)), faunaHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
`

export interface FaunaMaterial {
  material: THREE.MeshStandardMaterial
  depth: THREE.MeshDepthMaterial
  /** POSE_FLOATS per instance; call `flush` after writing. */
  pose: Float32Array
  flush(time: number): void
  dispose(): void
}

/** One material for every animal. Shape comes from the merged geometry, motion from the pose texture. */
export function createFaunaMaterial(capacity: number): FaunaMaterial {
  const rows = Math.ceil(capacity / ROW), pose = new Float32Array(ROW * TEXELS * 4 * rows)
  const tex = new THREE.DataTexture(pose, ROW * TEXELS, rows, THREE.RGBAFormat, THREE.FloatType)
  tex.needsUpdate = true
  const uPose = { value: tex }, uPoseTime = { value: 0 }
  const material = new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0 })
  material.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { uPose, uPoseTime })
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\n${POSE}\nvarying vec4 vCoat;\nvarying vec3 vRest;\nvarying vec4 vBeast;`)
      .replace('#include <beginnormal_vertex>', /* glsl */`
        int beast = int(getIndirectIndex(gl_DrawID) + 0.5);
        vec3 objectNormal = normal, posed = position;
        faunaPose(beast, posed, objectNormal);
        vec4 look = faunaTexel(beast, 2);
        vCoat = aCoat; vRest = position;
        vBeast = vec4(look.x, look.y + (aRig.x > 1.5 && aRig.x < 3.5 ? 10.0 : 0.0), look.z, mod(look.w, 4.0));
        vRest *= look.x > 3.5 && look.x < 4.5 ? 0.0 : faunaTexel(beast, 3).w * (look.x > 1.5 && look.x < 3.5 ? 40.0 : 1.0);`)
      .replace('#include <begin_vertex>', 'vec3 transformed = posed;')
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\n${COAT}`)
      .replace('#include <color_fragment>', /* glsl */`
        bool swims = vBeast.x > 1.5 && vBeast.x < 3.5, scaly = vBeast.x > 4.5, feathered = vBeast.x > 0.5 && vBeast.x < 1.5, onLeg = vBeast.y > 5.0;
        float gloss = vCoat.a, seed = fract(vBeast.y);
        // Strands lie along the body, and down the legs. They fade out before they would shimmer.
        vec3 lie = onLeg ? vec3(1.0, 0.16, 1.0) : feathered ? vec3(1.3, 0.9, 0.55) : scaly || swims ? vec3(1.0) : vec3(1.0, 0.75, 0.15);
        vec3 q = vRest * lie * 2.4;
        float px = length(fwidth(q)), fine = 1.0 - smoothstep(0.25, 0.8, px);
        float strand = fine > 0.0 ? mix(0.5, faunaNoise(q) * 0.62 + faunaNoise(q * 2.3 + 7.0) * 0.38, fine) : 0.5;
        float mottle = faunaNoise(vRest * 0.16 + seed * 41.0);
        float soft = swims ? 0.0 : 1.0 - smoothstep(0.2, 0.42, gloss);
        vec3 coat = vCoat.rgb * vCoat.rgb;
        if (vBeast.w > 0.5 && vBeast.w < 1.5) {
          // Pied coats appear only in kept animals.
          coat = mix(coat, vec3(0.62, 0.56, 0.47), smoothstep(0.54, 0.6, faunaNoise(vRest * 0.06 + seed * 71.0)) * soft * 0.9);
        } else if (vBeast.w > 1.5) {
          vec3 c = vRest * (vBeast.w < 2.5 ? 0.42 : 0.16), i = floor(c), f = fract(c) - 0.5;
          vec3 j = vec3(faunaHash(i), faunaHash(i + 17.0), faunaHash(i + 31.0)) - 0.5;
          float mark = vBeast.w < 2.5 ? 1.0 - smoothstep(0.0, 0.1, length(f - j * 0.45) + 0.08 * faunaNoise(vRest * 1.3) - 0.14 - 0.16 * faunaHash(i + 5.0)) : smoothstep(0.35, 0.6, sin(c.z * 5.0 + faunaNoise(c * 1.4) * 5.0));
          // Marks fade on the pale underside.
          coat = mix(coat, coat * 0.13, mark * soft * (1.0 - smoothstep(0.25, 0.5, coat.b)) * 0.85);
        }
        coat *= vBeast.z * mix(1.0, 0.72 + 0.56 * strand, soft) * mix(1.0, 0.86 + 0.28 * mottle, soft);
        diffuseColor.rgb = coat;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(roughness, 0.12, gloss);')
      .replace('#include <normal_fragment_maps>', /* glsl */`
        {
          // Relief of the strands from screen-space derivatives.
          float relief = (scaly ? 0.4 : 0.2) * (swims ? 0.0 : 1.0 - smoothstep(0.35, 0.6, gloss)) * fine;
          if (relief > 0.0) {
            vec3 sx = dFdx(vViewPosition), sy = dFdy(vViewPosition), r1 = cross(sy, normal), r2 = cross(normal, sx);
            float det = dot(sx, r1), strandWidth = 1.0 / max(length(dFdx(q)) / length(sx), length(dFdy(q)) / length(sy));
            normal = normalize(abs(det) * normal + sign(det) * (dFdx(strand) * r1 + dFdy(strand) * r2) * strandWidth * relief);
          }
        }`)
      .replace('#include <lights_fragment_end>', /* glsl */`#include <lights_fragment_end>
        {
          // Hair tips catch light at the outline.
          float edge = pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 3.0) * soft;
          reflectedLight.directDiffuse *= 1.0 + 0.9 * edge;
          reflectedLight.indirectDiffuse *= 1.0 + 0.5 * edge;
        }`)
  }
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
  depth.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { uPose, uPoseTime })
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\n${POSE}`)
      .replace('#include <begin_vertex>', 'vec3 transformed = position, posedNormal = normal;\nfaunaPose(int(getIndirectIndex(gl_DrawID) + 0.5), transformed, posedNormal);')
  }
  return {
    material, depth, pose,
    flush(time) { uPoseTime.value = time; tex.needsUpdate = true },
    dispose() { material.dispose(); depth.dispose(); tex.dispose() },
  }
}
