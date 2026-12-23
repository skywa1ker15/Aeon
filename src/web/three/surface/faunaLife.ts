import type { Rng } from '../../../sim/core/rng.ts'
import { hashInts, Rng as Stream } from '../../../sim/core/rng.ts'
import type { SettlementPlan } from '../settlementLayout.ts'
import type { Place, TerrainField } from '../types.ts'
import { patternOf, RIG } from './faunaBodies.ts'
import type { Body } from './faunaBodies.ts'
import { ramp } from './faunaMesh.ts'
import { POSE_FLOATS } from './faunaMaterial.ts'
import { inWater, PASTURE } from './faunaRoster.ts'
import type { Entry } from './faunaRoster.ts'

/** What one animal is doing. */
const FEED = 0, STEP = 1, WATCH = 2, LIE = 3, RUN = 4, PROWL = 5

export interface Animal {
  /** Place in the batch and in the pose texture. */
  slot: number
  on: boolean
  seed: number; size: number; bright: number
  /** Female or young: no antlers, no mane. */
  plain: boolean
  x: number; y: number; z: number; yaw: number; pitch: number; bank: number; slope: number
  v: number; phase: number; amp: number; gait: number
  neck: number; head: number; flap: number; rest: number; look: number; rise: number
  /** 0 on the ground, 1 in the air. */
  air: number
  mode: number; timer: number; tx: number; tz: number
  /** Own place within the group. */
  ox: number; oy: number; oz: number
  ground: number; lift: number
  /** False until its first moment on the stage, when height and pose are set at once instead of eased. */
  placed: boolean
  /** 0 near body, 1 far body, 2 hidden. */
  lod: number
}
/** Half-sizes, and the cosine and sine of its turn. */
interface Rect { x: number; z: number; w: number; d: number; c: number; s: number }
export interface Group {
  entry: Entry; body: Body; rng: Rng; animals: Animal[]; shown: number
  /** Centre now, centre wanted, and home. */
  x: number; z: number; gx: number; gz: number; hx: number; hz: number
  range: number; gap: number; pen: Rect | null
  /** Seconds of alarm left; for hunters the time left in the present mood. */
  alarm: number; timer: number; mood: 'rest' | 'roam' | 'stalk' | 'chase'; prey: Group | null
  /** Water surface and depth at home; flight height. */
  level: number; depth: number; p0: number; p1: number; airborne: boolean
  /** Moves a flock along its flight path, so that it leaves from where it stands. */
  shift: number
}
export interface Surroundings {
  field: TerrainField
  /** Centre of the settlement and the ring wild animals stay out of. */
  cx: number; cz: number; keep: number
  t: number; hour: number; storm: number; hunters: number
}
interface Pool { x: number; z: number; level: number; depth: number; open: number }

const TAU = Math.PI * 2
/** Seconds a bird takes to climb to its flock or come down from it. */
const GLIDE = 9
/** Result of `path`. */
const point = { x: 0, z: 0 }
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
const turnTo = (a: number, b: number, step: number): number => { let d = (b - a) % TAU; if (d > Math.PI) d -= TAU; else if (d < -Math.PI) d += TAU; return a + Math.max(-step, Math.min(step, d)) }
const ease = (a: number, b: number, rate: number, dt: number): number => a + (b - a) * (1 - Math.exp(-rate * dt))
const bell = (h: number, at: number, wide: number): number => Math.exp(-(((h - at) / wide) ** 2))
/** Most animals feed at dawn and dusk and rest at noon and midnight. */
const activity = (hour: number): number => Math.min(1, 0.32 + 0.75 * Math.max(bell(hour, 6.5, 2), bell(hour, 18.3, 2.1)) - (hour < 4 || hour > 21.5 ? 0.2 : 0))
const daylight = (hour: number): number => ramp(4.8, 6, hour) * ramp(20.6, 19.2, hour)

export class FaunaLife {
  readonly groups: Group[] = []
  private readonly env: Surroundings
  private place: Place
  private readonly pools: Pool[]
  private tick = 0

  constructor(place: Place) {
    this.place = place
    const l = place.layout
    this.env = { field: place.field, cx: l?.center.x ?? 0, cz: l?.center.z ?? 0, keep: l ? l.radius + 28 : 0, t: 0, hour: 10, storm: 0, hunters: 0 }
    this.pools = this.findWater()
  }

  /** Same place, newer world: later steps use the current ground and plan. */
  refresh(place: Place): void { this.place = place; this.env.field = place.field }

