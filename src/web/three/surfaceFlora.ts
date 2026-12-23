import * as THREE from 'three'
import { hashInts, Rng } from '../../sim/core/rng.ts'
import type { World } from '../../sim/types.ts'
import type { Place, Quality, SurfaceLayer, ViewContext } from './types.ts'
import { createAtlas } from './surface/floraAtlas.ts'
import { Grass } from './surface/floraGrass.ts'
import { createImpostors, measure } from './surface/floraImpostor.ts'
import { createPalette, GeometryTable, impostorMaterial, Instances, plantDepthMaterial, plantMaterial, type FloraUniforms, type Tier } from './surface/floraMaterial.ts'
import { smooth } from './surface/floraMesh.ts'
import { buildClumpChunk, buildField, buildPlantChunk, buildTreeChunk, CLUMP_CHUNK, EMPTY, PLANT_BASE, PLANT_CHUNK, Site, TREE_CHUNK, type Batch } from './surface/floraPlacement.ts'
import { buildPlant, PLANT, PLANT_FAR_QUADS, PLANT_NEAR_QUADS, PLANTS } from './surface/floraPlants.ts'
import { buildTree, CLASS, CLUMPS, MID_QUADS, NEAR_QUADS, TREES } from './surface/floraTrees.ts'

/** Distances in metres; tree ranges are multiplied by each species' size. */
interface Preset { atlas: number; frame: number; near: number; mid: number; far: number; horizon: number; plantNear: number; plantFar: number; caps: [near: number, mid: number, far: number, clumps: number, plants: number, plantsFar: number] }
const PRESETS: Record<Quality, Preset> = {
  high: { atlas: 512, frame: 256, near: 56, mid: 150, far: 1000, horizon: 3400, plantNear: 26, plantFar: 92, caps: [700, 3600, 52000, 30000, 2600, 14000] },
  medium: { atlas: 512, frame: 160, near: 34, mid: 105, far: 680, horizon: 2600, plantNear: 18, plantFar: 64, caps: [420, 2000, 26000, 18000, 1600, 9000] },
  low: { atlas: 256, frame: 96, near: 15, mid: 62, far: 420, horizon: 1700, plantNear: 9, plantFar: 34, caps: [160, 800, 11000, 8000, 600, 4500] },
}
/** Largest detail multiplier among trees, and of crops among plants. */
const MAX_LOD = Math.max(...TREES.map((t) => t.lod)), CROP_LOD = Math.max(...PLANTS.map((p) => p.lod))
const LODS = Float32Array.from([...TREES.map((t) => t.lod), ...CLUMPS.map(() => 1), ...PLANTS.map((p) => p.lod)])
const HEIGHTS = Float32Array.from([...TREES.map((t) => t.height * 1.3), ...CLUMPS.map(() => 20), ...PLANTS.map((p) => p.height)])
/** How far the camera may move before instance lists are sorted into tiers again. */
const SLACK = 3, HORIZON_SLACK = 60
/** Shortest time between two sortings while the camera flies, in milliseconds. */
const SORT_EVERY = 80
const CLIMATE_N = 16
const AFTER_GROUND = 2

