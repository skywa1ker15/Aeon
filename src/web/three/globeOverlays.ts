import * as THREE from 'three'
import { nearestCell } from '../../sim/core/grid.ts'
import type { World } from '../../sim/types.ts'
import type { AppState, Selection } from '../state/store.ts'
import { HazardOverlay, KNOWN, VeilOverlay } from './globe/overlayAreas.ts'
import { LabelOverlay } from './globe/overlayLabels.ts'
import { GROUP, MarkOverlay, markZoom, roomFor, type Mark } from './globe/overlayMarks.ts'
import { PathOverlay } from './globe/overlayPaths.ts'
import { groundOf, LIFT, radiusOf, type GroundShape } from './globe/overlayShape.ts'
import { createSharedUniforms } from './globe/overlayShared.ts'
import { TerritoryOverlay } from './globe/overlayTerritory.ts'
import type { SceneLayer, ViewContext } from './types.ts'

const FINE = { low: 2, medium: 3, high: 4 } as const
/** Shortest time in seconds between two rebuilds of the same part while a private copy runs fast. */
const REST = 0.4
/** Clicking this close to a sign, in px beyond its edge, still hits it. */
const REACH = 5

/** Territories, borders, settlements, trade and migration routes, armies, hazards, exploration veil, landmarks, names. */
export function createGlobeOverlays(): SceneLayer { return new GlobeOverlays() }

class GlobeOverlays implements SceneLayer {
  readonly name = 'globeOverlays'
  private readonly shared = createSharedUniforms()
  private readonly group = new THREE.Group()
  private scene: THREE.Scene | null = null
  private camera!: THREE.PerspectiveCamera
  private territory!: TerritoryOverlay
  private paths!: PathOverlay
  private marks!: MarkOverlay
  private labels!: LabelOverlay
  private hazards!: HazardOverlay
  private veil!: VeilOverlay
  private world: World | null = null
  private ground: GroundShape | null = null
  private fine = 4
  /** Parts whose source may have changed since they were built. */
  private readonly pending = new Set<string>()
  private built = false
  private clock = 0
  private readonly restUntil = new Map<string, number>()
  /** View size in CSS px. */
  private readonly size = new THREE.Vector2(1, 1)
  /** What the rings and the veil were last computed for. */
  private focus: { selection: Selection | null; follow: Selection | null; world: World | null } = { selection: null, follow: null, world: null }
  private hint = 0
  private overlays: AppState['overlays'] | null = null
  private readonly point = new THREE.Vector3()
  /** The only parts that do real work, in dependency order: names need marks. */
  private readonly jobs: { name: string; wanted(o: AppState['overlays']): boolean; run(w: World, g: GroundShape, s: AppState): boolean }[] = [
    { name: 'territory', wanted: (o) => o.territory, run: (w, g) => this.territory.rebuild(w, g, this.fine) },
    { name: 'marks', wanted: () => true, run: (w, g) => { const changed = this.marks.rebuild(w, g); if (changed) this.focus.world = null; return changed } },
    { name: 'labels', wanted: (o) => o.labels, run: (w, g) => this.labels.rebuild(w, g, this.marks.marks) },
    { name: 'routes', wanted: (o) => o.routes, run: (w, g) => this.paths.rebuildRoutes(w, g) },
    { name: 'moves', wanted: (o) => o.routes || o.armies, run: (w, g, s) => this.paths.rebuildMoves(w, g, { journeys: s.overlays.routes, marches: s.overlays.armies }) },
    { name: 'hazards', wanted: (o) => o.hazards, run: (w, g) => this.hazards.rebuild(w, g, this.fine) },
    { name: 'veil', wanted: (o) => o.exploration, run: (w, g, s) => { const changed = this.veil.rebuild(g, knownTo(w, s.follow ?? s.selection)); if (changed) this.labels.refresh(); return changed } },
  ]

  init(scene: THREE.Scene, camera: THREE.PerspectiveCamera, ctx: ViewContext): void {
    this.scene = scene
    this.camera = camera
    this.fine = FINE[ctx.quality]
    this.territory = new TerritoryOverlay(this.shared)
    this.paths = new PathOverlay(this.shared)
    this.marks = new MarkOverlay(this.shared)
    this.labels = new LabelOverlay(this.shared, Math.min(2, Math.max(1, window.devicePixelRatio || 1)))
    this.hazards = new HazardOverlay(this.shared)
    this.veil = new VeilOverlay(this.shared)
    this.group.name = this.name
    this.group.matrixAutoUpdate = false
    this.group.add(this.territory.mesh, this.hazards.mesh, this.paths.routes, this.paths.moves, this.paths.traffic, this.marks.mesh, this.veil.mesh, this.marks.rings, this.labels.mesh)
    scene.add(this.group)
  }