  /** Open water around the stage, with depth and the radius of clear water, for swimmers. */
  private findWater(): Pool[] {
    const { field: f, cx, cz } = this.env, out: Pool[] = []
    for (let i = 0; i < 15; i++) for (let k = 0; k < 18; k++) {
      const r = 25 + 14 * i + 5.2 * i * i, a = ((k + (i % 2) * 0.5) / 18) * TAU, x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r, level = f.waterAt(x, z)
      if (!Number.isFinite(level)) continue
      const depth = level - f.heightAt(x, z)
      if (depth < 0.35) continue
      let open = 150
      for (let q = 0; q < 8 && open > 1; q++) for (const d of [2, 5, 10, 20, 40, 80, 150]) {
        if (d >= open) break
        const wx = x + Math.cos((q / 8) * TAU) * d, wz = z + Math.sin((q / 8) * TAU) * d
        if (!(f.waterAt(wx, wz) - f.heightAt(wx, wz) > 0.3)) { open = d * 0.55; break }
      }
      out.push({ x, z, level, depth, open })
    }
    return out
  }

  private free(x: number, z: number, wild: boolean): boolean {
    const e = this.env
    return (!wild || Math.hypot(x - e.cx, z - e.cz) > e.keep) && e.field.walkable(x, z)
  }

  /** Best of several seeded spots for this way of life, away from the others. Null when nothing suits. */
  private site(entry: Entry, rng: Rng, index: number): { x: number; z: number; pool: Pool | null; pen: Rect | null } | null {
    const e = this.env, plan = entry.species.look.bodyPlan, m = entry.species.bodyMassKg
    if (inWater(entry) && plan !== 'bird') {
      const need = entry.way === 'pod' ? (m > 2000 ? 5 : 2.2) : Math.max(0.4, Math.cbrt(m / 10) * 0.7), room = entry.way === 'pod' ? 30 : 1.5
      const fit = this.pools.filter((p) => p.depth > need && p.open > room)
      if (fit.length === 0) return null
      const pool = fit[Math.floor(Math.min(0.999, rng.next() ** 2.6) * fit.length)]!
      return { x: pool.x, z: pool.z, pool, pen: null }
    }
    if (entry.stock) {
      // Fenced plots where the plan has them, otherwise open ground around the shelter.
      const layout = this.place.layout as Partial<SettlementPlan> | null, folds = layout?.paddocks?.length ? layout.paddocks : (layout?.buildings ?? []).filter((b) => b.kind === PASTURE).map((b) => ({ ...b, w: 34, d: 26 }))
      const b = folds[index % Math.max(1, folds.length)]
      if (b) return { x: b.x, z: b.z, pool: null, pen: { x: b.x, z: b.z, w: b.w / 2 - 2.4, d: b.d / 2 - 2.2, c: Math.cos(b.rot), s: Math.sin(b.rot) } }
    }
    const near = entry.stock ? [0, 30] : entry.way === 'small' || entry.way === 'swarm' || entry.way === 'flock' ? [-10, 170] : entry.way === 'basker' ? [0, 260] : entry.way === 'hunter' || entry.way === 'loner' ? [120, 430] : [12, 210 + index * 110]
    let best: { x: number; z: number } | null = null, score = -1e9
    for (let i = 0; i < 26; i++) {
      const a = rng.next() * TAU, r = e.keep + lerp(near[0]!, near[1]!, rng.next() ** 1.5), x = e.cx + Math.cos(a) * r, z = e.cz + Math.sin(a) * r
      if (!this.free(x, z, false)) continue
      const s = e.field.sample(x, z)
      let v = rng.next() * 0.35 - r * 0.0004
      v += plan === 'quadruped' && entry.way === 'herd' ? s.vegetation - s.forest * (entry.species.guild === 'browser' ? -0.4 : 0.9) : entry.way === 'loner' ? s.forest * 0.7 : entry.way === 'basker' ? 0.4 - s.forest + (m > 40 ? this.wetness(x, z) : 0) : s.vegetation * 0.5
      if (entry.stock) for (const f of this.place.layout?.fields ?? []) if (Math.hypot(f.x - x, f.z - z) < Math.max(f.w, f.d) * 0.7) v -= 2
      for (const g of this.groups) { const d = Math.hypot(g.hx - x, g.hz - z), prey = entry.species.prey.includes(g.entry.species.id); if (d < 70 && !g.pen) v -= prey ? 0.6 : 0.9; else if (prey && d < 170) v += 0.7 }
      if (v > score) { score = v; best = { x, z } }
    }
    return best && { ...best, pool: null, pen: null }
  }
  private wetness(x: number, z: number): number { return this.pools.some((p) => Math.hypot(p.x - x, p.z - z) < p.open + 14) ? 1.5 : 0 }

