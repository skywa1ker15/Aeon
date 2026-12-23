import * as THREE from 'three'

/**
 * Sky colour from first principles: single scattering by air and haze, ozone absorption and an isotropic
 * estimate of multiple scattering, integrated once for every (azimuth, view elevation, sun elevation).
 * The dome shader and the processor read the same table, so fog, fill light and sky always agree.
 */
const GROUND = 6360, TOP = 6460, EYE = 0.3
const RAY = [5.802e-3, 13.558e-3, 33.1e-3] as const
const OZONE = [0.65e-3, 1.881e-3, 0.085e-3] as const
const MIE = 3.996e-3, MIE_EXT = 4.44e-3
/** Table size: relative azimuth, view elevation, sun elevation. */
const NA = 12, NV = 30, NS = 44
/** Signed square root of the lowest sun elevation (20 degrees below the horizon) over 90 degrees. */
const SMIN = -Math.sqrt(20 / 90)
const HALF_PI = Math.PI / 2

const airAt = (h: number): number => Math.exp(-h / 8)
const hazeAt = (h: number): number => Math.exp(-h / 1.2)
const ozoneAt = (h: number): number => Math.max(0, 1 - Math.abs(h - 25) / 15)
const toTop = (r: number, mu: number): number => -r * mu + Math.sqrt(Math.max(0, r * r * (mu * mu - 1) + TOP * TOP))

// ───────── transmittance from (height, zenith cosine) to space
const TH = 24, TM = 96
let trans: Float32Array | null = null
function bakeTransmittance(): Float32Array {
  const out = new Float32Array(TH * TM * 3)
  for (let i = 0; i < TH; i++) {
    const r = GROUND + 100 * (i / (TH - 1)) ** 2, low = -Math.sqrt(Math.max(0, 1 - (GROUND / r) ** 2))
    for (let j = 0; j < TM; j++) {
      const mu = low + (1 - low) * (j / (TM - 1)) ** 2, len = toTop(r, mu), dt = len / 40
      let a = 0, m = 0, o = 0
      for (let k = 0; k < 40; k++) {
        const t = (k + 0.5) * dt, h = Math.max(0, Math.sqrt(r * r + t * t + 2 * r * mu * t) - GROUND)
        a += airAt(h) * dt; m += hazeAt(h) * dt; o += ozoneAt(h) * dt
      }
      for (let c = 0; c < 3; c++) out[(i * TM + j) * 3 + c] = Math.exp(-(RAY[c]! * a + MIE_EXT * m + OZONE[c]! * o))
    }
  }
  return out
}
/** Sunlight that survives from space to radius `r`, zero in the planet's shadow. */
function transmittance(r: number, mu: number, out: Float64Array): void {
  const table = (trans ??= bakeTransmittance())
  const low = -Math.sqrt(Math.max(0, 1 - (GROUND / r) ** 2))
  const edge = Math.min(1, Math.max(0, (mu - low + 0.006) / 0.012))
  if (edge === 0) { out[0] = out[1] = out[2] = 0; return }
  const y = Math.sqrt(Math.min(1, Math.max(0, r - GROUND) / 100)) * (TH - 1), x = Math.sqrt(Math.min(1, Math.max(0, (mu - low) / (1 - low)))) * (TM - 1)
  const i = Math.min(TH - 2, Math.floor(y)), j = Math.min(TM - 2, Math.floor(x)), fy = y - i, fx = x - j, soft = edge * edge * (3 - 2 * edge)
  for (let c = 0; c < 3; c++) {
    const p = (i * TM + j) * 3 + c, q = p + TM * 3
    out[c] = soft * ((table[p]! * (1 - fx) + table[p + 3]! * fx) * (1 - fy) + (table[q]! * (1 - fx) + table[q + 3]! * fx) * fy)
  }
}