  setWorld(world: World): void {
    this.world = world
    this.ground = groundOf(world, this.ground)
    for (const j of this.jobs) this.pending.add(j.name)
    this.focus.world = null
  }

  update(dt: number, ctx: ViewContext, state: AppState): void {
    const { world, ground, shared, camera } = this
    if (!world || !ground) return
    if (FINE[ctx.quality] !== this.fine) { this.fine = FINE[ctx.quality]; this.pending.add('territory').add('hazards') }
    if (state.overlays !== this.overlays) { this.overlays = state.overlays; this.pending.add('moves') }
    const moved = state.selection !== this.focus.selection || state.follow !== this.focus.follow
    if (moved) this.pending.add('veil')
    this.clock += dt
    // Everything at once the first time, afterwards at most one real rebuild per frame.
    for (const j of this.jobs) {
      if (!this.pending.has(j.name) || !j.wanted(state.overlays) || (this.restUntil.get(j.name) ?? 0) > this.clock) continue
      this.pending.delete(j.name)
      if (!j.run(world, ground, state) || !this.built) continue
      this.restUntil.set(j.name, this.clock + REST)
      break
    }
    this.built = true

    const alt = Math.max(0.005, camera.position.length() - 1), ratio = ctx.renderer.getPixelRatio()
    ctx.renderer.getDrawingBufferSize(shared.uView.value)
    this.size.copy(shared.uView.value).divideScalar(ratio)
    shared.uDpr.value = ratio
    shared.uTime.value = ctx.time
    shared.uSun.value.copy(ctx.sun)
    shared.uAlt.value = alt
    shared.uPull.value = Math.min(0.012, Math.max(0.003, alt * 0.15))

    const o = state.overlays, routes = o.routes && this.paths.routeCount > 0
    this.territory.mesh.visible = o.territory && !this.territory.empty
    this.hazards.mesh.visible = o.hazards && !this.hazards.empty
    this.paths.routes.visible = this.paths.traffic.visible = routes
    this.paths.moves.visible = (o.routes || o.armies) && this.paths.moveCount > 0
    this.marks.show.set(o.settlements ? 1 : 0, o.armies ? 1 : 0, o.labels ? 1 : 0, 1)
    this.marks.mesh.visible = this.marks.marks.length > 0
    this.veil.mesh.visible = o.exploration
    this.labels.mesh.visible = o.labels
    const civ = state.selection?.kind === 'civ' ? state.selection.id : state.follow?.kind === 'civ' ? state.follow.id : 0
    // A climate map under the territories stays readable: only borders and a trace of tint remain.
    this.territory.style(o.climate === 'none' ? 1 : 0.3, civ)
    if (moved || this.focus.world !== world) {
      this.focus = { selection: state.selection, follow: state.follow, world }
      this.marks.ring(this.locate(state.selection, state), sameSelection(state.follow, state.selection) ? null : this.locate(state.follow, state))
    }
    if (o.labels) this.labels.update(dt, camera, this.size.x, this.size.y, markZoom(alt), state.selection, o.exploration ? this.veil.known : null)
  }

  /** Where a selection is on the globe: its own sign when it has one, otherwise a plain spot. */
  private locate(sel: Selection | null, state: AppState): Mark | null {
    const w = this.world!
    if (!sel) return null
    const mark = (kind: Selection['kind'], id: number): Mark | undefined => this.marks.marks.find((m) => m.selection.kind === kind && m.selection.id === id)
    const spot = (cell: number | undefined): Mark | null => {
      if (cell === undefined || cell < 0 || cell >= w.planet.grid.count) return null
      const r = radiusOf(this.ground!, cell) + LIFT * 2, p = w.planet.grid.pos
      return { cell, x: p[cell * 3]! * r, y: p[cell * 3 + 1]! * r, z: p[cell * 3 + 2]! * r, kind: 0, group: GROUP.always, size: 5, reach: 9, weight: 0, color: 0, alpha: 1, dx: 0, dy: 0, capital: false, besieged: false, selection: sel }
    }
    const town = (id: number | undefined): Mark | null => (id ? mark('settlement', id) ?? spot(w.settlements.get(id)?.cell) : null)
    switch (sel.kind) {
      case 'settlement': return town(sel.id)
      case 'person': { const row = w.people.row(sel.id); return row >= 0 ? town(w.people.settlement[row]) : null }
      case 'civ': return town(w.civs.get(sel.id)?.capitalId)
      case 'war': return mark('war', sel.id) ?? null
      case 'cell': return spot(sel.id)
      case 'event': return mark('event', sel.id) ?? spot((state.events.find((e) => e.id === sel.id) ?? w.history.recent.find((e) => e.id === sel.id) ?? w.history.landmarks.find((e) => e.id === sel.id))?.cell)
      default: return null
    }
  }