interface Chunk { x: number; z: number; d: number; version: number; batch: Batch; extras: Batch }
/** Keeps the chunks around the camera built, nearest first. */
class Stream {
  readonly list: Chunk[] = []
  private readonly chunks = new Map<number, Chunk>()
  private readonly missing: Chunk[] = []
  private cx = NaN
  private cz = NaN
  private readonly size: number
  private readonly radius: number
  private readonly build: (site: Site, x: number, z: number) => { trees: Batch; extras: Batch }
  constructor(size: number, radius: number, build: (site: Site, x: number, z: number) => { trees: Batch; extras: Batch }) { this.size = size; this.radius = radius; this.build = build }
  clear(): void { this.chunks.clear(); this.list.length = 0; this.missing.length = 0; this.cx = NaN }
  /** Chooses chunks in range. Stale ones stay on show until their replacement is built. */
  aim(x: number, z: number, version: number, force: boolean): boolean {
    const s = this.size, cx = Math.floor(x / s), cz = Math.floor(z / s)
    if (!force && cx === this.cx && cz === this.cz) return false
    this.cx = cx; this.cz = cz
    this.list.length = 0; this.missing.length = 0
    const n = Math.ceil(this.radius / s)
    for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) {
      const d = Math.hypot(i, j) * s
      if (d > this.radius + s * 0.5) continue
      const kx = cx + i, kz = cz + j, key = (kx + 4096) * 8192 + kz + 4096
      let c = this.chunks.get(key)
      if (!c) this.chunks.set(key, (c = { x: kx, z: kz, d: 0, version: -1, batch: EMPTY, extras: EMPTY }))
      c.d = d
      this.list.push(c)
      if (c.version !== version) this.missing.push(c)
    }
    this.list.sort((a, b) => a.d - b.d); this.missing.sort((a, b) => b.d - a.d)
    if (this.chunks.size > this.list.length * 1.6) { const keep = new Set(this.list); for (const [k, c] of this.chunks) if (!keep.has(c)) this.chunks.delete(k) }
    return true
  }
  /** Builds the nearest missing chunk. */
  step(site: Site, version: number): boolean {
    const c = this.missing.pop()
    if (!c) return false
    const r = this.build(site, c.x, c.z)
    c.batch = r.trees; c.extras = r.extras; c.version = version
    return true
  }
}

/** Plant list waiting for the view test of each frame. */
class Staged {
  readonly rec: Float32Array
  n = 0
  private readonly cap: number
  constructor(cap: number) { this.cap = cap; this.rec = new Float32Array(cap * 8) }
  add(b: Batch, i: number): void {
    if (this.n >= this.cap) return
    const o = this.n++ * 8, k = i * 4, r = this.rec
    for (let q = 0; q < 4; q++) { r[o + q] = b.a[k + q]!; r[o + 4 + q] = b.b[k + q]! }
  }
}

const camPos = new THREE.Vector3(), ahead = new THREE.Vector3(), sphere = new THREE.Sphere(), frustum = new THREE.Frustum(), viewProj = new THREE.Matrix4()
const extra = new Float32Array(8)