// ───────── light that has bounced more than once, by (height, sun zenith cosine)
const MH = 8, MS = 40
function bakeMultiple(): Float32Array {
  const out = new Float32Array(MH * MS * 3), sun = new Float64Array(3)
  for (let i = 0; i < MH; i++) for (let j = 0; j < MS; j++) {
    const r0 = GROUND + 0.05 + 60 * (i / (MH - 1)) ** 2, mu = -0.35 + (1.35 * j) / (MS - 1), sx = Math.sqrt(1 - mu * mu)
    const light = [0, 0, 0], back = [0, 0, 0]
    for (let a = 0; a < 6; a++) for (let b = 0; b < 4; b++) {
      const dy = -1 + (2 * (a + 0.5)) / 6, dh = Math.sqrt(1 - dy * dy), dx = dh * Math.cos(((b + 0.5) * Math.PI) / 4)
      const disc = r0 * r0 * (dy * dy - 1) + GROUND * GROUND, hit = dy < 0 && disc > 0
      const len = hit ? -r0 * dy - Math.sqrt(disc) : toTop(r0, dy), dt = len / 12, tau = [0, 0, 0]
      for (let k = 0; k < 12; k++) {
        const t = (k + 0.5) * dt, x = dx * t, y = r0 + dy * t, r = Math.sqrt(x * x + y * y + (dh * dh - dx * dx) * t * t), h = Math.max(0, r - GROUND)
        const air = airAt(h), haze = hazeAt(h), oz = ozoneAt(h)
        transmittance(r, (x * sx + y * mu) / r, sun)
        for (let c = 0; c < 3; c++) {
          const s = RAY[c]! * air + MIE * haze, e = (RAY[c]! * air + MIE_EXT * haze + OZONE[c]! * oz) * dt, v = Math.exp(-tau[c]! - e / 2)
          light[c]! += (v * s * sun[c]! * dt) / (4 * Math.PI); back[c]! += v * s * dt; tau[c]! += e
        }
      }
      if (hit) {
        transmittance(GROUND, mu, sun)
        for (let c = 0; c < 3; c++) light[c]! += (Math.exp(-tau[c]!) * 0.2 * Math.max(0, mu) * sun[c]!) / Math.PI
      }
    }
    for (let c = 0; c < 3; c++) out[(i * MS + j) * 3 + c] = light[c]! / 24 / (1 - Math.min(0.95, back[c]! / 24))
  }
  return out
}

// ───────── the sky itself
interface Tables { air: Float32Array; haze: Float32Array }
let tables: Tables | null = null
function bakeSky(): Tables {
  const air = new Float32Array(NA * NV * NS * 3), haze = new Float32Array(NA * NV * NS * 3)
  const multi = bakeMultiple(), sun = new Float64Array(3), STEPS = 20, r0 = GROUND + EYE
  let at = 0
  for (let s = 0; s < NS; s++) {
    const f = SMIN + ((1 - SMIN) * s) / (NS - 1), se = Math.sign(f) * f * f * HALF_PI, sy = Math.sin(se), sx = Math.cos(se)
    for (let v = 0; v < NV; v++) {
      const el = (v / (NV - 1)) ** 2 * HALF_PI, dy = Math.sin(el), dh = Math.cos(el), len = toTop(r0, dy)
      for (let a = 0; a < NA; a++, at += 3) {
        const az = (a / (NA - 1)) * Math.PI, dx = dh * Math.cos(az), dz = dh * Math.sin(az)
        let t0 = 0, o0 = 0, o1 = 0, o2 = 0
        for (let k = 1; k <= STEPS; k++) {
          const t1 = len * (k / STEPS) ** 2, dt = t1 - t0, t = (t0 + t1) / 2
          t0 = t1
          const x = dx * t, y = r0 + dy * t, r = Math.sqrt(x * x + y * y + dz * dz * t * t), h = Math.max(0, r - GROUND), mu = (x * sx + y * sy) / r
          const ka = airAt(h), km = hazeAt(h), ko = ozoneAt(h)
          transmittance(r, mu, sun)
          const mj = Math.min(MS - 1.001, Math.max(0, ((mu + 0.35) / 1.35) * (MS - 1))), mi = Math.min(MH - 1.001, Math.sqrt(Math.min(1, h / 60)) * (MH - 1))
          const j = Math.floor(mj), i = Math.floor(mi), fj = mj - j, fi = mi - i
          for (let c = 0; c < 3; c++) {
            const e = (RAY[c]! * ka + MIE_EXT * km + OZONE[c]! * ko) * dt, o = c === 0 ? o0 : c === 1 ? o1 : o2, view = Math.exp(-o - e / 2)
            const p = (i * MS + j) * 3 + c, q = p + MS * 3
            const psi = (multi[p]! * (1 - fj) + multi[p + 3]! * fj) * (1 - fi) + (multi[q]! * (1 - fj) + multi[q + 3]! * fj) * fi
            // The multiple part is stored as if it had the average air phase, so one fetch carries both.
            air[at + c]! += view * dt * (RAY[c]! * ka * sun[c]! + (RAY[c]! * ka + MIE * km) * psi * 4 * Math.PI)
            haze[at + c]! += view * dt * MIE * km * sun[c]!
            if (c === 0) o0 += e; else if (c === 1) o1 += e; else o2 += e
          }
        }
      }
    }
  }
  return { air, haze }
}

