import * as THREE from 'three'
import type { Species, World } from '../../sim/types.ts'
import type { Place, SurfaceLayer, ViewContext } from './types.ts'
import { buildBody } from './surface/faunaBodies.ts'
import type { Body } from './surface/faunaBodies.ts'
import { FaunaBatch, pickAnimal } from './surface/faunaBatch.ts'
import { FaunaLife } from './surface/faunaLife.ts'
import { huntersOf, PASTURE, rosterFor } from './surface/faunaRoster.ts'
import type { Entry } from './surface/faunaRoster.ts'

/** Animals drawn at once, and the on-screen size in pixels from which the detailed body is used. */
const LIMITS = { low: { animals: 110, near: 170 }, medium: { animals: 220, near: 90 }, high: { animals: 340, near: 55 } } as const
/** Milliseconds per frame spent on shaping new bodies while arriving at a place. */
const SHAPING_MS = 8

const entryKey = (e: Entry): string => `${e.species.id}${e.stock ? 's' : 'w'}`
/** Everything that shapes a body. Species keep their id for life, so this rarely changes. */
const bodyKey = (s: Species): string => [s.id, s.guild, s.bodyMassKg, ...Object.values(s.look)].join('|')

/** A settlement that merely changes a little keeps its animals where they are; real growth or new pastures move them. */
const outgrown = (a: Place, b: Place): boolean => {
  const pens = (p: Place): number => p.layout?.buildings.filter((x) => x.kind === PASTURE).length ?? 0
  return Math.abs((a.layout?.radius ?? 0) - (b.layout?.radius ?? 0)) > 15 || pens(a) !== pens(b)
}

/**
 * The animals that really live here: wild species with a living population in this ecoregion and the
 * waters beside it, and the settlement's livestock. See faunaRoster.ts for how many are drawn.
 */
export function createSurfaceFauna(): SurfaceLayer {
  let scene: THREE.Scene, camera: THREE.PerspectiveCamera
  let quality: ViewContext['quality'] = 'high'
  let place: Place | null = null, life: FaunaLife | null = null, batch: FaunaBatch | null = null
  let roster: Entry[] = [], present = '', hunters = 0, pending: Species[] = []
  const bodies = new Map<string, Body>(), eye = new THREE.Vector3(), view = new THREE.Vector2()

  const clear = (): void => { batch?.dispose(); batch = null; life = null }
  /** Reads who lives here. Returns true when the set of species changed, not just their numbers. */
  function survey(): boolean {
    if (!place) return false
    roster = rosterFor(place, LIMITS[quality].animals)
    hunters = huntersOf(place.world, place.settlementId)
    const now = roster.map(entryKey).join(',')
    if (now === present) return false
    present = now
    return true
  }
  function arrive(): void {
    pending = roster.map((e) => e.species).filter((s, i, all) => !bodies.has(bodyKey(s)) && all.indexOf(s) === i)
    clear()
  }
  function settle(): void {
    const next = new FaunaLife(place!)
    let slots = 0
    for (const e of roster) { next.add(e, bodies.get(bodyKey(e.species))!, () => slots++); next.setCount(e) }
    life = next
    if (slots === 0) return
    batch = new FaunaBatch([...new Set(next.groups.map((g) => g.body))], slots)
    scene.add(batch.mesh)
  }

  return {
    name: 'surfaceFauna',
    init(s, c, ctx) { scene = s; camera = c; quality = ctx.quality },
    setWorld(world: World) {
      if (!place) return
      place = { ...place, world }
      if (survey()) arrive()
      else if (life) for (const e of roster) life.setCount(e)
    },
    setPlace(next) {
      const moved = !place || place.cell !== next.cell || place.settlementId !== next.settlementId || outgrown(place, next)
      place = next
      if (survey() || moved) arrive()
      else life?.refresh(next)
    },
    update(dt, ctx) {
      if (!place) return
      if (ctx.quality !== quality) { quality = ctx.quality; survey(); if (life) for (const e of roster) life.setCount(e) }
      for (const start = performance.now(); pending.length > 0 && performance.now() - start < SHAPING_MS;) { const s = pending.pop()!; bodies.set(bodyKey(s), buildBody(s)) }
      if (pending.length > 0) return
      if (!life) settle()
      if (!batch || !life) return
      camera.getWorldPosition(eye)
      life.update(ctx.reducedMotion ? 0 : Math.min(dt, 0.1), ctx.time, ctx.hour, Math.max(ctx.weather.storm, ctx.weather.rain * 0.6), hunters, eye)
      const height = ctx.renderer.getDrawingBufferSize(view).y
      batch.write(life.groups, eye, height / (2 * Math.tan((camera.fov * Math.PI) / 360)), LIMITS[quality].near, ctx.time)
    },
    pick(ray) {
      const hit = life && pickAnimal(life.groups, ray.ray)
      return hit && hit.distance <= ray.far ? { selection: { kind: 'species', id: hit.group.entry.species.id }, distance: hit.distance, point: hit.point } : null
    },
    dispose() {
      clear()
      for (const b of bodies.values()) for (const g of b.lods) g.dispose()
      bodies.clear()
      place = null; pending = []; present = ''
    },
  }
}
