import * as THREE from 'three'
import type { World } from '../../sim/types.ts'
import type { SceneLayer, ViewContext } from './types.ts'
import { createAtmosphere } from './globe/skyAtmosphere.ts'
import { createClouds } from './globe/skyClouds.ts'
import { createHeavens } from './globe/skyHeavens.ts'
import { bakeNoise } from './globe/skyNoise.ts'
import { bakeColumns, createSkyUniforms, setAir, SUN_POWER } from './globe/skyScatter.ts'
import { createSystems } from './globe/skySystems.ts'
import { createWeatherMap } from './globe/skyWeather.ts'

const NOISE_SEED = 0x5ca1e
/** Camera height above the surface, in planet radii, where clouds have gone and where they are whole. */
const CLEAR = 0.12, FULL = 1.8
const TIERS = { low: { steps: 5, rich: false, noise: 32, stars: 2400 }, medium: { steps: 7, rich: true, noise: 48, stars: 4500 }, high: { steps: 9, rich: true, noise: 64, stars: 6500 } } as const

/**
 * The sky around the globe: scattering air, clouds from each cell's real rain and moisture, cyclones, ash and smoke at
 * real hazards, sun, moon and stars. It also lights the scene. Expects the planet at the origin with radius 1.
 */
export function createGlobeSky(): SceneLayer {
  const uniforms = createSkyUniforms()
  const air = createAtmosphere(uniforms), clouds = createClouds(uniforms), systems = createSystems(uniforms), heavens = createHeavens(uniforms), weather = createWeatherMap()
  const light = new THREE.DirectionalLight(0xffffff, SUN_POWER), fill = new THREE.AmbientLight(0x8ba3c7, 0.035)
  light.name = 'sky:sunlight'
  uniforms.uWeather.value = weather.texture
  const root = new THREE.Group()
  root.name = 'globeSky'
  root.add(air.mesh, clouds.mesh, systems.mesh, ...heavens.objects, light, light.target, fill)

  let parent: THREE.Scene | null = null, camera: THREE.PerspectiveCamera | null = null
  let quality: ViewContext['quality'] | null = null, world: World | null = null, rev = -1, radius = 0, dimming = 1, veil = 1

  function setQuality(q: ViewContext['quality']): void {
    if (q === quality) return
    quality = q
    const tier = TIERS[q]
    air.setSteps(tier.steps)
    clouds.setRich(tier.rich)
    if (uniforms.uNoise.value?.image.width !== tier.noise) {
      uniforms.uNoise.value?.dispose()
      uniforms.uNoise.value = bakeNoise(NOISE_SEED, tier.noise)
    }
    if (world) heavens.setSeed(world.meta.seedHash, tier.stars)
  }

  return {
    name: 'globeSky',
    init(scene, cam, ctx) {
      parent = scene
      camera = cam
      scene.add(root)
      setQuality(ctx.quality)
    },
    setWorld(next, nextRev) {
      if (next === world && nextRev === rev) return
      const sudden = !world || world.meta.id !== next.meta.id || world.planet.grid !== next.planet.grid
      world = next
      rev = nextRev
      if (next.planet.radiusKm !== radius) {
        radius = next.planet.radiusKm
        uniforms.uColumn.value?.dispose()
        uniforms.uColumn.value = bakeColumns(radius)
      }
      setAir(uniforms, radius, next.climate.aerosol)
      // Volcanic haze also keeps some sunlight from arriving; one W/m2 is about 0.4 percent.
      dimming = Math.max(0.7, 1 - next.climate.aerosol * 0.012)
      weather.setWorld(next)
      systems.setWorld(next, sudden)
      if (quality) heavens.setSeed(next.meta.seedHash, TIERS[quality].stars)
    },
    update(dt, ctx, state) {
      if (!camera || !world) return
      setQuality(ctx.quality)
      const u = uniforms
      u.uTime.value = ctx.time
      u.uSun.value.copy(ctx.sun).normalize()
      u.uSunLight.value.copy(ctx.sunColor).multiplyScalar(SUN_POWER * dimming)
      light.color.copy(ctx.sunColor)
      light.intensity = SUN_POWER * dimming
      light.position.copy(u.uSun.value).multiplyScalar(20)
      const near = Math.min(1, Math.max(0, (camera.position.length() - 1 - CLEAR) / (FULL - CLEAR)))
      // A climate map laid over the ground has to be read through the clouds, so they step back for it.
      const goal = state.overlays.climate === 'none' ? 1 : 0.22
      veil += (goal - veil) * (ctx.reducedMotion ? 1 : 1 - Math.exp(-dt * 3))
      u.uClouds.value = near * (2 - near) * veil
      u.uPlumes.value = (0.45 + 0.55 * near) * (0.35 + 0.65 * veil)
      weather.update(dt)
      systems.update(dt)
      heavens.update(ctx.time, ctx.seasonPhase, ctx.renderer)
    },
    dispose() {
      parent?.remove(root)
      air.dispose(); clouds.dispose(); systems.dispose(); heavens.dispose(); weather.dispose(); light.dispose()
      uniforms.uNoise.value?.dispose(); uniforms.uColumn.value?.dispose()
      world = null; camera = null
    },
  }
}
