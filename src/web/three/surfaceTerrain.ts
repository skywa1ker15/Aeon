import * as THREE from 'three'
import { ROCKS } from '../../sim/constants.ts'
import type { World } from '../../sim/types.ts'
import type { SkyState } from './surfaceSky.ts'
import type { Place, SettlementLayout, SurfaceLayer, ViewContext } from './types.ts'
import { FLOOD, floodLevel } from './surface/flood.ts'
import { AIR } from './surface/skyFog.ts'
import { DRY, HALF, LEVEL_N, LEVELS, STEPS, TerrainCore } from './surface/terrainCore.ts'
import { makePatchGeometry, PatchTree, WaterMask } from './surface/terrainLod.ts'
import { buildEcology, ECO, ECO_N, MACRO_N, SPAN } from './surface/terrainMacro.ts'
import { clamp, mix, PATCH_N, smooth } from './surface/terrainNoise.ts'
import { SEG } from './surface/terrainRivers.ts'
import { DEPTH_MAX, GROUND_RANGE, stageMaterial, type StageUniforms } from './surface/terrainShader.ts'
import { drawPlan, makeDetailTexture } from './surface/terrainTextures.ts'
import { createTerrainField, type StageField } from './terrainField.ts'

/** Milliseconds per frame spent on building country that is still missing. */
const BUDGET = 6
/** Bare rock colour by planet.rock, sRGB. */
const ROCK_COLOUR: Record<(typeof ROCKS)[number], number> = { sedimentary: 0x9c8a72, igneous: 0x8a8580, metamorphic: 0x77797a, volcanic: 0x5c5753, limestone: 0xaaa391, oceanic: 0x5f6262 }
/** Eye-to-patch split distance in patch sizes, and where forest turns from planted into painted. */
const REACH = { low: 1.6, medium: 1.9, high: 2.1 } as const
const WOODS = { low: [500, 1300], medium: [650, 1900], high: [800, 2400] } as const

const array = (data: Uint8Array | Float32Array, w: number, h: number, d: number, format: THREE.PixelFormat, type: THREE.TextureDataType, filter: THREE.MagnificationTextureFilter): THREE.DataArrayTexture => {
  const t = new THREE.DataArrayTexture(data as Uint8Array<ArrayBuffer>, w, h, d)
  t.format = format; t.type = type; t.minFilter = t.magFilter = filter
  t.unpackAlignment = 1
  return t
}

