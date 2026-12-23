/**
 * The planet surface at unit radius: relief, seasons, sea, ice, rivers, night lights and the climate overlays.
 * Cell state is blended into cube maps when it changes (planetBake) and shaded per pixel (planetShader);
 * three draw calls per frame: ground, rivers, towns.
 */
import * as THREE from 'three'
import { nearestCell, type Grid } from '../../sim/core/grid.ts'
import type { World } from '../../sim/types.ts'
import type { AppState, Overlays } from '../state/store.ts'
import { CellTexture, cubeTarget, PlanetBaker } from './globe/planetBake.ts'
import { PlanetChunks } from './globe/planetChunks.ts'
import { shoreCells, writeCells, writeTint } from './globe/planetColor.ts'
import { createNoiseTexture } from './globe/planetNoise.ts'
import { buildRivers, riverKey } from './globe/planetRivers.ts'
import { createPlanetMaterial, createPlanetUniforms, createRiverMaterial, createTownMaterial } from './globe/planetShader.ts'
import { radiusAt, refreshShape, type PlanetShape } from './globe/planetShape.ts'
import { buildTowns, townKey } from './globe/planetTowns.ts'
import type { Quality, SceneLayer, ViewContext } from './types.ts'

const LEVELS = {
  low: { form: 320, cells: 256, detail: 0.32, defines: { SHADOWS: 0, FINE: 0, FADE: 0 } },
  medium: { form: 512, cells: 320, detail: 0.24, defines: { SHADOWS: 0, FINE: 1, FADE: 1 } },
  high: { form: 768, cells: 384, detail: 0.19, defines: { SHADOWS: 1, FINE: 1, FADE: 1 } },
} as const satisfies Record<Quality, unknown>
/** Seconds to blend from one state of the world to the next; also the shortest time between two updates. */
const FADE = 0.6

type Cube = THREE.WebGLCubeRenderTarget
interface Maps { form: Cube; slope: Cube; ground: [Cube, Cube]; life: [Cube, Cube] }

