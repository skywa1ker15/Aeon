import * as THREE from 'three'
import type { World } from '../../sim/types.ts'
import type { AppState, Selection } from '../state/store.ts'
import type { SkyState } from './surfaceSky.ts'
import type { Place, Quality, SurfaceLayer, TerrainField, ViewContext } from './types.ts'
import { BUILDINGS } from '../../sim/constants.ts'
import { hashInts } from '../../sim/core/rng.ts'
import { planSettlement, SIZE, type SettlementPlan } from './settlementLayout.ts'
import { campHome } from './surface/armyCamp.ts'
import { buildForm, formKey } from './surface/buildingsForms.ts'
import { createEffects, type Effects, type FireSource, type SmokeSource } from './surface/buildingsEffects.ts'
import { createGround, growCrops, type Ground } from './surface/buildingsGround.ts'
import { dress, dressPlain, readSetting, type Setting } from './surface/buildingsLook.ts'
import { buildingMaterial, type BuildingUniforms, type SharedUniforms } from './surface/buildingsMaterial.ts'
import { acquireTextures, releaseTextures } from './surface/buildingsTextures.ts'

/** One thing in the batch. */
interface Item { key: string; form: string; data: Float32Array; matrix: THREE.Matrix4; x: number; y: number; z: number; r: number; id: number; far: boolean; picks: boolean }
interface FormEntry { near: number; far: number; top: number; radius: number }

/** Where smoke leaves a form, in its own frame. */
const VENT: Record<string, readonly (readonly [number, number])[]> = {
  house: [[2.1, -0.95]], hut: [[0, 0]], hearth: [[0, 0]], forge: [[1.6, -2.4]], workshop: [[3.2, -1.4]], hall: [[-7.2, 0]], palace: [[4, -11.4]], apartment: [[0.6, -3]], factory: [[14.9, -11.4]],
}
const POWER = { coal: [[-14, -9], [-4, -9]], nuclear: [[-12, -9], [10, -9]], solar: [] } as const
const NEAR: Record<Quality, number> = { low: 60, medium: 120, high: 210 }

const q0 = new THREE.Quaternion(), v0 = new THREE.Vector3(), v1 = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0), c0 = new THREE.Color(), hitAt = new THREE.Vector3()