  /** Creates every group an entry may ever need; `setCount` decides how many animals are shown. */
  add(entry: Entry, body: Body, nextSlot: () => number): void {
    const w = this.place.world, n = Math.ceil(entry.cap / entry.group)
    for (let i = 0; i < n; i++) {
      const rng = new Stream(hashInts(w.meta.seedHash, this.place.cell, entry.species.id, i, entry.stock ? 1 : 0)), at = this.site(entry, rng, i)
      if (!at) return
      const L = body.dims.length, way = entry.way
      const gap = at.pen ? 0 : way === 'shoal' ? L * 0.9 : way === 'pod' ? L * 1.6 : way === 'flock' ? body.dims.width * (entry.species.bodyMassKg > 1.1 ? 1.5 : 3.2) : way === 'small' ? 4 + L * 6 : Math.max(0.8, L * 1.35)
      const g: Group = {
        entry, body, rng, animals: [], shown: 0, x: at.x, z: at.z, gx: at.x, gz: at.z, hx: at.x, hz: at.z, range: entry.stock ? 14 : way === 'hunter' || way === 'loner' ? 220 : 110, gap, pen: at.pen,
        alarm: 0, timer: rng.range(10, 60), mood: 'roam', prey: null, level: at.pool?.level ?? 0, depth: at.pool?.depth ?? 0, p0: rng.next() * TAU, p1: rng.next() * TAU, airborne: way === 'soarer' || (way === 'flock' && rng.chance(0.55)), shift: 0,
      }
      if (at.pool) g.range = Math.min(at.pool.open * 0.55, way === 'pod' ? 90 : 14 + L * 4)
      for (let j = 0; j < Math.min(entry.group, entry.cap - i * entry.group); j++) {
        const a = j * 2.39996 + rng.range(-0.4, 0.4), r = gap * Math.sqrt(j + 0.4) * rng.range(0.8, 1.2), young = way !== 'shoal' && way !== 'swarm' && j > 1 && rng.chance(0.22)
        const b: Animal = {
          slot: nextSlot(), on: false, seed: rng.next(), size: (young ? rng.range(0.56, 0.78) : 1) * rng.range(0.93, 1.07), bright: rng.range(0.86, 1.14), plain: young || (body.dims.maleOnly && rng.chance(0.68)), x: at.x, y: 0, z: at.z, yaw: rng.next() * TAU, pitch: 0, bank: 0, slope: 0,
          v: 0, phase: rng.next(), amp: 0, gait: 0, neck: 0, head: 0, flap: 0, rest: 0, look: 0, rise: 0.1, air: g.airborne ? 1 : 0, mode: FEED, timer: rng.range(1, 14), tx: 0, tz: 0, ox: Math.cos(a) * r, oy: rng.range(-1, 1), oz: Math.sin(a) * r, ground: 0, lift: 0, placed: false, lod: 2,
        }
        this.spot(g, b)
        b.x = b.tx; b.z = b.tz
        if (!this.free(b.x, b.z, false) && !at.pool) { b.x = at.x; b.z = at.z }
        // A natural first moment: some feed, some watch, some lie.
        const q = rng.next()
        b.mode = q < (way === 'hunter' ? 0.1 : 0.62) ? FEED : q < 0.82 || way !== 'herd' ? WATCH : LIE
        if (b.mode === LIE) b.rest = 1
        g.animals.push(b)
      }
      this.groups.push(g)
    }
  }
  setCount(entry: Entry): void {
    let left = entry.count
    for (const g of this.groups) if (g.entry.species.id === entry.species.id && g.entry.stock === entry.stock) {
      g.shown = Math.min(g.animals.length, left)
      left -= g.shown
    }
  }

  update(dt: number, t: number, hour: number, storm: number, hunters: number, eye: { x: number; y: number; z: number }): void {
    const e = this.env
    e.t = t; e.hour = hour; e.storm = storm; e.hunters = hunters
    this.tick++
    const day = daylight(hour)
    for (const g of this.groups) {
      if (g.shown === 0) { for (const a of g.animals) a.on = false; continue }
      const way = g.entry.way, far = Math.hypot(g.x - eye.x, g.z - eye.z)
      if (way === 'shoal' || way === 'pod' || (way === 'loner' && g.depth > 0)) this.swim(g, dt)
      else if (way === 'swarm') this.hum(g, day)
      else {
        const flies = g.body.dims.rig === RIG.bird && (way === 'flock' || way === 'soarer')
        if (flies) this.steerFlock(g, dt)
        else if (way === 'hunter' || way === 'loner') this.steerHunter(g, dt)
        else this.steerHerd(g, dt)
        for (let i = 0; i < g.shown; i++) {
          const a = g.animals[i]!
          // Day birds roost out of sight at night.
          a.on = !flies || day > 0.05
          if (!a.on) continue
          if (flies) a.air = Math.max(0, Math.min(1, a.air + ((g.airborne ? 1 : -1) * dt * (0.92 + a.seed * 0.16)) / GLIDE))
          if (a.air > 0.02 || (flies && g.airborne)) this.fly(g, a, i, dt)
          else this.walk(g, a, dt, far)
        }
      }
      for (let i = g.shown; i < g.animals.length; i++) g.animals[i]!.on = false
    }
  }