/** Ground and water of the surface view: nested height maps drawn as two instanced patch trees, one for land and one for water. */
export function createSurfaceTerrain(): SurfaceLayer {
  const tree = new PatchTree(), mask = new WaterMask()
  const landGeo = makePatchGeometry(), waterGeo = makePatchGeometry()
  const normals = new Uint8Array(LEVELS * LEVEL_N * LEVEL_N * 4), waters = new Uint8Array(LEVELS * LEVEL_N * LEVEL_N * 4)
  const ecoNow = new Float32Array(MACRO_N * MACRO_N * ECO_N), ecoBytes = new Uint8Array(MACRO_N * MACRO_N * 4 * 3)
  const canvas = document.createElement('canvas')
  const planTexture = new THREE.CanvasTexture(canvas)
  planTexture.flipY = false; planTexture.anisotropy = 4; planTexture.colorSpace = THREE.NoColorSpace
  let camera: THREE.PerspectiveCamera, scene: THREE.Scene, u: StageUniforms, land: THREE.Mesh, water: THREE.Mesh, deluge: THREE.Mesh
  let place: Place | null = null, field: StageField | null = null, core: TerrainCore | null = null, plan: SettlementLayout | null | undefined
  let work: Generator<void> | null = null, ecoGoal: Float32Array | null = null, ecoLeft = 0, seenRev = -1, wet = 0, fresh = 0, moved = true
  const lastEye = new THREE.Vector3(Infinity), lastView = new THREE.Matrix4(), ground = new THREE.Color()
  /** Where the flood water is heading: null when the land is dry or drying. */
  const crest = new THREE.Vector4()
  let flooded = false, floodCell = -1

  function init(s: THREE.Scene, c: THREE.PerspectiveCamera, ctx: ViewContext): void {
    scene = s; camera = c
    const patch = new THREE.DataTexture(new Uint8Array(PATCH_N * PATCH_N * 4), PATCH_N, PATCH_N)
    patch.wrapS = patch.wrapT = THREE.RepeatWrapping
    patch.magFilter = THREE.LinearFilter; patch.minFilter = THREE.LinearMipmapLinearFilter; patch.generateMipmaps = true
    const normal = array(normals, LEVEL_N, LEVEL_N, LEVELS, THREE.RGBAFormat, THREE.UnsignedByteType, THREE.LinearFilter)
    normal.minFilter = THREE.LinearMipmapLinearFilter; normal.generateMipmaps = true; normal.anisotropy = 4
    u = {
      uHeight: { value: array(new Float32Array(0), LEVEL_N, LEVEL_N, LEVELS, THREE.RGFormat, THREE.FloatType, THREE.NearestFilter) },
      uNormal: { value: normal }, uWater: { value: array(waters, LEVEL_N, LEVEL_N, LEVELS, THREE.RGBAFormat, THREE.UnsignedByteType, THREE.LinearFilter) },
      uEco: { value: array(ecoBytes, MACRO_N, MACRO_N, 3, THREE.RGBAFormat, THREE.UnsignedByteType, THREE.LinearFilter) },
      uPatch: { value: patch }, uDetail: { value: makeDetailTexture(ctx.quality === 'high' ? 512 : 256) }, uPlan: { value: planTexture },
      uPlanRect: { value: new THREE.Vector4(0, 0, 100, 0) }, uEye: { value: tree.eye }, uFine: { value: 0 }, uSun: { value: new THREE.Vector4(0, 1, 0, 0) }, uSky: { value: new THREE.Vector4() },
      uSeason: { value: new THREE.Vector4(0, 1, 0, 0) }, uRock: { value: new THREE.Color() }, uClear: { value: 0 }, uWoods: { value: new THREE.Vector2(...WOODS[ctx.quality]) },
      uHorizon: { value: new THREE.Color(0x9fb4c0) }, uGlow: { value: new THREE.Color(0x9fb4c0) }, uZenith: { value: new THREE.Color(0x3f6da0) }, uHaze: { value: 1 }, uTime: { value: 0 }, uWind: { value: new THREE.Vector2(1, 0) },
    }
    tree.eye.w = REACH[ctx.quality]
    const low = ctx.quality === 'low'
    land = new THREE.Mesh(landGeo, stageMaterial('ground', u, low))
    water = new THREE.Mesh(waterGeo, stageMaterial('water', u, low))
    deluge = new THREE.Mesh(new THREE.PlaneGeometry(2, 2, 128, 128).rotateX(-Math.PI / 2), stageMaterial('flood', u, low))
    land.receiveShadow = water.receiveShadow = deluge.receiveShadow = true
    land.frustumCulled = water.frustumCulled = deluge.frustumCulled = false
    water.renderOrder = 1; deluge.renderOrder = 2
    land.visible = water.visible = deluge.visible = false
    land.name = 'ground'; water.name = 'water'; deluge.name = 'flood'
    // Its corners are moved by the shader, so a ray cannot meet it.
    deluge.raycast = () => {}
    scene.add(land, water, deluge)
  }

  // ───────── shape of the land

  /** Slopes, hollows, water depth and current for the samples of rows j0..j1. */
  function bake(c: TerrainCore, l: number, j0: number, j1: number, i0 = 0, i1 = LEVEL_N): void {
    const n = LEVEL_N, d = c.data, base = l * n * n, step = STEPS[l]!, half = 1 / (2 * step)
    for (let j = j0; j < j1; j++) {
      const up = j > 0 ? n : 0, down = j < n - 1 ? n : 0, up4 = Math.min(j, 4) * n, down4 = Math.min(n - 1 - j, 4) * n
      for (let i = i0; i < i1; i++) {
        const k = base + j * n + i, o = k * 2, left = i > 0 ? 1 : 0, right = i < n - 1 ? 1 : 0, left4 = Math.min(i, 4), right4 = Math.min(n - 1 - i, 4)
        const h = d[o]!, w = d[o + 1]!
        const gx = (d[(k + right) * 2]! - d[(k - left) * 2]!) * half, gz = (d[(k + down) * 2]! - d[(k - up) * 2]!) * half, s = 127 / Math.sqrt(1 + gx * gx + gz * gz)
        const hollow = ((d[(k - left4) * 2]! + d[(k + right4) * 2]! + d[(k - up4) * 2]! + d[(k + down4) * 2]!) / 4 - h) / (step * 4)
        const q = k * 4
        normals[q] = 128 - gx * s; normals[q + 1] = 128 - gz * s
        normals[q + 2] = clamp(128 - hollow * 165, 20, 190)
        normals[q + 3] = w > DRY / 2 ? clamp((h - w) * 31.875, 0, 255) : 255
        if (w <= DRY / 2) { waters[q] = 0; waters[q + 1] = waters[q + 2] = 128; waters[q + 3] = 0; continue }
        const depth = clamp((w - h) / DEPTH_MAX, -1, 1)
        waters[q] = 128 + Math.sign(depth) * Math.sqrt(Math.abs(depth)) * 127
        const fx = c.flow[o]!, fz = c.flow[o + 1]!
        waters[q + 1] = 128 + fx; waters[q + 2] = 128 + fz; waters[q + 3] = fx !== 0 || fz !== 0 ? 255 : 0
      }
    }
  }
  function upload(l: number): void {
    for (const t of [u.uHeight.value, u.uNormal.value, u.uWater.value]) { t.addLayerUpdate(l); t.needsUpdate = true }
  }
  /** Country beyond the first view, finished over the following frames: the middle distance, then the far mountains. */
  function* complete(c: TerrainCore): Generator<void> {
    const tiles = TerrainCore.spiral()
    for (const l of [1, 0]) {
      for (const [x, z] of tiles) if (c.tile(l, x, z)) yield
      for (let j = 0; j < LEVEL_N; j += 32) { bake(c, l, j, j + 32); yield }
      upload(l)
      if (l === 1) u.uFine.value = 1
      yield
    }
  }

  function setPlace(p: Place): void {
    const f = 'core' in p.field ? (p.field as StageField) : createTerrainField(p.world, p.cell)
    place = p; field = f
    u.uClear.value = f.clearing
    const rock = p.world.planet.rock[p.cell]!
    u.uRock.value.setHex(ROCK_COLOUR[ROCKS[rock] ?? 'igneous'])
    flood(p.world, p.cell !== floodCell)
    floodCell = p.cell
    if (p.layout !== plan) { plan = p.layout; drawPlan(canvas, plan, u.uPlanRect.value); planTexture.needsUpdate = true }
    if (f.core === core) { ecoGoal = f.eco; ecoLeft = 1; return }
    core = f.core
    ecoNow.set(f.eco); ecoGoal = null
    packEco()
    // What stands near the origin must be exact at once; the horizon starts as a sketch.
    const tiles = TerrainCore.spiral()
    for (const [x, z] of tiles) core.tile(2, x, z)
    for (const [x, z] of tiles) core.sketch(x, z)
    bake(core, 2, 0, LEVEL_N)
    bake(core, 0, 0, LEVEL_N)
    u.uHeight.value.image.data = core.data
    ;(u.uPatch.value.image.data as Uint8Array).set(core.patch)
    u.uPatch.value.needsUpdate = true
    u.uFine.value = 0
    for (let l = 0; l < LEVELS; l++) upload(l)
    work = complete(core)
    let lo = Infinity, hi = -Infinity
    for (let i = 0; i < LEVEL_N * LEVEL_N; i += 7) { const h = core.data[i * 2]!; lo = Math.min(lo, h); hi = Math.max(hi, h) }
    tree.lo = lo - 40; tree.hi = hi + 180
    mask.clear()
    const { segs, count } = core.rivers
    for (let i = 0; i < count; i++) mask.mark(segs[i * SEG]!, segs[i * SEG + 1]!, segs[i * SEG + 3]! + 30)
    for (let z = -SPAN + 80; z < SPAN; z += 160) for (let x = -SPAN + 80; x < SPAN; x += 160) if (core.landAt(x, z) < 0.42) mask.mark(x, z)
    mask.build()
    const a = (p.cell * 2.399) % 6.283
    u.uWind.value.set(Math.cos(a), Math.sin(a))
    land.visible = water.visible = moved = true
  }
  /** Reads the hazards of this cell again. Water that was already there when the view opened stands at once; later it rises and falls. */
  function flood(world: World, sudden: boolean): void {
    flooded = place !== null && field !== null && floodLevel(world, place.cell, field, place.layout, crest) !== null
    if (sudden) { if (flooded) FLOOD.value.copy(crest); else FLOOD.value.set(0, 0, 0, 0) }
    else if (flooded && FLOOD.value.w === 0) FLOOD.value.set(crest.x, crest.y, crest.z - 3, crest.w)
  }

  // ───────── living values

  function packEco(): void {
    for (let k = 0, n = MACRO_N * MACRO_N; k < n; k++) {
      const o = k * ECO_N, a = k * 4, b = (n + k) * 4, c = (2 * n + k) * 4, e = ecoNow
      const unit = (v: number): number => clamp(v, 0, 1) * 255, warm = (t: number): number => unit((t + 40) / 90)
      ecoBytes[a] = unit(e[o + ECO.vegetation]!); ecoBytes[a + 1] = unit(e[o + ECO.forest]!); ecoBytes[a + 2] = unit(e[o + ECO.moisture]!); ecoBytes[a + 3] = unit(e[o + ECO.snow]!)
      ecoBytes[b] = unit(e[o + ECO.farmed]!); ecoBytes[b + 1] = warm(e[o + ECO.temp]!); ecoBytes[b + 2] = warm(e[o + ECO.mean]!); ecoBytes[b + 3] = unit(e[o + ECO.swing]! / 30)
      ecoBytes[c] = unit(e[o + ECO.desert]!); ecoBytes[c + 1] = unit(e[o + ECO.wetland]!); ecoBytes[c + 2] = unit(e[o + ECO.bare]!); ecoBytes[c + 3] = unit(e[o + ECO.ground]! / GROUND_RANGE / 2 + 0.5)
    }
    u.uEco.value.needsUpdate = true
  }
  function setWorld(world: World, rev: number): void {
    if (rev === seenRev || !core || !place || world.meta.id !== place.world.meta.id) return
    seenRev = rev
    flood(world, false)
    // Written into the field itself, so every layer that samples it sees the new season too.
    ecoGoal = buildEcology(world, core.cells, core.geo.datum, field!.eco)
    ecoLeft = 1
  }

  function seasons(ctx: ViewContext): void {
    if (!place) return
    // Phase 0 is spring, 1 summer, 2 autumn, 3 winter in the north.
    const p = place.world.planet, t = (((ctx.seasonPhase + (p.grid.lat[place.cell]! < 0 ? 2 : 0)) % 4) + 4) % 4
    const cold = 1 - smooth(15, 23, p.tempMean[place.cell]! / 100)
    u.uSeason.value.set(
      smooth(1.85, 2.5, t) * (1 - smooth(3.3, 3.8, t)) * cold,
      1 - cold * (t < 2 ? 1 - smooth(-0.35, 0.8, t) : 0.6 * smooth(2.2, 3.2, t)),
      t < 2.3 ? smooth(0.1, 1.2, t) : 1 - smooth(2.3, 2.6, t), smooth(1.3, 2.05, t))
  }

  function light(ctx: ViewContext): void {
    const { uHorizon, uGlow, uZenith, uSun, uHaze } = u
    uSun.value.set(ctx.sun.x, ctx.sun.y, ctx.sun.z, ctx.sun.y > 0.015 ? 1 : 0)
    if (AIR[3]! > 0.5) {
      uHorizon.value.setRGB(AIR[4]!, AIR[5]!, AIR[6]!); uGlow.value.setRGB(AIR[8]!, AIR[9]!, AIR[10]!)
      uHaze.value = 0
    } else {
      if (scene.fog) ground.copy(scene.fog.color)
      else if (scene.background instanceof THREE.Color) ground.copy(scene.background)
      uHorizon.value.copy(ground); uGlow.value.copy(ground).lerp(ctx.sunColor, 0.25)
      uHaze.value = scene.fog ? 0 : 1
    }
    const grey = clamp(ctx.weather.cloud * 0.85 + ctx.weather.fog, 0, 1), h = uHorizon.value
    uZenith.value.setRGB(h.r * mix(0.3, 0.8, grey), h.g * mix(0.48, 0.82, grey), h.b * mix(0.8, 0.86, grey))
  }

  function update(dt: number, ctx: ViewContext): void {
    if (!core || !field) return
    if (work) {
      const until = performance.now() + BUDGET
      do { if (work.next().done) { work = null; break } } while (performance.now() < until)
    }
    if (ecoGoal && ecoLeft > 0) {
      const k = Math.min(1, dt * 3 / Math.max(0.05, ecoLeft))
      ecoLeft -= dt
      for (let i = 0; i < ecoNow.length; i++) ecoNow[i]! += (ecoGoal[i]! - ecoNow[i]!) * (ecoLeft <= 0 ? 1 : k)
      packEco()
    }
    const w = ctx.weather, blow = (scene.userData['sky'] as SkyState | undefined)?.wind
    // Waves run before the same wind that slants the rain and bends the trees.
    if (blow && blow.lengthSq() > 0.01) u.uWind.value.copy(blow).normalize()
    // Ground wets quickly and dries slowly; snow that falls stays while it is falling.
    wet += (w.rain - wet) * Math.min(1, dt * (w.rain > wet ? 0.6 : 0.06))
    fresh += (w.snow * 0.75 - fresh) * Math.min(1, dt * (w.snow * 0.75 > fresh ? 0.25 : 0.08))
    if (ctx.time < 1) { wet = w.rain; fresh = w.snow * 0.75 }
    u.uSky.value.set(wet, fresh, w.ash, clamp(w.wind * 0.8 + w.storm * 0.5, 0.05, 1.2))
    u.uTime.value = ctx.time
    if (FLOOD.value.w > 0) {
      const f = FLOOD.value, goal = flooded ? crest.z : crest.z - 3
      f.z += (goal - f.z) * Math.min(1, dt * (flooded ? 0.5 : 0.25))
      if (!flooded && f.z < crest.z - 2.9) f.set(0, 0, 0, 0)
    }
    deluge.visible = FLOOD.value.w > 0
    seasons(ctx)
    light(ctx)
    camera.updateMatrixWorld()
    const e = camera.position
    if (moved || !lastEye.equals(e) || !lastView.equals(camera.projectionMatrix) || !settledView.equals(camera.quaternion)) {
      moved = false
      lastEye.copy(e); lastView.copy(camera.projectionMatrix); settledView.copy(camera.quaternion)
      tree.eye.set(e.x, e.z, Math.max(0, e.y - field.heightAt(e.x, e.z)), tree.eye.w)
      tree.select(camera, landGeo, waterGeo, mask)
    }
  }
  const settledView = new THREE.Quaternion(0, 0, 0, 0)

  // ───────── picking

  function pick(ray: THREE.Raycaster): ReturnType<NonNullable<SurfaceLayer['pick']>> {
    if (!field || !core) return null
    const { origin: o, direction: d } = ray.ray, top = (x: number, z: number): number => { const w = field!.waterAt(x, z), h = field!.heightAt(x, z); return w > h ? w : h }
    let t = ray.near, before = t
    for (let i = 0; i < 700 && t < 26000; i++) {
      const x = o.x + d.x * t, z = o.z + d.z * t
      if (Math.max(Math.abs(x), Math.abs(z)) > HALF[0]) return null
      const gap = o.y + d.y * t - top(x, z)
      if (gap <= 0) break
      before = t
      t += Math.max(0.4, gap * 0.55, t * 0.004)
    }
    if (t >= 26000) return null
    for (let i = 0; i < 18; i++) { const m = (before + t) / 2; if (o.y + d.y * m > top(o.x + d.x * m, o.z + d.z * m)) before = m; else t = m }
    const point = new THREE.Vector3().copy(d).multiplyScalar(t).add(o)
    let best = core.cells[0]!, bd = Infinity
    for (const c of core.cells) { const q = (c.x - point.x) ** 2 + (c.z - point.z) ** 2; if (q < bd) { bd = q; best = c } }
    return { selection: { kind: 'cell', id: best.cell }, distance: t, point }
  }

  function dispose(): void {
    scene.remove(land, water, deluge)
    landGeo.dispose(); waterGeo.dispose(); deluge.geometry.dispose()
    for (const m of [land, water, deluge]) (m.material as THREE.Material).dispose()
    for (const t of [u.uHeight, u.uNormal, u.uWater, u.uEco, u.uPatch, u.uDetail, u.uPlan]) t.value.dispose()
    work = null; core = null; field = null; place = null
    FLOOD.value.set(0, 0, 0, 0)
  }

  return { name: 'surfaceTerrain', init, setWorld, setPlace, update, pick, dispose }
}