/** Trees, shrubs, undergrowth, grass and crops of the place, by biome, season and real land use. */
export function createSurfaceFlora(): SurfaceLayer {
  const group = new THREE.Group()
  group.name = 'surfaceFlora'
  let camera: THREE.PerspectiveCamera, scene: THREE.Scene, preset: Preset, quality: Quality
  let shared: FloraUniforms, palette: THREE.DataTexture, tables: GeometryTable[], impostors: ReturnType<typeof createImpostors>, grass: Grass
  let near: Instances, mid: Instances, far: Instances, clumps: Instances, plants: Instances, plantsFar: Instances
  const disposables: { dispose(): void }[] = []
  const setup: ((ctx: ViewContext) => void)[] = []
  let site: Site | null = null, place: Place | null = null, signature = '', version = 0, dirty = true, listed = false
  let trees: Stream, horizon: Stream, under: Stream
  let fields: { x: number; z: number; r: number; batch: Batch }[] = [], fieldQueue: number[] = []
  let nearStage: Staged, midStage: Staged
  const sortedAt = new THREE.Vector3(), horizonAt = new THREE.Vector3(NaN, 0, 0), lastView = new THREE.Matrix4(), climate = new Float32Array(CLIMATE_N * CLIMATE_N * 4)
  let windAngle = 0, season = -1, listSeason = -1, warm = 0, shadows = true
  /** Frames that may work longer because a new place is still behind cloud. */
  let rush = 0, lastUpdate = 0, lastSort = 0

  function init(s: THREE.Scene, c: THREE.PerspectiveCamera, ctx: ViewContext): void {
    scene = s; camera = c; quality = ctx.quality; preset = PRESETS[quality]; shadows = quality !== 'low'
    const p = preset, a2c = quality !== 'low'
    const atlas = createAtlas(p.atlas)
    const variants = [...TREES, ...CLUMPS.map((k) => ({ ...TREES[k.of]!, height: 20, lod: 1, twig: TREES[k.of]!.twig })), ...PLANTS]
    palette = createPalette(variants)
    const climateMap = new THREE.DataTexture(climate, CLIMATE_N, CLIMATE_N, THREE.RGBAFormat, THREE.FloatType)
    const linear = ctx.renderer.extensions.has('OES_texture_float_linear')
    climateMap.minFilter = climateMap.magFilter = linear ? THREE.LinearFilter : THREE.NearestFilter
    climateMap.needsUpdate = true
    shared = {
      uAtlas: { value: atlas.texture }, uAtlasSize: { value: p.atlas }, uPal: { value: palette }, uTime: { value: 0 }, uWind: { value: new THREE.Vector3(0.8, 0.6, 0.3) }, uCam: { value: new THREE.Vector3() }, uRoom: { value: 0 },
      uSeason: { value: Array.from({ length: 6 }, () => new THREE.Vector4(0, 1, 1, 0)) }, uClimate: { value: climateMap }, uClimRect: { value: new THREE.Vector3(0, 0, 1 / 6000) },
    }
    disposables.push(atlas.texture, palette, climateMap)
    const nT = TREES.length, table = (n: number, quads: number): GeometryTable => { const t = new GeometryTable(n, quads); disposables.push(t.texture); return t }
    const tNear = table(nT, NEAR_QUADS), tMid = table(nT, MID_QUADS), pNear = table(PLANTS.length, PLANT_NEAR_QUADS), pFar = table(PLANTS.length, PLANT_FAR_QUADS)
    tables = [tNear, tMid, pNear, pFar]
    const tier = (g: GeometryTable, base: number, fade: [number, number, number, number], lodIn: number): Tier => ({ geo: g.texture, verts: g.verts, base, fade: new THREE.Vector4(...fade), lodIn })
    const add = (name: string, inst: Instances, material: THREE.Material, depth: THREE.Material | null): Instances => {
      const m = new THREE.Mesh(inst.geometry, material)
      m.name = `flora ${name}`; m.frustumCulled = false; m.receiveShadow = true
      // Paths, yards and fields are painted over the terrain with a depth offset; whatever grows there comes after them.
      m.renderOrder = AFTER_GROUND
      if (depth) { m.castShadow = true; m.customDepthMaterial = depth; disposables.push(depth) }
      group.add(m)
      disposables.push(inst.geometry, material)
      return inst
    }
    const fNear = tier(tNear, 0, [-2, -1, p.near * 0.93, p.near], 1), fMid = tier(tMid, 0, [p.near * 0.93, p.near, p.mid * 0.94, p.mid], 1)
    near = add('near trees', new Instances(NEAR_QUADS, p.caps[0]), plantMaterial(shared, fNear, a2c), null)
    // The simplified trees also cast the shadows of the near ones.
    mid = add('middle trees', new Instances(MID_QUADS, p.caps[1]), plantMaterial(shared, fMid, a2c), shadows ? plantDepthMaterial(shared, fMid) : null)
    const fpNear = tier(pNear, PLANT_BASE, [-2, -1, p.plantNear * 0.85, p.plantNear], 0), fpFar = tier(pFar, PLANT_BASE, [p.plantNear * 0.85, p.plantNear, p.plantFar * 0.8, p.plantFar], 0)
    plants = add('near plants', new Instances(PLANT_NEAR_QUADS, p.caps[4]), plantMaterial(shared, fpNear, a2c), quality === 'high' ? plantDepthMaterial(shared, fpNear) : null)
    plantsFar = add('plants', new Instances(PLANT_FAR_QUADS, p.caps[5]), plantMaterial(shared, fpFar, a2c), null)
    impostors = createImpostors(p.frame, tNear, shared, palette, () => bounds)
    disposables.push(impostors)
    const imp = (fade: THREE.Vector4, clump: boolean): THREE.Material => impostorMaterial(shared, { color: impostors.color, normal: impostors.normal, size: p.frame, fade, clump, a2c })
    far = add('far trees', new Instances(1, p.caps[2]), imp(new THREE.Vector4(p.mid * 0.94, p.mid, p.far * 0.9, p.far), false), null)
    clumps = add('horizon', new Instances(1, p.caps[3]), imp(new THREE.Vector4(p.far * 0.86, p.far * 0.98, p.horizon * 0.94, p.horizon), true), null)
    grass = new Grass(shared, quality, a2c, linear)
    disposables.push(grass)
    for (const m of grass.meshes) { m.renderOrder = AFTER_GROUND; group.add(m) }
    nearStage = new Staged(p.caps[0]); midStage = new Staged(p.caps[1])
    trees = new Stream(TREE_CHUNK, p.far, buildTreeChunk)
    horizon = new Stream(CLUMP_CHUNK, p.horizon, (q, x, z) => ({ trees: buildClumpChunk(q, x, z), extras: EMPTY }))
    under = new Stream(PLANT_CHUNK, p.plantFar * 1.4, (q, x, z) => ({ trees: buildPlantChunk(q, x, z), extras: EMPTY }))
    // Pictures and models are made in small steps so the first frames keep moving.
    const bounds = TREES.map((t) => ({ r: t.radius, h: t.height }))
    setup.push(...atlas.steps, ...TREES.map((_, i) => () => { const t = buildTree(i); tNear.set(i, t.near); tMid.set(i, t.mid); bounds[i] = measure(t.near) }),
      () => { PLANTS.forEach((_, i) => { const t = buildPlant(i); pNear.set(i, t.near); pFar.set(i, t.mid) }); for (const t of tables) t.texture.needsUpdate = true },
      ...Array.from({ length: impostors.count }, (_, i) => (q: ViewContext) => impostors.shoot(q.renderer, i)), () => impostors.finish())
    group.visible = false
    scene.add(group)
  }

  // ───────── world and place

  /** Changes when plants would stand somewhere else; weather and season travel through uniforms. */
  function sign(p: Place): string {
    const { world: w, cell, field, layout } = p, q = w.planet, h = [w.meta.seedHash, cell, q.biome[cell]]
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) { const s = field.sample(i * 620, j * 620); h.push(s.biome, Math.round(s.forest * 9), Math.round(s.vegetation * 6), Math.round(s.moisture * 5)) }
    if (layout) h.push(Math.round(layout.radius), layout.buildings.length, layout.roads.length, layout.fields.length, Math.round(layout.fields.reduce((a, f) => a + f.x + f.z * 3 + f.crop, 0)), Math.round(layout.buildings.reduce((a, b) => a + b.x + b.z * 3 + b.w, 0)))
    return h.join()
  }
  function setPlace(p: Place): void {
    const same = place !== null && place.cell === p.cell && place.world.meta.id === p.world.meta.id
    place = p
    site = new Site(p)
    // The same prevailing wind that drives the clouds and smoke of surfaceSky.
    const lat = Math.abs(p.world.planet.grid.lat[p.cell]!)
    windAngle = (lat < 0.52 || lat > 1.05 ? Math.PI : 0) + new Rng(hashInts(hashInts(p.world.meta.seedHash, p.cell), 5)).range(-0.5, 0.5)
    const now = sign(p) + site.fires.map((f) => f.seed).join()
    readClimate()
    if (now === signature) return
    signature = now
    version++
    if (!same) { trees.clear(); horizon.clear(); under.clear(); fields = [] }
    grass.map.reset(p.field.heightAt(site.centre.x, site.centre.z))
    fieldQueue = (p.layout?.fields ?? []).map((_, i) => i)
    fields.length = Math.min(fields.length, fieldQueue.length)
    dirty = true; listed = false
    if (!same) rush = 12
  }
  function setWorld(world: World): void {
    if (!place || place.world.meta.id !== world.meta.id) return
    // The view calls setPlace when the ground itself changed, and surfaceTerrain refreshes the field's climate just before this.
    place = { ...place, world }
    if (site?.observe(place)) { version++; dirty = true; listed = false }
    readClimate()
  }
  /** Snow and dryness on a coarse grid around the place. */
  function readClimate(): void {
    if (!place) return
    const { field, world, cell } = place, size = field.extent * 2.2, half = size / 2, p = world.planet
    warm = smooth(17, 23, p.tempMean[cell]! / 100)
    for (let j = 0, k = 0; j < CLIMATE_N; j++) for (let i = 0; i < CLIMATE_N; i++, k += 4) {
      const s = field.sample(((i + 0.5) / CLIMATE_N) * size - half, ((j + 0.5) / CLIMATE_N) * size - half)
      climate[k] = s.snow * (1 - smooth(1, 6, s.temp))
      climate[k + 1] = 1 - smooth(0.12, 0.5, s.moisture)
    }
    shared.uClimRect.value.set(-half, -half, 1 / size)
    shared.uClimate.value.needsUpdate = true
    season = -1
  }

  // ───────── season

  function setSeason(phase: number): void {
    if (!place || Math.abs(phase - season) < 0.004) return
    season = phase
    const p = place.world.planet, south = p.grid.lat[place.cell]! < 0, t = ((phase + (south ? 2 : 0)) % 4 + 4) % 4, u = shared.uSeason.value
    const wilt = site?.wilt ?? 0, cold = 1 - warm
    // Phase 0 is the spring equinox, 1 midsummer, 2 the autumn equinox, 3 midwinter.
    const autumn = smooth(2, 2.95, t) * cold, leaves = 1 - cold * (1 - smooth(0.02, 0.6, t) * (1 - smooth(2.35, 3.02, t))), fresh = (1 - smooth(0.35, 1.05, t)) * (t < 1.1 ? 1 : 0) * cold
    u[CLASS.EVERGREEN]!.set(0, 1, 1, fresh * 0.45)
    u[CLASS.DECIDUOUS]!.set(autumn, leaves, 1, fresh)
    // Sown in spring, tall and green at midsummer, ripe toward its end, stubble after the harvest.
    const grown = t < 0.12 ? 0.05 : t < 2.3 ? 0.1 + 0.9 * smooth(0.12, 1.25, t) : t < 2.55 ? 1 - 0.84 * smooth(2.3, 2.55, t) : 0.16 * (1 - 0.6 * smooth(2.8, 3.6, t))
    u[CLASS.CROP]!.set(Math.min(1, Math.max(smooth(1.3, 2.05, t), wilt * 0.9)), 1, grown * (1 - 0.35 * wilt), fresh)
    const lush = t < 2 ? smooth(-0.35, 0.8, t) : 1 - 0.6 * smooth(2.2, 3.2, t)
    u[CLASS.HERB]!.set(Math.max(smooth(1.9, 2.9, t), 1 - smooth(0, 0.5, t)) * cold * 0.9, 1, 1 - cold * (1 - Math.max(0.42, lush)), fresh)
    const bloom = Math.max(smooth(0.05, 0.4, t) * (1 - smooth(1.1, 1.8, t)), warm * 0.55)
    u[CLASS.BLOOM]!.set(0, 1, bloom, fresh * 0.5)
    u[CLASS.FALL]!.set(1, Math.min(smooth(2.1, 2.4, t), 1 - smooth(2.75, 3.1, t)) * cold, 1, 0)
    // Leaf litter is part of the lists, so they follow the season in steps.
    if (Math.abs(phase - listSeason) > 0.08) { listSeason = phase; listed = false }
  }

  // ───────── sorting plants into detail tiers

  function arrange(): void {
    const p = preset, cx = camPos.x, cy = camPos.y, cz = camPos.z, falling = shared.uSeason.value[CLASS.FALL]!.y, litter = shared.uSeason.value[CLASS.DECIDUOUS]!.x
    nearStage.n = midStage.n = 0; far.n = plants.n = plantsFar.n = 0
    const nearOut = p.near + SLACK, midOut = p.mid + SLACK, farIn = p.mid * 0.94 - SLACK, half = TREE_CHUNK * 0.71
    for (const c of trees.list) {
      const { batch: b } = c
      if (b.n === 0 && c.extras.n === 0) continue
      const dx = (c.x + 0.5) * TREE_CHUNK - cx, dz = (c.z + 0.5) * TREE_CHUNK - cz, flat = Math.hypot(dx, dz)
      if (flat - half > midOut * MAX_LOD) { far.append(b); continue }
      for (let i = 0; i < b.n; i++) {
        const k = i * 4, v = b.b[k + 1]!, s = b.a[k + 3]!, x = b.a[k]! - cx, y = b.a[k + 1]! + HEIGHTS[v]! * 0.5 * s - cy, z = b.a[k + 2]! - cz, d = Math.sqrt(x * x + y * y + z * z) / LODS[v]!
        if (d < nearOut) nearStage.add(b, i)
        if (d < midOut && (shadows || d > p.near * 0.93 - SLACK)) midStage.add(b, i)
        if (d > farIn) far.push(b, i)
        // Fallen and falling leaves belong to the broadleaved trees around the viewer.
        if (litter > 0.35 && TREES[v]!.cls === CLASS.DECIDUOUS && s > 0.5 && d < p.plantFar * 0.6 && b.b[k + 3]! < 1) {
          extra.set([b.a[k]!, b.a[k + 1]! + 0.06, b.a[k + 2]!, 0.75 * TREES[v]!.radius * s / 3, b.b[k]!, PLANT_BASE + PLANT.LITTER, b.b[k + 2]!, 0])
          plants.pushRecord(extra, 0); plantsFar.pushRecord(extra, 0)
          if (falling > 0.05 && d < p.plantNear) { extra[3] = TREES[v]!.height * s * 0.7; extra[5] = PLANT_BASE + PLANT.FALLING; plants.pushRecord(extra, 0) }
        }
      }
      const e = c.extras
      if (flat - half < p.plantFar) for (let i = 0; i < e.n; i++) small(e, i, p.plantFar * 1.2)
    }
    for (const c of under.list) for (let i = 0; i < c.batch.n; i++) small(c.batch, i, p.plantFar * 2)
    const cropRange = p.plantFar * CROP_LOD
    for (const f of fields) if (f && Math.hypot(f.x - cx, f.z - cz) - f.r < cropRange) for (let i = 0; i < f.batch.n; i++) small(f.batch, i, cropRange)
    far.flush(); plants.flush(); plantsFar.flush()
  }
  function arrangeHorizon(): void {
    clumps.n = 0
    for (const c of horizon.list) if (Math.hypot((c.x + 0.5) * CLUMP_CHUNK - camPos.x, (c.z + 0.5) * CLUMP_CHUNK - camPos.z) + CLUMP_CHUNK * 0.71 > preset.far * 0.86 - HORIZON_SLACK) clumps.append(c.batch)
    clumps.flush()
  }
  function small(b: Batch, i: number, range: number): void {
    const k = i * 4, x = b.a[k]! - camPos.x, y = b.a[k + 1]! - camPos.y, z = b.a[k + 2]! - camPos.z, d = Math.sqrt(x * x + y * y + z * z)
    if (d < preset.plantNear + SLACK) plants.push(b, i)
    if (d > preset.plantNear * 0.85 - SLACK && d < range) plantsFar.push(b, i)
  }
  /** Drops near trees outside the view; those close by stay because their shadows may fall into it. */
  function cull(stage: Staged, out: Instances, margin: number): void {
    out.n = 0
    for (let i = 0; i < stage.n; i++) {
      const o = i * 8, r = stage.rec, h = HEIGHTS[r[o + 5]!]! * r[o + 3]!
      sphere.center.set(r[o]!, r[o + 1]! + h * 0.5, r[o + 2]!)
      sphere.radius = h * 0.75 + margin
      if (frustum.intersectsSphere(sphere)) out.pushRecord(r, o)
    }
    out.flush()
  }

  // ───────── frame

  function update(_dt: number, ctx: ViewContext): void {
    if (!site || !place) return
    // Where frames are slow anyway, a share of the frame time is the fairer budget.
    const start = performance.now(), gap = Math.min(3000, start - lastUpdate)
    lastUpdate = start
    while (setup.length > 0) {
      setup.shift()!(ctx)
      if (performance.now() - start > Math.max(24, gap * 0.6)) break
    }
    if (setup.length > 0) return
    group.visible = true
    camera.updateMatrixWorld()
    camPos.setFromMatrixPosition(camera.matrixWorld)
    camera.getWorldDirection(ahead).setY(0)
    const flat = ahead.length()
    if (flat > 1e-3) ahead.multiplyScalar(1 / flat)
    shared.uTime.value = ctx.time
    shared.uCam.value.copy(camPos)
    const a = windAngle + Math.sin(ctx.time * 0.02) * 0.2
    shared.uWind.value.set(Math.cos(a), Math.sin(a), ctx.reducedMotion ? 0.15 : 0.25 + ctx.weather.wind * 1.2 + ctx.weather.storm * 0.8)
    setSeason(ctx.seasonPhase)

    const horizonMoved = horizon.aim(camPos.x, camPos.z, version, dirty), moved = trees.aim(camPos.x, camPos.z, version, dirty)
    if (under.aim(camPos.x, camPos.z, version, dirty) || moved) listed = false
    dirty = false
    const high = camPos.y - site.field.heightAt(camPos.x, camPos.z)
    shared.uRoom.value = THREE.MathUtils.smoothstep(high, 3.5, 9)
    // Streaming: what is under the camera first, a few milliseconds per frame.
    const limit = start + Math.max(rush > 0 ? 24 : 6, gap * 0.25)
    let built = false, farBuilt = horizonMoved
    while (performance.now() < limit) {
      if ((high < 260 && (under.step(site, version) || field())) || trees.step(site, version) || field()) built = true
      else if (horizon.step(site, version)) farBuilt = true
      else break
    }
    grass.update(site, camPos, ahead, rush > 0 ? 6000 : 900, true)
    if (rush > 0) rush--
    if (farBuilt || horizonAt.distanceToSquared(camPos) > HORIZON_SLACK * HORIZON_SLACK || Number.isNaN(horizonAt.x)) { horizonAt.copy(camPos); arrangeHorizon() }
    // From high up only billboards are left, which tolerate a coarser list.
    const slack = Math.max(SLACK, (high - 250) * 0.1), sort = built || !listed || (sortedAt.distanceToSquared(camPos) > slack * slack && start - lastSort > SORT_EVERY)
    if (sort) { sortedAt.copy(camPos); lastSort = start; listed = true; arrange() }
    viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    if (!sort && viewProj.equals(lastView)) return
    lastView.copy(viewProj)
    frustum.setFromProjectionMatrix(viewProj)
    cull(nearStage, near, 0.5)
    cull(midStage, mid, shadows ? 24 : 0.5)
  }
  function field(): boolean {
    const i = fieldQueue.shift()
    if (i === undefined || !site?.layout?.fields[i]) return false
    const f = site.layout.fields[i]!
    fields[i] = { x: f.x, z: f.z, r: Math.hypot(f.w, f.d) / 2, batch: buildField(site, i) }
    return true
  }

  function dispose(): void {
    scene?.remove(group)
    for (const d of disposables) d.dispose()
    disposables.length = setup.length = 0
    site = place = null
  }
  return { name: 'surfaceFlora', init, setWorld, setPlace, update, dispose }
}