function texture(src: Float32Array): THREE.Data3DTexture {
  const n = src.length / 3, data = new Uint16Array(n * 4)
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) data[i * 4 + c] = THREE.DataUtils.toHalfFloat(src[i * 3 + c]!)
  const t = new THREE.Data3DTexture(data, NA, NV, NS)
  t.format = THREE.RGBAFormat
  t.type = THREE.HalfFloatType
  t.minFilter = t.magFilter = THREE.LinearFilter
  t.needsUpdate = true
  return t
}
/** New textures for one scene; the numbers behind them are computed once per page. */
export function skyTextures(): { air: THREE.Data3DTexture; haze: THREE.Data3DTexture } {
  tables ??= bakeSky()
  return { air: texture(tables.air), haze: texture(tables.haze) }
}

/** Radiance of the sky per unit of sunlight. `elev` and `sunElev` in radians, `az` = angle from the sun around the horizon,
 * `haziness` tints the glow of haze around the sun. */
export function skyRadiance(out: THREE.Color, elev: number, az: number, sunElev: number, haziness?: THREE.Color): THREE.Color {
  const { air, haze } = (tables ??= bakeSky())
  const f = Math.sign(sunElev) * Math.sqrt(Math.abs(sunElev) / HALF_PI)
  const z = Math.min(NS - 1.001, Math.max(0, ((f - SMIN) / (1 - SMIN)) * (NS - 1))), y = Math.min(NV - 1.001, Math.sqrt(Math.max(0, elev) / HALF_PI) * (NV - 1)), x = Math.min(NA - 1.001, (Math.abs(az) / Math.PI) * (NA - 1))
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), fx = x - i, fy = y - j, fz = z - k
  const mu = Math.sin(elev) * Math.sin(sunElev) + Math.cos(elev) * Math.cos(sunElev) * Math.cos(az)
  const pa = 0.0596831 * (1 + mu * mu), ph = (0.0162812 * (1 + mu * mu)) / Math.pow(1.64 - 1.6 * mu, 1.5)
  const hr = haziness ? ph * haziness.r : ph, hg = haziness ? ph * haziness.g : ph, hb = haziness ? ph * haziness.b : ph
  let r = 0, g = 0, b = 0
  for (let n = 0; n < 8; n++) {
    const w = (n & 1 ? fx : 1 - fx) * (n & 2 ? fy : 1 - fy) * (n & 4 ? fz : 1 - fz)
    const p = (((k + (n >> 2)) * NV + j + ((n >> 1) & 1)) * NA + i + (n & 1)) * 3
    r += w * (air[p]! * pa + haze[p]! * hr); g += w * (air[p + 1]! * pa + haze[p + 1]! * hg); b += w * (air[p + 2]! * pa + haze[p + 2]! * hb)
  }
  return out.setRGB(r, g, b)
}

const scratch = new Float64Array(3)
/** Share of sunlight that reaches the eye at `height` km for a sun elevation in radians. */
export function sunThroughAir(out: THREE.Color, sunElev: number, height = EYE): THREE.Color {
  transmittance(GROUND + height, Math.sin(sunElev), scratch)
  return out.setRGB(scratch[0]!, scratch[1]!, scratch[2]!)
}

/** GLSL twin of skyRadiance; expects samplers uAir and uHaze, and a tint for the glow of haze around the sun. */
export const SKY_TABLE_GLSL = /* glsl */ `
uniform highp sampler3D uAir;
uniform highp sampler3D uHaze;
uniform vec3 uHazeTint;
vec3 skyRadiance(vec3 d, vec3 l) {
  float el = asin(clamp(d.y, 0., 1.)), sl = asin(clamp(l.y, -1., 1.));
  float f = sign(sl) * sqrt(abs(sl) / ${HALF_PI.toFixed(6)});
  vec2 dh = d.xz / max(length(d.xz), 1e-4), lh = l.xz / max(length(l.xz), 1e-4);
  vec3 at = vec3(acos(clamp(dot(dh, lh), -1., 1.)) / ${Math.PI.toFixed(6)}, sqrt(el / ${HALF_PI.toFixed(6)}), clamp((f - (${SMIN.toFixed(6)})) / ${(1 - SMIN).toFixed(6)}, 0., 1.));
  const vec3 n = vec3(${NA}., ${NV}., ${NS}.);
  at = (at * (n - 1.) + .5) / n;
  float mu = dot(d, l);
  return textureLod(uAir, at, 0.).rgb * .0596831 * (1. + mu * mu) + textureLod(uHaze, at, 0.).rgb * uHazeTint * .0162812 * (1. + mu * mu) / pow(1.64 - 1.6 * mu, 1.5);
}`
