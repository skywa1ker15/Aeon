import type * as THREE from 'three'
import type { World } from '../../sim/types.ts'
import type { AppState, Selection } from '../state/store.ts'

export type Quality = 'low' | 'medium' | 'high'
/** Shared by every layer; owned by WorldView. */
export interface ViewContext {
  renderer: THREE.WebGLRenderer
  quality: Quality
  /** Unit vector toward the sun, in the space of the layer's scene. */
  sun: THREE.Vector3
  sunColor: THREE.Color
  /** 0..24 local solar time at the camera focus. */
  hour: number
  /** 0..4, continuous season position. */
  seasonPhase: number
  /** Seconds since start; frozen when reduced motion is on. */
  time: number
  /** Weather at the focus cell, 0..1 each, derived from real cell state and hazards. */
  weather: { rain: number; snow: number; fog: number; wind: number; cloud: number; storm: number; smoke: number; ash: number }
  reducedMotion: boolean
}
/** One independently built piece of a scene. Dispose everything you create. */
export interface SceneLayer {
  name: string
  /** Called once. Add objects to `scene`. */
  init(scene: THREE.Scene, camera: THREE.PerspectiveCamera, ctx: ViewContext): void
  /** World content changed (new snapshot, new sandbox state). Must be cheap when nothing relevant changed. */
  setWorld(world: World, rev: number): void
  update(dt: number, ctx: ViewContext, state: AppState): void
  /** Entity under the pointer, nearest first, or null. */
  pick?(ray: THREE.Raycaster): { selection: Selection; distance: number; point: THREE.Vector3 } | null
  dispose(): void
}
/** Surface layers also learn where they are. */
export interface SurfaceLayer extends SceneLayer {
  setPlace(place: Place): void
}
/** The local stage: a flat tangent patch centred on one cell. Units are metres, +X east, +Z south, +Y up. */
export interface Place { world: World; cell: number; settlementId: number; field: TerrainField; layout: SettlementLayout | null }
/** Deterministic local terrain. Neighbouring planet cells are compressed to CELL_SPACING metres apart. */
export interface TerrainField {
  cell: number
  /** Half-size of the detailed area in metres. */
  extent: number
  /** Water surface height; the ground is relative to it. */
  seaY: number
  heightAt(x: number, z: number): number
  /** Surface water height at a point, or -Infinity on dry land. */
  waterAt(x: number, z: number): number
  normalAt(x: number, z: number, out: THREE.Vector3): THREE.Vector3
  /** Blended biome weights and ground values. */
  sample(x: number, z: number): { biome: number; forest: number; vegetation: number; moisture: number; snow: number; farmed: number; temp: number; river: number }
  /** True when a building or person can stand here. */
  walkable(x: number, z: number): boolean
}
export const CELL_SPACING = 5000
export interface PlacedBuilding { kind: number; x: number; z: number; y: number; rot: number; w: number; d: number; h: number; seed: number; wealth: number }
export interface SettlementLayout {
  settlementId: number
  /** Metres. */
  radius: number
  center: { x: number; z: number }
  buildings: PlacedBuilding[]
  /** Polylines [x, z, x, z, ...] with width. */
  roads: { points: number[]; width: number }[]
  walls: { points: number[]; height: number; gates: { x: number; z: number }[] } | null
  fields: { x: number; z: number; w: number; d: number; rot: number; crop: number }[]
  /** Open places where people gather. */
  plazas: { x: number; z: number; r: number }[]
}