/** Procedural buildings, roads, walls, fields, fires. About five draw calls whatever the size of the town. */
export function createSurfaceBuildings(): SurfaceLayer {
  let scene: THREE.Scene | null = null, eye: THREE.PerspectiveCamera | null = null
  let shared: SharedUniforms, own: BuildingUniforms, material: THREE.MeshStandardMaterial, ground: Ground, effects: Effects
  let batch: THREE.BatchedMesh | null = null
  let quality: Quality = 'high'
  let world: World | null = null, place: Place | null = null, plan: SettlementPlan | null = null, set: Setting | null = null
  let shown = '', items: Item[] = [], byKey = new Map<string, Item>(), forms = new Map<string, FormEntry>()
  const lastEye = new THREE.Vector3(1e9, 0, 0), wind = new THREE.Vector2(1, 0)

  const capacity = { items: 0, vertices: 0, indices: 0 }
  /** Room for more instances and shapes; the batch copies what it already holds. */
  const reserve = (count: number): THREE.BatchedMesh => {
    if (!batch) {
      Object.assign(capacity, { items: Math.max(256, Math.ceil(count * 1.3)), vertices: 120_000, indices: 180_000 })
      batch = new THREE.BatchedMesh(capacity.items, capacity.vertices, capacity.indices, material)
      batch.sortObjects = false
      batch.frustumCulled = false
      batch.castShadow = batch.receiveShadow = true
      batch.renderOrder = 3
      scene!.add(batch)
      resizeData()
    } else if (count > capacity.items) {
      capacity.items = Math.ceil(count * 1.3)
      batch.setInstanceCount(capacity.items)
      resizeData()
    }
    return batch
  }
  const resizeData = (): void => {
    const side = Math.ceil(Math.sqrt(capacity.items * 4) / 4) * 4, old = own.uInst.value, data = new Float32Array(side * side * 4)
    data.set((old.image.data as Float32Array).subarray(0, Math.min(data.length, (old.image.data as Float32Array).length)))
    old.dispose()
    own.uInst.value = new THREE.DataTexture(data, side, side, THREE.RGBAFormat, THREE.FloatType)
    own.uInst.value.needsUpdate = true
  }
  const form = (key: string): FormEntry => {
    const known = forms.get(key)
    if (known) return known
    const add = (fine: boolean): { id: number; g: THREE.BufferGeometry } => {
      const g = buildForm(key, fine), nv = g.attributes['position']!.count, ni = g.index!.count
      if (batch!.unusedVertexCount < nv || batch!.unusedIndexCount < ni) {
        capacity.vertices = Math.ceil((capacity.vertices + nv) * 1.5); capacity.indices = Math.ceil((capacity.indices + ni) * 1.5)
        batch!.setGeometrySize(capacity.vertices, capacity.indices)
      }
      return { id: batch!.addGeometry(g), g }
    }
    const near = add(true), far = add(false)
    near.g.computeBoundingSphere(); near.g.computeBoundingBox()
    const entry = { near: near.id, far: far.id, top: near.g.boundingBox!.max.y, radius: near.g.boundingSphere!.radius }
    near.g.dispose(); far.g.dispose()
    forms.set(key, entry)
    return entry
  }

  /** Lists everything that should stand here now. */
  const survey = (p: SettlementPlan, st: Setting, f: TerrainField): { list: Item[]; smoke: SmokeSource[]; fires: FireSource[] } => {
    const list: Item[] = [], smoke: SmokeSource[] = [], fires: FireSource[] = []
    const add = (formName: string, data: Float32Array, x: number, y: number, z: number, rot: number, sx: number, sy: number, sz: number, picks = false): Item => {
      const it: Item = { key: `${formName}|${x.toFixed(1)}|${z.toFixed(1)}|${rot.toFixed(2)}`, form: formName, data, matrix: new THREE.Matrix4().compose(v0.set(x, y, z), q0.setFromAxisAngle(UP, rot), v1.set(sx, sy, sz)), x, y, z, r: 0, id: -1, far: false, picks }
      list.push(it)
      return it
    }
    const style = st.style.roof
    p.buildings.forEach((b) => {
      const look = dress(b, st), name = BUILDINGS[b.kind]!
      // The land takes the lightest remains first.
      if (st.ended && (hashInts(b.seed, 40) & 1023) / 1024 > Math.exp(-st.yearsEmpty / (look.form.endsWith('stone') ? 1400 : look.form.endsWith('timber') ? 160 : 60))) return
      const [w, d] = SIZE[name], sy = look.height > 0 ? Math.max(0.85, Math.min(1.2, b.h / look.height)) : 0.94 + ((b.seed >>> 3) & 63) / 520
      const sx = name === 'house' ? Math.max(0.82, Math.min(1.18, b.w / w)) : b.w / w, sz = name === 'house' ? sx : b.d / d
      add(look.form, look.data, b.x, b.y, b.z, b.rot, sx, sy, sz, true)
      const c = Math.cos(b.rot), s = Math.sin(b.rot)
      const lift = (lx: number, lz: number): { x: number; z: number } => ({ x: b.x + (lx * c + lz * s) * sx, z: b.z + (-lx * s + lz * c) * sz })
      const e = form(look.form)
      if (look.burning) {
        const at = lift(0, 0), top = b.y + Math.min(e.top * sy, 14)
        fires.push({ ...at, y: top - 0.8, size: Math.min(6.5, 2.2 + b.w * 0.3), seed: b.seed, blaze: true })
        smoke.push({ ...at, y: top, kind: 'blaze', seed: b.seed })
      } else if (look.smoke !== 'none') {
        const vents = name === 'power_plant' ? POWER[look.form.split(':')[5] as keyof typeof POWER] ?? [] : VENT[name] ?? [[0, 0]]
        const kind = look.smoke === 'hearth' && name !== 'hearth' ? 'chimney' : look.smoke
        for (const [lx, lz] of vents) smoke.push({ ...lift(lx, lz), y: name === 'hearth' ? b.y + 0.7 : b.y + e.top * sy - 0.15, kind, seed: hashInts(b.seed, lx * 10) })
      }
      if (name === 'forge' && st.inhabited && !look.burning) fires.push({ ...lift(1.6, -2.15), y: b.y + 1.05, size: 0.7, seed: b.seed, blaze: false })
      if (name === 'hearth' && st.inhabited) fires.push({ x: b.x, y: b.y + 0.12, z: b.z, size: 1.05, seed: b.seed, blaze: false })
    })
    const era = st.tier
    for (const q of p.fixtures) {
      const v = q.seed % 2
      let key = formKey(q.type, style, 1, 1, 0), wall: Parameters<typeof dressPlain>[2] = 'planks', bob = 0, y = q.y
      if (q.type === 'tent') { key = formKey('tent', style, 0, 1, q.seed % 5 < 3 ? 0 : 1); wall = 'hide' }
      else if (q.type === 'stall') key = formKey('stall', style, 1, 1, v)
      else if (q.type === 'campfire') { fires.push({ x: q.x, y: q.y + 0.12, z: q.z, size: 1.1, seed: q.seed, blaze: false }); smoke.push({ x: q.x, y: q.y + 0.7, z: q.z, kind: 'hearth', seed: q.seed }) }
      else if (q.type === 'boat') { const t = st.knows('steam_engine') ? 4 : st.knows('shipbuilding') ? 2 : st.knows('sail') ? 1 : 0; key = formKey('boat', style, t, 1, 0, t === 0 ? 'plain' : ''); bob = 1 }
      else if (q.type === 'train') key = formKey('train', style, Math.min(5, Math.max(4, era)), 1, 0, q.size > 0 ? 'engine' : 'car')
      else if (q.type === 'pier') y = Math.max(f.seaY, f.waterAt(q.x, q.z) > -1e6 ? f.waterAt(q.x, q.z) : f.seaY) + 0.1
      const size = q.type === 'tent' || q.type === 'haystack' ? q.size : 1
      add(key, dressPlain(st, q.seed, wall, 'thatch', bob), q.x, y, q.z, q.rot, size, size, size)
    }
    if (p.walls) wallPieces(p, st, f, add)
    for (const line of p.aqueducts) {
      const [x0 = 0, z0 = 0, x1 = 0, z1 = 0] = line, len = Math.hypot(x1 - x0, z1 - z0), n = Math.round(len / 8), rot = -Math.atan2(z1 - z0, x1 - x0)
      // The channel is level: it clears the highest ground on its way.
      let top = -Infinity
      for (let i = 0; i <= n; i++) top = Math.max(top, f.heightAt(x0 + ((x1 - x0) * i) / n, z0 + ((z1 - z0) * i) / n))
      for (let i = 0; i < n; i++) { const t = (i + 0.5) / n; add(formKey('span', style, 2), dressPlain(st, i, 'ashlar'), x0 + (x1 - x0) * t, top + 3.2 + t * 0.6, z0 + (z1 - z0) * t, rot, len / n / 8, 1, 1) }
    }
    return { list, smoke, fires }
  }
  type Add = (form: string, data: Float32Array, x: number, y: number, z: number, rot: number, sx: number, sy: number, sz: number) => Item
  const wallPieces = (p: SettlementPlan, st: Setting, f: TerrainField, add: Add): void => {
    const w = p.walls!, pts = w.points, n = pts.length / 2, stone = st.tier >= 2, style = st.style.roof, sy = stone ? w.height / 6.2 : 1
    const mat = stone ? (st.dry ? 'mudbrick' : st.tier >= 3 ? 'ashlar' : 'rubble') : 'logs', roof = st.tier >= 3 ? 'tile' : 'thatch'
    const ended = (i: number): boolean => st.ended && (hashInts(i, 91) & 1023) / 1024 > Math.exp(-st.yearsEmpty / (stone ? 1600 : 70))
    // Unkept stone loses its roofs first, then its height.
    const bare = st.ended && st.yearsEmpty > 25, crown = bare ? 'flat' : style, left = (i: number): number => (bare ? sy * (1 - Math.min(0.62, 0.1 + st.yearsEmpty / 700) * ((hashInts(i, 92) & 255) / 255)) : sy)
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, x0 = pts[i * 2]!, z0 = pts[i * 2 + 1]!, x1 = pts[j * 2]!, z1 = pts[j * 2 + 1]!, mx = (x0 + x1) / 2, mz = (z0 + z1) / 2, len = Math.hypot(x1 - x0, z1 - z0)
      if (len < 0.5 || len > 30 || !f.walkable(mx, mz) || ended(i) || w.gates.some((g) => Math.hypot(g.x - mx, g.z - mz) < 5.5 + len * 0.4)) continue
      const rot = Math.atan2(mx - p.center.x, mz - p.center.z), dir = -Math.atan2(z1 - z0, x1 - x0)
      // Turn the piece so that its outer face looks away from the town.
      const face = Math.cos(dir - rot) >= 0 ? dir : dir + Math.PI
      const y = Math.min(f.heightAt(x0, z0), f.heightAt(x1, z1))
      add(formKey(stone ? 'rampart' : 'palisade', style, 2), dressPlain(st, i % 3, mat), mx, y, mz, face, (len + 0.5) / 7, left(i), 1)
      if (stone && i % 5 === 2) add(formKey('tower', crown, 2), dressPlain(st, i % 3, mat, roof), x0, f.heightAt(x0, z0), z0, face, 1, left(i + 7), 1)
    }
    for (const g of w.gates) add(formKey(stone ? 'gate' : 'timbergate', crown, 2), dressPlain(st, 1, mat, roof), g.x, f.heightAt(g.x, g.z), g.z, Math.atan2(g.x - p.center.x, g.z - p.center.z), 1, left(3), 1)
  }

  const write = (it: Item): void => {
    const arr = own.uInst.value.image.data as Float32Array
    arr.set(it.data, it.id * 16)
    own.uInst.value.needsUpdate = true
  }
  /** Brings the batch in line with the list, touching only what changed. */
  const sync = (list: Item[]): void => {
    const b = reserve(list.length), next = new Map<string, Item>()
    for (const it of list) next.set(it.key, it)
    for (const [k, it] of byKey) if (!next.has(k)) b.deleteInstance(it.id)
    for (const [k, it] of next) {
      const e = form(it.form), old = byKey.get(k)
      it.r = e.radius
      if (old) { it.id = old.id; it.far = old.far; if (same(old.data, it.data) && old.matrix.equals(it.matrix)) continue }
      else { it.id = b.addInstance(e.far); it.far = true }
      b.setMatrixAt(it.id, it.matrix)
      write(it)
    }
    items = [...next.values()]
    byKey = next
    lastEye.x = 1e9
  }
  const same = (a: Float32Array, b: Float32Array): boolean => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true }
  /** Swaps detailed and distant shapes when the eye has moved. */
  const detail = (eye: THREE.Vector3): void => {
    if (!batch || eye.distanceToSquared(lastEye) < 64) return
    lastEye.copy(eye)
    const limit = NEAR[quality]
    for (const it of items) {
      const d = Math.hypot(it.x - eye.x, it.y - eye.y, it.z - eye.z) - it.r * 2, far = it.far ? d > limit * 0.92 : d > limit
      if (far !== it.far) { it.far = far; const e = forms.get(it.form)!; batch.setGeometryIdAt(it.id, far ? e.far : e.near) }
    }
  }

  const clear = (): void => {
    if (batch) { batch.removeFromParent(); batch.dispose(); batch = null }
    items = []; byKey = new Map(); forms = new Map(); shown = ''; plan = null; set = null
  }
  const rebuild = (): void => {
    if (!scene || !world || !place) return
    const here = place.settlementId ? world.settlements.get(place.settlementId) : undefined, home = here ? undefined : campHome(world, place.cell)
    // In open country only armies camp, in the tents they brought from home.
    const s = here ?? (home && { ...home, cell: place.cell, besiegedBy: 0, endedTick: -1, population: 1 })
    if (!s) { if (batch) sync([]); plan = null; set = null; ground.mesh.visible = false; effects.build([], [], quality); return }
    const p = planSettlement(world, here ? here.id : 0, place.field)
    const st = readSetting(world, s, place.field, p.center.x, p.center.z)
    // Everything the look depends on besides the plan itself.
    const key = [st.tier, st.style.roof, st.style.wall, st.style.trim, st.style.cloth, st.style.accent, st.burning.toFixed(2), st.broken.toFixed(2), st.ended, st.inhabited, st.ended ? Math.floor(st.yearsEmpty / 5) : 0, st.dry, st.cold, st.wooded, s.known.join()].join('|')
    shared.uSnow.value = st.snow
    if (p === plan && key === shown) return
    plan = p; shown = key; set = st
    ground.mesh.visible = true
    shared.uSoil.value.copy(st.soil)
    own.uCloth.value.setHex(st.style.cloth); own.uAccent.value.setHex(st.style.accent)
    own.uGlazed.value = st.knows('glassmaking') ? 1 : 0; own.uElectric.value = st.knows('electricity') ? 1 : 0
    reserve(1)
    const { list, smoke, fires } = survey(p, st, place.field)
    sync(list)
    ground.build(p, st, place.field)
    effects.build(smoke, fires, quality)
  }

  return {
    name: 'surfaceBuildings',
    init(into, camera, ctx) {
      scene = into; eye = camera
      quality = ctx.quality
      const tex = acquireTextures(quality === 'low' ? 2 : quality === 'medium' ? 4 : 8)
      shared = {
        uKit: { value: tex }, uTime: { value: 0 }, uNight: { value: 0 }, uAwake: { value: 0 }, uSnow: { value: 0 }, uWet: { value: 0 }, uWind: { value: 0.3 },
        uSky: { value: new THREE.Color(0.4, 0.5, 0.6) }, uSoil: { value: new THREE.Color(0x77603f) }, uSunCol: { value: new THREE.Color() },
      }
      const empty = new THREE.DataTexture(new Float32Array(16), 2, 2, THREE.RGBAFormat, THREE.FloatType)
      own = { uInst: { value: empty }, uGlazed: { value: 0 }, uElectric: { value: 0 }, uCloth: { value: new THREE.Color() }, uAccent: { value: new THREE.Color() } }
      material = buildingMaterial(shared, own)
      ground = createGround(shared)
      effects = createEffects(shared, wind, quality)
      into.add(ground.mesh, effects.group)
    },
    setWorld(w) { world = w; if (place) { place = { ...place, world: w }; rebuild() } },
    setPlace(next) {
      if (!place || next.cell !== place.cell || next.settlementId !== place.settlementId || next.field !== place.field) {
        // Shapes are kept for the next town; only a long journey through many styles empties the store.
        plan = null; shown = ''
        if (forms.size > 240) clear()
      }
      place = next; world = next.world
      rebuild()
    },
    update(_dt, ctx: ViewContext, _state: AppState) {
      if (!scene || !eye || !plan || !set) return
      const day = THREE.MathUtils.smoothstep(ctx.sun.y, -0.1, 0.12), night = 1 - day, h = ctx.hour
      shared.uTime.value = ctx.time
      shared.uNight.value = night
      // People rise before the sun, sit up after it sets, and mostly sleep from eleven to five.
      const evening = THREE.MathUtils.smoothstep(h, 16.5, 18.5) * (1 - THREE.MathUtils.smoothstep(h, 21.5, 23.5)), morning = THREE.MathUtils.smoothstep(h, 4.5, 6) * (1 - THREE.MathUtils.smoothstep(h, 7.5, 9))
      shared.uAwake.value = Math.max(0.1, evening * 0.78, morning * 0.5)
      shared.uWet.value = Math.min(1, ctx.weather.rain * 1.4 + ctx.weather.storm * 0.5)
      shared.uSnow.value = Math.max(set.snow, ctx.weather.snow * 0.6)
      shared.uWind.value = ctx.weather.wind
      const low = 1 - THREE.MathUtils.smoothstep(ctx.sun.y, 0, 0.35), cloud = ctx.weather.cloud
      shared.uSky.value.setRGB(0.3, 0.42, 0.6).lerp(c0.setRGB(0.5, 0.53, 0.56), cloud).lerp(c0.setRGB(0.62, 0.42, 0.3), low * 0.45).multiplyScalar(0.02 + day * 0.98)
      shared.uSunCol.value.copy(ctx.sunColor).multiplyScalar(day * (1 - cloud * 0.55) * 1.3)
      // Smoke drifts with the wind of the sky; the prevailing wind the town was planned for stands in where there is no sky.
      const blow = (scene.userData['sky'] as SkyState | undefined)?.wind
      if (blow && blow.lengthSq() > 0.01) wind.copy(blow).normalize()
      else wind.set(plan.downwind.x, plan.downwind.z)
      growCrops(ground.own, ctx.seasonPhase, (world!.planet.grid.lat[place!.cell] ?? 0) < 0)
      effects.update(eye, night, Math.max(0.25, evening, morning, set.cold ? 0.7 : 0), ctx.time)
      detail(eye.position)
    },
    pick(ray) {
      if (!plan || !place) return null
      let best = Infinity
      for (const it of items) {
        if (!it.picks) continue
        const r = Math.max(2, it.r * 0.8), t = v0.set(it.x, it.y + r * 0.5, it.z).sub(ray.ray.origin).dot(ray.ray.direction)
        if (t > 0 && t < best && v1.copy(ray.ray.direction).multiplyScalar(t).sub(v0).lengthSq() < r * r) best = t
      }
      if (best === Infinity) return null
      const selection: Selection = { kind: 'settlement', id: place.settlementId }
      return { selection, distance: best, point: ray.ray.at(best, hitAt).clone() }
    },
    dispose() {
      if (!scene) return
      clear()
      ground.dispose(); effects.dispose(); material.dispose(); own.uInst.value.dispose(); releaseTextures()
      scene = null
    },
  }
}
