import * as THREE from 'three'
import { SunLight } from 'three/addons/lights/SunLight.js'
import { BIOMES } from '../../sim/constants.ts'
import { hashInts, Rng } from '../../sim/core/rng.ts'
import type { World } from '../../sim/types.ts'
import { lightning } from '../audio/bridge.ts'
import { bakeNoise } from './globe/skyNoise.ts'
import { SkyDome } from './surface/skyDome.ts'
import { SkyFall, type FallState } from './surface/skyFall.ts'
import { AIR, installAir } from './surface/skyFog.ts'
import { SkyPlume } from './surface/skyPlume.ts'
import { skyRadiance, sunThroughAir } from './surface/skyTable.ts'
import type { Place, Quality, SurfaceLayer, ViewContext } from './types.ts'

/** What the sky tells the rest of the scene, at `scene.userData.sky`. Linear colours, updated in place every frame. */
export interface SkyState {
  /** Suggested renderer exposure: 1.12 at noon, more in dim light. Also at `scene.userData.exposure`. */
  exposure: number
  /** 0 by day, 1 when stars are out. Use it to light windows and lamps. */
  night: number
  /** Direction and colour of the one light that casts shadows: sun, moon or a lightning flash. */
  lightDir: THREE.Vector3
  light: THREE.Color
  /** Mean radiance of the sky overhead and of the air at the horizon, for water and wet ground. */
  zenith: THREE.Color
  horizon: THREE.Color
  /** Wind in metres per second, +X east, +Z south. */
  wind: THREE.Vector2
  /** 0..1 while lightning strikes. */
  flash: number
}

// Every fog-aware material compiled from now on gets the layered air.
installAir()

// Moon and starlight are far stronger than in nature, so that a night reads as night and yet shows its shapes at nearly the
// exposure of the day. An eye opened wider instead would turn every lamp and window into a white hole.
const RAD = Math.PI / 180, SUN = 3.7, SKY = 1.35, MOON = 1.1, MOON_SKY = 0.7
/** Light of stars and glowing air on level ground at night, and what the last of dusk adds to it. */
const STARLIGHT = new THREE.Color(0.125, 0.165, 0.27), DUSKLIGHT = new THREE.Color(0.24, 0.26, 0.37)
const SHADOW: Record<Quality, number> = { low: 1024, medium: 1536, high: 2048 }
const { smoothstep, clamp, lerp } = THREE.MathUtils
const KEYS = ['rain', 'snow', 'fog', 'wind', 'cloud', 'storm', 'smoke', 'ash'] as const
/** Elevation, share of the cosine-weighted hemisphere, for summing the light of the sky. */
const DOME_SUM = [[15, 0.25], [42, 0.421], [68, 0.329]] as const

const luma = (c: THREE.Color): number => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
/** Multiplies a colour channel by channel. */
const tint = (c: THREE.Color, r: number, g: number, b: number): THREE.Color => c.setRGB(c.r * r, c.g * g, c.b * b)
/** Keeps brightness, moves toward grey. */
const wash = (c: THREE.Color, k: number): THREE.Color => { const l = luma(c); return c.setRGB(lerp(c.r, l, k), lerp(c.g, l, k), lerp(c.b, l, k)) }

const air = (slot: number, x: number, y: number, z: number, w: number): void => { const i = slot * 4; AIR[i] = x; AIR[i + 1] = y; AIR[i + 2] = z; AIR[i + 3] = w }

