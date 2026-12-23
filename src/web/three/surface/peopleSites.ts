import { BUILDINGS } from '../../../sim/constants.ts'
import type { Building } from '../../../sim/constants.ts'
import type { PlacedBuilding, SettlementLayout, TerrainField } from '../types.ts'
import type { Camp, Front } from './armyCamp.ts'
import { hash01 } from './peopleLook.ts'
import type { NavGrid } from './peopleNav.ts'

/** A place where something is done. `yaw` is where a person there faces, `r` how far people spread. */
export interface Site { x: number; z: number; r: number; yaw: number }
export interface Home extends Site { /** Indoors at night when true; otherwise the household sleeps by its own hearth. */ roof: boolean; size: number }

const DWELLINGS = new Set(['hut', 'house', 'apartment', 'palace'].map((b) => BUILDINGS.indexOf(b as Building)))
type Fixture = { type: string; x: number; z: number; rot: number; size: number; army?: number }
/** What an army has here: its ground, where its people sleep and the fires they sit at. */
export interface Quarters { at: Site; tents: Home[]; fires: Site[] }

/** Real places of one settlement by use, read from its layout and terrain. Empty lists mean there is no such place. */
export class Sites {
  readonly center: { x: number; z: number }
  readonly radius: number
  readonly homes: Home[] = []
  readonly plazas: Site[]
  readonly fields: SettlementLayout['fields']
  readonly forest: Site[] = []
  readonly meadow: Site[] = []
  readonly shore: Site[] = []
  readonly gates: Site[] = []
  readonly fires: Site[] = []
  /** Camps by army id. */
  readonly camps = new Map<number, Quarters>()
  readonly front: Front | null
  private readonly by = new Map<number, Site[]>()
  private readonly walls: PlacedBuilding[]