  // ───────── groups on land
  /** A new place to stand for one animal, near its slot in the group. */
  private spot(g: Group, a: Animal): void {
    const r = g.rng, p = g.pen
    if (p) {
      const u = r.range(-1, 1) * p.w
      let v = r.range(-1, 1) * p.d
      // The shelter stands in one corner.
      if (u < -7 && v < 0) v = -v
      a.tx = p.x + u * p.c + v * p.s; a.tz = p.z - u * p.s + v * p.c
    } else {
      a.tx = g.x + a.ox + r.range(-0.7, 0.7) * g.gap; a.tz = g.z + a.oz + r.range(-0.7, 0.7) * g.gap
    }
    if (g.depth <= 0 && !this.free(a.tx, a.tz, !g.entry.stock)) { a.tx = g.x; a.tz = g.z }
  }
  private goal(g: Group, x: number, z: number): boolean {
    const mx = (g.x + x) / 2, mz = (g.z + z) / 2, wild = !g.entry.stock
    if (!this.free(x, z, wild) || !this.free(mx, mz, wild)) return false
    g.gx = x; g.gz = z
    return true
  }
  private drift(g: Group, dt: number, speed: number): void {
    const dx = g.gx - g.x, dz = g.gz - g.z, d = Math.hypot(dx, dz)
    if (d > 0.5) { const s = Math.min(d, speed * dt) / d; g.x += dx * s; g.z += dz * s }
  }
  private scare(g: Group, x: number, z: number, seconds: number): void {
    if (g.pen || g.alarm > 0) return
    const away = Math.atan2(g.z - z, g.x - x)
    for (const turn of [0, 0.5, -0.5, 1, -1, 1.6, -1.6]) if (this.goal(g, g.x + Math.cos(away + turn) * 130, g.z + Math.sin(away + turn) * 130)) break
    g.alarm = seconds
    g.x = lerp(g.x, g.gx, 0.45); g.z = lerp(g.z, g.gz, 0.45)
    for (const a of g.animals) { this.spot(g, a); a.mode = RUN; a.timer = seconds * (0.8 + a.seed * 0.4) }
  }
  private steerHerd(g: Group, dt: number): void {
    const e = this.env
    g.timer -= dt
    if (g.alarm > 0) {
      g.alarm -= dt
      this.drift(g, dt, g.body.dims.leg * 7)
      if (g.alarm <= 0) { g.hx = g.x; g.hz = g.z }
      return
    }
    if (g.pen) return
    this.drift(g, dt, 0.35 * activity(e.hour))
    if (g.timer > 0) return
    g.timer = g.rng.range(25, 80)
    // Hunting villages have wary game: herds that graze within sight of the houses bolt now and then.
    const d = Math.hypot(g.x - e.cx, g.z - e.cz) - e.keep
    if (!g.entry.stock && e.hunters > 0 && e.keep > 0 && d < 160 && daylight(e.hour) > 0.5 && g.rng.chance(Math.min(0.5, 0.08 + e.hunters * 0.02))) { this.scare(g, e.cx, e.cz, 9); return }
    for (let i = 0; i < 6; i++) { const a = g.rng.next() * TAU, r = g.rng.range(0.2, 1) * g.range; if (this.goal(g, g.hx + Math.cos(a) * r, g.hz + Math.sin(a) * r)) break }
  }
  /** Hunters rest, roam, creep up on a herd, rush it, and give up. A kill is never staged: deaths are the engine's to decide. */
  private steerHunter(g: Group, dt: number): void {
    const e = this.env, dims = g.body.dims, act = activity(e.hour)
    g.timer -= dt
    const speed = g.mood === 'chase' ? dims.leg * 9 : g.mood === 'stalk' ? dims.leg * 1.5 : dims.leg * 1.1
    if (g.mood !== 'rest') this.drift(g, dt, speed)
    const prey = g.prey
    if (g.mood === 'stalk' && prey) {
      const dx = g.x - prey.x, dz = g.z - prey.z, d = Math.hypot(dx, dz) || 1, r = 34 + prey.gap * Math.sqrt(prey.shown)
      g.gx = prey.x + (dx / d) * r; g.gz = prey.z + (dz / d) * r
      if (d < r + 4 && g.timer < 0) { g.mood = 'chase'; g.timer = 7; this.scare(prey, g.x, g.z, 10) }
      else if (g.timer < -60) { g.mood = 'roam'; g.timer = 20 }
    } else if (g.mood === 'chase' && prey) { g.gx = prey.x; g.gz = prey.z }
    if (g.timer > 0 || g.mood === 'stalk') return
    if (g.mood === 'chase') { g.mood = 'rest'; g.timer = g.rng.range(50, 110); g.gx = g.x; g.gz = g.z; return }
    if (g.rng.next() > act + 0.25) { g.mood = 'rest'; g.timer = g.rng.range(40, 120); return }
    g.prey = null
    let near = 260
    for (const o of this.groups) if (o.shown > 0 && !o.pen && o.entry.way === 'herd' && g.entry.species.prey.includes(o.entry.species.id)) { const d = Math.hypot(o.x - g.x, o.z - g.z); if (d < near) { near = d; g.prey = o } }
    if (g.prey && g.rng.chance(0.6)) { g.mood = 'stalk'; g.timer = g.rng.range(8, 24); return }
    g.mood = 'roam'; g.timer = g.rng.range(20, 60)
    for (let i = 0; i < 6; i++) { const a = g.rng.next() * TAU, r = g.rng.range(0.2, 1) * g.range; if (this.goal(g, g.hx + Math.cos(a) * r, g.hz + Math.sin(a) * r)) break }
  }