/** Sky dome, sun, moon, stars, clouds, fog, rain, snow, lightning, smoke, ash. */
export function createSurfaceSky(): SurfaceLayer {
  const group = new THREE.Group()
  group.name = 'surfaceSky'
  const key = new SunLight(0xffffff, 1), fill = new THREE.HemisphereLight(0xffffff, 0xffffff, 1), fireLight = new THREE.DirectionalLight(0xff7a2c, 0)
  const fog = new THREE.FogExp2(0xffffff, 1e-5)
  const w: ViewContext['weather'] = { rain: 0, snow: 0, fog: 0, wind: 0, cloud: 0, storm: 0, smoke: 0, ash: 0 }
  const sky: SkyState = { exposure: 1, night: 0, lightDir: new THREE.Vector3(0, 1, 0), light: new THREE.Color(), zenith: new THREE.Color(), horizon: new THREE.Color(), wind: new THREE.Vector2(), flash: 0 }
  const fall: FallState = { rain: 0, snow: 0, ash: 0, dust: 0, sparks: 0, windX: 0, windZ: 0, light: new THREE.Color(), dustColor: new THREE.Color(1.1, 0.78, 0.48) }
  // Scratch, reused every frame.
  const c = new THREE.Color(), sunC = new THREE.Color(), moonC = new THREE.Color(), airSky = new THREE.Color(), grey = new THREE.Color(), away = new THREE.Color(), toward = new THREE.Color(), veil = new THREE.Color(), hazeTint = new THREE.Color()
  const moon = new THREE.Vector3(), flashDir = new THREE.Vector3(0, 0.5, 0.86), bolt = { n: -1, at: 0, power: 0, metres: 0, heard: -1 }, turn = new THREE.Matrix4()

  let scene: THREE.Scene | null = null, camera: THREE.PerspectiveCamera | null = null
  let noise: THREE.Data3DTexture | null = null, dome: SkyDome | null = null, falling: SkyFall | null = null, plume: SkyPlume | null = null
  let world: World | null = null, place: Place | null = null, quality: Quality = 'high'
  let snap = true, lastTime = 0, driftX = 0, driftZ = 0, windAngle = 0, base = 0, groundY = 0, arid = 0, seed = 1, reach = 0

  /** Light of the open sky on level ground for a source at `elev`, per unit of its light. */
  function skyLight(out: THREE.Color, elev: number): THREE.Color {
    out.setRGB(0, 0, 0)
    for (const [e, share] of DOME_SUM) for (let a = 0; a < 4; a++) {
      skyRadiance(c, e * RAD, a * 60 * RAD, elev)
      const k = (share * Math.PI * (a === 0 || a === 3 ? 1 : 2)) / 6
      out.r += c.r * k; out.g += c.g * k; out.b += c.b * k
    }
    return out
  }
  /** Radiance just above the horizon at an angle from the sun, moonlit air and night glow included. */
  function horizon(out: THREE.Color, az: number, low: number, sun: number, moonElev: number, night: number): void {
    skyRadiance(out, 2.5 * RAD, az * RAD, low, hazeTint).multiplyScalar(sun)
    out.add(skyRadiance(c, 2.5 * RAD, (180 - az) * RAD, moonElev).multiplyScalar(MOON * night * MOON_SKY))
    out.r += 0.004 * night; out.g += 0.006 * night; out.b += 0.012 * night
  }
  /** Two strokes per strike, at seeded moments; never more than a couple of flashes per second. */
  function strike(time: number, storm: number): number {
    if (storm < 0.15) return 0
    const period = storm > 0.6 ? 6 : 11, n = Math.floor(time / period)
    if (n !== bolt.n) {
      const rng = new Rng(hashInts(seed, n, 77)), a = rng.next() * Math.PI * 2
      bolt.n = n
      bolt.at = (n + rng.range(0.05, 0.75)) * period
      bolt.power = rng.range(0.55, 1)
      flashDir.set(Math.cos(a) * 0.94, 0.34, Math.sin(a) * 0.94)
      dome!.uniforms.uBolt.value.x = Math.floor(rng.next() * 900)
      bolt.metres = rng.range(800, 6000)
    }
    const t = time - bolt.at
    // Whoever plays the sound hears of a stroke once, when its flash begins; the thunder travels after it.
    if (t >= 0 && bolt.heard !== n) { bolt.heard = n; if (t < 1) lightning(bolt.metres) }
    return t < 0 || t > 1.2 ? 0 : (Math.exp(-t * 9) + (t > 0.19 ? 0.8 * Math.exp(-(t - 0.19) * 6) : 0)) * bolt.power
  }
  /** Heights around the settlement decide where mist settles. */
  function readPlace(p: Place): void {
    const x0 = p.layout?.center.x ?? 0, z0 = p.layout?.center.z ?? 0, ys: number[] = []
    for (let i = 0; i < 36; i++) {
      const a = i * 2.399963, r = 25 * i, x = x0 + Math.cos(a) * r, z = z0 + Math.sin(a) * r
      ys.push(Math.max(p.field.heightAt(x, z), p.field.waterAt(x, z)))
    }
    groundY = ys[0]!
    ys.sort((a, b) => a - b)
    base = Math.min(ys[8]!, groundY)
    const planet = p.world.planet, biome = BIOMES[planet.biome[p.cell]!]
    arid = (biome === 'desert' ? 1 : biome === 'shrubland' || biome === 'savanna' ? 0.3 : 0) * (1 - smoothstep(planet.moisture[p.cell]!, 0.15, 0.5))
    seed = hashInts(p.world.meta.seedHash, p.cell)
    // Trade winds blow west, mid-latitude winds blow east.
    const lat = Math.abs(planet.grid.lat[p.cell]!)
    windAngle = (lat < 0.52 || lat > 1.05 ? Math.PI : 0) + new Rng(hashInts(seed, 5)).range(-0.5, 0.5)
  }
  function setQuality(q: Quality): void {
    quality = q
    dome?.setQuality(q)
    key.shadow.mapSize.setScalar(SHADOW[q])
    fireLight.visible = q !== 'low'
    if (world && place) plume?.observe(world, place, q)
  }

  return {
    name: 'surfaceSky',
    init(s, cam, ctx) {
      scene = s
      camera = cam
      quality = ctx.quality
      noise = bakeNoise(0x5cb1e, quality === 'low' ? 32 : 64)
      dome = new SkyDome(noise, quality)
      falling = new SkyFall(0x7a11)
      plume = new SkyPlume(noise)
      key.castShadow = true
      key.shadow.mapSize.setScalar(SHADOW[quality])
      key.shadow.radius = 1.6
      key.shadow.bias = -0.0004
      fireLight.visible = quality !== 'low'
      group.add(key, fill, fireLight, fireLight.target, dome.mesh, falling.group, plume.mesh)
      // Air is not a thing one can point at.
      group.traverse((o) => { o.raycast = () => {} })
      s.add(group)
      s.fog = fog
      s.userData['sky'] = sky
      lastTime = ctx.time
    },
    setWorld(next) {
      world = next
      if (place) plume?.observe(next, place, quality)
    },
    setPlace(next) {
      place = next
      snap = true
      readPlace(next)
      falling?.setField(next.field)
      plume?.observe(world ?? next.world, next, quality)
    },
    update(dt, ctx) {
      if (!scene || !camera || !dome || !falling || !plume) return
      if (ctx.quality !== quality) setQuality(ctx.quality)
      const ease = snap ? 1 : 1 - Math.exp(-dt / 1.6)
      snap = false
      for (const k of KEYS) w[k] += (ctx.weather[k] - w[k]) * ease
      const step = clamp(ctx.time - lastTime, 0, 0.2)
      lastTime = ctx.time

      // ── sun and moon
      const elev = Math.asin(clamp(ctx.sun.y, -1, 1)), deg = elev / RAD
      // Dusk lasts longer than physics allows and the eye adapts to it, so blue hour is worth watching.
      const low = elev < 0 ? elev * 0.45 : elev, adapt = deg > 0 ? 1 + 1.5 * (1 - smoothstep(deg, -4, 24)) / 0.94 : 2.6 * Math.exp(Math.min(-deg, 15) * 0.235)
      const skyAdapt = deg > 0 ? 1 + 0.35 * (1 - smoothstep(deg, 0, 12)) : 1.35 * Math.exp(Math.min(-deg, 15) * 0.27) * (1 - smoothstep(-deg, 7, 17))
      const night = 1 - smoothstep(deg, -11, -4), dusk = smoothstep(deg, -13, -4) * (1 - smoothstep(deg, -1, 7)), warm = 1 - smoothstep(deg, 3, 20), flat = Math.max(1e-3, Math.hypot(ctx.sun.x, ctx.sun.z))
      moon.set(-ctx.sun.x - (0.4 * ctx.sun.z) / flat, 0.42 - ctx.sun.y, -ctx.sun.z + (0.4 * ctx.sun.x) / flat).normalize()
      const moonElev = Math.asin(moon.y), moonE = MOON * night
      const dust = arid * smoothstep(w.wind, 0.35, 0.85), blizzard = w.snow * smoothstep(w.wind, 0.3, 0.85)
      const over = smoothstep(w.cloud, 0.5, 0.95), flash = ctx.reducedMotion ? 0 : strike(ctx.time, w.storm)

      sunThroughAir(sunC, low).multiplyScalar(SUN * Math.min(adapt, 3))
      wash(sunC, 0.14 * (1 - smoothstep(deg, 0, 8)))
      sunThroughAir(moonC, moonElev).multiplyScalar(moonE)
      tint(moonC, 0.62, 0.8, 1.12)

      // ── light of the whole sky on level ground
      wash(skyLight(airSky, low), 0.2).multiplyScalar(SUN * SKY * 1.25 * adapt)
      airSky.add(skyLight(grey, moonElev).multiplyScalar(moonE * MOON_SKY * 1.6))
      airSky.add(c.copy(STARLIGHT).multiplyScalar(night)).add(c.copy(DUSKLIGHT).multiplyScalar(dusk))
      const total = luma(sunC) * Math.max(0, Math.sin(low)) + luma(moonC) * Math.max(0, moon.y) + luma(airSky)
      grey.setRGB(0.95, 0.985, 1.04).multiplyScalar(total * lerp(0.43 + 0.17 * dusk, 0.15 + 0.15 * night, w.storm))
      airSky.lerp(grey, over)
      // Broken cloud scatters sunlight down into the shadows.
      airSky.add(c.copy(sunC).multiplyScalar(0.22 * w.cloud * (1 - over) * Math.max(0.12, Math.sin(low))))

      // Clouds, smoke, ash and dust stand between the sun and the ground.
      const smoke = w.smoke, ash = w.ash
      const pass = (1 - 0.94 * over) * (1 - 0.5 * w.fog) * (1 - 0.9 * blizzard) * Math.exp(-2.6 * ash)
      tint(sunC, pass * Math.exp(-1.1 * smoke - 0.4 * dust), pass * Math.exp(-1.9 * smoke - 0.75 * dust), pass * Math.exp(-3 * smoke - 1.25 * dust))
      moonC.multiplyScalar(pass * Math.exp(-1.5 * smoke - 0.8 * dust))
      tint(airSky, 1 - 0.32 * smoke - 0.62 * ash - 0.1 * dust, 1 - 0.52 * smoke - 0.68 * ash - 0.28 * dust, 1 - 0.7 * smoke - 0.7 * ash - 0.52 * dust)

      // ── colour of the air at the horizon
      // Dust and moisture gild a low sun more than clean air would.
      hazeTint.setRGB(1 + 0.35 * warm, 1 + 0.02 * warm, 1 - 0.42 * warm)
      horizon(away, 135, low, SUN * SKY * skyAdapt, moonElev, night)
      // The glow in the air follows the sun until its last light has gone, then the moon.
      const late = deg < -17, day = late ? moon : ctx.sun
      horizon(toward, late ? 166 : 14, low, SUN * SKY * skyAdapt, moonElev, night)
      wash(toward, 0.1)
      const thick = Math.max(over, smoothstep(w.fog, 0.35, 0.9) * 0.85, blizzard, ash, smoke * 0.85, dust * 0.9, w.rain * 0.7)
      grey.copy(airSky).multiplyScalar(((1 + 0.35 * w.fog + 0.25 * blizzard) * (1 - 0.45 * night)) / Math.PI)
      away.lerp(grey, thick)
      toward.lerp(c.copy(sunC).multiplyScalar(0.15 - 0.1 * thick).add(grey), thick)
      veil.setRGB(lerp(0.9, 1.12, dust), lerp(0.62, 0.8, dust), lerp(0.42, 0.52, dust)).lerp(c.setRGB(0.42, 0.38, 0.365), ash / (ash + smoke + dust + 1e-3)).multiplyScalar(luma(grey) + luma(sunC) * 0.08)
      const murk = clamp(1.1 * smoke + 1.4 * ash + 1.2 * dust, 0, 0.96)
      away.lerp(veil, murk)
      toward.lerp(c.copy(sunC).multiplyScalar(0.1).add(veil), murk)
      if (flash > 0) { c.setRGB(0.1, 0.125, 0.17).multiplyScalar(flash); away.add(c); toward.add(c) }

      // ── lights
      const byMoon = deg < -5, struck = flash > 0.12
      key.color.copy(byMoon ? moonC : sunC)
      key.position.copy(byMoon ? moon : ctx.sun)
      if (key.position.y < 0.03) key.position.setY(0.03).normalize()
      key.shadow.intensity = 1 - 0.55 * over
      if (struck) { key.color.setRGB(2.4, 2.8, 3.6).multiplyScalar(flash); key.position.copy(flashDir); key.shadow.intensity = 1 }
      const altitude = Math.max(2, camera.position.y - (place ? place.field.heightAt(camera.position.x, camera.position.z) : 0))
      // Shadow range follows the camera height in steps, so texels stay put while the view glides.
      const want = clamp(110 + altitude * 5, 130, 2600)
      if (want > reach || want < reach * 0.6) reach = want * 1.2
      key.shadow.camera.far = reach
      key.shadow.normalBias = 0.02 + reach * 0.00022
      key.shadow.autoUpdate = luma(key.color) > 0.012
      fill.color.copy(airSky)
      if (flash > 0) fill.color.add(c.setRGB(0.5, 0.6, 0.8).multiplyScalar(flash))
      const lit = luma(sunC) * Math.max(0, ctx.sun.y) + luma(moonC) * Math.max(0, moon.y)
      // Light that bounces back up from ordinary ground, brighter over snow.
      const snowy = place ? (world ?? place.world).planet.snow[place.cell]! / 255 : 0
      fill.groundColor.copy(airSky).multiplyScalar(0.8)
      fill.groundColor.r += lit; fill.groundColor.g += lit * 0.93; fill.groundColor.b += lit * 0.82
      tint(fill.groundColor, lerp(0.17, 0.6, snowy), lerp(0.15, 0.62, snowy), lerp(0.11, 0.66, snowy))
      const flicker = 0.82 + 0.1 * Math.sin(ctx.time * 7.3) + 0.08 * Math.sin(ctx.time * 11.9 + 1.7), dark = 1 - smoothstep(luma(airSky), 0.26, 0.6)
      fireLight.intensity = plume.mesh.visible ? plume.glow * flicker * (0.15 + 0.95 * dark) : 0
      fireLight.position.copy(plume.glowDir)

      // ── wind and the air near the ground
      const speed = 1 + 17 * w.wind * w.wind, wx = Math.cos(windAngle) * speed, wz = Math.sin(windAngle) * speed
      driftX -= wx * step; driftZ -= wz * step
      const haze = 1 / 28000 + w.rain / 5500 + w.storm / 8000 + w.snow / 2600 + blizzard / 95 + (w.fog * w.fog) / 420 + (smoke * smoke) / 1100 + ash / 480 + dust / 240
      const mist = (0.045 * w.fog * w.fog * w.fog + 0.012 * w.fog * w.fog) * (1 - 0.6 * w.wind) + 0.02 * blizzard + 0.006 * dust
      air(0, day.x, day.y, day.z, 1)
      air(1, away.r, away.g, away.b, haze)
      air(2, toward.r, toward.g, toward.b, mist)
      air(3, base, 1 / lerp(1500, 240 + 200 * Math.max(blizzard, w.fog), clamp(haze * 1400, 0, 1)), 1 / lerp(13, 7, blizzard), 0.85 * (1 - 0.6 * w.fog))
      const shade = quality === 'low' || byMoon || struck ? 0 : 0.44 * (1 - over) * smoothstep(w.cloud, 0.06, 0.28) * smoothstep(deg, 3, 12)
      air(4, driftX, driftZ, 0.78 - 0.5 * w.cloud, shade)
      fog.color.copy(away)
      fog.density = haze + mist * 0.3

      // ── dome
      const u = dome.uniforms
      u.uSun.value.set(ctx.sun.x, Math.sin(low), ctx.sun.z)
      const h = Math.cos(low) / flat
      u.uSun.value.x *= h; u.uSun.value.z *= h
      u.uMoon.value.copy(moon)
      u.uHazeTint.value.copy(hazeTint)
      u.uSunLight.value.setScalar(SUN * SKY * skyAdapt)
      u.uMoonLight.value.setRGB(0.8, 0.9, 1.1).multiplyScalar(moonE * MOON_SKY)
      const clear = Math.exp(-1.5 * ash - 0.6 * dust)
      sunThroughAir(u.uSunDisc.value, low).multiplyScalar(26)
      tint(u.uSunDisc.value, clear, clear * Math.exp(-1.6 * smoke), clear * Math.exp(-3.4 * smoke))
      u.uMoonDisc.value.setRGB(1.08, 1.02, 0.92).multiplyScalar(night * clear)
      u.uNightGlow.value.setRGB(0.0018, 0.0028, 0.0062).multiplyScalar(night)
      u.uStars.value = smoothstep(-deg, 4.5, 13) * (1 - 0.7 * smoke) * (1 - ash)
      u.uStarTurn.value.setFromMatrix4(turn.makeRotationAxis(pole(place), ((ctx.hour * 15) + ctx.seasonPhase * 90) * RAD))
      u.uDrift.value.set((driftX * 2.4 - windStart(seed)) / 1000, (driftZ * 2.4 + windStart(seed + 1)) / 1000, ctx.time, (2 * Math.tan((camera.fov * RAD) / 2)) / Math.max(1, ctx.renderer.domElement.height))
      u.uCloud.value.set(1 - 0.97 * Math.pow(w.cloud, 0.85), w.storm, lerp(1.35, 0.8, Math.max(w.rain, w.storm)), lerp(1, 1.7, w.storm))
      // Clouds see the sun a little longer than the ground does, which is what sets them on fire at dusk.
      u.uCloudDir.value.copy(byMoon ? moon : u.uSun.value)
      if (!byMoon && u.uCloudDir.value.y < 0.05) u.uCloudDir.value.setY(0.05).normalize()
      if (byMoon) u.uCloudSun.value.copy(moonC).multiplyScalar(0.25 / Math.max(0.2, pass))
      else {
        const b = sunThroughAir(u.uCloudSun.value, low + 0.012, 3).multiplyScalar(SUN * 0.4 * Math.min(skyAdapt, 3) * smoothstep(deg, -5.2, -3)), l = luma(b)
        // Low sun: gold, then rose. Pure physics would turn them signal red.
        tint(b, 1 - 0.25 * warm, 1 - 0.4 * warm, 1 - 0.66 * warm).lerp(c.setRGB(1.55 * l, 0.86 * l, 0.72 * l), 0.5 * (1 - smoothstep(deg, -1, 5)))
      }
      u.uCloudSun.value.multiplyScalar((1 - 0.75 * w.storm) * (1 - 0.75 * ash) * (1 - 0.3 * smoke))
      u.uCloudTop.value.copy(airSky).multiplyScalar(0.34 * (1 - 0.45 * night) * (1 - 0.35 * w.storm) * (1 - 0.22 * w.rain))
      u.uCloudBase.value.copy(airSky).lerp(c.copy(airSky).setScalar(luma(airSky)), 0.35).multiplyScalar(lerp(0.2, 0.27, over) * (1 - 0.4 * night * (1 - over)) * (1 - 0.45 * w.storm) * (1 - 0.22 * w.rain))
      c.copy(u.uCloudSun.value).multiplyScalar(0.75).add(u.uCloudTop.value)
      u.uCirrus.value.set(c.r, c.g, c.b, 0.34 * smoothstep(w.cloud, 0.02, 0.35) * (1 - over))
      u.uFlash.value.set(flashDir.x, flashDir.y, flashDir.z, flash * 1.3)
      u.uBolt.value.y = flash * 7
      u.uRainbow.value = 0.11 * luma(sunC) * smoothstep(w.rain, 0.03, 0.2) * (1 - smoothstep(w.rain, 0.5, 0.9)) * smoothstep(deg, 1, 6) * (1 - smoothstep(deg, 34, 41))
      u.uVeil.value.set(veil.r, veil.g, veil.b, clamp(0.8 * smoke + 0.98 * ash + 0.75 * dust, 0, 1))

      // ── things in the air
      const near = plume.mesh.visible ? smoke * plume.glow : 0
      fall.rain = w.rain; fall.snow = w.snow; fall.ash = 0.8 * ash + 0.12 * smoke; fall.dust = 0.35 * dust; fall.sparks = 0.05 * near
      fall.windX = wx; fall.windZ = wz
      fall.light.copy(airSky).multiplyScalar(1.7 / Math.PI).add(c.copy(key.color).multiplyScalar(0.1))
      falling.update(step, ctx.time, camera, quality, u.uDrift.value.w, fall)
      plume.update(ctx.time, wx, wz, key.color, c.copy(airSky).multiplyScalar(1 / Math.PI), key.position, dark)

      // ── what others may read
      sky.exposure = 1.12 + 0.28 * night + 0.2 * dusk * (1 - night)
      sky.night = night
      sky.flash = Math.min(1, flash)
      sky.lightDir.copy(key.position)
      sky.light.copy(key.color)
      sky.zenith.copy(airSky).multiplyScalar(1 / Math.PI)
      sky.horizon.copy(away)
      sky.wind.set(wx, wz)
      scene.userData['exposure'] = sky.exposure
    },
    dispose() {
      group.removeFromParent()
      dome?.dispose(); falling?.dispose(); plume?.dispose(); noise?.dispose()
      key.dispose(); fill.dispose(); fireLight.dispose()
      AIR.fill(0)
      if (scene) {
        if (scene.fog === fog) scene.fog = null
        delete scene.userData['sky']
        delete scene.userData['exposure']
      }
      scene = camera = noise = dome = falling = plume = null
    },
  }
}

const axis = new THREE.Vector3()
/** Celestial pole on the local stage: due north, as high as the latitude. */
function pole(place: Place | null): THREE.Vector3 {
  const lat = place ? place.world.planet.grid.lat[place.cell]! : 0.7
  return axis.set(0, Math.sin(lat), -Math.cos(lat))
}
/** Each place starts under its own stretch of sky, metres. */
const windStart = (seed: number): number => (hashInts(seed, 9) % 60000)