  constructor(field: TerrainField, layout: SettlementLayout, nav: NavGrid) {
    const extra = layout as SettlementLayout & { fixtures?: Fixture[]; shore?: { x: number; z: number; nx: number; nz: number } | null; camps?: Camp[]; front?: Front | null }
    this.front = extra.front ?? null
    for (const c of extra.camps ?? []) this.camps.set(c.army, { at: { x: c.x, z: c.z, r: c.r, yaw: c.yaw }, tents: [], fires: [] })
    const { center } = layout
    this.center = center
    this.radius = Math.max(30, layout.radius)
    this.fields = layout.fields
    this.plazas = layout.plazas.length > 0 ? layout.plazas.map((p) => ({ x: p.x, z: p.z, r: Math.max(5, p.r), yaw: 0 })) : [{ x: center.x, z: center.z, r: 10, yaw: 0 }]
    this.walls = layout.buildings.filter((b) => b.w > 4 && b.h > 2)
    const front = (b: { x: number; z: number; rot: number; d: number }, away: number): Site => { const p = { x: b.x + Math.sin(b.rot) * (b.d / 2 + away), z: b.z + Math.cos(b.rot) * (b.d / 2 + away) }; nav.settle(p); return { ...p, r: 3, yaw: b.rot } }
    for (const b of layout.buildings) {
      const s = front(b, 1.4)
      s.r = Math.max(2, Math.min(b.w, 14) * 0.45)
      const list = this.by.get(b.kind)
      if (list) list.push(s)
      else this.by.set(b.kind, [s])
      if (DWELLINGS.has(b.kind)) this.homes.push({ ...s, roof: true, size: b.w * b.d * Math.max(1, Math.round(b.h / 4)) })
      if (b.kind === BUILDINGS.indexOf('hearth')) this.fires.push({ x: b.x, z: b.z, r: 2, yaw: 0 })
    }
    for (const f of extra.fixtures ?? []) {
      const camp = this.camps.get(f.army ?? 0)
      if (f.type === 'tent') (camp?.tents ?? this.homes).push({ ...front({ x: f.x, z: f.z, rot: f.rot, d: 4.2 * (f.size || 1) }, 0.9), r: 2, roof: true, size: 14 })
      if (f.type === 'campfire') (camp?.fires ?? this.fires).push({ x: f.x, z: f.z, r: 2, yaw: 0 })
    }
    // Surroundings: the most wooded, the most open and the wettest ground within a short walk.
    const spots: { x: number; z: number; wood: number }[] = []
    for (let i = 0; i < 90; i++) {
      const a = i * 2.39996, r = this.radius * (0.95 + 1.0 * ((i * 0.618) % 1)) + 14, x = center.x + Math.cos(a) * r, z = center.z + Math.sin(a) * r
      if (nav.free(x, z)) spots.push({ x, z, wood: field.sample(x, z).forest })
    }
    spots.sort((a, b) => b.wood - a.wood)
    const site = (p: { x: number; z: number }, r: number): Site => ({ x: p.x, z: p.z, r, yaw: Math.atan2(p.x - center.x, p.z - center.z) })
    for (const p of spots.slice(0, 16)) this.forest.push(site(p, 10))
    for (const p of spots.slice(-14)) this.meadow.push(site(p, 14))
    const wet = (x: number, z: number): boolean => field.waterAt(x, z) > field.heightAt(x, z)
    const addShore = (x: number, z: number, dx: number, dz: number): void => { if (nav.free(x, z)) this.shore.push({ x, z, r: 1.2, yaw: Math.atan2(dx, dz) }) }
    const reach = this.radius * 1.6 + 120
    for (let i = 0; i < 48; i++) {
      const dx = Math.sin((i / 48) * Math.PI * 2), dz = Math.cos((i / 48) * Math.PI * 2)
      for (let r = 10; r < reach; r += 9) if (wet(center.x + dx * r, center.z + dz * r)) {
        for (let q = r; q > r - 14; q -= 1.2) if (!wet(center.x + dx * q, center.z + dz * q)) { addShore(center.x + dx * q, center.z + dz * q, dx, dz); break }
        break
      }
    }
    this.shore.sort((a, b) => Math.hypot(a.x - center.x, a.z - center.z) - Math.hypot(b.x - center.x, b.z - center.z))
    this.shore.length = Math.min(this.shore.length, 14)
    if (this.shore.length === 0 && extra.shore) addShore(extra.shore.x, extra.shore.z, extra.shore.nx, extra.shore.nz)
    for (const g of layout.walls?.gates ?? []) this.gates.push(site(g, 5))
    if (this.homes.length === 0) {
      // No dwellings stand here: households camp in the open around the middle.
      for (let i = 0; i < 40; i++) {
        const r = 11 + Math.sqrt(i) * 5.2, p = { x: center.x + Math.cos(i * 2.39996) * r, z: center.z + Math.sin(i * 2.39996) * r }
        if (nav.settle(p, 6)) this.homes.push({ ...p, r: 2.2, yaw: Math.atan2(center.x - p.x, center.z - p.z), roof: false, size: 10 })
      }
      if (this.homes.length === 0) this.homes.push({ x: center.x, z: center.z, r: 3, yaw: 0, roof: false, size: 10 })
    }
  }
  /** One of the buildings of these kinds, or null when none stands here. */
  building(seed: number, ...kinds: Building[]): Site | null {
    for (const k of kinds) { const l = this.by.get(BUILDINGS.indexOf(k)); if (l) return l[Math.floor(seed * l.length)]! }
    return null
  }
  plaza(seed: number): Site { return this.plazas[Math.floor(seed * this.plazas.length)]! }
  /** A working place at the outer face of a real building, facing the wall. */
  wall(id: number, n: number, nav: NavGrid): Site | null {
    if (this.walls.length === 0) return null
    const b = this.walls[Math.floor(hash01(id, 301 + (n >> 3)) * this.walls.length)]!, side = Math.floor(hash01(id, 302 + (n >> 2)) * 4), along = (hash01(id, 303 + n) - 0.5) * 0.8
    const [u, v, turn] = side === 0 ? [along * b.w, b.d / 2 + 0.72, Math.PI] : side === 1 ? [along * b.w, -b.d / 2 - 0.72, 0] : side === 2 ? [b.w / 2 + 0.72, along * b.d, -Math.PI / 2] : [-b.w / 2 - 0.72, along * b.d, Math.PI / 2]
    const c = Math.cos(b.rot), s = Math.sin(b.rot), x = b.x + u * c + v * s, z = b.z - u * s + v * c
    return nav.free(x, z) || nav.settle({ x, z }, 1.5) ? { x, z, r: 0, yaw: b.rot + turn } : null
  }
}