  /** One animal on foot: picks what to do, moves, and settles its pose. */
  private walk(g: Group, a: Animal, dt: number, far: number): void {
    const e = this.env, d = g.body.dims, r = g.rng, way = g.entry.way, natural = Math.sqrt(9.8 * d.leg * a.size), small = way === 'small'
    a.timer -= dt
    const hunting = way === 'hunter' && (g.mood === 'stalk' || g.mood === 'chase'), dx = a.tx - a.x, dz = a.tz - a.z, dist = Math.hypot(dx, dz)
    if (hunting) { a.mode = g.mood === 'chase' ? RUN : PROWL; a.tx = g.x + a.ox; a.tz = g.z + a.oz; a.timer = 2 }
    else if (a.mode === RUN && g.alarm > 0) { a.tx = g.gx + a.ox * 1.4; a.tz = g.gz + a.oz * 1.4 }
    else if (a.timer <= 0) {
      const calm = 1 - activity(e.hour), q = r.next(), lies = way === 'herd' || way === 'hunter' || way === 'loner', strayed = Math.hypot(g.x + a.ox - a.x, g.z + a.oz - a.z) > g.gap * 1.6 + 1.5 && !g.pen
      if (a.mode === RUN) { a.mode = WATCH; a.timer = r.range(3, 8) }
      else if (g.mood === 'rest' && lies && way !== 'herd') { a.mode = LIE; a.timer = r.range(20, 50) }
      else if (strayed || q < (small ? 0.4 : way === 'basker' ? 0.08 : 0.3)) { this.spot(g, a); a.mode = STEP; a.timer = small ? r.range(1, 3) : r.range(5, 14) }
      else if (lies && q > 1 - calm * 0.1) { a.mode = LIE; a.timer = r.range(30, 90) }
      else if (q < (way === 'hunter' ? 0.9 : 0.45) || way === 'basker') { a.mode = WATCH; a.timer = r.range(2, 7) * (way === 'basker' ? 5 : 1); a.look = r.range(-0.8, 0.8) }
      else { a.mode = FEED; a.timer = small ? r.range(2, 6) : r.range(6, 18) }
    }

    let want = 0
    if (a.mode === RUN) want = dist > 2 ? natural * (small ? 1.4 : 2.7) * (0.88 + a.seed * 0.24) : 0
    else if (a.mode === PROWL) want = dist > 1.2 ? natural * 0.34 : 0
    else if (a.mode === STEP) { want = dist > 0.35 ? natural * (small ? 2.3 : dist > 25 ? 1.05 : 0.38) * (0.85 + a.seed * 0.3) : 0; if (want === 0) a.timer = Math.min(a.timer, 0.3) }
    if (a.rest > 0.25) want = 0
    if (dist > 0.3 && want > 0) a.yaw = turnTo(a.yaw, Math.atan2(dx, dz), dt * (a.mode === RUN ? 3.4 : small ? 7 : 1.7))
    a.v = ease(a.v, want, small ? 9 : a.mode === RUN ? 2.2 : 3, dt)
    if (a.v < 0.02) a.v = 0
    const step = a.v * dt
    if (step > 0) {
      const nx = a.x + Math.sin(a.yaw) * step, nz = a.z + Math.cos(a.yaw) * step
      if ((this.tick + a.slot) % 6 === 0 && !e.field.walkable(nx + Math.sin(a.yaw) * d.length * 0.5, nz + Math.cos(a.yaw) * d.length * 0.5)) { a.v = 0; a.timer = 0; a.tx = g.x; a.tz = g.z; a.yaw += dt * 2 }
      else { a.x = nx; a.z = nz; a.ground += a.lift * step }
    }
    // Ground height is sampled a few times a second and carried along the slope in between.
    if (!a.placed || (step > 0 && (this.tick + a.slot) % (far < 150 ? 5 : 14) === 0)) {
      const s = Math.sin(a.yaw), c = Math.cos(a.yaw), l = d.length * 0.36 * a.size, q = Math.max(0.1, d.width * a.size), f = e.field
      const fore = f.heightAt(a.x + s * l, a.z + c * l), aft = f.heightAt(a.x - s * l, a.z - c * l), first = !a.placed
      a.lift = (fore - aft) / (2 * l)
      a.ground = first ? (fore + aft) / 2 : lerp(a.ground, (fore + aft) / 2, 0.6)
      a.slope = Math.max(-0.8, Math.min(0.8, (f.heightAt(a.x + c * q, a.z - s * q) - f.heightAt(a.x - c * q, a.z + s * q)) / (2 * q)))
      if (first) a.pitch = Math.atan(a.lift)
    }

    const fr = a.v / natural, k = a.placed ? dt : 9
    a.gait = ease(a.gait, ramp(0.7, 1.15, fr) + ramp(1.5, 2.2, fr), 4, dt)
    a.amp = Math.min(0.62, 0.1 + 0.42 * fr) * ramp(0, 0.1, fr)
    const duty = a.gait < 1 ? lerp(0.63, 0.46, a.gait) : lerp(0.46, 0.3, a.gait - 1), stride = ((2 * d.leg * a.size * Math.sin(Math.max(0.1, a.amp))) / duty) * (1 + 0.5 * Math.max(0, a.gait - 1))
    a.phase = (a.phase + (a.v * dt) / stride) % 1024
    const prowl = a.mode === PROWL ? 0.2 : 0, birdOnFoot = d.rig === RIG.bird
    a.rest = birdOnFoot ? 1 : ease(a.rest, a.mode === LIE ? 1 : prowl, 1.3, k)
    const feeding = a.mode === FEED && a.v < 0.3, watching = a.mode === WATCH || a.mode === RUN
    // Birds and rodents peck and nibble; grazers keep their heads down.
    const down = !feeding ? 0 : birdOnFoot || small ? ramp(0.1, 0.5, Math.sin(e.t * 2.6 + a.seed * 60) + 0.2) : 1
    a.neck = ease(a.neck, down > 0 ? d.neckDown * down : (a.mode === LIE ? d.neckUp + 0.22 * a.rest : d.neckUp * (watching ? 1 : 0.55)), birdOnFoot || small ? 9 : 1.9, k)
    a.head = ease(a.head, down > 0 ? d.headDown * down : d.headUp * (watching || a.mode === LIE ? 1 : 0.7), birdOnFoot || small ? 9 : 1.9, k)
    a.look = ease(a.look, watching ? a.look : 0, 1, dt)
    // Bodies rock with the gallop and bounce with the trot.
    const cyc = a.phase * TAU, run = Math.max(0, a.gait - 1)
    a.pitch = ease(a.pitch, Math.atan(a.lift) * 0.9 + run * 0.09 * Math.sin(cyc), 9, k)
    a.y = a.ground + d.stand * a.size - a.rest * d.restDrop * a.size * (birdOnFoot ? 0 : 1) + d.leg * a.size * a.amp * (0.1 * run * (1 + Math.sin(cyc + 0.6)) + 0.035 * Math.abs(Math.sin(cyc)))
    a.bank = 0; a.flap = 0
    a.placed = true
  }