  pick(ray: THREE.Raycaster): { selection: Selection; distance: number; point: THREE.Vector3 } | null {
    const { world, camera, overlays, size, point } = this
    if (!world || !overlays) return null
    const { origin, direction } = ray.ray, zoom = markZoom(origin.length() - 1), focal = size.y * 0.5 * camera.projectionMatrix.elements[5]!
    point.copy(origin).add(direction).project(camera)
    const px = (point.x * 0.5 + 0.5) * size.x, py = (point.y * 0.5 + 0.5) * size.y
    let best: Mark | null = null, bestGap = REACH
    for (const m of this.marks.marks) {
      if (this.marks.show.getComponent(m.group) === 0 || (overlays.exploration && this.veil.known[m.cell]! < KNOWN)) continue
      const dx = origin.x - m.x, dy = origin.y - m.y, dz = origin.z - m.z, away = Math.hypot(dx, dy, dz)
      if ((dx * m.x + dy * m.y + dz * m.z) / away < 0.06 || (m.reach / away) * focal < roomFor(m.size * zoom)) continue
      point.set(m.x, m.y, m.z).project(camera)
      const gap = Math.hypot((point.x * 0.5 + 0.5) * size.x + m.dx * zoom - px, (point.y * 0.5 + 0.5) * size.y + m.dy * zoom - py) - m.size * zoom
      if (gap < bestGap) { bestGap = gap; best = m }
    }
    if (best) { const at = new THREE.Vector3(best.x, best.y, best.z); return { selection: best.selection, distance: at.distanceTo(origin), point: at } }
    const label = overlays.labels ? this.labels.at(px, py) : null
    if (label?.selection) { const at = new THREE.Vector3(label.x, label.y, label.z); return { selection: label.selection, distance: at.distanceTo(origin), point: at } }
    if (!overlays.territory) return null
    // The ground: meet the sphere at sea level, then once more at the height of the cell found there.
    let radius = 1, distance = 0
    for (let i = 0; i < 2; i++) {
      const b = origin.dot(direction), q = b * b - origin.lengthSq() + radius * radius
      if (q < 0) return null
      distance = -b - Math.sqrt(q)
      if (distance < 0) return null
      point.copy(origin).addScaledVector(direction, distance).normalize()
      this.hint = nearestCell(world.planet.grid, point.x, point.y, point.z, this.hint)
      radius = radiusOf(this.ground!, this.hint)
    }
    const owner = world.planet.owner[this.hint]!
    return owner && world.civs.has(owner) ? { selection: { kind: 'civ', id: owner }, distance, point: point.clone().multiplyScalar(radius) } : null
  }

  dispose(): void {
    this.scene?.remove(this.group)
    this.group.clear()
    for (const part of [this.territory, this.paths, this.marks, this.labels, this.hazards, this.veil]) part?.dispose()
    this.shared.tNoise.value.dispose()
    this.world = this.ground = null
    this.pending.clear()
  }
}

const sameSelection = (a: Selection | null, b: Selection | null): boolean => a?.kind === b?.kind && a?.id === b?.id

/** The knowledge the veil shows: that of the followed or selected people, otherwise of all humanity together. */
function knownTo(w: World, who: Selection | null): Uint32Array[] {
  const bits = (id: number | undefined): Uint32Array[] => { const m = id ? w.maps.get(id) : undefined; return m ? [m.cells] : [] }
  const row = who?.kind === 'person' ? w.people.row(who.id) : -1
  const s = who?.kind === 'settlement' ? w.settlements.get(who.id) : row >= 0 ? w.settlements.get(w.people.settlement[row]!) : undefined
  const civ = who?.kind === 'civ' ? w.civs.get(who.id) : s ? w.civs.get(s.civId) : undefined
  const own = [...bits(civ?.mapId), ...bits(s?.mapId)]
  if (own.length > 0) return own
  const living = new Set<number>()
  for (const x of w.civs) if (x.endedTick < 0) living.add(x.mapId)
  for (const x of w.settlements) if (x.endedTick < 0) living.add(x.mapId)
  return [...living].flatMap(bits)
}