export function createGlobePlanet(): SceneLayer {
  const uniforms = createPlanetUniforms(), noise = createNoiseTexture()
  const material = createPlanetMaterial(uniforms), riverMaterial = createRiverMaterial(uniforms), townMaterial = createTownMaterial(uniforms)
  const chunks = new PlanetChunks()
  const ground = new THREE.Mesh(chunks.geometry, material), rivers = new THREE.Mesh(new THREE.BufferGeometry(), riverMaterial)
  const towns = new THREE.Mesh(new THREE.InstancedBufferGeometry(), townMaterial)
  const square = new THREE.PlaneGeometry(2, 2)
  const meshes = [ground, rivers, towns]
  meshes.forEach((m, i) => { m.name = ['planet:ground', 'planet:rivers', 'planet:towns'][i]!; m.frustumCulled = false; m.matrixAutoUpdate = false; m.renderOrder = i; m.visible = false })
  uniforms.tNoise.value = noise

  let scene: THREE.Scene | null = null, camera: THREE.PerspectiveCamera | null = null, canvas: HTMLCanvasElement | null = null
  let world: World | null = null, rev = -1, stale = false
  let quality: Quality | null = null, maps: Maps | null = null, tintMap: Cube | null = null
  let grid: Grid | null = null, baker: PlanetBaker | null = null, cells: { ground: CellTexture; life: CellTexture; tint: CellTexture } | null = null
  let shape: PlanetShape | null = null, shore: Int32Array[] = [], keys = { rivers: 0, towns: 0 }, shown = ''
  /** Steps left before the newest state can fade in. */
  const work: (() => void)[] = []
  let fading = false, moved = false, tintMode: Overlays['climate'] = 'none'

  const freeMaps = (): void => {
    for (const t of maps ? [maps.form, maps.slope, ...maps.ground, ...maps.life] : []) t.dispose()
    tintMap?.dispose()
    maps = tintMap = null
    tintMode = 'none'
  }
  const freeGrid = (): void => {
    baker?.dispose()
    for (const c of cells ? [cells.ground, cells.life, cells.tint] : []) c.texture.dispose()
    baker = cells = grid = null
    work.length = 0
  }
  const onRestored = (): void => { shape = null; work.length = 0; fading = false; stale = true; tintMode = 'none'; baker?.forget() }

  const setQuality = (q: Quality): void => {
    const l = LEVELS[q]
    freeMaps()
    work.length = 0
    fading = false
    uniforms.uMix.value = 0
    quality = q
    Object.assign(material.defines, l.defines)
    material.needsUpdate = true
    chunks.detail = l.detail
    maps = { form: cubeTarget(l.form, true), slope: cubeTarget(l.form, true), ground: [cubeTarget(l.cells), cubeTarget(l.cells)], life: [cubeTarget(l.cells), cubeTarget(l.cells)] }
    uniforms.tForm.value = maps.form.texture as THREE.CubeTexture
    uniforms.tSlope.value = maps.slope.texture as THREE.CubeTexture
    shape = null
    stale = true
  }
  /** Points the shader at the current pair of maps; index 0 is what is shown. */
  const bindMaps = (m: Maps): void => {
    uniforms.tGroundA.value = m.ground[0].texture as THREE.CubeTexture; uniforms.tGroundB.value = m.ground[1].texture as THREE.CubeTexture
    uniforms.tLifeA.value = m.life[0].texture as THREE.CubeTexture; uniforms.tLifeB.value = m.life[1].texture as THREE.CubeTexture
  }

  /** Lines up what it takes to show the world as it is now. The very first state appears at once; later ones cost one step per frame and fade in. */
  const refresh = (w: World, m: Maps, renderer: THREE.WebGLRenderer): void => {
    stale = false
    if (grid !== w.planet.grid) {
      freeGrid()
      grid = w.planet.grid
      baker = new PlanetBaker(renderer, grid, noise)
      cells = { ground: new CellTexture(grid.count), life: new CellTexture(grid.count), tint: new CellTexture(grid.count) }
      shape = null
    }
    const next = refreshShape(w), first = shape === null || shown !== w.meta.id
    shown = w.meta.id
    if (next.height !== shape?.height) {
      shore = shoreCells(w.planet)
      baker!.sculpt(next, m.form, m.slope)
      chunks.setHeights(next)
      uniforms.uSeed.value.fromArray(next.seed)
      uniforms.uSpacing.value = next.spacing
      keys = { rivers: 0, towns: 0 }
      moved = true
    }
    shape = next
    const back = first || !LEVELS[quality!].defines.FADE ? 0 : 1, c = cells!
    work.push(
      () => {
        writeCells(w.planet, shore, c.ground.data, c.life.data)
        c.ground.texture.needsUpdate = c.life.texture.needsUpdate = true
      },
      () => drawFeatures(w, next),
      () => baker!.splat(c.ground, m.ground[back]),
      () => {
        baker!.splat(c.life, m.life[back])
        bindMaps(m)
        uniforms.uMix.value = 0
        fading = back === 1
        tintMode = 'none'
        ground.visible = true
      },
    )
    if (first) while (work.length) work.shift()!()
  }
  const drawFeatures = (w: World, s: PlanetShape): void => {
    const rk = riverKey(w.planet), tk = townKey(w)
    if (rk !== keys.rivers) {
      rivers.geometry.dispose()
      rivers.geometry = new THREE.BufferGeometry()
      buildRivers(s, rivers.geometry)
      rivers.visible = (rivers.geometry.index?.count ?? 0) > 0
    }
    if (tk !== keys.towns) {
      const g = new THREE.InstancedBufferGeometry()
      g.setAttribute('position', square.getAttribute('position'))
      g.setIndex(square.index)
      buildTowns(w, g)
      towns.geometry.dispose()
      towns.geometry = g
      towns.visible = g.instanceCount > 0
    }
    keys = { rivers: rk, towns: tk }
  }
  const drawTint = (w: World, mode: Exclude<Overlays['climate'], 'none'>): void => {
    tintMap ??= cubeTarget(LEVELS[quality!].cells)
    writeTint(w.planet, mode, shore, cells!.tint.data)
    cells!.tint.texture.needsUpdate = true
    baker!.splat(cells!.tint, tintMap)
    uniforms.tTint.value = tintMap.texture as THREE.CubeTexture
    uniforms.uTintSea.value = mode === 'temperature' || mode === 'rain' ? 1 : 0
    tintMode = mode
  }

  const origin = new THREE.Vector3(), direction = new THREE.Vector3(), point = new THREE.Vector3()
  let pickHint = 0

  return {
    name: 'globePlanet',
    init(s, cam, ctx) {
      scene = s
      camera = cam
      scene.add(...meshes)
      canvas = ctx.renderer.domElement
      canvas.addEventListener('webglcontextrestored', onRestored)
    },
    setWorld(w, r) {
      if (w === world && r === rev) return
      world = w
      rev = r
      stale = true
    },
    update(dt: number, ctx: ViewContext, state: AppState) {
      if (!world || !camera) return
      if (quality !== ctx.quality) setQuality(ctx.quality)
      const m = maps!
      if (fading) {
        uniforms.uMix.value = Math.min(1, uniforms.uMix.value + dt / FADE)
        if (uniforms.uMix.value >= 1) {
          m.ground.reverse(); m.life.reverse()
          bindMaps(m)
          uniforms.uMix.value = 0
          fading = false
        }
      }
      if (work.length) work.shift()!()
      else if (stale && !fading) refresh(world, m, ctx.renderer)

      const mode = state.overlays.climate
      if (mode !== 'none' && mode !== tintMode && !work.length) drawTint(world, mode)
      const goal = mode === 'none' ? 0 : 1, t = uniforms.uTint
      t.value += Math.max(-dt * 3, Math.min(dt * 3, goal - t.value))

      uniforms.uSun.value.copy(ctx.sun)
      uniforms.uSunColor.value.copy(ctx.sunColor)
      uniforms.uTime.value = ctx.time
      ctx.renderer.getDrawingBufferSize(uniforms.uView.value)
      chunks.update(camera, moved)
      moved = false
    },
    pick(ray) {
      if (!world || !shape) return null
      origin.copy(ray.ray.origin)
      direction.copy(ray.ray.direction)
      const b = origin.dot(direction), top = 1 + chunks.top, disc = b * b - origin.lengthSq() + top * top
      if (disc <= 0) return null
      const exit = -b + Math.sqrt(disc), low = b * b - origin.lengthSq() + 1
      let from = Math.max(0, -b - Math.sqrt(disc))
      const to = low > 0 ? -b - Math.sqrt(low) : exit
      if (to <= 0) return null
      // Walk down through the band that mountains can reach, then halve the last step.
      const above = (d: number): boolean => { point.copy(direction).multiplyScalar(d).add(origin); return point.length() > radiusAt(world!, point.x, point.y, point.z) }
      const step = (to - from) / 40
      let hit = low > 0 ? to : -1
      for (let i = 1; i <= 40; i++) if (!above(from + step * i)) { hit = from + step * i; from = hit - step; break }
      if (hit < 0) return null
      for (let i = 0, end = hit; i < 10; i++) { const mid = (from + end) / 2; if (above(mid)) from = mid; else hit = end = mid }
      point.copy(direction).multiplyScalar(hit).add(origin)
      const l = 1 / point.length(), p = world.planet
      const cell = (pickHint = nearestCell(p.grid, point.x * l, point.y * l, point.z * l, pickHint < p.grid.count ? pickHint : 0)), id = p.settlementAt[cell]!
      return { selection: id > 0 ? { kind: 'settlement', id } : { kind: 'cell', id: cell }, distance: hit, point: point.clone() }
    },
    dispose() {
      canvas?.removeEventListener('webglcontextrestored', onRestored)
      scene?.remove(...meshes)
      freeMaps()
      freeGrid()
      for (const x of [material, riverMaterial, townMaterial, noise, square, rivers.geometry, towns.geometry]) x.dispose()
      chunks.dispose()
      scene = camera = world = null
    },
  }
}