  // ───────── in the air
  private steerFlock(g: Group, dt: number): void {
    const e = this.env, rough = e.storm > 0.55
    g.timer -= dt
    if (g.entry.way === 'soarer') { if (g.airborne === rough) this.takeWing(g, !rough); return }
    if (rough) { if (g.airborne) this.takeWing(g, false); return }
    if (g.timer > 0) return
    this.takeWing(g, !g.airborne)
    // Strong fliers stay up longer; ground birds make short hops between feeding places.
    const fit = 0.5 + g.entry.species.mobility
    g.timer = g.airborne ? g.rng.range(24, 60) * fit : (g.rng.range(25, 70) * (1.4 - activity(e.hour))) / fit
  }
  /** Birds come down where their path is about to pass, and leave along the part of it that starts here. */
  private takeWing(g: Group, up: boolean): void {
    // Everyone finishes the last climb or descent first.
    if (g.animals.some((a) => a.on && (up ? a.air > 0.02 : a.air < 0.98))) return
    if (up) {
      let near = Infinity, best = 0
      for (let i = 0; i < 48; i++) { this.path(g, this.env.t + i * 2.5 + GLIDE * 0.5); const d = Math.hypot(point.x - g.x, point.z - g.z); if (d < near) { near = d; best = i * 2.5 } }
      g.shift += best
      for (const a of g.animals) { a.tx = a.x; a.tz = a.z }
      g.airborne = true
      return
    }
    for (let i = 0; i < 12; i++) {
      this.path(g, this.env.t + GLIDE + i)
      if (!this.free(point.x, point.z, i < 8)) continue
      g.x = point.x; g.z = point.z
      for (const a of g.animals) this.spot(g, a)
      g.airborne = false
      return
    }
  }
  /** Point of a flock's flight path at a time, written to `point`. */
  private path(g: Group, time: number): void {
    const soar = g.entry.way === 'soarer', line = !soar && g.entry.species.bodyMassKg > 1.1, wide = soar ? 34 + 20 * (g.p0 / TAU) : line ? 190 : 75 + 45 * (g.p1 / TAU)
    const s = time + g.shift, w = (soar ? 8 : line ? 12 : 6.5) / wide
    point.x = g.hx + wide * Math.sin(w * s + g.p0) + (soar ? 0.12 * wide * Math.sin(w * 0.31 * s + g.p1) : 0.45 * wide * Math.sin(w * 1.7 * s + g.p1))
    point.z = g.hz + wide * Math.cos(w * s + g.p0) + (soar ? 0.12 * wide * Math.cos(w * 0.27 * s) : 0.4 * wide * Math.sin(w * 1.3 * s + g.p1 * 2))
  }
  /** Birds follow one smooth closed path with a personal delay, so a flock streams and turns like one body. */
  private fly(g: Group, a: Animal, i: number, dt: number): void {
    const e = this.env, d = g.body.dims, m = g.entry.species.bodyMassKg, soar = g.entry.way === 'soarer', line = !soar && m > 1.1
    const side = i === 0 ? 0 : i % 2 ? 1 : -1, rank = Math.ceil(i / 2), t = e.t - (line ? (rank * d.length * 1.3) / 12 : soar ? 0 : (a.ox + g.gap * 4) / 6.5)
    this.path(g, t); const x0 = point.x, z0 = point.z
    this.path(g, t + 0.2); const yaw = Math.atan2(point.x - x0, point.z - z0)
    this.path(g, t + 1); const x1 = point.x, z1 = point.z
    this.path(g, t + 1.2); const yaw2 = Math.atan2(point.x - x1, point.z - z1)
    let curve = (yaw2 - yaw) % TAU
    if (curve > Math.PI) curve -= TAU; else if (curve < -Math.PI) curve += TAU
    const across = line ? side * rank * d.width * 1.2 : soar ? 0 : a.oz + Math.sin(e.t * 0.9 + a.seed * 40) * g.gap * 0.5
    const high = soar ? 48 + 34 * (g.p1 / TAU) + 7 * Math.sin(e.t * 0.05 + g.p0) : line ? 42 + 16 * Math.sin(e.t * 0.04 + g.p1) : 17 + 10 * Math.sin(e.t * 0.13 + g.p1) + a.oy * g.gap * 0.9 + Math.sin(e.t * 1.3 + a.seed * 50) * g.gap * 0.25
    const X = x0 + Math.cos(yaw) * across, Z = z0 - Math.sin(yaw) * across
    const f = a.air * a.air * (3 - 2 * a.air), busy = Math.max(4 * f * (1 - f), g.airborne ? 0 : 0.5 * f), ox = a.x, oz = a.z
    a.x = lerp(a.tx, X, f); a.z = lerp(a.tz, Z, f)
    if (!a.placed) a.ground = e.field.heightAt(a.x, a.z)
    else if ((this.tick + a.slot) % 8 === 0) a.lift = (e.field.heightAt(a.x, a.z) - a.ground) / 8
    if (a.placed) a.ground += a.lift
    a.y = a.ground + high * f + d.stand * a.size * (1 - f)
    if (f > 0.97) a.yaw = yaw
    else if (Math.hypot(a.x - ox, a.z - oz) > 1e-3) a.yaw = turnTo(a.yaw, Math.atan2(a.x - ox, a.z - oz), dt * 4)
    a.bank = ease(a.bank, -Math.max(-0.75, Math.min(0.75, curve * (soar ? 1.5 : 1.1))) * f, 3, a.placed ? dt : 9)
    // Small wings beat fast and pause; soaring birds only stroke now and then.
    const rate = 3.1 * Math.max(0.02, m) ** -0.27, burst = soar ? ramp(0.82, 0.95, Math.sin(e.t * 0.35 + a.seed * 30)) : line ? 0.85 : ramp(-0.35, 0.1, Math.sin(e.t * 2.1 + a.seed * 70))
    a.flap = ease(a.flap, (soar ? 0.55 : line ? 0.62 : 0.85) * Math.max(burst, busy), 6, dt)
    a.phase = (a.phase + rate * dt * (1 + busy * 0.4)) % 1024
    a.rise = soar ? 0.16 : 0.06
    a.pitch = ease(a.pitch, busy * (g.airborne ? 0.3 : -0.1), 3, dt)
    a.rest = 1 - ramp(0.02, 0.12, a.air)
    a.neck = ease(a.neck, 0, 3, dt); a.head = ease(a.head, 0, 3, dt); a.look = 0; a.amp = 0; a.slope = 0
    if (a.air < 0.03) { a.ground = e.field.heightAt(a.x, a.z); a.lift = 0; a.pitch = 0; a.v = 0; a.mode = WATCH; a.timer = 1 + a.seed * 3 }
    a.placed = true
  }

