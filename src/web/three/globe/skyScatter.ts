/** Air of the planet: scattering coefficients in planet radii, the column table and the GLSL that reads it. */
import * as THREE from 'three'

/** Sunlight outside the air, matched to the directional light the sky adds to the scene. */
export const SUN_POWER = 3
/** Cloud deck, in planet radii. High enough to clear exaggerated hills, low enough to hug the ground. */
export const CLOUD_RADIUS = 1.015

const TOP_KM = 100, RAYLEIGH_KM = 8.4, MIE_KM = 1.7, OZONE_KM = 25, OZONE_HALF_KM = 15
/** Per metre at sea level for red, green and blue. The world is far smaller than Earth, so its air is made a little denser to keep a true sunset. */
const DENSITY = 1.15
const RAYLEIGH = [5.802e-6, 13.558e-6, 33.1e-6], OZONE = [0.65e-6, 1.881e-6, 0.085e-6], MIE = 2.6e-6

/** Shared by reference between every sky material; written once per frame. */
export function createSkyUniforms() {
  return {
    uTime: { value: 0 }, uSun: { value: new THREE.Vector3(1, 0, 0) }, uSunLight: { value: new THREE.Color(SUN_POWER, SUN_POWER, SUN_POWER) },
    uNoise: { value: null as THREE.Data3DTexture | null }, uWeather: { value: null as THREE.CubeTexture | null }, uColumn: { value: null as THREE.DataTexture | null },
    /** Top of the air, then the scale heights of gas and haze, then ozone centre, all in planet radii. */
    uAir: { value: new THREE.Vector4(0.08, 0.007, 0.0014, 0.02) }, uOzoneHalf: { value: 0.0125 },
    uRayleigh: { value: new THREE.Vector3() }, uOzone: { value: new THREE.Vector3() },
    /** Scattering and extinction of haze; volcanic aerosol raises both and removes more blue. */
    uMie: { value: new THREE.Vector3() }, uMieExt: { value: new THREE.Vector3() },
    /** Cloud and plume opacity from camera height: 0 = clear view of the ground. */
    uClouds: { value: 1 }, uPlumes: { value: 1 },
  }
}
export type SkyUniforms = ReturnType<typeof createSkyUniforms>

/** Sets the coefficients for a planet of this radius and this much volcanic dimming (W/m2). */
export function setAir(u: SkyUniforms, radiusKm: number, aerosol: number): void {
  const scale = radiusKm * 1000 * DENSITY, a = Math.min(8, Math.max(0, aerosol))
  u.uAir.value.set(TOP_KM / radiusKm, RAYLEIGH_KM / radiusKm, MIE_KM / radiusKm, OZONE_KM / radiusKm)
  u.uOzoneHalf.value = OZONE_HALF_KM / radiusKm
  u.uRayleigh.value.fromArray(RAYLEIGH).multiplyScalar(scale)
  u.uOzone.value.fromArray(OZONE).multiplyScalar(scale)
  u.uMie.value.set(1 + a * 1.1, 1 + a * 0.85, 1 + a * 0.5).multiplyScalar(MIE * scale)
  u.uMieExt.value.set(1 + a * 0.9, 1 + a * 1.35, 1 + a * 2).multiplyScalar(MIE * scale * 1.11)
}

/**
 * Air between a point and space, for every height and sun angle: r = gas, g = haze, b = ozone, in sea-level planet radii.
 * Rays that dip below the ground keep collecting ever denser air, which gives the shadow edge a soft penumbra.
 */
export function bakeColumns(radiusKm: number): THREE.DataTexture {
  const w = 192, h = 32, steps = 40
  const top = TOP_KM / radiusKm, hr = RAYLEIGH_KM / radiusKm, hm = MIE_KM / radiusKm, oz = OZONE_KM / radiusKm, ow = OZONE_HALF_KM / radiusKm
  const data = new Uint16Array(w * h * 4)
  const half = THREE.DataUtils.toHalfFloat
  for (let j = 0, at = 0; j < h; j++) {
    const v = (j + 0.5) / h, r0 = 1 + top * v * v
    for (let i = 0; i < w; i++, at += 4) {
      const s = ((i + 0.5) / w) * 2 - 1, mu = Math.sign(s) * s * s
      let gas = 4, haze = 4, ozone = 1
      if (mu > -0.7) {
        gas = haze = ozone = 0
        const b = r0 * mu, len = -b + Math.sqrt(b * b - r0 * r0 + (1 + top) ** 2)
        for (let k = 0; k < steps; k++) {
          // Finer steps near the starting point, where most of the air is.
          const x = (k + 0.5) / steps, t = len * x * x, dt = (len * 2 * x) / steps
          const alt = Math.sqrt(r0 * r0 + 2 * b * t + t * t) - 1
          gas += Math.exp(Math.min(-alt / hr, 2.5)) * dt
          haze += Math.exp(Math.min(-alt / hm, 2.5)) * dt
          ozone += Math.max(0, 1 - Math.abs(alt - oz) / ow) * dt
        }
      }
      data[at] = half(gas); data[at + 1] = half(haze); data[at + 2] = half(ozone); data[at + 3] = half(1)
    }
  }
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.HalfFloatType)
  t.minFilter = t.magFilter = THREE.LinearFilter
  t.needsUpdate = true
  return t
}

export const GLSL_AIR = /* glsl */ `
uniform vec3 uSun, uSunLight, uRayleigh, uOzone, uMie, uMieExt; uniform vec4 uAir; uniform float uTime, uOzoneHalf; uniform sampler2D uColumn;
vec3 extinction(vec3 column) { return exp(-(uRayleigh * column.r + uMieExt * column.g + uOzone * column.b)); }
/** Air toward space from height h (planet radii) at angle mu above the local horizontal. */
vec3 columnTo(float h, float mu) { return texture(uColumn, vec2(0.5 + 0.5 * sign(mu) * sqrt(abs(mu)), sqrt(clamp(h / uAir.x, 0.0, 1.0)))).rgb; }
/** Sunlight that survives the air on its way to p. */
vec3 sunAt(vec3 p) { float r = length(p); return uSunLight * extinction(columnTo(r - 1.0, dot(p, uSun) / r)); }`

/** Three's own output steps: they do nothing inside a composer and convert when drawing straight to the screen. */
export const GLSL_OUT = /* glsl */ `
#include <tonemapping_fragment>
#include <colorspace_fragment>`

/** Light already multiplied by its opacity, laid over what is behind it. */
export const PREMULTIPLIED = {
  transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendEquation: THREE.AddEquation,
  blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
} as const satisfies THREE.ShaderMaterialParameters
/** Pure light on top of what is behind it. */
export const ADDITIVE = { transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor } as const satisfies THREE.ShaderMaterialParameters

/** Mesh that wraps the globe or sits at infinity, so it is never culled as a whole. */
export function skyMesh<T extends THREE.Mesh | THREE.Points>(object: T, order: number, name: string): T {
  object.name = name
  object.renderOrder = order
  object.frustumCulled = false
  return object
}