  // ───────── in the water, and insects
  private swim(g: Group, dt: number): void {
    const e = this.env, d = g.body.dims, L = d.length, pod = g.entry.way === 'pod', big = L > 5, R = Math.max(1, g.range), v = (pod ? 1.6 : 0.7) * Math.sqrt(L), w = v / R
    for (let i = 0; i < g.shown; i++) {
      const a = g.animals[i]!, t = e.t - (a.ox + g.gap * 3) / v, th = w * t + g.p0
      const wob = 0.28 * Math.sin(w * 2.7 * t + g.p1), rad = R * (0.72 + wob), lane = Math.max(-R * 0.4, Math.min(R * 0.4, a.oz))
      const X = g.hx + Math.sin(th) * (rad + lane), Z = g.hz + Math.cos(th) * (rad + lane)
      a.on = true
      a.yaw = th + Math.PI / 2 - Math.atan2(0.28 * 2.7 * Math.cos(w * 2.7 * t + g.p1), 1)
      a.x = X; a.z = Z; a.bank = 0
      a.phase = (a.phase + ((pod ? (big ? 0.22 : 1) : 1.6 / Math.max(0.2, Math.sqrt(L))) + a.seed * 0.1) * dt) % 1024
      a.flap = pod ? 0.045 : 0.07
      if (pod) {
        // Long dive, then a slow roll through the surface to breathe.
        const T = big ? 34 : 9, u = (e.t / T + a.seed) % 1, up = Math.sin(Math.PI * Math.min(1, u / 0.4)) ** 2 * (u < 0.4 ? 1 : 0), deep = Math.min(g.depth * 0.6, L * 0.55)
        a.y = g.level - L * 0.1 - deep * (1 - up) + (big ? L * 0.055 : L * 0.2) * up
        a.pitch = u < 0.4 ? 0.34 * Math.sin((2 * Math.PI * u) / 0.4) * (big ? 0.6 : 1.4) : 0
      } else {
        const room = Math.max(0.1, g.depth - L * 0.35), base = Math.min(room, 0.18 + L * 0.3 + (a.oy + 1) * Math.min(0.5, room * 0.3))
        // Now and then one leaps.
        const u = ((e.t * 0.03 + a.seed) % 1) / 0.022, leap = u < 1 && L < 1.5 ? 4 * u * (1 - u) : 0
        a.y = g.level - base * (1 - leap) + leap * (0.25 + L * 0.7)
        a.pitch = leap > 0 ? (1 - 2 * u) * 1.1 : 0.06 * Math.sin(t + a.seed * 9)
      }
    }
  }
  private hum(g: Group, day: number): void {
    const e = this.env, warm = e.field.sample(g.hx, g.hz).temp > 8 && day > 0.05 && e.storm < 0.4
    for (let i = 0; i < g.shown; i++) {
      const a = g.animals[i]!
      a.on = warm
      a.x = g.hx + 2.4 * Math.sin(e.t * 0.21 + g.p0); a.z = g.hz + 2.4 * Math.sin(e.t * 0.17 + g.p1)
      if (!a.placed) { a.ground = e.field.heightAt(g.hx, g.hz); a.placed = true }
      a.y = a.ground + 1.25 + 0.25 * Math.sin(e.t * 0.4 + g.p0)
    }
  }
}

/** Packs one animal's pose for the shader. Layout documented in faunaMaterial.ts. */
export function writePose(out: Float32Array, g: Group, a: Animal): void {
  const o = a.slot * POSE_FLOATS, d = g.body.dims
  out[o] = a.phase % 64; out[o + 1] = a.amp; out[o + 2] = a.gait; out[o + 3] = a.slope
  out[o + 4] = a.neck; out[o + 5] = a.head; out[o + 6] = a.gait > 1.2 ? 0.7 : 0; out[o + 7] = a.flap
  out[o + 8] = d.rig; out[o + 9] = a.seed; out[o + 10] = a.bright; out[o + 11] = (g.entry.stock && a.seed > 0.35 ? 1 : patternOf(g.entry.species)) + (a.plain ? 4 : 0)
  out[o + 12] = a.rest; out[o + 13] = a.look; out[o + 14] = a.rise; out[o + 15] = d.grain
}
